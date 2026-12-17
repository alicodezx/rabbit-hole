// Pan and zoom for an SVG: one transform on one <g>, applied once per animation frame.

export class Viewport {
  constructor(svg, layer, { minK = 0.08, maxK = 2.5, onChange = () => {} } = {}) {
    this.svg = svg;
    this.layer = layer;
    this.minK = minK;
    this.maxK = maxK;
    this.onChange = onChange;
    this.x = 0;
    this.y = 0;
    this.k = 1;
    this.frame = 0;
    this.dragged = false; // true right after a drag, so the click that ends it is ignored
    this.bind();
  }

  set(x, y, k = this.k) {
    this.k = Math.min(this.maxK, Math.max(this.minK, k));
    this.x = x;
    this.y = y;
    if (!this.frame) {
      this.frame = requestAnimationFrame(() => {
        this.frame = 0;
        this.layer.setAttribute('transform', `translate(${this.x},${this.y}) scale(${this.k})`);
        this.onChange(this);
      });
    }
  }

  size() {
    const r = this.svg.getBoundingClientRect();
    return { w: r.width, h: r.height, left: r.left, top: r.top };
  }

  /** Zoom by factor keeping the screen point (px, py) fixed. */
  zoomAt(px, py, factor) {
    const k = Math.min(this.maxK, Math.max(this.minK, this.k * factor));
    const f = k / this.k;
    this.set(px - (px - this.x) * f, py - (py - this.y) * f, k);
  }

  zoomCenter(factor) {
    const { w, h } = this.size();
    this.zoomAt(w / 2, h / 2, factor);
  }

  /** Fit a world-space box into the view. */
  fit(box, pad = 48, maxK = 1) {
    const { w, h } = this.size();
    if (!box.w || !box.h || !w || !h) return;
    const k = Math.min(maxK, (w - pad * 2) / box.w, (h - pad * 2) / box.h);
    // A huge tree may need to go below the usual minimum zoom; Fit must always show it all.
    if (k < this.minK) this.minK = Math.max(0.001, k);
    const kk = Math.min(this.maxK, Math.max(this.minK, k));
    this.set((w - box.w * kk) / 2 - box.x * kk, (h - box.h * kk) / 2 - box.y * kk, kk);
  }

  /** Put world point (wx, wy) at the screen centre (or at a given screen point). */
  centerOn(wx, wy, k = this.k, sx = null, sy = null) {
    const { w, h } = this.size();
    const kk = Math.min(this.maxK, Math.max(this.minK, k));
    this.set((sx ?? w / 2) - wx * kk, (sy ?? h / 2) - wy * kk, kk);
  }

  toScreen(wx, wy) {
    return { x: wx * this.k + this.x, y: wy * this.k + this.y };
  }

  bind() {
    const svg = this.svg;

    svg.addEventListener('wheel', (e) => {
      e.preventDefault();
      const { left, top } = this.size();
      // Pinch gestures arrive as ctrl+wheel with small deltas; scale them up a little.
      const speed = e.ctrlKey ? 0.01 : 0.0018;
      const delta = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
      this.zoomAt(e.clientX - left, e.clientY - top, Math.exp(-delta * speed));
    }, { passive: false });

    let start = null;
    svg.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      start = { px: e.clientX, py: e.clientY, x: this.x, y: this.y, id: e.pointerId, moving: false };
    });
    svg.addEventListener('pointermove', (e) => {
      if (!start || e.pointerId !== start.id) return;
      const dx = e.clientX - start.px;
      const dy = e.clientY - start.py;
      if (!start.moving) {
        if (Math.hypot(dx, dy) < 4) return;
        // Capture only once it's a real drag, so plain clicks still reach the node.
        start.moving = true;
        svg.setPointerCapture(e.pointerId);
        svg.classList.add('dragging');
      }
      this.set(start.x + dx, start.y + dy);
    });
    const end = (e) => {
      if (!start || e.pointerId !== start.id) return;
      if (start.moving) {
        this.dragged = true;
        setTimeout(() => { this.dragged = false; }, 0);
        svg.classList.remove('dragging');
      }
      start = null;
    };
    svg.addEventListener('pointerup', end);
    svg.addEventListener('pointercancel', end);
  }
}
