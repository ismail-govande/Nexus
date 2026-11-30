import { build } from 'esbuild';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const out = path.resolve(here, '../../dist-electron');
for (const [entry, file] of [['main.ts', 'main.cjs'], ['preload.ts', 'preload.cjs']]) {
  await build({ entryPoints: [path.join(here, entry)], outfile: path.join(out, file), bundle: true, platform: 'node', format: 'cjs', target: 'node22', external: ['electron'], logLevel: 'info' });
}
