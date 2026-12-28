// Web tests without sign-in: rhotacism, and lisp (`program: 'lisp'`). Both share one set of codes.
//
// The web page saves an anonymous result and gets back:
//   code    6 characters the person can paste in the app (App Store links are the same
//           for everyone, so they cannot carry one person's test)
//   testId  a long random id for links that CAN be personal (Play install referrer,
//           rollr://open?…&test=, the QR code shown on a computer)
// After sign-in the app claims the test with either one. The result is then written to
// users/{uid}.webAssessment, the same field the signed-in web test uses.
//
// Lisp: its report has two parts, and the second (sentences, free speech) can finish after the test was saved,
// even after the page is closed. The analysis function writes it to lisp-users/{webUid}.latestAssessment, so it
// is picked up from there whenever this test is read. The app keeps the result itself (lisp-users/{uid}
// .phaseSnapshots); here only lisp-users/{uid}.webAssessment is written.
const crypto = require('crypto');

const ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ'; // no 0/O, 1/I/L
const TTL_DAYS = 30;
const MAX_MISSES_PER_HOUR = 10;
const MAX_EMAILS_PER_TEST = 2;
const LISP_PART2_WAIT = 20 * 60000; // the second half is given up on after this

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

const score = (v) => { const n = Number(v); return Number.isFinite(n) ? Math.max(0, Math.min(100, Math.round(n))) : null; };
const list = (v, n) => (Array.isArray(v) ? v : []).slice(0, n).filter((x) => x && typeof x === 'object');

