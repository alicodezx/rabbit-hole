// The recorder: turns browser navigation events into sessions and nodes.
//
// Every piece of state lives in IndexedDB. The service worker may be killed at
// any moment, so nothing important is kept only in memory. The only in-memory
// thing is the event queue below, and losing it just means losing events that
// were never delivered anyway.

import * as db from '../lib/db.js';
import { isRecordableUrl, isExcludedUrl, stripHash, sameOrigin, samePath } from '../lib/url.js';

// Transitions that always start a new tree (a fresh start in the browser).
const STRONG_ROOT_TRANSITIONS = new Set([
  'typed', 'auto_bookmark', 'generated', 'keyword', 'keyword_generated',
]);
// Transitions that start a new tree unless we know which tab opened this one.
const WEAK_ROOT_TRANSITIONS = new Set(['start_page', 'auto_toplevel']);

const TRAIL_MAX = 100;                         // back/forward entries kept per tab
const CLOSED_MAX = 200;                        // closed-tab records kept for reattaching
const CLOSED_TTL_MS = 30 * 24 * 3600 * 1000;   // ...for at most 30 days
const DUPLICATE_WINDOW_MS = 3000;              // same URL twice this fast = one visit
const CLIENT_REDIRECT_WINDOW_MS = 10000;       // JS/meta redirect soon after load = same visit
const SPA_REPLACE_WINDOW_MS = 1500;            // query/hash rewrite right after load = URL cleanup
const SPA_REWRITE_WINDOW_MS = 400;             // path rewrite this soon = cleanup too (faster than a click)
const ORPHAN_ADOPT_WINDOW_MS = 5000;           // late onCreatedNavigationTarget
const TIMING_CAP_MS = 60 * 60 * 1000;          // never credit more than 1 h in one span

const now = () => Date.now();
const uid = () => crypto.randomUUID();

/* ------------------------------------------------------------------ queue */

// All handlers run one at a time, in the order events arrived. That keeps
// read-modify-write sequences on IndexedDB from interleaving.
let chain = Promise.resolve();
export function enqueue(label, fn) {
  const run = chain.then(fn).catch((err) => console.error('[RabbitHole]', label, err));
  chain = run;
  return run;
}

/** Tell open extension pages (debug page, later the map) that data changed. */
export function notifyChanged() {
  chrome.runtime.sendMessage({ type: 'rh:changed' }).catch(() => { /* no page open */ });
}

/* --------------------------------------------------------------- helpers */

export const DEFAULT_SETTINGS = {
  paused: false,
  excludedSites: [],     // bare domains; subdomains are excluded too
  autoDeleteDays: 0,     // 0 = keep forever
  autoDeleteKeepStarred: true,
};

export async function getSettings() {
  return { ...DEFAULT_SETTINGS, ...(await db.getMeta('settings', {})) };
}

async function isPaused() {
  return (await getSettings()).paused;
}

/** Not recorded: paused, a browser page, or an excluded site. */
function blocked(url, settings) {
  return settings.paused || !isRecordableUrl(url) || isExcludedUrl(url, settings.excludedSites);
}

async function getBrowserTab(tabId) {
  if (tabId == null || tabId < 0) return null;
  try {
    return await chrome.tabs.get(tabId);
  } catch {
    return null; // tab already gone
  }
}

function blankTabRecord(tabId) {
  return {
    tabId,
    nodeId: null,          // node this tab is currently on
    sessionId: null,
    pendingParentId: null, // set when another tab opened this one
    trail: [],             // [{ nodeId, url }] mirrors the tab's back/forward list
    trailIndex: -1,
    prerender: null,       // stashed prerender commit, applied on activation
    expectNode: null,      // { nodeId, url } when we opened this tab to revisit a node
  };
}

async function loadTabRecord(tabId) {
  return (await db.get('tabs', tabId)) || blankTabRecord(tabId);
}

const saveTab = (rec) => db.put('tabs', rec);

function setPointer(rec, node) {
  rec.nodeId = node ? node.id : null;
  rec.sessionId = node ? node.sessionId : null;
}

function pushTrail(rec, entry) {
  rec.trail = rec.trail.slice(0, rec.trailIndex + 1);
  rec.trail.push(entry);
  if (rec.trail.length > TRAIL_MAX) rec.trail = rec.trail.slice(-TRAIL_MAX);
  rec.trailIndex = rec.trail.length - 1;
}

