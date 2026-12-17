// Map page: draws one session as an interactive SVG tree, with a sidebar of
// past sessions and search across all of them.
//
// URL parameters: ?session=<id>&node=<id>. `node` is highlighted as the current
// page (the popup passes the page you were on). Without parameters the most
// recently active session is shown.

import * as db from '../lib/db.js';
import { hostOf, displayTitle, fmtDuration, fmtWhen, sessionName } from '../lib/format.js';
import { layoutTree, DEFAULTS } from './layout.js';
import { renderEdges, renderNodes } from './render.js';
import { Viewport } from './viewport.js';
import { createSidebar } from './sidebar.js';
import { buildIndex, searchNodes } from './search.js';
import { toMarkdown, toPng, download } from './export.js';
import { fileBaseName } from '../lib/format.js';

const $ = (id) => document.getElementById(id);
const svg = $('canvas');
const layers = { edges: $('edges'), nodes: $('nodes') };
const tooltip = $('tooltip');
const params = new URLSearchParams(location.search);

const state = {
  sessions: [],
  sessionsById: new Map(),
  session: null,
  nodes: [],
  byId: new Map(),
  pageNodeId: params.get('node'), // the page you were on when the map opened
  currentId: null,                 // pageNodeId, if it belongs to the shown session
  hitId: null,                     // search result being shown
  forceOpen: new Set(),            // ancestors of current/hit, shown even if collapsed
  layout: null,
  myTabId: null,
  searchIndex: null,               // built lazily, dropped when data changes
};

const fontFamily = getComputedStyle(document.body).fontFamily;
const FAR_K = 0.45; // below this zoom, nodes are drawn as bare cards

const view = new Viewport(svg, $('layer'), {
  minK: 0.02,
  onChange: (v) => {
    $('zoom-level').textContent = `${Math.round(v.k * 100)}%`;
    svg.classList.toggle('far', v.k < FAR_K);
    drawNodes(false);
  },
});

/* --------------------------------------------------------------- data */

async function loadSessions() {
  state.sessions = await db.getAll('sessions');
  state.sessionsById = new Map(state.sessions.map((x) => [x.id, x]));
}

function mostRecentSessionId() {
  let best = null;
  for (const x of state.sessions) if (!best || x.updatedAt > best.updatedAt) best = x;
  return best?.id ?? null;
}

async function initialSessionId() {
  const wanted = params.get('session');
  if (wanted && state.sessionsById.has(wanted)) return wanted;
  if (state.pageNodeId) {
    const n = await db.get('nodes', state.pageNodeId);
    if (n && state.sessionsById.has(n.sessionId)) return n.sessionId;
  }
  return mostRecentSessionId();
}

async function loadNodes() {
  state.session = state.session ? state.sessionsById.get(state.session.id) || null : null;
  state.nodes = state.session ? await db.getAllByIndex('nodes', 'sessionId', state.session.id) : [];
  state.byId = new Map(state.nodes.map((n) => [n.id, n]));
  if (state.currentId && !state.byId.has(state.currentId)) state.currentId = null;
  if (state.hitId && !state.byId.has(state.hitId)) state.hitId = null;
}

/** Show a session; optionally jump to one of its nodes (a search hit). */
async function showSession(id, { focusId = null } = {}) {
  state.session = (id && state.sessionsById.get(id)) || null;
  state.currentId = state.pageNodeId;
  state.hitId = focusId;
  await loadNodes();
  state.forceOpen = new Set([
    ...(state.currentId ? ancestorsOf(state.currentId) : []),
    ...(state.hitId ? ancestorsOf(state.hitId) : []),
  ]);
  render();
  sidebar.setActive(state.session?.id ?? null);
  const qs = new URLSearchParams();
  if (state.session) qs.set('session', state.session.id);
  if (state.pageNodeId) qs.set('node', state.pageNodeId);
  history.replaceState(null, '', `?${qs}`);

  const target = state.hitId || state.currentId;
  if (target) locateNode(target, 1);
  else fitAll();
  if (state.hitId) {
    // Nodes are drawn on the next frame; then move keyboard focus to the hit.
    requestAnimationFrame(() => requestAnimationFrame(() => {
      layers.nodes.querySelector(`.node[data-id="${CSS.escape(state.hitId)}"]`)?.focus({ preventScroll: true });
    }));
  }
}

