/**
 * Runtime persistence — closes the gap that let the migrate-drop bug
 * stay latent for the entire multi-runtime project.
 *
 * The bug: `lib/preferences.migrate()` parsed every preference key EXCEPT
 * `runtime.active`, so every workspace switch silently reverted on the
 * next page load. localStorage held the new id but `current` rebuilt
 * from DEFAULTS on every reload.
 *
 * The reason the existing harness missed it: every test seeded
 * localStorage via `addInitScript` BEFORE the page module loaded, so
 * migrate() never ran in a "user clicked the switcher in tab A, then
 * reloaded" flow. We need a real round-trip — click the switcher,
 * reload, assert it stuck.
 *
 * No localStorage seeding here. The browser starts with the default
 * runtime; the user-flow drives every state change.
 *
 * NOTE — Codex disabled. With only Claude Code registered, the
 * switcher's dropdown contains a single runtime; the "click opposite,
 * reload, assert" flow has nothing to switch to and the test self-skips
 * via the `test.skip(...)` guard below. The test reactivates
 * automatically when Codex (or any second runtime) is reinstated in
 * `scripts/runtimes/registry.py`.
 */
import { test, expect, type Page } from '@playwright/test';

async function readLocalStorageRuntime(page: Page): Promise<string | null> {
  return await page.evaluate(() => {
    try {
      const raw = window.localStorage.getItem('mc:prefs:v1');
      return raw ? JSON.parse(raw)['runtime.active']?.id ?? null : null;
    } catch { return null; }
  });
}

async function readVisibleRuntimeBrand(page: Page): Promise<string | null> {
  // The sidebar runtime switcher shows the active runtime's brand label
  // (e.g. "Claude Code" or "Codex"). Read it from the workspace switcher
  // button at the top of the sidebar.
  const text = await page.locator('aside, [data-sidebar]').first().textContent({ timeout: 5_000 }).catch(() => null);
  if (!text) return null;
  // Heuristic: brand strings are short and appear early. Look for either.
  if (/Claude Code/.test(text)) return 'Claude Code';
  if (/Codex/.test(text)) return 'Codex';
  return null;
}

test.describe('runtime persistence across reload', () => {
  test('switcher click + page reload preserves the chosen runtime', async ({ page }) => {
    // 1. Land on the dashboard in default-runtime state. No localStorage
    //    seeding — we want migrate() to run on real prefs.
    await page.goto('/today', { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(2_000);

    const initialBrand = await readVisibleRuntimeBrand(page);
    expect(initialBrand, 'sidebar should show a runtime brand on first paint').toBeTruthy();

    // 2. Open the workspace switcher. The trigger has the brand label in
    //    it; click it to open the dropdown.
    const trigger = page.locator('button:has-text("Claude Code"), button:has-text("Codex")').first();
    await trigger.click({ timeout: 5_000 });
    await page.waitForTimeout(400);

    // 3. Pick the OPPOSITE runtime from whatever's active right now.
    const targetBrand = initialBrand === 'Claude Code' ? 'Codex' : 'Claude Code';
    const targetItem = page.locator(`[role="menuitem"]:has-text("${targetBrand}")`).first();
    if ((await targetItem.count()) === 0) {
      test.skip(true, `${targetBrand} not available in switcher — only one runtime detected`);
    }
    await targetItem.click({ timeout: 5_000 });

    // The switcher's onSelect navigates to /today. Wait for it.
    await page.waitForURL(/\/today/, { timeout: 8_000 });
    await page.waitForTimeout(1_500);

    // 4. localStorage should now reflect the new runtime, AND the
    //    sidebar should display the new brand.
    const idAfterSwitch = await readLocalStorageRuntime(page);
    const brandAfterSwitch = await readVisibleRuntimeBrand(page);
    expect(idAfterSwitch, 'localStorage runtime.active should match the runtime just clicked').toBe(
      targetBrand === 'Claude Code' ? 'claude_code' : 'codex',
    );
    expect(brandAfterSwitch, 'sidebar brand should match the runtime just clicked').toBe(targetBrand);

    // 5. RELOAD. This is the test the migrate-drop bug failed: localStorage
    //    held the new id but `current` rebuilt from DEFAULTS, so the page
    //    reverted to claude_code regardless of what was clicked.
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(2_000);

    const idAfterReload = await readLocalStorageRuntime(page);
    const brandAfterReload = await readVisibleRuntimeBrand(page);

    expect(idAfterReload, 'localStorage should still hold the chosen runtime after reload').toBe(
      targetBrand === 'Claude Code' ? 'claude_code' : 'codex',
    );
    expect(brandAfterReload, 'sidebar brand should still match the chosen runtime after reload — this is the migrate-drop test').toBe(targetBrand);
  });
});