/** Find the trail entry for a back/forward target, searching outward from the current position. */
function findInTrail(rec, url) {
  const { trail, trailIndex } = rec;
  const match = (cmp) => {
    for (let d = 1; d < trail.length; d++) {
      for (const i of [trailIndex - d, trailIndex + d]) {
        if (i >= 0 && i < trail.length && cmp(trail[i].url)) return i;
      }
    }
    if (trailIndex >= 0 && trailIndex < trail.length && cmp(trail[trailIndex].url)) return trailIndex;
    return -1;
  };
  const exact = match((u) => u === url);
  return exact >= 0 ? exact : match((u) => stripHash(u) === stripHash(url));
}

function titleFromTab(tab, url) {
  if (!tab || stripHash(tab.url || '') !== stripHash(url)) return { title: '', faviconUrl: '' };
  const title = tab.title && tab.title !== tab.url ? tab.title : '';
  return { title, faviconUrl: tab.favIconUrl || '' };
}

/* ----------------------------------------------------------- node writes */

/** Create a node. With no parent (or a parent whose session was deleted) it becomes the root of a new session. */
async function createNode({ parent, url, tab, tabId, transition }) {
  const t = now();
  const { title, faviconUrl } = titleFromTab(tab, url);
  const node = {
    id: uid(),
    sessionId: parent ? parent.sessionId : null,
    parentId: parent ? parent.id : null,
    url,
    title,
    faviconUrl,
    tabId,
    visitedAt: t,
    timeSpentMs: 0,
    starred: false,
    collapsed: false,
    transition,
  };
  await db.tx(['sessions', 'nodes'], 'readwrite', async (s) => {
    let session = node.sessionId ? await db.req(s.sessions.get(node.sessionId)) : null;
    if (!session) {
      node.parentId = null;
      node.sessionId = uid();
      session = {
        id: node.sessionId,
        rootNodeId: node.id,
        title: node.title,
        customName: '',
        createdAt: t,
        updatedAt: t,
        starred: false,
        nodeCount: 0,
      };
    }
    session.updatedAt = t;
    session.nodeCount = (session.nodeCount || 0) + 1;
    s.nodes.put(node);
    s.sessions.put(session);
  });
  if (!node.parentId) await maybeAutoDelete();
  return node;
}

/** Save a node; if it is a session root, keep the session's default title in step. */
async function saveNode(node) {
  await db.tx(['sessions', 'nodes'], 'readwrite', async (s) => {
    s.nodes.put(node);
    if (!node.parentId) {
      const session = await db.req(s.sessions.get(node.sessionId));
      if (session && session.rootNodeId === node.id && session.title !== node.title) {
        session.title = node.title;
        s.sessions.put(session);
      }
    }
  });
}

/** Rewrite a node in place (redirect / SPA URL cleanup) instead of adding a child. */
async function replaceNodeUrl(rec, node, url, tab) {
  node.url = url;
  const meta = titleFromTab(tab, url);
  if (meta.title) node.title = meta.title;
  if (meta.faviconUrl) node.faviconUrl = meta.faviconUrl;
  await saveNode(node);
  const entry = rec.trail[rec.trailIndex];
  if (entry && entry.nodeId === node.id) entry.url = url;
}

/* ------------------------------------------------- closed tabs / restore */

async function rememberClosed(recs) {
  const withNodes = recs.filter((r) => r.nodeId);
  if (!withNodes.length) return;
  const closed = await db.getMeta('recentlyClosed', []);
  for (const r of withNodes) {
    const node = await db.get('nodes', r.nodeId);
    if (!node) continue;
    closed.unshift({
      tabId: r.tabId,
      nodeId: r.nodeId,
      url: node.url,
      trail: r.trail,
      trailIndex: r.trailIndex,
      closedAt: now(),
    });
  }
  await db.setMeta('recentlyClosed', closed.slice(0, CLOSED_MAX));
}

/**
 * A tab with no pointer shows a URL we recorded in a tab that has since closed
 * (reopen closed tab, browser restart, extension reload). Point it back at that node.
 */
