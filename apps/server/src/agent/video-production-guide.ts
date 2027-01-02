export const VIDEO_PRESET_IDS = [
  'chaotic_vlog',
  'logo_reveal',
  'walkthrough',
  'science_concept',
  'product_showcase',
  'montage',
] as const;

export type VideoPresetId = (typeof VIDEO_PRESET_IDS)[number];

export const PRODUCTION_GUIDE_TOPICS = [
  'workflow',
  'story',
  'storyboard',
  'look',
  'ink',
  'sculpt',
  'svg_scene',
  'voice_timing',
  'qa',
  ...VIDEO_PRESET_IDS,
] as const;

export type ProductionGuideTopic = (typeof PRODUCTION_GUIDE_TOPICS)[number];

/**
 * Compact creation playbook (~750 tokens) auto-injected when an agent starts a turn
 * on an empty timeline. Kept short so it guides execution without bloating context.
 */
export const COMPACT_CREATION_PLAYBOOK = `[Kator Video Production Playbook]
Direct first: a short prompt is a topic, not a brief. What the user asked for always wins.
1. Setup: call get_project_summary and get_capabilities. Install a missing Local AI package you need with install_local_model first, in chat (clip-browser for make_clip, kokoro-82m for English voice, voxpocket-v6.3 for Khmer). setStage unless the user chose a shape.
2. Story, before any tool draws or speaks: read get_production_guide topic "story" and write the one-sentence story, then the script; edit it by its checklist. Then read "storyboard" and sketch every shot on one board with make_clip previewAt; fix the order and the weakest shot there, where it costs seconds.
3. Look: read "look", "svg_scene" (the kit) and "ink" ("sculpt" instead of "ink" for 3D). One palette with its light source, whose ground changes colour at the turn; one type pairing.
4. Voice first (when narrated): hook in the first 2 seconds, ~2.2 words/s, all lines in one make_speech call. Size scenes from the returned sourceOutTicks, >=0.25s between lines.
5. Style: 2D illustration drawn with kit.ink (topic "ink") unless the user asks for 3D, in words such as "3D", "CGI", "Pixar style", "clay" or "realistic render". Only then sculpt subjects with kit.sculpt (topic "sculpt"). Never switch to 3D on your own or mix the two in one film; you may offer 3D in your closing reply. Use the user's own media when there is some.
6. Shots, not clip art: crop in, light from one side, layer foreground, subject and background, and move a camera through them with the built-in kit (kit.scene, kit.camera, kit.bake). Never a whole mascot centred on a gradient, bobbing. Check every scene with make_clip previewAt (~2s, nothing saved); if a frame could pass for a template or an icon, redo it before rendering.
7. Two layers: mark the subject of each shot with layer "subject" (topic "svg_scene"). make_clip then returns mediaId (background) and subjectMediaId (the subject alone, see-through): insert both at the same time, the background on v1 and the subject on a video track above, so that the user can change one. Leave a shot whole only when its subject fills the frame, such as a macro.
   Time: default to 20–25s in 5–6 shots of uneven length. A frame takes up to ~0.7s in two layers, ~0.5s whole, ~1s or more when sculpted: sculpt at most 8s in all, preview freely and re-render at most 1 clip. Order a clip once its preview is right, write the next shot while it draws, collect all by jobId last. Obey \`time\` in results.
8. Transition-tail rule: most cuts are hard cuts. For a transition of T seconds render the outgoing clip (beat + T) seconds long, still moving, and insert it with sourceOut = beat.
9. Assembly: as soon as the last clip is made, stage footage and narration (setClipAudio duckOthers: 50) with propose_revision, mode: "replace", so that a turn cut short still leaves a film; then sounds, titles, setCaptions (always with narration) and transitions (mode: "add"). Titles are native free_text in the chosen pairing, on 2–4 key shots only, placed where that shot leaves room, never in the same spot every time and never repeating the caption.
10. QA: get_edit_frames on the hook, each shot and each transition; fix lint and anything weak. The picture has no holes: each scene lasts until the next one starts (TIMELINE_GAP). Pauses in narration, titles or sounds are normal. Call listen_to_edit if available, otherwise say you did not listen. Call export_sequence last only if the user asked for an MP4.
More: get_production_guide({ topic }) has voice timing, QA and presets.`;

/** Compact preset-specific overrides appended automatically when a preset is detected. */
const PRESET_ADDENDA: Record<VideoPresetId, string> = {
  chaotic_vlog: `[Preset Workflow: Chaotic Vlog (9:16)]
- Pacing: high-energy 1.5–3.0s jump cuts (hard cuts > dissolves; reserve 0.25s zoom/whip transitions for major topic shifts only).
- Visuals: prioritize user footage if attached (use find_shots + detect_silences to trim dead air tightly); punch in slightly (1.08–1.18x zoom) on alternating cuts for classic vlog rhythm.
- Text & SFX: bold, snappy location/reaction callouts (free_text, short 1–3 word hits) + energetic captions (amber_pill or glow_hook) + crisp pop/whoosh SFX from list_sound_effects on key beats.`,

  logo_reveal: `[Preset Workflow: Logo Reveal (16:9)]
- Skip narration unless explicitly asked; let motion and a single clean SFX sting (chime/whoosh/riser from list_sound_effects) carry the 6–8s arc.
- Structure: 1 hero animated SVG clip via make_clip (previewAt: [0.3, 2.0, 4.5, 5.8] first!) with a crisp 0.8s geometric/mark entrance, a smooth diagonal light sweep around 2.0–3.2s, and a calm 2s hold.
- Typography: keep the brand name/tagline as editable native free_text layered over clean negative space (or a crisp reveal synced to the light sweep), never baked into the HTML unless asked.`,

  walkthrough: `[Preset Workflow: Walkthrough (16:9)]
- Structure: calm 4–6 chapter flow (6–9s per beat) driven by steady narration (make_speech first, >=0.35s pauses between chapters).
- Transitions: smooth 0.5s cross-dissolves between chapters — always render outgoing make_clip beats at (beat + 0.5s) and insert with sourceOut = beat so narration never shifts.
- Typography: clean lower-third chapter labels (free_text, left-aligned, y: 80–84%, subtle card shape behind via makeGroup if needed) + understated captions only when requested.`,

  science_concept: `[Preset Workflow: Science Concept (16:9)]
- Voice-first diagram pipeline: generate all narration lines first in one make_speech call; size each visual beat strictly from sourceOutTicks.
- Visuals: 5–6 cohesive animated inline SVG diagrams via make_clip sharing one palette and kit.scene look (a ground that suits the subject, 1 bright data accent, clean Bezier paths, stroke-dashoffset reveals, motion alive through transition tails). Mix macro, cutaway and wide views; plain diagram layers draw fast, so keep textured camera moves for 1–2 beats. Preview every scene with previewAt.
- Hierarchy: use native free_text for key numbers, formulas, or short contrast labels (never repeat the full caption sentence).`,

  product_showcase: `[Preset Workflow: Product Showcase (1:1)]
- Structure: tight 20s 5-beat arc — 2.5s hero hook, 3 crisp feature beats (~4.5s each), and 3.5s closing CTA card.
- Visuals: showcase attached product photos/clips with clean framing/subtle zoom motion, or build sleek geometric product/feature backdrops via make_clip (previewAt first). Keep 1:1 center balance with generous breathing room.
- Typography & cuts: bold high-contrast feature headlines (2–4 words max) + crisp 0.25–0.35s cuts/wipes + subtle click/whoosh SFX. Narration is optional unless asked.`,

  montage: `[Preset Workflow: Montage (9:16)]
- Beat-first editing: if music/audio is attached, run find_beats first and align every cut to strong beats (1.5–3.0s per shot); otherwise build a rhythmic 2.0–2.5s cadence with subtle ambient/SFX accents.
- Visuals: prioritize user photos/video clips (find_shots + get_contact_sheet to pick the strongest moments) with consistent warm framing and gentle Ken Burns zoom keyframes; fill any gaps with cohesive animated SVG transitions/cards.
- Minimal text: use one clean opening title card (and optional closing line) — skip full captions and narration unless the user asked for them.`,
};

