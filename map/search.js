// Search across every recorded page by title or URL. Pure functions, no DOM.

export function parseQuery(query) {
  return String(query || '')
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
}

/**
 * Every term must appear in the title or the URL. Title matches rank above URL
 * matches, then newer visits first. Repeat visits to the same URL within one
 * session collapse into one result (the latest), with a visit count.
 *
 * @returns {{ total: number, results: Array<{ node, score, visits }> }}
 */
export function searchNodes(nodesOrIndex, query, { limit = 100 } = {}) {
  const terms = parseQuery(query);
  if (!terms.length) return { total: 0, results: [] };
  const index = nodesOrIndex.isIndex ? nodesOrIndex : buildIndex(nodesOrIndex);

  const best = new Map(); // sessionId|url -> result
  for (const { n, title, url } of index.entries) {
    let score = 0;
    let ok = true;
    for (const t of terms) {
      const ti = title.indexOf(t);
      if (ti >= 0) {
        score += ti === 0 || /\W/.test(title[ti - 1]) ? 4 : 3; // word start scores higher
      } else if (url.includes(t)) {
        score += 1;
      } else {
        ok = false;
        break;
      }
    }
    if (!ok) continue;
    const key = `${n.sessionId}|${n.url}`;
    const prev = best.get(key);
    if (!prev) best.set(key, { node: n, score, visits: 1 });
    else {
      prev.visits++;
      if (n.visitedAt > prev.node.visitedAt) prev.node = n;
    }
  }

  const all = [...best.values()].sort((a, b) => b.score - a.score || b.node.visitedAt - a.node.visitedAt);
  return { total: all.length, results: all.slice(0, limit) };
}

/** Lowercased copies of every title and URL, built once and reused for each keystroke. */
export function buildIndex(nodes) {
  return {
    isIndex: true,
    entries: nodes.map((n) => ({ n, title: (n.title || '').toLowerCase(), url: (n.url || '').toLowerCase() })),
  };
}

/** Split text into [{ text, match }] parts for highlighting the query terms. */
export function highlightParts(text, terms) {
  if (!terms.length || !text) return [{ text: text || '', match: false }];
  const lower = text.toLowerCase();
  const marks = new Array(text.length).fill(false);
  for (const t of terms) {
    let i = lower.indexOf(t);
    while (i >= 0) {
      for (let j = i; j < i + t.length; j++) marks[j] = true;
      i = lower.indexOf(t, i + t.length);
    }
  }
  const parts = [];
  for (let i = 0; i < text.length; i++) {
    const last = parts[parts.length - 1];
    if (last && last.match === marks[i]) last.text += text[i];
    else parts.push({ text: text[i], match: marks[i] });
  }
  return parts;
}

/** Group sessions by the local day they started, newest first. */
export function groupByDay(sessions, now = new Date()) {
  const sorted = [...sessions].sort((a, b) => b.createdAt - a.createdAt);
  const groups = [];
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  const dayMs = 86400000;
  for (const s of sorted) {
    const d = new Date(s.createdAt);
    d.setHours(0, 0, 0, 0);
    const key = d.getTime();
    let g = groups[groups.length - 1];
    if (!g || g.key !== key) {
      const sameYear = d.getFullYear() === today.getFullYear();
      const date = d.toLocaleDateString([], { month: 'short', day: 'numeric', ...(sameYear ? {} : { year: 'numeric' }) });
      const diff = Math.round((today.getTime() - key) / dayMs);
      const relative = diff === 0 ? 'Today' : diff === 1 ? 'Yesterday' : '';
      g = { key, label: date, relative, sessions: [] };
      groups.push(g);
    }
    g.sessions.push(s);
  }
  return groups;
}
