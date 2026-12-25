# Nav & Footer Build System

## Problem
Google doesn't always render JavaScript. Nav and footer were loaded via JS, making them invisible to search crawlers.

## Solution
Build script injects nav/footer as static HTML. Single source of truth maintained in `therollracademy/includes/nav.html` and `therollracademy/includes/footer.html`.

---

## Files

| File | Purpose |
|------|---------|
| `therollracademy/includes/nav.html` | Nav source (edit this) |
| `therollracademy/includes/footer.html` | Footer source (edit this) |
| `build.js` | Injects nav/footer into all HTML files |
| `watch.js` | Auto-rebuilds on changes (local dev) |
| `restore-placeholders.js` | Reverts to placeholder state before commit |

---

## Local Development

```bash
# Start watch mode (builds once, then watches for changes)
node watch.js
```

This will:
1. Run initial build (inject nav/footer into all HTML files including 404.html)
2. Watch `therollracademy/includes/nav.html` and `therollracademy/includes/footer.html` for changes
3. Auto-rebuild when changes detected

Open HTML files in browser to test.

### Before Committing

```bash
node restore-placeholders.js
```

This reverts all HTML files back to placeholders so git repo stays clean.

---

## Deployment (staging-first — REQUIRED)

**Never push feature work straight to `main`.** `main` is Vercel's Production
Branch — every push to it deploys to production immediately. All changes go to
**staging first, verify, then promote to prod.**

### Staging

- Deploy staging by pushing to the branch named **`staging`** (fixed name — do
  not use ad-hoc branch names for staging).
- Vercel auto-builds it to a **stable** preview alias that never changes as long
  as the branch is named `staging`:

  ```
  https://rhotacism-website-git-staging-yousuf-syeds-projects.vercel.app
  ```

  (Per-commit hash URLs like `…-6pt6wlsgh-…` change every deploy and predate the
  latest code — always test the `-git-staging-` alias, not a hash URL.)

- This one origin is whitelisted for Google sign-in, so auth works on staging.
  If you ever change the staging branch name the alias changes and Google
  sign-in breaks with `origin_mismatch` — see "OAuth / Firebase" below.

### Promote to production

Once verified on staging, fast-forward `main` and push:

```bash
git checkout main
git merge --ff-only staging
git push origin main   # → production deploy
```

Vercel runs `node build.js` on deploy (both envs), so committed HTML carries
`<!-- *_PLACEHOLDER -->` and deployed HTML has nav/footer inlined. Search
engines see full nav/footer without rendering JavaScript.

### Backend (Cloud Run) is separate

The lisp analysis backend (`gcp-function-lisp/`) is a **Cloud Run service, not
deployed by Vercel**. The frontend hardcodes its prod URL, so staging hits the
**prod** function. Backend changes must be deployed explicitly:

```bash
cd gcp-function-lisp
gcloud run deploy analyze-lisp-speech --source . \
  --region=us-central1 --project=detache-platform
```

