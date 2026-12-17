// Export a session as a PNG image of its tree or as a Markdown list of links.
// Everything happens in the page: favicons come from Chrome's local cache and
// the files are handed to the browser as downloads. Nothing touches the network.

import { faviconSrc, hostOf, displayTitle, fmtDuration, fmtWhen, sessionName } from '../lib/format.js';
import { layoutTree, DEFAULTS } from './layout.js';
import { fitText } from './render.js';

/* ------------------------------------------------------------- shared */

function childrenMap(nodes) {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const kids = new Map();
  const roots = [];
  for (const n of nodes) {
    if (n.parentId && byId.has(n.parentId) && n.parentId !== n.id) {
      if (!kids.has(n.parentId)) kids.set(n.parentId, []);
      kids.get(n.parentId).push(n);
    } else roots.push(n);
  }
  const byVisit = (a, b) => a.visitedAt - b.visitedAt;
  for (const list of kids.values()) list.sort(byVisit);
  roots.sort(byVisit);
  return { kids, roots };
}

export function download(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

/* ----------------------------------------------------------- markdown */

const mdText = (s) => s.replace(/([\\`*_[\]<>|])/g, '\\$1').replace(/\s+/g, ' ').trim();
const mdUrl = (u) => u.replace(/ /g, '%20').replace(/\(/g, '%28').replace(/\)/g, '%29').replace(/</g, '%3C').replace(/>/g, '%3E');

/** The whole session as a nested Markdown list, collapsed branches included. */
export function toMarkdown(session, nodes) {
  const { kids, roots } = childrenMap(nodes);
  const total = nodes.reduce((sum, n) => sum + (n.timeSpentMs || 0), 0);
  const lines = [`# ${mdText(sessionName(session))}`, ''];
  const meta = [`Started ${new Date(session.createdAt).toLocaleString()}`, `${nodes.length} page${nodes.length === 1 ? '' : 's'}`];
  if (fmtDuration(total)) meta.push(`${fmtDuration(total)} reading`);
  lines.push(meta.join(' · '), '');

  const seen = new Set();
  const stack = roots.slice().reverse().map((n) => [n, 0]);
  while (stack.length) {
    const [n, depth] = stack.pop();
    if (seen.has(n.id)) continue;
    seen.add(n.id);
    let line = `${'  '.repeat(depth)}- `;
    line += n.redacted || !n.url ? `*${displayTitle(n)}*` : `[${mdText(displayTitle(n))}](${mdUrl(n.url)})`;
    const extra = [];
    if (n.starred) extra.push('★');
    if (fmtDuration(n.timeSpentMs)) extra.push(fmtDuration(n.timeSpentMs));
    if (extra.length) line += ` — ${extra.join(' · ')}`;
    lines.push(line);
    const ch = kids.get(n.id) || [];
    for (let i = ch.length - 1; i >= 0; i--) stack.push([ch[i], depth + 1]);
  }
  return lines.join('\n') + '\n';
}

/* ---------------------------------------------------------------- PNG */

const xml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
}

/** Favicons as data: URLs (an SVG drawn into a canvas can't load other files), one per site. */
async function faviconData(nodes) {
  const byOrigin = new Map();
  for (const n of nodes) {
    if (!n.url) continue;
    let origin;
    try { origin = new URL(n.url).origin; } catch { continue; }
    if (!byOrigin.has(origin)) byOrigin.set(origin, n.url);
  }
  const out = new Map();
  const entries = [...byOrigin];
  let i = 0;
  const worker = async () => {
    while (i < entries.length) {
      const [origin, pageUrl] = entries[i++];
      try {
        const res = await fetch(faviconSrc(pageUrl, 32));
        if (res.ok) out.set(origin, await blobToDataUrl(await res.blob()));
      } catch { /* no icon; the card just has none */ }
    }
  };
  await Promise.all(Array.from({ length: 8 }, worker));
  return out;
}

function starPath(cx, cy, r) {
  const pts = [];
  for (let i = 0; i < 10; i++) {
    const rad = i % 2 ? r * 0.45 : r;
    const a = -Math.PI / 2 + (i * Math.PI) / 5;
    pts.push(`${(cx + rad * Math.cos(a)).toFixed(2)},${(cy + rad * Math.sin(a)).toFixed(2)}`);
  }
  return `M${pts.join('L')}Z`;
}

/**
 * Draw the tree as it is laid out on the map (collapsed branches stay collapsed)
 * into a standalone SVG, then rasterise it to PNG. Colours follow the current theme.
 */
export async function toPng(session, nodes, { isCollapsed = (n) => n.collapsed, fontFamily = 'system-ui' } = {}) {
  const L = layoutTree(nodes, { isCollapsed });
  const { nodeW: W, nodeH: H } = DEFAULTS;
  const css = getComputedStyle(document.documentElement);
  const c = (name) => css.getPropertyValue(name).trim();
  const colors = {
    bg: c('--bg'), surface: c('--surface'), text: c('--text'), muted: c('--muted'),
    border: c('--border'), faint: c('--faint'), accent: c('--accent'),
  };
  const icons = await faviconData(L.visible);

  const pad = 40;
  const headerH = 70;
  const width = Math.ceil(L.width + 60 + pad * 2);
  const height = Math.ceil(L.height + pad * 2 + headerH);
  const ox = pad;
  const oy = pad + headerH;
  const titleFont = `500 12.5px ${fontFamily}`;
  const hostFont = `11px ${fontFamily}`;

  const parts = [];
  parts.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`);
  parts.push(`<rect width="100%" height="100%" fill="${colors.bg}"/>`);
  // Header: session name and summary
  const total = nodes.reduce((sum, n) => sum + (n.timeSpentMs || 0), 0);
  const meta = [`Started ${fmtWhen(session.createdAt)}`, `${nodes.length} page${nodes.length === 1 ? '' : 's'}`];
  if (fmtDuration(total)) meta.push(`${fmtDuration(total)} reading`);
  parts.push(`<text x="${pad}" y="${pad + 18}" font-family="${xml(fontFamily)}" font-size="20" font-weight="600" fill="${colors.text}">${xml(fitText(sessionName(session), width - pad * 2, `600 20px ${fontFamily}`))}</text>`);
  parts.push(`<text x="${pad}" y="${pad + 42}" font-family="${xml(fontFamily)}" font-size="13" fill="${colors.muted}">${xml(meta.join(' · ') + ' · Rabbit Hole')}</text>`);

  // Edges
  let d = '';
  for (const [p, ch] of L.edges) {
    const a = L.pos.get(p.id);
    const b = L.pos.get(ch.id);
    const x1 = ox + a.x + W, y1 = oy + a.y + H / 2, x2 = ox + b.x, y2 = oy + b.y + H / 2, mx = (x1 + x2) / 2;
    d += `M${x1},${y1}C${mx},${y1} ${mx},${y2} ${x2},${y2}`;
  }
  if (d) parts.push(`<path d="${d}" fill="none" stroke="${colors.faint}" stroke-opacity="0.7" stroke-width="1.5"/>`);

  // Nodes
  const star = starPath(9, 9, 6.5);
  for (const n of L.visible) {
    const p = L.pos.get(n.id);
    const x = ox + p.x;
    const y = oy + p.y;
    const title = displayTitle(n);
    parts.push(`<g transform="translate(${x},${y})">`);
    parts.push(`<rect width="${W}" height="${H}" rx="8" fill="${colors.surface}" stroke="${n.starred ? colors.accent : colors.border}" stroke-width="${n.starred ? 1.5 : 1}"/>`);
    let origin = '';
    try { origin = new URL(n.url).origin; } catch { /* hidden page */ }
    const icon = icons.get(origin);
    if (icon) parts.push(`<image href="${icon}" x="12" y="15" width="16" height="16"/>`);
    parts.push(`<text x="38" y="20" font-family="${xml(fontFamily)}" font-size="12.5" font-weight="500" fill="${n.redacted ? colors.muted : colors.text}"${n.redacted ? ' font-style="italic"' : ''}>${xml(fitText(title, W - 38 - (n.starred ? 30 : 12), titleFont))}</text>`);
    parts.push(`<text x="38" y="35" font-family="${xml(fontFamily)}" font-size="11" fill="${colors.muted}">${xml(fitText(hostOf(n.url), W - 38 - 14, hostFont))}</text>`);
    if (n.starred) parts.push(`<path transform="translate(${W - 27},5)" d="${star}" fill="${colors.accent}"/>`);
    const hidden = L.hiddenCount.get(n.id);
    if (hidden) {
      const label = `+${hidden}`;
      const w = 12 + label.length * 7;
      parts.push(`<rect x="${W - 9}" y="${H / 2 - 9}" width="${w}" height="18" rx="9" fill="${colors.surface}" stroke="${colors.faint}"/>`);
      parts.push(`<text x="${W - 9 + w / 2}" y="${H / 2 + 4}" text-anchor="middle" font-family="${xml(fontFamily)}" font-size="10.5" font-weight="600" fill="${colors.muted}">${label}</text>`);
    }
    parts.push('</g>');
  }
  parts.push('</svg>');

  const img = new Image();
  img.src = URL.createObjectURL(new Blob([parts.join('')], { type: 'image/svg+xml' }));
  try {
    await img.decode();
  } finally {
    URL.revokeObjectURL(img.src);
  }

  // Sharp (2x) when it fits; scaled down for huge trees to stay within canvas limits.
  const scale = Math.min(2, 16000 / width, 16000 / height, Math.sqrt(64e6 / (width * height)));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.floor(width * scale));
  canvas.height = Math.max(1, Math.floor(height * scale));
  const ctx = canvas.getContext('2d');
  ctx.scale(scale, scale);
  ctx.drawImage(img, 0, 0, width, height);
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob) throw new Error('The tree is too large to draw as one image.');
  return { blob, width: canvas.width, height: canvas.height, scale };
}
