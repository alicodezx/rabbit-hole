// Recorder logic tests: the real background/recorder.js against a fake chrome API
// and an in-memory database. Run: node tests/unit/recorder.test.mjs
import assert from 'node:assert/strict';
import { register } from 'node:module';

register('./db-redirect.mjs', import.meta.url);

// ---- fake chrome
const tabs = new Map();
let session = {};
let activeTab = 1;
globalThis.chrome = {
  tabs: {
    get: async (id) => { if (!tabs.has(id)) throw new Error('no tab'); return { ...tabs.get(id) }; },
    query: async (q) => [...tabs.values()].filter((t) => !q.active || t.id === activeTab),
  },
  windows: { getLastFocused: async () => ({ id: 1, focused: true, incognito: false }) },
  storage: { session: { get: async () => ({ ...session }), set: async (o) => Object.assign(session, o) } },
  runtime: { sendMessage: () => Promise.resolve() },
  action: { setBadgeText: async (o) => { globalThis.badge = o.text; }, setBadgeBackgroundColor: async () => {} },
};
let nextId = 500;
chrome.tabs.create = async (p) => { const id = nextId++; openTab(id, 'about:blank'); return { ...tabs.get(id) }; };
chrome.tabs.update = async (id, p) => { if (!tabs.has(id)) throw new Error('no tab'); if (p.active) activeTab = id; return { ...tabs.get(id) }; };
chrome.windows.update = async () => ({});
const openTab = (id, url = 'chrome://newtab/', extra = {}) => tabs.set(id, { id, url, title: '', windowId: 1, incognito: false, ...extra });

const R = await import('../../background/recorder.js');
const db = await import('./fake-db.mjs');
const D = db._data;

