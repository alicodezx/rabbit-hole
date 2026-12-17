// Tidy tree layout (left to right), written from scratch.
//
// Each subtree is laid out on its own, then siblings are stacked top to bottom
// and pushed apart just far enough that their contours (the top and bottom edge
// of the subtree at every depth) never overlap. The parent is centred on its
// first and last child. This gives the compact, non-overlapping layout of the
// classic Reingold–Tilford algorithm in O(n · depth) time, which stays fast for
// thousands of nodes.
//
// Pure functions: no DOM, so it can be tested in isolation.

export const DEFAULTS = {
  nodeW: 232,   // card width
  nodeH: 46,    // card height
  gapX: 64,     // horizontal space between depths
  gapY: 12,     // minimum vertical space between neighbouring cards
  rootGap: 40,  // extra space between separate trees (orphans)
};

/**
 * @param {Array} nodes          all nodes of one session
 * @param {object} opts          DEFAULTS overrides, plus:
 *   isCollapsed(node) -> bool   hide this node's children
 * @returns {{
 *   pos: Map<string, {x:number, y:number, depth:number}>,
 *   visible: Array, edges: Array<[parent, child]>,
 *   childCount: Map<string, number>, hiddenCount: Map<string, number>,
 *   width: number, height: number
 * }}
 */
export function layoutTree(nodes, opts = {}) {
  const o = { ...DEFAULTS, ...opts };
  const isCollapsed = opts.isCollapsed || ((n) => !!n.collapsed);

  const byId = new Map(nodes.map((n) => [n.id, n]));
  const kids = new Map();
  const roots = [];
  for (const n of nodes) {
    if (n.parentId && n.parentId !== n.id && byId.has(n.parentId)) {
      if (!kids.has(n.parentId)) kids.set(n.parentId, []);
      kids.get(n.parentId).push(n);
    } else {
      roots.push(n);
    }
  }
  const byVisit = (a, b) => a.visitedAt - b.visitedAt;
  for (const list of kids.values()) list.sort(byVisit);
  roots.sort(byVisit);

  // Descendant counts (for the "+N" badge on collapsed nodes). Iterative, cycle-safe.
  const childCount = new Map();
  const hiddenCount = new Map();
  const descendants = new Map();
  {
    const order = [];
    const seen = new Set();
    const stack = [...roots];
    while (stack.length) {
      const n = stack.pop();
      if (seen.has(n.id)) continue;
      seen.add(n.id);
      order.push(n);
      for (const c of kids.get(n.id) || []) stack.push(c);
    }
    for (let i = order.length - 1; i >= 0; i--) {
      const n = order[i];
      const ch = kids.get(n.id) || [];
      childCount.set(n.id, ch.length);
      let total = 0;
      for (const c of ch) total += 1 + (descendants.get(c.id) || 0);
      descendants.set(n.id, total);
      if (ch.length && isCollapsed(n)) hiddenCount.set(n.id, total);
    }
  }

  const seen = new Set();

  /** Stack subtree contours top to bottom; returns each one's y shift and the merged contour. */
  function stack(subs, gap) {
    const shifts = [];
    const top = [];
    const bot = [];
    for (const s of subs) {
      let shift = 0;
      if (shifts.length) {
        shift = -Infinity;
        const depth = Math.min(bot.length, s.top.length);
        for (let d = 0; d < depth; d++) shift = Math.max(shift, bot[d] + gap - s.top[d]);
        if (shift === -Infinity) shift = 0;
      }
      shifts.push(shift);
      for (let d = 0; d < s.top.length; d++) {
        if (top[d] === undefined) top[d] = s.top[d] + shift;
        const b = s.bot[d] + shift;
        bot[d] = bot[d] === undefined ? b : Math.max(bot[d], b);
      }
    }
    return { shifts, top, bot };
  }

  /** Combine laid-out child subtrees under n, with n's top edge at y = 0. */
  function combine(n, subs) {
    if (!subs.length) return { n, kids: [], offs: [], top: [0], bot: [o.nodeH] };
    const { shifts, top, bot } = stack(subs, o.gapY);
    const center = (shifts[0] + shifts[shifts.length - 1]) / 2;
    return {
      n,
      kids: subs,
      offs: shifts.map((s) => s - center),
      top: [0, ...top.map((v) => v - center)],
      bot: [o.nodeH, ...bot.map((v) => v - center)],
    };
  }

  /** Lay out a subtree. Post-order with an explicit stack, so very deep trails can't overflow. */
  function lay(root) {
    seen.add(root.id);
    const frames = [{ n: root, ch: null, subs: [] }];
    let done = null;
    while (frames.length) {
      const f = frames[frames.length - 1];
      if (!f.ch) {
        f.ch = isCollapsed(f.n) ? [] : (kids.get(f.n.id) || []).filter((c) => !seen.has(c.id));
        for (const c of f.ch) seen.add(c.id);
        f.next = 0;
      }
      if (f.next < f.ch.length) {
        frames.push({ n: f.ch[f.next++], ch: null, subs: [] });
        continue;
      }
      frames.pop();
      done = combine(f.n, f.subs);
      if (frames.length) frames[frames.length - 1].subs.push(done);
    }
    return done;
  }

  const trees = roots.map(lay);
  const { shifts: rootShifts } = stack(trees, o.gapY + o.rootGap);

  const pos = new Map();
  const visible = [];
  const edges = [];
  let minY = Infinity;
  let maxY = -Infinity;
  let maxDepth = 0;

  // Absolute positions (iterative to stay safe on very deep trees).
  trees.forEach((t, i) => {
    const work = [[t, rootShifts[i], 0, null]];
    while (work.length) {
      const [sub, y, depth, parent] = work.pop();
      pos.set(sub.n.id, { x: depth * (o.nodeW + o.gapX), y, depth });
      visible.push(sub.n);
      if (parent) edges.push([parent, sub.n]);
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y + o.nodeH);
      maxDepth = Math.max(maxDepth, depth);
      sub.kids.forEach((k, j) => work.push([k, y + sub.offs[j], depth + 1, sub.n]));
    }
  });

  if (!visible.length) return { pos, visible, edges, childCount, hiddenCount, width: 0, height: 0 };

  for (const p of pos.values()) p.y -= minY;
  return {
    pos,
    visible,
    edges,
    childCount,
    hiddenCount,
    width: (maxDepth + 1) * o.nodeW + maxDepth * o.gapX,
    height: maxY - minY,
  };
}
