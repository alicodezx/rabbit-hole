// Shared end-to-end harness: loads the unpacked extension into Chromium (via
// Playwright), serves a small local test site, and reads the extension's
// IndexedDB back so tests can check exactly what was recorded.
//
// Finds its dependencies on its own; override with environment variables:
//   PW_CORE        path to a playwright-core (or playwright) package
//   CHROMIUM_PATH  Chromium/Chrome for Testing executable (branded Chrome can't load unpacked extensions from the command line)
//   HEADED=1       show the browser window
//   RH_TEST_OUT    folder for screenshots and exported files (default: <tmp>/rabbit-hole-tests)
const path = require('path');
const http = require('http');
const fs = require('fs');
const os = require('os');
const { findPlaywright, findChromium } = require('./find-deps.cjs');

const { chromium } = findPlaywright();
const EXT = path.resolve(__dirname, '..', '..');
const EXE = findChromium(chromium);
const OUT = process.env.RH_TEST_OUT || path.join(os.tmpdir(), 'rabbit-hole-tests');
fs.mkdirSync(OUT, { recursive: true });
const outFile = (name) => path.join(OUT, name);
module.exports = {};

const PORT = 8766;
const O = `http://127.0.0.1:${PORT}`;
const HEADLESS = process.env.HEADED ? false : true;

/* ------------------------------------------------------------ test site */
function page(title, body, head = '') {
  return `<!doctype html><html><head><title>${title}</title>${head}</head><body><h1>${title}</h1>${body}</body></html>`;
}
const server = http.createServer((req, res) => {
  const u = new URL(req.url, O);
  res.setHeader('Content-Type', 'text/html');
  if (u.pathname === '/favicon.ico') { res.statusCode = 404; return res.end(); }
  if (u.pathname.startsWith('/p/')) {
    const name = u.pathname.slice(3);
    return res.end(page(`Page ${name}`, `
      <p><a id="a" href="/p/${name}-a">${name}-a</a></p>
      <p><a id="b" href="/p/${name}-b">${name}-b</a></p>
      <p><a id="c" href="/p/${name}-c">${name}-c</a></p>
      <p><a id="blank" target="_blank" href="/p/${name}-new">${name}-new (target=_blank)</a></p>
      <p><a id="redir" href="/redirect">client redirect</a></p>
      <p><a id="spa" href="/spa">spa</a></p>`));
  }
  if (u.pathname === '/redirect') {
    return res.end(page('Redirecting', '', `<script>setTimeout(()=>location.replace('/p/landed'),100)</script>`));
  }
  if (u.pathname === '/clean') {
    return res.end(page('Cleanup page', '<a id="a" href="/p/clean-a">a</a>', `<script>history.replaceState(null,'', '/clean?tidy=1')</script>`));
  }
  if (u.pathname.startsWith('/spa')) {
    return res.end(page('SPA', `
      <button id="v1" onclick="history.pushState(null,'','/spa/video1');document.title='Video 1'">v1</button>
      <button id="v2" onclick="history.pushState(null,'','/spa/video2');document.title='Video 2'">v2</button>`));
  }
  res.statusCode = 404; res.end('nope');
});

/* -------------------------------------------------------------- harness */
const results = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function check(name, cond, detail = '') {
  results.push({ name, ok: !!cond, detail });
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${!cond && detail ? '  -- ' + detail : ''}`);
}

let ctx, extId, probe, sw;
const userDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rh-e2e-'));

async function launch(extraArgs = []) {
  ctx = await chromium.launchPersistentContext(userDir, {
    executablePath: EXE,
    headless: HEADLESS,
    args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`, ...extraArgs],
    viewport: { width: 1000, height: 700 },
  });
  sw = ctx.serviceWorkers()[0] || (await ctx.waitForEvent('serviceworker'));
  extId = new URL(sw.url()).host;
  probe = await ctx.newPage();
  await probe.goto(`chrome-extension://${extId}/map/map.html`);
}

async function state() {
  await sleep(600); // let the queue drain
  return probe.evaluate(async () => {
    const db = await import('/lib/db.js');
    return {
      sessions: await db.getAll('sessions'),
      nodes: await db.getAll('nodes'),
      tabs: await db.getAll('tabs'),
      settings: await db.getMeta('settings', {}),
      timing: await db.getMeta('timing', null),
    };
  });
}
const P = (u) => new URL(u).pathname + new URL(u).search;
const byPath = (st, p) => st.nodes.filter((n) => P(n.url) === p);
const one = (st, p) => byPath(st, p)[0];
const parentPath = (st, p) => { const n = one(st, p); const par = n && st.nodes.find((x) => x.id === n.parentId); return par ? P(par.url) : null; };

async function typed(pg, url, transitionType = 'typed') {
  const cdp = await ctx.newCDPSession(pg);
  await cdp.send('Page.navigate', { url, transitionType });
  await pg.waitForLoadState('load');
  await cdp.detach();
}
async function tabIdOf(pg) {
  const url = pg.url();
  return probe.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url === u)?.id, url);
}

Object.assign(module.exports, {
  outFile, OUT, EXT,
  server, check, results, sleep, launch, state, P, byPath, one, parentPath, typed, tabIdOf, O, PORT,
});
Object.defineProperties(module.exports, {
  ctx: { get: () => ctx }, extId: { get: () => extId }, probe: { get: () => probe }, sw: { get: () => sw },
});
