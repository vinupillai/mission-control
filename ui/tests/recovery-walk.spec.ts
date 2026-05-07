import { test, expect, type Page, type ConsoleMessage } from '@playwright/test';

const SURFACES = [
  { name: 'today',         path: '/today' },
  { name: 'live-now',      path: '/live?tab=now' },
  { name: 'live-signals',  path: '/live?tab=signals' },
  { name: 'live-decisions',path: '/live?tab=decisions' },
  { name: 'context-health',path: '/context?tab=health' },
  { name: 'context-cache', path: '/context?tab=cache' },
  { name: 'harness-overview', path: '/harness?tab=overview' },
  { name: 'harness-charter',  path: '/harness?tab=charter' },
  { name: 'library-catalogue',path: '/library?tab=catalogue' },
  { name: 'library-history',  path: '/library?tab=history' },
  { name: 'onboarding',    path: '/onboarding' },
  { name: 'compose',       path: '/compose' },
  { name: 'cost-detail',   path: '/cost-detail' },
  { name: 'notes-archive', path: '/notes-archive' },
  { name: 'settings',      path: '/settings' },
];

const IGNORED = [
  /HMR/i, /vite/i, /react-devtools/i, /\[Fast Refresh\]/i,
  /Download the React DevTools/i, /favicon/i,
];

function isNoise(m: ConsoleMessage): boolean {
  const txt = m.text();
  return IGNORED.some((r) => r.test(txt));
}

async function audit(page: Page, path: string) {
  const errors: string[] = [];
  const consoleMsgs: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error' && !isNoise(m)) consoleMsgs.push(m.text().slice(0, 200));
  });
  page.on('pageerror', (e) => errors.push(e.message.slice(0, 200)));

  await page.goto(`http://127.0.0.1:5173${path}`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1500); // settle

  const html = await page.content();
  const errorBoundary = /Something went wrong|Error rendering route/i.test(html);
  const undefinedTxt = /\bundefined\b|\bNaN\b/.test(await page.locator('body').innerText().catch(() => ''));
  const visibleText = (await page.locator('body').innerText().catch(() => '')).slice(0, 100).replace(/\s+/g, ' ').trim();

  return { path, errors, consoleMsgs, errorBoundary, undefinedTxt, visibleText };
}

test('walk every surface and report', async ({ page }) => {
  const results = [] as Array<Awaited<ReturnType<typeof audit>>>;
  for (const s of SURFACES) {
    const r = await audit(page, s.path);
    results.push(r);
  }

  // Print a Markdown report to stdout via test info attachments
  let md = '\n=== RECOVERY-WALK REPORT ===\n\n';
  md += `${'name'.padEnd(22)} ${'path'.padEnd(28)} ${'eb'.padEnd(3)} ${'undef'.padEnd(6)} ${'errs'.padEnd(5)} ${'visible'}\n`;
  md += '-'.repeat(120) + '\n';
  for (let i = 0; i < SURFACES.length; i++) {
    const s = SURFACES[i];
    const r = results[i];
    const eb = r.errorBoundary ? 'YES' : '   ';
    const u = r.undefinedTxt ? 'YES   ' : '      ';
    const errs = (r.errors.length + r.consoleMsgs.length).toString().padStart(2);
    md += `${s.name.padEnd(22)} ${s.path.padEnd(28)} ${eb.padEnd(3)} ${u} ${errs.padEnd(5)} ${r.visibleText}\n`;
    if (r.errors.length || r.consoleMsgs.length) {
      [...r.errors, ...r.consoleMsgs].slice(0, 3).forEach((e) => {
        md += `    └─ ${e}\n`;
      });
    }
  }
  console.log(md);
});
