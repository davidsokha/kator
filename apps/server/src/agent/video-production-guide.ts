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
  'svg_scene',
  'voice_timing',
  'qa',
  ...VIDEO_PRESET_IDS,
] as const;

export type ProductionGuideTopic = (typeof PRODUCTION_GUIDE_TOPICS)[number];

/**
 * Compact creation playbook (~450 tokens) auto-injected when an agent starts a turn
 * on an empty timeline. Kept short so it guides execution without bloating context.
 */
export const COMPACT_CREATION_PLAYBOOK = `[Kator Video Production Playbook]
Follow this order when creating a video from scratch:
1. Audit & setup: call get_project_summary and get_capabilities. If a needed Local AI package is missing and downloadable (clip-browser for make_clip, kokoro-82m for English TTS, voxpocket-v6.3 for Khmer TTS), install it with install_local_model first (in chat). Set the stage with setStage unless the user already chose a shape.
2. Voice first (when narrated): write a tight script with a hook in the first 2 seconds (~2.2 words/s). Generate all narration lines in one make_speech call and size every scene from the returned sourceOutTicks (keep >=0.25s gaps between lines).
3. One locked look + hero check: define one reusable 1–2 KB CSS/SVG style block (background palette, 1 accent, stroke weight, easing, lighting) and paste it verbatim into every make_clip page. Preview your hero scene first with make_clip(..., previewAt: [0.2, 2.5, 4.5]) (~2s contact sheet, no video saved) and fix composition before full renders.
4. Time budget & variety: default to 5–6 scenes (at most 2 re-renders) so QA finishes comfortably within the turn limit. Vary scale, layout, and shot length; mix animated SVG, project media, and clean type-only beats. Avoid repetitive "01 / 06" counter pills and never build organic art from stacked primitive ovals.
5. Transition-tail rule: when a cut uses a transition of T seconds (e.g. 0.5s), render the outgoing clip at (beat + T) seconds with motion alive through the tail, and insert it with sourceOut = beat. The spare tail absorbs the transition so later narration never shifts.
6. Two-pass assembly: stage footage, narration (duckOthers: true), and SFX/music bed first (propose_revision, mode: "replace"). Then append native free_text titles, setCaptions, and transitions (mode: "add"). Headlines should add a number, name, or contrast—not repeat captions—and stay clear of caption bands and edge safe zones.
7. QA before finishing: inspect hero, mid-scene, and transition frames with get_edit_frames and fix any lint warnings or visual flaws. The picture has no holes: each scene lasts until the next one starts (TIMELINE_GAP). Pauses between narration lines, titles or sounds are normal; leave them. Call listen_to_edit if available; otherwise rely on lint and make_speech results and note you did not listen. Call export_sequence last only if the user asked for an MP4.
For starter SVG templates, safe-zone numbers, preset recipes, or QA checklists, call get_production_guide({ topic }).`;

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
- Visuals: 5–6 cohesive animated inline SVG diagrams via make_clip sharing one verbatim 1–2 KB CSS/SVG style block (dark editorial slate/navy ground, 1 bright data accent, clean Bezier paths, stroke-dashoffset reveals, motion alive through transition tails). Always verify Scene 1 with previewAt first.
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

