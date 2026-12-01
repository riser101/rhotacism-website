// SLP-verified lisp report ($39, Stripe) — backend for the results-page card
// in lispspeechclinic/assessment.html.
//
// PILOT (founder, 2026-12-01): every request goes to Mary Young, M.A., CCC-SLP.
// No state routing yet; the buyer's country/region (Vercel GeoIP) is stored on
// each order so routing can be added after the pilot.
//
//   POST ?action=intent   { email, consent, consentText, recordings, report, ... }
//        -> stores the order (Firestore slp-reviews/{orderId}) and its recordings
//           + report (Storage slp-reviews/{orderId}/), creates a $39 PaymentIntent,
//           returns { clientSecret, orderId }.
//   POST ?action=webhook  Stripe webhook (payment_intent.succeeded / .payment_failed)
//        -> marks the order paid (idempotent), emails the buyer a confirmation
//           and the founder the review request.
//
// Reviewer dashboard (topspeech.health/slp/), Firebase ID token in
// "Authorization: Bearer <token>"; allowed = email in SLP_EMAILS (verified) or a
// `slp: true` custom claim:
//   GET  ?action=queue           -> paid + completed orders (newest first)
//   GET  ?action=order&id=<id>   -> order + report + recordings
//   POST ?action=submit          { id, rows: [{ key, verdict, judgment, observation, note }],
//                                  practiceFirst, notes }
//        -> saves the review, emails the verified report to the buyer, marks completed.
//
// Env: STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET, SMTP_USER, SMTP_PASS, SLP_EMAILS,
//      NOTIFY_TO (default founder@topspeech.health), BUCKET, FIRESTORE_PROJECT_ID.

require('dotenv').config();
const crypto = require('crypto');
const functions = require('@google-cloud/functions-framework');
const admin = require('firebase-admin');
const nodemailer = require('nodemailer');
const Stripe = require('stripe');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const ffmpegPath = require('ffmpeg-static');

const PROJECT = process.env.FIRESTORE_PROJECT_ID || 'rollr-academy';
const BUCKET = process.env.BUCKET || 'rollr-academy.firebasestorage.app';
if (!admin.apps.length) admin.initializeApp({ projectId: PROJECT, storageBucket: BUCKET });

const stripe = process.env.STRIPE_SECRET_KEY ? new Stripe(process.env.STRIPE_SECRET_KEY) : null;
const WEBHOOK_SECRET = process.env.STRIPE_WEBHOOK_SECRET || '';
// ?test=1 orders run through Stripe test mode (no money moves). They are marked
// test and only ADMIN_EMAILS reviewers see them, never the SLP.
const stripeTest = process.env.STRIPE_TEST_SECRET_KEY ? new Stripe(process.env.STRIPE_TEST_SECRET_KEY) : null;
const TEST_WEBHOOK_SECRET = process.env.STRIPE_TEST_WEBHOOK_SECRET || '';
const ADMIN_EMAILS = (process.env.ADMIN_EMAILS || 'founder@topspeech.health')
  .split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
const SMTP_USER = process.env.SMTP_USER;
const SMTP_PASS = process.env.SMTP_PASS;
const NOTIFY_TO = process.env.NOTIFY_TO || 'founder@topspeech.health';
const REPLY_TO = process.env.REPLY_TO || 'founder@topspeech.health';

const SLP_EMAILS = (process.env.SLP_EMAILS || 'maryyoungslp@gmail.com')
  .split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
const APP_URL = 'https://apps.apple.com/app/id6751569088?ppid=25953659-1662-49e0-9bf3-036161ce27df';
const PRICE_CENTS = 3900;
// Short-lived signed links so <audio>/<video> on the reviewer page can stream the
// session's clips and face video straight from Storage (no auth header possible).
const MEDIA_SECRET = process.env.MEDIA_SECRET || '';
const SELF_URL = process.env.SELF_URL || 'https://slpreview-9267895976.us-central1.run.app';
// Reviewers get per-word audio and nose-to-chin video clips only, never the
// full-face session video (data minimisation; the buyer consented to sharing
// recordings with the SLP, and teens use this).
const MEDIA_OK = [/^recordings\/lispv3\/[^]+$/, /^slp-reviews\/[A-Za-z0-9_]+\/clips\/[0-9]+\.mp4$/];
function mediaUrl(path) {
  const exp = Date.now() + 6 * 3600 * 1000;
  const sig = crypto.createHmac('sha256', MEDIA_SECRET).update(path + '|' + exp).digest('hex');
  return `${SELF_URL}/?action=media&p=${encodeURIComponent(path)}&e=${exp}&s=${sig}`;
}
const SLP = { id: 'mary-young', name: 'Mary Young', creds: 'M.A., CCC-SLP' };
const MAX_BODY_BYTES = 20 * 1024 * 1024;
const ORIGINS = [
  /^https:\/\/(www\.)?topspeech\.health$/,
  /^https:\/\/[a-z0-9-]+-yousuf-syeds-projects\.vercel\.app$/,
  /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/,
];