async function tryReattach(rec, url) {
  if (blocked(url, await getSettings())) return false;
  let closed = await db.getMeta('recentlyClosed', []);
  const fresh = closed.filter((c) => now() - c.closedAt < CLOSED_TTL_MS);
  const finders = [
    (c) => c.tabId === rec.tabId && c.url === url,
    (c) => c.url === url,
    (c) => stripHash(c.url) === stripHash(url),
  ];
  let idx = -1;
  for (const f of finders) {
    idx = fresh.findIndex(f);
    if (idx >= 0) break;
  }
  if (idx < 0) {
    if (fresh.length !== closed.length) await db.setMeta('recentlyClosed', fresh);
    return false;
  }
  const entry = fresh[idx];
  fresh.splice(idx, 1);
  await db.setMeta('recentlyClosed', fresh);

  const node = await db.get('nodes', entry.nodeId);
  if (!node) return false;
  const trailOk = entry.trail?.[entry.trailIndex]?.nodeId === node.id;
  rec.trail = trailOk ? entry.trail : [{ nodeId: node.id, url: node.url }];
  rec.trailIndex = trailOk ? entry.trailIndex : 0;
  setPointer(rec, node);
  return true;
}

/* --------------------------------------------------------- back / forward */

async function moveAlongTrail(rec, url) {
  const settings = await getSettings();
  if (blocked(url, settings)) {
    // Back/forward onto a page we don't record: the tab leaves the tree.
    const idx = findInTrail(rec, url);
    if (idx >= 0) rec.trailIndex = idx;
    setPointer(rec, null);
    return;
  }
  const idx = findInTrail(rec, url);
  if (idx >= 0) {
    rec.trailIndex = idx;
    const entry = rec.trail[idx];
    const node = entry.nodeId ? await db.get('nodes', entry.nodeId) : null;
    setPointer(rec, node || null);
    return;
  }
  if (!rec.nodeId && (await tryReattach(rec, url))) return;
  // Not in this tab's trail: fall back to the latest node with this URL in the same session.
  if (rec.sessionId) {
    const nodes = await db.getAllByIndex('nodes', 'sessionId', rec.sessionId);
    const match = nodes
      .filter((n) => n.url === url || stripHash(n.url) === stripHash(url))
      .sort((a, b) => b.visitedAt - a.visitedAt)[0];
    if (match) {
      rec.trail = [{ nodeId: match.id, url }];
      rec.trailIndex = 0;
      setPointer(rec, match);
      return;
    }
  }
  // Unknown page: never create a node on back/forward. The next link starts a new tree.
  setPointer(rec, null);
}

/* -------------------------------------------------------- event handlers */

/** webNavigation.onCommitted */
export async function onCommitted(d) {
  if (d.frameId !== 0) {
    // Prerendered pages (omnibox prediction) commit in a hidden frame. Remember the
    // commit and apply it only if the user actually goes there (see onTabUpdated).
    if (d.documentLifecycle === 'prerender' && d.frameType === 'outermost_frame') {
      const tab = await getBrowserTab(d.tabId);
      if (!tab || tab.incognito) return;
      const rec = await loadTabRecord(d.tabId);
      rec.prerender = {
        url: d.url,
        transitionType: d.transitionType,
        transitionQualifiers: d.transitionQualifiers || [],
      };
      await saveTab(rec);
    }
    return;
  }
  await handleMainFrameCommit(d);
}

