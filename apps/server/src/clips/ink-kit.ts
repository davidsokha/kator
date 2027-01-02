/**
 * Flat illustration for a page to draw: smooth closed shapes and tapering limbs in a few colours,
 * shaded with sprayed dots as in print. Gradients inside plain SVG shapes look like clip art, and
 * an agent would otherwise write the curves and the shading anew within the 24 KB of each page.
 *
 * Plain JavaScript text that runs in Chrome after the scene kit, not here.
 */
const INK_KIT_SCRIPT = `(() => {
  'use strict';
  const sprites = new Map();
  // Shading as a printer or an airbrush makes it: dots that thin out, in one flat colour.
  const spray = (color, length) => {
    const long = Math.max(32, Math.ceil(length / 48) * 48), key = color + long;
    if (sprites.has(key)) return sprites.get(key);
    const c = document.createElement('canvas'), wide = 512;
    c.width = long; c.height = wide;
    const pen = c.getContext('2d'), next = kit.random(long + 9);
    pen.fillStyle = color;
    const dots = new Path2D();
    for (let k = 0, n = (long * wide) / 3.2; k < n; k += 1) {
      const u = next(), x = u * long;
      if (next() > Math.pow(1 - u, 1.7)) continue;
      const s = 1.5 + next() * 1.3;
      dots.rect(x, next() * wide, s, s);
    }
    // Under the dots a smooth tone, which ends in nothing and so leaves no line.
    pen.fillRect(0, 0, long, wide);
    const g = pen.createLinearGradient(0, 0, long, 0);
    for (let k = 0; k <= 8; k += 1) g.addColorStop(k / 8, 'rgba(0,0,0,' + 0.6 * Math.pow(1 - k / 8, 2.2) + ')');
    pen.globalCompositeOperation = 'destination-in';
    pen.fillStyle = g;
    pen.fillRect(0, 0, long, wide);
    pen.globalCompositeOperation = 'source-over';
    pen.fillStyle = color;
    pen.fill(dots);
    if (sprites.size > 160) sprites.delete(sprites.keys().next().value);
    sprites.set(key, c);
    return c;
  };
  const smoothPath = (pts, closed) => {
    const path = new Path2D(), n = pts.length, q = (i) => (closed ? pts[(i + n) % n] : pts[Math.max(0, Math.min(n - 1, i))]);
    path.moveTo(pts[0][0], pts[0][1]);
    for (let i = 0; i < (closed ? n : n - 1); i += 1) {
      const [a, b, c, d] = [q(i - 1), q(i), q(i + 1), q(i + 2)];
      path.bezierCurveTo(b[0] + (c[0] - a[0]) / 6, b[1] + (c[1] - a[1]) / 6, c[0] - (d[0] - b[0]) / 6, c[1] - (d[1] - b[1]) / 6, c[0], c[1]);
    }
    if (closed) path.closePath();
    return path;
  };
  const spline = (list, p) => {
    const s = kit.clamp(p) * (list.length - 1), i = Math.min(list.length - 2, Math.floor(s)), f = s - i;
    const q = (k) => list[Math.max(0, Math.min(list.length - 1, i + k))];
    const mix = (a, b, c, d) => 0.5 * (2 * b + (c - a) * f + (2 * a - 5 * b + 4 * c - d) * f * f + (3 * b - a - 3 * c + d) * f * f * f);
    return Array.isArray(list[0]) ? [0, 1].map((n) => mix(q(-1)[n], q(0)[n], q(1)[n], q(2)[n])) : mix(q(-1), q(0), q(1), q(2));
  };
  kit.ink = ({ into = document.body, light = [-0.6, -0.8], layer } = {}) => {
    const el = document.createElement('canvas');
    el.width = innerWidth; el.height = innerHeight;
    el.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;pointer-events:none';
    if (layer) el.dataset.layer = layer;
    (typeof into === 'string' ? document.querySelector(into) : into).append(el);
    const pen = el.getContext('2d');
    const kept = [];
    let calls = 0;
    const shade = (color, box, dir, amount) => {
      const [x0, y0, x1, y1] = box, cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, l = Math.hypot(...dir) || 1, dx = dir[0] / l, dy = dir[1] / l;
      const reach = Math.abs(dx) * (x1 - x0) / 2 + Math.abs(dy) * (y1 - y0) / 2, across = Math.abs(dy) * (x1 - x0) / 2 + Math.abs(dx) * (y1 - y0) / 2;
      // Each shading keeps the dots it began with while its shape moves; new dots would flicker.
      const long = Math.max(8, reach * 2 * amount), turnNo = calls;
      calls += 1;
      if (!(kept[turnNo] > long / 1.7 && kept[turnNo] < long * 1.7)) kept[turnNo] = long;
      const sprite = spray(color, kept[turnNo]);
      pen.save();
      pen.translate(cx + dx * reach, cy + dy * reach);
      pen.rotate(Math.atan2(-dy, -dx));
      for (let y = -Math.ceil(across / 512) * 512; y < across; y += 512) pen.drawImage(sprite, 0, y, long, 512);
      pen.restore();
    };
    const paint = (path, box, style = {}) => {
      const { fill, shadow, amount = 0.6, glow, glowAmount = 0.35, from = light, line, width = 4, inside, alpha = 1 } = style;
      pen.save();
      pen.globalAlpha *= alpha;
      if (fill) { pen.fillStyle = fill; pen.fill(path); }
      if (shadow || glow || inside) {
        pen.save();
        pen.clip(path);
        if (inside) inside(api);
        if (shadow) shade(shadow, box, [-from[0], -from[1]], amount);
        if (glow) shade(glow, box, from, glowAmount);
        pen.restore();
      }
      if (line) { pen.strokeStyle = line; pen.lineWidth = width; pen.lineJoin = pen.lineCap = 'round'; pen.stroke(path); }
      pen.restore();
    };
    const around = (pts, r = 0) => pts.reduce((b, [x, y]) => [Math.min(b[0], x - r), Math.min(b[1], y - r), Math.max(b[2], x + r), Math.max(b[3], y + r)], [1e9, 1e9, -1e9, -1e9]);
    const api = {
      canvas: el, pen,
      clear() { calls = 0; pen.clearRect(0, 0, el.width, el.height); },
      blob(points, style) { paint(smoothPath(points, true), around(points), style); },
      oval(x, y, rx, ry, style = {}) {
        const path = new Path2D(), r = Math.max(rx, ry);
        path.ellipse(x, y, Math.max(0, rx), Math.max(0, ry), ((style.turn || 0) * Math.PI) / 180, 0, Math.PI * 2);
        paint(path, style.turn ? [x - r, y - r, x + r, y + r] : [x - rx, y - ry, x + rx, y + ry], style);
      },
      shape(d, style = {}) { paint(new Path2D(d), style.box || [0, 0, el.width, el.height], style); },
      line(points, width, color) { paint(smoothPath(points, false), around(points), { line: color, width }); },
      limb(points, widths, style = {}) {
        const w = Array.isArray(widths) ? widths : [widths, widths];
        const at = (u) => {
          const p = spline(points, u), a = spline(points, u - 0.008), b = spline(points, u + 0.008), l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
          return { x: p[0], y: p[1], r: Math.max(0.5, spline(w, u)), nx: -(b[1] - a[1]) / l, ny: (b[0] - a[0]) / l, dx: (b[0] - a[0]) / l, dy: (b[1] - a[1]) / l };
        };
        const n = Math.max(16, points.length * 5), left = [], right = [], s = at(0), e = at(1);
        for (let k = 0; k <= n; k += 1) {
          const p = at(k / n);
          left.push([p.x + p.nx * p.r, p.y + p.ny * p.r]);
          right.unshift([p.x - p.nx * p.r, p.y - p.ny * p.r]);
        }
        const cap = (q, way) => [45, 90, 135].map((deg) => {
          const a = (deg * Math.PI) / 180, side = Math.cos(a) * q.r * way, out = Math.sin(a) * q.r * way;
          return [q.x + q.nx * side + q.dx * out, q.y + q.ny * side + q.dy * out];
        });
        const ring = [...left, ...cap(e, 1), ...right, ...cap(s, -1)];
        const path = smoothPath(ring, true), box = around(ring);
        const { edge, edgeAt = 1, ...rest } = style;
        // A band of shadow that runs along one side of the limb, wherever it bends.
        const band = edge && ((p) => {
          for (const [k, a] of [[0.15, 0.35], [0.45, 0.4], [0.75, 0.55]]) {
            const inner = [];
            for (let i = 0; i <= n; i += 1) { const q = at(i / n); inner.push([q.x + q.nx * q.r * k * edgeAt, q.y + q.ny * q.r * k * edgeAt]); }
            const outer = (edgeAt > 0 ? left : [...right].reverse()).map(([x, y], i) => { const q = at(i / n); return [x + q.nx * edgeAt * 9, y + q.ny * edgeAt * 9]; }).reverse();
            pen.globalAlpha = a; pen.fillStyle = edge; pen.fill(smoothPath([...inner, ...outer], true));
          }
          pen.globalAlpha = 1;
          if (style.inside) style.inside(p);
        });
        paint(path, box, band ? { ...rest, inside: band } : rest);
        return at;
      },
      group({ x = 0, y = 0, turn = 0, scale = 1, px = innerWidth / 2, py = innerHeight / 2, alpha = 1 }, draw) {
        pen.save();
        pen.globalAlpha *= alpha;
        pen.translate(px + x, py + y);
        pen.rotate((turn * Math.PI) / 180);
        pen.scale(...(Array.isArray(scale) ? scale : [scale, scale]));
        pen.translate(-px, -py);
        draw(api);
        pen.restore();
      },
      morph: (a, b, p) => a.map(([x, y], i) => [kit.lerp(x, b[i][0], p), kit.lerp(y, b[i][1], p)]),
    };
    return api;
  };
})();`;

/** The illustration part of the kit for a page that calls it, or null for one that does not. */
export function inkKitScript(html: string): string | null {
  return /\bkit\s*\.\s*ink\b/.test(html) ? INK_KIT_SCRIPT : null;
}