const transporter = (SMTP_USER && SMTP_PASS)
  ? nodemailer.createTransport({ host: 'mail.privateemail.com', port: 465, secure: true, auth: { user: SMTP_USER, pass: SMTP_PASS } })
  : null;

function cors(req, res) {
  const o = req.get('origin') || '';
  if (ORIGINS.some((r) => r.test(o))) {
    res.set('Access-Control-Allow-Origin', o);
    res.set('Vary', 'Origin');
  }
  res.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.set('Access-Control-Allow-Headers', 'Content-Type, Authorization');
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const str = (v, n) => String(v == null ? '' : v).trim().slice(0, n);

function dueText(due, tz) {
  try {
    return due.toLocaleString('en-US', { timeZone: tz || 'America/New_York', weekday: 'long', hour: 'numeric', minute: '2-digit' });
  } catch (e) {
    return due.toLocaleString('en-US', { timeZone: 'America/New_York', weekday: 'long', hour: 'numeric', minute: '2-digit' }) + ' ET';
  }
}

async function createIntent(body) {
  const test = body.test === true;
  const sc = test ? stripeTest : stripe;
  if (!sc) return [503, { error: 'Payments are not open yet.' }];
  const email = str(body.email, 200).toLowerCase();
  if (!EMAIL_RE.test(email)) return [400, { error: 'Enter a valid email.' }];
  if (body.consent !== true) return [400, { error: 'Consent is required to share your recordings.' }];
  const recordings = body.recordings && typeof body.recordings === 'object' ? body.recordings : {};
  const words = Object.keys(recordings);
  if (!words.length) return [400, { error: 'We can’t find your recordings. Take the test on this device first.' }];

  const orderId = 'slp_' + crypto.randomBytes(8).toString('hex');
  const geo = { country: str(body.country, 2).toUpperCase(), region: str(body.region, 8).toUpperCase(), tz: str(body.tz, 64) };

  // Recordings + report go to Storage first, so a paid order always has them.
  const bucket = admin.storage().bucket();
  const base = `slp-reviews/${orderId}`;
  await Promise.all([
    bucket.file(`${base}/recordings.json`).save(JSON.stringify(recordings), { contentType: 'application/json', resumable: false }),
    bucket.file(`${base}/report.json`).save(JSON.stringify(body.report || null), { contentType: 'application/json', resumable: false }),
  ]);

  const pi = await sc.paymentIntents.create({
    amount: PRICE_CENTS,
    currency: 'usd',
    payment_method_types: ['card', 'link'],
    receipt_email: email,
    description: 'Lisp report verification by a licensed speech-language pathologist',
    statement_descriptor_suffix: 'SLP REVIEW',
    metadata: { orderId, product: 'slp_verified_report', slp: SLP.id, country: geo.country, region: geo.region, test: String(test) },
  });

  const ident = body.identity && typeof body.identity === 'object' ? body.identity : {};
  await admin.firestore().collection('slp-reviews').doc(orderId).set({
    status: 'pending',
    slp: SLP.id,
    email,
    firstName: str(body.firstName, 80),
    geo,
    consent: { text: str(body.consentText, 600), at: admin.firestore.FieldValue.serverTimestamp() },
    paymentIntent: pi.id,
    amountCents: PRICE_CENTS,
    words: words.length,
    files: { recordings: `gs://${BUCKET}/${base}/recordings.json`, report: `gs://${BUCKET}/${base}/report.json` },
    identity: { uid: str(ident.uid, 128), sessionId: str(ident.sessionId, 128), posthogId: str(ident.posthogId, 128), authUserId: str(ident.authUserId, 128) },
    test,
    createdAt: admin.firestore.FieldValue.serverTimestamp(),
  });
  return [200, { clientSecret: pi.client_secret, orderId }];
}

async function sendMail(opts) {
  if (!transporter) { console.warn('SMTP not configured; skipped mail to', opts.to); return; }
  await transporter.sendMail({ from: `"TopSpeech Health" <${SMTP_USER}>`, replyTo: REPLY_TO, ...opts });
}

async function onPaid(pi) {
  const orderId = pi.metadata && pi.metadata.orderId;
  if (!orderId) return;
  const ref = admin.firestore().collection('slp-reviews').doc(orderId);
  const due = new Date(Date.now() + 24 * 3600 * 1000);
  // Idempotent: Stripe retries webhooks; only the first success sends mail.
  const order = await admin.firestore().runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return null;
    const d = snap.data();
    if (d.status === 'paid') return null;
    tx.update(ref, { status: 'paid', paidAt: admin.firestore.FieldValue.serverTimestamp(), dueAt: due, amountReceived: pi.amount_received || pi.amount });
    return d;
  });
  if (!order) return;

  const first = order.firstName ? order.firstName.split(/\s+/)[0] : '';
  const when = dueText(due, order.geo && order.geo.tz);
  const tag = order.test ? '[TEST] ' : '';
  await sendMail({
    to: order.email,
    subject: `${tag}Mary Young is checking your lisp report`,
    text: [
      `Hi ${first || 'there'},`,
      '',
      `Your payment of $39 went through and your report is with ${SLP.name}, ${SLP.creds}.`,
      '',
      'She will listen to your recordings, check each observation, and add her own notes.',
      '',
      `Your verified report arrives at this address by ${when}.`,
      '',
      'If anything looks off, reply to this email and a person will answer.',
      '',
      'TopSpeech Health',
    ].join('\n'),
  });
  await sendMail({
    to: NOTIFY_TO,
    subject: `${tag}New SLP review: ${order.email} (due ${when} buyer time)`,
    text: [
      `Order: ${orderId}`,
      `Buyer: ${order.email}${order.firstName ? ' (' + order.firstName + ')' : ''}`,
      `Location: ${order.geo.country || '?'} ${order.geo.region || ''} (${order.geo.tz || 'tz unknown'})`,
      `Words recorded: ${order.words}`,
      `Due: ${due.toISOString()}`,
      `Recordings: ${order.files.recordings}`,
      `Report: ${order.files.report}`,
      `Stripe: https://dashboard.stripe.com/${order.test ? 'test/' : ''}payments/${pi.id}`,
      '',
      'Pilot: every request goes to Mary Young.',
    ].join('\n'),
  });
}