async function handleMainFrameCommit({ tabId, url, transitionType: t, transitionQualifiers }) {
  const tab = await getBrowserTab(tabId);
  if (!tab || tab.incognito) return;
  const q = transitionQualifiers || [];
  const rec = await loadTabRecord(tabId);
  rec.prerender = null;
  const settings = await getSettings();
  const paused = settings.paused;

  // Reload: ignore. A pointer-less tab may be a restored one, so try to reattach.
  if (t === 'reload') {
    if (!rec.nodeId && !paused) await tryReattach(rec, url);
    await saveTab(rec);
    return;
  }

  // Back / forward: never create a node, just move the pointer.
  if (q.includes('forward_back')) {
    await moveAlongTrail(rec, url);
    await saveTab(rec);
    return;
  }

  // Not recorded (browser page, paused, excluded site): the tab leaves the tree.
  if (blocked(url, settings)) {
    const excluded = isExcludedUrl(url, settings.excludedSites);
    // An excluded page is not even remembered in the back/forward trail.
    pushTrail(rec, { nodeId: null, url: excluded ? '' : url });
    setPointer(rec, null);
    // Keep pendingParentId through about:blank, which window.open often commits first.
    if (paused || excluded) { rec.pendingParentId = null; rec.expectNode = null; }
    await saveTab(rec);
    return;
  }

  // The tab was opened from the popup/map to revisit a recorded node: point at that
  // node instead of creating a new one. If the site redirected elsewhere, record the
  // new page as a step from the revisited node.
  let forcedParent = null;
  if (rec.expectNode) {
    const expected = await db.get('nodes', rec.expectNode.nodeId);
    rec.expectNode = null;
    if (expected && stripHash(expected.url) === stripHash(url)) {
      rec.pendingParentId = null;
      pushTrail(rec, { nodeId: expected.id, url });
      setPointer(rec, expected);
      await saveTab(rec);
      return;
    }
    forcedParent = expected || null;
  }

  const current = rec.nodeId ? await db.get('nodes', rec.nodeId) : null;

  // The same commit reported twice (e.g. prerender activation + commit).
  if (current && current.url === url && now() - current.visitedAt < DUPLICATE_WINDOW_MS) {
    await saveTab(rec);
    return;
  }

  // A JS/meta redirect right after a page loaded is the same visit, not a new step.
  if (current && q.includes('client_redirect') && now() - current.visitedAt < CLIENT_REDIRECT_WINDOW_MS) {
    await replaceNodeUrl(rec, current, url, tab);
    await saveTab(rec);
    return;
  }

  const strongRoot = STRONG_ROOT_TRANSITIONS.has(t) || q.includes('from_address_bar');
  let parent = forcedParent;
  if (!parent && !strongRoot) {
    if (rec.pendingParentId) {
      parent = (await db.get('nodes', rec.pendingParentId)) || null;
    } else if (current && !WEAK_ROOT_TRANSITIONS.has(t)) {
      parent = current;
    } else if (!current && (await tryReattach(rec, url))) {
      // A restored tab showing a page we already recorded: keep its old node.
      await saveTab(rec);
      return;
    }
  }

  const node = await createNode({ parent, url, tab, tabId, transition: t });
  rec.pendingParentId = null;
  pushTrail(rec, { nodeId: node.id, url });
  setPointer(rec, node);
  await saveTab(rec);
}

/** webNavigation.onHistoryStateUpdated (single-page apps using pushState/replaceState). */
export async function onHistoryStateUpdated(d) {
  if (d.frameId !== 0) return;
  const tab = await getBrowserTab(d.tabId);
  if (!tab || tab.incognito) return;
  const q = d.transitionQualifiers || [];
  const rec = await loadTabRecord(d.tabId);

  if (q.includes('forward_back')) {
    await moveAlongTrail(rec, d.url);
    await saveTab(rec);
    return;
  }
  if (!isRecordableUrl(d.url)) return;
  const settings = await getSettings();
  if (blocked(d.url, settings)) {
    // The tab moved on while paused / onto an excluded page; don't let a later step hang off the old node.
    pushTrail(rec, { nodeId: null, url: isExcludedUrl(d.url, settings.excludedSites) ? '' : d.url });
    setPointer(rec, null);
    await saveTab(rec);
    return;
  }

  const current = rec.nodeId ? await db.get('nodes', rec.nodeId) : null;
  if (current && current.url === d.url) return; // no duplicate nodes in a row

  // Many sites rewrite the URL right after loading (tracking params, canonical paths).
  const age = current ? now() - current.visitedAt : Infinity;
  const isCleanup = current && sameOrigin(current.url, d.url) &&
    ((age < SPA_REPLACE_WINDOW_MS && samePath(current.url, d.url)) || age < SPA_REWRITE_WINDOW_MS);
  if (isCleanup) {
    await replaceNodeUrl(rec, current, d.url, tab);
    await saveTab(rec);
    return;
  }

  let parent = current;
  if (!parent && rec.pendingParentId) parent = (await db.get('nodes', rec.pendingParentId)) || null;
  const node = await createNode({ parent, url: d.url, tab, tabId: d.tabId, transition: 'spa' });
  rec.pendingParentId = null;
  pushTrail(rec, { nodeId: node.id, url: d.url });
  setPointer(rec, node);
  await saveTab(rec);
}

