// Local test server: the packed Worker on node, with a node:sqlite database. The camera's model shards come from
// a local copy (/home/user/model) instead of Google. Dev only.
import http from 'node:http';
import { readFileSync, existsSync } from 'node:fs';
import worker from '../src/packed.js';
import { makeDb } from '../test/helpers.js';

const env = { DB: makeDb(), APP_URL: 'http://localhost:8787', GRACE_DAYS: '3', OWNER_KEY: 'owner-key-for-tests-0123456789', SUPPORT_EMAIL: process.env.SUPPORT || 'hello@example.com', PAYPAL_LINK: '' };
const port = Number(process.env.PORT || 8787);
http.createServer(async (req, res) => {
  const chunks = []; for await (const c of req) chunks.push(c);
  const url = 'http://localhost:' + port + req.url;
  const shard = /^\/m\/(group1-shard\dof4)$/.exec(req.url);
  if (shard && existsSync('/home/user/model/' + shard[1])) { res.writeHead(200, { 'content-type': 'application/octet-stream' }); res.end(readFileSync('/home/user/model/' + shard[1])); return; }
  const r = await worker.fetch(new Request(url, { method: req.method, headers: req.headers, body: ['GET', 'HEAD'].includes(req.method) ? undefined : Buffer.concat(chunks) }), env, { waitUntil() {} });
  const h = {}; r.headers.forEach((v, k) => { h[k] = v; });
  res.writeHead(r.status, h); res.end(Buffer.from(await r.arrayBuffer()));
}).listen(port, () => console.log('listening', port));
