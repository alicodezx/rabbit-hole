// History sidebar and search: grouping, rename, star, delete, search and jump, sidebar toggle.
// Run: node tests/e2e/history.e2e.cjs   (or node tests/run-all.mjs)
const path = require('path');
const H = require('./harness.cjs');
const { check, sleep, typed, state, one, O } = H;
const shot = (n) => H.outFile(n);

(async () => {
  await new Promise((r) => H.server.listen(H.PORT, '127.0.0.1', r));
  await H.launch();

  // Two real sessions today
  const t = await H.ctx.newPage();
  await typed(t, `${O}/p/octopus`);
  await t.click('#a'); await t.waitForURL('**/p/octopus-a');
  await t.click('#b'); await t.waitForURL('**/p/octopus-a-b');
  const t2 = await H.ctx.newPage();
  await typed(t2, `${O}/p/squid`);
  await t2.click('#a'); await t2.waitForURL('**/p/squid-a');
  let st = await state();
  const octo = st.sessions.find((s) => s.title === 'Page octopus');
  const squid = st.sessions.find((s) => s.title === 'Page squid');

  // Older sessions seeded directly: yesterday and last year
  await H.probe.evaluate(async () => {
    const db = await import('/lib/db.js');
    const y = new Date(); y.setDate(y.getDate() - 1); y.setHours(10, 0, 0, 0);
    const old = new Date(2025, 4, 3, 9, 0).getTime();
    for (const [sid, at, title] of [['yest', y.getTime(), 'how do octopuses think'], ['old', old, 'A very old trail']]) {
      await db.put('sessions', { id: sid, rootNodeId: sid + '-n', title, customName: '', createdAt: at, updatedAt: at, starred: false, nodeCount: 1 });
      await db.put('nodes', { id: sid + '-n', sessionId: sid, parentId: null, url: `https://example.com/${sid}`, title, faviconUrl: '', tabId: 1, visitedAt: at, timeSpentMs: 0, starred: false, collapsed: false });
    }
  });

  const m = await H.ctx.newPage();
  await m.setViewportSize({ width: 1280, height: 760 });
  await m.goto(`chrome-extension://${H.extId}/map/map.html`);
  await m.waitForSelector('.session-item');
  await sleep(300);

  // 1. grouped list
  const groups = await m.$$eval('.group', (g) => g.map((x) => x.textContent));
  check('sessions grouped by day (Today, Yesterday, older)', groups.length === 3 && groups[0].startsWith('Today') && groups[1].startsWith('Yesterday') && groups[2].includes('2025'), JSON.stringify(groups));
  const firstTitles = await m.$$eval('.session-item .si-title', (e) => e.map((x) => x.textContent));
  check('list shows session names, newest first', firstTitles[0] === 'Page squid' && firstTitles[1] === 'Page octopus' && firstTitles[2] === 'how do octopuses think', JSON.stringify(firstTitles));
  check('most recent session shown by default and marked active', (await m.textContent('#session-name')) === 'Page squid' && (await m.$eval('.session-item.active .si-title', (e) => e.textContent)) === 'Page squid');
  check('trail count shown', (await m.textContent('#trail-count')) === '4 trails');

  // 2. switch session
  await m.click(`.session-item[data-id="${octo.id}"] .si-main`);
  await sleep(300);
  check('clicking a session shows its tree', (await m.textContent('#session-name')) === 'Page octopus' && (await m.$$eval('.node', (e) => e.length)) === 3);
  check('URL follows the shown session', new URL(m.url()).searchParams.get('session') === octo.id);

  // 3. rename
  await m.hover(`.session-item[data-id="${octo.id}"]`);
  await m.click(`.session-item[data-id="${octo.id}"] [aria-label^="Rename"]`);
  await m.fill('.rename-input', 'Octopus deep dive');
  await m.keyboard.press('Enter');
  await sleep(400);
  st = await state();
  check('rename saves a custom name', st.sessions.find((s) => s.id === octo.id).customName === 'Octopus deep dive');
  check('rename updates list and header', (await m.textContent('#session-name')) === 'Octopus deep dive' && (await m.$eval(`.session-item[data-id="${octo.id}"] .si-title`, (e) => e.textContent)) === 'Octopus deep dive');
  // Escape cancels
  await m.click(`.session-item[data-id="${octo.id}"] [aria-label^="Rename"]`);
  await m.fill('.rename-input', 'nope');
  await m.keyboard.press('Escape');
  await sleep(300);
  check('Escape cancels a rename', (await state()).sessions.find((s) => s.id === octo.id).customName === 'Octopus deep dive');

  // 4. star + filter
  await m.click(`.session-item[data-id="${octo.id}"] .star-btn`);
  await sleep(400);
  st = await state();
  check('star a session', st.sessions.find((s) => s.id === octo.id).starred === true);
  await m.click('#starred-filter');
  const starredOnly = await m.$$eval('.session-item', (e) => e.map((x) => x.dataset.id));
  check('Starred filter shows only starred trails', starredOnly.length === 1 && starredOnly[0] === octo.id);
  await m.click('#starred-filter');

  // 5. search
  await m.keyboard.press('Escape');
  await m.locator('#canvas').click({ position: { x: 5, y: 5 } });
  await m.keyboard.press('/');
  check('/ focuses search', await m.evaluate(() => document.activeElement.id === 'search'));
  await m.keyboard.type('squid-a');
  await sleep(500);
  const res1 = await m.$$eval('.result', (r) => r.map((x) => x.querySelector('.r-title').textContent));
  check('search finds the page by title', res1.length === 1 && res1[0] === 'Page squid-a', JSON.stringify(res1));
  check('matches are highlighted', (await m.$$eval('.result mark', (e) => e.length)) > 0);
  await m.click('.result');
  await sleep(500);
  const squidA = one(await state(), '/p/squid-a');
  check('jumping to a result switches session', (await m.textContent('#session-name')) === 'Page squid');
  check('the matching node is marked and focused', (await m.$eval('.node.hit', (e) => e.dataset.id)) === squidA.id && (await m.evaluate(() => document.activeElement?.closest?.('.node')?.dataset.id)) === squidA.id);
  const hitBox = await m.$eval('.node.hit', (e) => { const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; });
  check('the matching node is centred in the map', Math.abs(hitBox.x - (300 + 980 / 2)) < 40 && Math.abs(hitBox.y - (60 + 700 / 2)) < 60, JSON.stringify(hitBox));

  // search by URL, across sessions
  await m.fill('#search', '127.0.0.1:8766/p/');
  await sleep(500);
  const count = await m.textContent('.results-count');
  check('search by URL across all sessions', count.startsWith('5 pages match'), count);
  await m.fill('#search', 'zzzz-nothing');
  await sleep(500);
  check('no-match message', (await m.textContent('.results-count')).startsWith('No pages match'));

  // 6. jump into a collapsed branch
  await m.fill('#search', '');
  await m.keyboard.press('Escape');
  await m.click(`.session-item[data-id="${octo.id}"] .si-main`);
  await sleep(300);
  const octoRoot = one(await state(), '/p/octopus');
  await m.click(`.node[data-id="${octoRoot.id}"] .toggle`);
  await sleep(400);
  check('collapse root of octopus trail', (await m.$$eval('.node', (e) => e.length)) === 1);
  await m.fill('#search', 'octopus-a-b');
  await sleep(500);
  await m.click('.result');
  await sleep(500);
  const deep = one(await state(), '/p/octopus-a-b');
  check('jump reveals a page inside a collapsed branch', (await m.$eval('.node.hit', (e) => e.dataset.id)) === deep.id);
  check('...without un-collapsing it permanently', (await state()).nodes.find((n) => n.id === octoRoot.id).collapsed === true);
  await m.screenshot({ path: shot('history-search-light.png') });
  await m.emulateMedia({ colorScheme: 'dark' });
  await m.screenshot({ path: shot('history-search-dark.png') });
  await m.emulateMedia({ colorScheme: 'light' });
  await m.fill('#search', '');
  await m.keyboard.press('Escape');
  await sleep(200);
  await m.screenshot({ path: shot('history-list-light.png') });

  // 7. delete the squid session while it is shown and its tab is still open
  await m.click(`.session-item[data-id="${squid.id}"] .si-main`);
  await sleep(300);
  await m.hover(`.session-item[data-id="${squid.id}"]`);
  await m.click(`.session-item[data-id="${squid.id}"] [aria-label^="Delete"]`);
  check('delete asks for confirmation inline', (await m.textContent(`.session-item[data-id="${squid.id}"] .confirm-text`)).includes('2 pages'));
  await m.screenshot({ path: shot('history-delete-confirm.png') });
  await m.click(`.session-item[data-id="${squid.id}"] .btn-danger`);
  await sleep(700);
  st = await state();
  check('delete removes session and its pages', !st.sessions.some((s) => s.id === squid.id) && !st.nodes.some((n) => n.sessionId === squid.id));
  check('map moves to another trail after deleting the shown one', (await m.textContent('#session-name')) !== 'Page squid' && !(await m.$(`.session-item[data-id="${squid.id}"]`)));
  const t2Id = await H.tabIdOf(t2);
  check('the tab that was on a deleted page is detached', st.tabs.find((x) => x.tabId === t2Id)?.nodeId === null);
  await t2.click('#a'); await t2.waitForURL('**/p/squid-a-a');
  st = await state();
  check('next link in that tab starts a fresh trail', one(st, '/p/squid-a-a') && !one(st, '/p/squid-a-a').parentId);

  // 8. live: the new session appears in the sidebar
  await sleep(600);
  check('new trails appear in the sidebar live', (await m.$$eval('.si-title', (e) => e.map((x) => x.textContent))).includes('Page squid-a-a'));

  // 9. toggle sidebar
  await m.locator('#canvas').click({ position: { x: 5, y: 5 } });
  await m.keyboard.press('\\');
  check('backslash hides the sidebar', await m.evaluate(() => getComputedStyle(document.getElementById('sidebar')).display === 'none'));
  await m.reload(); await m.waitForSelector('.node');
  check('sidebar state remembered', await m.evaluate(() => document.body.classList.contains('sidebar-hidden')));
  await m.click('#toggle-sidebar');
  check('toggle button shows it again', await m.evaluate(() => getComputedStyle(document.getElementById('sidebar')).display !== 'none'));

  // 10. many sessions
  await H.probe.evaluate(async () => {
    const db = await import('/lib/db.js');
    await db.tx(['sessions'], 'readwrite', (s) => {
      for (let i = 0; i < 1000; i++) {
        const at = Date.now() - (i + 2) * 3 * 3600e3;
        s.sessions.put({ id: 'many' + i, rootNodeId: 'x', title: `Trail ${i}`, customName: '', createdAt: at, updatedAt: at, starred: false, nodeCount: 3 });
      }
    });
  });
  const t0 = Date.now();
  await m.reload();
  await m.waitForSelector('.session-item');
  const shown = await m.$$eval('.session-item', (e) => e.length);
  check('1000+ trails: list renders in pages', shown === 300 && (await m.textContent('.btn.more')).includes('more'), `${shown} items, ${Date.now() - t0} ms`);
  await m.click('.btn.more');
  check('Show older trails loads the next page', (await m.$$eval('.session-item', (e) => e.length)) === 600);

  // errors
  const errors = [];
  m.on('pageerror', (e) => errors.push(e.message));
  await m.reload(); await m.waitForSelector('.session-item'); await sleep(300);
  check('no page errors', errors.length === 0, errors.join(' | '));

  await H.ctx.close();
  H.server.close();
  const failed = H.results.filter((r) => !r.ok);
  console.log(`\n${H.results.length - failed.length}/${H.results.length} passed`);
  process.exit(failed.length ? 1 : 0);
})().catch(async (e) => {
  console.error('HARNESS ERROR', e);
  try { await H.ctx?.close(); } catch {}
  H.server.close();
  process.exit(2);
});
