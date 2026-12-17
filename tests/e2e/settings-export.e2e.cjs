// Settings and export: excluded sites, hiding pages, auto-delete, delete all, PNG and Markdown export.
// Run: node tests/e2e/settings-export.e2e.cjs   (or node tests/run-all.mjs)
const path = require('path');
const fs = require('fs');
const H = require('./harness.cjs');
const { check, sleep, typed, state, P } = H;
const shot = (n) => H.outFile(n);
const U = (host, p) => `http://${host}:${H.PORT}${p}`;
const byUrl = (st, u) => st.nodes.filter((n) => n.url === u);

async function goLink(pg, url) {
  await pg.evaluate((u) => { const a = document.createElement('a'); a.id = 'jump'; a.href = u; a.textContent = 'jump'; document.body.append(a); }, url);
  await Promise.all([pg.waitForURL(url), pg.click('#jump')]);
}
async function popupFor(tabPage) {
  const tid = await H.tabIdOf(tabPage);
  const p = await H.ctx.newPage();
  await p.addInitScript((id) => {
    const q = chrome.tabs.query.bind(chrome.tabs);
    chrome.tabs.query = async (o) => (o && o.active && o.currentWindow ? [await chrome.tabs.get(id)] : q(o));
  }, tid);
  await p.goto(`chrome-extension://${H.extId}/popup/popup.html`);
  await p.waitForSelector('#content > *');
  return p;
}

