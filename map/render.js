// Draws a laid-out tree into SVG. Edges are two paths; only nodes near the
// visible area are built, and zoomed far out they are bare cards, so the cost
// tracks what is on screen rather than the size of the tree.

import { faviconSrc, hostOf, displayTitle } from '../lib/format.js';

const NS = 'http://www.w3.org/2000/svg';

function svgEl(tag, attrs = {}, parent = null) {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  if (parent) parent.append(e);
  return e;
}

/* ---------------------------------------------------------- text fitting */

const measureCtx = document.createElement('canvas').getContext('2d');
const fitCache = new Map();

/** Truncate text with an ellipsis so it fits maxWidth px in the given CSS font. */
export function fitText(text, maxWidth, font) {
  const key = `${font}|${maxWidth}|${text}`;
  const hit = fitCache.get(key);
  if (hit !== undefined) return hit;
  measureCtx.font = font;
  let out = text;
  if (measureCtx.measureText(text).width > maxWidth) {
    let lo = 0;
    let hi = text.length;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (measureCtx.measureText(text.slice(0, mid).trimEnd() + '…').width <= maxWidth) lo = mid;
      else hi = mid - 1;
    }
    out = text.slice(0, lo).trimEnd() + '…';
  }
  if (fitCache.size > 20000) fitCache.clear();
  fitCache.set(key, out);
  return out;
}

/* ------------------------------------------------------------- shapes */

function starPath(cx, cy, r) {
  const pts = [];
  for (let i = 0; i < 10; i++) {
    const rad = i % 2 ? r * 0.45 : r;
    const a = -Math.PI / 2 + (i * Math.PI) / 5;
    pts.push(`${(cx + rad * Math.cos(a)).toFixed(2)},${(cy + rad * Math.sin(a)).toFixed(2)}`);
  }
  return `M${pts.join('L')}Z`;
}
const STAR = starPath(9, 9, 6.5);

/* ------------------------------------------------------------- render */

/** All edges as two paths (normal + the trail to the current page): cheap at any size. */
export function renderEdges(layer, L, dims, trailIds) {
  const { nodeW: W, nodeH: H } = dims;
  let normal = '';
  let trail = '';
  for (const [p, c] of L.edges) {
    const a = L.pos.get(p.id);
    const b = L.pos.get(c.id);
    const x1 = a.x + W;
    const y1 = a.y + H / 2;
    const x2 = b.x;
    const y2 = b.y + H / 2;
    const mx = (x1 + x2) / 2;
    const d = `M${x1},${y1}C${mx},${y1} ${mx},${y2} ${x2},${y2}`;
    if (trailIds.has(c.id)) trail += d;
    else normal += d;
  }
  layer.replaceChildren();
  if (normal) svgEl('path', { class: 'edge', d: normal }, layer);
  if (trail) svgEl('path', { class: 'edge trail', d: trail }, layer);
}

/** Build one node group. With `far` set it is just the card. */
function buildNode(n, p, W, H, ctx, far, fonts) {
  const classes = ['node'];
  if (n.id === ctx.currentId) classes.push('current');
  if (n.id === ctx.hitId) classes.push('hit');
  if (n.starred) classes.push('starred');
  if (!n.parentId) classes.push('root');
  if (n.redacted) classes.push('redacted');
  const title = displayTitle(n);
  const host = hostOf(n.url);
  const g = svgEl('g', {
    class: classes.join(' '),
    transform: `translate(${p.x},${p.y})`,
    'data-id': n.id,
    tabindex: '0',
    role: 'link',
    'aria-label': `${title}, ${host}${n.starred ? ', starred' : ''}`,
  });
  svgEl('rect', { class: 'card', width: W, height: H, rx: 8 }, g);
  if (far) return g;

  svgEl('image', { href: faviconSrc(n.url, 32), x: 12, y: 15, width: 16, height: 16 }, g);
  svgEl('text', { class: 'title', x: 38, y: 20 }, g).textContent = fitText(title, W - 38 - 30, fonts.title);
  svgEl('text', { class: 'host', x: 38, y: 35 }, g).textContent = fitText(host, W - 38 - 14, fonts.host);

  const star = svgEl('g', { class: 'star', transform: `translate(${W - 27},5)` }, g);
  svgEl('rect', { class: 'hit', width: 18, height: 18 }, star);
  svgEl('path', { d: STAR }, star);
  svgEl('title', {}, star).textContent = n.starred ? 'Unstar' : 'Star';

  const children = ctx.childCount.get(n.id) || 0;
  if (children) {
    const hidden = ctx.hiddenCount.get(n.id);
    const toggle = svgEl('g', { class: hidden ? 'toggle collapsed' : 'toggle', transform: `translate(${W},${H / 2})` }, g);
    if (hidden) {
      const label = `+${hidden}`;
      const w = 12 + label.length * 7;
      svgEl('rect', { x: -9, y: -9, width: w, height: 18, rx: 9 }, toggle);
      svgEl('text', { x: -9 + w / 2, y: 4 }, toggle).textContent = label;
    } else {
      svgEl('circle', { r: 8 }, toggle);
      svgEl('path', { d: 'M-3.5,0H3.5' }, toggle);
    }
    svgEl('title', {}, toggle).textContent = hidden ? `Expand (${hidden} hidden)` : 'Collapse branch';
  }
  return g;
}

// Node elements currently in each layer, by node id, so pans can reuse them.
const drawnByLayer = new WeakMap();

/**
 * Draw the nodes whose cards intersect box (world coordinates). With `far` set
 * (zoomed out) each node is just its card: no text, favicon or buttons.
 * With `reuse`, nodes already drawn (same layout, same detail level) are kept
 * and only the ones entering or leaving the box are added or removed.
 * Returns the number of nodes drawn.
 */
export function renderNodes(layer, L, dims, ctx, box, far, reuse = false) {
  const { nodeW: W, nodeH: H } = dims;
  const fonts = { title: `500 12.5px ${ctx.fontFamily}`, host: `11px ${ctx.fontFamily}` };
  const fullCtx = { ...ctx, childCount: L.childCount, hiddenCount: L.hiddenCount };
  const prev = reuse ? drawnByLayer.get(layer) : null;
  const next = new Map();
  const added = document.createDocumentFragment();

  for (const n of L.visible) {
    const p = L.pos.get(n.id);
    if (p.x + W + 60 < box.x0 || p.x > box.x1 || p.y + H < box.y0 || p.y > box.y1) continue;
    let g = prev?.get(n.id);
    if (!g) {
      g = buildNode(n, p, W, H, fullCtx, far, fonts);
      added.append(g);
    }
    next.set(n.id, g);
  }

  if (prev) {
    for (const [id, g] of prev) if (!next.has(id)) g.remove();
    layer.append(added);
  } else {
    layer.replaceChildren(added);
  }
  drawnByLayer.set(layer, next);
  return next.size;
}
