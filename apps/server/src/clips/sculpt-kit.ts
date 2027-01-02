/**
 * Bodies with volume for a page to draw: limbs and balls described in three dimensions, lit with
 * one key light, a rim and real shadows, with skin, fur and eyes. Flat shapes with gradients look
 * like clip art however well they are placed; an agent can place limbs and balls, and the light
 * then follows by itself, also while they move and the camera goes round them.
 *
 * Drawn in plain JavaScript on a canvas, without a graphics card, so every computer gives the same
 * picture. Runs in Chrome after the scene kit, not here.
 */
const SCULPT_KIT_SCRIPT = `(() => {
  'use strict';
  const clamp = (v, a = 0, b = 1) => (v < a ? a : v > b ? b : v);
  const smooth = (a, b, v) => { const p = clamp((v - a) / (b - a)); return p * p * (3 - 2 * p); };
  const unit = (v) => { const l = Math.hypot(...v) || 1; return v.map((n) => n / l); };
  const probe = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  const colors = new Map();
  // Colours are mixed as light, not as screen values: that is what keeps shadows clean.
  const rgb = (css) => {
    if (!colors.has(css)) {
      probe.fillStyle = '#000';
      probe.fillStyle = css;
      probe.fillRect(0, 0, 1, 1);
      colors.set(css, [...probe.getImageData(0, 0, 1, 1).data].slice(0, 3).map((n) => Math.pow(n / 255, 2.2)));
    }
    return colors.get(css);
  };
  const SIDE = 256;
  const noise = new Float32Array(SIDE * SIDE);
  {
    const next = kit.random(41);
    for (let cells = 8, gain = 0.5; cells <= 128; cells *= 2, gain *= 0.55) {
      const grid = Float32Array.from({ length: cells * cells }, () => next() * 2 - 1);
      for (let y = 0; y < SIDE; y += 1) for (let x = 0; x < SIDE; x += 1) {
        const [gx, gy] = [(x * cells) / SIDE, (y * cells) / SIDE];
        const [ix, iy] = [Math.floor(gx), Math.floor(gy)];
        const [fx, fy] = [gx - ix, gy - iy].map((f) => f * f * (3 - 2 * f));
        const g = (a, b) => grid[((iy + b) % cells) * cells + ((ix + a) % cells)];
        const top = g(0, 0) + (g(1, 0) - g(0, 0)) * fx;
        const low = g(0, 1) + (g(1, 1) - g(0, 1)) * fx;
        noise[y * SIDE + x] += (top + (low - top) * fy) * gain;
      }
    }
  }
  const rough = (x, y) => {
    const ix = Math.floor(x), iy = Math.floor(y), fx = x - ix, fy = y - iy;
    const a = (iy & 255) * SIDE, b = ((iy + 1) & 255) * SIDE, c = ix & 255, d = (ix + 1) & 255;
    const top = noise[a + c] + (noise[a + d] - noise[a + c]) * fx;
    return top + (noise[b + c] + (noise[b + d] - noise[b + c]) * fx - top) * fy;
  };

  // Light to screen values, as film does it: bright places roll off instead of clipping.
  const tone = Uint8Array.from({ length: 4096 }, (_, i) => {
    const v = (i / 4095) ** 2 * 8 * 0.8;
    return Math.round(255 * Math.pow(clamp((v * (2.51 * v + 0.03)) / (v * (2.43 * v + 0.59) + 0.14)), 1 / 2.2));
  });

  kit.sculpt = (options = {}) => {
    const { into = document.body, scale = 0.5, light = [-0.55, -0.75, 0.5], rimFrom = [0.75, -0.55, -0.35], layer } = options;
    const { key = '#ffe6c8', fill = '#27415f', rim = '#9fdcff', power = 2.6, rimPower = 2.2, shadow = 0.85, round = 16 } = options;
    const { fog = null, fogFrom = 0, fogTo = -900 } = options;
    const W = Math.round(innerWidth * scale), H = Math.round(innerHeight * scale), N = W * H;
    const out = document.createElement('canvas');
    out.width = innerWidth; out.height = innerHeight;
    out.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;pointer-events:none';
    if (layer) out.dataset.layer = layer;
    (typeof into === 'string' ? document.querySelector(into) : into).append(out);
    const pen = out.getContext('2d');
    const small = document.createElement('canvas');
    small.width = W; small.height = H;
    const ink = small.getContext('2d');
    const image = ink.createImageData(W, H);
    const buffer = () => new Float32Array(N);
    const Z = buffer(), X = buffer(), Y = buffer(), F = buffer(), U = buffer(), V = buffer(), A = buffer();
    const X2 = buffer(), Y2 = buffer(), F2 = buffer(), B = buffer(), S = buffer(), S2 = buffer();
    const M = new Uint16Array(N);
    let skins = [], hairy = [], box = null;
    const skin = (given) => {
      const g = { color: '#c96f4a', gloss: 0.35, sss: 0.5, bump: 0, grain: 60, glow: 0, ...given };
      const made = { ...g, textured: !g.eye && (g.bump || g.spots), c: rgb(g.color), under: g.under && rgb(g.under), spot: g.spots && rgb(g.spots), seed: skins.length * 37.7 % 199 };
      if (g.eye) {
        const e = { iris: '#e0a030', rim: '#3a1c08', white: '#efe6d8', size: 0.62, pupil: 0.45, shape: 'round', look: [0, 0], lid: 0, lower: 0, ...g.eye };
        made.eye = { ...e, i: rgb(e.iris), o: rgb(e.rim), w: rgb(e.white) };
        made.gloss = given.gloss ?? 1;
      }
      skins.push(made);
      return skins.length;
    };
    const reach = (x0, y0, x1, y1) => {
      const b = [Math.max(0, Math.floor(x0)), Math.max(0, Math.floor(y0)), Math.min(W - 1, Math.ceil(x1)), Math.min(H - 1, Math.ceil(y1))];
      if (b[0] > b[2] || b[1] > b[3]) return null;
      box = box ? [Math.min(box[0], b[0]), Math.min(box[1], b[1]), Math.max(box[2], b[2]), Math.max(box[3], b[3])] : [...b];
      return b;
    };
    const put = (i, z, nx, ny, nz, u, v, m, cover) => {
      if (cover > A[i]) A[i] = cover;
      if (M[i] && Z[i] >= z) return;
      Z[i] = z; X[i] = nx; Y[i] = ny; F[i] = nz; U[i] = u; V[i] = v; M[i] = m;
    };
    /** A smooth curve through points: [x, y, z, radius] at each step. */
    const curve = (points, radius) => {
      const radii = Array.isArray(radius) ? radius : [radius, radius];
      const at = (list, p) => {
        const s = p * (list.length - 1), i = Math.min(list.length - 2, Math.floor(s)), f = s - i;
        const q = (k) => list[clamp(i + k, 0, list.length - 1)];
        const mix = (a, b, c, d) => 0.5 * (2 * b + (c - a) * f + (2 * a - 5 * b + 4 * c - d) * f * f + (3 * b - a - 3 * c + d) * f * f * f);
        return Array.isArray(list[0]) ? [0, 1, 2].map((n) => mix(q(-1)[n] ?? 0, q(0)[n] ?? 0, q(1)[n] ?? 0, q(2)[n] ?? 0)) : mix(q(-1), q(0), q(1), q(2));
      };
      return (p) => {
        const c = at(points, clamp(p));
        return [...c, Math.max(0.5, at(radii, clamp(p)))];
      };
    };
    // Where the camera stands: round the subject, and how strongly near things grow.
    let eyeAt = null;
    const see = (x, y, z, r) => {
      if (!Number.isFinite(x + y + z + r)) throw new Error('kit.sculpt was given a place or size that is not a number');
      if (!eyeAt) return [x, y, z, r];
      const { cx, cy, cz, sa, ca, sb, cb, zoom, lens, px, py } = eyeAt;
      const ax = x - cx, ay = y - cy, az = z - cz;
      const bx = ax * ca + az * sa, bz = az * ca - ax * sa, by = ay * cb + bz * sb, dz = bz * cb - ay * sb;
      const grow = (zoom * lens) / Math.max(lens * 0.12, lens - dz);
      return [innerWidth / 2 + (bx - px) * grow, innerHeight / 2 + (by - py) * grow, dz * grow, r * grow];
    };
    const api = {
      canvas: out,
      view({ yaw = 0, pitch = 0, zoom = 1, x = 0, y = 0, at = [innerWidth / 2, innerHeight / 2, 0], lens = 2400 } = {}) {
        const [a, b] = [(yaw * Math.PI) / 180, (pitch * Math.PI) / 180];
        eyeAt = { cx: at[0], cy: at[1], cz: at[2], sa: Math.sin(a), ca: Math.cos(a), sb: Math.sin(b), cb: Math.cos(b), zoom, lens, px: x, py: y };
      },
      ball(x, y, z, r, look = {}) {
        const m = skin(look);
        const seen = see(x, y, z, 1);
        const [rx, ry, rz] = (Array.isArray(r) ? r : [r, r, r]).map((n) => n * scale * seen[3]);
        const cx = seen[0] * scale, cy = seen[1] * scale, cz = seen[2] * scale, turn = ((look.turn || 0) * Math.PI) / 180;
        const co = Math.cos(turn), si = Math.sin(turn), big = Math.max(rx, ry) + 1;
        const b = reach(cx - big, cy - big, cx + big, cy + big);
        if (skins[m - 1].fur) hairy.push({ m, ball: [seen[0], seen[1], seen[2], rx / scale, ry / scale, rz / scale, co, si], grow: seen[3] });
        if (!b) return;
        const eye = skins[m - 1].eye, texel = scale * seen[3];
        for (let j = b[1]; j <= b[3]; j += 1) for (let i = b[0]; i <= b[2]; i += 1) {
          const dx = i + 0.5 - cx, dy = j + 0.5 - cy;
          const lx = (dx * co + dy * si) / rx, ly = (dy * co - dx * si) / ry, q = lx * lx + ly * ly;
          const edge = (1 - Math.sqrt(q)) * Math.min(rx, ry) + 0.5;
          if (edge <= 0) continue;
          const lz = Math.sqrt(Math.max(0, 1 - q));
          let nx = lx / rx, ny = ly / ry, nz = lz / rz;
          const l = 1 / Math.hypot(nx, ny, nz);
          nx *= l; ny *= l; nz *= l;
          put(j * W + i, cz + lz * rz, nx * co - ny * si, nx * si + ny * co, nz, eye ? lx : (lx * rx) / texel, eye ? ly : (ly * ry) / texel, m, Math.min(1, edge));
        }
      },
      limb(points, radius, look = {}) {
        const m = skin(look), made = curve(points, radius), at = (p) => see(...made(p));
        let long = 0, thick = 0, last = at(0);
        for (let k = 1; k <= 24; k += 1) { const p = at(k / 24); long += Math.hypot(p[0] - last[0], p[1] - last[1], p[2] - last[2]); thick = Math.max(thick, p[3]); last = p; }
        const steps = Math.ceil(clamp(long / Math.max(5, thick * 0.1), 8, 160));
        const texel = (scale * thick) / Math.max(...(Array.isArray(radius) ? radius : [radius]));
        let a = at(0).map((n) => n * scale), run = 0;
        for (let k = 1; k <= steps; k += 1) {
          const b = at(k / steps).map((n) => n * scale);
          const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2], flat = Math.hypot(dx, dy) || 1e-3;
          const lean = dz / flat, grow = clamp((b[3] - a[3]) / flat, -0.9, 0.9), q = 1 - grow * grow, tip = lean / Math.sqrt(q + lean * lean), big = Math.max(a[3], b[3]) + 1, length = Math.hypot(flat, dz);
          const r = reach(Math.min(a[0], b[0]) - big, Math.min(a[1], b[1]) - big, Math.max(a[0], b[0]) + big, Math.max(a[1], b[1]) + big);
          if (r) for (let j = r[1]; j <= r[3]; j += 1) for (let i = r[0]; i <= r[2]; i += 1) {
            const px = i + 0.5 - a[0], py = j + 0.5 - a[1];
            const foot = (px * dx + py * dy) / flat, side = (py * dx - px * dy) / flat;
            const top = (a[3] * grow + foot) / q, h = top * top + (a[3] * a[3] - foot * foot - side * side) / q;
            const t = clamp((top + (h > 0 ? Math.sqrt(h) * tip : 0)) / flat), rad = a[3] + (b[3] - a[3]) * t;
            const ex = px - dx * t, ey = py - dy * t, e = Math.sqrt(ex * ex + ey * ey);
            const edge = rad - e + 0.5;
            if (edge <= 0) continue;
            const up = Math.sqrt(Math.max(0, rad * rad - e * e));
            put(j * W + i, a[2] + dz * t + up, ex / rad, ey / rad, up / rad, (run + length * t + ((k === 1 && t === 0) || (k === steps && t === 1) ? foot - flat * t : 0)) / texel, side / texel, m, Math.min(1, edge));
          }
          run += length;
          a = b;
        }
        if (skins[m - 1].fur) hairy.push({ m, at, long, grow: see(...made(0.5))[3] / made(0.5)[3] });
        return made;
      },
      show() {
        pen.clearRect(0, 0, out.width, out.height);
        if (!box) return;
        const [x0, y0, x1, y1] = box;
        const near1 = eyeAt ? eyeAt.zoom : 1, hop = Math.max(1, Math.round((round * scale * near1) / 4)), same = 10 * scale * near1;
        // Where parts meet, their surfaces flow into each other.
        const plain = new Uint8Array(N);
        const soften = (sx, sy, sf, tx, ty, tf, step) => {
          for (let j = y0; j <= y1; j += 1) for (let n = j * W + x0, end = j * W + x1; n <= end; n += 1) {
            if (!M[n]) continue;
            let x = sx[n], y = sy[n], f = sf[n];
            if (plain[n]) for (let k = -4 * hop; k <= 4 * hop; k += hop) {
              const o = n + k * step;
              if (!k || !(o >= 0 && o < N) || !plain[o] || Math.abs(Z[o] - Z[n]) > same + Math.abs(k) * 1.5) continue;
              x += sx[o]; y += sy[o]; f += sf[o];
            }
            tx[n] = x; ty[n] = y; tf[n] = f;
          }
        };
        // The places of the texture too: in a bend, many points share the same place along the limb.
        const settle = (from, to, step) => {
          for (let j = y0; j <= y1; j += 1) for (let n = j * W + x0, end = j * W + x1; n <= end; n += 1) {
            const m = M[n];
            if (!m) continue;
            let a = from[n], c = 1;
            if (skins[m - 1].textured) for (let k = 1; k <= 3; k += 1) {
              const p = n - k * hop * step, q = n + k * hop * step;
              if (M[p] === m && M[q] === m && Math.abs(from[p] - from[n]) < 60 && Math.abs(from[q] - from[n]) < 60) { a += from[p] + from[q]; c += 2; }
            }
            to[n] = a / c;
          }
        };
        settle(U, B, 1); settle(B, U, W); settle(V, B, 1); settle(B, V, W);
        for (let j = y0; j <= y1; j += 1) B.fill(0, j * W + x0, j * W + x1 + 1);
        const free = [0, ...skins.map((g) => (g.eye || g.hard ? 0 : 1))];
        for (let j = y0; j <= y1; j += 1) for (let i = x0; i <= x1; i += 1) plain[j * W + i] = free[M[j * W + i]];
        soften(X, Y, F, X2, Y2, F2, 1);
        soften(X2, Y2, F2, X, Y, F, W);
        // Creases: a place is darker where what is around it stands nearer.
        const Q = 4, qw = Math.ceil(W / Q), qh = Math.ceil(H / Q);
        const creases = [10, 34].map((reachPx) => {
          const r = Math.max(1, Math.round((reachPx * scale) / Q * 1.6));
          let s = new Float32Array(qw * qh), w = new Float32Array(qw * qh);
          for (let j = 0; j < qh; j += 1) for (let i = 0; i < qw; i += 1) {
            const n = Math.min(H - 1, j * Q + 2) * W + Math.min(W - 1, i * Q + 2);
            if (M[n]) { s[j * qw + i] = Z[n]; w[j * qw + i] = 1; }
          }
          for (const step of [1, qw, 1, qw]) {
            const s2 = new Float32Array(s.length), w2 = new Float32Array(s.length);
            const [lines, count, hop] = step === 1 ? [qh, qw, qw] : [qw, qh, 1];
            for (let l = 0; l < lines; l += 1) {
              let a = 0, b = 0;
              for (let k = -r; k < count; k += 1) {
                if (k + r < count) { a += s[l * hop + (k + r) * step]; b += w[l * hop + (k + r) * step]; }
                if (k - r - 1 >= 0) { a -= s[l * hop + (k - r - 1) * step]; b -= w[l * hop + (k - r - 1) * step]; }
                if (k >= 0) { s2[l * hop + k * step] = a; w2[l * hop + k * step] = b; }
              }
            }
            s = s2; w = w2;
            for (let k = 0; k < s.length; k += 1) { s[k] /= 2 * r + 1; w[k] /= 2 * r + 1; }
          }
          return (i, j, z) => {
            const gx = clamp((i - 2) / Q, 0, qw - 1.001), gy = clamp((j - 2) / Q, 0, qh - 1.001), ix = gx | 0, iy = gy | 0, fx = gx - ix, fy = gy - iy;
            const k = iy * qw + ix, k2 = Math.min(iy + 1, qh - 1) * qw + ix;
            const mix = (l) => (l[k] * (1 - fx) + l[k + 1] * fx) * (1 - fy) + (l[k2] * (1 - fx) + l[k2 + 1] * fx) * fy;
            const weight = mix(w);
            return weight > 0.02 ? clamp(((mix(s) / weight - z) * weight) / (reachPx * scale * 1.5)) : 0;
          };
        });
        const L = unit(light), R = unit(rimFrom);
        // Shadows: from each place, walk towards the light and see whether something is in the way.
        // One place in four is enough, because the edge of a shadow is soft.
        const walk = 13, far = 250 * scale, way = Float32Array.from({ length: walk * 16 }, (_, k) => far * Math.pow(((k >> 4) + 0.3 + (k & 15) / 16) / walk, 1.7) + 2);
        const [lx0, ly0, lz0] = L;
        for (let j = y0; j <= y1; j += 2) for (let i = x0; i <= x1; i += 2) {
          let n = j * W + i;
          const right = i < x1 ? 1 : 0, low = j < y1 ? W : 0;
          if (!M[n]) n = M[n + right] ? n + right : M[n + low] ? n + low : n + right + low;
          if (!M[n]) continue;
          let lit = 1;
          const z = Z[n], start = (((i >> 1) * 7 + (j >> 1) * 11) ^ ((i >> 1) * (j >> 1) * 5)) & 15;
          if (X[n] * lx0 + Y[n] * ly0 + F[n] * lz0 > 0) for (let k = start; k < walk * 16; k += 16) {
            const d = way[k], sx = (i + lx0 * d) | 0, sy = (j + ly0 * d) | 0;
            if (sx < 0 || sy < 0 || sx >= W || sy >= H) break;
            const o = sy * W + sx;
            if (!M[o]) continue;
            const over = Z[o] - z - lz0 * d;
            if (over > 2 + d * 0.04 && over < far * 1.1) { lit = clamp(d / far - 0.15) * 0.8; break; }
          }
          const p = j * W + i;
          S[p] = S[p + right] = S[p + low] = S[p + right + low] = lit;
        }
        const blur = Math.max(2, Math.round(5 * scale)), loose = same * 2;
        const spread = (from, to, step) => {
          for (let j = y0; j <= y1; j += 1) for (let n = j * W + x0, end = j * W + x1; n <= end; n += 1) {
            if (!M[n]) continue;
            const z = Z[n];
            let a = 0, c = 0;
            for (let o = n - blur * step, k = -blur; k <= blur; k += 1, o += step) {
              const gap = Z[o] - z;
              if (M[o] && gap < loose && gap > -loose) { a += from[o]; c += 1; }
            }
            to[n] = a / c;
          }
        };
        spread(S, S2, 1);
        spread(S2, S, W);
        for (let j = y0; j <= y1; j += 1) for (let i = x0; i <= x1; i += 1) {
          const n = j * W + i, m = M[n] && skins[M[n] - 1];
          if (m && m.bump) { const k = 24 / m.grain; B[n] = rough(U[n] * k + m.seed, V[n] * k + m.seed * 2) * m.bump * m.grain * 0.12; }
        }
        const K = rgb(key).map((c) => c * power), G = rgb(fill), E = rgb(rim).map((c) => c * rimPower), mist = fog && rgb(fog);
        const [k0, k1, k2] = K, [g0, g1, g2] = G, [e0, e1, e2] = E;
        const hl = Math.hypot(L[0], L[1], L[2] + 1), data = image.data;
        data.fill(0);
        const curveOut = (c) => tone[c >= 8 ? 4095 : (Math.sqrt(c > 0 ? c / 8 : 0) * 4095) | 0];
        for (let j = y0; j <= y1; j += 1) for (let i = x0; i <= x1; i += 1) {
          const n = j * W + i;
          if (!M[n]) continue;
          const m = skins[M[n] - 1];
          let x = X[n], y = Y[n], f = F[n];
          const l = 1 / (Math.sqrt(x * x + y * y + f * f) || 1);
          x *= l; y *= l; f *= l;
          let r = m.c[0], g = m.c[1], b = m.c[2], gloss = m.gloss, shine = 26 + gloss * 90, sss = m.sss;
          if (m.bump) {
            const e = M[n + 1] === M[n] ? n + 1 : n, d = M[n + W] === M[n] ? n + W : n;
            // Less towards the edge, where a small bump would turn whole patches black.
            const deep = 0.25 + 0.75 * f;
            x -= (B[e] - B[n]) * deep; y -= (B[d] - B[n]) * deep;
            const q = 1 / Math.sqrt(x * x + y * y + f * f);
            x *= q; y *= q; f *= q;
            const s = 1 + (B[n] / (m.grain * 0.12)) * 0.5;
            r *= s; g *= s; b *= s;
          }
          if (m.under) { const p = smooth(-0.1, 0.75, y) * 0.9; r += (m.under[0] - r) * p; g += (m.under[1] - g) * p; b += (m.under[2] - b) * p; }
          if (m.spot) { const k = 14 / (m.spotSize || 60), p = smooth(0.1, 0.3, rough(U[n] * k + 31, V[n] * k * (m.stretch || 1) + m.seed)) * 0.85; r += (m.spot[0] - r) * p; g += (m.spot[1] - g) * p; b += (m.spot[2] - b) * p; }
          let wet = 0;
          if (m.eye) {
            const e = m.eye, lx = U[n], ly = V[n];
            if (ly < -1 + 2 * e.lid - 0.25 * lx * lx * e.lid || ly > 1 - 2 * e.lower + 0.25 * lx * lx * e.lower) { gloss = 0.3; sss = 0.5; }
            else {
              wet = 1;
              const rimLow = (1 - 2 * e.lower + 0.25 * lx * lx * e.lower) - ly;
              const ax = (lx - e.look[0]) / e.size, ay = (ly - e.look[1]) / e.size, rr = Math.hypot(ax, ay);
              const lidShade = 0.35 + 0.65 * smooth(0, 0.45, ly - (-1 + 2 * e.lid - 0.25 * lx * lx * e.lid)) * (0.5 + 0.5 * smooth(0, 0.1, rimLow));
              r = e.w[0]; g = e.w[1]; b = e.w[2];
              if (rr < 1.04) {
                const turn = Math.atan2(ay, ax), fibre = rough(turn * 40.74, rr * 5) * 0.9 + rough(turn * 81.49, rr * 9 + 70) * 0.5;
                const p = smooth(0.62, 1, rr + fibre * 0.12), s = (0.75 + fibre * 0.75 + smooth(-0.6, 0.9, ay) * 0.9) * (1 - smooth(0.96, 1.04, rr) * 0);
                const q = 1 - smooth(0.97, 1.04, rr);
                r += ((e.i[0] + (e.o[0] - e.i[0]) * p) * s - r) * q;
                g += ((e.i[1] + (e.o[1] - e.i[1]) * p) * s - g) * q;
                b += ((e.i[2] + (e.o[2] - e.i[2]) * p) * s - b) * q;
                const w = e.pupil;
                const hole = e.shape === 'slit' ? Math.hypot(ax / w, ay / 0.9) + Math.abs(ay) * 0.25 : e.shape === 'bar' ? Math.hypot(ax / 0.85, ay / w) : rr / w;
                const dark = 1 - smooth(0.9, 1.06, hole);
                r *= 1 - dark * 0.99; g *= 1 - dark * 0.99; b *= 1 - dark * 0.99;
              }
              r *= lidShade; g *= lidShade; b *= lidShade;
              sss = 0.2;
            }
          }
          const open = 1 - 0.55 * creases[0](i, j, Z[n]) - 0.55 * creases[1](i, j, Z[n]);
          const ao = clamp(open, 0.12, 1), nl = x * L[0] + y * L[1] + f * L[2], lit = 1 - shadow * (1 - S[n]);
          const wrap = 0.25 * sss, diff = Math.max(0, (nl + wrap) / (1 + wrap)) * lit;
          const bleed = sss * smooth(-0.35, 0.1, nl) * (1 - smooth(0.1, 0.6, nl)) * 0.35 * lit;
          const sky = (0.35 + 0.65 * (0.5 - y * 0.5)) * ao;
          const facing = 1 - f, back = Math.max(0, x * R[0] + y * R[1] + f * R[2]);
          const edge = smooth(0.0, 0.55, back) * facing * facing * Math.sqrt(facing) * 1.3 * (0.35 + 0.65 * ao);
          const nh = Math.max(0, (x * L[0] + y * L[1] + f * (L[2] + 1)) / hl);
          const nh2 = nh * nh, nh8 = nh2 * nh2 * nh2 * nh2;
          const spec = gloss ? ((nh > 0.8 ? Math.pow(nh, wet ? 500 : shine) * (wet ? 5 : 0.9) : 0) + nh8 * 0.1) * gloss * lit : 0;
          const mirror = gloss * (0.04 + facing * facing * facing * facing * 0.5) * smooth(0.1, -0.8, y) * ao;
          const body = diff * (0.5 + 0.5 * ao), fillLight = sky * 1.6, shineLight = mirror * 3;
          let vr = r * (k0 * (body + bleed * 1.5) + g0 * fillLight + m.glow) + k0 * spec * 0.5 + g0 * shineLight + e0 * edge * (0.25 + r);
          let vg = g * (k1 * (body + bleed * 0.55) + g1 * fillLight + m.glow) + k1 * spec * 0.5 + g1 * shineLight + e1 * edge * (0.25 + g);
          let vb = b * (k2 * (body + bleed * 0.4) + g2 * fillLight + m.glow) + k2 * spec * 0.5 + g2 * shineLight + e2 * edge * (0.25 + b);
          if (mist) { const p = smooth(fogFrom * scale, fogTo * scale, Z[n]); vr += (mist[0] - vr) * p; vg += (mist[1] - vg) * p; vb += (mist[2] - vb) * p; }
          data[n * 4] = curveOut(vr); data[n * 4 + 1] = curveOut(vg); data[n * 4 + 2] = curveOut(vb);
          data[n * 4 + 3] = A[n] * 255;
        }
        ink.putImageData(image, 0, 0);
        pen.imageSmoothingQuality = 'high';
        pen.drawImage(small, 0, 0, out.width, out.height);
        // Hair: strokes in the light of the skin they grow from, with their own small differences.
        pen.lineCap = 'round';
        for (const { m, ball, at, long, grow } of hairy) {
          const look = skins[m - 1], length = look.fur * grow, next = kit.random(m * 13 + 5);
          const span = ball ? Math.PI * ball[3] * ball[4] : long * at(0.5)[3] * 2.4;
          const count = Math.min(9000, Math.round((span / (length * 1.1)) * (look.dense || 1)));
          const lay = look.lay || [0, 1];
          for (let k = 0; k < count; k += 1) {
            const a = next(), b2 = next(), long2 = length * (0.55 + next() * 0.7), tone = 0.72 + next() * 0.62, sway = (next() - 0.5) * 0.7;
            let px, py, pz, nx, ny, fx, fy;
            if (ball) {
              const s = Math.sqrt(a) * 0.995, q = b2 * 6.2832, lx = Math.cos(q) * s, ly = Math.sin(q) * s, [bx, by, bz, rx, ry, rz, co, si] = ball;
              px = bx + lx * rx * co - ly * ry * si; py = by + lx * rx * si + ly * ry * co; pz = bz + Math.sqrt(1 - s * s) * rz;
              nx = (px - bx) / rx; ny = (py - by) / ry; [fx, fy] = lay;
            } else {
              const c = at(a), d = at(Math.min(1, a + 0.01)), e = at(Math.max(0, a - 0.01)), q = Math.hypot(d[0] - e[0], d[1] - e[1]) || 1, s = Math.sin((b2 - 0.5) * Math.PI);
              fx = (d[0] - e[0]) / q; fy = (d[1] - e[1]) / q; nx = -fy * s; ny = fx * s;
              px = c[0] + nx * c[3]; py = c[1] + ny * c[3]; pz = c[2] + Math.sqrt(1 - s * s) * c[3];
            }
            const i = Math.round((px - nx * 3) * scale), j = Math.round((py - ny * 3) * scale);
            if (i < 0 || j < 0 || i >= W || j >= H) continue;
            const n = j * W + i;
            if (!M[n] || Z[n] > pz * scale + 9 * scale) continue;
            const out2 = nx * nx + ny * ny;
            let vx = fx * (1.1 - out2 * 0.5) + nx * out2 * 0.9 + sway * fy, vy = fy * (1.1 - out2 * 0.5) + ny * out2 * 0.9 - sway * fx;
            const q = Math.hypot(vx, vy) || 1;
            vx = (vx / q) * long2; vy = (vy / q) * long2;
            pen.strokeStyle = 'rgba(' + [0, 1, 2].map((c) => Math.min(255, data[n * 4 + c] * tone) | 0).join() + ',.8)';
            pen.lineWidth = Math.max(0.8, length * 0.06);
            pen.beginPath();
            pen.moveTo(px, py);
            pen.quadraticCurveTo(px + vx * 0.5, py + vy * 0.5, px + vx, py + vy + long2 * 0.12);
            pen.stroke();
          }
        }
        for (let j = y0; j <= y1; j += 1) { M.fill(0, j * W + x0, j * W + x1 + 1); A.fill(0, j * W + x0, j * W + x1 + 1); B.fill(0, j * W + x0, j * W + x1 + 1); }
        skins = []; hairy = []; box = null;
      },
    };
    return api;
  };
})();`;

/** The sculpting part of the kit for a page that calls it, or null for one that does not. */
export function sculptKitScript(html: string): string | null {
  return /\bkit\s*\.\s*sculpt\b/.test(html) ? SCULPT_KIT_SCRIPT : null;
}
