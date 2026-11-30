import { contextBridge } from 'electron';

// The UI talks to the backend over HTTP only. Nothing privileged is exposed to the renderer.
contextBridge.exposeInMainWorld('nexusDesktop', { platform: process.platform, version: '0.1.0' });
