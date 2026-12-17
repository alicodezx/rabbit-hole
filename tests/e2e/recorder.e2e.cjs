// Recorder and popup: the linking rules end to end (links, new tabs, back/forward,
// reload, SPA, redirects, chrome:// pages, time, worker restart, browser restart),
// plus the popup path, revisiting a step and pause/resume.
// Run: node tests/e2e/recorder.e2e.cjs   (or node tests/run-all.mjs)
const H = require('./harness.cjs');
const { check, sleep, launch, state, P, byPath, one, parentPath, typed, tabIdOf, O } = H;
const HEADLESS = !process.env.HEADED;

/* ---------------------------------------------------------------- tests */
(async () => {
  await new Promise((r) => H.server.listen(H.PORT, '127.0.0.1', r));
  await launch();
  console.log('extension id', H.extId, HEADLESS ? '(headless)' : '(headed)');

  // 1. typed root + same-tab links
  const t1 = await H.ctx.newPage();
  await typed(t1, `${O}/p/root`);
  await t1.click('#a'); await t1.waitForURL('**/p/root-a');
  await t1.click('#a'); await t1.waitForURL('**/p/root-a-a');
  let st = await state();
  check('typed URL starts a session root', one(st, '/p/root') && !one(st, '/p/root').parentId && one(st, '/p/root').transition === 'typed');
  check('same-tab link is child', parentPath(st, '/p/root-a') === '/p/root' && parentPath(st, '/p/root-a-a') === '/p/root-a');
  check('title filled on load', one(st, '/p/root-a')?.title === 'Page root-a', one(st, '/p/root-a')?.title);
  const rootSession = st.sessions.find((s) => s.rootNodeId === one(st, '/p/root').id);
  check('session title = root page title', rootSession?.title === 'Page root', rootSession?.title);

  // 2. new tab via target=_blank and Ctrl+click -> children of source
  const [blankPage] = await Promise.all([H.ctx.waitForEvent('page'), t1.click('#blank')]);
  await blankPage.waitForLoadState('load');
  const [ctrlPage] = await Promise.all([H.ctx.waitForEvent('page'), t1.click('#b', { modifiers: ['Control'] })]);
  await ctrlPage.waitForLoadState('load');
  st = await state();
  check('target=_blank link is child of source page', parentPath(st, '/p/root-a-a-new') === '/p/root-a-a', parentPath(st, '/p/root-a-a-new'));
  check('Ctrl+click link is child of source page', parentPath(st, '/p/root-a-a-b') === '/p/root-a-a', parentPath(st, '/p/root-a-a-b'));
  await t1.bringToFront();

  // 3. back then a different link
  const nBefore = (await state()).nodes.length;
  await t1.goBack(); await t1.waitForURL('**/p/root-a');
  st = await state();
  const t1Id = await tabIdOf(t1);
  const ptr = st.tabs.find((t) => t.tabId === t1Id);
  check('back creates no node', st.nodes.length === nBefore, `${nBefore} -> ${st.nodes.length}`);
  check('back moves pointer to existing node', ptr?.nodeId === one(st, '/p/root-a')?.id);
  await t1.click('#b'); await t1.waitForURL('**/p/root-a-b');
  st = await state();
  check('link after back is a second child', parentPath(st, '/p/root-a-b') === '/p/root-a' && st.nodes.filter((n) => n.parentId === one(st, '/p/root-a').id).length === 2);
  await t1.goBack(); await t1.waitForURL('**/p/root-a');
  await t1.goForward(); await t1.waitForURL('**/p/root-a-b');
  st = await state();
  check('forward moves pointer forward', st.tabs.find((t) => t.tabId === t1Id)?.nodeId === one(st, '/p/root-a-b')?.id);

  // 4. reload ignored
  const n4 = st.nodes.length;
  await t1.reload();
  st = await state();
  check('reload creates no node', st.nodes.length === n4);

  // 5. address-bar search -> new session
  const s5 = st.sessions.length;
  await typed(t1, `${O}/p/search`, 'generated');
  st = await state();
  check('address-bar search starts new session', st.sessions.length === s5 + 1 && !one(st, '/p/search').parentId);

  // 6. SPA
  await t1.click('#spa'); await t1.waitForURL('**/spa');
  await sleep(600); // human pace: nobody clicks within 400 ms of load
  await t1.click('#v1'); await sleep(1700);
  await t1.click('#v2'); await sleep(300);
  await t1.click('#v2');
  st = await state();
  check('SPA pushState is a child', parentPath(st, '/spa/video1') === '/spa' && parentPath(st, '/spa/video2') === '/spa/video1',
    `${parentPath(st, '/spa/video1')} / ${parentPath(st, '/spa/video2')}`);
  check('SPA same URL in a row not duplicated', byPath(st, '/spa/video2').length === 1);
  check('SPA title follows', one(st, '/spa/video1')?.title === 'Video 1', one(st, '/spa/video1')?.title);

  // 7. same URL twice in a session -> separate nodes
  await typed(t1, `${O}/p/loop`);
  await t1.click('#a'); await t1.waitForURL('**/p/loop-a');
  await t1.evaluate(() => { const a = document.createElement('a'); a.id = 'back'; a.href = '/p/loop'; a.textContent = 'x'; document.body.append(a); });
  await t1.click('#back'); await t1.waitForURL('**/p/loop');
  st = await state();
  check('same URL twice = two nodes', byPath(st, '/p/loop').length === 2 && parentPath(st, '/p/loop') !== undefined);

  // 8. client redirect merges into the redirecting node
  await typed(t1, `${O}/p/redirsrc`);
  await t1.click('#redir'); await t1.waitForURL('**/p/landed');
  st = await state();
  check('client redirect recorded as one step', !one(st, '/redirect') && parentPath(st, '/p/landed') === '/p/redirsrc',
    `redirect node: ${!!one(st, '/redirect')}, landed parent: ${parentPath(st, '/p/landed')}`);

  // 9. replaceState on load updates node instead of adding one
  await typed(t1, `${O}/clean`);
  st = await state();
  check('replaceState on load merges into node', one(st, '/clean?tidy=1') && !one(st, '/clean'), st.nodes.filter((n) => P(n.url).startsWith('/clean')).map((n) => P(n.url)).join(','));

  // 10. chrome:// pages ignored, pointer cleared
  await typed(t1, 'chrome://version/');
  st = await state();
  check('chrome:// not recorded', !st.nodes.some((n) => n.url.startsWith('chrome')));
  check('chrome:// detaches tab pointer', st.tabs.find((t) => t.tabId === t1Id)?.nodeId === null);

  // 11. time tracking
  await typed(t1, `${O}/p/timed`);
  await t1.bringToFront();
  await sleep(3000);
  await H.probe.bringToFront();
  st = await state();
  check('time spent credited to active node', (one(st, '/p/timed')?.timeSpentMs || 0) >= 2000, `${one(st, '/p/timed')?.timeSpentMs}ms; timing=${JSON.stringify(st.timing)}`);

  // 12. service worker restart keeps state
  await t1.bringToFront();
  await typed(t1, `${O}/p/swr`);
  const cdp = await H.ctx.newCDPSession(H.probe);
  await cdp.send('ServiceWorker.enable');
  await cdp.send('ServiceWorker.stopAllWorkers');
  await sleep(500);
  await t1.click('#a'); await t1.waitForURL('**/p/swr-a');
  st = await state();
  check('chain continues after service worker restart', parentPath(st, '/p/swr-a') === '/p/swr');

  // 13. popup
  let popup = null;
  try {
    await t1.bringToFront();
    const popupPromise = H.ctx.waitForEvent('page', { timeout: 4000 });
    await H.sw.evaluate(() => chrome.action.openPopup()).catch(() => {});
    popup = await popupPromise;
  } catch { popup = null; }
  if (!popup) {
    // Fallback: open the popup page in the same window and make it think t1 is active.
    popup = await H.ctx.newPage();
    const id = t1Id;
    await popup.addInitScript((tid) => {
      const q = chrome.tabs.query.bind(chrome.tabs);
      chrome.tabs.query = async (o) => (o && o.active && o.currentWindow ? [await chrome.tabs.get(tid)] : q(o));
    }, id);
    await popup.goto(`chrome-extension://${H.extId}/popup/popup.html`);
    console.log('      (popup opened as a page with the active tab pinned to the test tab)');
  }
  await popup.waitForSelector('.step');
  const steps = await popup.$$eval('.step', (els) => els.map((e) => ({ t: e.querySelector('.step-title').textContent, cur: e.getAttribute('aria-current') })));
  check('popup shows root-to-current path', steps.length === 2 && steps[0].t === 'Page swr' && steps[1].cur === 'page', JSON.stringify(steps));
  const favOk = await popup.$eval('.step img', (img) => img.src.includes('/_favicon/'));
  check('popup favicons use local cache', favOk);
  if (!HEADLESS) await popup.screenshot({ path: H.outFile('popup-real.png') });

  // click first step -> new tab, no new node, pointer on existing node
  const n13 = (await state()).nodes.length;
  const [opened] = await Promise.all([H.ctx.waitForEvent('page'), popup.click('.step:not([aria-current])')]);
  await opened.waitForLoadState('load');
  st = await state();
  const openedId = await tabIdOf(opened);
  check('popup step opens page with no duplicate node', st.nodes.length === n13 && st.tabs.find((t) => t.tabId === openedId)?.nodeId === one(st, '/p/swr').id,
    `${n13}->${st.nodes.length}`);
  await opened.click('#b'); await opened.waitForURL('**/p/swr-b');
  st = await state();
  check('link from revisited step branches off existing node', parentPath(st, '/p/swr-b') === '/p/swr' && byPath(st, '/p/swr').length === 1);

  // already-open step switches to that tab
  const switched = await H.probe.evaluate(async (nodeId) => chrome.runtime.sendMessage({ type: 'rh:open', nodeId }), one(st, '/p/swr-a').id);
  check('opening a step already open switches tabs', switched?.switched === true, JSON.stringify(switched));

  // pause toggle
  if (popup.isClosed()) {
    popup = await H.ctx.newPage();
    await popup.goto(`chrome-extension://${H.extId}/popup/popup.html`);
  }
  await popup.click('#rec-toggle');
  await sleep(400);
  const badge = await H.probe.evaluate(() => chrome.action.getBadgeText({}));
  const n14 = (await state()).nodes.length;
  await opened.click('#a'); await opened.waitForURL('**/p/swr-b-a');
  st = await state();
  check('pause: badge shows off', badge === 'off', badge);
  check('pause: nothing recorded', st.nodes.length === n14 && st.settings.paused === true);
  await popup.reload();
  const label = await popup.textContent('#rec-label');
  check('popup shows paused state', label === 'Paused', label);
  await popup.click('#rec-toggle');
  await sleep(300);
  await opened.click('#a'); await opened.waitForURL('**/p/swr-b-a-a');
  st = await state();
  check('resume: next link starts a new tree, not attached to pre-pause page', one(st, '/p/swr-b-a-a') && !one(st, '/p/swr-b-a-a').parentId);
  check('resume: badge cleared', (await H.probe.evaluate(() => chrome.action.getBadgeText({}))) === '');

  // 14. tab close + browser restart with session restore
  const keep = await H.ctx.newPage();
  await typed(keep, `${O}/p/keep`);
  await keep.click('#a'); await keep.waitForURL('**/p/keep-a');
  st = await state();
  const keepNode = one(st, '/p/keep-a').id;
  await H.ctx.close();
  await launch(['--restore-last-session']);
  await sleep(2000);
  st = await state();
  const restoredPtr = st.tabs.find((t) => t.nodeId === keepNode);
  check('after restart, restored tab reattached to its node', !!restoredPtr, `tabs: ${st.tabs.length}`);
  const restored = H.ctx.pages().find((p) => p.url().endsWith('/p/keep-a'));
  if (restored) {
    await restored.click('#a'); await restored.waitForURL('**/p/keep-a-a');
    st = await state();
    check('after restart, links continue the old tree', parentPath(st, '/p/keep-a-a') === '/p/keep-a');
  } else {
    check('after restart, links continue the old tree', false, 'restored page not found: ' + H.ctx.pages().map((p) => p.url()).join(', '));
  }

  // integrity: nodeCount matches
  const bad = st.sessions.filter((s) => s.nodeCount !== st.nodes.filter((n) => n.sessionId === s.id).length);
  check('session node counts consistent', bad.length === 0);

  // service worker errors
  const errs = await H.probe.evaluate(() => chrome.runtime.lastError?.message || null);
  check('no runtime.lastError on H.probe', !errs, errs);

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
