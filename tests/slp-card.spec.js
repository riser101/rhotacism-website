// SLP-verified report card (assessment.html, 2026-12) — replaces the book-a-call
// consult cards. Layout contract on phone / tablet / desktop, plus the checkout
// sheet (pilot: no state check; every request goes to Mary Young). Stripe is not
// loaded here (no publishable key in the repo build), so the sheet must still
// render, explain that payments open soon, and never break the page.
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
            // No publishable key in the repo build: honest message, pay disabled.
            await expect(page.locator('#slpErr')).toHaveText('Payments open soon. Check back shortly.');
            await expect(page.locator('#slpPay')).toBeDisabled();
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