const PRESET_PATTERNS: readonly { readonly id: VideoPresetId; readonly pattern: RegExp }[] = [
  {
    id: 'chaotic_vlog',
    pattern: /\b(chaotic\s+vlog|fast[- ]paced\s+vlog|punchy\s+jump\s+cuts)\b/i,
  },
  { id: 'logo_reveal', pattern: /\b(logo\s+reveal|brand\s+intro|kinetic\s+logo)\b/i },
  {
    id: 'walkthrough',
    pattern: /\b(walkthrough|product\s+tour|step[- ]by[- ]step\s+guide|calm\s+.*\s+chapter)\b/i,
  },
  {
    id: 'science_concept',
    pattern:
      /\b(science\s+concept|animated\s+diagrams?|explain\s+(a|the|how)\s+.*\b(science|physics|biology|chemistry|concept|works?))\b/i,
  },
  {
    id: 'product_showcase',
    pattern:
      /\b(product\s+showcase|highlight(?:ing)?\s+three\s+key\s+features|feature\s+showcase|product\s+launch)\b/i,
  },
  { id: 'montage', pattern: /\b(montage|beat[- ]synced\s+cuts|travel\s+reel|highlight\s+reel)\b/i },
];

/** Detects whether a creation prompt matches one of Kator's built-in video presets. */
export function detectPresetFromPrompt(prompt: string): VideoPresetId | null {
  for (const { id, pattern } of PRESET_PATTERNS) {
    if (pattern.test(prompt)) return id;
  }
  return null;
}

/** Builds the auto-injected creation playbook, appending a tailored preset workflow when matched. */
export function buildCreationPlaybook(prompt: string): string {
  const preset = detectPresetFromPrompt(prompt);
  return preset
    ? `${COMPACT_CREATION_PLAYBOOK}\n\n${PRESET_ADDENDA[preset]}`
    : COMPACT_CREATION_PLAYBOOK;
}

/** All shots of a film as rough shapes, drawn by the tests so that it keeps working. */
export const BOARD_EXAMPLE = `<!doctype html><meta charset="utf-8"><style>html,body{margin:0;height:100%;overflow:hidden}</style><body><script>
const p = kit.ink(), W = innerWidth, H = innerHeight;
const C = { dark: '#0d1638', sea: '#21407c', mist: '#4f86b4', hot: '#ff6b4a', wine: '#8e2350', cream: '#ffe2ae' };
const box = (x, y, w, h, fill) => p.shape(\`M\${x * W} \${y * H}h\${w * W}v\${h * H}h\${-w * W}Z\`, { fill });
const dot = (x, y, r, fill) => p.oval(x * W, y * H, r * W, r * W, { fill });                // all in parts of the stage
const limb = (pts, r, fill) => p.limb(pts.map(([x, y]) => [x * W, y * H]), r.map(n => n * W), { fill });
const type = (x, y, w, h = .035) => box(x, y, w, h, C.cream);                               // a bar where a title goes
const octopus = (x, y, s, spread, drop) => {
  for (let i = -3; i <= 3; i++) limb([[x, y], [x + i * s * spread * .6, y + s * .5], [x + i * s * spread, y + s * drop]], [s * .2, s * .13, s * .03], C.hot);
  p.oval(x * W, (y - s * .25) * H, s * .5 * W, s * .72 * W, { fill: C.hot });
};
const shots = [
  () => { box(0, 0, 1, 1, C.dark); dot(.72, .42, .62, C.hot); dot(.72, .42, .2, C.wine); type(.08, .8, .5); },                                  // 1 macro: a heart, mid beat, cut by the frame
  () => { box(0, 0, 1, 1, C.wine); dot(.2, .3, .09, C.hot); dot(.8, .3, .09, C.hot); dot(.5, .55, .24, C.hot); },                               // 2 three hearts, formal, still
  () => { box(0, 0, 1, 1, C.sea); octopus(.56, .42, .46, .24, 1.3); dot(.56, .34, .1, C.cream); },                                              // 3 medium: it shoots upward, arms trailing
  () => { box(0, 0, 1, 1, C.dark); octopus(.66, .66, 1, .3, 1); box(0, 0, 1, 1, '#0d1638c8'); dot(.66, .5, .2, C.wine); type(.08, .1, .4); },       // 4 close, the same heart: its light is out
  () => { box(0, 0, 1, 1, C.sea); box(0, .9, 1, .1, C.dark); octopus(.3, .62, .2, .34, .5); },                                                  // 5 wide: small and low, it sinks
  () => { box(0, 0, 1, 1, C.mist); dot(.7, .24, .2, C.cream); box(0, .8, 1, .2, C.dark); octopus(.24, .755, .07, .5, .62); },                   // 6 very wide: tiny, walking under a huge moon
];
kit.scene(t => { p.clear(); shots[Math.min(shots.length - 1, Math.floor(t))](); }, false);
</script>`;

