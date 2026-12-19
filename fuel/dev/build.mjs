// Gathers the files the site serves into dist/: public/ (pages, app, website) and src/ (the server code, which the
// in-page demo also runs in the browser). wrangler runs this by itself before every deploy (see wrangler.toml).
import { rmSync, cpSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dist = join(root, 'dist');
rmSync(dist, { recursive: true, force: true });
mkdirSync(dist);
cpSync(join(root, 'public'), join(dist, 'public'), { recursive: true });
cpSync(join(root, 'src'), join(dist, 'src'), { recursive: true });
let n = 0;
const count = (d) => { for (const f of readdirSync(d)) { const p = join(d, f); if (statSync(p).isDirectory()) count(p); else n++; } };
count(dist);
console.log(`dist/ ready: ${n} files`);