function ancestorsOf(id) {
  const out = new Set();
  let n = state.byId.get(id);
  while (n && n.parentId && !out.has(n.parentId)) {
    out.add(n.parentId);
    n = state.byId.get(n.parentId);
  }
  return out;
}

/* ------------------------------------------------------------- render */

function renderHeader() {
  const s = state.session;
  if (!s) {
    $('session-name').textContent = 'Rabbit Hole';
    $('session-meta').textContent = '';
    document.title = 'Rabbit Hole · Map';
    return;
  }
  const name = sessionName(s);
  $('session-name').textContent = name;
  $('session-name').title = name;
  document.title = `${name} · Rabbit Hole`;
  const total = state.nodes.reduce((sum, n) => sum + (n.timeSpentMs || 0), 0);
  const starred = state.nodes.filter((n) => n.starred).length;
  const parts = [`Started ${fmtWhen(s.createdAt)}`, `${state.nodes.length} page${state.nodes.length === 1 ? '' : 's'}`];
  if (fmtDuration(total)) parts.push(`${fmtDuration(total)} reading`);
  if (starred) parts.push(`${starred} starred`);
  $('session-meta').textContent = parts.join(' · ');
  $('locate').hidden = !state.currentId;
}

function render() {
  renderHeader();
  const empty = $('empty');
  if (!state.session || !state.nodes.length) {
    layers.edges.replaceChildren();
    layers.nodes.replaceChildren();
    empty.hidden = false;
    empty.innerHTML = '<div><strong>No trails yet</strong>Browse the web and your paths will appear here.</div>';
    state.layout = null;
    return;
  }
  empty.hidden = true;
  const L = layoutTree(state.nodes, {
    isCollapsed: (n) => n.collapsed && !state.forceOpen.has(n.id),
  });
  state.layout = L;
  const trailIds = state.currentId ? new Set([state.currentId, ...ancestorsOf(state.currentId)]) : new Set();
  renderEdges(layers.edges, L, DEFAULTS, trailIds);
  drawNodes(true);
}

/*
 * Nodes are only built for the visible area plus one screen of margin on every
 * side. Panning inside that margin costs nothing; leaving it (or crossing the
 * zoom detail threshold) redraws the nodes, which is quick because only a
 * screenful is built.
 */
let drawn = null;
function drawNodes(force) {
  const L = state.layout;
  if (!L) return;
  const { w, h } = view.size();
  const vx0 = -view.x / view.k;
  const vy0 = -view.y / view.k;
  const vx1 = (w - view.x) / view.k;
  const vy1 = (h - view.y) / view.k;
  const far = view.k < FAR_K;
  // Keep the drawn set while the view stays inside it, unless we zoomed in so far
  // that it is much bigger than needed (then rebuild a smaller, cheaper set).
  if (!force && drawn && drawn.far === far &&
      vx0 >= drawn.x0 && vy0 >= drawn.y0 && vx1 <= drawn.x1 && vy1 <= drawn.y1 &&
      drawn.x1 - drawn.x0 < (vx1 - vx0) * 6) return;
  const mw = vx1 - vx0;
  const mh = vy1 - vy0;
  const box = { x0: vx0 - mw, y0: vy0 - mh, x1: vx1 + mw, y1: vy1 + mh, far };
  const focusedId = document.activeElement?.closest?.('.node')?.dataset.id;
  const reuse = !force && drawn && drawn.far === far; // same layout and detail: only add/remove at the edges
  const count = renderNodes(layers.nodes, L, DEFAULTS, { currentId: state.currentId, hitId: state.hitId, fontFamily }, box, far, reuse);
  drawn = box;
  svg.dataset.drawn = String(count); // handy for tests and debugging
  if (focusedId) layers.nodes.querySelector(`.node[data-id="${CSS.escape(focusedId)}"]`)?.focus({ preventScroll: true });
}

/** Re-render while keeping one node at the same place on screen. */
function renderAnchored(anchorId) {
  const before = state.layout?.pos.get(anchorId);
  const screen = before ? view.toScreen(before.x, before.y) : null;
  render();
  const after = state.layout?.pos.get(anchorId);
  if (screen && after) view.set(screen.x - after.x * view.k, screen.y - after.y * view.k);
}

