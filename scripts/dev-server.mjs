import { createServer } from 'node:http';
import { readFile, realpath } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = await realpath(fileURLToPath(new URL('../', import.meta.url)));
const port = Number(process.env.AIRSTRINGS_PORT ?? 5173);
const mime = { '.js': 'text/javascript', '.html': 'text/html', '.css': 'text/css' };
const files = new Set(['index.html', 'styles.css']);
const vision = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/';
const model = 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';
const contentPolicy = [
  `script-src 'self' 'wasm-unsafe-eval' ${vision}`,
  `connect-src 'self' ${vision}wasm/ ${model}`,
  "frame-ancestors 'none'", "base-uri 'none'", "object-src 'none'", "form-action 'none'"
].join('; ');

const server = createServer(async (request, response) => {
  const port = server.address().port;
  const hosts = [`127.0.0.1:${port}`, `localhost:${port}`];
  if (port === 80) hosts.push('127.0.0.1', 'localhost');
  if (!hosts.includes(request.headers.host?.toLowerCase())) {
    response.writeHead(403).end();
    return;
  }
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    response.writeHead(405, { Allow: 'GET, HEAD' }).end();
    return;
  }
  try {
    const url = new URL(request.url, 'http://127.0.0.1');
    const entry = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    if (!files.has(entry) && !/^src\/(?:[a-z-]+\/)*[a-z-]+\.js$/.test(entry)) {
      response.writeHead(entry === 'favicon.ico' ? 204 : 404).end();
      return;
    }
    const path = await realpath(resolve(root, entry));
    const directory = files.has(entry) ? root : resolve(root, 'src');
    if (files.has(entry) ? path !== resolve(root, entry) : !path.startsWith(directory + sep)) {
      response.writeHead(404).end();
      return;
    }
    const data = await readFile(path);
    response.writeHead(200, {
      'Content-Type': mime[extname(entry)] + '; charset=utf-8',
      'Content-Length': data.length,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'no-referrer',
      'Permissions-Policy': 'camera=(self), microphone=(), geolocation=(), midi=(self)',
      'Content-Security-Policy': contentPolicy
    }).end(request.method === 'HEAD' ? undefined : data);
  } catch {
    response.writeHead(404).end();
  }
});

server.listen(port, '127.0.0.1', () => console.log(`AirStrings Studio · http://127.0.0.1:${server.address().port}/`));