const GUIDE_SECTIONS: Record<ProductionGuideTopic, string> = {
  workflow: `# Kator Video Production Workflow

1. **Audit & Setup**
   - Call \`get_project_summary\` and \`get_capabilities\`.
   - If \`clip-browser\` (for \`make_clip\`) or required TTS (\`kokoro-82m\`, \`voxpocket-v6.3\`) is missing and downloadable, call \`install_local_model\` first (asks user once, or runs automatically in Full access).
   - Call \`setStage\` if the user did not lock an aspect ratio (1080×1920 for vertical reels, 1920×1080 for widescreen, 1080×1080 for square).

2. **Script & Voice First (when narrated)**
   - Open with a visual + spoken hook in the first 2 seconds.
   - Aim for **5–6 scenes** by default (~25–60s) and **at most 2 clip re-renders** so visual QA always finishes inside the turn timeout.
   - Generate all narration lines together in one \`make_speech\` call. Treat returned \`sourceOutTicks\` as the exact timing spine.

3. **Locked Visual System & Hero Preview**
   - Author one shared 1–2 KB CSS/SVG style block (palette variables, stroke width, shadow/glow, easing helper, background layer) and paste it verbatim into every \`make_clip\` page.
   - Render Scene 1 with \`make_clip(..., previewAt: [0.2, 2.5, 4.5])\` first (~2s contact sheet, no video saved). Inspect framing, contrast, and negative space before committing to full 30 fps renders.
   - Mix visual types for pacing: animated SVG scenes, user footage/photos, and occasional bold type-only beats.

4. **Two-Pass Assembly**
   - **Pass 1 (\`propose_revision\`, \`mode: "replace"\`):** stage \`setStage\`, visual tracks (\`V1\`/\`V2\`), narration track (\`A1\` with \`duckOthers: true\`), and subtle SFX/ambient bed (\`A2\`).
   - **Pass 2 (\`propose_revision\`, \`mode: "add"\`):** add native \`free_text\` titles (one font family, high contrast, non-redundant with captions), \`setCaptions\`, and \`setTransition\`.

5. **Visual & Audio QA**
   - Call \`get_edit_frames\` across hero (+0.4s), mid-scene, and cut/transition timestamps.
   - Fix any \`lintEdit\` warnings (\`TITLE_CAPTION_OVERLAP\`, \`TEXT_OUTSIDE_SAFE_ZONE\`, \`TITLE_TOO_BRIEF\`, \`MIXED_FONT_FAMILIES\`, \`SPEECH_CUT_OFF\`, \`SPEECH_OVERLAPS\`).
   - Call \`listen_to_edit\` when available; otherwise verify via lint and \`make_speech\` results and note that audio was not listened to.
   - Call \`export_sequence\` last only if the user explicitly asked for an exported file.`,

  svg_scene: `# Animated SVG Scene Guide (make_clip)

## 1. Fast Still Preview First
Always test your hero scene (and any complex layout) with \`previewAt\` before a full render:
\`\`\`json
{ "name": "Scene 1 Hero", "seconds": 5.5, "previewAt": [0.2, 2.5, 5.0], "html": "..." }
\`\`\`
This returns a JPEG contact sheet in ~2 seconds without encoding or saving a clip. Fix framing, contrast, or motion, then call \`make_clip\` again without \`previewAt\`.

## 2. Shared 1–2 KB Style Block (Paste Verbatim Into Every Scene)
Lock one cohesive visual system across all scenes so the video never drifts in style:
- **Background:** rich radial/linear gradient + subtle atmospheric texture or vignette (fills 100% of the stage).
- **Palette:** 1 deep background, 1 secondary surface, 1 warm/crisp focal color, 1 highlight accent.
- **Line & Shape:** consistent \`stroke-width\`, rounded \`stroke-linecap="round"\`, consistent top-left light source.
- **Negative Space:** keep main titles and captions out of the HTML so they remain editable native Kator layers.

## 3. Safe Zones (Stage Percentages)
- **Vertical 9:16 (1080×1920):**
  - Keep focal illustration in **y: 22%–64%**, **x: 8%–86%** (leaves room for top headline at y: 12%–20%, bottom captions at y: 74%–84%, and platform UI on right/bottom).
  - Background gradients/atmosphere still fill 0%–100%.
- **Widescreen 16:9 (1920×1080):**
  - Keep text and key focal art inside **x: 6%–94%**, **y: 8%–90%**.
- **Square 1:1 (1080×1080):**
  - Keep focal art and text centered inside **x: 8%–92%**, **y: 10%–88%**.

## 4. Deterministic \`window.seek(seconds)\` Starter Pattern
\`\`\`html
<!doctype html><html><head><meta charset="utf-8"><style>
  :root { --bg0:#0f141d; --bg1:#1b2434; --accent:#f5b041; --ink:#f4f1ea; }
  html,body { margin:0; width:100%; height:100%; overflow:hidden; background:radial-gradient(circle at 50% 38%, var(--bg1), var(--bg0) 75%); }
  svg { width:100%; height:100%; display:block; }
</style></head><body>
<svg viewBox="0 0 1080 1920" xmlns="http://www.w3.org/2000/svg">
  <g id="hero" transform="translate(540 820)"><!-- clean Bezier paths + defs gradients --></g>
</svg>
<script>
  const clamp = (v, a=0, b=1) => Math.max(a, Math.min(b, v));
  const easeOut = t => 1 - Math.pow(1 - clamp(t), 3);
  const hero = document.getElementById('hero');
  window.seek = (t) => {
    const enter = easeOut(t / 0.7);
    const floatY = Math.sin(t * 2.1) * 14;
    hero.setAttribute('opacity', enter.toFixed(3));
    hero.setAttribute('transform', \`translate(540 \${(820 + (1 - enter) * 60 + floatY).toFixed(1)}) scale(\${(0.92 + 0.08 * enter).toFixed(3)})\`);
  };
  window.seek(0);
</script></body></html>
\`\`\`
- Never rely on \`Date.now()\` or CSS transitions alone; drive every animated attribute from \`window.seek(t)\`.
- Keep motion alive through the transition tail so dissolves never freeze.`,

  voice_timing: `# Voice-First Timing & Transition-Tail Guide

## 1. Voice Drives Every Cut
- Call \`make_speech\` first with all narration lines in one batch.
- Each line returns \`mediaId\`, \`seconds\`, and \`sourceOutTicks\`.
- Place all narration on one dedicated speech track (e.g. \`a1\`) with **at least 0.25s** breathing room between lines.
- Set \`duckOthers: true\` on speech clips via \`setClipAudio\` so music/SFX automatically dips under narration.

## 2. Transition-Tail Rule (Prevents Narration Drift)
When \`setTransition\` adds a transition of length \`T\` seconds (e.g. \`0.5s\`) at a cut, Kator borrows spare footage from the outgoing clip's tail and incoming clip's head. If there is no spare handle, Kator shifts everything after the cut earlier—which can cause later narration clips to collide or get trimmed.
- **Always render each outgoing \`make_clip\` at \`beatSeconds + T\` seconds** (e.g., for a 6.0s beat with a 0.5s dissolve, render \`seconds: 6.5\`).
- **Insert it with \`sourceIn: 0\` and \`sourceOut: beatSeconds\`** (6.0s).
- Keep background and subject animation moving during the extra \`T\` seconds so the dissolve stays fluid and the timeline never shifts.

## 3. Sound Bed & SFX Discipline
- Use \`list_sound_effects\` for subtle transitions (soft whoosh, chime, ambient room tone) on a separate audio track (\`a2\`) at low volume (e.g. 0.15–0.30).
- Never stack multiple speech clips overlapping on two tracks (\`SPEECH_OVERLAPS\`) or trim more than 0.15s of spoken audio (\`SPEECH_CUT_OFF\`).`,

  qa: `# Pre-Finish Visual & Audio QA Checklist

## 1. Visual Inspection (\`get_edit_frames\`)
Call \`get_edit_frames\` with 4–6 targeted timestamps:
- **Opening hook** (~0.4s): immediate visual clarity, no half-formed pop-in.
- **Mid-scene frames** (2–3 beats): verify subject contrast, negative space, and title/caption separation.
- **Transition midpoint** (cut + 0.25s): no black dips, harsh borders, or ghosted layers.
- **Outro** (duration - 0.5s): clean ending, readable call-to-action.

## 2. Resolve Deterministic Lint Warnings
- \`TITLE_CAPTION_OVERLAP\`: move \`free_text\` \`y\` higher (e.g. 16–24%) or adjust caption \`bottom\`.
- \`TEXT_OUTSIDE_SAFE_ZONE\`: keep 9:16 text inside \`x: 6–88%\`, \`y: 8–88%\`; 16:9 inside \`x: 5–95%\`, \`y: 5–93%\`.
- \`TITLE_TOO_BRIEF\`: keep multi-word titles on screen for at least 0.8s (ideally 1.5s+).
- \`MIXED_FONT_FAMILIES\`: stick to one font family (\`sans\` or \`serif\`) across titles unless asked otherwise.
- \`TEXT_TOO_SMALL\`: increase \`size\` so words stay legible on phones.
- \`SPEECH_CUT_OFF\` / \`SPEECH_OVERLAPS\`: widen clip \`sourceOut\` or space speech clips >=0.25s apart.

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

- **QA focus:** check Scene 1 via \`make_clip(..., previewAt: [0.2, 2.5, 4.8])\` before full renders, verify diagrams leave clear margin for headlines/captions, and check transition midpoints for zero freezes.`,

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