/** A flat illustrated shot, drawn by the tests so that it keeps working. */
export const INK_EXAMPLE = `<!doctype html><meta charset="utf-8"><style>html,body{margin:0;height:100%;overflow:hidden;background:#101c44}</style><body><script>
const p = kit.ink({ light: [.5, -.85] });                       // background
const q = kit.ink({ light: [.5, -.85], layer: 'subject' });     // the whale and what is in front of it: a clip of its own
const C = { night: '#101c44', sea: '#21407c', mist: '#3f74a8', moon: '#ffe2ae', warm: '#ffb36b', pale: '#8fc1c9', skin: '#15204f', dark: '#0a1130', rose: '#e8677a', belly: '#ffd9b8' };
const wave = (t, y, high, speed, style) => {                    // one band of water, wider than the stage
  const top = Array.from({ length: 12 }, (_, i) => [-250 + i * 145, y + Math.sin(i * 1.1 + t * speed) * high]);
  q.blob([...top, [1400, y + 900], [-300, y + 900]], style);
};
kit.scene(t => {
  p.clear(); q.clear();
  const z = kit.ease.sine(t / 5), up = Math.sin(t * .9) * 26;
  p.group({ scale: 1 + .03 * z }, () => {                       // far: light
    p.blob([[-200, -200], [1300, -200], [1300, 2100], [-200, 2100]], { fill: C.mist, shadow: C.sea, amount: .9, from: [0, 1] });
    p.oval(640, 700, 560, 560, { fill: C.pale, shadow: C.mist, amount: .9, from: [0, -1] });
    p.oval(640, 700, 400, 400, { fill: C.moon, shadow: C.warm, amount: .8 });
  });
  q.group({ scale: 1 + .08 * z, y: up, turn: Math.sin(t * .9 + .8) * 3 }, () => { // middle: the whale leaves the water
    const at = q.limb([[430, 1900], [350, 1560], [380, 1180], [520, 850], [690, 640]], [150, 235, 255, 205, 70], {
      fill: C.skin, shadow: C.dark, amount: .4, glow: C.mist, glowAmount: .28,
      inside: () => {                                           // clipped to the body: belly and its folds
        q.limb([[640, 1900], [590, 1560], [610, 1200], [690, 920], [760, 690]], [120, 175, 165, 110, 20], { fill: C.belly, shadow: C.rose, amount: .9, from: [1, -.3] });
        for (let i = 0; i < 6; i++) q.line([[500 + i * 46, 1800], [470 + i * 44, 1500], [505 + i * 40, 1200], [620 + i * 26, 900]], 5, C.rose);
      },
    });
    const e = at(.72);
    q.oval(e.x - 10, e.y + 20, 24, 26, { fill: C.belly }); q.oval(e.x - 6, e.y + 20, 15, 18, { fill: C.dark }); q.oval(e.x, e.y + 13, 5, 5, { fill: C.belly });
    q.limb([[300, 1230], [150, 1270 + up], [10, 1400 + up * 2.4]], [74, 66, 14], { fill: C.skin, shadow: C.dark, amount: .6, glow: C.mist });
  });
  q.group({ scale: 1 + .13 * z }, () => {                       // near: water in front of the body
    wave(t, 1440, 34, 1.1, { fill: C.pale, shadow: C.sea, amount: .5, from: [0, -1] });
    wave(t + 2, 1590, 42, 1.4, { fill: C.sea, shadow: C.night, amount: .6, from: [0, -1] });
  });
  q.group({ scale: 1 + .24 * z }, () => wave(t + 5, 1770, 30, 1.8, { fill: C.dark }));
}, { shadows: '#0a1028', highlights: '#fffaf0', vignette: .2, grain: .035 });
</script>`;

/** A sculpted shot, drawn by the tests so that it keeps working. */
export const SCULPT_EXAMPLE = `<!doctype html><meta charset="utf-8"><style>html,body{margin:0;height:100%;overflow:hidden;background:radial-gradient(ellipse 90% 60% at 30% 8%,#3fb5ae,#12667a 30%,#06293c 58%,#020b14 88%)}</style><body><script>
const s = kit.sculpt({ light: [-.5,-.8,.5], key: '#fff0d8', fill: '#1c6478', rim: '#7cf3ff', fog: '#0a4658' });
const dust = kit.dust({ color: '190,240,235', count: 40, opacity: .4 });
const skin = { color: '#cf4a2c', under: '#eeb192', spots: '#7d1a1c', bump: .8, grain: 40, gloss: .5, sss: .8 };
const cup = { color: '#f3c6ad', gloss: .5 }, hole = { color: '#a8503f', gloss: .3 };
kit.scene(t => {
  s.view({ yaw: kit.lerp(24, -16, kit.ease.sine(t / 5)), zoom: 1.05 + t * .03, lens: 1700 });
  const path = []; let x = -120, y = 700, turn = .15;           // one arm, curling tighter to its tip
  for (let k = 0; k < 16; k++) {
    path.push([x, y, Math.sin(k * .5 + t) * 50 + k * 8]);
    turn += .02 + k * .034 + .07 * Math.sin(t * 1.3 - k * .5);  // the wave runs down the arm
    x += Math.cos(turn) * (150 - k * 5); y += Math.sin(turn) * (150 - k * 5);
  }
  const at = s.limb(path, [190, 160, 125, 90, 58, 30, 10], skin);
  for (let u = .04; u < .97;) {                                 // two rows of suckers on the inside
    const [px, py, pz, r] = at(u), q = at(u + .01), l = Math.hypot(q[0] - px, q[1] - py), nx = (py - q[1]) / l, ny = (q[0] - px) / l;
    for (const [out, near] of [[.86, .34], [.42, .8]]) {
      s.ball(px + nx * r * out, py + ny * r * out, pz + r * near, r * .27, cup);
      s.ball(px + nx * r * out * 1.06, py + ny * r * out * 1.06, pz + r * (near + .15), r * .16, hole);
    }
    u += Math.max(.008, r * .00036);
  }
  s.show(); dust(t);
}, { shadows: '#03101a', highlights: '#fff6e8', vignette: .6 });
</script>`;

