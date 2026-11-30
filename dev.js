// Local dev server: `npm run dev` -> http://localhost:3000
// Serves public/ and /api/data. Without BLOB_READ_WRITE_TOKEN, data lives in .data/data.json.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import { GET, POST } from './api/data.js';

const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
const port = process.env.PORT || 3000;

createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://localhost:${port}`);
    if (url.pathname === '/api/data') {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const request = new Request(url, {
        method: req.method,
        headers: req.headers,
        body: req.method === 'POST' ? Buffer.concat(chunks) : undefined,
      });
      const handler = { GET, POST }[req.method];
      const response = handler ? await handler(request) : new Response(null, { status: 405 });
      res.writeHead(response.status, Object.fromEntries(response.headers));
      res.end(Buffer.from(await response.arrayBuffer()));
      return;
    }
    const file = url.pathname === '/' ? '/index.html' : url.pathname;
    if (file.includes('..')) throw Object.assign(new Error(), { code: 'ENOENT' });
    const body = await readFile(new URL(`./public${file}`, import.meta.url));
    res.writeHead(200, { 'Content-Type': types[extname(file)] || 'application/octet-stream' });
    res.end(body);
  } catch (e) {
    res.writeHead(e.code === 'ENOENT' ? 404 : 500).end(e.code === 'ENOENT' ? 'Not found' : String(e));
  }
}).listen(port, () => console.log(`http://localhost:${port}`));
