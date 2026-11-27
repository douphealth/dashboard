import assert from 'node:assert/strict';
import { ensureVaultUnlocked } from './quality-vault.mjs';
// Synthetic records only, executed inside the existing isolated Chromium/WebKit harness.
export async function runPremiumChecks(page, check, engine) {
  async function go(id) { await page.evaluate(async id => (await import('/src/stores/navigationStore.ts')).useNavigationStore.getState().setActiveSection(id), id); await page.waitForTimeout(200); }
  async function test(name, action) { await check(name, async () => { try { return await action(); } finally { if (await page.getByRole('dialog').count()) { await page.keyboard.press('Escape'); await page.waitForTimeout(100); } } }); }
  await test('Google Sheets HTML clipboard: twelve two-cell rows preserve full prompts and save separately', async () => {
    await go('ai-prompts'); await page.getByRole('textbox', { name: 'Search library' }).fill('');
    await page.getByRole('button', { name: 'Bulk add', exact: true }).click(); const dialog = page.getByRole('dialog', { name: 'Bulk add AI prompts' }); const suffix = crypto.randomUUID();
    const pairs = Array.from({ length: 12 }, (_, i) => [`QA sheet ${suffix} ${i % 2 ? 'Python debugging' : 'SEO audit'} ${i}`, `You are a specialist.\n\n# Context\nDo not split this prompt.\n1. Inspect case ${i}.\n2. Explain.`]);
    const html = '<table><tbody>' + pairs.map(([a, b]) => `<tr><td>${a}</td><td>${b.replaceAll('\n', '<br>')}</td></tr>`).join('') + '</tbody></table>';
    await dialog.getByRole('textbox', { name: 'Bulk library input' }).evaluate((el, html) => { const data = new DataTransfer(); data.setData('text/html', html); data.setData('text/plain', 'incorrect flattened fallback'); el.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data })); }, html);
    await dialog.getByRole('button', { name: 'Preview entries', exact: true }).click(); await dialog.getByText('12 valid entries; 0 errors', { exact: true }).waitFor();
    assert.equal(await dialog.getByRole('textbox', { name: 'Entry 1 category', exact: true }).inputValue(), 'SEO & content'); await dialog.getByRole('checkbox', { name: /I checked the column mapping/ }).check();
    await dialog.getByRole('button', { name: 'Save batch', exact: true }).click(); await dialog.waitFor({ state: 'hidden' });
    const stored = await page.evaluate(async suffix => (await import('/src/lib/db.ts')).db.notes.filter(n => n.kind === 'ai-prompt' && n.title.includes(suffix)).toArray(), suffix);
    assert.equal(stored.length, 12); for (const [title, content] of pairs) assert.equal(stored.find(row => row.title === title)?.content, content);
    return { entries: stored.length, exactContent: true };
  });
  await test('Wide 103-row credential import preserves all keys encrypted without plaintext notes', async () => {
    await go('credentials'); await ensureVaultUnlocked(page); await page.getByRole('button', { name: 'Bulk add', exact: true }).first().click(); const dialog = page.getByRole('dialog', { name: 'Paste many credentials at once' }), suffix = crypto.randomUUID();
    const rows = Array.from({ length: 103 }, (_, i) => [`QA wide ${suffix} ${i}`, 'Synthetic', 'https://example.com', `fixture${i}@example.com`, 'synthetic-password', '', '6/2/2026', '', '', i % 3 ? `synthetic_key_${i}_0123456789abcdefgh` : 'Service API Key', i % 3 ? '' : `synthetic_key_${i}_0123456789abcdefgh`]);
    await dialog.getByRole('textbox', { name: 'Bulk credential input' }).fill(rows.map(row => row.join('\t')).join('\n')); await dialog.getByText('103 valid entries; 0 errors', { exact: true }).waitFor();
    await dialog.getByRole('checkbox', { name: /I checked the column mapping/ }).check(); await dialog.getByRole('button', { name: 'Save batch', exact: true }).click(); await dialog.waitFor({ state: 'hidden', timeout: 120000 });
    const state = await page.evaluate(async suffix => { const { db } = await import('/src/lib/db.ts'); const { decryptOrNull } = await import('/src/lib/encryption.ts'); const rows = await db.credentials.filter(r => r.label.includes(suffix)).toArray(); let exact = 0; for (const row of rows) { const i = Number(row.label.split(' ').at(-1)); if (await decryptOrNull(row.apiKey) === `synthetic_key_${i}_0123456789abcdefgh`) exact++; } return { count: rows.length, exact, encrypted: rows.every(r => /^mcenc:v3:/.test(r.apiKey)), leaked: rows.some(r => String(r.notes).includes('synthetic_key_')) || JSON.stringify(rows).includes('_0123456789abcdefgh') }; }, suffix);
    assert.deepEqual(state, { count: 103, exact: 103, encrypted: true, leaked: false }); return state;
  });
  await test('Checklist tickbox, completed items and pending paste are retained on task save', async () => {
    await go('tasks'); await page.getByRole('button', { name: 'New task', exact: true }).first().click(); const dialog = page.locator('[data-task-dialog-frame]'), title = `QA shopping ${crypto.randomUUID()}`;
    await dialog.getByPlaceholder('Task title...', { exact: true }).fill(title); await dialog.getByRole('checkbox', { name: 'Paste checklist / shopping list', exact: true }).check();
    await dialog.getByRole('textbox', { name: 'Paste checklist items' }).fill('Milk\nEggs\nBread\nMilk'); await dialog.getByRole('button', { name: 'Add checklist items', exact: true }).click(); await dialog.getByRole('checkbox', { name: 'Complete Milk', exact: true }).check();
    await dialog.getByRole('textbox', { name: 'Paste checklist items' }).fill('Fruit'); await page.screenshot({ path: `quality-artifacts/${engine}-premium-checklist.png`, fullPage: true });
    await dialog.getByRole('button', { name: 'Create task', exact: true }).click(); await dialog.waitFor({ state: 'hidden' });
    const saved = await page.evaluate(async title => (await import('/src/lib/db.ts')).db.tasks.filter(t => t.title === title).first(), title); assert.deepEqual(saved.subtasks.map(i => i.title), ['Milk', 'Eggs', 'Bread', 'Fruit']); assert(saved.subtasks[0].done); assert.equal(new Set(saved.subtasks.map(i => i.id)).size, 4); return { items: 4, checkedStateSaved: true, pendingPasteSaved: true };
  });
  await test('Yearly timetable survives reload, honors excluded dates and fits mobile', async () => {
    await go('family-schedule'); await page.getByTestId('family-schedule').waitFor(); await page.getByRole('button', { name: 'Add activity', exact: true }).click(); const dialog = page.getByRole('dialog', { name: 'New activity' }), title = `QA lesson ${crypto.randomUUID()}`;
    await dialog.getByRole('combobox', { name: 'Family member', exact: true }).fill('Synthetic member'); await dialog.getByRole('textbox', { name: 'Activity', exact: true }).fill(title);
    for (const [i, name] of ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].entries()) await dialog.getByRole('checkbox', { name, exact: true }).setChecked(i === 0);
    await dialog.getByLabel('Activity first date', { exact: true }).fill('2026-09-01'); await dialog.getByLabel('Activity last date', { exact: true }).fill('2027-06-30'); await dialog.getByLabel('Activity start time', { exact: true }).fill('17:00'); await dialog.getByLabel('Activity end time', { exact: true }).fill('19:00'); await dialog.getByRole('textbox', { name: 'Excluded dates', exact: true }).fill('2026-10-19, 2026-12-28');
    await dialog.getByRole('button', { name: 'Save activity', exact: true }).click(); await dialog.waitFor({ state: 'hidden' }); await page.getByLabel('Timetable date', { exact: true }).fill('2026-10-26'); await page.locator('.fs-day-grid').getByRole('heading', { name: title, exact: true }).waitFor();
    await page.getByLabel('Timetable date', { exact: true }).fill('2026-10-19'); await page.waitForTimeout(150); assert.equal(await page.locator('.fs-day-grid article').count(), 0);
    await page.reload({ waitUntil: 'domcontentloaded' }); await page.locator('#main-content').waitFor(); await go('family-schedule'); await page.getByLabel('Timetable date', { exact: true }).fill('2026-10-26'); await page.getByRole('button', { name: 'Week', exact: true }).click(); await page.locator('.fs-week').getByRole('heading', { name: title, exact: true }).waitFor();
    await page.setViewportSize({ width: 1440, height: 1000 }); await page.screenshot({ path: `quality-artifacts/${engine}-family-week.png`, fullPage: true }); await page.getByRole('button', { name: 'Day', exact: true }).click(); await page.setViewportSize({ width: 390, height: 844 }); assert(await page.getByTestId('family-schedule').evaluate(el => el.scrollWidth <= el.clientWidth + 2)); await page.screenshot({ path: `quality-artifacts/${engine}-family-day-mobile.png`, fullPage: true }); await page.setViewportSize({ width: 1440, height: 1000 }); return { persisted: true, exceptionsApplied: true, mobileFit: true };
  });
  await test('Unified GitHub inventory keeps saved plans and refreshes real API fields', async () => {
    const name = `QA-repository-${crypto.randomUUID()}`;
    const url = `https://github.com/douphealth/${name}`;
    await page.evaluate(async ({ name, url }) =>
      (await import('/src/stores/dataStore.ts')).useDataStore.getState().addItem('repos', {
        name, url, description: 'Saved project plan', status: 'active', priority: 'high',
        pendingSummary: 'Retain this planned next action', stars: 0, forks: 0,
        language: 'TypeScript', defaultBranch: 'main', topics: [],
      }), { name, url });
    await page.route(/https:\/\/api\.github\.com\/users\/[^/]+\/repos\?/, route => {
      const target = new URL(route.request().url());
      const isTestOwner = target.pathname === '/users/douphealth/repos' &&
        target.searchParams.get('page') === '1';
      return route.fulfill({
        status: 200, headers: { 'access-control-allow-origin': '*' },
        json: isTestOwner ? [{
          name, html_url: url, owner: { login: 'douphealth' }, private: false,
          description: 'Synthetic verified public response', stargazers_count: 7,
          forks_count: 2, open_issues_count: 3, language: 'TypeScript',
          default_branch: 'main', pushed_at: '2026-10-27T07:00:00Z',
          updated_at: '2026-10-27T07:00:00Z',
        }] : [],
      });
    });
    await go('github');
    const workspace = page.getByRole('region', { name: 'GitHub repository operations' });
    await workspace.waitFor();
    // Let the provider status chips settle first: a late notice used to move the summary
    // while it was being clicked, so the click landed on another control.
    await page.waitForFunction(() => {
      const region = document.querySelector('[aria-label="GitHub repository operations"]');
      const status = region?.querySelector('[aria-label="Data source status"]');
      if (!region || !status) return false;
      const chips = [...status.querySelectorAll('.tabular-nums')].map(el => (el.textContent || '').trim());
      return !/\b(loading|checking)…/i.test(status.textContent || '') && !chips.includes('…') &&
        !/Checking Cloudflare connection/.test(region.textContent || '');
    }, undefined, { timeout: 30000 });
    // The registry lives in a collapsible section; it must still render when opened.
    const registry = page.locator('details').filter({ has: page.locator('summary', { hasText: /^Apps & infrastructure registry/ }) }).first();
    for (let attempt = 0; attempt < 3 && !(await registry.evaluate(el => el.open)); attempt++) {
      await registry.locator('summary').first().click();
      await page.waitForTimeout(150);
    }
    assert(await registry.evaluate(el => el.open), 'The registry section did not open');
    await page.getByRole('region', { name: 'Apps and infrastructure registry' })
      .getByRole('heading', { name: 'Apps & Infrastructure Registry' }).waitFor();
    await workspace.getByRole('searchbox', { name: 'Search repositories' }).fill(name);
    const repoLink = page.getByRole('link', { name: 'douphealth/' + name, exact: true });
    const row = workspace.locator('li').filter({ has: repoLink });
    await row.waitFor();
    assert.equal(await repoLink.getAttribute('href'), url);
    assert.equal(await row.getByRole('link', { name: /^Code for /i }).getAttribute('href'), url);
    await workspace.getByRole('button', { name: /Refresh all/ }).click();
    await row.getByText('Synthetic verified public response', { exact: false }).waitFor();
    // Live API fields: 7 stars and 3 open issues/PRs from the mocked GitHub response.
    await row.getByText(/★ 7 · 3 open/).waitFor();
    // The saved plan (next action + priority) survives the live refresh.
    await row.getByText('Retain this planned next action', { exact: false }).waitFor();
    assert.equal(await row.getByRole('combobox', { name: /^Priority for /i }).inputValue(), 'high');
    assert.equal(await workspace.locator('li').filter({ has: repoLink }).count(), 1);
    await row.getByRole('button', { name: /^More actions for /i }).click();
    assert.equal(await page.getByRole('menuitem', { name: 'Edit plan & links' }).count(), 1);
    await page.keyboard.press('Escape');
    await page.screenshot({ path: `quality-artifacts/${engine}-repository-command-card.png`, fullPage: true });
    return { mockedApi: true, measuredStats: true, savedPlanRetained: true, noDuplicate: true };
  });
  await test('Intelligence configuration fails closed without an authenticated Access session', async () => {
    await go('audience');
    const response = await page.evaluate(async () => {
      const { intelligenceCapabilities } = await import('/src/lib/controlCenter.functions.ts');
      return intelligenceCapabilities();
    });
    assert(['access-not-configured', 'authentication-required'].includes(response.status), 'An isolated unsigned browser must not receive provider configuration');
    assert.deepEqual(Object.keys(response).sort(), ['audience', 'connections', 'error', 'inspectedAt', 'paidEnabled', 'status']);
    assert.equal(response.audience, null);
    assert.deepEqual(response.connections, []);
    assert.equal(response.paidEnabled, null);
    assert.match(response.error, /Cloudflare Access/);

    // Connection configuration now lives in its dedicated audience workspace view.
    await page.getByRole('navigation', { name: 'Audience workspace views', exact: true })
      .getByRole('button', { name: 'Connections', exact: true }).click();
    const panel = page.getByTestId('collector-status-audience');
    const connections = page.getByTestId('audience-connections');
    await connections.waitFor();
    await panel.waitFor();
    await panel.locator('summary').first().click();
    await panel.getByRole('status').filter({ hasText: /Cloudflare Access/ }).waitFor();
    await connections.getByRole('status').filter({ hasText: /Cloudflare Access/ }).waitFor();
    await connections.getByText('Connection status is currently unavailable.', { exact: true }).waitFor();
    assert.equal(await panel.getByText(/Official audience integrations configured|Paid intelligence calls:/).count(), 0);
    assert.equal(await connections.locator('details').count(), 0);
    await page.screenshot({ path: `quality-artifacts/${engine}-provider-connections.png`, fullPage: true });
    return { accessDenied: true, capabilityFlagsWithheld: true, unknownConnectionStatus: true };
  });
}
