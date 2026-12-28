// The Vertex helper of the lisp and stuttering functions: node --test gcp-function-lisp/test/vertex.test.js
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

const MODEL = 'gemini-3.1-pro-preview';
const FILES = ['gcp-function-lisp', 'gcp-function-stutter'].map(d => path.join(__dirname, '../..', d, 'vertex.js'));
const BODY = JSON.stringify({ contents: [{ parts: [{ text: 'hi' }] }], generationConfig: { thinkingConfig: { thinkingBudget: 40000 } } });
const wait = ms => new Promise(r => setTimeout(r, ms));

/** The helper against a real local server; `answer(n, res)` handles the nth call. */
async function start(t, env, answer) {
  for (const n of ['VERTEX_GIVE_UP_MS', 'VERTEX_MAX_THINKING']) delete process.env[n];
  Object.assign(process.env, { USE_VERTEX: '1' }, env);
  const bodies = [], logs = [];
  const server = http.createServer((req, res) => {
    let b = ''; req.on('data', c => { b += c; }); req.on('end', () => { bodies.push(b); answer(bodies.length, res); });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const real = globalThis.fetch;
  globalThis.fetch = async (url, opts) => String(url).includes('metadata.google.internal')
    ? new Response('{"access_token":"tok","expires_in":3600}') : real(`http://127.0.0.1:${server.address().port}`, opts);
  t.after(() => { globalThis.fetch = real; server.closeAllConnections(); server.close(); });
  delete require.cache[FILES[0]];
  const { callVertex } = require(FILES[0]);
  return { call: () => callVertex(MODEL, BODY, { log: e => logs.push(e) }), bodies, logs };
}

test('both functions use the same helper', () => {
  assert.equal(fs.readFileSync(FILES[0], 'utf8'), fs.readFileSync(FILES[1], 'utf8'));
});

test('a silent call is dropped and the same request sent once more', async t => {
  const s = await start(t, { VERTEX_GIVE_UP_MS: '80', VERTEX_MAX_THINKING: '32768' }, (n, res) => { if (n > 1) res.end('{"ok":1}'); });
  const t0 = Date.now(), res = await s.call();
  assert.deepEqual(await res.json(), { ok: 1 });
  assert.ok(Date.now() - t0 >= 75);
  assert.equal(s.bodies.length, 2); assert.equal(s.bodies[0], s.bodies[1]);
  assert.equal(JSON.parse(s.bodies[1]).generationConfig.thinkingConfig.thinkingBudget, 32768);
  assert.deepEqual(s.logs.map(l => l.fallback), ['NoAnswer', undefined]);
});

test('silent twice: the caller gets null and uses the Gemini API', async t => {
  const s = await start(t, { VERTEX_GIVE_UP_MS: '60' }, () => {});
  const t0 = Date.now();
  assert.equal(await s.call(), null); assert.equal(s.bodies.length, 2); assert.ok(Date.now() - t0 < 600);
});

test('once an answer has started it is never cut off, however long the rest takes', async t => {
  const s = await start(t, { VERTEX_GIVE_UP_MS: '60' }, async (n, res) => { res.write('{"ok"'); await wait(150); res.end(':1}'); });
  assert.deepEqual(await (await s.call()).json(), { ok: 1 }); assert.equal(s.bodies.length, 1);
});

test('a refusal is not repeated', async t => {
  const s = await start(t, { VERTEX_GIVE_UP_MS: '500' }, (n, res) => { res.statusCode = 429; res.end('{"error":{"status":"RESOURCE_EXHAUSTED"}}'); });
  assert.equal(await s.call(), null); assert.equal(s.bodies.length, 1); assert.equal(s.logs[0].fallback, 'RESOURCE_EXHAUSTED');
});

test('switched off: a slow answer is waited for, as today', async t => {
  const s = await start(t, {}, async (n, res) => { await wait(200); res.end('{"ok":1}'); });
  assert.deepEqual(await (await s.call()).json(), { ok: 1 }); assert.equal(s.bodies.length, 1);
});
