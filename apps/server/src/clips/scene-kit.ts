/**
 * What makes footage look filmed rather than drawn, ready for a page to use: a camera that moves
 * through layers, eased and staggered motion, letters that arrive one by one, and a finish of
 * grain, vignette and tone. Every page would otherwise write these anew within its 24 KB.
 *
 * Plain JavaScript text: it runs in Chrome before the page's own scripts, not here. It draws from
 * the time it is given and from its own random numbers, so the same page gives the same file.
 */
const SCENE_KIT_SCRIPT = `(() => {
  'use strict';
  const clamp = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v));
  const lerp = (a, b, p) => a + (b - a) * p;
  const ease = {
    linear: (p) => p,
    in: (p) => p * p * p,
    out: (p) => 1 - Math.pow(1 - p, 4),
    inOut: (p) => (p < 0.5 ? 8 * p * p * p * p : 1 - Math.pow(-2 * p + 2, 4) / 2),
    expo: (p) => (p >= 1 ? 1 : 1 - Math.pow(2, -10 * p)),
    back: (p) => 1 + 2.2 * Math.pow(p - 1, 3) + 1.2 * Math.pow(p - 1, 2),
    sine: (p) => 0.5 - Math.cos(Math.PI * p) / 2,
  };
  const curve = (name) => (typeof name === 'function' ? name : ease[name] || ease.out);
  const on = (t, at, seconds = 0.8, how = 'out') => curve(how)(clamp((t - at) / Math.max(1e-6, seconds)));
  const random = (seed) => {
    let state = (seed * 2654435761) | 0;
    return () => {
      state = (state + 0x6d2b79f5) | 0;
      let v = Math.imul(state ^ (state >>> 15), 1 | state);
      v = (v + Math.imul(v ^ (v >>> 7), 61 | v)) ^ v;
      return ((v ^ (v >>> 14)) >>> 0) / 4294967296;
    };
  };
  const spot = (n) => {
    const v = Math.sin(n * 127.1) * 43758.5453;
    return (v - Math.floor(v)) * 2 - 1;
  };
  const wander = (x) => {
    const i = Math.floor(x);
    const f = x - i;
    return lerp(spot(i), spot(i + 1), f * f * (3 - 2 * f));
  };
  const drift = (t, seed = 1, speed = 0.4) =>
    wander(t * speed + seed * 57.3) * 0.7 + wander(t * speed * 2.1 + seed * 91.7) * 0.3;

  const find = (target) => (typeof target === 'string' ? document.querySelector(target) : target);
  const layer = (css, tag = 'div') => {
    const el = document.createElement(tag);
    el.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;pointer-events:none;' + css;
    return el;
  };

  const camera = (t, keys, { handheld = 0, aperture = 0 } = {}) => {
    const at = (name, fallback) => {
      const set = keys.filter((key) => key[name] !== undefined);
      if (!set.length) return fallback;
      const next = set.findIndex((key) => key.at > t);
      if (next === 0) return set[0][name];
      if (next < 0) return set[set.length - 1][name];
      const [a, b] = [set[next - 1], set[next]];
      return lerp(a[name], b[name], curve(b.ease || 'sine')((t - a.at) / (b.at - a.at)));
    };
    const x = at('x', 0) + drift(t, 3, 0.5) * handheld;
    const y = at('y', 0) + drift(t, 7, 0.45) * handheld;
    const zoom = at('zoom', 1);
    // Turning the picture about doubles the time to draw it, so only a key asks for it.
    const roll = at('roll', 0);
    const focus = at('focus', 1);
    for (const el of document.querySelectorAll('[data-depth]')) {
      const depth = Number(el.dataset.depth) || 0;
      el.style.willChange = 'transform';
      el.style.transformBox = 'view-box';
      el.style.transformOrigin = '50% 50%';
      const turn = roll ? \`rotate(\${roll * Math.min(1, depth)}deg) \` : '';
      el.style.transform = \`\${turn}scale(\${Math.pow(zoom, depth)}) translate(\${-x * depth}px, \${-y * depth}px)\`;
      if (aperture) {
        const blur = Math.abs(depth - focus) * aperture;
        el.style.filter = blur > 0.4 ? \`blur(\${blur.toFixed(2)}px)\` : 'none';
      }
    }
  };

  const split = new WeakMap();
  const pieces = (el, by) => {
    if (split.has(el)) return split.get(el);
    const words = [];
    const letters = [];
    // Only Latin is cut into letters: Khmer marks belong to the letter before them.
    const whole = by !== 'letter' || /[\\u1780-\\u17ff]/.test(el.textContent);
    const walk = (node) => {
      for (const child of [...node.childNodes]) {
        if (child.nodeType === 1) walk(child);
        if (child.nodeType !== 3) continue;
        const parts = child.textContent.split(/(\\s+)/).map((part) => {
          if (!part.trim()) return part;
          const mask = document.createElement('span');
          mask.style.cssText = 'display:inline-block;white-space:pre;vertical-align:baseline';
          const units = whole ? [part] : Array.from(part);
          for (const unit of units) {
            const piece = document.createElement('span');
            piece.style.cssText = 'display:inline-block;white-space:pre';
            piece.textContent = unit;
            mask.append(piece);
            letters.push(piece);
          }
          words.push(mask);
          return mask;
        });
        child.replaceWith(...parts);
      }
    };
    walk(el);
    const result = { words, letters };
    split.set(el, result);
    return result;
  };
  const type = (target, t, options = {}) => {
    const { at = 0, by = 'word', from = 'mask', stagger = by === 'letter' ? 0.03 : 0.09 } = options;
    const { seconds = 0.9, how = 'expo', out } = options;
    const el = find(target);
    const { words, letters } = pieces(el, by);
    if (from === 'mask') {
      // Room for descenders and accents, taken back so that the lines stay where they are.
      for (const word of words) word.style.clipPath = 'inset(-0.12em -0.2em -0.22em -0.2em)';
    }
    letters.forEach((piece, i) => {
      const p = on(t, at + i * stagger, seconds, how);
      const gone = out === undefined ? 0 : on(t, out + i * stagger * 0.4, 0.45, 'in');
      const rise = (1 - p) * 118 - gone * 118;
      const { style } = piece;
      if (from === 'mask') style.transform = \`translateY(\${rise}%)\`;
      else {
        style.opacity = String(p * (1 - gone));
        if (from === 'blur') style.filter = p < 1 || gone ? \`blur(\${(1 - p + gone) * 0.28}em)\` : 'none';
        if (from === 'rise') style.transform = \`translateY(\${(1 - p) * 0.5 - gone * 0.3}em)\`;
        if (from === 'blur') style.transform = \`scale(\${1 + (1 - p) * 0.12})\`;
      }
    });
  };

  const dust = ({ into = document.body, count = 46, color = '255,240,214', size = 3, speed = 14, seed = 5, opacity = 0.55 } = {}) => {
    const canvas = layer('mix-blend-mode:screen', 'canvas');
    const [w, h] = [innerWidth, innerHeight];
    canvas.width = w;
    canvas.height = h;
    find(into).append(canvas);
    const pen = canvas.getContext('2d');
    const next = random(seed);
    const specks = Array.from({ length: count }, (_, i) => ({
      x: next() * w, y: next() * h, near: Math.pow(next(), 3), i, turn: next() * 6.28,
    }));
    const wrap = (v, max) => ((v % max) + max) % max;
    return (t) => {
      pen.clearRect(0, 0, w, h);
      for (const { x, y, near, i, turn } of specks) {
        const r = size * (0.5 + near * 9);
        const px = wrap(x + drift(t, i + 20, 0.25) * 70 * (0.4 + near), w + 80) - 40;
        const py = wrap(y - t * speed * (0.4 + near * 2.4), h + 80) - 40;
        const glow = opacity * (1 - near * 0.78) * (0.55 + 0.45 * Math.sin(t * 1.3 + turn));
        const fill = pen.createRadialGradient(px, py, 0, px, py, r);
        fill.addColorStop(0, \`rgba(\${color},\${glow})\`);
        fill.addColorStop(near > 0.25 ? 0.72 : 0.2, \`rgba(\${color},\${glow * 0.7})\`);
        fill.addColorStop(1, \`rgba(\${color},0)\`);
        pen.fillStyle = fill;
        pen.fillRect(px - r, py - r, r * 2, r * 2);
      }
    };
  };

  // Filters are slow to draw. A layer that does not change inside is painted once, and only moved.
  const baking = [];
  const bake = (target, { scale = 1.3 } = {}) => {
    const svgs = typeof target === 'string' ? [...document.querySelectorAll(target)] : [target];
    for (const svg of svgs) {
      const [w, h] = [svg.clientWidth || innerWidth, svg.clientHeight || innerHeight];
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(w * scale);
      canvas.height = Math.round(h * scale);
      for (const { name, value } of svg.attributes) {
        if (name === 'id' || name === 'class' || name === 'style' || name.startsWith('data-')) {
          canvas.setAttribute(name, value);
        }
      }
      const copy = svg.cloneNode(true);
      copy.removeAttribute('class');
      copy.removeAttribute('style');
      copy.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
      copy.setAttribute('width', canvas.width);
      copy.setAttribute('height', canvas.height);
      if (!copy.hasAttribute('viewBox')) copy.setAttribute('viewBox', \`0 0 \${w} \${h}\`);
      const image = new Image();
      image.src =
        'data:image/svg+xml;charset=utf-8,' +
        encodeURIComponent(new XMLSerializer().serializeToString(copy));
      svg.replaceWith(canvas);
      baking.push(
        image.decode().then(
          () => canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height),
          () => console.error('kit.bake could not draw a layer; is its SVG well formed?'),
        ),
      );
    }
  };

  const finish = ({ grain = 0.04, vignette = 0.45, shadows = '#05070c', highlights = '#fff6e8' } = {}) => {
    const top = 'z-index:2147483000;';
    if (shadows) document.body.append(layer(top + 'mix-blend-mode:lighten;background:' + shadows));
    if (highlights) document.body.append(layer(top + 'mix-blend-mode:multiply;background:' + highlights));
    if (vignette) {
      document.body.append(
        layer(top + \`background:radial-gradient(ellipse 78% 74% at 50% 46%,transparent 42%,rgba(0,0,0,\${vignette * 0.45}) 78%,rgba(0,0,0,\${vignette}) 112%)\`),
      );
    }
    if (!grain) return () => undefined;
    // Also keeps dark gradients from breaking into bands when the film is encoded. Fine grain that
    // is new in every frame would make the file many times larger, so it is coarse and held.
    const side = 384;
    const tile = document.createElement('canvas');
    tile.width = tile.height = side;
    const pen = tile.getContext('2d');
    const pixels = pen.createImageData(side, side);
    const next = random(77);
    for (let i = 0; i < pixels.data.length; i += 4) {
      const v = next() + next() - 1;
      pixels.data.fill(v > 0 ? 255 : 0, i, i + 3);
      pixels.data[i + 3] = Math.abs(v) * grain * 255;
    }
    pen.putImageData(pixels, 0, 0);
    const film = layer(top + \`background:url(\${tile.toDataURL()}) 0 0/\${side * 1.75}px\`);
    document.body.append(film);
    return (t) => {
      const step = Math.floor(t * 10 + 1e-6);
      film.style.backgroundPosition = \`\${Math.round(spot(step + 1) * side)}px \${Math.round(spot(step + 900) * side)}px\`;
    };
  };

  window.kit = {
    clamp, lerp, ease, on, drift, random, camera, type, dust, bake, finish,
    scene: (draw, look) => {
      const film = look === false ? () => undefined : finish(look);
      window.seek = async (t) => {
        if (baking.length) await Promise.all(baking.splice(0));
        draw(t);
        film(t);
      };
    },
  };
})()`;

/** The kit for a page that calls it (`kit.scene`, `kit.camera`…), or null for one that does not. */
export function sceneKitScript(html: string): string | null {
  return /\bkit\s*\.\s*[a-z]/.test(html) ? SCENE_KIT_SCRIPT : null;
}