async function webhook(req, res) {
  if (!stripe || !WEBHOOK_SECRET) return res.status(503).send('not configured');
  let event = null;
  for (const secret of [WEBHOOK_SECRET, TEST_WEBHOOK_SECRET].filter(Boolean)) {
    try { event = stripe.webhooks.constructEvent(req.rawBody, req.get('stripe-signature'), secret); break; } catch (e) { /* try the next */ }
  }
  if (!event) return res.status(400).send('bad signature');
  try {
    const pi = event.data.object;
    if (event.type === 'payment_intent.succeeded' && pi.metadata && pi.metadata.product === 'slp_verified_report') {
      await onPaid(pi);
    } else if (event.type === 'payment_intent.payment_failed' && pi.metadata && pi.metadata.orderId) {
      await admin.firestore().collection('slp-reviews').doc(pi.metadata.orderId)
        .set({ status: 'failed', failedAt: admin.firestore.FieldValue.serverTimestamp() }, { merge: true });
    }
    res.status(200).send('ok');
  } catch (e) {
    console.error('webhook error', e);
    res.status(500).send('error'); // Stripe retries
  }
}

// ---------------------------------------------------------------------------
// Reviewer dashboard
// ---------------------------------------------------------------------------
async function reviewer(req) {
  const m = /^Bearer (.+)$/.exec(req.get('authorization') || '');
  if (!m) return null;
  // Local end-to-end tests only: SLP_TEST_TOKEN is never set on the deployed function.
  const testToken = process.env.SLP_TEST_TOKEN || '';
  if (testToken.length >= 32 && m[1] === testToken) return { uid: 'local-test', email: 'local-test@topspeech.health', admin: true };
  try {
    const d = await admin.auth().verifyIdToken(m[1]);
    const email = String(d.email || '').toLowerCase();
    const admin_ = !!(email && d.email_verified && ADMIN_EMAILS.includes(email));
    if (d.slp === true) return { uid: d.uid, email: email || d.uid, admin: admin_ };
    if (email && d.email_verified && (SLP_EMAILS.includes(email) || admin_)) return { uid: d.uid, email, admin: admin_ };
  } catch (e) { /* invalid/expired token */ }
  return null;
}

