import { readdir, readFile } from 'node:fs/promises';
import type { RequestListener } from 'node:http';
import { extname, join, relative, sep } from 'node:path';

const contentTypes = new Map([
  ['.html', 'text/html; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
  ['.svg', 'image/svg+xml'],
  ['.png', 'image/png'],
  ['.webp', 'image/webp'],
  ['.woff2', 'font/woff2'],
]);

export async function loadProductionClient(directory: string): Promise<RequestListener> {
  const files = new Map<string, Buffer>();
  const entries = await readdir(directory, { recursive: true, withFileTypes: true })
    .catch((cause: unknown) => { throw new Error('Production client build is missing. Run npm run build.', { cause }); });
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const file = join(entry.parentPath, entry.name);
    const path = '/' + relative(directory, file).split(sep).join('/');
    files.set(path, await readFile(file));
  }
  const index = files.get('/index.html');
  if (!index) throw new Error('Production client index.html is missing. Run npm run build.');

  return (request, response) => {
    const path = request.url?.split('?', 1)[0] ?? '';
    const navigation = path.startsWith('/') && !path.startsWith('/assets/')
      && !extname(path) && request.headers.accept?.includes('text/html');
    const filePath = path === '/' ? '/index.html' : path;
    const file = files.get(filePath) ?? (navigation ? index : undefined);
    if (!file) {
      response.writeHead(404).end();
      return;
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      response.writeHead(405, { Allow: 'GET, HEAD' }).end();
      return;
    }
    const type = navigation && !files.has(filePath) ? '.html' : extname(filePath);
    response.writeHead(200, {
      'Content-Type': contentTypes.get(type) ?? 'application/octet-stream',
      'Content-Length': file.length,
      'Cache-Control': 'no-cache',
    });
    response.end(request.method === 'HEAD' ? undefined : file);
  };
}