function bounds() {
  const L = state.layout;
  // Leave room on the right for the collapse badges.
  return L ? { x: 0, y: 0, w: L.width + 40, h: L.height } : null;
}

function fitAll() {
  const b = bounds();
  if (b) view.fit(b, 56, 1);
}

function locateNode(id, k = Math.max(view.k, 0.9)) {
  const p = state.layout?.pos.get(id);
  if (!p) return;
  view.centerOn(p.x + DEFAULTS.nodeW / 2, p.y + DEFAULTS.nodeH / 2, k);
}
const locateCurrent = (k) => locateNode(state.currentId, k);

/* -------------------------------------------------------------- actions */

function openNode(id, background) {
  if (!state.byId.get(id)?.url) return toast('This page is hidden, so it has no address to open.');
  chrome.runtime.sendMessage({ type: 'rh:open', nodeId: id, fromTabId: state.myTabId, active: !background });
}

async function patchNode(id, patch) {
  const n = state.byId.get(id);
  if (!n) return;
  Object.assign(n, patch); // optimistic
  if ('collapsed' in patch) state.forceOpen.delete(id);
  renderAnchored(id);
  await chrome.runtime.sendMessage({ type: 'rh:updateNode', nodeId: id, patch });
}

function toggleCollapse(id) {
  const n = state.byId.get(id);
  if (!n || !(state.layout?.childCount.get(id))) return;
  const shownCollapsed = !!state.layout.hiddenCount.get(id);
  patchNode(id, { collapsed: !shownCollapsed });
}

/* ------------------------------------------------------------- events */

const nodeIdFrom = (target) => target.closest?.('.node')?.dataset.id;

layers.nodes.addEventListener('click', (e) => {
  if (view.dragged) return;
  const id = nodeIdFrom(e.target);
  if (!id) return;
  if (e.target.closest('.star')) return patchNode(id, { starred: !state.byId.get(id).starred });
  if (e.target.closest('.toggle')) return toggleCollapse(id);
  openNode(id, e.ctrlKey || e.metaKey || e.shiftKey);
});

layers.nodes.addEventListener('auxclick', (e) => {
  const id = nodeIdFrom(e.target);
  if (id && e.button === 1 && !e.target.closest('.star, .toggle')) openNode(id, true);
});
layers.nodes.addEventListener('mousedown', (e) => { if (e.button === 1) e.preventDefault(); });

layers.nodes.addEventListener('keydown', (e) => {
  const id = nodeIdFrom(e.target);
  if (!id) return;
  if (e.key === 'Enter') { e.preventDefault(); openNode(id, e.ctrlKey || e.metaKey); }
  else if (e.key === 's' || e.key === 'S') { e.preventDefault(); patchNode(id, { starred: !state.byId.get(id).starred }); }
  else if (e.key === ' ') { e.preventDefault(); toggleCollapse(id); }
});

// Keep a focused node on screen when tabbing through the tree.
layers.nodes.addEventListener('focusin', (e) => {
  const id = nodeIdFrom(e.target);
  const p = id && state.layout?.pos.get(id);
  if (!p) return;
  const s = view.toScreen(p.x, p.y);
  const { w, h } = view.size();
  const W = DEFAULTS.nodeW * view.k;
  const H = DEFAULTS.nodeH * view.k;
  if (s.x < 0 || s.y < 0 || s.x + W > w || s.y + H > h) view.centerOn(p.x + DEFAULTS.nodeW / 2, p.y + DEFAULTS.nodeH / 2);
});

document.addEventListener('keydown', (e) => {
  if (e.target.closest?.('input, textarea')) return;
  const step = 80;
  switch (e.key) {
    case '+': case '=': view.zoomCenter(1.2); break;
    case '-': case '_': view.zoomCenter(1 / 1.2); break;
    case '0': fitAll(); break;
    case 'c': case 'C': if (!e.target.closest?.('.node')) locateCurrent(); break;
    case '/': sidebarVisible(true); sidebar.focusSearch(); break;
    case '\\': sidebarVisible(document.body.classList.contains('sidebar-hidden')); break;
    case 'ArrowLeft': view.set(view.x + step, view.y); break;
    case 'ArrowRight': view.set(view.x - step, view.y); break;
    case 'ArrowUp': view.set(view.x, view.y + step); break;
    case 'ArrowDown': view.set(view.x, view.y - step); break;
    default: return;
  }
  e.preventDefault();
});