There is no separate backend staging env — deploy backend changes only when they
are additive/backward-compatible (they don't alter existing routes/behaviour),
so prod is unaffected until the frontend that uses them is promoted.

### OAuth / Firebase whitelist (one-time, console only)

The staging alias is already whitelisted. If the staging URL ever changes, add
the new origin in both:

- Google Cloud Console → project **rollr-academy** → Credentials → OAuth client
  `9267895976-8ueksa7davc1tasdmkgeu76b34du2rvn` → **Authorized JavaScript
  origins** (origin only, no path/trailing slash).
- Firebase Console → **rollr-academy** → Authentication → Settings →
  **Authorized domains** (host only).

### Resetting the retake (free-once) gate for testing

The first completed assessment for a person is free; later ones require a paid
$19 retake credit. The gate is **server-side** in Firestore (project
**`rollr-academy`**), keyed on identity (`authUserId` / normalized email /
phone) — clearing browser storage does **nothing**. Once your email has run the
free assessment, you're locked to the paywall on every retake.

To take the full free assessment again, wipe the identity's server state with
the one-off script (uses the function's own `firebase-admin` + the same gmail
dot/`+` normalization the backend uses):

```bash
cd gcp-function-lisp
gcloud auth application-default login   # once, if not already authed
node reset-entitlement.js you@gmail.com another@email.com +15551234567
node reset-entitlement.js you@gmail.com --dry-run   # list, delete nothing
node reset-entitlement.js you@gmail.com --auth      # also delete the Auth account
```

It resolves each identifier to its `personId` and deletes, for a true clean
slate:

- `lisp-persons/{id}` + its `assessments` subcollection — `assessmentCount` back
  to 0 (next run is `free`) and any purchased `paidCredits` gone.
- **every** `lisp-identities` doc pointing at that person, found by reverse
  lookup — not just the keys you passed. (The aliases the person accumulated,
  e.g. junk phone numbers typed in the survey, used to linger and keep resolving
  to a deleted person.)
- every `lisp-users/{uid}` report record for that identity, matched by uid,
  `email`, `phone`, and `authUserId`.
- with `--auth`, the Firebase Auth account itself. Off by default because that
  project is shared with the Rollr app — deleting it means the next sign-in
  mints a brand-new UID.

It finishes by printing a browser-console snippet that clears the client-side
leftovers (`analysisResult`, `lispRetakePaid`, `userAuth`, …); run it after
signing out so the frontend doesn't restore a cached report.

- Gmail normalization collapses `you+alias@gmail.com` and `y.o.u@gmail.com` to
  the base key, so `+alias` tricks **won't** dodge the gate — reset the base
  identity.
- Google sign-in also creates a separate `authUserId` key. If resetting by email
  alone doesn't free you, also pass `auth:<UID>`.

**Note for Claude/agents working in this repo:** when a user says their email is
"stuck behind the retake paywall" or they "can't take the full assessment," this
script is the fix — don't hunt through frontend/localStorage.

---

## Assessment replay regression suite

Replays a real recorded assessment run through the live page + prod backend and
flags regressions anywhere in the pipeline — recorder init (the "stuck on
GETTING READY…" class of bug), empty/near-empty captures, Firebase uploads,
MFA+Praat+Gemini, part-2 delivery, and drift in the final report.

- **Fixtures:** `tests/fixtures/lisp-run-20260827/` — 24 clips from a real
  desktop-Chrome prod run (fullband Opus 256k): 17 words with a **deliberate
  lisp on sun/sock/mouse** (+ spoon omitted, slide lateral), 6 clean sentences,
  1 spontaneous clip, plus `manifest.json` and the baseline report
  `analysisResult.json` (GRI 70).
- **How it works** (`tests/replay/assessment-replay.spec.js`): stubs
  `getUserMedia` with a WebAudio stream, plays the fixture clip whenever the
  page starts a take, and otherwise lets the real code run — Silero VAD,
  silence auto-stop, hands-free chaining, uploads, the works. Uses the page's
  own QA bypasses (`?test=1` + `#skip-login`, identity `tester@local`).
  Report assertions are tolerance-based (Gemini varies run to run): lisp
  sentinels must stay flagged, clean sentinels must stay clean, GRI within
  45–95, structure exact.

```bash
npm run test:replay                       # local page (uploads → local-testing-v3), prod backend
REPLAY_BASE_URL=https://rhotacism-website-git-staging-yousuf-syeds-projects.vercel.app \
  npm run test:replay                     # deployed page; uploads stubbed (ALLOW_UPLOADS=1 to keep)
```

Takes ~6–10 min and spends real Gemini/MFA compute per run, so it's excluded
from the default `npm test` CI suite (`testIgnore` in both main configs) — run
it before promoting recording/analysis changes. Analytics (PostHog/GA) and the
FormEasy leads sheet are network-blocked during runs; the actual report of each
run lands in `test-results/replay-report.json`.

---

## Making Nav/Footer Changes

1. Start local dev: `node watch.js`
2. Edit `therollracademy/includes/nav.html` or `therollracademy/includes/footer.html`
3. Changes auto-injected into all pages (refresh browser to see)
4. Test locally
5. Before commit: `node restore-placeholders.js`
6. Commit and push
7. Vercel auto-deploys with changes

---

## Promo bar (site-wide sale banner)

Single source: `promo/promo-bar.js` (config object `PROMO` at the top) +
`promo/promo-bar.css`. Each `<product>/includes/nav.html` loads both right
after the navbar, so every page that carries the nav gets the bar. The script
renders a fixed bar above the navbar with a live countdown, the discount code
(click to copy) and a product-aware CTA, shifts the navbar down by the bar
height (`--ts-promo-h`) and inserts an in-flow spacer so nothing is covered.

- Auto-retires when `PROMO.ends` passes (no deploy needed). To end early set
  `active: false` and bump the `?v=` on the two `/promo/` references in the
  three nav includes.
- Hidden on flow/utility pages (assessment steps, retake, get-app, go/…) but
  `window.TSPromo` is still set there.
- Dismiss is remembered per campaign id in `localStorage.tsPromoClosed`.
- PostHog: `promo_bar_view`, `promo_bar_click`, `promo_bar_copy_code`,
  `promo_bar_dismiss`.

Where the discount is actually honoured (all keyed on `PROMO.code`):

| Surface | Mechanism |
| --- | --- |
| Lisp web app (Dodo) | Percentage discount code in Dodo (create via dashboard or `POST /discounts`, restricted to the six program products, `expires_at` = sale end). `pricing.html` shows struck-through prices and routes the CTA through `dodowebhook /checkout` with `discount_code` (hosted session; static links can't carry a code). The assessment's inline checkout pre-applies the code and falls back to no code if Dodo rejects it. |
| Rollr iOS (App Store) | Custom **offer code** on the subscription (App Store Connect → app → Subscriptions → subscription → Offer Codes → create offer, then Custom Codes = `PROMO.code`). The bar links iPhone visitors to `https://apps.apple.com/redeem?ctx=offercodes&id=6751569088&code=CODE`; no app change needed (RevenueCat picks the transaction up). **During the sale** the `/app` iPhone redirect in `vercel.json` and the iOS branch of `get-app.html` also point at that redemption URL (QR code path) — revert both to the Rollr custom product page URL (below) when the sale ends. |
| Rollr Android (Google Play) | Play promo codes can't do %-off on subscriptions (they only grant free-trial days), so the sale is a Play **offer** on base plan `p3m` of `com.rollr.trial_12week` (offer `laborday20`: 3-day free trial → one 3-month payment at 20% off, eligibility "new customer"). The app buys RevenueCat's `defaultOption`, which picks the *longest free trial*; because the standing `free-trial-3d` offer ties at 3 days, it carries the tag `rc-ignore-offer` for the sale so the SDK picks `laborday20`. No code is entered in-app; the bar tells Android visitors the discount is automatic. **After the sale:** deactivate `laborday20` and remove the `rc-ignore-offer` tag from `free-trial-3d` (Play Console → Monetise → Subscriptions → 16-Week Program). Set `rollrAndroid: false` to hide the bar for Android visitors when no Play offer is live. |

## Cache Busting (IMPORTANT)

Local CSS/JS/includes are referenced with a version query string, e.g.
`css/nav.css?v=20260707`. Browsers cache each versioned URL indefinitely and
only re-fetch when the `v=` value changes.

**Symptom if you forget:** returning visitors see a stale asset — e.g. a modal
renders un-hidden until a hard reload pulls the new CSS. Hard reload "fixing" a
bug is the tell-tale sign of a missed version bump.

### Rule
Whenever you change **any** file under `*/css/` or `*/js/`, or the
`*/includes/*.html` fragments, bump the version stamp on every reference in one
sweep. Use today's date (`YYYYMMDD`) as the stamp so it's obvious and monotonic.

```bash
# Replace OLD with the current stamp and NEW with today's date (e.g. 20260707)
find . -name '*.html' -not -path '*/node_modules/*' -print0 \
  | xargs -0 perl -i -pe 's/\?v=OLD/?v=NEW/g'
# nav.js loads includes/injected scripts via fetch()/createElement — bump those too
perl -i -pe 's/\?v=OLD/?v=NEW/g' */js/nav.js
```

Notes:
- Only local assets are versioned; external CDN URLs (Google, PostHog) are left alone.
- The stamp must match across all sites and inside `nav.js` (which versions the
  `fetch()`ed `nav.html` / `login-modal.html` and the injected
  `login-modal.js` / `google-signin-init.js`).

## App download routing (`/app`) and the nav QR code

`https://topspeech.health/app` is the single device-aware download link; the QR
code in the nav download modal encodes it. Firebase Dynamic Links was shut down
(Aug 2025), so routing is self-hosted:

- `vercel.json` → two `redirects` on `/app` gated on the `user-agent` header:
  Android → Play listing (`com.rollr.academy`, with a `referrer=utm_…` for Play
  Console attribution), iPhone/iPad/iPod → App Store. Both are temporary (302)
  so browsers re-evaluate per device. The iOS target is the **"Rhotacism Program"
  custom product page** (`?ppid=edfc2a77-…`, deep link `rollr://open?program=rhotacism`),
  not the default page; every Rollr App Store button uses the same URL. Lisp has its
  own page (`?ppid=25953659-1662-49e0-9bf3-036161ce27df`, `program=lisp`). The default
  App Store page stays unlinked. Verify after deploy:
  ```bash
  curl -sI -A "Mozilla/5.0 (Linux; Android 14) Chrome/120 Mobile" https://topspeech.health/app | grep -i location
  curl -sI -A "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)" https://topspeech.health/app | grep -i location
  ```
- Everything else (desktop, iPadOS-as-Mac) falls through to a `rewrite` →
  `therollracademy/get-app.html`: a no-index page with both badges plus a
  client-side UA fallback redirect.
- **QR scans are tracked:** the nav QR encodes `/app?src=qr`. With a `src` parameter the
  `vercel.json` redirects are skipped (`missing`), so `get-app.html` logs `app_qr_scan`
  (`program`, `src`, `platform`, `dest`) in PostHog, then opens the store. If PostHog is
  slow or blocked, the store still opens after 1.5s. Plain `/app` (older QR prints) is unchanged.
- QR image: `therollracademy/qr-app-download-src.png` (`qr-app-download.png` is the old, untracked one). Images are served
  `immutable` for a year, so **use a new filename** if the QR ever changes.
  Regenerate with OpenCV:
  ```python
  import cv2, numpy as np
  p = cv2.QRCodeEncoder_Params(); p.correction_level = cv2.QRCodeEncoder_CORRECT_LEVEL_H
  m = cv2.QRCodeEncoder.create(p).encode('https://topspeech.health/app')
  n, s, q = m.shape[0], 24, 4
  img = np.full(((n + 2*q)*s,)*2, 255, np.uint8)
  img[q*s:q*s+n*s, q*s:q*s+n*s] = cv2.resize(m, (n*s, n*s), interpolation=cv2.INTER_NEAREST)
  cv2.imwrite('therollracademy/qr-app-download.png', img)
  ```
- Google Play badge: `therollracademy/GetItOnGooglePlay_Badge_Web_color_English.svg`,
  taken unmodified from Google's official "Google Play Badge guidelines" zip
  (https://play.google.com/intl/en_us/badges/). `js/nav.js` swaps the nav App
  Store badge for it on Android (`isAndroidDevice()`); the footer shows both
  badges on every page. PostHog captures `play_store_click` for Play links
  (mirrors `app_store_click`).