const nodes = () => [...D.nodes.values()];
const nodeByUrl = (u) => nodes().filter((n) => n.url === u);
const ptr = (tabId) => D.tabs.get(tabId)?.nodeId;
const commit = async (tabId, url, transitionType, q = []) => {
  if (tabs.has(tabId)) tabs.get(tabId).url = url;
  await R.onCommitted({ tabId, frameId: 0, url, transitionType, transitionQualifiers: q });
  await R.retime();
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

await R.init();

// 1. typed URL -> new root
openTab(1);
await commit(1, 'https://a.com/', 'typed');
assert.equal(D.sessions.size, 1);
const A = nodeByUrl('https://a.com/')[0];
assert.equal(A.parentId, null);

// title fill-in
tabs.get(1).title = 'Page A';
await R.onTabUpdated(1, { title: 'Page A' }, tabs.get(1));
assert.equal(D.nodes.get(A.id).title, 'Page A');
assert.equal([...D.sessions.values()][0].title, 'Page A');

// 2. link same tab -> child
await sleep(5);
await commit(1, 'https://a.com/b', 'link');
const B = nodeByUrl('https://a.com/b')[0];
assert.equal(B.parentId, A.id);

// 3. open in new tab -> child of source's current node
openTab(2, 'about:blank');
await R.onTabCreated({ id: 2, openerTabId: 1, incognito: false });
await R.onCreatedNavigationTarget({ sourceTabId: 1, tabId: 2, url: 'https://c.com/' });
await commit(2, 'about:blank', 'link'); // window.open blank first
await commit(2, 'https://c.com/', 'link');
const C = nodeByUrl('https://c.com/')[0];
assert.equal(C.parentId, B.id, 'new-tab link is child of source');

// 4. back in tab 1 -> pointer moves, no node
const before = D.nodes.size;
await commit(1, 'https://a.com/', 'link', ['forward_back']);
assert.equal(D.nodes.size, before);
assert.equal(ptr(1), A.id);

// 5. link from A again -> second child of A
await commit(1, 'https://a.com/d', 'link');
const Dn = nodeByUrl('https://a.com/d')[0];
assert.equal(Dn.parentId, A.id);
// forward is gone, back goes to A
await commit(1, 'https://a.com/', 'link', ['forward_back']);
assert.equal(ptr(1), A.id);
await commit(1, 'https://a.com/d', 'link', ['forward_back']);
assert.equal(ptr(1), Dn.id);

// 6. reload ignored
await commit(1, 'https://a.com/d', 'reload');
assert.equal(D.nodes.size, before + 1);

// 7. SPA
await sleep(SPA_WAIT());
await R.onHistoryStateUpdated({ tabId: 2, frameId: 0, url: 'https://c.com/watch?v=1', transitionType: 'link', transitionQualifiers: [] });
const E = nodeByUrl('https://c.com/watch?v=1')[0];
assert.equal(E.parentId, C.id);
await R.onHistoryStateUpdated({ tabId: 2, frameId: 0, url: 'https://c.com/watch?v=1', transitionType: 'link', transitionQualifiers: [] });
assert.equal(nodeByUrl('https://c.com/watch?v=1').length, 1, 'no SPA dup in a row');

// 8. same URL twice in a session -> separate nodes
await sleep(5);
await commit(1, 'https://a.com/', 'link'); // link from D back to A's URL
assert.equal(nodeByUrl('https://a.com/').length, 2);
assert.equal(nodeByUrl('https://a.com/')[1].parentId, Dn.id);

// 9. address-bar search in tab 2 -> new session
const sessionsBefore = D.sessions.size;
await commit(2, 'https://search.example/?q=octopus', 'generated');
assert.equal(D.sessions.size, sessionsBefore + 1);

// 10. incognito ignored
openTab(9, 'about:blank', { incognito: true });
await commit(9, 'https://secret.com/', 'typed');
assert.equal(nodeByUrl('https://secret.com/').length, 0);

// 11. chrome:// ignored and detaches pointer; next link starts new root
await commit(1, 'chrome://settings/', 'typed');
assert.equal(ptr(1), null);

// 12. subframe ignored
await R.onCommitted({ tabId: 1, frameId: 5, url: 'https://ads.com/', transitionType: 'auto_subframe', transitionQualifiers: [] });
assert.equal(nodeByUrl('https://ads.com/').length, 0);

// 13. client redirect merges into current node
await commit(1, 'https://r.com/start', 'typed');
const nBefore = D.nodes.size;
await commit(1, 'https://r.com/landed', 'link', ['client_redirect']);
assert.equal(D.nodes.size, nBefore);
assert.equal(D.nodes.get(ptr(1)).url, 'https://r.com/landed');

// 14. time tracking credits active node
D.meta.get('timing').value.since -= 5000;
activeTab = 2;
await R.retime();
assert.ok(D.nodes.get(ptr(1)).timeSpentMs >= 5000, 'time credited');

// 15. close tab, browser restart, restored tab reattaches
const ptr2 = ptr(2);
await R.onTabRemoved(2);
assert.equal(D.tabs.has(2), false);
session = {}; // browser restart wipes storage.session
const ptr1 = ptr(1);
tabs.clear();
openTab(101, 'https://r.com/landed'); // restored tab 1, new id
await R.init();
assert.equal(ptr(101), ptr1, 'restored tab reattached by URL');
openTab(102);
await commit(102, 'https://search.example/?q=octopus', 'reload'); // reopened closed tab 2
assert.equal(ptr(102), ptr2, 'reopened tab reattached');
await commit(102, 'https://search.example/result', 'link');
assert.equal(nodeByUrl('https://search.example/result')[0].parentId, ptr2);

// 16. late onCreatedNavigationTarget adopts orphan root
openTab(103);
await commit(103, 'https://late.com/', 'link');
const late = nodeByUrl('https://late.com/')[0];
assert.equal(late.parentId, null);
await R.onCreatedNavigationTarget({ sourceTabId: 102, tabId: 103, url: 'https://late.com/' });
const lateAfter = D.nodes.get(late.id);
assert.equal(lateAfter.parentId, nodeByUrl('https://search.example/result')[0].id);
assert.equal(D.sessions.has(late.sessionId), false, 'empty session removed');

// 16b. reopen a step from the popup: no duplicate node
await db.setMeta('settings', {});
const target = nodeByUrl('https://search.example/?q=octopus')[0];
// tab 102 now on /result; target is not held by any tab
const n0 = D.nodes.size;
const res = await R.openNode(target.id, { fromTabId: 102 });
assert.ok(res.tabId);
await R.onTabCreated({ id: res.tabId, openerTabId: 102, incognito: false });
await commit(res.tabId, target.url, 'link');
assert.equal(D.nodes.size, n0, 'revisit creates no node');
assert.equal(ptr(res.tabId), target.id);
// opening a node already shown in a tab switches to it
const sw = await R.openNode(target.id, {});
assert.equal(sw.switched, true);
assert.equal(activeTab, res.tabId);
// revisit that redirects -> child of revisited node
const other = nodeByUrl('https://search.example/result')[0];
await R.onTabRemoved(102);
const res2 = await R.openNode(other.id, {});
await commit(res2.tabId, 'https://search.example/result2', 'link');
assert.equal(nodeByUrl('https://search.example/result2')[0].parentId, other.id);

// 17. paused -> nothing recorded
await db.setMeta('settings', { paused: true });
await commit(103, 'https://paused.com/', 'link');
assert.equal(nodeByUrl('https://paused.com/').length, 0);
await R.setPaused(true);
assert.equal(globalThis.badge, 'off');
activeTab = res.tabId; await R.retime();
assert.equal(D.meta.get('timing').value, null, 'no timing while paused');
await R.setPaused(false);
assert.equal(globalThis.badge, '');

// 18. rename / star / delete session with full cleanup
await db.setMeta('settings', {});
openTab(200);
await commit(200, 'https://del.com/', 'typed');
await sleep(5);
await commit(200, 'https://del.com/a', 'link');
const delRoot = nodeByUrl('https://del.com/')[0];
const delA = nodeByUrl('https://del.com/a')[0];
openTab(201, 'about:blank');
await R.onCreatedNavigationTarget({ sourceTabId: 200, tabId: 201, url: 'https://del.com/b' }); // pending parent into session
openTab(202);
await commit(202, 'https://keep.com/', 'typed');
await sleep(5);
await commit(202, 'https://keep.com/x', 'link');
await R.onTabRemoved(202);                       // closed record outside the session survives
await R.updateSession(delRoot.sessionId, { customName: '  My dive  ', starred: true, evil: 1 });
let sess = D.sessions.get(delRoot.sessionId);
assert.equal(sess.customName, 'My dive');
assert.equal(sess.starred, true);
assert.equal('evil' in sess, false);
activeTab = 200; await R.retime();
assert.equal(D.meta.get('timing').value.nodeId, delA.id);
await R.onTabRemoved(200); openTab(200, 'https://del.com/a'); // closed record pointing into the session
const rec200 = { ...D.tabs.get(200) };
await R.deleteSessions([delRoot.sessionId]);
assert.equal(D.sessions.has(delRoot.sessionId), false);
assert.equal(nodeByUrl('https://del.com/a').length, 0);
assert.equal(D.tabs.get(201).pendingParentId, null, 'pending parent cleared');
assert.ok(!D.meta.get('recentlyClosed').value.some((c) => c.nodeId === delA.id), 'closed record removed');
assert.ok(D.meta.get('recentlyClosed').value.some((c) => c.url === 'https://keep.com/x'), 'other closed records kept');
assert.equal(D.meta.get('timing').value, null, 'timer stopped');
// tab 201 commits: must start a fresh root, not attach to deleted node
await commit(201, 'https://del.com/b', 'link');
assert.equal(nodeByUrl('https://del.com/b')[0].parentId, null);

// 19. settings validation
let sres = await R.setSettings({ excludedSites: ['chase.com', 'CHASE.com', 'bad site!', 'mail.google.com'], autoDeleteDays: '-3' });
assert.deepEqual(sres.settings.excludedSites, ['chase.com', 'mail.google.com']);
assert.equal(sres.settings.autoDeleteDays, 0);

// 20. excluded sites never recorded, and break the chain
openTab(300);
await commit(300, 'https://news.example/', 'typed');
await sleep(5);
await commit(300, 'https://www.chase.com/login', 'link');
assert.equal(nodes().filter((n) => n.url.includes('chase')).length, 0, 'excluded not recorded');
assert.equal(ptr(300), null);
assert.ok(!D.tabs.get(300).trail.some((e) => e.url.includes('chase')), 'excluded url not kept in trail');
await sleep(5);
await commit(300, 'https://after.example/', 'link');
assert.equal(nodeByUrl('https://after.example/')[0].parentId, null, 'page after excluded one starts a new trail');
await R.onHistoryStateUpdated({ tabId: 300, frameId: 0, url: 'https://mail.google.com/inbox', transitionType: 'link', transitionQualifiers: [] });
assert.equal(ptr(300), null, 'SPA onto excluded site detaches');
assert.equal(nodes().filter((n) => n.url.includes('mail.google')).length, 0);

// 21. redact pages already recorded from a site
openTab(301);
await commit(301, 'https://bank.example/', 'typed');
await sleep(5);
await commit(301, 'https://bank.example/acct', 'link');
await sleep(5);
await commit(301, 'https://other.example/', 'link');
const bankRoot = nodeByUrl('https://bank.example/')[0];
D.nodes.get(bankRoot.id).title = 'My Bank';
D.sessions.get(bankRoot.sessionId).title = 'My Bank';
const red = await R.redactSite('bank.example');
assert.equal(red.count, 2);
assert.equal(nodes().filter((n) => n.url.includes('bank.example')).length, 0, 'urls erased');
assert.equal(D.nodes.get(bankRoot.id).redacted, true);
assert.equal(D.nodes.get(bankRoot.id).title, '');
assert.equal(D.sessions.get(bankRoot.sessionId).title, '', 'session title from bank page erased');
assert.equal(nodeByUrl('https://other.example/')[0].parentId !== null, true, 'tree shape kept');
assert.equal((await R.redactSite('bad domain!')).ok, false);

// 22. auto-delete: old unstarred trails go, starred stay, recent stay
const oldS = [...D.sessions.values()].slice(0, 2);
oldS[0].updatedAt = Date.now() - 40 * 86400e3; oldS[0].starred = false;
oldS[1].updatedAt = Date.now() - 40 * 86400e3; oldS[1].starred = true;
const before22 = D.sessions.size;
await R.setSettings({ autoDeleteDays: 30 });
assert.equal(D.sessions.has(oldS[0].id), false, 'old trail deleted');
assert.equal(D.sessions.has(oldS[1].id), true, 'starred kept');
assert.equal(D.sessions.size, before22 - 1);
await R.setSettings({ autoDeleteKeepStarred: false });
assert.equal(D.sessions.has(oldS[1].id), false, 'starred deleted when not kept');

// 23. wipe keeps settings
await R.wipeAll();
assert.equal(D.sessions.size, 0);
assert.deepEqual((await R.getSettings()).excludedSites, ['chase.com', 'mail.google.com']);
assert.equal((await R.getSettings()).autoDeleteDays, 30);

// sessions nodeCount consistent
for (const s of D.sessions.values()) {
  assert.equal(s.nodeCount, nodes().filter((n) => n.sessionId === s.id).length, 'nodeCount ' + s.title);
}
console.log('recorder tests passed');

function SPA_WAIT() { return 1600; }