// One flat list of reviewable lines from the stored analysis result.
function reportRows(report) {
  const rows = [];
  const cats = (report && Array.isArray(report.categories)) ? report.categories : [];
  cats.forEach((c) => {
    (Array.isArray(c.rows) ? c.rows : []).forEach((r, i) => {
      const isSentence = !!r.sentence;
      rows.push({
        key: `${c.id}:${i}`,
        category: c.title || '',
        label: isSentence ? r.sentence : (r.word || ''),
        position: r.position || '',
        judgment: r.judgment || '',
        observation: isSentence ? (r.mistakes || '') : (r.observation || ''),
        audioKey: isSentence ? r.sentence : r.word,
      });
    });
  });
  return rows;
}
function spontaneous(report) {
  const cats = (report && Array.isArray(report.categories)) ? report.categories : [];
  const c = cats.find((x) => x.type === 'spontaneous' && x.spontaneous);
  return c ? { summary: c.spontaneous.summary || '', notes: c.spontaneous.notes || [] } : null;
}
async function readJson(path) {
  try {
    const [buf] = await admin.storage().bucket().file(path).download();
    return JSON.parse(buf.toString('utf8'));
  } catch (e) { return null; }
}
const gsPath = (u) => String(u || '').replace(/^gs:\/\/[^/]+\//, '');
const tsIso = (v) => (v && typeof v.toDate === 'function') ? v.toDate().toISOString() : (v instanceof Date ? v.toISOString() : (v || null));

async function listQueue(who) {
  const snap = await admin.firestore().collection('slp-reviews').where('status', 'in', ['paid', 'completed']).limit(300).get();
  const out = snap.docs.map((d) => {
    const o = d.data();
    return {
      id: d.id, status: o.status, firstName: o.firstName || '', geo: o.geo || {}, words: o.words || 0, test: !!o.test,
      paidAt: tsIso(o.paidAt), dueAt: tsIso(o.dueAt), completedAt: tsIso(o.completedAt), reviewer: o.review ? o.review.by : '',
    };
  });
  out.sort((a, b) => String(b.paidAt || '').localeCompare(String(a.paidAt || '')));
  return who && who.admin ? out : out.filter((o) => !o.test);
}

async function getOrder(id, who) {
  const snap = await admin.firestore().collection('slp-reviews').doc(id).get();
  if (!snap.exists) return null;
  const o = snap.data();
  if (!['paid', 'completed'].includes(o.status)) return null;
  if (o.test && !(who && who.admin)) return null;
  const [report, recordings, media] = await Promise.all([
    readJson(gsPath(o.files && o.files.report)), readJson(gsPath(o.files && o.files.recordings)), sessionMedia(o.identity || {}),
  ]);
  const rows = reportRows(report);
  // Clips that exist in Storage don't need the browser's base64 copy.
  const recs = recordings || {};
  const keep = {};
  rows.forEach((r) => { if (!media.clips[r.audioKey] && recs[r.audioKey]) keep[r.audioKey] = recs[r.audioKey]; });
  return {
    id, status: o.status, firstName: o.firstName || '', geo: o.geo || {}, test: !!o.test,
    paidAt: tsIso(o.paidAt), dueAt: tsIso(o.dueAt), completedAt: tsIso(o.completedAt),
    rows, spontaneous: spontaneous(report), recordings: keep, review: o.review || null,
    media: { ...media, mouthClips: (o.mouthClips && o.mouthClipsV === 2) ? Object.fromEntries(Object.entries(o.mouthClips).map(([w, p]) => [w, mediaUrl(p)])) : null },
  };
}

// Every take is also uploaded to Storage during the test (recordings/lispv3/<user>/,
// metadata.sessionId), including the free-speech passage the browser never keeps,
// and the consented face video + per-item marks (recordings/lispv3-video/<user>/).
async function sessionMedia(ident) {
  const out = { clips: {}, passage: null, hasVideo: false };
  if (!MEDIA_SECRET) return out;
  const sid = ident.sessionId || '';
  const user = ident.posthogId ? `ph_${ident.posthogId}` : (sid ? `anon_${sid}` : '');
  if (!user || !sid) return out;
  const bucket = admin.storage().bucket();
  try {
    const [files] = await bucket.getFiles({ prefix: `recordings/lispv3/${user}/` });
    const latest = {};
    for (const f of files) {
      const md = (f.metadata && f.metadata.metadata) || {};
      if (md.sessionId !== sid || !md.word) continue;
      const t = f.metadata.timeCreated || '';
      if (!latest[md.word] || t > latest[md.word].t) latest[md.word] = { t, name: f.name };
    }
    for (const [word, v] of Object.entries(latest)) {
      if (/^tell me about your weekend/i.test(word)) out.passage = { word, url: mediaUrl(v.name) };
      else out.clips[word] = mediaUrl(v.name);
    }
  } catch (e) { console.warn('clips lookup failed', e.message); }
  try {
    const [vfiles] = await bucket.getFiles({ prefix: `recordings/lispv3-video/${user}/` });
    const man = vfiles.filter((f) => f.name.endsWith('.json') && f.name.includes(`_${sid}_face`)).sort((a, b) => a.name < b.name ? 1 : -1)[0];
    if (man) {
      const [buf] = await man.download();
      const m = JSON.parse(buf.toString('utf8'));
      const segs = (Array.isArray(m.segments) && m.segments.length ? m.segments : [{ file: m.video, startMs: 0 }]);
      out.hasVideo = segs.length > 0;
    }
  } catch (e) { console.warn('video lookup failed', e.message); }
  return out;
}

// Per-word clips for the reviewer: the consented session face video cropped to
// nose-to-chin (eyes out), cut at each take's marks, muxed with that take's audio.
// The crop follows the face box BlazeFace logged for each take (normalised
// fh/cx/cy/mouthY); takes without a face use the session median, and if the
// camera never saw a face, the lower half of the frame.
function ff(args) {
  return new Promise((resolve, reject) => execFile(ffmpegPath, ['-hide_banner', '-loglevel', 'error', '-y', ...args], { maxBuffer: 1 << 26 },
    (e, so, se) => (e ? reject(new Error(String(se || e.message).slice(-400))) : resolve())));
}
const median = (a) => { const s = a.slice().sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : null; };
function mouthCrop(f, W, H) {
  const even = (n) => Math.max(2, Math.floor(n / 2) * 2);
  if (!f) return { x: 0, y: even(H * 0.5), w: even(W), h: even(H * 0.5) };
  const fh = f.fh * H;
  // Box centre ~ between eyes and nose tip; mouth keypoint ~0.25 fh below it.
  // Top sits just above the nose tip, ~0.12 fh under the eyes.
  const top = Math.max((f.cy + 0.04 * f.fh) * H, f.mouthY * H - 0.21 * fh);
  const bottom = Math.min(H, f.mouthY * H + 0.34 * fh);
  const w = Math.min(W, fh * 1.2), cx = f.cx * W;
  const x = Math.min(Math.max(0, cx - w / 2), W - w);
  return { x: even(x), y: even(top), w: even(w), h: even(Math.max(2, bottom - top)) };
}
async function buildClips(user, sid, saveClip) {
  const bucket = admin.storage().bucket();
  const [vfiles] = await bucket.getFiles({ prefix: `recordings/lispv3-video/${user}/` });
  const man = vfiles.filter((f) => f.name.endsWith('.json') && f.name.includes(`_${sid}_face`)).sort((a, b) => (a.name < b.name ? 1 : -1))[0];
  if (!man) return {};
  const m = JSON.parse((await man.download())[0].toString('utf8'));
  const W = m.width || 640, H = m.height || 480;
  const segs = (Array.isArray(m.segments) && m.segments.length ? m.segments : [{ file: m.video, startMs: 0 }]);
  const marks = {};
  (m.marks || []).forEach((k) => { if (k && k.word && k.kept !== false && k.end > k.start) marks[k.word] = k; });
  const faces = Object.values(marks).map((k) => k.framing && k.framing.last).filter((f) => f && f.fh > 0);
  const fallback = faces.length ? { fh: median(faces.map((f) => f.fh)), cx: median(faces.map((f) => f.cx)), cy: median(faces.map((f) => f.cy)), mouthY: median(faces.map((f) => f.mouthY)) } : null;
  const [afiles] = await bucket.getFiles({ prefix: `recordings/lispv3/${user}/` });
  const audio = {};
  for (const f of afiles) {
    const md = (f.metadata && f.metadata.metadata) || {};
    if (md.sessionId !== sid || !md.word) continue;
    const t = f.metadata.timeCreated || '';
    if (!audio[md.word] || t > audio[md.word].t) audio[md.word] = { t, name: f.name };
  }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'slp-'));
  const out = {};
  try {
    // MediaRecorder WebM has no cues, so re-encode each segment once (keyframe
    // every 0.5 s) to make the per-word seeks fast and exact. Never leaves the box.
    const local = [];
    for (let i = 0; i < segs.length; i++) {
      const src = path.join(tmp, `seg${i}.webm`), dst = path.join(tmp, `seg${i}.mp4`);
      await bucket.file(segs[i].file).download({ destination: src });
      await ff(['-i', src, '-an', '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '18', '-g', '15', dst]);
      fs.unlinkSync(src);
      local.push({ file: dst, startMs: segs[i].startMs || 0 });
    }
    let n = 0;
    for (const [word, k] of Object.entries(marks)) {
      const seg = local.filter((s) => k.start >= s.startMs).sort((a, b) => b.startMs - a.startMs)[0];
      if (!seg) continue;
      const face = (k.framing && k.framing.last && k.framing.last.fh > 0) ? k.framing.last : fallback;
      const c = mouthCrop(face, W, H);
      const pre = 0.25, startS = Math.max(0, (k.start - seg.startMs) / 1000 - pre), durS = (k.end - k.start) / 1000 + pre + 0.6;
      const args = ['-ss', startS.toFixed(3), '-t', durS.toFixed(3), '-i', seg.file];
      const a = audio[word];
      if (a) {
        const af = path.join(tmp, `a${n}.webm`);
        await bucket.file(a.name).download({ destination: af });
        args.push('-itsoffset', String(pre), '-i', af, '-map', '0:v:0', '-map', '1:a:0', '-c:a', 'aac', '-b:a', '96k');
      }
      const dst = path.join(tmp, `c${n}.mp4`);
      args.push('-vf', `crop=${c.w}:${c.h}:${c.x}:${c.y},scale=480:-2`, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '24', '-movflags', '+faststart', dst);
      try {
        await ff(args);
        out[word] = await saveClip(n, dst);
      } catch (e) { console.warn('clip failed', word, e.message); }
      n++;
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  return out;
}
async function prepareClips(id) {
  const ref = admin.firestore().collection('slp-reviews').doc(id);
  const o = (await ref.get()).data();
  if (!o) throw new Error('order not found');
  if (o.mouthClips && o.mouthClipsV === 2) return o.mouthClips;
  const ident = o.identity || {};
  const sid = ident.sessionId || '';
  const user = ident.posthogId ? `ph_${ident.posthogId}` : (sid ? `anon_${sid}` : '');
  if (!user || !sid) return {};
  const bucket = admin.storage().bucket();
  const out = await buildClips(user, sid, async (n, file) => {
    const gs = `slp-reviews/${id}/clips/${n}.mp4`;
    await bucket.upload(file, { destination: gs, metadata: { contentType: 'video/mp4' }, resumable: false });
    return gs;
  });
  await ref.set({ mouthClips: out, mouthClipsV: 2, mouthClipsAt: admin.firestore.FieldValue.serverTimestamp() }, { merge: true });
  return out;
}

async function streamMedia(req, res) {
  const p = String(req.query.p || ''), e = Number(req.query.e || 0), s = String(req.query.s || '');
  if (!MEDIA_SECRET || !p || !e || Date.now() > e || !MEDIA_OK.some((r) => r.test(p)) || p.includes('..')) return res.status(403).send('forbidden');
  const want = crypto.createHmac('sha256', MEDIA_SECRET).update(p + '|' + e).digest('hex');
  if (want.length !== s.length || !crypto.timingSafeEqual(Buffer.from(want), Buffer.from(s))) return res.status(403).send('forbidden');
  const file = admin.storage().bucket().file(p);
  let meta;
  try { [meta] = await file.getMetadata(); } catch (err) { return res.status(404).send('not found'); }
  const size = Number(meta.size || 0);
  res.set('Content-Type', meta.contentType || 'application/octet-stream');
  res.set('Accept-Ranges', 'bytes');
  res.set('Cache-Control', 'private, max-age=3600');
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.get('range') || '');
  if (m && size) {
    const start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2] || 0));
    const end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
    if (start > end || start >= size) { res.set('Content-Range', `bytes */${size}`); return res.status(416).end(); }
    res.status(206).set('Content-Range', `bytes ${start}-${end}/${size}`).set('Content-Length', String(end - start + 1));
    return file.createReadStream({ start, end }).on('error', () => res.end()).pipe(res);
  }
  if (size) res.set('Content-Length', String(size));
  res.status(200);
  file.createReadStream().on('error', () => res.end()).pipe(res);
}

