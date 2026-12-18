// Local dev server for TreatIQ: serves the static app and runs the Vercel functions in api/.
// Usage: ANTHROPIC_API_KEY=... node tests/dev-server.mjs [port]
// (Vercel itself does this in production; this is only for local testing.)
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const port = +(process.argv[2] || process.env.PORT || 8080);
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.jpg': 'image/jpeg', '.png': 'image/png', '.json': 'application/json' };

function vercelRes(res) {
  res.status = code => { res.statusCode = code; return res; };
  res.json = obj => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(obj)); return res; };
  return res;
}

http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname.startsWith('/api/')) {
    const file = path.join(root, url.pathname + '.js');
    if (!file.startsWith(path.join(root, 'api')) || url.pathname.includes('/_') || !fs.existsSync(file)) { res.statusCode = 404; return res.end('not found'); }
    let raw = '';
    for await (const c of req) raw += c;
    if (raw.length > 4.5 * 1024 * 1024) { res.statusCode = 413; return res.end('Request Entity Too Large (Vercel limit 4.5 MB)'); }
    req.body = raw ? JSON.parse(raw) : {};
    try {
      const mod = await import(pathToFileURL(file).href);
      return await mod.default(req, vercelRes(res));
    } catch (e) {
      console.error(e);
      res.statusCode = 500; return res.end(JSON.stringify({ error: e.message }));
    }
  }
  let p = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname);
  const file = path.join(root, p);
  if (!file.startsWith(root) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.statusCode = 404; return res.end('not found'); }
  res.setHeader('content-type', types[path.extname(file)] || 'application/octet-stream');
  fs.createReadStream(file).pipe(res);
}).listen(port, () => console.log(`TreatIQ dev server on http://localhost:${port}`));
