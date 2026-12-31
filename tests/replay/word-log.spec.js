// Word-by-word drop-off log: web_assessment_word_done per accepted take and
// web_assessment_recording_left when the page is hidden/closed mid-run. Stubbed
// mic, PostHog captured in-page, backend blocked. ~40s, no Gemini spend.
//   npx playwright test --config=playwright.replay.config.js tests/replay/word-log.spec.js
import { test, expect } from '@playwright/test';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const FIX_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'lisp-run-20260827');
const manifest = JSON.parse(fs.readFileSync(path.join(FIX_DIR, 'manifest.json'), 'utf8'));
const byWord = Object.fromEntries(manifest.takes.filter(t => t.file).map(t => [t.word, t.file]));

async function open(page, words) {
    await page.route('**/__replay-fixtures__/*', r => r.fulfill({ status: 200, contentType: 'audio/webm', body: fs.readFileSync(path.join(FIX_DIR, decodeURIComponent(r.request().url().split('/').pop()))) }));
    for (const pat of ['**/*posthog.com/**', '**/script.google.com/**', '**/*googletagmanager.com/**', '**/*google-analytics.com/**', '**/*run.app/**', '**/*firebasestorage.googleapis.com/**']) await page.route(pat, r => r.abort());
    await page.addInitScript(({ files }) => {
        const log = (n, p, o) => { const a = JSON.parse(localStorage.getItem('__ev') || '[]'); a.push({ n, p, o }); localStorage.setItem('__ev', JSON.stringify(a)); };
        const ph = new Proxy({ __SV: 1, capture: log }, { get: (t, k) => k in t ? t[k] : () => undefined });
        Object.defineProperty(window, 'posthog', { configurable: true, get: () => ph, set: () => {} });
        let ctx = null; const dests = [];
        navigator.mediaDevices.getUserMedia = async c => {
            if (!(c && c.audio)) throw new DOMException('no camera', 'NotAllowedError');
            ctx = ctx || new AudioContext({ sampleRate: 48000 });
            const d = ctx.createMediaStreamDestination(); dests.push(d); return d.stream;
        };
        const Orig = window.MediaRecorder;
        function Cap(stream, opts) {
            const rec = new Orig(stream, opts);
            rec.addEventListener('start', () => setTimeout(async () => {
                const f = files[currentWordIndex]; if (!f) return; // silent word
                await ctx.resume();
                const buf = await ctx.decodeAudioData(await (await fetch('/__replay-fixtures__/' + encodeURIComponent(f))).arrayBuffer());
                const src = ctx.createBufferSource(); src.buffer = buf; dests.forEach(d => src.connect(d)); src.start();
            }, 300));
            return rec;
        }
        Cap.prototype = Orig.prototype; Object.setPrototypeOf(Cap, Orig); window.MediaRecorder = Cap;
    }, { files: words.map(w => w && byWord[w]) });
    await page.goto('/lispspeechclinic/assessment.html?test=1#skip-login');
    await expect(page.locator('#recordBtn')).toBeEnabled({ timeout: 15_000 });
}
const events = (page, n) => page.evaluate(n => JSON.parse(localStorage.getItem('__ev') || '[]').filter(e => e.n === n), n);
const setHidden = (page, h) => page.evaluate(h => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => h ? 'hidden' : 'visible' });
    document.dispatchEvent(new Event('visibilitychange'));
}, h);
const DONE = 'web_assessment_word_done', LEFT = 'web_assessment_recording_left';

test('logs each word, and the word a taker leaves on', async ({ page }) => {
    test.setTimeout(90_000);
    await open(page, ['sun', 'sock', 'pencil', 'bus', 'mouse', 'zoo', 'nose', 'spoon']);
    await setHidden(page, true); await setHidden(page, false);
    expect(await events(page, LEFT), 'nothing logged before the first tap').toEqual([]);

    await page.locator('#recordBtn').click();
    await expect.poll(async () => (await events(page, DONE)).length, { timeout: 40_000 }).toBeGreaterThanOrEqual(2);
    const done = await events(page, DONE);
    expect(done.map(e => [e.p.word, e.p.word_number]).slice(0, 2)).toEqual([['sun', 1], ['sock', 2]]);
    expect(done[0].p).toMatchObject({ product: 'lisp', words_total: 29, word_type: 'word', section: 'Core Sounds', tries: 1, no_voice_tries: 0 });

    await setHidden(page, true); await setHidden(page, true); // a second hide must not double-log
    let left = await events(page, LEFT);
    expect(left).toHaveLength(1);
    expect(left[0].p).toMatchObject({ reason: 'hidden', mic_on: true, word_number: (await events(page, DONE)).length + 1 });
    expect(left[0].o).toEqual({ transport: 'sendBeacon' });

    await setHidden(page, false);
    const at = await page.evaluate(() => TEST_WORDS[currentWordIndex]);
    await page.goto('/wordlist.txt').catch(() => {});  // really leave the page
    left = await events(page, LEFT);
    expect(left).toHaveLength(2);
    expect(left[1].p.reason).toMatch(/closed|hidden/);
    expect([at, TEST_NEXT(at)]).toContain(left[1].p.word);
});
const LIST = ['sun', 'sock', 'pencil', 'bus', 'mouse', 'zoo', 'nose', 'spoon'];
const TEST_NEXT = w => LIST[LIST.indexOf(w) + 1];

test('a silent taker is logged as no voice heard on word 1', async ({ page }) => {
    test.setTimeout(90_000);
    await open(page, [null]);
    await page.locator('#recordBtn').click();
    await page.waitForFunction(() => wordTimedOut === true, null, { timeout: 45_000 });
    await setHidden(page, true);
    const left = await events(page, LEFT);
    expect(left).toHaveLength(1);
    expect(left[0].p).toMatchObject({ word: 'sun', word_number: 1, state: 'no_voice_heard', tries: 3, no_voice_tries: 3 });
    expect(await events(page, DONE)).toEqual([]);
});