const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const JUDGMENTS = ['Accurate', 'Interdental lisp', 'Dentalized lisp', 'Lateral lisp', 'Palatal lisp', 'Other'];

function verifiedEmail(first, rows, review) {
  const byKey = {};
  review.rows.forEach((r) => { byKey[r.key] = r; });
  const confirmed = review.rows.filter((r) => r.verdict === 'correct').length;
  const corrected = review.rows.length - confirmed;
  const lines = rows.map((r) => {
    const v = byKey[r.key] || {};
    const ok = v.verdict === 'correct';
    const check = ok
      ? '<span style="color:#1F7A3F;font-weight:600">&#10003; Confirmed</span>'
      : `<span style="color:#93590F;font-weight:600">Corrected:</span> ${esc(v.judgment)}${v.observation ? '<br><span style="color:#374151">' + esc(v.observation) + '</span>' : ''}`;
    const note = v.note ? `<div style="margin-top:6px;color:#374151"><i>Mary:</i> ${esc(v.note)}</div>` : '';
    return `<tr><td style="padding:10px 8px;border-top:1px solid #EEF0F2;vertical-align:top;font-weight:700">${esc(r.label)}</td>`
      + `<td style="padding:10px 8px;border-top:1px solid #EEF0F2;vertical-align:top;color:#4B5563">${esc(r.judgment)}${r.observation ? '<br>' + esc(r.observation) : ''}</td>`
      + `<td style="padding:10px 8px;border-top:1px solid #EEF0F2;vertical-align:top">${check}${note}</td></tr>`;
  }).join('');
  const html = `<!doctype html><html><body style="margin:0;background:#F3F4F6;font-family:Inter,Arial,sans-serif;color:#111318">
<div style="max-width:640px;margin:0 auto;padding:24px 16px">
<div style="background:#fff;border:1px solid #E5E7EB;border-radius:12px;padding:28px 24px">
<p style="margin:0 0 14px;font-size:15px;line-height:1.6">Hi ${esc(first || 'there')},</p>
<p style="margin:0 0 14px;font-size:15px;line-height:1.6">${esc(SLP.name)}, ${esc(SLP.creds)}, listened to your recordings and checked each observation in your lisp report. She confirmed ${confirmed} and corrected ${corrected}.</p>
<table role="presentation" cellspacing="0" cellpadding="0" style="width:100%;border-collapse:collapse;font-size:13.5px;line-height:1.5">
<tr><th align="left" style="padding:8px;font-size:11px;letter-spacing:.06em;color:#6B7280;text-transform:uppercase">Word</th><th align="left" style="padding:8px;font-size:11px;letter-spacing:.06em;color:#6B7280;text-transform:uppercase">Our report</th><th align="left" style="padding:8px;font-size:11px;letter-spacing:.06em;color:#6B7280;text-transform:uppercase">Mary's check</th></tr>
${lines}</table>
${review.notes ? `<div style="margin-top:18px;padding:16px;background:#F8FAFC;border:1px solid #E5E7EB;border-radius:10px;font-size:15px;line-height:1.6"><b>Notes from Mary</b><div style="white-space:pre-line;margin-top:4px">${esc(review.notes)}</div></div>` : ''}
<p style="margin:22px 0 0;font-size:14px;line-height:1.6"><b>${esc(SLP.name)}, ${esc(SLP.creds)}</b><br><span style="color:#4B5563">Licensed speech-language pathologist</span></p>
<p style="margin:18px 0 0;font-size:14px;line-height:1.6">Practice every day in the <a href="${APP_URL}" style="color:#0F172A">TopSpeech app</a>. Questions? Reply to this email and a person will answer.</p>
</div>
<p style="margin:14px 4px 0;font-size:11.5px;line-height:1.5;color:#6B7280">This review covers the recordings from your free lisp test. It is educational and does not replace an in-person visit with a speech-language pathologist.</p>
</div></body></html>`;
  const text = [
    `Hi ${first || 'there'},`, '',
    `${SLP.name}, ${SLP.creds}, listened to your recordings and checked each observation in your lisp report. She confirmed ${confirmed} and corrected ${corrected}.`, '',
    ...rows.map((r) => {
      const v = byKey[r.key] || {};
      return `- ${r.label}: ${v.verdict === 'correct' ? 'Confirmed' : 'Corrected to ' + v.judgment + (v.observation ? ' (' + v.observation + ')' : '')}${v.note ? ' | Mary: ' + v.note : ''}`;
    }),
    ...(review.notes ? ['', 'Notes from Mary:', review.notes] : []), '',
    `${SLP.name}, ${SLP.creds}`, 'Licensed speech-language pathologist', '',
    'This review covers the recordings from your free lisp test. It is educational and does not replace an in-person visit with a speech-language pathologist.',
  ].join('\n');
  return { html, text };
}