/** webNavigation.onCreatedNavigationTarget: a link opened in a new tab or window. */
export async function onCreatedNavigationTarget(d) {
  const tab = await getBrowserTab(d.tabId);
  if (!tab || tab.incognito) return;
  const src = await db.get('tabs', d.sourceTabId);
  if (!src || !src.nodeId) return;
  const rec = await loadTabRecord(d.tabId);

  if (rec.nodeId) {
    // The new tab's commit beat this event and was recorded as a new root. Adopt it.
    await adoptOrphanRoot(rec, src.nodeId);
  } else {
    rec.pendingParentId = src.nodeId;
  }
  await saveTab(rec);
}

async function adoptOrphanRoot(rec, parentId) {
  const node = await db.get('nodes', rec.nodeId);
  const parent = await db.get('nodes', parentId);
  if (!node || !parent || node.parentId || node.sessionId === parent.sessionId) return;
  if (STRONG_ROOT_TRANSITIONS.has(node.transition)) return;
  if (now() - node.visitedAt > ORPHAN_ADOPT_WINDOW_MS) return;
  await db.tx(['sessions', 'nodes'], 'readwrite', async (s) => {
    const oldSession = await db.req(s.sessions.get(node.sessionId));
    if (!oldSession || oldSession.nodeCount !== 1) return; // it already grew; leave it alone
    const newSession = await db.req(s.sessions.get(parent.sessionId));
    if (!newSession) return;
    s.sessions.delete(oldSession.id);
    node.sessionId = parent.sessionId;
    node.parentId = parent.id;
    s.nodes.put(node);
    newSession.nodeCount = (newSession.nodeCount || 0) + 1;
    newSession.updatedAt = now();
    s.sessions.put(newSession);
  });
  rec.sessionId = parent.sessionId;
}

/** tabs.onCreated: fallback opener link for new tabs that don't fire onCreatedNavigationTarget. */
export async function onTabCreated(tab) {
  if (tab.incognito || tab.openerTabId == null) return;
  const src = await db.get('tabs', tab.openerTabId);
  if (!src || !src.nodeId) return;
  const rec = await loadTabRecord(tab.id);
  if (rec.nodeId || rec.pendingParentId || rec.expectNode) return;
  rec.pendingParentId = src.nodeId;
  await saveTab(rec);
}

/** tabs.onUpdated: fill in title and favicon, and apply prerender activations. */
export async function onTabUpdated(tabId, changeInfo, tab) {
  if (tab.incognito) return;
  const rec = await db.get('tabs', tabId);
  if (!rec) return;

  if (changeInfo.url && rec.prerender && stripHash(rec.prerender.url) === stripHash(changeInfo.url)) {
    const p = rec.prerender;
    await handleMainFrameCommit({
      tabId,
      url: p.url,
      transitionType: p.transitionType,
      transitionQualifiers: p.transitionQualifiers,
    });
    return;
  }

  if (!rec.nodeId) return;
  const node = await db.get('nodes', rec.nodeId);
  if (!node || stripHash(node.url) !== stripHash(tab.url || '')) return;

  const meta = titleFromTab(tab, node.url);
  const title = meta.title || node.title;
  const faviconUrl = meta.faviconUrl || node.faviconUrl;
  if (title === node.title && faviconUrl === node.faviconUrl) return;
  node.title = title;
  node.faviconUrl = faviconUrl;
  await saveNode(node);
}

/** tabs.onRemoved */
export async function onTabRemoved(tabId) {
  const rec = await db.get('tabs', tabId);
  if (!rec) return;
  await rememberClosed([rec]);
  await db.del('tabs', tabId);
}

/** tabs.onReplaced: Chrome swapped the tab's contents (e.g. prerender) and gave it a new id. */
export async function onTabReplaced(addedTabId, removedTabId) {
  const rec = await db.get('tabs', removedTabId);
  if (!rec) return;
  await db.del('tabs', removedTabId);
  rec.tabId = addedTabId;
  await saveTab(rec);
  const timing = await db.getMeta('timing', null);
  if (timing && timing.tabId === removedTabId) {
    await db.setMeta('timing', { ...timing, tabId: addedTabId });
  }
}

