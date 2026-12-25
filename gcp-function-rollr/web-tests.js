// Rhotacism web test without sign-in.
//
// The web page saves an anonymous result and gets back:
//   code    6 characters the person can paste in the app (App Store links are the same
//           for everyone, so they cannot carry one person's test)
//   testId  a long random id for links that CAN be personal (Play install referrer,
//           rollr://open?…&test=, the QR code shown on a computer)
// After sign-in the app claims the test with either one. The result is then written to
// users/{uid}.webAssessment, the same field the signed-in web test uses.
const crypto = require('crypto');

const ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ'; // no 0/O, 1/I/L
const TTL_DAYS = 30;
const MAX_MISSES_PER_HOUR = 10;
const MAX_EMAILS_PER_TEST = 2;

const str = (v, n) => String(v === undefined || v === null ? '' : v).slice(0, n);
const normalizeCode = (v) => str(v, 20).toUpperCase().replace(/[^A-Z0-9]/g, '');
const newCode = () => Array.from({ length: 6 }, () => ALPHABET[crypto.randomInt(ALPHABET.length)]).join('');
const isTestId = (v) => /^[a-f0-9]{32}$/.test(String(v || ''));
const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function cleanResult(b) {
  const wordResults = {};
  for (const w of (Array.isArray(b.words) ? b.words : []).slice(0, 40)) {
    const key = str((w || {}).word, 60).toLowerCase().replace(/[.~*/[\]]/g, '').trim();
    if (!key) continue;
    wordResults[key] = {
      heard: str(w.heard, 120), judgment: str(w.judgment, 60),
      quality: Math.max(0, Math.min(100, Math.round(Number(w.quality) || 0))),
      observation: str(w.observation, 300)
    };
  }
  const gri = Number(b.gri);
  return { griScore: Number.isFinite(gri) ? Math.max(0, Math.min(100, Math.round(gri))) : null, wordResults };
}

