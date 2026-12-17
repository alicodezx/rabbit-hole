// Popup: the path from the session root to the page in the current tab.

import * as db from '../lib/db.js';
import { isRecordableUrl, isExcludedUrl } from '../lib/url.js';
import { faviconSrc, hostOf, displayTitle, fmtDuration, fmtWhen, sessionName } from '../lib/format.js';

const $ = (id) => document.getElementById(id);
const content = $('content');
const toggle = $('rec-toggle');

let activeTab = null;
let state = { session: null, node: null };

function el(tag, props = {}, ...children) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') e.className = v;
    else if (k.startsWith('aria-') || k === 'role') e.setAttribute(k, v);
    else e[k] = v;
  }
  for (const c of children) if (c != null) e.append(c);
  return e;
}

/** Walk parent links from a node up to the root. */
async function pathTo(node) {
  const path = [node];
  const seen = new Set([node.id]);
  let cur = node;
  while (cur.parentId && !seen.has(cur.parentId)) {
    const parent = await db.get('nodes', cur.parentId);
    if (!parent) break;
    seen.add(parent.id);
    path.unshift(parent);
    cur = parent;
  }
  return path;
}

function emptyState(title, text) {
  content.replaceChildren(el('div', { class: 'empty' }, el('strong', { textContent: title }), el('p', { textContent: text })));
}

function openNode(nodeId, background) {
  chrome.runtime
    .sendMessage({ type: 'rh:open', nodeId, fromTabId: activeTab?.id, active: !background })
    .then(() => { if (!background) window.close(); });
}

function stepButton(node, isCurrent) {
  const meta = [hostOf(node.url)];
  const spent = fmtDuration(node.timeSpentMs);
  if (spent) meta.push(spent);
  const metaEl = el('span', { class: 'step-meta' }, meta.join(' · '));
  if (isCurrent) metaEl.append(' · ', el('span', { class: 'here', textContent: 'you are here' }));

  const btn = el(
    'button',
    { type: 'button', class: 'step', title: `${displayTitle(node)}\n${node.url}` },
    el('img', { src: faviconSrc(node.url, 32), alt: '', width: 16, height: 16 }),
    el('span', { class: 'step-text' }, el('span', { class: 'step-title', textContent: displayTitle(node) }), metaEl)
  );
  if (isCurrent) {
    btn.setAttribute('aria-current', 'page');
    return btn;
  }
  if (!node.url) {
    btn.disabled = true; // a hidden page has no address
    btn.title = 'This page is hidden';
    return btn;
  }
  // Plain click opens and switches; Ctrl/Cmd/Shift-click or middle-click opens in the background.
  btn.addEventListener('click', (e) => openNode(node.id, e.ctrlKey || e.metaKey || e.shiftKey));
  btn.addEventListener('auxclick', (e) => { if (e.button === 1) openNode(node.id, true); });
  return btn;
}

async function render() {
  const settings = await db.getMeta('settings', {});
  const paused = !!settings.paused;
  toggle.checked = !paused;
  $('rec-label').textContent = paused ? 'Paused' : 'Recording';

  [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const rec = activeTab ? await db.get('tabs', activeTab.id) : null;
  const node = rec?.nodeId ? await db.get('nodes', rec.nodeId) : null;
  const session = node ? await db.get('sessions', node.sessionId) : null;
  state = { session, node };

  if (!node || !session) {
    if (!activeTab || !isRecordableUrl(activeTab.url)) {
      emptyState('Nothing to trace here', 'Browser pages like new tabs and settings are never recorded.');
    } else if (isExcludedUrl(activeTab.url, settings.excludedSites || [])) {
      emptyState('This site is excluded', 'Pages on this site are never recorded. You can change that in Settings.');
    } else if (paused) {
      emptyState('Recording is paused', 'Turn recording back on to start tracing your path.');
    } else {
      emptyState('No trail for this tab yet', 'Open a page or follow a link and Rabbit Hole will start tracing.');
    }
    return;
  }

  const path = await pathTo(node);
  const children = await db.getAllByIndex('nodes', 'parentId', node.id);

  const pages = session.nodeCount || 0;
  const summary = el(
    'div',
    { class: 'session' },
    el('h1', { textContent: sessionName(session), title: sessionName(session) }),
    el('p', { textContent: `Started ${fmtWhen(session.createdAt)} · ${pages} page${pages === 1 ? '' : 's'} · step ${path.length}` })
  );

  const list = el('ol', { class: 'path', 'aria-label': 'Path to this page' });
  path.forEach((n, i) => list.append(el('li', {}, stepButton(n, i === path.length - 1))));

  const nodes = [summary, list];
  if (children.length) {
    nodes.push(el('p', { class: 'hint', textContent: `${children.length} link${children.length === 1 ? '' : 's'} followed from this page. See them on the map.` }));
  }
  content.replaceChildren(...nodes);
  list.lastElementChild?.scrollIntoView({ block: 'nearest' });
}

toggle.addEventListener('change', async () => {
  await chrome.runtime.sendMessage({ type: 'rh:setPaused', paused: !toggle.checked });
  render();
});

$('open-map').addEventListener('click', async () => {
  const url = new URL(chrome.runtime.getURL('map/map.html'));
  if (state.session) url.searchParams.set('session', state.session.id);
  if (state.node) url.searchParams.set('node', state.node.id);
  await chrome.tabs.create({ url: url.toString(), index: activeTab ? activeTab.index + 1 : undefined });
  window.close();
});

$('open-settings').addEventListener('click', (e) => {
  e.preventDefault();
  chrome.runtime.openOptionsPage();
  window.close();
});

$('open-debug').addEventListener('click', async (e) => {
  e.preventDefault();
  await chrome.tabs.create({ url: chrome.runtime.getURL('debug/debug.html') });
  window.close();
});

// Titles and favicons often arrive just after the popup opens.
let timer = null;
chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type !== 'rh:changed') return;
  clearTimeout(timer);
  timer = setTimeout(render, 150);
});

render().catch((err) => emptyState('Something went wrong', String(err)));