/** A whole page in the intended style, drawn by the tests so that it keeps working. */
export const SCENE_EXAMPLE = `<!doctype html><meta charset="utf-8"><style>
html,body{margin:0;height:100%;overflow:hidden;background:#0b0406}
svg,canvas{position:fixed}.l{left:-12%;top:-12%;width:124%;height:124%}</style>
<svg class="l still" data-depth=".3" viewBox="0 0 1080 1920" preserveAspectRatio="xMidYMid slice"><defs>
<linearGradient id="sky" x2="0" y2="1"><stop stop-color="#2a1420"/><stop offset=".5" stop-color="#a5482a"/><stop offset=".75" stop-color="#ffc978"/><stop offset="1" stop-color="#5a2416"/></linearGradient>
<radialGradient id="sun"><stop stop-color="#fff6d8"/><stop offset=".25" stop-color="#ffdc94"/><stop offset="1" stop-color="#ff9a3c" stop-opacity="0"/></radialGradient></defs>
<path fill="url(#sky)" d="M0 0H1080V1920H0Z"/><circle cx="700" cy="1180" r="560" fill="url(#sun)"/></svg>
<svg class="l still" data-depth="1" viewBox="0 0 1080 1920" preserveAspectRatio="xMidYMid slice"><defs>
<filter id="rock" x="0" y="0" width="1" height="1"><feTurbulence type="fractalNoise" baseFrequency=".012 .02" numOctaves="4" seed="3"/>
<feDiffuseLighting surfaceScale="16" lighting-color="#c8603a"><feDistantLight azimuth="290" elevation="24"/></feDiffuseLighting><feComposite in2="SourceAlpha" operator="in"/></filter>
<linearGradient id="fall" x2="0" y2="1"><stop stop-color="#0b0406" stop-opacity=".2"/><stop offset=".6" stop-color="#0b0406"/></linearGradient>
<filter id="rim"><feGaussianBlur stdDeviation="7"/></filter></defs>
<path id="hill" filter="url(#rock)" d="M0 1500C260 1330 420 1290 560 1340 760 1410 900 1290 1080 1230V1920H0Z"/>
<path fill="url(#fall)" d="M0 1500C260 1330 420 1290 560 1340 760 1410 900 1290 1080 1230V1920H0Z"/>
<path fill="none" stroke="#ffd08a" stroke-width="9" filter="url(#rim)" d="M0 1500C260 1330 420 1290 560 1340 760 1410 900 1290 1080 1230"/></svg>
<script>
const dust = kit.dust({ color: '255,220,160', count: 40 });
kit.bake('.still');
kit.scene(t => {
  kit.camera(t, [{ at: 0, zoom: 1.22, y: 60 }, { at: 5, zoom: 1, y: 0, ease: 'out' }], { handheld: 7 });
  dust(t);
}, { shadows: '#0b0406', highlights: '#fff0da', vignette: .5 });
</script>`;

