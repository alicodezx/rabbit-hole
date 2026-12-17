// Map page: rendering, current page, star, collapse, tooltip, pan/zoom, live updates, 1000-node performance.
// Run: node tests/e2e/map.e2e.cjs   (or node tests/run-all.mjs)
const path = require('path');
const H = require('./harness.cjs');
const { check, sleep, typed, state, one, O } = H;
const shots = (name) => H.outFile(name);

async function openMap(qs = '') {
  const m = await H.ctx.newPage();
  await m.setViewportSize({ width: 1280, height: 760 });
  await m.goto(`chrome-extension://${H.extId}/map/map.html${qs}`);
  await m.waitForSelector('.node');
  await sleep(300);
  return m;
}

(async () => {
  await new Promise((r) => H.server.listen(H.PORT, '127.0.0.1', r));
  await H.launch();

  // Build a real session: root -> a -> a-a -> a-a-a, root -> b (ctrl), a -> c, plus a branch under b
  const t = await H.ctx.newPage();
  await typed(t, `${O}/p/m`);
  const [bTab] = await Promise.all([H.ctx.waitForEvent('page'), t.click('#b', { modifiers: ['Control'] })]);
  await bTab.waitForLoadState('load');
  await bTab.click('#a'); await bTab.waitForURL('**/p/m-b-a');
  await t.click('#a'); await t.waitForURL('**/p/m-a');
  const [cTab] = await Promise.all([H.ctx.waitForEvent('page'), t.click('#c', { modifiers: ['Control'] })]);
  await cTab.waitForLoadState('load');
  await t.click('#a'); await t.waitForURL('**/p/m-a-a');
  await t.click('#a'); await t.waitForURL('**/p/m-a-a-a');
  let st = await state();
  const cur = one(st, '/p/m-a-a-a');
  const session = st.sessions.find((s) => s.id === cur.sessionId);

  // 1. open from "popup" parameters
  const m = await openMap(`?session=${session.id}&node=${cur.id}`);
  const rendered = await m.$$eval('.node', (els) => els.length);
  check('map renders every node of the session', rendered === session.nodeCount, `${rendered} vs ${session.nodeCount}`);
  const currentId = await m.$eval('.node.current', (e) => e.dataset.id);
  check('current node highlighted', currentId === cur.id);
  const trailEdges = await m.$eval('.edge.trail', (e) => (e.getAttribute('d').match(/M/g) || []).length);
  check('path from root to current highlighted', trailEdges === 3, String(trailEdges));
  const title = await m.$eval('#session-name', (e) => e.textContent);
  check('header shows session name', title === 'Page m', title);
  const curBox = await m.$eval('.node.current', (e) => { const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; });
  const cv = await m.$eval('#canvas', (e) => { const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; });
  check('map opens centred on current page', Math.abs(curBox.x - cv.x) < 40 && Math.abs(curBox.y - cv.y) < 40, `${JSON.stringify(curBox)} vs canvas centre ${JSON.stringify(cv)}`);
  // overlaps
  const overlap = await m.$$eval('.node .card', (cards) => {
    const r = cards.map((c) => c.getBoundingClientRect());
    for (let i = 0; i < r.length; i++) for (let j = i + 1; j < r.length; j++) {
      const a = r[i], b = r[j];
      if (a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom) return true;
    }
    return false;
  });
  check('no overlapping cards', !overlap);

  // 2. tooltip
  const rootSel = `.node[data-id="${one(st, '/p/m').id}"]`;
  await m.click('#fit'); await sleep(200);
  await m.hover(`${rootSel} .host`);
  await sleep(150);
  const tip = await m.$eval('#tooltip', (e) => ({ hidden: e.hidden, text: e.textContent }));
  check('hover tooltip shows title, URL and visit time', !tip.hidden && tip.text.includes('Page m') && tip.text.includes(`${O}/p/m`) && tip.text.includes('Visited'), JSON.stringify(tip));
  await m.screenshot({ path: shots('map-light.png') });
  await m.emulateMedia({ colorScheme: 'dark' });
  await m.screenshot({ path: shots('map-dark.png') });
  await m.emulateMedia({ colorScheme: 'light' });

  // 3. star
  const aId = one(st, '/p/m-a').id;
  const aSel = `.node[data-id="${aId}"]`;
  await m.hover(aSel);
  await m.click(`${aSel} .star`);
  st = await state();
  check('star persists to the database', st.nodes.find((n) => n.id === aId).starred === true);
  check('starred node styled', await m.$eval(aSel, (e) => e.classList.contains('starred')));
  check('header counts starred', (await m.textContent('#session-meta')).includes('1 starred'));

  // 4. collapse / expand (a has children a-a and a-c; a-a has a-a-a)
  const before = await m.$$eval('.node', (e) => e.length);
  await m.click(`${aSel} .toggle`);
  await sleep(200);
  const after = await m.$$eval('.node', (e) => e.length);
  const badge = await m.$eval(`${aSel} .toggle text`, (e) => e.textContent).catch(() => null);
  st = await state();
  check('collapse hides the branch', after === before - 3, `${before} -> ${after}`);
  check('collapsed badge shows hidden count', badge === '+3', badge);
  check('collapse persists', st.nodes.find((n) => n.id === aId).collapsed === true);
  // reload page without node param: stays collapsed
  await m.goto(`chrome-extension://${H.extId}/map/map.html?session=${session.id}`);
  await m.waitForSelector('.node');
  check('collapsed state survives reload', (await m.$$eval('.node', (e) => e.length)) === before - 3);
  await m.click(`${aSel} .toggle`);
  await sleep(200);
  check('expand restores the branch', (await m.$$eval('.node', (e) => e.length)) === before);

  // 5. click opens page without a duplicate node
  const n0 = (await state()).nodes.length;
  const bId = one(st, '/p/m-b-a').id;
  // close the tab that holds m-b-a so a new one is opened
  await bTab.close(); await sleep(300);
  const [opened] = await Promise.all([H.ctx.waitForEvent('page'), m.click(`.node[data-id="${bId}"] .title`)]);
  await opened.waitForLoadState('load');
  st = await state();
  check('clicking a node opens its URL', opened.url() === `${O}/p/m-b-a`, opened.url());
  check('opening from the map adds no node', st.nodes.length === n0);

  // 6. live update: browse in the opened tab, map picks it up
  await opened.click('#a'); await opened.waitForURL('**/p/m-b-a-a');
  await sleep(900);
  const liveCount = await m.$$eval('.node', (e) => e.length);
  check('map updates live while browsing', liveCount === before + 1, `${before} -> ${liveCount}`);

  // 7. zoom and pan; a drag must not open a page
  await m.bringToFront();
  const z0 = await m.textContent('#zoom-level');
  await m.mouse.move(640, 400);
  await m.mouse.wheel(0, -400);
  await sleep(150);
  const z1 = await m.textContent('#zoom-level');
  check('wheel zooms', z0 !== z1 && parseInt(z1) > parseInt(z0), `${z0} -> ${z1}`);
  await m.click('#fit'); await sleep(200);
  const t0 = await m.$eval('#layer', (e) => e.getAttribute('transform'));
  const pagesBefore = H.ctx.pages().length;
  const nodeBox = await m.$eval(rootSel, (e) => { const r = e.getBoundingClientRect(); return { x: r.x + 60, y: r.y + 20 }; });
  await m.mouse.move(nodeBox.x, nodeBox.y);
  await m.mouse.down();
  await m.mouse.move(nodeBox.x + 150, nodeBox.y + 80, { steps: 8 });
  await m.mouse.up();
  await sleep(400);
  const t1 = await m.$eval('#layer', (e) => e.getAttribute('transform'));
  check('drag pans the map', t0 !== t1);
  check('dragging a node does not open it', H.ctx.pages().length === pagesBefore);
  await m.click('#zoom-out'); await sleep(100);
  check('zoom buttons work', (await m.textContent('#zoom-level')) !== z1);

  // 8. keyboard: focus a node, S to star, Space to collapse
  const cId = one(st, '/p/m-a-c').id;
  await m.focus(`.node[data-id="${cId}"]`);
  await m.keyboard.press('s');
  st = await state();
  check('keyboard S stars the focused node', st.nodes.find((n) => n.id === cId).starred === true);

  // 9. popup "Open full map" passes session + node
  const popup = await H.ctx.newPage();
  const tId = await H.tabIdOf(t);
  await popup.addInitScript((tid) => {
    const q = chrome.tabs.query.bind(chrome.tabs);
    chrome.tabs.query = async (o) => (o && o.active && o.currentWindow ? [await chrome.tabs.get(tid)] : q(o));
  }, tId);
  await popup.goto(`chrome-extension://${H.extId}/popup/popup.html`);
  await popup.waitForSelector('.step');
  const [fromPopup] = await Promise.all([H.ctx.waitForEvent('page'), popup.click('#open-map')]);
  await fromPopup.waitForSelector('.node.current');
  const u = new URL(fromPopup.url());
  check('popup opens the map on the current page', u.searchParams.get('node') === cur.id && (await fromPopup.$eval('.node.current', (e) => e.dataset.id)) === cur.id);

  // 10. large session: 1000 nodes
  const big = await H.probe.evaluate(async () => {
    const db = await import('/lib/db.js');
    const sid = 'big-session';
    const t0 = Date.now() - 86400e3;
    const nodes = [];
    for (let i = 0; i < 1000; i++) {
      const parent = i === 0 ? null : (Math.random() < 0.55 ? i - 1 : Math.floor(Math.random() * i));
      nodes.push({
        id: 'big' + i, sessionId: sid, parentId: parent === null ? null : 'big' + parent,
        url: `https://example${i % 37}.com/article/${i}`, title: `Article number ${i} about something rather interesting and long`,
        faviconUrl: '', tabId: 1, visitedAt: t0 + i * 1000, timeSpentMs: (i % 9) * 15000, starred: i % 50 === 0, collapsed: false, transition: 'link',
      });
    }
    await db.tx(['sessions', 'nodes'], 'readwrite', (s) => {
      for (const n of nodes) s.nodes.put(n);
      s.sessions.put({ id: sid, rootNodeId: 'big0', title: 'Big session', customName: '', createdAt: t0, updatedAt: t0, starred: false, nodeCount: 1000 });
    });
    return sid;
  });
  const bigMap = await H.ctx.newPage();
  await bigMap.setViewportSize({ width: 1280, height: 760 });
  const startT = Date.now();
  await bigMap.goto(`chrome-extension://${H.extId}/map/map.html?session=${big}`);
  await bigMap.waitForFunction(() => document.querySelector('#canvas').classList.contains('far') && document.querySelectorAll('.node').length > 0);
  const loadMs = Date.now() - startT;
  const blankLoad = await (async () => { const b = await H.ctx.newPage(); const t = Date.now(); await b.goto(`chrome-extension://${H.extId}/debug/debug.html`); await b.waitForSelector('#sessions'); const ms = Date.now() - t; await b.close(); return ms; })();
  check('1000-node map loads within 1 s of an empty extension page', loadMs - blankLoad < 1000, `map ${loadMs} ms, empty page ${blankLoad} ms`);
  const fitDrawn = await bigMap.$eval('#canvas', (e) => +e.dataset.drawn);
  const zoomLabel = await bigMap.textContent('#zoom-level');
  const allInView = await bigMap.$$eval('.node', (els) => els.every((e) => { const r = e.getBoundingClientRect(); return r.top >= 56 && r.bottom <= 762 && r.left >= 0 && r.right <= 1280; }));
  check('Fit shows the whole 1000-node tree', fitDrawn === 1000 && allInView, `drawn ${fitDrawn} at ${zoomLabel}, all in view: ${allInView}`);
  await bigMap.screenshot({ path: shots('map-big-fit.png') });
  // pan smoothness: measure frame intervals during a drag at 100% zoom
  await bigMap.evaluate(() => document.querySelector('.node')); // ensure ready
  await bigMap.mouse.move(640, 400);
  for (let i = 0; i < 12; i++) { await bigMap.mouse.wheel(0, -300); await sleep(30); }
  await sleep(300);
  const closeDrawn = await bigMap.$eval('#canvas', (e) => +e.dataset.drawn);
  const hasText = await bigMap.$$eval('.node .title', (e) => e.length);
  check('zoomed in, only nearby nodes are built, with full detail', closeDrawn < 400 && hasText === closeDrawn, `drawn ${closeDrawn}, titles ${hasText}, zoom ${await bigMap.textContent('#zoom-level')}`);
  // Measure the map alone: close the other test pages that share the renderer.
  for (const pg of H.ctx.pages()) if (pg !== bigMap && pg !== H.probe && pg !== m) await pg.close();
  await bigMap.bringToFront();
  await sleep(1000); // let newly visible favicons finish loading
  await bigMap.evaluate(() => {
    window.__long = [];
    new PerformanceObserver((l) => l.getEntries().forEach((e) => window.__long.push(Math.round(e.duration)))).observe({ type: 'longtask' });
    window.__frames = [];
    let last = performance.now();
    const tick = (t) => { window.__frames.push(t - last); last = t; if (window.__frames.length < 120) requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
  });
  await bigMap.mouse.move(300, 300);
  await bigMap.mouse.down();
  for (let i = 0; i < 60; i++) await bigMap.mouse.move(300 + i * 8, 300 + i * 4);
  await bigMap.mouse.up();
  await sleep(600);
  const frames = await bigMap.evaluate(() => window.__frames.slice(5));
  frames.sort((a, b) => a - b);
  const p50 = frames[Math.floor(frames.length / 2)];
  const p95 = frames[Math.floor(frames.length * 0.95)];
  const longTasks = await bigMap.evaluate(() => window.__long);
  check('panning 1000 nodes stays smooth (60 fps median, no long tasks)', p50 < 20 && longTasks.length === 0, `p50 ${p50.toFixed(1)} ms, p95 ${p95.toFixed(1)} ms, long tasks ${JSON.stringify(longTasks)}`);
  console.log(`      frames: p50 ${p50.toFixed(1)} ms, p95 ${p95.toFixed(1)} ms`);
  await bigMap.mouse.move(640, 380);
  await bigMap.mouse.wheel(0, -600); await sleep(200);
  await bigMap.screenshot({ path: shots('map-big-zoom.png') });

  // console errors on the map pages
  const errors = [];
  for (const pg of [m, bigMap]) pg.on('pageerror', (e) => errors.push(e.message));
  await m.reload(); await m.waitForSelector('.node'); await sleep(300);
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
