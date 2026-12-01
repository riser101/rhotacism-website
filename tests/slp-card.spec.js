// SLP-verified report card (assessment.html, 2026-12) — replaces the book-a-call
// consult cards. Layout contract on phone / tablet / desktop, plus the checkout
// sheet (pilot: no state check; every request goes to Mary Young). Stripe.js is
// blocked here, so the sheet must still render, say the payment form didn't load,
// and never break the page.
import { test, expect } from '@playwright/test';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PAGE = '/lispspeechclinic/assessment.html';
const baseline = JSON.parse(
    fs.readFileSync(path.join(__dirname, 'fixtures', 'lisp-run-20260827', 'analysisResult.json'), 'utf8')
);

const VIEWPORTS = [
    { name: 'phone (iPhone 14)', width: 390, height: 844, touch: true },
    { name: 'tablet portrait (iPad Air)', width: 820, height: 1180, touch: true },
    { name: 'small laptop', width: 1280, height: 800, rail: true },
    { name: 'desktop', width: 1467, height: 812, rail: true },
];

async function noHorizontalScroll(page) {
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(1);
}

for (const vp of VIEWPORTS) {
    test.describe(`${vp.name} ${vp.width}x${vp.height}`, () => {
        test.use({ viewport: { width: vp.width, height: vp.height }, hasTouch: vp.touch === true });

        test.beforeEach(async ({ page }) => {
            await page.route('**/api/geo', (r) => r.fulfill({ json: { country: 'US', region: 'TX' } }));
            await page.route(/js\.stripe\.com/, (r) => r.abort());
            await page.addInitScript((r) => {
                localStorage.setItem('analysisResult', JSON.stringify(r));
                localStorage.setItem('assessmentCompleted', '1');
                localStorage.setItem('wordRecordings', JSON.stringify({ sun: 'data:audio/webm;base64,AAAA' }));
                localStorage.setItem('userAuth', JSON.stringify({ email: 'tester@local', id: 'test-skip', provider: 'test' }));
            }, baseline);
            await page.goto(PAGE);
        });

        test('results: SLP card replaces the book-a-call card', async ({ page }) => {
            const results = page.locator('#asmtResults');
            await expect(results).toBeVisible();
            await expect(page.locator('.book-call-card')).toHaveCount(0);
            const card = results.locator('#slpCard');
            await card.scrollIntoViewIfNeeded();
            await expect(card).toBeVisible();
            await expect(card.locator('.slp-name')).toHaveText('Mary Young, M.A., CCC-SLP');
            await expect(card.locator('.slp-cta')).toHaveText('Verify my report · $39');
            await expect(card).not.toContainText('right or wrong');
            await expect(card.locator('.slp-title')).toHaveText(
                vp.rail ? 'Get your report verified by a licensed speech-language pathologist' : 'Get your report verified by a licensed SLP',
                { useInnerText: true });
            const cardBox = await card.boundingBox();
            const ctaBox = await results.locator('.asmt-results-cta').boundingBox();
            if (vp.rail) {
                // Top-right rail beside the report; the phone strip is hidden.
                const resultsBox = await results.boundingBox();
                expect(cardBox.x).toBeGreaterThan(resultsBox.x + resultsBox.width * 0.5);
                expect(cardBox.y).toBeLessThan(ctaBox.y);
                await expect(results.locator('.slp-strip')).toBeHidden();
            } else {
                // Card sits above Continue; the strip sits above the report.
                expect(cardBox.y + cardBox.height).toBeLessThanOrEqual(ctaBox.y + 1);
                const strip = results.locator('.slp-strip');
                await expect(strip).toBeVisible();
                const stripBox = await strip.boundingBox();
                // The strip sits above the scrolling report (measure the scroll box, not its scrolled content).
                const scrollBox = await results.locator('.asmt-results-scroll').boundingBox();
                expect(stripBox.y + stripBox.height).toBeLessThanOrEqual(scrollBox.y + 1);
            }
            // Credit line stays hidden until App Store offer codes exist.
            await expect(card.locator('[data-slp-credit]')).toBeHidden();
            await noHorizontalScroll(page);
        });

        test('sheet opens with email prefilled and no state check (pilot)', async ({ page }) => {
            const btn = page.locator('#slpCard .slp-cta');
            await btn.scrollIntoViewIfNeeded();
            await btn.click();
            const sheet = page.locator('#slpSheet');
            await expect(sheet).toBeVisible();
            await expect(page.locator('#slpSheetTitle')).toHaveText('Verify your report with Mary Young, M.A., CCC-SLP');
            await expect(page.locator('#slpEmail')).toHaveValue('tester@local');
            await expect(page.locator('#slpConsent')).not.toBeChecked();
            await expect(sheet).not.toContainText('licensed in');
            await expect(sheet.locator('select')).toHaveCount(0);
            // Stripe.js blocked: honest message instead of a dead form.
            await expect(page.locator('#slpErr')).toHaveText('The payment form didn\u2019t load. Check your connection and try again.');
            await noHorizontalScroll(page);
            // Close via the back link and via Escape.
            await sheet.locator('.slp-link').first().click();
            await expect(sheet).toBeHidden();
        });

        test('pricing view has no consult or SLP card', async ({ page }) => {
            await page.evaluate(() => {
                document.querySelectorAll('.assessment-step.active').forEach((e) => e.classList.remove('active'));
                document.getElementById('step4').classList.add('active');
                window.goToPricing();
            });
            await expect(page.locator('#asmtPricing')).toBeVisible();
            await expect(page.locator('#asmtPricing .book-call-card, #asmtPricing .slp-card')).toHaveCount(0);
        });
    });
}