module.exports = function createWebTests({ admin, sendMail, now = () => Date.now() }) {
  const db = () => admin.firestore();
  const tests = () => db().collection('web-tests');

  async function findDoc({ testId, code }) {
    if (isTestId(testId)) {
      const q = await tests().where('testId', '==', testId).limit(1).get();
      return q.empty ? null : q.docs[0];
    }
    const c = normalizeCode(code);
    if (c.length !== 6) return null;
    const d = await tests().doc(c).get();
    return d.exists ? d : null;
  }
  const live = (doc) => doc && doc.data().expiresAt > now();

  // { action:'saveWebTest', gri, words:[…], posthogId?, sessionId?, recordingsBucket?, recordingsFolder? } → { code, testId }
  async function save(b) {
    const result = cleanResult(b);
    if (!Object.keys(result.wordResults).length) return [400, { error: 'No results' }];
    const rec = {
      ...result, source: 'web', testId: crypto.randomBytes(16).toString('hex'),
      posthogId: str(b.posthogId, 120) || null, sessionId: str(b.sessionId, 60) || null,
      recordingsBucket: str(b.recordingsBucket, 120) || null, recordingsFolder: str(b.recordingsFolder, 200) || null,
      createdAt: new Date(now()).toISOString(), expiresAt: now() + TTL_DAYS * 86400000,
      claimedBy: null, emailsSent: 0
    };
    for (let i = 0; i < 5; i++) {
      const code = newCode();
      try { await tests().doc(code).create(rec); return [200, { code, testId: rec.testId }]; }
      catch (e) { if (e.code !== 6) throw e; } // 6 = ALREADY_EXISTS: draw another code
    }
    return [500, { error: 'Try again' }];
  }

  // { action:'getWebTest', testId } → the result again, e.g. after scanning the QR code. Never by code.
  async function get(b) {
    const doc = isTestId(b.testId) ? await findDoc({ testId: b.testId }) : null;
    if (!live(doc)) return [404, { error: 'Not found' }];
    const d = doc.data();
    return [200, { code: doc.id, testId: d.testId, griScore: d.griScore, wordResults: d.wordResults }];
  }

  // { action:'claimWebTest', idToken, code | testId } → the result, now on the signed-in account.
  async function claim(b) {
    let user;
    try { user = await admin.auth().verifyIdToken(str(b.idToken, 5000)); } catch (e) { return [401, { error: 'Not signed in' }]; }
    if (user.firebase && user.firebase.sign_in_provider === 'anonymous') return [401, { error: 'Not signed in' }];

    const missRef = db().collection('web-test-misses').doc(user.uid);
    const miss = await missRef.get();
    const m = miss.exists && miss.data().since > now() - 3600000 ? miss.data() : { since: now(), count: 0 };
    if (m.count >= MAX_MISSES_PER_HOUR) return [429, { error: 'Too many tries' }];

    const found = await findDoc(b);
    if (!live(found)) {
      await missRef.set({ since: m.since, count: m.count + 1 });
      return [404, { error: 'Not found' }];
    }
    return db().runTransaction(async (tx) => {
      const ref = tests().doc(found.id);
      const d = (await tx.get(ref)).data();
      if (d.claimedBy && d.claimedBy !== user.uid) return [409, { error: 'Already used' }];
      const email = str(user.email, 200).toLowerCase();
      const webAssessment = {
        source: 'web', griScore: d.griScore, wordResults: d.wordResults, createdAt: d.createdAt,
        email: email || null, webUid: null, emailVerified: !!email,
        posthogId: d.posthogId, sessionId: d.sessionId,
        recordingsBucket: d.recordingsBucket, recordingsFolder: d.recordingsFolder
      };
      tx.update(ref, { claimedBy: user.uid, claimedAt: d.claimedAt || new Date(now()).toISOString() });
      tx.set(db().collection('users').doc(user.uid), { webAssessment }, { merge: true });
      return [200, { griScore: d.griScore, wordResults: d.wordResults, createdAt: d.createdAt }];
    });
  }

  // { action:'emailWebTest', testId, email } → sends the link back to this result.
  async function email(b) {
    const to = str(b.email, 200).trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) return [400, { error: 'Invalid email' }];
    const doc = isTestId(b.testId) ? await findDoc({ testId: b.testId }) : null;
    if (!live(doc)) return [404, { error: 'Not found' }];
    const allowed = await db().runTransaction(async (tx) => {
      const d = (await tx.get(doc.ref)).data();
      if ((d.emailsSent || 0) >= MAX_EMAILS_PER_TEST) return false;
      tx.update(doc.ref, { emailsSent: (d.emailsSent || 0) + 1, email: to });
      return true;
    });
    if (!allowed) return [429, { error: 'Already sent' }];
    const code = `${doc.id.slice(0, 3)} ${doc.id.slice(3)}`;
    const link = `https://topspeech.health/therollracademy/assessment-ready.html?t=${doc.data().testId}`;
    await sendMail({
      to, subject: 'Your R sound result',
      text: `Your R sound result is ready.\n\nOpen it on your phone: ${link}\n\nYour code for the app: ${code}\n\nThe link and code work for ${TTL_DAYS} days. If you did not ask for this, you can ignore this email.`,
      html: `<div style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;max-width:560px;margin:0 auto;padding:24px;color:#111">
<h2 style="margin:0 0 16px">Your R sound result is ready</h2>
<p>Open it on your phone to see the full result in the free app.</p>
<p style="margin:24px 0"><a href="${escapeHtml(link)}" style="background:#222;color:#fff;text-decoration:none;padding:14px 22px;border-radius:12px;display:inline-block;font-weight:600">See my result</a></p>
<p>Your code for the app: <strong style="font-size:20px;letter-spacing:2px">${code}</strong></p>
<p style="color:#666;font-size:13px">The link and code work for ${TTL_DAYS} days. If you did not ask for this, you can ignore this email.</p></div>`
    });
    return [200, { ok: true }];
  }

  const actions = { saveWebTest: save, getWebTest: get, claimWebTest: claim, emailWebTest: email };
  return {
    handles: (action) => Object.prototype.hasOwnProperty.call(actions, action),
    async run(body) {
      try { return await actions[body.action](body); }
      catch (e) { console.error(`${body.action} error:`, e.message); return [500, { error: 'Try again' }]; }
    }
  };
};
module.exports.normalizeCode = normalizeCode;
