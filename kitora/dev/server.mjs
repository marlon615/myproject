// Run the whole app on this computer for trying it out: node dev/server.mjs, then open http://localhost:8788/
// Uses an in-memory database (the sample restaurant is created on first visit) and real time.
import http from 'node:http';
import { handleFetch, handleScheduled } from '../src/index.js';
import { makeEnv } from '../test/helpers.js';

const port = Number(process.env.PORT || 8788);
const env = makeEnv({ APP_URL: `http://localhost:${port}` });
delete env.__now;

http.createServer(async (req, res) => {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) if (typeof v === 'string') headers.set(k, v);
  const body = chunks.length ? Buffer.concat(chunks) : undefined;
  const r = await handleFetch(new Request(`http://localhost:${port}${req.url}`, { method: req.method, headers, body: ['GET', 'HEAD'].includes(req.method) ? undefined : body }), env, { waitUntil() {} });
  res.writeHead(r.status, Object.fromEntries(r.headers));
  res.end(Buffer.from(await r.arrayBuffer()));
}).listen(port, () => console.log(`Kitora running at http://localhost:${port}/`));
setInterval(() => handleScheduled(env).catch(console.error), 3600000);
