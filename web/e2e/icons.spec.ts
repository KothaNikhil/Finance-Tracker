import type { Page } from '@playwright/test';
import { createSampleDatabase, expect, mockDrive, seedFakeSession, test } from './fixtures';

/** A drawn glyph is about one em wide; a name the font subset lacks falls back to text, many em wide. */
const MAX_GLYPH_WIDTH_EM = 1.5;
const FONT_TIMEOUT_MS = 15_000;
const GOOGLE_FONTS_PROBE = 'https://fonts.googleapis.com/css2?family=Material+Symbols+Outlined&icon_names=home';
const PROBE_TIMEOUT_MS = 5_000;
const PAGES = [
  { path: '/', heading: 'Home' },
  { path: '/transactions', heading: 'Activity' },
  { path: '/import', heading: 'Import' },
  { path: '/lending', heading: 'Lending' },
  { path: '/settings', heading: 'Settings' },
];

// This test checks the subset Google Fonts actually serves for ICON_NAMES, so it needs Google.
test.use({ googleFonts: true });

async function iconsDrawnAsText(page: Page): Promise<string[]> {
  await expect.poll(() => page.evaluate(() => [...document.fonts].some((face) => face.family.includes('Material Symbols') && face.status === 'loaded')), {
    message: 'the icon font loads',
    timeout: FONT_TIMEOUT_MS,
  }).toBe(true);
  return page.evaluate((maxEm) => [...document.querySelectorAll<HTMLElement>('.ms')]
    .filter((icon) => icon.getClientRects().length > 0)
    .filter((icon) => icon.getBoundingClientRect().width > parseFloat(getComputedStyle(icon).fontSize) * maxEm)
    .map((icon) => icon.textContent ?? ''), MAX_GLYPH_WIDTH_EM);
}

test('the subset icon font draws every icon on every page', async ({ page }) => {
  const reachable = await page.request.get(GOOGLE_FONTS_PROBE, { timeout: PROBE_TIMEOUT_MS }).then((response) => response.ok(), () => false);
  test.skip(!reachable, 'Google Fonts is unreachable; the icon list is still checked by TypeScript.');

  await page.setViewportSize({ width: 1440, height: 900 });
  await seedFakeSession(page);
  await mockDrive(page, await createSampleDatabase());
  for (const { path, heading } of PAGES) {
    await page.goto(path);
    await expect(page.getByRole('heading', { name: heading, level: 1 })).toBeVisible();
    await expect(page.locator('main.w-main')).toBeVisible();
    expect(await iconsDrawnAsText(page), `${path} icons drawn as text`).toEqual([]);
  }
});