$('zoom-in').addEventListener('click', () => view.zoomCenter(1.25));
$('zoom-out').addEventListener('click', () => view.zoomCenter(1 / 1.25));
$('fit').addEventListener('click', fitAll);
$('locate').addEventListener('click', () => locateCurrent(1));

/* ------------------------------------------------------------- tooltip */

let tipFor = null;
function showTip(id, x, y) {
  const n = state.byId.get(id);
  if (!n) return;
  if (tipFor !== id) {
    tipFor = id;
    const spent = fmtDuration(n.timeSpentMs);
    tooltip.replaceChildren();
    const add = (cls, text) => {
      const d = document.createElement('div');
      d.className = cls;
      d.textContent = text;
      tooltip.append(d);
      return d;
    };
    add('tt-title', displayTitle(n));
    add('tt-url', n.url);
    const meta = add('tt-meta', `Visited ${fmtWhen(n.visitedAt)}`);
    if (spent) {
      meta.append(' · ');
      const b = document.createElement('b');
      b.textContent = spent;
      meta.append(b, ' on page');
    }
    if (n.starred) meta.append(' · ★ starred');
    if (!n.parentId) meta.append(' · start of trail');
  }
  tooltip.hidden = false;
  const pad = 14;
  const r = tooltip.getBoundingClientRect();
  let left = x + pad;
  let top = y + pad;
  if (left + r.width > innerWidth - 8) left = x - r.width - pad;
  if (top + r.height > innerHeight - 8) top = y - r.height - pad;
  tooltip.style.left = `${Math.max(8, left)}px`;
  tooltip.style.top = `${Math.max(8, top)}px`;
}
function hideTip() {
  tooltip.hidden = true;
  tipFor = null;
}

svg.addEventListener('pointermove', (e) => {
  if (svg.classList.contains('dragging') || e.buttons) return hideTip();
  const id = nodeIdFrom(e.target);
  if (id) showTip(id, e.clientX, e.clientY);
  else hideTip();
});
svg.addEventListener('pointerleave', hideTip);
svg.addEventListener('wheel', hideTip, { passive: true });

/* --------------------------------------------------------------- export */

let toastTimer = null;
function toast(text) {
  const t = $('toast');
  t.textContent = text;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 2600);
}

const exportBtn = $('export');
const exportMenu = $('export-menu');
function menuOpen(open) {
  exportMenu.hidden = !open;
  exportBtn.setAttribute('aria-expanded', String(open));
  if (open) exportMenu.querySelector('button').focus();
}
exportBtn.addEventListener('click', () => menuOpen(exportMenu.hidden));
document.addEventListener('pointerdown', (e) => {
  if (!exportMenu.hidden && !e.target.closest('.menu-wrap')) menuOpen(false);
});
exportMenu.addEventListener('keydown', (e) => {
  const items = [...exportMenu.querySelectorAll('button')];
  const i = items.indexOf(document.activeElement);
  if (e.key === 'Escape') { menuOpen(false); exportBtn.focus(); }
  else if (e.key === 'ArrowDown') { e.preventDefault(); items[(i + 1) % items.length].focus(); }
  else if (e.key === 'ArrowUp') { e.preventDefault(); items[(i - 1 + items.length) % items.length].focus(); }
  e.stopPropagation(); // keep map shortcuts out of the menu
});

