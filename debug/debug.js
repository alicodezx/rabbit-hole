// Debug page: dumps sessions, nodes and tab pointers as indented text so the
// recording can be checked by eye. Reads IndexedDB directly.

import * as db from '../lib/db.js';

const $ = (id) => document.getElementById(id);

const fmtTime = (ms) => new Date(ms).toLocaleString();
const shortId = (id) => (id ? String(id).slice(0, 8) : '-');

function fmtDuration(ms) {
  if (!ms) return '0s';
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${s % 60}s`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}

function truncate(str, n) {
  return str.length > n ? str.slice(0, n - 1) + '…' : str;
}

async function render() {
  const [sessions, nodes, tabs, closed, timing, settings] = await Promise.all([
    db.getAll('sessions'),
    db.getAll('nodes'),
    db.getAll('tabs'),
    db.getMeta('recentlyClosed', []),
    db.getMeta('timing', null),
    db.getMeta('settings', {}),
  ]);

  const pointerByNode = new Map();
  for (const t of tabs) {
    if (!t.nodeId) continue;
    if (!pointerByNode.has(t.nodeId)) pointerByNode.set(t.nodeId, []);
    pointerByNode.get(t.nodeId).push(t.tabId);
  }

  const nodeById = new Map(nodes.map((n) => [n.id, n]));
  const childrenOf = new Map();
  for (const n of nodes) {
    const key = n.parentId && nodeById.has(n.parentId) ? n.parentId : `root:${n.sessionId}`;
    if (!childrenOf.has(key)) childrenOf.set(key, []);
    childrenOf.get(key).push(n);
  }
  for (const list of childrenOf.values()) list.sort((a, b) => a.visitedAt - b.visitedAt);

  $('stats').textContent =
    `${sessions.length} sessions · ${nodes.length} nodes · ${tabs.length} tracked tabs` +
    (settings.paused ? ' · RECORDING PAUSED' : '') +
    (timing ? ` · timing node ${shortId(timing.nodeId)} in tab ${timing.tabId} since ${new Date(timing.since).toLocaleTimeString()}` : '');

  const lines = [];
  const nodeLine = (n, depth) => {
    const indent = '    '.repeat(depth);
    const title = n.title ? truncate(n.title, 70) : '(no title yet)';
    const marks = [];
    if (n.starred) marks.push('★');
    const ptrs = pointerByNode.get(n.id);
    if (ptrs) marks.push(`◀ tab ${ptrs.join(', ')}`);
    if (timing && timing.nodeId === n.id) marks.push('⏱');
    lines.push(
      `${indent}${depth ? '└ ' : '● '}${title}  [${n.transition || '?'}]  ${fmtDuration(n.timeSpentMs)}  ${marks.join(' ')}`
    );
    lines.push(`${indent}  ${n.url}`);
    lines.push(`${indent}  id ${shortId(n.id)} · tab ${n.tabId} · ${new Date(n.visitedAt).toLocaleTimeString()}${n.faviconUrl ?' · has favicon' : ''}`);
  };
  const walk = (n, depth, seen) => {
    if (seen.has(n.id)) return; // defensive against cycles
    seen.add(n.id);
    nodeLine(n, depth);
    for (const c of childrenOf.get(n.id) || []) walk(c, depth + 1, seen);
  };

  sessions.sort((a, b) => b.createdAt - a.createdAt);
  for (const s of sessions) {
    const name = s.customName || s.title || '(untitled)';
    lines.push(`━━ SESSION "${truncate(name, 80)}" · ${s.nodeCount || 0} nodes · started ${fmtTime(s.createdAt)} · id ${shortId(s.id)}${s.starred ? ' ★' : ''}`);
    const seen = new Set();
    for (const r of childrenOf.get(`root:${s.id}`) || []) {
      if (r.id !== s.rootNodeId) lines.push('    (orphan: parent missing)');
      walk(r, 0, seen);
    }
    lines.push('');
  }
  $('sessions').textContent = lines.length ? lines.join('\n') : 'No sessions yet. Browse a little and come back.';

  $('tabs').textContent = tabs.length
    ? tabs
        .sort((a, b) => a.tabId - b.tabId)
        .map((t) => {
          const n = t.nodeId ? nodeById.get(t.nodeId) : null;
          const where = n ? `${truncate(n.title || n.url, 60)} (node ${shortId(n.id)})` : '(not on a recorded page)';
          const extra = [];
          if (t.pendingParentId) extra.push(`pending parent ${shortId(t.pendingParentId)}`);
          if (t.prerender) extra.push(`prerender stash ${t.prerender.url}`);
          return `tab ${t.tabId}: ${where} · trail ${t.trailIndex + 1}/${t.trail.length}${extra.length ? ' · ' + extra.join(' · ') : ''}`;
        })
        .join('\n')
    : 'No tracked tabs.';

  $('closed').textContent = closed.length
    ? closed
        .slice(0, 30)
        .map((c) => `${new Date(c.closedAt).toLocaleTimeString()} · tab ${c.tabId} · node ${shortId(c.nodeId)} · ${c.url}`)
        .join('\n') + (closed.length > 30 ? `\n… ${closed.length - 30} more` : '')
    : 'None.';
}

let timer = null;
function scheduleRender() {
  clearTimeout(timer);
  timer = setTimeout(() => render().catch(console.error), 250);
}

chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type === 'rh:changed' && $('live').checked) scheduleRender();
});

$('refresh').addEventListener('click', () => render().catch(console.error));

$('wipe').addEventListener('click', async () => {
  if (!confirm('Delete every recorded session and node? This cannot be undone.')) return;
  await chrome.runtime.sendMessage({ type: 'rh:wipe' });
  render().catch(console.error);
});

render().catch((err) => {
  $('sessions').textContent = `Failed to read the database: ${err}`;
});