async function submitReview(who, body) {
  const id = str(body.id, 64);
  const ref = admin.firestore().collection('slp-reviews').doc(id);
  const snap = await ref.get();
  if (!snap.exists) return [404, { error: 'Order not found.' }];
  const o = snap.data();
  if (o.test && !who.admin) return [404, { error: 'Order not found.' }];
  if (o.status === 'completed') return [409, { error: 'This report was already sent.' }];
  if (o.status !== 'paid') return [400, { error: 'This order is not paid.' }];
  const report = await readJson(gsPath(o.files && o.files.report));
  const rows = reportRows(report);
  const given = {};
  (Array.isArray(body.rows) ? body.rows : []).forEach((r) => { if (r && r.key) given[String(r.key)] = r; });
  const clean = [];
  for (const r of rows) {
    const g = given[r.key];
    if (!g || !['correct', 'incorrect'].includes(g.verdict)) return [400, { error: `Mark "${r.label}" as correct or needs a fix.` }];
    const row = { key: r.key, verdict: g.verdict, note: str(g.note, 1000) };
    if (g.verdict === 'incorrect') {
      row.judgment = JUDGMENTS.includes(g.judgment) ? g.judgment : 'Other';
      row.observation = str(g.observation, 1000);
      if (!row.observation) return [400, { error: `Add the corrected observation for "${r.label}".` }];
    }
    clean.push(row);
  }
  const review = { rows: clean, notes: str(body.notes, 4000), by: who.email };

  // Claim the order first so a double click can't send twice.
  const claimed = await admin.firestore().runTransaction(async (tx) => {
    const s = await tx.get(ref);
    if (s.data().status !== 'paid') return false;
    tx.update(ref, { status: 'completed', review, completedAt: admin.firestore.FieldValue.serverTimestamp() });
    return true;
  });
  if (!claimed) return [409, { error: 'This report was already sent.' }];

  const first = o.firstName ? o.firstName.split(/\s+/)[0] : '';
  const mail = verifiedEmail(first, rows, review);
  const tag = o.test ? '[TEST] ' : '';
  try {
    await sendMail({ to: o.email, subject: `${tag}Your lisp report, checked by ${SLP.name}, ${SLP.creds}`, html: mail.html, text: mail.text });
    await ref.update({ emailedAt: admin.firestore.FieldValue.serverTimestamp() });
  } catch (e) {
    console.error('report email failed', id, e);
    await ref.update({ status: 'paid', emailError: String(e.message || e).slice(0, 300) });
    return [502, { error: 'The review was saved but the email failed. Try sending again.' }];
  }
  await sendMail({ to: NOTIFY_TO, subject: `${tag}Review sent: ${o.email} (by ${who.email})`, text: `Order ${id} reviewed by ${who.email} and emailed to ${o.email}.` }).catch(() => {});
  return [200, { ok: true }]; // never hand the buyer's contact details to the reviewer
}

