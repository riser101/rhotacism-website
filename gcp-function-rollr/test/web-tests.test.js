// node --test gcp-function-rollr/test/   (no network, in-memory Firestore)
const test = require('node:test'), assert = require('node:assert');
const create = require('../web-tests');

function fake() {
  const data = new Map(), clone = (x) => JSON.parse(JSON.stringify(x));
  const merge = (a, b) => { const o = { ...a }; for (const k in b) o[k] = b[k] && typeof b[k] === 'object' && !Array.isArray(b[k]) && o[k] && typeof o[k] === 'object' ? merge(o[k], b[k]) : b[k]; return o; };
  const doc = (c, id) => { const key = c + '/' + id; const ref = { id, key,
    async get() { return snap(ref); },
    async create(d) { if (data.has(key)) throw Object.assign(new Error('exists'), { code: 6 }); data.set(key, clone(d)); },
    async set(d, o) { data.set(key, o && o.merge ? merge(data.get(key) || {}, clone(d)) : clone(d)); },
    async update(d) { data.set(key, { ...data.get(key), ...clone(d) }); } }; return ref; };
  const snap = (ref) => ({ id: ref.id, ref, exists: data.has(ref.key), data: () => (data.has(ref.key) ? clone(data.get(ref.key)) : undefined) });
  const db = { collection: (c) => ({ doc: (id) => doc(c, id), where: (f, _o, v) => ({ limit: () => ({ async get() {
    const docs = [...data.keys()].filter((k) => k.startsWith(c + '/') && data.get(k)[f] === v).map((k) => snap(doc(c, k.slice(c.length + 1)))); return { empty: !docs.length, docs }; } }) }) }),
  async runTransaction(fn) { const w = []; const r = await fn({ get: (x) => x.get(), update: (x, d) => w.push(() => x.update(d)), set: (x, d, o) => w.push(() => x.set(d, o)) }); for (const f of w) await f(); return r; } };
  const users = { alice: { uid: 'alice', email: 'A@x.com', firebase: { sign_in_provider: 'google.com' } }, bob: { uid: 'bob', email: 'b@x.com', firebase: { sign_in_provider: 'apple.com' } }, web1: { uid: 'web1', firebase: { sign_in_provider: 'anonymous' } } };
  const admin = { firestore: () => db, auth: () => ({ async verifyIdToken(t) { if (!users[t]) throw new Error('bad'); return users[t]; } }) };
  const mails = [], clock = { t: Date.parse('2026-12-28T08:00:00Z') };
  const api = create({ admin, sendMail: async (m) => mails.push(m), now: () => clock.t });
  return { data, mails, clock, db, run: (action, b = {}) => api.run({ action, ...b }) };
}
const BOTH = ['rhotacism', 'lisp'];
const words = [{ word: 'sun', position: 'initial', heard: 'thun', judgment: 'Frontal', quality: 40, observation: 'th', tip: 't', tier: 1 }, { word: 'snake', position: 'cluster', heard: 'snake', judgment: 'Accurate', quality: 90, tier: 1 }, { word: 'sss', quality: 10, tier: 5 }];
const saveLisp = (f, o) => f.run('saveWebTest', { program: 'lisp', words, partial: true, idToken: 'web1', sessionId: 's1', ...o });
const finish = (f, o) => f.db.collection('lisp-users').doc('web1').set({ sessionId: 's1', latestAssessment: { gri: 55, partial: false, completedAt: new Date(f.clock.t).toISOString(), categories: [
  { id: 1, type: 'words', rows: words.slice(0, 2) }, { id: 5, type: 'words', rows: [{ word: 'sss', quality: 10 }] },
  { id: 3, type: 'sentences', rows: [{ sentence: 'Sam sat.', judgment: 'Frontal', quality: 35, mistakes: 'sat' }] },
  { id: 4, type: 'spontaneous', spontaneous: { summary: 'Mild', notes: ['a'] } }], ...o } });

