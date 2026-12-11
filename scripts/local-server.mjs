import { createServer } from 'node:http';
import { readFile, mkdir } from 'node:fs/promises';
import { resolve, extname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDatabase } from './sqlite-adapter.mjs';
import { handleRequest } from '../server/api.js';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { localBucket } from './local-bucket.mjs';
const root = fileURLToPath(new URL('../', import.meta.url));
const publicRoot = resolve(root, 'public');
const MIME = { '.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.json':'application/json' };
export async function startServer({ port = 8788, database, auth = {}, materials } = {}) {
  await mkdir(resolve(root,'.local'), { recursive:true });
  const db = database || createDatabase(resolve(root,'.local/ddl.sqlite'));
  const objects = materials || localBucket(resolve(root,'.local/materials'));
  const server = createServer(async (req, res) => {
    try {
      const host = req.headers.host, port = server.address().port;
      if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) { res.writeHead(403); res.end('Invalid local host'); return; }
      const base = `http://${host}`, url = new URL(req.url, base);
      if (url.pathname.startsWith('/api/')) {
        const headers = new Headers(req.headers);
        const request = new Request(url, { method:req.method,headers, ...(['GET','HEAD'].includes(req.method) ? {} : { body:Readable.toWeb(req),duplex:'half' }) });
        const result = await handleRequest(request, { DB:db,MATERIALS:objects,LOCAL_DEV_AUTH_BYPASS:'true',...auth });
        res.writeHead(result.status,Object.fromEntries(result.headers));
        if (result.body && req.method !== 'HEAD') await pipeline(Readable.fromWeb(result.body),res); else res.end();
        return;
      }
      if (!['GET','HEAD'].includes(req.method)) { res.writeHead(405); res.end(); return; }
      const pathname = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname);
      const filename = resolve(publicRoot, `.${pathname}`);
      if (!filename.startsWith(publicRoot + sep) || pathname.includes('\\')) { res.writeHead(403); res.end(); return; }
      const data = await readFile(filename);
      res.writeHead(200, {
        'Content-Type':MIME[extname(filename)] || 'application/octet-stream',
        'Cache-Control':'no-cache', 'X-Content-Type-Options':'nosniff',
        'Content-Security-Policy':"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'"
      });
      res.end(req.method === 'HEAD' ? undefined : data);
    } catch (error) {
      if (!res.headersSent) res.writeHead(error.code === 'ENOENT' ? 404 : 500);
      if (!res.destroyed) res.end('Request failed');
    }
  });
  await new Promise((resolve, reject) => { server.once('error',reject); server.listen(port,'127.0.0.1',resolve); });
  return { server,db,url:`http://127.0.0.1:${server.address().port}`, close:() => new Promise(resolve => { server.close(() => { db.close(); resolve(); }); server.closeAllConnections(); }) };
}
