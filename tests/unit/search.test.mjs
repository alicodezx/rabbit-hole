// Search and grouping tests. Run: node tests/unit/search.test.mjs
import assert from 'node:assert/strict';
import { searchNodes, highlightParts, groupByDay, parseQuery, buildIndex } from '../../map/search.js';

const nodes = [
  { id: 1, sessionId: 's1', url: 'https://en.wikipedia.org/wiki/Octopus', title: 'Octopus - Wikipedia', visitedAt: 10 },
  { id: 2, sessionId: 's1', url: 'https://en.wikipedia.org/wiki/Octopus', title: 'Octopus - Wikipedia', visitedAt: 20 },
  { id: 3, sessionId: 's2', url: 'https://example.com/octopus-facts', title: 'Ten facts', visitedAt: 30 },
  { id: 4, sessionId: 's2', url: 'https://example.com/squid', title: 'Squid and octopus minds', visitedAt: 40 },
  { id: 5, sessionId: 's3', url: 'https://news.com/', title: 'News', visitedAt: 50 },
];
let r = searchNodes(nodes, 'octopus');
assert.equal(r.total, 3, 'dedupes same url in session');
assert.deepEqual(r.results.map((x) => x.node.id), [4, 2, 3], 'title matches (ties by recency) before url-only');
assert.equal(r.results[1].visits, 2, 'repeat visits counted, latest kept');
assert.equal(r.results[r.results.length - 1].node.id, 3, 'url-only match last');
r = searchNodes(nodes, 'octopus minds');
assert.equal(r.total, 1);
assert.equal(searchNodes(nodes, '   ').total, 0);
r = searchNodes(nodes, 'WIKIPEDIA.org');
assert.equal(r.total, 1, 'case-insensitive url');
const parts = highlightParts('Squid and Octopus', parseQuery('octo squid'));
assert.deepEqual(parts, [{ text: 'Squid', match: true }, { text: ' and ', match: false }, { text: 'Octo', match: true }, { text: 'pus', match: false }]);

const now = new Date(2026, 11, 17, 15, 0);
const g = groupByDay([
  { id: 'a', createdAt: new Date(2026, 11, 17, 9).getTime() },
  { id: 'b', createdAt: new Date(2026, 11, 17, 14).getTime() },
  { id: 'c', createdAt: new Date(2026, 11, 16, 23).getTime() },
  { id: 'd', createdAt: new Date(2025, 0, 2).getTime() },
], now);
assert.deepEqual(g.map((x) => [x.relative, x.sessions.map((s) => s.id).join('')]), [['Today', 'ba'], ['Yesterday', 'c'], ['', 'd']]);
assert.ok(g[2].label.includes('2025'));

// 100k nodes performance
const big = [];
for (let i = 0; i < 100000; i++) big.push({ id: i, sessionId: 's' + (i % 500), url: `https://site${i % 300}.com/page/${i}`, title: `Some page title number ${i} about topic ${i % 77}`, visitedAt: i });
let t0 = performance.now();
const idx = buildIndex(big);
console.log(`100k index build: ${(performance.now() - t0).toFixed(1)} ms`);
for (const q of ['t', 'to', 'topic 42', 'site12', 'zzz']) {
  t0 = performance.now();
  r = searchNodes(idx, q);
  console.log(`  query "${q}": ${(performance.now() - t0).toFixed(1)} ms, ${r.total} matches`);
}
console.log('search tests passed');