const GUIDE_SECTIONS: Record<ProductionGuideTopic, string> = {
  workflow: `# Kator Video Production Workflow

1. **Audit & Setup**
   - Call \`get_project_summary\` and \`get_capabilities\`.
   - If \`clip-browser\` (for \`make_clip\`) or required TTS (\`kokoro-82m\`, \`voxpocket-v6.3\`) is missing and downloadable, call \`install_local_model\` first (asks user once, or runs automatically in Full access).
   - Call \`setStage\` if the user did not lock an aspect ratio (1080×1920 for vertical reels, 1920×1080 for widescreen, 1080×1080 for square).

2. **Story, then board (before anything is drawn or spoken)**
   - Topic \`story\`: the story in one sentence with a "but" and a "so", the script, the editing checklist.
   - Topic \`storyboard\`: three picture ideas a line, one row per shot, then all shots as rough shapes on one sheet (\`make_clip\` with \`previewAt\`). Fix order and the weakest shot there.
   - Topics \`look\`, \`svg_scene\` and \`ink\` (\`sculpt\` only for 3D): one palette with its light source, one type pairing.
   - Keep it to yourself or give the user the one-sentence story; do not stop to ask for approval of it.
3. **Voice, then shots**
   - Generate all narration lines together in one \`make_speech\` call. Treat returned \`sourceOutTicks\` as the exact timing spine.
   - Default to **20–35s in 5–7 shots**. Drawing a layered 1080p scene takes up to ~0.4s per frame, so 30s is about 6 minutes of a 30-minute turn. For a longer film, make some beats plain type or simple layers, which draw several times faster.
   - Preview every scene with \`previewAt\` first (~2s, no video saved). Order its clip as soon as the preview is right: Kator draws in the background and answers with a \`jobId\`. Write the next shot meanwhile, never wait between shots, and collect every clip with its \`jobId\` after the last one is ordered. Re-render at most 2 finished clips.
   - Paste the same palette variables and \`kit.scene\` look into every page, so the shots belong to one film.

4. **Two-Pass Assembly**
   - **Pass 1 (\`propose_revision\`, \`mode: "replace"\`):** stage \`setStage\`, visual tracks (\`V1\`/\`V2\`), and narration track (\`A1\`, each clip with \`setClipAudio\`: \`volume: 100, duckOthers: 50\`). Do it as soon as the last clip is made, so that a turn cut short still leaves a film.
   - **Pass 2 (\`propose_revision\`, \`mode: "add"\`):** add subtle SFX/ambient bed (\`A2\`), native \`free_text\` titles (one pairing, high contrast, non-redundant with captions), \`setCaptions\` with every narrated line (many people watch without sound; leave them out only when the user or the preset wants none), and \`setTransition\`.

5. **Visual & Audio QA**
   - Call \`get_edit_frames\` across hero (+0.4s), mid-scene, and cut/transition timestamps.
   - Fix any \`lintEdit\` warnings (\`TITLE_CAPTION_OVERLAP\`, \`TITLE_OVER_SUBJECT\`, \`TITLES_IN_ONE_PLACE\`, \`TEXT_OUTSIDE_SAFE_ZONE\`, \`TITLE_TOO_BRIEF\`, \`MIXED_FONT_FAMILIES\`, \`SPEECH_CUT_OFF\`, \`SPEECH_OVERLAPS\`, \`NARRATION_WITHOUT_CAPTIONS\`).
   - Call \`listen_to_edit\` when available; otherwise verify via lint and \`make_speech\` results and note that audio was not listened to.
   - Call \`export_sequence\` last only if the user explicitly asked for an exported file.`,

  story: `# Story and Script

## 1. Find the story
A topic ("octopuses") is not a story. List five true things about it, then pick the one that is strange, can be **seen**, and changes how the viewer looks at the subject. Skip the one everybody would think of first.
- Write it in one sentence with a **but** and a **so**: "An octopus has three hearts, **but** the main one stops when it swims, **so** it walks." No but, no story: choose again. A process in order ("it grows, it is picked, it is roasted, you drink it") is not a story either, however surprising its first line: the turn must come late and change what the first line or picture meant.
- Check every number and every "only", "never", "all": which one, how many, when? Leave out what you are not sure of. In your closing reply name the facts the film stands on, so that the user can check them.
- A film for a product, event or person uses only what the user gave you. Ask for nothing, invent nothing: no prices, quotes, results or reviews.

## 2. Choose a shape
- **Reversal** (facts, nature, history): what seems true → the strange fact → why → now the first picture means something else.
- **Question** (mystery, how things work): a strange picture → two clues → the answer, late.
- **One day, one life** (people, places, animals): someone wants something, it is hard, it costs something.
- **Before and after** (products, apps): one annoying moment, shown → the one thing that changes it → the same moment again. Features only as actions.
- **Climb** (numbers, scale, records): each step larger than the last, then a sudden quiet one.

## 3. Beats for 30 seconds (scale for other lengths)
| s | beat | job |
| --- | --- | --- |
| 0–3 | hook | the strangest true thing, stated flat |
| 3–8 | ground | what must be known for it to make sense, no more |
| 8–17 | tighten | each line raises the cost or the question |
| 17–22 | turn | the fact that changes the meaning |
| 22–27 | payoff | shortest line of the film |
| 27–30 | last picture | no words; answers or repeats the first picture |

## 4. Write for the ear
- One idea a line, 3–12 words, everyday words, active verbs. Mix lengths: a long line, then a short one.
- About 45–60 words for 30 seconds. Leave at least two places with no voice, where the picture does the work.
- Concrete beats large: "as heavy as a car", not "enormous". Show feelings through what someone does.
- Say what the picture cannot; never describe what is on screen.
- Put the strong word last: "so, with a whole ocean to cross, it walks."
- Not allowed: "Did you know", "Think you know", "Let's dive in", "Meet the", "In a world", "secret", "amazing", "nature's", "It's not just X, it's Y", "X is not really Y. It is Z", three adjectives in a row, a moral at the end, "Follow for more".
- Write in the user's language from the start; do not translate an English script. Khmer: short spoken sentences, and take the timing from make_speech.

## 5. Edit before recording
1. Join neighbouring lines with "but" or "so". If only "and then" fits, cut or reorder.
2. Delete the first line. Is it better? Often the second line is the hook.
3. Delete each line in turn; keep only those that are missed. Name the line that is the turn: what does the viewer believe before it, and what after? If you cannot say, go back to section 1.
4. Put another subject into each line. If it still works ("cats are fascinating"), it says nothing: rewrite.
5. Is the last line also the best one? If an earlier one is better, end there.

## 6. Example: "make a video about octopuses"
It shows the method. **Never use this story, its lines or its pictures in a film**, also when the user asks for octopuses: then find another fact. The same goes for the octopus in topic \`storyboard\`.

First draft: "Think you know ocean life? Octopuses are amazing creatures with three hearts, blue blood and eight arms!" It is a list, and it asks instead of telling.
Final, 43 words:
1. To swim, an octopus has to stop its own heart.
2. It has three.
3. Two push blood through the gills. The big one feeds everything else.
4. And whenever it swims, the big one goes quiet.
5. *(no voice: it sinks, tired)*
6. So, with a whole ocean to cross,
7. it walks.`,

  storyboard: `# Storyboard

## 1. Turn lines into pictures
For each line write three ideas, then drop the first:
- **literal:** the thing that is named (weakest; the voice has said it already)
- **consequence:** what it does to someone or something
- **comparison:** another thing that behaves the same way

"The big one goes quiet": a heart (literal); the arms go slack one after another (consequence); the lights of a city go out (comparison).

## 2. One row per shot
| s | voice | size and angle | start → end | room for type | cut to next | sound |
| --- | --- | --- | --- | --- | --- | --- |
- **start → end:** something must be different at the end of every shot: a light goes out, a door opens, the small thing turns out large. A shot in which nothing changes is a slide: cut it or join it to another. In a shot over 3s something new happens about every 2s (a part arrives, turns, opens or breaks); a slow camera or a blink alone does not count. Kator compares the frames of each preview and clip and says so in \`notes\`: fix it in the preview, before you render.
- **size:** neighbours never share one. Macro, close, medium, wide, very wide, type only. Go close for a feeling, wide for loneliness or scale.
- **composition:** subject left, right, low, high or cut by the frame; centred once at most, where it is meant to feel still or formal. Leave empty space on the side it looks or moves towards.
- **length:** uneven. Quick while it tightens (1.5–2.5s), long on the turn (4–6s). The last picture ends at most 2s after the last word, unless something still happens in it.

## 3. What ties the film together
- **One thing returns** and changes its meaning: a disc that is a moon, then an eye, then a heart. Put it in the first and in the last shot.
- **Colour follows the story:** at the turn the ground itself changes, such as brown night to cold green or a red sky, and the light with it. Plan two or three grounds from one palette and name the ground of each shot in its row. Keep the accent and the grain, so that it is still one film. Warm accent large at the hook, nearly gone at the low point, back at the payoff.
- **No picture twice,** unless it means something else the second time. A subject shown again from nearer, or cut open again, is the same picture: give that line another idea.
- **Direction:** what moves left to right goes on that way after the cut, until the turn breaks it.
- **Cuts** join shapes or movements: round to round, falling to falling. One hard contrast (loud to silent, crowded to empty) at the turn.
- **Sound:** one bed, two or three accents on cuts, and silence just before the payoff.

## 4. Know what things look like
Before you draw a real thing (an animal, a plant, a machine, a place), write three to five facts about how it looks: its colours, its parts and how many, where they sit, and how large they are beside each other. A tomato flower has yellow petals, not purple ones; an octopus has its hearts in the body behind the eyes, not on its face. Draw from that list and check each preview against it. Light and style may change a colour's tone, not what the thing is. When you are not sure of a part, leave it out of the frame or in shadow, and say so in your closing reply.

## 5. Sketch the board first
Draw all shots as rough shapes in one page, one second each, and call make_clip with \`seconds: 6\` and \`previewAt: [0.5, 1.5, 2.5, 3.5, 4.5, 5.5]\`. You get the whole film on one sheet in seconds; nothing is saved. Only large shapes, tones and the place of the type; no details. For 7 or more shots call it twice.
\`\`\`html
${BOARD_EXAMPLE}
\`\`\`
Look at the sheet as a stranger:
1. Cover the script. Is the story still clear? If not, change pictures, not words.
2. Do two neighbours look alike? Change the size or the side of one. Do any two shots show the same thing? Replace one. Is the place for the type in the same corner each time? Move it. Squint: if every frame is the same colour, give the turn another ground.
3. Which frame is the one people remember? Give it the most time and work.
4. Which frame is the weakest? Replace it now.

Then draw each shot properly, keeping its composition.`,

  look: `# Look: Light, Colour, Type

## 1. What makes a frame look expensive
- **Crop.** Let the subject break the frame. A part, large, beats the whole, small. Whole animals, people and objects drawn in simple shapes read as clip art: use a silhouette against light, a macro detail or a texture instead.
- **One light.** Decide where it comes from. Most of the frame is dark or quiet; one area is bright. Rim light on edges, falloff on forms, glow behind.
- **Soft light.** Light, mist, smoke and aurora have no outline. A glow is a radialGradient that fades in steps (opacity .5, .28 at .25, .11 at .5, .03 at .75, 0 at 1), never a flat ellipse with a small blur: that shows as a disc. A curtain of light fades out at its top, its foot and both ends.
- **Depth.** At least three layers: blurred foreground, sharp subject, soft background.
- **Texture.** feTurbulence with feDiffuseLighting makes skin, rock, paper, cloth or water; kit.finish adds grain and vignette. No flat fills, no outlines around everything.
- **Restraint.** Empty space on purpose. Remove anything that is only decoration: rings, sparkles, random dots, badges, glow on everything.

## 2. Colour
Take it from a real scene (dusk window, deep water, sodium street light), not from a list of hues: a tinted near-black, one or two midtones from the same light, one small hot accent. Avoid default navy or slate gradients and purple-to-blue. Use it through the film, but not the same ground in every shot: two or three grounds from it, changing where the story turns (topic \`storyboard\`).

## 3. Type
Choose **one headline font and one text font** for the film:
- **editorial** (Playfair Display): nature, history, culture, luxury. Size 11–16, letterSpacing -2, lineHeight 100, sentence case.
- **display** (Anton): energy, numbers, sport, warnings. Size 16–30, letterSpacing 0, lineHeight 92, CAPITALS, 1–3 words.
- **sans** heavy: product, tech. Size 10–16, letterSpacing -4, lineHeight 100.
- Text beside it is sans bold at 6–7.5, so that it reads on a phone at a glance. A label of one or two words can be CAPITALS with letterSpacing 8.
- Khmer has no display faces: use sans or serif bold, lineHeight 150.

Contrast of size is what reads as design: make the headline about twice the label or more. Left-align as often as you centre; anchor type to an edge or to something in the picture. Break lines by sense. Colour type from the palette (a warm white, not FFFFFF). No card behind a title: make room in the shot, or use shadow: true. A title agrees with the voice and the picture word for word (not "No wings" while the voice speaks of her wings), and never names the payoff before the picture shows it: bring it in with that picture or after it. words_rise and lines_rise suit most titles; typewriter rarely.

Captions stay quiet: \`cinema\` or \`outline\` for a premium film; pills only for a loud one.

## 4. Motion
- The camera always moves a little, and with a reason: push in to reveal, pull back to surprise.
- Things start fast and settle slowly. Nothing moves linearly, and not everything at once: lead with one thing, let the rest follow 0.1s apart.
- Contrast stillness with one sharp move (a blink, a snap of focus). Endless sine bobbing is the mark of a template.`,

  ink: `# 2D Illustration (kit.ink in make_clip)

The default style: bold flat shapes, few colours, shading sprayed in dots like a print. Do not imitate photographs; no realistic skin, fur or blur.

## 1. Calls (stage pixels)
- \`const p = kit.ink({ light: [.5, -.85] })\` once; light points towards the lamp. In kit.scene, each frame: \`p.clear()\`, then shapes from back to front.
- \`const q = kit.ink({ light: [.5, -.85], layer: 'subject' })\`: a second drawing above it for the subject and whatever is in front of it. Kator makes it a clip of its own (topic svg_scene, Two layers). Give both the same camera and clear both.
- \`p.blob([[x,y], ...], style)\`: a smooth closed shape through the points. Six to fourteen points make a head, a body, an ear, a hill. Two points close together make a corner.
- \`p.limb([[x,y], ...], [half widths], style)\`: a tapering arm, tail, neck, stem. Returns \`at(u)\` → \`{ x, y, r, nx, ny, dx, dy }\` (nx, ny point to its side, dx, dy along it) to place suckers, leaves, stripes. \`edge: color, edgeAt: 1 | -1\` lays a shadow along one side.
- \`p.oval(x, y, rx, ry, style)\`, \`p.line(points, width, color)\`, \`p.shape(svgPath, { ...style, box: [x0, y0, x1, y1] })\`.
- style: \`fill\`; \`shadow\` and \`amount\` (sprayed from the side away from the light, 0–1 of the shape); \`glow\` and \`glowAmount\` (from the side of the light); \`from: [x, y]\` (another direction for this shape); \`inside: () => {}\` (drawn clipped to the shape: belly, spots, iris); \`line\`, \`width\`, \`turn\` (ovals), \`alpha\`.
- \`p.group({ x, y, turn, scale, px, py, alpha }, () => {})\` moves parts together round the joint px, py. A group per depth with a larger scale growth in front is the camera.
- \`p.morph(a, b, 0..1)\` turns one list of points into another of the same length: a drop into a heart, a pupil into a moon.

## 2. What makes it look designed
- **Palette:** five or six colours in all. Two darks, two midtones of one hue, one warm accent for the subject, one cream. The shadow of a shape is a deeper, shifted hue (coral → wine → plum), never grey or black.
- **Silhouette first:** the subject must read filled with one colour. Simplify, then push one feature: huge eyes, tiny feet, very long arms. Contrast it with what is behind: light on dark or dark on light.
- **Big simple backdrop:** a disc of light behind the head, two or three bands of hills, water or roofs, a dark shape cropped in front. No scattered stars or sparkles.
- **Cream is rare:** eyes, one rim, a window.
- Shade large shapes; leave small ones flat.

## 3. Motion
- Waves travel: \`Math.sin(t * 1.5 - k * .5)\` along the points of a limb, stronger to the tip. Each limb gets its own phase.
- Parts follow: head first, ears and tail 0.1–0.2s later. Blink (0.1s), glance, twitch one ear; then hold still.
- Squash and stretch on beats: wider when lower, about 5–9%.
- Carry a shape over the cut: end a shot on a disc, begin the next with the same disc as an eye, a moon or a heart.

## 4. Pattern
\`\`\`html
${INK_EXAMPLE}
\`\`\``,

  sculpt: `# Sculpted Subjects (kit.sculpt in make_clip)

**Only when the user asked for 3D.** Otherwise draw in 2D (topic \`ink\`).

Describe a body as limbs and balls in three dimensions; Kator computes light, shadow, skin, fur and eyes. Units are stage pixels: x right, y down, **z towards the viewer**. The page background, SVG layers and kit.dust go behind or over it as usual.

## 1. Calls
- \`const s = kit.sculpt({ light: [-.5,-.8,.5], key, fill, rim, rimFrom: [.75,-.55,-.35], rimPower: 2.2, fog, fogFrom: 0, fogTo: -900 })\` once. light points towards the lamp. Take key (lamp), fill (surroundings), rim (edge from behind) and fog (colour of the distance) from the palette; key and fill should contrast, warm against cool.
- \`layer: 'subject'\` in the options makes what it draws a clip of its own (topic svg_scene, Two layers).
- In kit.scene, each frame: \`s.view(...)\` first, then shapes, then \`s.show()\`.
- \`s.view({ yaw, pitch, zoom, x, y, at: [540,960,0], lens: 1700 })\`: degrees round the point \`at\`. A slow yaw of 20–50 degrees over the shot is what shows the volume. A smaller lens exaggerates depth.
- \`s.ball(x, y, z, r, look)\`; r can be \`[rx, ry, rz]\`, and look.turn tilts it.
- \`s.limb([[x,y,z], ...], [radii from start to end], look)\` is a smooth tapering form through the points: arms, necks, tails, fingers, stems, and whole bodies. It returns \`at(u)\` → \`[x, y, z, radius]\` for u 0–1, to place things on it.
- look: \`color\`, \`under\` (paler belly), \`spots\`, \`spotSize\`, \`stretch\` (.35 makes stripes), \`bump\` 0–1 with \`grain\` in pixels (skin texture), \`gloss\` (0 matte, .5 wet, 1 glass), \`sss\` (soft flesh 0–1), \`glow\`, \`hard: true\` (does not blend with its neighbours), \`fur\` (hair length, 12–30) with \`lay: [x, y]\` (its direction) and \`dense\`.
- Eye: a ball with \`eye: { iris, rim, white, size: .95, pupil: .3, shape: 'round' | 'slit' | 'bar', look: [x, y], lid: .2, lower: .1 }\` and the colour of the lid. Animate lid to .8 and back in .2s for a blink, and look for a glance.

## 2. Make it a creature, not a toy
- Overlap parts by half their radius; they blend. Nothing may float or stick out like a knob: compute where the surface is (a ball's front is z + rz) and let features rise a little above it.
- Set each eye in a larger ball of skin, with lid at least .15. Wide open eyes look like a cartoon.
- Real proportions first, then push one thing. A cat's head: ball [285,245,235]; eyes 118 to each side at the middle; snout of two furry balls low in front; ears are limbs [118,74,9].
- Motion: bodies breathe (radius ±3%), limbs carry a wave from root to tip with \`sin(t - k * .5)\`, heads lead and the rest follows. Blink once. Move the camera round, not the body up and down.
- Crop in: the head, one arm, an eye with its skin. Keep zoom below 2.5, and show the whole body once at most.

## 3. Time
About 1s a frame, so 3s of film takes about 90 seconds. Sculpt at most 9–10s of a film (three or four short shots, the ones people will remember) and make the others type, or light and dust in the same palette. \`scale: .35\` in kit.sculpt saves time for a soft, distant or quick shot.

## 4. Pattern
\`\`\`html
${SCULPT_EXAMPLE}
\`\`\``,

  svg_scene: `# Scene Guide (make_clip)

## 1. Preview every scene
\`{ "name": "Eye", "seconds": 5.5, "previewAt": [0.2, 1.4, 5.0], "html": "..." }\` returns a contact sheet in ~2 seconds and saves nothing. Ask of each frame: would this hold up as a film still? Is there one light, real depth, a clear subject? Fix it, then call again without \`previewAt\`.

## 2. The kit
A page that calls \`kit.\` gets it; there is nothing to import. All times are in seconds.
- \`kit.scene(t => {...}, { grain: .04, vignette: .45, shadows: '#05070c', highlights: '#fff6e8' })\` runs your drawing for every frame and adds the film finish. Tint shadows and highlights from the palette; \`false\` instead of the look for none. Grain above .05 makes large files. Use it instead of window.seek.
- \`kit.camera(t, [{ at: 0, zoom: 1.3, x: 0, y: 40 }, { at: 5, zoom: 1, ease: 'out' }], { handheld: 8 })\` moves every element with \`data-depth\` (0 stands still, 1 subject, 2 near the lens). x and y are pixels. Also \`roll\` in degrees, and \`focus\` (a depth) with \`{ aperture: 20 }\` to pull focus: both are slow to draw.
- \`kit.bake('.still')\`, before kit.scene, paints SVG layers that do not change inside once, so filters, blur and texture cost nothing per frame. Each baked \`<svg>\` needs its own \`<defs>\` and attributes, not CSS classes. Animate only in small live layers.
- \`kit.on(t, start, seconds, ease)\` goes 0 to 1. Eases: out, inOut, in, expo, back, sine, linear. \`kit.drift(t, seed, speed)\` is organic wandering from -1 to 1: use it, not Math.sin. \`kit.lerp\`, \`kit.clamp\`, \`kit.random(seed)()\`.
- \`const dust = kit.dust({ color: '255,220,160', count: 40 })\`, then \`dust(t)\` in the scene: motes at different distances from the lens. Only where light would show them.
- \`kit.type('#word', t, { at: .3, by: 'letter', from: 'mask', out: 3 })\` brings HTML text in by word or letter from a mask, blur or rise. Only for words that are part of the picture, such as a number or a label; the film's titles stay native.

## 3. Two layers: background and subject apart
Write and preview the scene as one page. Mark the subject, and everything in front of it, with \`data-layer="subject"\` on an HTML or SVG element, or \`layer: 'subject'\` in kit.ink and kit.sculpt. Its own shadow and glow belong to it; the ground, sky, light discs and everything behind it do not.
- make_clip returns \`mediaId\` (background) and \`subjectMediaId\` (the rest see-through). Insert both with the same at, sourceIn and sourceOut: background on v1, subject on a video track above it (addTrack once, for example v2), titles above both. Together they look exactly like the preview. Split, trim, move and dissolve them together, with the same setTransition on both tracks.
- Draw the background complete, also behind the subject: the user may move the subject or take it away.
- **To change one of them later:** get_clip_page of either, change the page, call make_clip with \`only: "background"\` or \`only: "subject"\`, and put the new clip in place of that one alone. Keep the camera and the length. To give the subject other surroundings, footage of the user included, replace only the clip on v1.

## 4. Pattern
\`\`\`html
${SCENE_EXAMPLE}
\`\`\`
Layers are larger than the stage, so that the camera never shows their edge.

## 5. Room for type
- **9:16:** captions at y 74–84%; platform buttons cover the right edge and the bottom. Decide per shot where the title goes, and keep that area calm.
- **16:9:** text inside x 6–94%, y 8–90%. **1:1:** x 8–92%, y 10–88%.
- The picture itself fills the whole frame. Keep main titles and captions out of the HTML.
- Keep motion alive through the transition tail so dissolves never freeze.`,

  voice_timing: `# Voice-First Timing & Transition-Tail Guide

## 1. Voice Drives Every Cut
- Call \`make_speech\` first with all narration lines in one batch.
- Each line returns \`mediaId\`, \`seconds\`, and \`sourceOutTicks\`.
- Place all narration on one dedicated speech track (e.g. \`a1\`) with **at least 0.25s** breathing room between lines.
- Set \`duckOthers: 50\` on speech clips via \`setClipAudio\`: while they play, music and effects go down to half their level. It is a number from 0 to 100, or null for none; \`true\` is refused.

## 2. Transition-Tail Rule (Prevents Narration Drift)
When \`setTransition\` adds a transition of length \`T\` seconds (e.g. \`0.5s\`) at a cut, Kator borrows spare footage from the outgoing clip's tail and incoming clip's head. If there is no spare handle, Kator shifts everything after the cut earlier—which can cause later narration clips to collide or get trimmed.
- **Always render each outgoing \`make_clip\` at \`beatSeconds + T\` seconds** (e.g., for a 6.0s beat with a 0.5s dissolve, render \`seconds: 6.5\`).
- **Insert it with \`sourceIn: 0\` and \`sourceOut: beatSeconds\`** (6.0s).
- Keep background and subject animation moving during the extra \`T\` seconds so the dissolve stays fluid and the timeline never shifts.

## 3. Sound Bed & SFX Discipline
- Speech and the music of \`list_music_tracks\` are equally loud as they come. Keep speech at \`volume: 100\` and music at 30–40 under it.
- Use \`list_sound_effects\` for subtle transitions (soft whoosh, chime, ambient room tone) on a separate audio track (\`a2\`) at low volume (\`setClipAudio\` \`volume: 15–30\`; it is a percentage).
- Never stack multiple speech clips overlapping on two tracks (\`SPEECH_OVERLAPS\`) or trim more than 0.15s of spoken audio (\`SPEECH_CUT_OFF\`).`,

  qa: `# Pre-Finish Visual & Audio QA Checklist

## 1. Visual Inspection (\`get_edit_frames\`)
Call \`get_edit_frames\` with 4–6 targeted timestamps:
- **Opening hook** (~0.4s): immediate visual clarity, no half-formed pop-in.
- **Mid-scene frames** (2–3 beats): verify subject contrast, negative space, and title/caption separation.
- **Transition midpoint** (cut + 0.25s): no black dips, harsh borders, or ghosted layers.
- **Outro** (duration - 0.5s): clean ending, at most 2s after the last word.
- **Long shots** (over 3s): one frame near the start and one near the end. If you have to search for the difference, shorten the shot or make something happen in it.
- **Colour:** all shots side by side show more than one ground.

Look at the frames side by side. Do two neighbours share a layout? Is a subject small and centred on a gradient? Is every title in the same place? Does one contradict the voice, or give the ending away? Does each real thing have its true colours and parts? Fix the weakest shot; that raises the film more than polishing the best one.

## 2. Resolve Deterministic Lint Warnings
- \`TITLE_CAPTION_OVERLAP\`: move \`free_text\` \`y\` higher (e.g. 16–24%) or adjust caption \`bottom\`.
- \`TITLE_OVER_SUBJECT\`: the edge of a moving subject passes behind the letters. Move the title to the \`y\` it names, show it before or after that moment, or redraw the shot with room for it.
- \`TITLES_IN_ONE_PLACE\`: three or more shots have their headline in the same spot. It also names two headlines and the labels of a short film when all share one corner. Move some to another corner, low or beside the subject, where that shot is empty; keep clear of the captions.
- \`TEXT_OUTSIDE_SAFE_ZONE\`: keep 9:16 text inside \`x: 6–88%\`, \`y: 8–88%\`; 16:9 inside \`x: 5–95%\`, \`y: 5–93%\`.
- \`TITLE_TOO_BRIEF\`: keep multi-word titles on screen for at least 0.8s (ideally 1.5s+).
- \`MIXED_FONT_FAMILIES\`: keep one text font (\`sans\` or \`serif\`) and at most one headline font (\`display\` or \`editorial\`) across titles unless asked otherwise.
- \`TEXT_TOO_SMALL\`: increase \`size\` so words stay legible on phones.
- \`SPEECH_CUT_OFF\` / \`SPEECH_OVERLAPS\`: widen clip \`sourceOut\` or space speech clips >=0.25s apart.
- \`NARRATION_WITHOUT_CAPTIONS\`: add \`setCaptions\` with the narrated lines at the times they are spoken. Expected while only the first pass is staged.

- \`TIMELINE_GAP\`: the picture is empty, or only text on black. Extend the scene before it, or put footage or a full-frame shape behind the text. Pauses on narration, title and sound tracks are normal and are not named.

## 3. Headline Anti-Redundancy Rule
When captions are active, do not repeat the full spoken sentence in a title. Use titles only for a **number, name, short contrast, or section anchor**—and skip a title on beats where the visual + caption already carry the moment.

## 4. Audio Check
- If \`listen_to_edit\` is available in your toolset, inspect narration clarity and mix balance.
- If \`listen_to_edit\` is unavailable for your model, rely on \`make_speech\` \`heard\`/lint checks and tell the user briefly that they should play back the audio mix.`,

  chaotic_vlog: `# Preset Guide: Chaotic Vlog (9:16)

${PRESET_ADDENDA.chaotic_vlog}

- **QA focus:** check that rapid jump cuts don't leave accidental gaps (\`TIMELINE_GAP\`), location titles stay above the caption band (\`y: 16–24%\`), and SFX hits land cleanly on cut frames.`,

  logo_reveal: `# Preset Guide: Logo Reveal (16:9)

${PRESET_ADDENDA.logo_reveal}

- **QA focus:** inspect frames at \`[0.3, 1.8, 3.0, 5.2]\` with \`get_edit_frames\` to confirm clean alignment, zero clipping on the light sweep, and crisp readability during the final hold.`,

  walkthrough: `# Preset Guide: Walkthrough (16:9)

${PRESET_ADDENDA.walkthrough}

- **QA focus:** verify every lower-third stays inside 16:9 safe zones (\`y <= 88%\`), stays on screen long enough to read, and cross-dissolves never shift narration timing.`,

  science_concept: `# Preset Guide: Science Concept (16:9)

${PRESET_ADDENDA.science_concept}

- **QA focus:** check every scene via \`make_clip(..., previewAt: [0.2, 2.5, 4.8])\` before full renders, verify diagrams leave clear margin for headlines/captions, and check transition midpoints for zero freezes.`,

  product_showcase: `# Preset Guide: Product Showcase (1:1)

${PRESET_ADDENDA.product_showcase}

- **QA focus:** check all 3 feature cards + CTA frame with \`get_edit_frames\` to confirm balanced square margins, high text contrast, and tight rhythmic pacing.`,

  montage: `# Preset Guide: Montage (9:16)

${PRESET_ADDENDA.montage}

- **QA focus:** verify every clip fills the 9:16 frame cleanly (\`FRAME_NOT_FILLED\`), cuts land cleanly without black gaps, and the opening title card sits cleanly inside safe zones.`,
};

export function getProductionGuide(topic?: unknown): {
  readonly topic: ProductionGuideTopic;
  readonly availableTopics: readonly ProductionGuideTopic[];
  readonly guide: string;
} {
  const chosen: ProductionGuideTopic =
    typeof topic === 'string' && (PRODUCTION_GUIDE_TOPICS as readonly string[]).includes(topic)
      ? (topic as ProductionGuideTopic)
      : 'workflow';
  return {
    topic: chosen,
    availableTopics: PRODUCTION_GUIDE_TOPICS,
    guide: GUIDE_SECTIONS[chosen],
  };
}
