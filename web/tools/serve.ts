//
//  serve.ts
//
//  Dev server for the local preview page. It exists so the TypeScript under
//  web/src can run in a browser with no build step and no dependencies: every `.ts`
//  file is served with its types stripped, using the same Node feature that lets
//  `verify.ts` run unbuilt.
//
//      node web/tools/serve.ts        # then open http://localhost:5173
//
//  Three.js itself comes from a CDN via the import map in preview/index.html.
//  This is a development convenience only — nothing here ships.
//

import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { dirname, extname, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const webRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const cakeJson = resolve(webRoot, '../WillBirthCake/Resources/cake_voxels.json');
const port = Number(process.env.PORT ?? 5173);

const contentTypes: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.ts': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.wav': 'audio/wav',
};

function resolvePath(urlPath: string): string | null {
  if (urlPath === '/') return resolve(webRoot, 'preview/index.html');
  // The one file served from outside web/: the voxel data the iOS app bundles.
  if (urlPath === '/data/cake_voxels.json') return cakeJson;

  const candidate = resolve(webRoot, '.' + normalize(urlPath));
  // Only the preview page and the sources it imports; never anything above web/.
  const allowed = [resolve(webRoot, 'preview'), resolve(webRoot, 'src'), resolve(webRoot, 'assets')];
  return allowed.some((dir) => candidate.startsWith(dir + sep)) ? candidate : null;
}

createServer(async (request, response) => {
  const urlPath = decodeURIComponent(new URL(request.url ?? '/', 'http://localhost').pathname);
  const filePath = resolvePath(urlPath);
  if (!filePath) {
    response.writeHead(404).end('Not found');
    return;
  }

  try {
    const extension = extname(filePath);
    let body: string | Buffer = await readFile(filePath);
    if (extension === '.ts') {
      body = stripTypeScriptTypes(body.toString('utf8'));
    }
    response.writeHead(200, {
      'Content-Type': contentTypes[extension] ?? 'application/octet-stream',
      'Cache-Control': 'no-store',
    });
    response.end(body);
  } catch (error) {
    const missing = (error as NodeJS.ErrnoException).code === 'ENOENT';
    response.writeHead(missing ? 404 : 500).end(missing ? 'Not found' : String(error));
  }
}).listen(port, () => {
  console.log(`Cake preview at http://localhost:${port}`);
});