/* ------------------------------------------------------------ time spent */

async function creditTime(span) {
  const ms = Math.min(now() - span.since, TIMING_CAP_MS);
  if (!(ms > 0)) return;
  const node = await db.get('nodes', span.nodeId);
  if (!node) return;
  node.timeSpentMs = (node.timeSpentMs || 0) + ms;
  await db.put('nodes', node);
}

/**
 * Work out which node the user is looking at right now (active tab of the focused
 * window) and, if it changed, credit the time to the previous one. The running span
 * is stored in IndexedDB, so it survives service worker restarts.
 */
export async function retime() {
  let target = null;
  try {
    if (await isPaused()) throw new Error('paused'); // no time tracking while paused
    const win = await chrome.windows.getLastFocused();
    if (win && win.focused && !win.incognito) {
      const [tab] = await chrome.tabs.query({ active: true, windowId: win.id });
      if (tab) {
        const rec = await db.get('tabs', tab.id);
        if (rec && rec.nodeId) target = { tabId: tab.id, nodeId: rec.nodeId };
      }
    }
  } catch {
    // paused, or no windows (browser closing)
  }
  const span = await db.getMeta('timing', null);
  if (span && target && span.tabId === target.tabId && span.nodeId === target.nodeId) return;
  if (span) await creditTime(span);
  await db.setMeta('timing', target ? { ...target, since: now() } : null);
}

/* ------------------------------------------------------------------ init */

/**
 * Runs every time the service worker starts. chrome.storage.session is wiped when
 * the browser restarts or the extension reloads, so a missing flag means every
 * stored tab id is stale: those pointers become "recently closed" entries and are
 * re-attached to the open tabs by URL.
 */
export async function init() {
  const { rhAlive } = await chrome.storage.session.get('rhAlive');
  const recs = await db.getAll('tabs');
  const openTabs = await chrome.tabs.query({});
  const openIds = new Set(openTabs.map((t) => t.id));

  const stale = rhAlive ? recs.filter((r) => !openIds.has(r.tabId)) : recs;
  if (stale.length) {
    await rememberClosed(stale);
    await db.tx('tabs', 'readwrite', (s) => Promise.all(stale.map((r) => db.req(s.tabs.delete(r.tabId)))));
  }

  if (!rhAlive) {
    // Don't credit the time the browser was closed.
    await db.setMeta('timing', null);
    for (const tab of openTabs) {
      if (tab.incognito || !isRecordableUrl(tab.url)) continue;
      const rec = blankTabRecord(tab.id);
      if (await tryReattach(rec, tab.url)) await saveTab(rec);
    }
    await chrome.storage.session.set({ rhAlive: true });
  }
  await syncBadge();
  await autoDelete();
  await retime();
}

/** Delete every recorded trail and all tab state. Settings (pause, exclusions, auto-delete) are kept. */
export async function wipeAll() {
  const settings = await db.getMeta('settings', null);
  await db.clearAll();
  if (settings) await db.setMeta('settings', settings);
  await syncBadge();
}

/* ------------------------------------------------------- UI commands */

/** Show "off" on the toolbar icon while recording is paused. */
export async function syncBadge() {
  const paused = await isPaused();
  await chrome.action.setBadgeText({ text: paused ? 'off' : '' });
  if (paused) await chrome.action.setBadgeBackgroundColor({ color: '#78716c' });
}

export async function setPaused(paused) {
  const settings = await db.getMeta('settings', {});
  settings.paused = !!paused;
  await db.setMeta('settings', settings);
  if (paused) {
    // Drop "opened from" links made before the pause so they can't leak across it.
    const recs = await db.getAll('tabs');
    for (const r of recs) {
      if (r.pendingParentId || r.expectNode) {
        r.pendingParentId = null;
        r.expectNode = null;
        await saveTab(r);
      }
    }
  }
  await syncBadge();
}

/**
 * Open a recorded node. If a tab is already on that node, switch to it. Otherwise
 * open a new tab next to fromTabId and mark it so its first commit points back at
 * the existing node instead of creating a duplicate.
 */