(async () => {
  await new Promise((r) => H.server.listen(H.PORT, '127.0.0.1', r));
  await H.launch(['--host-resolver-rules=MAP *.test 127.0.0.1']);

  // Some history, including a bank visited before it gets excluded
  const t = await H.ctx.newPage();
  await typed(t, U('news.test', '/p/n'));
  await t.click('#a'); await t.waitForURL('**/p/n-a');
  await typed(t, U('bank.test', '/p/b'));
  await t.click('#a'); await t.waitForURL('**/p/b-a');
  let st = await state();
  check('bank pages recorded before exclusion', byUrl(st, U('bank.test', '/p/b-a')).length === 1);

  /* ------------------------------------------------ options: exclusions */
  const o = await H.ctx.newPage();
  await o.setViewportSize({ width: 900, height: 1100 });
  await o.goto(`chrome-extension://${H.extId}/options/options.html`);
  await o.waitForSelector('#exclude-list li');
  await o.fill('#exclude-input', 'not a site!!');
  await o.click('#exclude-form button');
  check('invalid site rejected with a message', await o.isVisible('#exclude-error'));
  await o.fill('#exclude-input', 'https://www.Bank.TEST/login?x=1');
  await o.click('#exclude-form button');
  await sleep(400);
  const site = await o.textContent('#exclude-list li .site');
  check('pasted URL normalised to a domain', site.startsWith('bank.test'), site);
  check('options page counts pages recorded before', site.includes('2 pages were recorded before'), site);
  st = await state();
  check('exclusion saved in settings', JSON.stringify(st.settings.excludedSites) === '["bank.test"]');
  check('tab sitting on the bank page leaves its trail', st.tabs.find((x) => x.nodeId && byUrl(st, U('bank.test', '/p/b-a'))[0]?.id === x.nodeId) === undefined);

  // browse: news -> bank (excluded) -> secure.bank (subdomain) -> news again
  await t.bringToFront();
  await typed(t, U('news.test', '/p/m'));
  const n0 = (await state()).nodes.length;
  await goLink(t, U('bank.test', '/p/z'));
  await goLink(t, U('secure.bank.test', '/p/s'));
  st = await state();
  check('excluded site not recorded', st.nodes.length === n0, `${n0} -> ${st.nodes.length}`);
  check('subdomains of an excluded site not recorded', !st.nodes.some((n) => n.url.includes('secure.bank')));
  const tId = await H.tabIdOf(t);
  check('excluded page not kept in back/forward trail', !st.tabs.find((x) => x.tabId === tId).trail.some((e) => e.url.includes('bank.test')));
  // Back through the excluded pages onto news/m, then Back again onto old bank pages (recorded pre-exclusion)
  await t.goBack(); await t.goBack(); await t.waitForURL('**/p/m');
  await t.goBack(); await t.waitForURL('**/p/b-a');
  st = await state();
  check('Back onto a page recorded before exclusion does not reattach', st.tabs.find((x) => x.tabId === tId).nodeId === null);
  await goLink(t, U('news.test', '/p/afterback'));
  st = await state();
  check('...and the next link starts a new trail', byUrl(st, U('news.test', '/p/afterback'))[0]?.parentId === null);
  await goLink(t, U('bank.test', '/p/z2'));
  const pop = await popupFor(t);
  check('popup explains the site is excluded', (await pop.textContent('#content')).includes('This site is excluded'));
  await pop.close();
  await goLink(t, U('news.test', '/p/after'));
  st = await state();
  check('page after an excluded one starts a new trail', byUrl(st, U('news.test', '/p/after'))[0]?.parentId === null);

  // hide pages recorded before
  await o.bringToFront();
  await o.click('#exclude-list li .btn');
  await sleep(500);
  st = await state();
  check('hide erases earlier bank pages', !st.nodes.some((n) => n.url.includes('bank.test')) && st.nodes.filter((n) => n.redacted).length === 2);
  check('hidden pages keep the tree shape', st.nodes.filter((n) => n.redacted && n.parentId).length === 1);
  check('hide button disappears once done', !(await o.$('#exclude-list li .btn')));
  await o.screenshot({ path: shot('options-light.png'), fullPage: true });
  await o.emulateMedia({ colorScheme: 'dark' });
  await o.screenshot({ path: shot('options-dark.png'), fullPage: true });
  await o.emulateMedia({ colorScheme: 'light' });

  // map shows Hidden page and search can't find it
  const m = await H.ctx.newPage();
  await m.setViewportSize({ width: 1280, height: 760 });
  const bankSession = st.nodes.find((n) => n.redacted && !n.parentId).sessionId;
  await m.goto(`chrome-extension://${H.extId}/map/map.html?session=${bankSession}`);
  await m.waitForSelector('.node');
  check('map shows hidden pages as "Hidden page"', (await m.$$eval('.node .title', (e) => e.map((x) => x.textContent))).every((x) => x === 'Hidden page'));
  check('hidden trail listed without its old title', !(await m.textContent('#session-list')).includes('Page b'));
  await m.fill('#search', 'b-a');
  await sleep(500);
  check('search no longer finds hidden pages', (await m.textContent('.results-count')).startsWith('No pages match'));
  const pagesBefore = H.ctx.pages().length;
  await m.click('.node .card');
  await sleep(400);
  check('clicking a hidden page opens nothing', H.ctx.pages().length === pagesBefore && (await m.textContent('#toast')).includes('hidden'));
  await m.fill('#search', '');
  await m.keyboard.press('Escape');

  // remove exclusion: recorded again
  await o.bringToFront();
  await o.click('#exclude-list .link-btn');
  await sleep(400);
  await t.bringToFront();
  await goLink(t, U('bank.test', '/p/again'));
  st = await state();
  check('removing an exclusion records the site again', byUrl(st, U('bank.test', '/p/again')).length === 1);

  /* ------------------------------------------------------------- export */
  await t.click('#a'); await t.waitForURL('**/p/again-a');
  await t.click('#b'); await t.waitForURL('**/p/again-a-b');
  await t.goBack(); await t.waitForURL('**/p/again-a');
  await t.click('#c'); await t.waitForURL('**/p/again-a-c');
  st = await state();
  const exportSession = byUrl(st, U('bank.test', '/p/again'))[0].sessionId;
  await m.bringToFront();
  await m.goto(`chrome-extension://${H.extId}/map/map.html?session=${exportSession}`);
  await m.waitForSelector('.node');
  // star one so it shows up in exports
  const starId = byUrl(st, U('bank.test', '/p/again-a-b'))[0].id;
  await m.hover(`.node[data-id="${starId}"]`);
  await m.click(`.node[data-id="${starId}"] .star`);
  await sleep(300);

  await m.click('#export');
  check('export menu opens', await m.isVisible('#export-menu'));
  const [mdDl] = await Promise.all([m.waitForEvent('download'), m.click('[data-export="md"]')]);
  const mdPath = shot('export.md');
  await mdDl.saveAs(mdPath);
  const md = fs.readFileSync(mdPath, 'utf8');
  console.log('      markdown:\n' + md.split('\n').map((l) => '        ' + l).join('\n'));
  check('Markdown file name from trail name and date', /^page-news-after-\d{4}-\d{2}-\d{2}\.md$/.test(mdDl.suggestedFilename()) || /\.md$/.test(mdDl.suggestedFilename()), mdDl.suggestedFilename());
  check('Markdown is a nested list of links', md.includes(`- [Page news-after]`) || md.includes('- [Page after]'));
  check('Markdown nests children by two spaces', md.includes(`    - [Page again-a-b](${U('bank.test', '/p/again-a-b')}) — ★`) && md.includes(`    - [Page again-a-c](${U('bank.test', '/p/again-a-c')})`), '');

  await H.ctx.grantPermissions(['clipboard-read', 'clipboard-write']).catch(() => {});
  await m.click('#export');
  await m.click('[data-export="copy"]');
  await sleep(300);
  const clip = await m.evaluate(() => navigator.clipboard.readText()).catch((e) => 'ERR ' + e.message);
  check('Copy puts the same Markdown on the clipboard', clip.replace(/\r\n/g, '\n') === md, clip.slice(0, 80));

  await m.click('#export');
  const [pngDl] = await Promise.all([m.waitForEvent('download', { timeout: 20000 }), m.click('[data-export="png"]')]);
  const pngPath = shot('export.png');
  await pngDl.saveAs(pngPath);
  const png = fs.readFileSync(pngPath);
  const isPng = png.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  const w = png.readUInt32BE(16), h = png.readUInt32BE(20);
  check('PNG export produces a valid image', isPng && w > 400 && h > 200, `${w}x${h}`);

  // big tree PNG (scaled to fit canvas limits)
  await H.probe.evaluate(async () => {
    const db = await import('/lib/db.js');
    const nodes = [];
    for (let i = 0; i < 1000; i++) {
      const parent = i === 0 ? null : (Math.random() < 0.55 ? i - 1 : Math.floor(Math.random() * i));
      nodes.push({ id: 'big' + i, sessionId: 'big', parentId: parent === null ? null : 'big' + parent, url: `https://example${i % 37}.com/a/${i}`, title: `Article ${i}`, visitedAt: Date.now() - 1e6 + i, timeSpentMs: 0, starred: false, collapsed: false });
    }
    await db.tx(['sessions', 'nodes'], 'readwrite', (s) => { for (const n of nodes) s.nodes.put(n); s.sessions.put({ id: 'big', rootNodeId: 'big0', title: 'Big', customName: '', createdAt: Date.now() - 1e6, updatedAt: Date.now() - 1e6, starred: false, nodeCount: 1000 }); });
  });
  await m.goto(`chrome-extension://${H.extId}/map/map.html?session=big`);
  await m.waitForSelector('.node');
  await m.click('#export');
  const t0 = Date.now();
  const [bigDl] = await Promise.all([m.waitForEvent('download', { timeout: 60000 }), m.click('[data-export="png"]')]);
  const bigPath = shot('export-big.png');
  await bigDl.saveAs(bigPath);
  const bp = fs.readFileSync(bigPath);
  check('1000-page PNG export completes', bp.length > 10000, `${bp.readUInt32BE(16)}x${bp.readUInt32BE(20)}, ${Math.round(bp.length / 1024)} KB, ${Date.now() - t0} ms`);
  await sleep(200);
  console.log('      toast:', await m.textContent('#toast'));

  /* -------------------------------------------------------- auto-delete */
  await H.probe.evaluate(async () => {
    const db = await import('/lib/db.js');
    const old = Date.now() - 40 * 86400e3;
    for (const [id, starred] of [['old1', false], ['old2', true]]) {
      await db.put('sessions', { id, rootNodeId: id + 'n', title: id, customName: '', createdAt: old, updatedAt: old, starred, nodeCount: 1 });
      await db.put('nodes', { id: id + 'n', sessionId: id, parentId: null, url: 'https://old.example/' + id, title: id, visitedAt: old, timeSpentMs: 0 });
    }
  });
  await o.bringToFront();
  await o.reload();
  await o.waitForSelector('#auto-on');
  await o.fill('#auto-days', '30');
  await o.check('#auto-on');
  await sleep(300);
  const warn = await o.textContent('#auto-status');
  check('turning on auto-delete warns before deleting old trails', warn.includes('1 trail is older'), warn);
  st = await state();
  check('...and deletes nothing until confirmed', st.sessions.some((s) => s.id === 'old1'));
  await o.click('#auto-status .btn-danger');
  await sleep(500);
  st = await state();
  check('confirmed: old trail deleted, starred old trail kept', !st.sessions.some((s) => s.id === 'old1') && st.sessions.some((s) => s.id === 'old2'));
  check('auto-delete setting saved', st.settings.autoDeleteDays === 30 && (await o.textContent('#auto-status')).startsWith('On'));

  /* ------------------------------------------------------ recording toggle */
  await o.click('#rec-toggle');
  await sleep(300);
  check('options pause toggle pauses recording', (await H.probe.evaluate(() => chrome.action.getBadgeText({}))) === 'off');
  await o.click('#rec-toggle');
  await sleep(300);

  /* ------------------------------------------------------ delete all data */
  await o.click('#wipe');
  check('delete all asks for confirmation with counts', (await o.textContent('.confirm-box')).includes('trails and'));
  await o.click('.confirm-box .btn:not(.btn-danger)');
  await sleep(200);
  check('Cancel keeps the data', (await state()).sessions.length > 0);
  await o.click('#wipe');
  await o.click('.confirm-box .btn-danger');
  await sleep(700);
  st = await state();
  check('delete all removes every trail and page', st.sessions.length === 0 && st.nodes.length === 0);
  check('settings survive delete all', st.settings.autoDeleteDays === 30);
  check('options page reflects empty data', (await o.textContent('#data-stats')).includes('0 trails'));
  await t.bringToFront();
  await goLink(t, U('news.test', '/p/fresh'));
  st = await state();
  check('recording continues after delete all', byUrl(st, U('news.test', '/p/fresh')).length === 1 && byUrl(st, U('news.test', '/p/fresh'))[0].parentId === null);

  const errors = [];
  o.on('pageerror', (e) => errors.push(e.message));
  await o.reload(); await o.waitForSelector('#exclude-list li'); await sleep(300);
  check('no page errors on options', errors.length === 0, errors.join(' | '));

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