module.exports._buildClips = buildClips;
functions.http('slpReview', async (req, res) => {
  const action = (req.query && req.query.action) || '';
  if (action === 'webhook') return webhook(req, res);
  if (action === 'media' && req.method === 'GET') return streamMedia(req, res);
  cors(req, res);
  if (req.method === 'OPTIONS') return res.status(204).send('');
  try {
    if (['queue', 'order', 'submit', 'prepare'].includes(action)) {
      const who = await reviewer(req);
      if (!who) return res.status(403).json({ error: 'This account doesn\u2019t have reviewer access.' });
      if (action === 'queue' && req.method === 'GET') return res.json({ reviewer: who.email, orders: await listQueue(who) });
      if (action === 'order' && req.method === 'GET') {
        const o = await getOrder(str(req.query.id, 64), who);
        return o ? res.json(o) : res.status(404).json({ error: 'Order not found.' });
      }
      if (action === 'prepare' && req.method === 'POST') {
        const id = str((req.body || {}).id, 64);
        const o = await getOrder(id, who); // enforces access (test orders: admins only)
        if (!o) return res.status(404).json({ error: 'Order not found.' });
        const clips = await prepareClips(id);
        return res.json({ ok: true, clips: Object.keys(clips).length });
      }
      if (action === 'submit' && req.method === 'POST') {
        const [code, out] = await submitReview(who, req.body || {});
        return res.status(code).json(out);
      }
      return res.status(405).json({ error: 'method' });
    }
    if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' });
    if (Number(req.get('content-length') || 0) > MAX_BODY_BYTES) return res.status(413).json({ error: 'Too large' });
    if (action === 'intent') {
      const [code, out] = await createIntent(req.body || {});
      return res.status(code).json(out);
    }
    return res.status(404).json({ error: 'unknown action' });
  } catch (e) {
    console.error(action, e);
    return res.status(500).json({ error: 'Something went wrong. Try again.' });
  }
});
