/** Small typed client for the NEXUS backend. Credentials never reach the UI — only an httpOnly session cookie. */
export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
    public issues: string[] = [],
  ) {
    super(message);
  }
}

let onUnauthorized: (() => void) | null = null;
export const setUnauthorizedHandler = (fn: () => void) => (onUnauthorized = fn);

async function request<T>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method,
    credentials: 'same-origin',
    headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(method !== 'GET' ? { 'X-Nexus-Request': '1' } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  if (!res.ok) {
    if (res.status === 401 && !url.includes('/auth/')) onUnauthorized?.();
    const d = data as { error?: string; issues?: string[] } | null;
    throw new ApiError(d?.error ?? `HTTP ${res.status}`, res.status, d?.issues ?? []);
  }
  return data as T;
}

export const api = {
  get: <T,>(url: string) => request<T>('GET', url),
  post: <T,>(url: string, body: unknown = {}) => request<T>('POST', url, body),
  patch: <T,>(url: string, body: unknown) => request<T>('PATCH', url, body),
  put: <T,>(url: string, body: unknown) => request<T>('PUT', url, body),
  del: <T,>(url: string) => request<T>('DELETE', url),
  /** Raw file upload (owner only). The file goes to the backend, which stores it in the private bucket. */
  upload: async <T,>(url: string, file: File, headers: Record<string, string> = {}) => {
    const res = await fetch(url, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': file.type || 'application/octet-stream', 'X-Nexus-Request': '1', 'X-File-Name': encodeURIComponent(file.name), ...headers }, body: file });
    const t = await res.text();
    const d = (() => { try { return t ? JSON.parse(t) : null; } catch { return t; } })();
    if (!res.ok) throw new ApiError((d as { error?: string })?.error ?? `HTTP ${res.status}`, res.status);
    return d as T;
  },
  text: async (url: string) => {
    const res = await fetch(url, { credentials: 'same-origin' });
    if (!res.ok) throw new ApiError(`HTTP ${res.status}`, res.status);
    return res.text();
  },
};

export type ChatStreamEvent = { type: string; text?: string; name?: string; ok?: boolean; summary?: string; messageId?: string; mode?: string; conversationId?: string };

/** POST /api/chat and read the Server-Sent Events stream. */
export async function streamChat(body: { conversationId: string | null; text: string }, onEvent: (e: ChatStreamEvent) => void, signal?: AbortSignal) {
  const res = await fetch('/api/chat', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-Nexus-Request': '1' }, body: JSON.stringify(body), signal });
  if (!res.ok || !res.body) {
    const t = await res.text();
    throw new ApiError((() => { try { return JSON.parse(t).error; } catch { return t; } })() || `HTTP ${res.status}`, res.status);
  }
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i: number;
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const chunk = buf.slice(0, i);
      buf = buf.slice(i + 2);
      const ev = chunk.match(/^event: (.*)$/m)?.[1];
      const data = chunk.match(/^data: (.*)$/m)?.[1];
      if (ev && data) {
        try {
          onEvent({ ...JSON.parse(data), type: ev });
        } catch {
          /* ignore malformed */
        }
      }
    }
  }
}

export const fmtDateTime = (s?: string | null) => (s ? new Date(s).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—');
export const fmtDate = (s?: string | null) => (s ? new Date(s.length === 10 ? `${s}T00:00:00` : s).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : '—');