export async function openNode(nodeId, { fromTabId = null, active = true } = {}) {
  const node = await db.get('nodes', nodeId);
  if (!node || !node.url) return { ok: false }; // hidden pages have no address to open

  const holder = (await db.getAll('tabs')).find((r) => r.nodeId === nodeId);
  if (holder) {
    try {
      const t = await chrome.tabs.update(holder.tabId, { active: true });
      await chrome.windows.update(t.windowId, { focused: true });
      return { ok: true, switched: true };
    } catch {
      // stale record; fall through and open a new tab
    }
  }

  const createProps = { url: node.url, active };
  const from = await getBrowserTab(fromTabId);
  if (from) {
    createProps.windowId = from.windowId;
    createProps.index = from.index + 1;
  }
  const tab = await chrome.tabs.create(createProps);
  const rec = await loadTabRecord(tab.id);
  rec.expectNode = { nodeId: node.id, url: node.url };
  await saveTab(rec);
  return { ok: true, tabId: tab.id };
}

/** Change user-controlled fields of a node (from the map). Only whitelisted keys are applied. */
export async function updateNode(nodeId, patch = {}) {
  const node = await db.get('nodes', nodeId);
  if (!node) return { ok: false };
  for (const key of ['starred', 'collapsed']) {
    if (key in patch) node[key] = !!patch[key];
  }
  await db.put('nodes', node);
  return { ok: true };
}

/* ------------------------------------------------------------- sessions */

/** Rename or star a session. Only whitelisted keys are applied. */
export async function updateSession(sessionId, patch = {}) {
  const session = await db.get('sessions', sessionId);
  if (!session) return { ok: false };
  if ('customName' in patch) session.customName = String(patch.customName || '').trim().slice(0, 200);
  if ('starred' in patch) session.starred = !!patch.starred;
  await db.put('sessions', session);
  return { ok: true };
}

/**
 * Delete a session and its nodes, and cut every reference to them: tab pointers,
 * back/forward trails, "opened from" links, closed-tab records and the running
 * timer. A tab that was on a deleted page simply starts a new tree on its next link.
 */
export async function deleteSessions(sessionIds) {
  const ids = new Set();
  const sessionSet = new Set(sessionIds);
  for (const sid of sessionSet) {
    for (const n of await db.getAllByIndex('nodes', 'sessionId', sid)) ids.add(n.id);
  }
  await db.tx(['sessions', 'nodes', 'tabs'], 'readwrite', async (s) => {
    for (const sid of sessionSet) s.sessions.delete(sid);
    for (const id of ids) s.nodes.delete(id);
    const tabs = await db.req(s.tabs.getAll());
    for (const t of tabs) {
      let changed = false;
      if (sessionSet.has(t.sessionId) || ids.has(t.nodeId)) { t.nodeId = null; t.sessionId = null; changed = true; }
      if (ids.has(t.pendingParentId)) { t.pendingParentId = null; changed = true; }
      if (t.expectNode && ids.has(t.expectNode.nodeId)) { t.expectNode = null; changed = true; }
      if (t.trail?.some((e) => ids.has(e.nodeId))) {
        t.trail = t.trail.map((e) => (ids.has(e.nodeId) ? { nodeId: null, url: e.url } : e));
        changed = true;
      }
      if (changed) s.tabs.put(t);
    }
  });
  const closed = await db.getMeta('recentlyClosed', []);
  const keep = closed.filter((c) => !ids.has(c.nodeId));
  if (keep.length !== closed.length) await db.setMeta('recentlyClosed', keep);
  const timing = await db.getMeta('timing', null);
  if (timing && ids.has(timing.nodeId)) await db.setMeta('timing', null);
  return { ok: true, deletedNodes: ids.size };
}

/* ------------------------------------------------------------- settings */

/** Update settings from the options page. Values are validated here. */
export async function setSettings(patch = {}) {
  const settings = await getSettings();
  if ('excludedSites' in patch && Array.isArray(patch.excludedSites)) {
    const clean = patch.excludedSites.map((d) => String(d).toLowerCase().trim()).filter((d) => /^[a-z0-9.-]+$/.test(d));
    settings.excludedSites = [...new Set(clean)].sort();
  }
  if ('autoDeleteDays' in patch) {
    const n = Math.floor(Number(patch.autoDeleteDays));
    settings.autoDeleteDays = Number.isFinite(n) && n > 0 ? Math.min(n, 3650) : 0;
  }
  if ('autoDeleteKeepStarred' in patch) settings.autoDeleteKeepStarred = !!patch.autoDeleteKeepStarred;
  await db.setMeta('settings', settings);
  if (patch.excludedSites) await forgetExcludedTabs(settings);
  if ('autoDeleteDays' in patch || 'autoDeleteKeepStarred' in patch) await autoDelete();
  return { ok: true, settings };
}