test('phone strip opens the sheet; Escape closes it', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.addInitScript((r) => {
        localStorage.setItem('analysisResult', JSON.stringify(r));
        localStorage.setItem('assessmentCompleted', '1');
        localStorage.setItem('userAuth', JSON.stringify({ email: 'tester@local', id: 'test-skip', provider: 'test' }));
    }, baseline);
    await page.goto(PAGE);
    await page.locator('.slp-strip').click();
    await expect(page.locator('#slpSheet')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('#slpSheet')).toBeHidden();
});

// Results "Continue" → the app (2026-12-01): iPhone goes to the App Store (Lisp CPP),
// everything else opens the scan-to-download QR. The web plans page is not reachable.
test.describe('results Continue goes to the app', () => {
    const seed = async (page) => {
        await page.route('**/api/geo', (r) => r.fulfill({ json: { country: 'US', region: 'TX' } }));
        await page.addInitScript((r) => {
            localStorage.setItem('analysisResult', JSON.stringify(r));
            localStorage.setItem('assessmentCompleted', '1');
            localStorage.setItem('userAuth', JSON.stringify({ email: 'tester@local', id: 'test-skip', provider: 'test' }));
        }, baseline);
    };
    test('desktop: QR download screen', async ({ page }) => {
        await page.setViewportSize({ width: 1440, height: 900 });
        await seed(page);
        await page.goto(PAGE);
        const cta = page.locator('#asmtContinue');
        await expect(cta).toHaveText('Continue in the app →');
        await cta.click();
        await expect(page.locator('#lispQrModal.open')).toBeVisible();
        await expect(page.locator('#asmtPricing')).toBeHidden();
    });
    test('phone (non-iOS): QR download screen, never the plans page', async ({ page }) => {
        await page.setViewportSize({ width: 390, height: 844 });
        await seed(page);
        await page.goto(PAGE);
        await page.locator('#asmtContinue').click();
        await expect(page.locator('#lispQrModal.open')).toBeVisible();
        await expect(page.locator('#asmtPricing')).toBeHidden();
    });
    test('iPhone: App Store (Lisp CPP)', async ({ browser }) => {
        const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true,
            userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1' });
        const page = await ctx.newPage();
        await seed(page);
        let target = '';
        await page.route(/apps\.apple\.com/, (r) => { target = r.request().url(); r.fulfill({ body: 'ok' }); });
        await page.goto(PAGE);
        await page.locator('#asmtContinue').click();
        await expect.poll(() => target).toContain('apps.apple.com/app/id6751569088');
        await ctx.close();
    });
});