test('R test still works as before', async () => {
  const f = fake();
  const [s, r] = await f.run('saveWebTest', { gri: 61.6, words: [{ word: 'Red', heard: 'wed', judgment: 'W', quality: 40, observation: 'x' }] });
  assert.equal(s, 200);
  assert.deepEqual((await f.run('getWebTest', { testId: r.testId }))[1], { code: r.code, testId: r.testId, griScore: 62, wordResults: { red: { heard: 'wed', judgment: 'W', quality: 40, observation: 'x' } } });
  const [c, d] = await f.run('claimWebTest', { idToken: 'alice', code: r.code.toLowerCase() }); // an app from before lisp: no `programs`
  assert.equal(c, 200); assert.equal(d.griScore, 62); assert.equal(d.program, undefined);
  assert.equal(f.data.get('users/alice').webAssessment.griScore, 62);
  assert.equal((await f.run('claimWebTest', { idToken: 'bob', testId: r.testId, programs: BOTH }))[0], 409);
});
test('lisp: words first, second half picked up when it is done', async () => {
  const f = fake(), [s, r] = await saveLisp(f);
  assert.equal(s, 200); assert.match(r.code, /^[2-9A-HJKMNP-Z]{6}$/);
  let [, g] = await f.run('getWebTest', { testId: r.testId });
  assert.equal(g.program, 'lisp'); assert.equal(g.lisp.status, 'partial'); assert.equal(g.lisp.gri, 65); assert.equal(g.lisp.words.length, 3);
  let [c, d] = await f.run('claimWebTest', { idToken: 'alice', code: r.code, programs: BOTH });
  assert.equal(c, 200); assert.equal(d.program, 'lisp'); assert.equal(d.testId, r.testId); assert.equal(d.lisp.status, 'partial');
  f.clock.t += 120000; await finish(f);
  [c, d] = await f.run('claimWebTest', { idToken: 'alice', testId: r.testId, programs: BOTH });
  assert.equal(c, 200); assert.equal(d.lisp.status, 'ready'); assert.equal(d.lisp.gri, 55); assert.equal(d.lisp.rows.length, 1); assert.deepEqual(d.lisp.spontaneous, { summary: 'Mild', notes: ['a'] });
  assert.equal(d.lisp.words.find((w) => w.word === 'sss').tier, 5);
  assert.equal(f.data.get('lisp-users/alice').webAssessment.partial, false); assert.equal(f.data.get('users/alice'), undefined);
  assert.equal((await f.run('claimWebTest', { idToken: 'bob', testId: r.testId, programs: BOTH }))[0], 409);
});
test('lisp: another run or an older report is never mistaken for the second half', async () => {
  const f = fake(); f.clock.t -= 3600000; await finish(f); f.clock.t += 3600000;
  const [, r] = await saveLisp(f);
  assert.equal((await f.run('getWebTest', { testId: r.testId }))[1].lisp.status, 'partial');
  f.clock.t += 60000; await finish(f); await f.db.collection('lisp-users').doc('web1').set({ sessionId: 's2' }, { merge: true });
  assert.equal((await f.run('getWebTest', { testId: r.testId }))[1].lisp.status, 'partial');
});
test('lisp: a second half finished just before the test was saved still counts', async () => {
  const f = fake(); f.clock.t -= 5000; await finish(f); f.clock.t += 5000;
  const [, r] = await saveLisp(f);
  assert.equal((await f.run('getWebTest', { testId: r.testId }))[1].lisp.status, 'ready');
});
test('lisp: a failed or silent second half ends as failed, with the words kept', async () => {
  const f = fake(), [, r] = await saveLisp(f); f.clock.t += 60000;
  await f.db.collection('lisp-users').doc('web1').set({ sessionId: 's1', lastAnalysisError: { mode: 'connected', at: new Date(f.clock.t).toISOString() } });
  const [, d] = await f.run('getWebTest', { testId: r.testId }); assert.equal(d.lisp.status, 'failed'); assert.equal(d.lisp.words.length, 3);
  const g = fake(), [, q] = await saveLisp(g, { idToken: 'nope' }); g.clock.t += 21 * 60000;
  assert.equal((await g.run('getWebTest', { testId: q.testId }))[1].lisp.status, 'failed');
});
test('lisp: an app that cannot open it gets not found, uncounted, and the test stays free', async () => {
  const f = fake(), [, r] = await saveLisp(f);
  for (let i = 0; i < 12; i++) assert.equal((await f.run('claimWebTest', { idToken: 'alice', code: r.code }))[0], 404);
  assert.equal((await f.run('claimWebTest', { idToken: 'alice', code: r.code, programs: BOTH }))[0], 200);
});
test('expired, empty and unknown tests', async () => {
  const f = fake(), [, r] = await saveLisp(f); f.clock.t += 31 * 86400000;
  assert.equal((await f.run('claimWebTest', { idToken: 'alice', testId: r.testId, programs: BOTH }))[0], 404);
  assert.equal((await f.run('getWebTest', { testId: r.testId }))[0], 404);
  assert.equal((await f.run('saveWebTest', { program: 'lisp', words: [] }))[0], 400);
  assert.equal((await f.run('claimWebTest', { idToken: 'web1', testId: r.testId, programs: BOTH }))[0], 401);
});
test('emails point at the right page', async () => {
  const f = fake(), [, l] = await saveLisp(f), [, r] = await f.run('saveWebTest', { words: [{ word: 'red', quality: 1 }] });
  assert.equal((await f.run('emailWebTest', { testId: l.testId, email: 'a@b.co' }))[0], 200); assert.equal((await f.run('emailWebTest', { testId: r.testId, email: 'a@b.co' }))[0], 200);
  assert.equal(f.mails[0].subject, 'Your S sound result'); assert.ok(f.mails[0].html.includes('/lispspeechclinic/assessment-ready.html?t=' + l.testId));
  assert.equal(f.mails[1].subject, 'Your R sound result'); assert.ok(f.mails[1].text.includes('/therollracademy/assessment-ready.html?t=' + r.testId));
});