/**
 * Newly excluded sites: tabs on them leave their trail at once, and their pages
 * are scrubbed from every tab's back/forward trail so Back can't reconnect to them.
 */
async function forgetExcludedTabs(settings) {
  const sites = settings.excludedSites;
  for (const r of await db.getAll('tabs')) {
    let changed = false;
    if (r.nodeId) {
      const node = await db.get('nodes', r.nodeId);
      if (node && isExcludedUrl(node.url, sites)) {
        setPointer(r, null);
        changed = true;
      }
    }
    if (r.trail?.some((e) => isExcludedUrl(e.url, sites))) {
      r.trail = r.trail.map((e) => (isExcludedUrl(e.url, sites) ? { nodeId: null, url: '' } : e));
      changed = true;
    }
    if (changed) await saveTab(r);
  }
}

/**
 * Hide every page already recorded from a site (and its subdomains): title, URL
 * and favicon are erased and the node becomes "Hidden page". The node itself
 * stays so the shape of each trail (and the pages after it) survives.
 */
export async function redactSite(domain) {
  if (!/^[a-z0-9.-]+$/.test(String(domain || ''))) return { ok: false, count: 0 };
  const sites = [domain];
  let count = 0;
  const all = await db.getAll('nodes');
  const hits = all.filter((n) => !n.redacted && isExcludedUrl(n.url, sites));
  const hitIds = new Set(hits.map((n) => n.id));
  await db.tx(['sessions', 'nodes', 'tabs'], 'readwrite', async (s) => {
    for (const n of hits) {
      n.url = '';
      n.title = '';
      n.faviconUrl = '';
      n.redacted = true;
      s.nodes.put(n);
      count++;
      if (!n.parentId) {
        const session = await db.req(s.sessions.get(n.sessionId));
        if (session && session.rootNodeId === n.id) {
          session.title = '';
          s.sessions.put(session);
        }
      }
    }
    for (const t of await db.req(s.tabs.getAll())) {
      let changed = false;
      if (hitIds.has(t.nodeId)) { t.nodeId = null; t.sessionId = null; changed = true; }
      if (t.trail?.some((e) => hitIds.has(e.nodeId) || isExcludedUrl(e.url, sites))) {
        t.trail = t.trail.map((e) => (hitIds.has(e.nodeId) || isExcludedUrl(e.url, sites) ? { nodeId: null, url: '' } : e));
        changed = true;
      }
      if (changed) s.tabs.put(t);
    }
  });
  const closed = await db.getMeta('recentlyClosed', []);
  const keep = closed.filter((c) => !hitIds.has(c.nodeId) && !isExcludedUrl(c.url, sites));
  if (keep.length !== closed.length) await db.setMeta('recentlyClosed', keep);
  return { ok: true, count };
}

/* ---------------------------------------------------------- auto-delete */

const AUTO_DELETE_EVERY_MS = 3600 * 1000;

/** Delete trails with no activity for autoDeleteDays (starred ones kept unless told otherwise). */
export async function autoDelete() {
  const settings = await getSettings();
  await db.setMeta('lastAutoDelete', now());
  if (!settings.autoDeleteDays) return { ok: true, deleted: 0 };
  const cutoff = now() - settings.autoDeleteDays * 86400 * 1000;
  const old = (await db.getAll('sessions')).filter(
    (x) => x.updatedAt < cutoff && !(settings.autoDeleteKeepStarred && x.starred)
  );
  if (old.length) await deleteSessions(old.map((x) => x.id));
  return { ok: true, deleted: old.length };
}

async function maybeAutoDelete() {
  const last = await db.getMeta('lastAutoDelete', 0);
  if (now() - last > AUTO_DELETE_EVERY_MS) await autoDelete();
}
