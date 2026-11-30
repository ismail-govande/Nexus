/**
 * NEXUS desktop shell (Electron). It is only a window: the persistent backend (SQLite, agents, scheduler)
 * runs as a separate local Node process on 127.0.0.1:4600 so scheduled 9:00 AM runs survive closing the window
 * and so native modules always match the system Node ABI.
 */
import { app, BrowserWindow, Menu, session, shell } from 'electron';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(__dirname, '..');
const PORT = Number(process.env.NEXUS_PORT ?? 4600);
const URL_BASE = `http://127.0.0.1:${PORT}`;
const captureArg = process.argv.find((a) => a.startsWith('--capture='))?.slice('--capture='.length);
let backend: ChildProcess | null = null;
let win: BrowserWindow | null = null;

async function healthy(): Promise<boolean> {
  try {
    const r = await fetch(`${URL_BASE}/api/health`, { signal: AbortSignal.timeout(1500) });
    return r.ok && ((await r.json()) as { name?: string }).name === 'NEXUS';
  } catch {
    return false;
  }
}

function findNode(): string {
  const candidates = [process.env.NEXUS_NODE, '/opt/homebrew/bin/node', '/usr/local/bin/node', path.join(process.env.HOME ?? '', '.local/bin/node')].filter(Boolean) as string[];
  return candidates.find((c) => fs.existsSync(c)) ?? 'node';
}

async function ensureBackend(): Promise<string | null> {
  if (await healthy()) return null; // already running (e.g. started by launchd or `npm run backend`)
  const tsx = path.join(ROOT, 'node_modules/.bin/tsx');
  if (!fs.existsSync(tsx)) return 'Dependencies are not installed. Run `npm install` in the project folder.';
  fs.mkdirSync(path.join(ROOT, 'data/logs'), { recursive: true });
  const log = fs.openSync(path.join(ROOT, 'data/logs/backend.log'), 'a');
  backend = spawn(findNode(), [tsx, 'apps/backend/src/server.ts'], { cwd: ROOT, detached: true, stdio: ['ignore', log, log], env: { ...process.env, PATH: `${path.dirname(findNode())}:${process.env.PATH ?? ''}` } });
  backend.unref();
  for (let i = 0; i < 60; i++) {
    if (await healthy()) return null;
    await new Promise((r) => setTimeout(r, 500));
  }
  return 'The NEXUS backend did not start within 30 s. See data/logs/backend.log.';
}

async function createWindow() {
  win = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 1100,
    minHeight: 700,
    backgroundColor: '#050505',
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 18, y: 18 },
    show: !captureArg,
    title: 'NEXUS',
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true },
  });
  // Only the local backend is allowed inside the app window; everything else opens in the default browser.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith(URL_BASE)) {
      e.preventDefault();
      if (/^https?:/.test(url)) shell.openExternal(url);
    }
  });
  const err = await ensureBackend();
  if (err) {
    await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(`<body style="background:#050505;color:#eee;font:14px -apple-system;display:grid;place-items:center;height:100vh"><div style="max-width:520px"><h2>NEXUS</h2><p>${err}</p></div></body>`)}`);
    return;
  }
  await win.loadURL(URL_BASE);
}

async function capture(file: string) {
  await new Promise((r) => setTimeout(r, Number(process.env.NEXUS_CAPTURE_DELAY_MS ?? 3500)));
  if (process.env.NEXUS_CAPTURE_HASH) await win!.webContents.executeJavaScript(`location.hash = ${JSON.stringify(process.env.NEXUS_CAPTURE_HASH)}`);
  await new Promise((r) => setTimeout(r, 1500));
  const image = await win!.webContents.capturePage();
  fs.mkdirSync(path.dirname(path.resolve(ROOT, file)), { recursive: true });
  fs.writeFileSync(path.resolve(ROOT, file), image.toPNG());
  console.log(`Captured ${path.resolve(ROOT, file)} (${image.getSize().width}x${image.getSize().height})`);
  app.quit();
}

// The product is NEXUS; Electron is only the window framework underneath.
app.setName('NEXUS');

app.whenReady().then(async () => {
  // Deny every permission request (camera/mic arrive in Phase 5 with an explicit opt-in).
  session.defaultSession.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      { role: 'appMenu' },
      { role: 'editMenu' },
      { label: 'View', submenu: [{ role: 'reload' }, { role: 'toggleDevTools' }, { type: 'separator' }, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { role: 'togglefullscreen' }] },
      { role: 'windowMenu' },
    ]),
  );
  await createWindow();
  if (captureArg && win) await capture(captureArg);
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

// The backend is intentionally left running when the window closes so scheduled runs continue.
app.on('window-all-closed', () => app.quit());
