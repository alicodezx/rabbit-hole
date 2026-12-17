// Tidy tree layout tests. Run: node tests/unit/layout.test.mjs
import assert from 'node:assert/strict';
import { layoutTree, DEFAULTS } from '../../map/layout.js';

function overlaps(L) {
  const boxes = L.visible.map((n) => ({ id: n.id, ...L.pos.get(n.id) }));
  const byX = new Map();
  for (const b of boxes) { if (!byX.has(b.x)) byX.set(b.x, []); byX.get(b.x).push(b); }
  for (const col of byX.values()) {
    col.sort((a, b) => a.y - b.y);
    for (let i = 1; i < col.length; i++) {
      if (col[i].y < col[i - 1].y + DEFAULTS.nodeH + DEFAULTS.gapY - 1e-6) return [col[i - 1], col[i]];
    }
  }
  return null;
}

let t = 0;
const mk = (id, parentId, extra = {}) => ({ id, parentId, visitedAt: t++, ...extra });

// small tree
let nodes = [mk('r', null), mk('a', 'r'), mk('b', 'r'), mk('a1', 'a'), mk('a2', 'a'), mk('b1', 'b')];
let L = layoutTree(nodes);
assert.equal(L.visible.length, 6);
assert.equal(overlaps(L), null);
assert.ok(L.pos.get('a').y < L.pos.get('b').y, 'siblings ordered by visit');
const r = L.pos.get('r'), a = L.pos.get('a'), b = L.pos.get('b');
assert.equal(r.y, (a.y + b.y) / 2, 'parent centred on children');
assert.equal(L.edges.length, 5);

// collapsed
nodes[1].collapsed = true;
L = layoutTree(nodes);
assert.equal(L.visible.length, 4);
assert.equal(L.hiddenCount.get('a'), 2);

// orphan becomes second tree, cycle doesn't hang
nodes = [mk('r', null), mk('x', 'missing'), mk('c1', 'c2'), mk('c2', 'c1')];
L = layoutTree(nodes);
assert.equal(overlaps(L), null);

// random big trees
for (const N of [500, 2000, 5000]) {
  const ns = [mk('n0', null)];
  for (let i = 1; i < N; i++) {
    // mixture: chains (rabbit holes) and bushy fan-outs
    const p = Math.random() < 0.6 ? i - 1 : Math.floor(Math.random() * i);
    ns.push(mk('n' + i, 'n' + p));
  }
  const t0 = performance.now();
  L = layoutTree(ns);
  const ms = performance.now() - t0;
  assert.equal(L.visible.length, N);
  assert.equal(overlaps(L), null, 'overlap in N=' + N);
  console.log(`N=${N}: layout ${ms.toFixed(1)} ms, ${L.width}x${L.height.toFixed(0)}`);
}

// deep chain
const chain = [mk('c0', null)];
for (let i = 1; i < 3000; i++) chain.push(mk('c' + i, 'c' + (i - 1)));
L = layoutTree(chain);
assert.equal(L.visible.length, 3000);
console.log('layout tests passed');