exportMenu.addEventListener('click', async (e) => {
  const kind = e.target.closest('[data-export]')?.dataset.export;
  if (!kind) return;
  menuOpen(false);
  if (!state.session || !state.nodes.length) return toast('There is no trail to export yet.');
  const name = fileBaseName(state.session);
  try {
    if (kind === 'md') {
      download(new Blob([toMarkdown(state.session, state.nodes)], { type: 'text/markdown' }), `${name}.md`);
      toast('Markdown saved to your downloads.');
    } else if (kind === 'copy') {
      await navigator.clipboard.writeText(toMarkdown(state.session, state.nodes));
      toast('Links copied as Markdown.');
    } else if (kind === 'png') {
      toast('Drawing the image…');
      const { blob, scale } = await toPng(state.session, state.nodes, {
        isCollapsed: (n) => n.collapsed,
        fontFamily,
      });
      download(blob, `${name}.png`);
      toast(scale < 1 ? 'Image saved (scaled down to fit, the tree is very large).' : 'Image saved to your downloads.');
    }
  } catch (err) {
    toast(`Export failed: ${err.message || err}`);
  }
});

/* -------------------------------------------------------------- sidebar */

const sidebar = createSidebar(
  {
    list: $('session-list'),
    results: $('search-results'),
    search: $('search'),
    starredFilter: $('starred-filter'),
    count: $('trail-count'),
    listHeader: $('list-header'),
  },
  {
    openSession: (id) => showSession(id),
    jump: (node) => showSession(node.sessionId, { focusId: node.id }),
    rename: async (id, name) => {
      const x = state.sessionsById.get(id);
      if (x) x.customName = name; // optimistic
      sidebar.setSessions(state.sessions, state.session?.id);
      renderHeader();
      await chrome.runtime.sendMessage({ type: 'rh:updateSession', sessionId: id, patch: { customName: name } });
    },
    star: async (id, starred) => {
      const x = state.sessionsById.get(id);
      if (x) x.starred = starred;
      sidebar.setSessions(state.sessions, state.session?.id);
      await chrome.runtime.sendMessage({ type: 'rh:updateSession', sessionId: id, patch: { starred } });
    },
    remove: async (id) => {
      await chrome.runtime.sendMessage({ type: 'rh:deleteSessions', sessionIds: [id] });
      await refresh();
    },
    search: runSearch,
  }
);

async function runSearch(query) {
  if (!state.searchIndex) state.searchIndex = buildIndex(await db.getAll('nodes'));
  sidebar.showResults(query, searchNodes(state.searchIndex, query, { limit: 100 }), state.sessionsById);
}

function sidebarVisible(show) {
  document.body.classList.toggle('sidebar-hidden', !show);
  $('toggle-sidebar').setAttribute('aria-expanded', String(show));
  localStorage.setItem('rh.sidebar', show ? 'shown' : 'hidden');
  view.set(view.x, view.y); // canvas size changed: redraw what is visible
}
$('toggle-sidebar').addEventListener('click', () => sidebarVisible(document.body.classList.contains('sidebar-hidden')));
if (localStorage.getItem('rh.sidebar') === 'hidden') sidebarVisible(false);

/* ------------------------------------------------------------ live data */

/** Reload everything after a change (navigation, rename, delete...), keeping the view steady. */
async function refresh() {
  await loadSessions();
  state.searchIndex = null;
  sidebar.setSessions(state.sessions, state.session?.id ?? null);
  if (state.session && !state.sessionsById.has(state.session.id)) {
    // The shown session was deleted: move to the most recent one.
    state.hitId = null;
    await showSession(mostRecentSessionId());
  } else {
    if (!state.session) state.session = state.sessionsById.get(mostRecentSessionId()) || null;
    const anchor = state.hitId || state.currentId || state.session?.rootNodeId;
    await loadNodes();
    renderAnchored(anchor);
    if (state.session && state.nodes.length && !state.layout?.pos.size) fitAll();
  }
  if (sidebar.isSearching()) await runSearch(sidebar.currentQuery());
}

let reloadTimer = null;
chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type !== 'rh:changed') return;
  clearTimeout(reloadTimer);
  reloadTimer = setTimeout(refresh, 300);
});

addEventListener('resize', () => view.set(view.x, view.y));

/* ---------------------------------------------------------------- start */

(async () => {
  try {
    state.myTabId = (await chrome.tabs.getCurrent())?.id ?? null;
  } catch { /* not in a tab */ }
  await loadSessions();
  sidebar.setSessions(state.sessions, null);
  await showSession(await initialSessionId());
})().catch((err) => {
  $('empty').hidden = false;
  $('empty').textContent = `Could not load the map: ${err}`;
});
