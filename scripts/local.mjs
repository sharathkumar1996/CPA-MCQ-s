// Run the app on your own computer against any Postgres (including Neon):
//   DATABASE_URL=postgres://... SESSION_SECRET=some-long-random-text ADMIN_EMAILS=you@example.com npm run local
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import pg from 'pg';
import { handle } from '../server/app.mjs';

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const db = { q: async (t, p = []) => (await pool.query(t, p)).rows };
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.xlsx': 'application/octet-stream' };
const root = path.resolve('public');
const port = +(process.env.PORT || 8888);

http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${port}`);
  if (url.pathname.startsWith('/api/')) {
    const chunks = []; for await (const c of req) chunks.push(c);
    const r = await handle(new Request(url, { method: req.method, headers: req.headers, body: ['GET', 'HEAD'].includes(req.method) ? undefined : Buffer.concat(chunks) }), db, process.env);
    res.writeHead(r.status, Object.fromEntries(r.headers)); res.end(Buffer.from(await r.arrayBuffer())); return;
  }
  let f = path.join(root, decodeURIComponent(url.pathname));
  if (!f.startsWith(root)) { res.writeHead(403); res.end(); return; }
  if (url.pathname.endsWith('/')) f = path.join(f, 'index.html');
  try { const b = await fs.readFile(f); res.writeHead(200, { 'content-type': types[path.extname(f)] || 'application/octet-stream' }); res.end(b); }
  catch { res.writeHead(404); res.end('Not found'); }
}).listen(port, () => console.log(`MCQ practice running at http://localhost:${port}`));
