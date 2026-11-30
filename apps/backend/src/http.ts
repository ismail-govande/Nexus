import type { Request } from 'express';
import { z } from 'zod';
import type { Actor } from '../../../packages/permissions/index.js';
import type { SessionUser } from './session.js';

export type AuthedRequest = Request & { user?: SessionUser; actor?: Actor; accessToken?: string };

export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
    public issues?: string[],
  ) {
    super(message);
  }
}

export const fail = (status: number, message: string): never => {
  throw new HttpError(status, message);
};

export const parse = <T extends z.ZodTypeAny>(schema: T, data: unknown): z.infer<T> => {
  const r = schema.safeParse(data ?? {});
  if (!r.success) throw new HttpError(422, 'Invalid input', r.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`));
  return r.data;
};

/** Maps a Supabase/PostgREST error to an HTTP error the UI can show. Database refusals stay refusals. */
export function dbFail(e: { message?: string; code?: string } | null | undefined): never {
  const msg = e?.message ?? 'Database error';
  const code = e?.code ?? '';
  if (code === '42501' || /row-level security|permission denied/i.test(msg)) throw new HttpError(403, /row-level security|permission denied/i.test(msg) ? 'Not allowed for your role' : msg);
  if (code === '23505') throw new HttpError(409, 'That already exists');
  if (code.startsWith('23') || code === '22P02') throw new HttpError(422, msg);
  if (code === 'PGRST116') throw new HttpError(404, 'Not found');
  throw new HttpError(502, msg.length > 300 ? `${msg.slice(0, 300)}…` : msg);
}