// No sign-in wall (2026-12): the verify sheet's email is the only one the test
// asks for. Without a signed-in user it must still reach the PostHog person +
// login_completed (onboarding sequence) and the backend email_captured beacon
// (HubSpot lead), keyed on the anonymous uid the report is stored under.
test.describe('anonymous: verify-sheet email', () => {
    async function setup(page, query = '') {
        const beacons = [];
        await page.route('**/api/geo', (r) => r.fulfill({ json: { country: 'US', region: 'TX' } }));
        await page.route(/analyze-lisp-speech/, (r) => {
            if (r.request().method() === 'POST') beacons.push(JSON.parse(r.request().postData() || '{}'));
            r.fulfill({ json: { ok: true } });
        });
        await page.addInitScript((r) => {
            localStorage.setItem('analysisResult', JSON.stringify(r));
            localStorage.setItem('assessmentCompleted', '1');
            localStorage.setItem('wordRecordings', JSON.stringify({ sun: 'data:audio/webm;base64,AAAA' }));
            localStorage.setItem('lispResultUid', 'anon-uid-1');
            // PostHog only inits off localhost; record every call instead (__SV skips the snippet).
            const calls = [];
            window.__phCalls = calls;
            window.posthog = new Proxy({ __SV: 1, get_distinct_id: () => 'ph-test-1' }, {
                get: (t, k) => (k in t ? t[k] : (...a) => { calls.push([k, ...a]); }),
            });
            // Stripe stand-in: mounts, then the card step fails (nothing is charged).
            const el = { on() {}, mount() {} };
            window.Stripe = () => ({ elements: () => ({ create: () => el, submit: async () => ({ error: { message: 'Your card number is incomplete.' } }) }) });
        }, baseline);
        await page.goto(PAGE + query);
        await page.locator('#slpCard .slp-cta').click();
        await page.locator('#slpEmail').fill('Buyer@Example.com');
        await page.locator('#slpConsent').check();
        await page.locator('#slpPay').click();
        await expect(page.locator('#slpErr')).toHaveText('Your card number is incomplete.');
        return beacons;
    }

    test('flow has no sign-in step', async ({ page }) => {
        await page.goto(PAGE);
        expect(await page.evaluate(() => STEP_ORDER)).toEqual([1, 3, 4]);
    });

    test('email → PostHog person + login_completed + lead beacon', async ({ page }) => {
        const beacons = await setup(page);
        expect(await page.evaluate(() => localStorage.getItem('userAuth'))).toBeNull();
        expect(await page.evaluate(() => localStorage.getItem('assessmentUserEmail'))).toBe('buyer@example.com');
        const ph = await page.evaluate(() => JSON.parse(JSON.stringify(window.__phCalls)));
        expect(ph.find(c => c[0] === 'identify')).toEqual(['identify', 'ph-test-1', { email: 'buyer@example.com' }]);
        const login = ph.find(c => c[0] === 'capture' && c[1] === 'login_completed');
        expect(login, 'login_completed captured').toBeTruthy();
        expect(login[2]).toMatchObject({ login_method: 'slp_email', user_email: 'buyer@example.com', $set: { email: 'buyer@example.com' } });
        await expect.poll(() => beacons.filter(b => b.beacon === 'email_captured').length).toBe(1); // fire-and-forget fetch
        const lead = beacons.find(b => b.beacon === 'email_captured');
        expect(lead).toMatchObject({ email: 'buyer@example.com', user: { uid: 'anon-uid-1', email: 'buyer@example.com' } });
        // A second pay attempt with the same email doesn't re-send.
        await page.locator('#slpPay').click();
        await expect(page.locator('#slpErr')).toHaveText('Your card number is incomplete.');
        await page.waitForTimeout(500);
        expect(beacons.filter(b => b.beacon === 'email_captured').length).toBe(1);
    });

    test('?test=1 orders start nothing', async ({ page }) => {
        const beacons = await setup(page, '?test=1');
        await page.waitForTimeout(500);
        expect(beacons.filter(b => b.beacon === 'email_captured')).toEqual([]);
        const ph = await page.evaluate(() => window.__phCalls.filter(c => c[1] === 'login_completed' || c[0] === 'identify').length);
        expect(ph).toBe(0);
    });
});