// The lisp report in the shape the apps keep it (GeminiResult.json): word rows, sentence rows, free speech.
function cleanLisp(b) {
  const words = list(b.words, 60).map((w) => ({
    word: str(w.word, 60).trim(), position: str(w.position, 30), heard: str(w.heard, 120), judgment: str(w.judgment, 60),
    quality: score(w.quality) || 0, observation: str(w.observation, 600), tip: str(w.tip, 400), tier: Number(w.tier) || 1
  })).filter((w) => w.word);
  const rows = list(b.rows, 20).map((r) => ({
    sentence: str(r.sentence, 300), judgment: str(r.judgment, 80), quality: score(r.quality) || 0, mistakes: str(r.mistakes, 800)
  })).filter((r) => r.sentence);
  const sp = b.spontaneous && typeof b.spontaneous === 'object' ? b.spontaneous : null;
  const notes = sp ? [].concat(sp.notes || []).slice(0, 12).map((n) => str(n, 400)).filter(Boolean) : [];
  const spontaneous = sp && (sp.summary || notes.length) ? { summary: str(sp.summary, 1500), notes } : null;
  // Same sum as the report: stress words (tier 5) and free speech don't count.
  const q = words.filter((w) => w.tier !== 5).concat(rows).map((r) => r.quality);
  const gri = score(b.gri);
  return { gri: gri !== null ? gri : (q.length ? Math.round(q.reduce((a, x) => a + x, 0) / q.length) : 0), words, rows, spontaneous };
}
// lisp-users/{uid}.latestAssessment keeps the same rows grouped in categories (1, 2, 5 words, 3 sentences, 4 free speech).
function lispFromCategories(a) {
  const cats = list(a.categories, 10);
  const of = (type) => cats.filter((c) => c.type === type);
  return cleanLisp({
    gri: a.gri,
    words: of('words').flatMap((c) => list(c.rows, 60).map((r) => ({ ...r, tier: r.tier || c.id }))),
    rows: of('sentences').flatMap((c) => list(c.rows, 20)),
    spontaneous: (of('spontaneous')[0] || {}).spontaneous
  });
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
  const isLisp = (d) => d.program === 'lisp';

  // The lisp report as it stands now. status: 'ready' | 'partial' (second half still coming) | 'failed' (it won't).
  async function lispNow(doc) {
    const d = doc.data();
    if (!d.lisp.partial) return { ...d.lisp, status: 'ready' };
    const saved = Date.parse(d.createdAt);
    const gone = now() - saved > LISP_PART2_WAIT;
    if (d.webUid) {
      const snap = await db().collection('lisp-users').doc(d.webUid).get();
      const u = snap.exists ? snap.data() : {};
      const a = u.latestAssessment;
      // Only the run this test belongs to: the same browser session, or else finished after it was saved.
      const same = !d.sessionId || !u.sessionId || u.sessionId === d.sessionId;
      // In a known session it can also have been finished a moment before the test was saved (page reloaded in between).
      const early = d.sessionId && u.sessionId === d.sessionId ? 10 * 60000 : 0;
      if (a && !a.partial && same && Date.parse(a.completedAt || '') >= saved - early) {
        const full = lispFromCategories(a);
        if (full.words.length) {
          await doc.ref.update({ lisp: { ...full, partial: false }, griScore: full.gri });
          return { ...full, partial: false, status: 'ready' };
        }
      }
      const e = u.lastAnalysisError;
      if (e && e.mode !== 'words' && same && Date.parse(e.at || '') >= saved) return { ...d.lisp, status: 'failed' };
    }
    return { ...d.lisp, status: gone ? 'failed' : 'partial' };
  }

  // { action:'saveWebTest', gri, words:[…], posthogId?, sessionId?, recordingsBucket?, recordingsFolder? } → { code, testId }
  // Lisp: { …, program:'lisp', words, rows, spontaneous, partial, idToken } (idToken: the page's anonymous sign-in,
  // which is where the analysis function files the second half).
  async function save(b) {
    const lisp = b.program === 'lisp' ? { ...cleanLisp(b), partial: !!b.partial } : null;
    const result = lisp ? { program: 'lisp', griScore: lisp.gri, lisp } : cleanResult(b);
    if (lisp ? !lisp.words.length : !Object.keys(result.wordResults).length) return [400, { error: 'No results' }];
    if (lisp) {
      result.webUid = null;
      if (b.idToken) try { result.webUid = (await admin.auth().verifyIdToken(str(b.idToken, 5000))).uid; } catch (e) { /* words only */ }
    }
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
    if (isLisp(d)) return [200, { program: 'lisp', code: doc.id, testId: d.testId, lisp: await lispNow(doc) }];
    return [200, { code: doc.id, testId: d.testId, griScore: d.griScore, wordResults: d.wordResults }];
  }

  // { action:'claimWebTest', idToken, code | testId } → the result, now on the signed-in account.
  // Apps that can open a lisp result say so with programs:['rhotacism','lisp']; older ones get "not found" and the
  // test stays unclaimed, so it still opens after an update. Asking again returns the finished second half.
  async function claim(b) {
    let user;
    try { user = await admin.auth().verifyIdToken(str(b.idToken, 5000)); } catch (e) { return [401, { error: 'Not signed in' }]; }
    if (user.firebase && user.firebase.sign_in_provider === 'anonymous') return [401, { error: 'Not signed in' }];

    const missRef = db().collection('web-test-misses').doc(user.uid);
    const miss = await missRef.get();
    const m = miss.exists && miss.data().since > now() - 3600000 ? miss.data() : { since: now(), count: 0 };
    if (m.count >= MAX_MISSES_PER_HOUR) return [429, { error: 'Too many tries' }];

    const found = await findDoc(b);
    if (live(found) && isLisp(found.data()) && !(Array.isArray(b.programs) && b.programs.includes('lisp'))) return [404, { error: 'Update the app' }];
    if (!live(found)) {
      await missRef.set({ since: m.since, count: m.count + 1 });
      return [404, { error: 'Not found' }];
    }
    const lisp = isLisp(found.data()) ? await lispNow(found) : null;
    return db().runTransaction(async (tx) => {
      const ref = tests().doc(found.id);
      const d = (await tx.get(ref)).data();
      if (d.claimedBy && d.claimedBy !== user.uid) return [409, { error: 'Already used' }];
      const email = str(user.email, 200).toLowerCase();
      if (lisp) {
        tx.update(ref, { claimedBy: user.uid, claimedAt: d.claimedAt || new Date(now()).toISOString() });
        tx.set(db().collection('lisp-users').doc(user.uid), { webAssessment: {
          source: 'web', testId: d.testId, gri: lisp.gri, partial: lisp.status !== 'ready', createdAt: d.createdAt, webUid: d.webUid || null,
          posthogId: d.posthogId, sessionId: d.sessionId, recordingsBucket: d.recordingsBucket, recordingsFolder: d.recordingsFolder
        } }, { merge: true });
        return [200, { program: 'lisp', testId: d.testId, createdAt: d.createdAt, lisp }];
      }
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
    const sound = isLisp(doc.data()) ? 'S' : 'R';
    const link = `https://topspeech.health/${sound === 'S' ? 'lispspeechclinic' : 'therollracademy'}/assessment-ready.html?t=${doc.data().testId}`;
    await sendMail({
      to, subject: `Your ${sound} sound result`,
      text: `Your ${sound} sound result is ready.\n\nOpen it on your phone: ${link}\n\nThe link works for ${TTL_DAYS} days. If you did not ask for this, you can ignore this email.`,
      html: `<div style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;max-width:560px;margin:0 auto;padding:24px;color:#111">
<h2 style="margin:0 0 16px">Your ${sound} result is ready</h2>
<p>Open this on your phone to see it and download the app.</p>
<p style="margin:24px 0"><a href="${escapeHtml(link)}" style="background:#0B0C0E;color:#fff;text-decoration:none;padding:15px 28px;border-radius:26px;display:inline-block;font-weight:600">See my result</a></p>
<p style="color:#666;font-size:13px">The link works for ${TTL_DAYS} days. If you did not ask for this, you can ignore this email.</p></div>`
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
