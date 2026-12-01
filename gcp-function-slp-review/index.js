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
// Env: STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET, SMTP_USER, SMTP_PASS,
//      NOTIFY_TO (default founder@topspeech.health), BUCKET, FIRESTORE_PROJECT_ID.

require('dotenv').config();
const crypto = require('crypto');
const functions = require('@google-cloud/functions-framework');
const admin = require('firebase-admin');
const nodemailer = require('nodemailer');
const Stripe = require('stripe');

const PROJECT = process.env.FIRESTORE_PROJECT_ID || 'rollr-academy';
const BUCKET = process.env.BUCKET || 'rollr-academy.firebasestorage.app';
if (!admin.apps.length) admin.initializeApp({ projectId: PROJECT, storageBucket: BUCKET });

const stripe = process.env.STRIPE_SECRET_KEY ? new Stripe(process.env.STRIPE_SECRET_KEY) : null;
const WEBHOOK_SECRET = process.env.STRIPE_WEBHOOK_SECRET || '';
const SMTP_USER = process.env.SMTP_USER;
const SMTP_PASS = process.env.SMTP_PASS;
const NOTIFY_TO = process.env.NOTIFY_TO || 'founder@topspeech.health';
const REPLY_TO = process.env.REPLY_TO || 'founder@topspeech.health';

const PRICE_CENTS = 3900;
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
  res.set('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.set('Access-Control-Allow-Headers', 'Content-Type');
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
  if (!stripe) return [503, { error: 'Payments are not open yet.' }];
  const email = str(body.email, 200).toLowerCase();
  if (!EMAIL_RE.test(email)) return [400, { error: 'Enter a valid email.' }];
  if (body.consent !== true) return [400, { error: 'Consent is required to share your recordings.' }];
  const recordings = body.recordings && typeof body.recordings === 'object' ? body.recordings : {};
  const words = Object.keys(recordings);
  if (!words.length) return [400, { error: 'We can’t find your recordings. Take the test on this device first.' }];

  const orderId = 'slp_' + crypto.randomBytes(8).toString('hex');
  const test = body.test === true;
  const geo = { country: str(body.country, 2).toUpperCase(), region: str(body.region, 8).toUpperCase(), tz: str(body.tz, 64) };

  // Recordings + report go to Storage first, so a paid order always has them.
  const bucket = admin.storage().bucket();
  const base = `slp-reviews/${orderId}`;
  await Promise.all([
    bucket.file(`${base}/recordings.json`).save(JSON.stringify(recordings), { contentType: 'application/json', resumable: false }),
    bucket.file(`${base}/report.json`).save(JSON.stringify(body.report || null), { contentType: 'application/json', resumable: false }),
  ]);

  const pi = await stripe.paymentIntents.create({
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
  let event;
  try {
    event = stripe.webhooks.constructEvent(req.rawBody, req.get('stripe-signature'), WEBHOOK_SECRET);
  } catch (e) {
    return res.status(400).send('bad signature');
  }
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

functions.http('slpReview', async (req, res) => {
  const action = (req.query && req.query.action) || '';
  if (action === 'webhook') return webhook(req, res);
  cors(req, res);
  if (req.method === 'OPTIONS') return res.status(204).send('');
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' });
  if (Number(req.get('content-length') || 0) > MAX_BODY_BYTES) return res.status(413).json({ error: 'Too large' });
  try {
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
