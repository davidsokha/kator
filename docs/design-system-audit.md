# Design System Audit & Contract (PR A)

- **Tracking issue:** [Issue #68 — UI foundation: consolidate Kator design system and shared editor components](https://github.com/davidsokha/kator/issues/68)
- **Audited production baseline:** `511f89a` (`511f89a632fe95c99acda5b127d01f97bdefeb07`, `main` at branch `t3/design-system-ui-consolidation`). [capture-manifest.json](evidence/design-audit/capture-manifest.json) records both `productionBaseline` (`511f89a`) and `captureHeadCommit` (the PR A branch commit on which the script ran, which has zero production diff in `apps/` or `packages/` against `511f89a`).
- **Audit date:** 2026-12-14
- **Scope & constraints:** Evidence-led documentation, reproducible capture harness, and audit contract only. Zero production UI/CSS edits and zero visual baseline replacements ([`apps/web/e2e/baselines.json`](../apps/web/e2e/baselines.json) remains unchanged).
- **Capture environment & reproducibility:**
  - **Command:** `node scripts/capture-design-audit.mjs` (writes 132 deterministic matrix PNGs across 22 required `stateId`s plus 1 optional best-effort `10b-export-running` capture when caught mid-export — 133 PNGs / 23 distinct `stateId`s in the recorded run — outside the Git worktree, and records [capture-manifest.json](evidence/design-audit/capture-manifest.json))
  - **Runtime:** Linux `x86_64` (`7.0.0-48-generic`), Node `v22.23.2`, pnpm `11.20.0`, FFmpeg/ffprobe `8.0.1-3ubuntu2`, `@playwright/test@1.63.0`, Chromium `153.0.8010.12` (revision `1243`), `en-US`, `UTC`, `deviceScaleFactor: 1`, `dark` and `light` themes across `1920×1080`, `1280×800`, and `900×670`.
  - **Font SHA-256 fingerprints:**
    - `apps/server/assets/fonts/Inter-SemiBold.ttf`: `78a843fade9d4612a5567302fb595b56976eb5fcebf4fea5a5912d638bafcde3`
    - `apps/server/assets/fonts/NotoSansKhmer-Bold.ttf`: `cc74e7ac685da9a84e18b773ec8d80d06765aa1754bb14acc390c3620023c4dc`
    - `DejaVu Sans` (`/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf`): `b4c632e3cdf9acc7f28758fb5a323c8524d7fc6660d46904d9b6cbe2809c419c`
    - `DejaVu Sans Mono` (`/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf`): `a54dca07c76d6289e717e75e0a58c0128f6d7269ef3faf76417c9d7d3bba37ab`
    - `Noto Sans Khmer` (`/usr/share/fonts/truetype/noto/NotoSansKhmer-Regular.ttf`): `bc9a5e2afcee249849e409aabe6e22330c479b878ea3e59bf5e7c84482d7ee53`

---

## 1. Executive Summary & Severity-Ranked Findings

Kator already has strong foundational ingredients: neutral dark/light color tokens in [`tokens.css`](../apps/web/src/ui/tokens.css), thin `@ui-sdk/react` wrappers in [`primitives.tsx`](../apps/web/src/ui/primitives.tsx), a unified Phosphor icon wrapper in [`icons.tsx`](../apps/web/src/ui/icons.tsx), and a disciplined visual character. However, rapid feature delivery (`PR #66` and earlier gates) layered `4,110` lines of feature CSS ([`editor.css`](../apps/web/src/editor/editor.css) + [`reel.css`](../apps/web/src/editor/reel.css)) on top of unremoved Gate 4 scaffolding (`apps/web/src/ui/shell.css` (removed in PR E)), creating **26 exact duplicate selectors**, **23 shared classes styled in multiple files**, contextual overrides (`.kator-modal ...`), and several **rendered P0/P1 defects** caught only by running the live app across viewports and themes.

### Severity rubric

- **P0 (Critical):** Broken or unusable primary workflow, invisible/unreachable controls, or unreadable text collision in supported viewports.
- **P1 (High):** Major visual overlap, inaccessible/clipped action, WCAG contrast failure, broken theme polarity, or Khmer script rendering defect.
- **P2 (Medium):** Cross-screen sizing/state inconsistency, layout wrapping/cramping at compact geometry, guideline drift, or bypassing shared primitives.
- **P3 (Low):** Dead CSS, unused tokens, minor visual polish, or non-blocking structural debt.

### Top findings register

| ID | Sev | Area | Finding (observed in source + Chromium render) | Primary source |
| --- | --- | --- | --- | --- |
| **F-01** | **P0** | Overlay / Clipping | **Add Title popover is completely clipped and unclickable (fix in PR A.1).** `.kator-timeline-title-popover` opens upward inside `.kator-timeline-region` inside `<ResizablePane className="kator-resizable-pane">` (`overflow: hidden`). In Chromium, clicking `Title` leaves the popover 0 px visible above the timeline toolbar and pointer events on `Cancel` are intercepted by `#client-local-1-top`. | [`TimelinePanel.tsx:1347`](../apps/web/src/editor/TimelinePanel.tsx#L1347), [`editor.css:1924`](../apps/web/src/editor/editor.css#L1924), [`primitives.css:271`](../apps/web/src/ui/primitives.css#L271) |
| **F-02** | **P1** | Layout / Stress `900×670` | **Preview timecode collides with `Safe` toggle in Script Table mode at `900×670` (fix in PR A.1).** Widening the right panel to `420px` shrinks the center preview to `~240px`. `@container (max-width: 400px)` hides `.kator-muted`, leaving `00:00:00.000` in `minmax(0, 1fr)` without `overflow: hidden`, so the timecode spills directly over `Safe` (visual collision without blocking all editing). | [`editor.css:2528-2587`](../apps/web/src/editor/editor.css#L2528-L2587), [`PreviewMonitor.tsx:1562-1600`](../apps/web/src/editor/PreviewMonitor.tsx#L1562-L1600) |
| **F-03** | **P1** | Media List / Overlap | **Floating `+` insert button overlaps clip duration in Media List view.** `.kator-media-card__insert` (`position: absolute; right: 8px`) sits over `.kator-media-card__duration` (`4.0s`, `3.0s`, `2.0s`), rendering `4[+]s`. | [`MediaPanel.tsx:365-390`](../apps/web/src/editor/MediaPanel.tsx#L365-L390), [`editor.css:448-481`](../apps/web/src/editor/editor.css#L448-L481) |
| **F-04** | **P1** | Export Dialog | **Completed Export `Download` CTA is clipped below the fold (fix in PR A.1).** At `1280×800` (and `900×670`), the inline `<video className="kator-export__player">` pushes the primary `Download` link below `.kator-modal__body` scroll fold, leaving only a 2 px edge visible. | [`ExportDialog.tsx:263-289`](../apps/web/src/editor/ExportDialog.tsx#L263-L289), [`reel.css:474-486`](../apps/web/src/editor/reel.css#L474-L486) |
| **F-05** | **P1** | Theme Polarity / Contrast | **Light-mode `KatorMark` is nearly invisible on the black disconnected stage (fix in PR A.1).** `:root[data-theme='light']` sets `--kator-mark-k: var(--kator-carbon)` (`#171916`), while `.kator-preview-stage` stays `#000000` (`1.19:1` contrast). | [`tokens.css:150-151`](../apps/web/src/ui/tokens.css#L150-L151), [`PreviewMonitor.tsx:1174-1176`](../apps/web/src/editor/PreviewMonitor.tsx#L1174-L1176) |
| **F-06** | **P1** | Khmer Typography | **Khmer subscripts clip in `28px` inputs & mixed Khmer/Latin has a `700` vs `400` weight mismatch.** `shell.css` locks `.kator-input` to `height: 28px`, clipping `្ក` in `Find` and `ProjectStart`. Meanwhile `@font-face 'Kator Caption Khmer'` only loads `NotoSansKhmer-Bold.ttf` (`font-weight: 700`), making Khmer heavy bold next to regular Latin in subtitles. Keep UI readability improvements separate from exported subtitle parity. | `shell.css:146-147` (removed in PR E), [`reel.css:3-10`](../apps/web/src/editor/reel.css#L3-L10), [`reel.css:763-765`](../apps/web/src/editor/reel.css#L763-L765) |
| **F-07** | **P1** | Button State Conflict | **`[aria-pressed='true']` overrides `.kator-btn--primary`.** In `ProposalReviewPanel`, `Before`/`After` use `Button variant="primary"` + `aria-pressed="true"`, which `.kator-btn[aria-pressed='true']` overrides to `--kator-surface-selected` + `--kator-accent` text. Establish intended Before/After selection semantics (`Segmented` vs non-primary toggle) before altering shared button pressed rules. | [`primitives.css:84-88`](../apps/web/src/ui/primitives.css#L84-L88), [`ProposalReviewPanel.tsx:178-194`](../apps/web/src/editor/ProposalReviewPanel.tsx#L178-L194) |
| **F-08** | **P1** | Contrast (Light Mode) | **`--kator-text-muted` on `--kator-surface-selected` fails WCAG AA (`4.45:1 < 4.5:1`).** `#595959` on `#cecece` (independently confirmed at `4.45:1`) affects muted labels inside selected controls/cards in light mode. | [`tokens.css:137,145`](../apps/web/src/ui/tokens.css#L137) |
| **F-09** | **P1** | Accessibility / Keyboard | **`MediaPanel` nests interactive controls inside `role="listbox"`, and `TimelineRuler` relies on an out-of-sight sibling seek slider.** `PreviewMonitor.tsx:1541-1560` already provides a keyboard-accessible `<input type="range" className="kator-scrub-slider kator-preview-seek">` (`opacity: 0` until `:focus-visible`); verify its discoverability and behavior before introducing another scrub control. Meanwhile `MediaPanel` renders `.kator-media-card__insert` as a sibling focus stop inside `role="listbox"` without arrow-key roving focus. | [`PreviewMonitor.tsx:1541-1560`](../apps/web/src/editor/PreviewMonitor.tsx#L1541-L1560), [`TimelinePanel.tsx:1462`](../apps/web/src/editor/TimelinePanel.tsx#L1462), [`MediaPanel.tsx:330-390`](../apps/web/src/editor/MediaPanel.tsx#L330-L390) |
| **F-10** | **P2** | CSS Cascade / Legacy | **`shell.css` actively bleeds stale styles into production.** Imported in `main.tsx`, its `.kator-input { height: 28px; background: control }` and `.kator-btn` compete with `primitives.css`, causing `ProjectStart` to look different standalone (`28px` input) vs in `Modal` (`36px`). | [`main.tsx:4-5`](../apps/web/src/main.tsx#L4-L5), `shell.css:146-182` (removed in PR E) |
| **F-11** | **P2** | Sizing & Target Scale | **Widespread control-height drift (`22`, `23`, `24`, `26`, `28`, `32`, `36`, `40px`).** Guidelines specify `28/32/40px`, but `Button size="sm"` is `26px`, track toggles and `+` insert are `22px`, filter pills are `23px`, tabs/switches are `24px`, and scrub sliders are `16px`. | [`primitives.css:32-46`](../apps/web/src/ui/primitives.css#L32-L46), [`docs/09-ux-ui-guidelines.md:55`](09-ux-ui-guidelines.md#L55) |
| **F-12** | **P2** | Layout / Density | **Compact `900×670` wrapping & panel crowding.** Preview transport wraps onto 2 rows (`@container <= 540px`), Media filter pills wrap, RightPanel `Table` wraps at `900×670`, and in `CaptionsPanel` opening `Style` + `Find` crushes the subtitle list to `< 35px` at `1280×800`. | [`editor.css:2570-2580`](../apps/web/src/editor/editor.css#L2570-L2580), [`CaptionsPanel.tsx:647-744`](../apps/web/src/editor/CaptionsPanel.tsx#L647-L744) |
| **F-13** | **P2** | Pattern Divergence | **Inconsistent panels, disclosures, dialogs, and raw HTML controls.** `AgentPanel` does not use `PanelHeader`; `CaptionsPanel` uses `<details>` while `ClipInspector` uses `InspectorSection`; `SettingsDialog` places its footer inside the body while `Import`/`Export` use `Modal` `footer`; `StageSettings` hand-rolls `NumberField`. | [`AgentPanel.tsx:14`](../apps/web/src/editor/AgentPanel.tsx#L14), [`StageSettings.tsx:116`](../apps/web/src/editor/StageSettings.tsx#L116), [`SettingsDialog.tsx:378`](../apps/web/src/editor/SettingsDialog.tsx#L378) |
| **F-14** | **P2** | Architecture / `z-index` | **23 uncoordinated `z-index` values (`1`–`40`) and hardcoded TSX colors.** `PreviewMonitor` hardcodes `#000`, `rgba(0,0,0,0.85)`, `rgba(0,0,0,0.75)`, `#e5e7eb` in inline `style` for the scrub overlay. | [`PreviewMonitor.tsx:1355,1389-1390`](../apps/web/src/editor/PreviewMonitor.tsx#L1355), [`editor.css`](../apps/web/src/editor/editor.css) |
| **F-15** | **P3** | Dead Code | **16 dead `.kator-*` classes, 26 repeated selectors, and unused `--kator-graphite` / `--kator-statusbar-height`.** Legacy `.kator-shell`, `.kator-statusbar`, `.kator-header-nav`, `.kator-agent-section`, `.kator-chat-settings`, `.kator-preview-transport__fps`, `.kator-select--compact` remain in stylesheets with no TSX consumers. | `apps/web/src/ui/shell.css` (removed in PR E), [`editor.css`](../apps/web/src/editor/editor.css), [`tokens.css:8,123`](../apps/web/src/ui/tokens.css#L8) |

---

## 2. Token Inventory

### 2.1 Existing tokens ([`apps/web/src/ui/tokens.css`](../apps/web/src/ui/tokens.css) & [`assets/brand/tokens.css`](../assets/brand/tokens.css))

`tokens.css` defines **96 `--kator-*` custom properties** across dark (`:root`) and light (`:root[data-theme='light']`):

| Category | Existing tokens | Status & notes |
| --- | --- | --- |
| Brand base | `--kator-carbon`, `--kator-graphite`, `--kator-lime`, `--kator-chalk` | `--kator-graphite` is defined in `tokens.css:8` & `assets/brand/tokens.css:3` but **unused** anywhere in CSS/TSX. |
| Surfaces | `--kator-surface-{base,elevated,subtle,control,hover,selected,input,menu}`, `--kator-preview-surround`, `--kator-preview-backdrop`, `--kator-stage-canvas` | Well structured for dark/light parity. Missing surface contrast on disabled primary vs control (`#e2e2e2` vs `#f5f5f5` / `#171717`). |
| Borders & focus | `--kator-border-subtle`, `--kator-border-strong`, `--kator-focus-ring`, `--kator-focus-offset` | Focus offset defaults to `2px`, but several rules hardcode `outline-offset: 1px`, `0`, or `-2px`. |
| Text & accents | `--kator-text-primary`, `--kator-text-muted`, `--kator-accent`, `--kator-accent-hover`, `--kator-on-accent`, `--kator-export`, `--kator-export-hover`, `--kator-on-export` | Neutral accent (`#f0f0f0` dark / `#171717` light) + Lime export (`#d3ef8d`) match owner decisions. **Bug:** light `--kator-text-muted` (`#595959`) on `--kator-surface-selected` (`#cecece`) = `4.45:1` (< `4.5:1`). |
| Brand mark | `--kator-mark-k`, `--kator-mark-chevron` | **Bug (F-05):** In light mode both resolve to `--kator-carbon`, becoming invisible on `#000000` preview stage (`1.19:1`). |
| Overlays & meters | `--kator-overlay-plate`, `--kator-on-overlay`, `--kator-on-overlay-muted`, `--kator-on-overlay-accent`, `--kator-overlay-accent-hover`, `--kator-safezone-{fill,border}`, `--kator-meter-{low,mid,hot,peak}`, `--kator-backdrop-scrim`, `--kator-shadow-{popover,modal}` | `PreviewMonitor.tsx:1355,1389` bypasses `--kator-overlay-plate` / `--kator-on-overlay` with hardcoded `#000` / `#e5e7eb`. |
| Semantic status | `--kator-status-{success,warning,danger,info}` + `-bg` + `-border` | All 4 semantic triplets pass WCAG AA on their `-bg` surfaces in both dark (`6.47:1`–`8.63:1`) and light (`6.38:1`–`7.55:1`). |
| Tracks & speakers | `--kator-track-{video,audio,overlay,captions}` + `-bg`, `--kator-waveform-{bg,fill}`, `--kator-speaker-1..6` | Cleanly themed across dark and light; speaker tokens used dynamically via inline CSS var `--kator-cue-speaker`. |
| Typography | `--kator-font-sans`, `--kator-font-caption`, `--kator-size-{page,heading,large,title,base,small,micro}` | **Gap:** No `--kator-font-weight-{regular,medium,semibold}` or `--kator-line-height-*` (especially Khmer-safe line-height). `--kator-font-caption` loads only Bold `700`. |
| Spacing & radii | `--kator-space-1..4` (`4,8,12,16px`), `--kator-radius-{sm,md,lg,dialog}` (`4,6,8,16px`) | **Drift:** Guidelines specify `4,8,12,16,20,24,32px` spacing (so `editor.css` writes `calc(1.5 * var(--kator-space-4))` and `calc(2 * var(--kator-space-4))`) and `3,4,6,8px` radii (so `editor.css` hardcodes `3px` and `2px`). |
| Layout geometry | `--kator-header-height` (`44px`), `--kator-statusbar-height` (`26px`), `--kator-media-width` (`240px`), `--kator-inspector-width` (`320px`) | `--kator-statusbar-height` is **dead** (no status bar exists). `--kator-media-width` (`240px`) conflicts with `LAYOUT_LIMITS.mediaWidth.default` (`272px`) and guidelines (`280px`). |

### 2.2 Missing, conflicting, and runtime tokens

- **Missing design tokens:**
  1. **Control height scale:** `--kator-control-sm` (`28px`), `--kator-control-md` (`32px`), `--kator-control-lg` (`40px`) — currently `22/23/24/26/28/32/36/40px` are hardcoded in `50+` CSS lines.
  2. **Icon size scale:** `--kator-icon-{xs,sm,md,lg}` (`12, 16, 20, 24px`) — currently `10, 12, 13, 14, 15, 16, 18, 28` px are passed ad-hoc in TSX.
  3. **Extended spacing:** `--kator-space-5` (`20px`), `--kator-space-6` (`24px`), `--kator-space-8` (`32px`) to eliminate `calc(1.5 * var(--kator-space-4))` (`24px`) and `calc(2 * var(--kator-space-4))` (`32px`) in `primitives.css` & `editor.css`.
  4. **Global overlay `z-index` scale:** `--kator-z-{overlay,popover,modal,toast}` for shared global overlays only — keep domain-specific timeline/preview internal stacking (`playhead`, `clip`, `trim`, `drop-target`, preview layers) local to `editor.css` (currently 23 hardcoded `z-index` declarations from `1` to `40`).
  5. **Motion tokens:** `--kator-duration-fast` (`120ms`), `--kator-duration-normal` (`160ms`), `--kator-ease-standard` — currently hardcoded `120ms`, `140ms`, `180ms`, `220ms`.
  6. **Local token leakage:** `--kator-settings-rail` / `--kator-settings-active-page` (`editor.css:2691-2697`) and `--kator-modal-inset` / `--kator-modal-control-border` (`primitives.css:621-626`) are defined locally on component classes rather than in `tokens.css`. *(Resolved 2026-12-31: `--kator-settings-rail` and `--kator-settings-active-page` were removed; Settings now references semantic surface tokens directly, uses shared bordered lists with dividers on every page, and `design-system.test.tsx` guards the surface and list rules.)*
- **Intentional runtime variables (keep local to editor, not design tokens):** `--kator-slider-pct`, `--kator-cue-speaker`, `--kator-stage-ratio`, `--kator-stage-aspect`, `--kator-stage-px`, `--kator-caption-bottom`, `--kator-caption-color`, `--kator-caption-size`.

---

## 3. Component Inventory

### 3.1 Shared primitives ([`apps/web/src/ui/primitives.tsx`](../apps/web/src/ui/primitives.tsx))

| Primitive | Underlying SDK / DOM | Variants / Sizes | Current Consumers | Notes / Gaps |
| --- | --- | --- | --- | --- |
| `Button` | `@ui-sdk/react/button` | `primary`, `secondary`, `ghost`, `danger`; `sm` (`26px`), `md` (`32px`) | `EditorShell`, `MediaPanel`, `PreviewMonitor`, `TimelinePanel`, `ClipInspector`, `CaptionsPanel`, `TemplateComposer`, `AgentChatPanel`, `ProposalReviewPanel`, `FileBrowser`, `ImportDialog`, `ExportDialog`, `SettingsDialog`, `ProjectStart` | Missing `export` variant (forces `.kator-export-btn` / `.kator-header-export-btn` overrides); `sm` is `26px` instead of `28px`; lacks `lg` (`40px`); `aria-pressed` rule breaks `primary` fill (F-07). |
| `IconButton` | `Button` + `.kator-btn--icon` (`28px`) | `ghost` default | `Modal` (close), `ClipInspector`, `CaptionsPanel`, `AgentChatPanel`, `PreviewMonitor` (`MuteButton`) | `EditorShell`, `MediaPanel`, `TimelinePanel`, `FileBrowser` bypass `IconButton` by passing `className="kator-btn--icon"` to `Button` or `ToggleButton`. |
| `ToggleButton` | `@ui-sdk/react/toggle` | `primary`..`danger`; `sm`, `md` | `EditorShell`, `MediaPanel`, `RightPanel`, `PreviewMonitor`, `TimelinePanel`, `CaptionsPanel` | Shares `.kator-btn` base; `kator-header-icon-toggle[aria-pressed='true']` overrides pressed styling. |
| `Tabs` | `@ui-sdk/react/tabs` | Single visual style + optional `dot` | `EditorShell` (`SidebarTabs`), `RightPanel` | Styled inconsistently by `.kator-sidebar-tabs` vs `.kator-right-panel__bar` overrides in `editor.css`. |
| `Segmented` | Native `<div role="group">` + `<button>` | Single style | `ClipInspector`, `CaptionsPanel`, `ExportDialog`, `SettingsDialog` | Re-styled separately inside `.kator-modal`, `.kator-settings__row`, and `.kator-captions__style`. |
| `PanelHeader` | Semantic `<div/h2>` | `title`, `subtitle`, `badge`, `actions` | `MediaPanel` only | Bypassed by `AgentPanel` (`.kator-agent-panel__bar`) and `RightPanel`. |
| `SplitHandle` | Native `<div role="separator">` | `vertical`, `horizontal` | Unused directly (replaced by `ResizableDivider`) | Legacy pre-`@ui-sdk/react/resizable` splitter still exported in `primitives.tsx`. |
| `ResizableGroup` / `ResizablePane` / `ResizableDivider` | `@ui-sdk/react/resizable` | `horizontal`, `vertical` | `EditorShell` | `.kator-resizable-pane { overflow: hidden }` clips non-portaled popovers (F-01). |
| `Modal` | `@ui-sdk/react/dialog` | `sm` (`400px`), `md` (`520px`), `lg` (`760px`) | `EditorShell` (`Projects`), `ProjectStart` (`Open folder`), `ImportDialog`, `ExportDialog`, `SettingsDialog` | `SettingsDialog` strips header/body padding via CSS and skips `footer` slot; `ExportDialog` / `FileBrowser` override dialog width (`440px` / `680px`). |
| `Select` | `@ui-sdk/react/select` | `sm` (`26px`), `md` (`28px`) | `PreviewMonitor`, `StageSettings`, `TemplateComposer`, `AgentChatPanel`, `FileBrowser`, `SettingsDialog` | `sm` (`26px`) and `md` (`28px`) mismatch `Button` `sm`/`md` (`26px`/`32px`). |
| `Input` | `@ui-sdk/react/input` | Single size | `ProjectStart`, `MediaPanel`, `TemplateComposer`, `ExportDialog`, `SettingsDialog` | Bypassed by `CaptionsPanel` Find/Replace; overridden by `shell.css` (`28px`) vs `.kator-modal` (`36px`). |
| `NumberInput` | `@ui-sdk/react/number-input` | `26px` height + `+/-` | `TemplateComposer` only | Hardcodes `26px` height & `68px` width; unused elsewhere. |
| `NumberField` | Native `<label>` + `<input>` | Soft inline-label box (`28px`) | `ClipInspector` | Bypassed by `StageSettings` (which duplicates `.kator-field-box` markup manually because `NumberField` lacks `aria-invalid` / `aria-describedby` / `inputMode="numeric"`). |
| `RangeField` | Native `<input type="range">` + `<input>` | Slider + `.kator-field-box` | `ClipInspector`, `CaptionsPanel` | Hardcodes `68px minmax(0,1fr) 66px` grid; slider is `16px` tall. |
| `CheckField` | Native `<input type="checkbox">` | `24px` height | `ClipInspector`, `ImportDialog` | Native browser checkbox with `accent-color: var(--kator-accent)`. |
| `StatusBadge` | Native `<span>` | `neutral`, `success`, `warning`, `danger`, `info` | `EditorShell`, `MediaPanel`, `RightPanel`, `TimelinePanel`, `AgentPanel`, `ProposalReviewPanel`, `PreviewMonitor`, `ExportDialog`, `SettingsDialog`, `App` | Bypassed by `AgentChatPanel` proposal status pill (`.kator-chat-proposal__status`) and `ProjectStatus` save state. |
| `EmptyState` | Native `<div>` | Left-aligned (centered modifier unused) | `MediaPanel`, `RightPanel`, `TimelinePanel`, `CaptionsPanel`, `AgentPanel`, `ProposalReviewPanel` | Bypassed by `PreviewMonitor` onboarding (`.kator-preview-onboarding`) and `AgentChatPanel` empty/disconnected view. |
| `ContextMenuGroup` / `ContextMenuTrigger` | `@ui-sdk/react/menu` | `default`, `danger`, `separator` | `EditorShell`, `MediaPanel`, `PreviewMonitor`, `TimelinePanel` | `icon` prop exists on `ContextMenuEntry` and `.kator-menu-item__icon` exists in CSS, but `ContextMenuGroup` **never renders `entry.icon`**! |

### 3.2 Icons ([`apps/web/src/ui/icons.tsx`](../apps/web/src/ui/icons.tsx))

46 Phosphor icon wrappers (`bold` weight for UI, `fill` for transport) + `KatorMark`. **Inconsistency:** TSX callers pass 8 distinct sizes (`10, 12, 13, 14, 15, 16, 18, 28`), whereas [`docs/09-ux-ui-guidelines.md`](09-ux-ui-guidelines.md#L54) specifies `12, 16, 20, 24, 32/48`. Specifically, `13px`, `14px`, `15px`, `18px`, `28px` are non-standard sizes. *(Resolved 2026-12-31: `IconProps['size']` now accepts only `12, 16, 20, 24, 32, 48`, all callers use the scale, and `design-system.test.tsx` guards it.)*

### 3.3 Missing canonical patterns (needed vs. out-of-scope)

- **Needed (used in >= 2 places today):**
  1. `Popover` wrapper (using `@ui-sdk/react/popover` or portal positioning) — needed immediately for `TimelinePanel` (`Add title`) and `EditorShell` (`ProjectStatus`).
  2. `DropdownMenu` wrapper — `TimelinePanel` (`AddTrackMenu`) currently imports `@ui-sdk/react/menu` directly because `primitives.tsx` only exports `ContextMenuGroup`.
  3. `Section` (foldable inspector/panel section) — currently `InspectorSection.tsx` lives in `editor/`, while `CaptionsPanel` falls back to native `<details>`.
  4. `SearchField` — `.kator-search-field` is duplicated in `MediaPanel` and `SettingsDialog` with raw `<span className="kator-search-field__icon">`.
  5. `Field` / `InlineError` / `Notice` — `.kator-form-error`, `.kator-form-notice`, `.kator-settings__error`, `.kator-stage-settings__error`, `.kator-template-composer__error` repeat identical error/notice styles.
  6. `Progress` — `ExportDialog` builds `.kator-export-popover__progress*` locally.
- **Keep lightweight / CSS-only (do NOT over-abstract):**
  - Flex spacer: replace `.kator-modal__spacer` misuse in `CaptionsPanel` with a simple CSS utility class (`.kator-spacer { flex: 1 1 auto; }`), not a `<Spacer>` React component.
  - Domain geometry: keep `TimelinePanel` track lanes/clips/ruler/playhead, `PreviewTransform` handles, `PictureMasks`, `AudioLevelMeter`, `filmstrip.tsx`, and `waveform.ts` in `editor/`.

---

## 4. CSS Conflict Register

Analysis of `apps/web/src/ui/shell.css` (removed in PR E) (199 lines), [`primitives.css`](../apps/web/src/ui/primitives.css) (996 lines), [`editor.css`](../apps/web/src/editor/editor.css) (3,044 lines), and [`reel.css`](../apps/web/src/editor/reel.css) (1,066 lines) — **5,305 non-token CSS lines** (`745` distinct selectors):

| Conflict / Selector | Files & Lines | Competing Rules & Symptom | Proposed Resolution |
| --- | --- | --- | --- |
| `.kator-input` | `shell.css:146` vs `primitives.css:347` vs `editor.css:2737` vs `reel.css:428,470,848` | `shell.css` sets `height: 28px`, `border: 1px solid border-subtle`, `bg: surface-control`. `primitives.css` sets `min-height: 28px`, `bg: surface-input`, **leaving `height: 28px` active**! Meanwhile `.kator-modal .kator-input` overrides to `height: 36px; font-size: 14px`. Clips Khmer subscripts in `28px` inputs (`Find`, `ProjectStart`). | Delete `shell.css` input/btn rules; define `sm` (`28px`) / `md` (`32px`) / `lg` (`36px` or `40px`) size props on `Input` with Khmer-safe line-height/padding. |
| `.kator-btn`, `.kator-btn--primary`, `.kator-btn:disabled` | `shell.css:162-182` vs `primitives.css:6-105` | `shell.css` duplicates base button styles (`height: 28px`) which `primitives.css` partially overrides (`min-height: 26px` for `--sm`), creating subtle specificity traps. | Remove all `.kator-btn*` rules from `shell.css`. |
| `.kator-btn[aria-pressed='true']` vs `.kator-btn--primary` | `primitives.css:84` vs `primitives.css:48` | Equal specificity `(0,2,0)`; `.kator-btn[aria-pressed='true']` comes later and overwrites `Button variant="primary"` with `--kator-surface-selected` and `--kator-accent` text (`Before` button in `ProposalReviewPanel`). | First establish intended `Before`/`After` selection semantics (`Segmented` vs non-primary toggle) before changing `.kator-btn[aria-pressed='true']`. |
| `.kator-header-export-btn`, `.kator-export-btn` | `editor.css:152-169` vs `primitives.css:48` | Overrides `variant="primary"` background with `--kator-export` (lime). | Add first-class `variant="export"` on `Button` and remove ad-hoc overrides. |
| `.kator-header-icon-toggle` | `editor.css:121-130` vs `primitives.css:42,84` | Duplicates `.kator-btn--icon` (`28px`) and overrides `[aria-pressed='true']` fill to `--kator-surface-control` instead of `--kator-surface-selected`. | Use `IconButton` / `ToggleButton` with unified pressed semantics. |
| `.kator-tabs`, `.kator-tab` | `primitives.css:154-199` vs `editor.css:230-240` vs `editor.css:2456-2485` | `primitives.css` styles underline/bar tabs; `.kator-sidebar-tabs` turns them into full-width segmented pills; `.kator-right-panel__bar` strips borders/background and shrinks height to `24px`. | Introduce explicit `Tabs` variants (`segmented` vs `compact`/`bar`) instead of parent-class overrides. |
| `.kator-segmented` & `button` | `primitives.css:879-915` vs `primitives.css:742-763` vs `editor.css:2869-2876,2984` vs `reel.css:577-584` | Four separate restylings of `.kator-segmented` across Modal, Settings, Settings mobile media query, and Captions. | Support `size="sm" \| "md"` and `fit="content" \| "stretch"` props on `Segmented`. |
| `.kator-modal__spacer` | `primitives.css:771` vs `reel.css:394` vs `CaptionsPanel.tsx:504,632` | Modal footer flex spacer is reused inside `CaptionsPanel` toolbars (`Add at playhead` bar & script filter bar). | Replace toolbar usage with a simple CSS `.kator-spacer` utility (no React component needed). |
| `.kator-panel-header__actions > .kator-btn--icon` | `editor.css:304` vs `primitives.css:148` | Container query hides icon actions at `<= 215px` (unused by `MediaPanel`, whose action is `Import` text button). | Remove dead rule or move responsive policy into `MediaPanel`. |
| `.kator-scrub-slider` | `editor.css:710-780` vs `primitives.css:798` | Slider component styling lives in `editor.css` while `RangeField` lives in `primitives.tsx`. | Co-locate `Slider` / `RangeField` CSS in `ui/`. |
| `.kator-settings*` duplicate rules | `editor.css:2700,2873,2950,2984` | Repeated `.kator-settings-dialog .kator-modal__header` and `.kator-settings__row .kator-segmented button` blocks in base and `@media (max-width: 560px)`. | Consolidate settings dialog layout rules cleanly. |
| `.kator-timeline-title-popover` | `editor.css:1924` vs `primitives.css:271` | Absolute positioning inside `.kator-resizable-pane { overflow: hidden }` clips the entire popover (F-01). | Replace with portaled `@ui-sdk/react` `Popover`. |
| Repeated form error/notice classes | `reel.css:13-27` vs `editor.css:2672,2910` | `.kator-form-error`, `.kator-stage-settings__error`, `.kator-settings__error`, `.kator-template-composer__error` repeat identical danger text styling. | Consolidate into shared `InlineError` / `.kator-form-error`. |
| Dead CSS classes (`16`) | `shell.css`, `editor.css`, `primitives.css` | `.kator-shell`, `.kator-statusbar`, `.kator-brand`, `.kator-panel--right`, `.kator-panel-title`, `.kator-header-nav*` (3), `.kator-agent-section*` (2), `.kator-chat-settings`, `.kator-media-controls__search`, `.kator-preview-transport__fps`, `.kator-select--compact`, `.kator-empty-state--centered`, `.kator-menu-item__icon`. | Prune unused selectors in PR E (render `entry.icon` in `ContextMenuGroup` so `.kator-menu-item__icon` works!). |

---

## 5. Rendered Visual Audit (12/12 Screens)

All 12 required screen groups were captured live in headless Chromium across `dark` and `light` themes at `1920×1080`, `1280×800`, and `900×670`: `23` distinct `stateId`s (`22` required states × 6 theme/viewport matrix combinations = `132` deterministic captures, plus `1` optional best-effort mid-export capture `10b-export-running` at `dark`/`1280×800` = `133` capture files in the recorded run, with count `132–133` depending on export timing; SHA-256 checksums, actual PNG dimensions, and DOM geometry telemetry are recorded in [capture-manifest.json](evidence/design-audit/capture-manifest.json)).

### 5.1 Screen coverage matrix

| # | Screen | Dark & Light | `1920` / `1280` / `900` | Key visual & DOM findings |
| --- | --- | --- | --- | --- |
| 1 | Project start & selector | Yes | Yes | Standalone `ProjectStart` renders `28px` `.kator-input` + `26px` button; inside `Modal` (`Projects`) the exact same component renders `36px` `.kator-input` + `14px` font (`F-10`). |
| 2 | Main editor workspace | Yes | Yes | Clean tonal hierarchy in dark/light; `900×670` wraps preview transport to 2 rows and wraps media filter pills (`F-12`). |
| 3 | Media panel — grid & list | Yes | Yes | **P1:** In list view, `+` insert button overlaps right-aligned duration text (`4[+]s`, `F-03`). Grid/List toggle buttons are `24×24px`; filter pills are `23px` tall (`F-11`). |
| 4 | Preview & playback controls | Yes | Yes | **P1:** At `900×670` in Script Table mode, `00:00:00.000` overflows and collides with `Safe` (`F-02`). Play button (`32×32px`) is clean; transport wraps at `<= 540px`. |
| 5 | Timeline & track controls | Yes | Yes | **P0:** `Add title` popover is completely clipped above `overflow: hidden` pane (`F-01`). Track lock/eye/mute/close toggles are `22×22px` (`F-11`). |
| 6 | Clip inspector & property fields | Yes | Yes | `NumberField` pairs and `RangeField` align well, though `Covered areas` mask `X/Y/W/H` row clips at bottom of default scroll height; section headers differ from `CaptionsPanel` (`F-13`). |
| 7 | Captions & script table | Yes | Yes | **P1:** Khmer `្ក` subscript clips inside `28px` `Find` input; mixed Khmer (`700` bold) + Latin (`400` regular) weight mismatch (`F-06`). Opening `Style` + `Find` crushes side subtitle list (`F-12`). |
| 8 | Agent chat & proposal review | Yes | Yes | **P1:** `[aria-pressed='true']` overrides `Before` primary button (`F-07`). Chat status pill bypasses `StatusBadge`; `ProposalReviewPanel` & checkpoints still use legacy `.kator-surface-box` and raw `button.kator-btn`. |
| 9 | Import & file browser | Yes | Yes | Clean dialog layout across all 3 viewports and both themes. `FileBrowser` entries use raw `<button>` rows (`aria-pressed`), and `ImportDialog` puts `CheckField` + status + primary `Button` in `Modal` `footer`. |
| 10 | Export dialog & progress | Yes | Yes | **P1:** Once export completes and mounts `<video className="kator-export__player">`, the primary `Download` button is clipped below `.kator-modal__body` fold at `1280×800` and `900×670` (`F-04`). |
| 11 | Settings dialog | Yes | Yes | Strong overall layout (`40px` search, clear rail, light/dark/system parity), but skips `Modal` `footer` slot (`Connect & Apply` is inside `.kator-settings__content`) and hides modal header title. |
| 12 | Empty, loading, error & disconnected | Yes | Yes | **P1:** Light-mode disconnected `KatorMark` renders `#171916` on `#000000` (`1.19:1`, `F-05`). Missing media cue (`Media`, `Timeline`, `Preview`) is clear and consistent. |

### 5.2 Annotated visual evidence

![Project start standalone vs Modal drift](evidence/design-audit/01-project-start-context-drift.png)

![Populated workspace in dark and light themes](evidence/design-audit/02-workspace-dark-light-standard.png)

![900x670 stress viewport transport wrap and P1 timecode collision](evidence/design-audit/03-compact-stress-900x670.png)

![P0 clipped Add Title popover above timeline pane](evidence/design-audit/04-title-popover-clipped-p0.png)

![Media list insert overlap and Clip Inspector fields](evidence/design-audit/05-media-list-overlap-and-inspector.png)

![Khmer typography clipping, weight mismatch, and crushed subtitle list](evidence/design-audit/06-khmer-typography-and-subtitles.png)

![Agent chat proposal card and Proposal Review pressed override](evidence/design-audit/07-agent-and-proposal-review.png)

![Dialogs comparison: Import, clipped Export Download, and Settings](evidence/design-audit/08-dialogs-import-export-settings.png)

![Disconnected light-mode mark contrast bug and missing media states](evidence/design-audit/09-disconnected-light-mark-bug.png)

---

## 6. Component Adoption Matrix

| Screen / Module | Shared Primitives Used | Bypassed / Raw Controls | Contextual / Legacy Coupling |
| --- | --- | --- | --- |
| `EditorShell.tsx` | `Button`, `ToggleButton`, `Tabs`, `Modal`, `StatusBadge`, `ContextMenuGroup`, `Resizable*` | Raw `<button>` for `ProjectStatus`; `Button`+`.kator-header-icon-toggle` instead of `IconButton`; hand-rolled popover | `.kator-header-export-btn` overrides `Button primary`; `.kator-sidebar-tabs` overrides `Tabs` |
| `ProjectStart.tsx` | `Button`, `Input`, `Modal` | Raw `<input type="radio">` format cards; raw `<button>` recent project rows | Affected by `shell.css` `.kator-input` (`28px`) standalone vs `.kator-modal .kator-input` (`36px`) |
| `MediaPanel.tsx` | `Button`, `ToggleButton`, `Input`, `PanelHeader`, `EmptyState`, `StatusBadge`, `ContextMenuGroup` | Raw `<button>` filter pills (`23px`), media cards, and floating `+` insert (`22px`); `ToggleButton`+`.kator-btn--icon` | `.kator-media-card__insert` overlaps `.kator-media-card__duration` in list view |
| `PreviewMonitor.tsx` | `Button`, `ToggleButton`, `Select`, `StatusBadge`, `ContextMenuGroup` | Raw `<input type="range">` scrub slider; `Button` instead of `IconButton` for transport; custom `.kator-preview-onboarding` | Inline `style` hardcodes `#000`, `rgba(0,0,0,0.75)`, `#e5e7eb` on contact-sheet scrub overlay |
| `TimelinePanel.tsx` | `Button`, `ToggleButton`, `EmptyState`, `StatusBadge`, `ContextMenuGroup` | **Direct `@ui-sdk/react/menu` import** (`AddTrackMenu`); raw `<button>` track toggles (`22px`); raw `<input type="range">` zoom; raw `<div role="dialog">` title popover | `.kator-timeline-title-popover` clipped by `.kator-resizable-pane` (`F-01`); `style={{ padding: 'var(--kator-space-3)' }}` |
| `ClipInspector.tsx` | `Button`, `IconButton`, `NumberField`, `RangeField`, `CheckField`, `Segmented` | `InspectorSection` lives in `editor/` rather than `ui/` | `RangeField` grid hardcodes `68px` label |
| `StageSettings.tsx` | `Select`, `InspectorSection` | Hand-rolls `.kator-field-box` + `<input>` instead of `NumberField` | `.kator-stage-settings__error` duplicates `.kator-form-error` |
| `CaptionsPanel.tsx` | `Button`, `IconButton`, `ToggleButton`, `EmptyState`, `RangeField`, `Segmented` | Raw `<input>` in Find/Replace & CueRow times/speaker; raw `<textarea>`; raw `<button>` cue number & color swatches; native `<details>` for `Style` | Borrows `.kator-modal__spacer` twice in toolbars |
| `TemplateComposer.tsx` | `Button`, `Input`, `NumberInput`, `Select` | Uses `NumberInput` (`26px` +/- stepper) unlike `ClipInspector`/`StageSettings` (`NumberField`) | Local `.kator-template-composer__error` / `__notice` |
| `AgentPanel.tsx` & `AgentChatPanel.tsx` | `Button`, `IconButton`, `Select`, `EmptyState`, `StatusBadge` | Custom `.kator-agent-panel__bar` instead of `PanelHeader`; raw `<button>` suggestion chips; raw `<textarea>`; custom `.kator-chat-proposal__status` pill | Custom empty state instead of `EmptyState` |
| `ProposalReviewPanel.tsx` & `App.tsx` | `Button`, `EmptyState`, `StatusBadge` | Two `Button`s instead of `Segmented` for Before/After; raw `<button className="kator-btn">` for `Restore`, `Rollback Recovery`, `Complete Commit` | Uses legacy `.kator-surface-box` & `.kator-stack` from `shell.css`; inline `style={{ justifyContent: ... }}` |
| `ImportDialog.tsx` & `FileBrowser.tsx` | `Modal`, `Button`, `CheckField`, `Select` | `FileBrowser` uses raw `<button>` directory/file rows (`aria-pressed`); `Button`+`.kator-btn--icon` | Overrides `.kator-modal__spacer` inside `reel.css` |
| `ExportDialog.tsx` | `Modal`, `Button`, `Input`, `Segmented`, `StatusBadge` | `<a className="kator-btn kator-btn--primary kator-btn--md">` instead of link-capable `Button`; custom progress bar | `.kator-export-btn` lime override; `.kator-export__player` pushes `Download` below fold |
| `SettingsDialog.tsx` | `Modal`, `Button`, `Input`, `Segmented`, `Select`, `StatusBadge` | Raw `<button>` nav items (`40px`); omits `Modal` `footer` | Heavy CSS overrides on `.kator-modal__header` / `.kator-modal__body`; local `--kator-settings-*` tokens |

---

## 7. Accessibility, Khmer Typography, Documentation & Performance Audit

### 7.1 Contrast & target sizes

- **WCAG 2.1 AA calculations from [`tokens.css`](../apps/web/src/ui/tokens.css):**
  - Dark mode passes `>= 5.0:1` across all core text/surface pairs (`--kator-text-muted` on `--kator-surface-selected` = `5.72:1`; Export `#171916` on `#d3ef8d` = `13.90:1`).
  - Light mode passes on primary text (`11.39:1`–`17.93:1`) and status badges (`6.38:1`–`7.55:1`), **but `--kator-text-muted` (`#595959`) on `--kator-surface-selected` (`#cecece`) is `4.45:1` (`< 4.5:1`)** (`F-08`, independently confirmed), and **light `KatorMark` (`#171916`) on `#000000` preview stage is `1.19:1`** (`F-05`).
- **Interactive target sizes (observed via Chromium DOM audit):**
  - `22×22px`: `.kator-track-toggle`, `.kator-media-card__insert`, `.kator-swatch`
  - `23px` height: `.kator-media-filter`
  - `24px` height: `.kator-right-panel__bar .kator-tab`, `.kator-media-view-switch .kator-btn--icon`, `.kator-inspector-section__toggle`, `.kator-segmented button`, `.kator-cue__time`
  - `26px` height: `.kator-btn--sm` (used by almost all toolbar & panel actions), `.kator-select-trigger--sm`, `.kator-number-input`
  - `16px` height: `.kator-scrub-slider`, `.kator-timeline-zoom-slider`
  - Only modal inputs (`36px`), `Settings` nav/search (`40px`), `md` buttons (`32px`), and transport buttons (`32px`) meet `>= 32px`.

### 7.2 Keyboard & ARIA

- `PreviewMonitor.tsx:1541-1560` already renders a keyboard-accessible seek slider (`<input type="range" className="kator-scrub-slider kator-preview-seek" aria-label="Scrub playhead">`), hidden via `opacity: 0` until `:focus-visible`, while `TimelineRuler` handles pointer scrubbing. Verify `.kator-preview-seek` keyboard/screen-reader discoverability and behavior before adding any new scrub control.
- `MediaPanel` nests `.kator-media-card__insert` as a sibling button inside `role="listbox"` without arrow-key roving focus.
- `EditorShell` global Spacebar capture skips `.kator-sidebar-trigger` and `.kator-sidebar-tabs`, but future tab/toolbar wrappers must remain compatible with `isTextEntryTarget` and modal `[aria-modal="true"]` checks.
- `ContextMenuGroup` accepts `icon` on entries and defines `.kator-menu-item__icon`, yet never renders icons inside menu items.

### 7.3 Khmer typography & mixed-script readiness

- **Separate UI readability from caption-rendering parity (`F-06`):** `reel.css:3-10` loads only `NotoSansKhmer-Bold.ttf` (`font-weight: 700`) under `'Kator Caption Khmer'` with `unicode-range: U+1780-17FF, U+19E0-19FF, U+200B-200D`. [`THIRD_PARTY_NOTICES.md`](../THIRD_PARTY_NOTICES.md) and [`BRAND.md`](../BRAND.md) explicitly pin unmodified `NotoSansKhmer-Bold.ttf` (SIL OFL 1.1) for FFmpeg/libass caption export parity, so PR B–D must **not** alter exported subtitle rendering or replace the pinned caption font without a separate decision. Instead, improve UI input/list readability independently (e.g., UI input clearance, line-height, and matching UI font pairing where needed).
- **Vertical clipping (`F-06`):** Khmer consonant stacks (`្ក`, `្ត`, vowel signs above/below) clip at `height: 28px` in `.kator-input` (`shell.css`). Inputs supporting Khmer need `min-height >= 32px` (or `line-height >= 1.5` with vertical padding and `height: auto`).

### 7.4 Documentation drift ([`docs/09-ux-ui-guidelines.md`](09-ux-ui-guidelines.md))

| Guideline rule | Current codebase reality |
| --- | --- |
| Controls: `28px` compact, `32px` default, `40px` prominent | `Button sm` is `26px`, `md` is `32px`; `40px` is only ad-hoc in Settings; `22/23/24px` used widely |
| Timecode: `14px` tabular (`--kator-size-large`) | `.kator-preview-timecode` uses `12px` (`--kator-size-base`, `editor.css:701`) |
| Left column: initially `280px`; each panel has its own header | `--kator-media-width: 240px`, `LAYOUT_LIMITS.mediaWidth.default: 272px`; `AgentPanel` omits `PanelHeader` |
| No status bar (owner decision 2026-12-09) | `--kator-statusbar-height` & `.kator-statusbar` remain in `tokens.css` & `shell.css` |
| Icons: `12, 16, 20, 24, 32/48px` | TSX uses `10, 12, 13, 14, 15, 16, 18, 28px` |

### 7.5 Playback performance boundary

`EditorShell.tsx:1507-1511` dispatches `{ type: 'set_playhead', time }` at top-level shell state on every playback tick, re-rendering `EditorShell`, `PreviewMonitor`, `TimelinePanel`, and `RightPanel`. Today this avoids lagging playback **only** because leaf panels are manually wrapped in `memo()` (`EditorHeader`, `SidebarTabs`, `MediaPanel`, `RightPanel`, `InspectorBody`, `TimelinePanel`, `TransportButtons`, `SafeZoneToggle`, `ZoomSelect`, `AddTrackMenu`, `SnapToggle`, `CueRow`) and verified by [`playback-rerender.test.tsx`](../apps/web/src/editor/playback-rerender.test.tsx). **Consolidation constraint:** PR B–D must not break stable callback references or remove `memo()` boundaries around static subtrees while normalizing primitives.

---

## 8. Design-System Contract (Canonical Rules for PR A.1–E)

1. **Architecture & minimalism:** Keep all shared UI inside `apps/web/src/ui/` (`tokens.css`, `primitives/`, `patterns/`, `icons.tsx`, and a dev-only Vite gallery). Do **not** add Storybook, a 5th workspace package, React wrappers for simple CSS spacers, or wrappers around timeline geometry / preview transform overlays.
2. **Accent & theme polarity:**
   - Primary accent (`--kator-accent`): neutral `#F0F0F0` (dark) / `#171717` (light).
   - Export accent (`--kator-export`): lime `#D3EF8D` reserved strictly for the Export trigger (`Button variant="export"`) and `KatorMark` chevron.
   - `KatorMark` on always-dark stage surfaces (`--kator-stage-canvas`) must use `--kator-on-overlay` / `--kator-chalk` rather than theme-inverted `--kator-carbon`.
   - Support `dark`, `light`, and `system` equally; all text/surface pairs must meet WCAG AA (`>= 4.5:1` normal text, `>= 3:1` large/non-text).
3. **Control sizing & spacing scale:**
   - Standardize interactive controls to `compact` (`sm = 28px`), `default` (`md = 32px`), and `prominent` (`lg = 40px` for modal primary inputs/nav). Minimum hit area `>= 28×28px` (use invisible hit expansion where visual icon badges like track toggles stay dense).
   - Extend spacing tokens with `20, 24, 32px` (`--kator-space-5, -6, -8`) and radii `3, 4, 6, 8, 16px`.
   - Standardize icon sizes to `12, 16, 20, 24px` (mapping `14`/`15` -> `16` or `12`, `18` -> `16`/`20`).
   - Standardize global overlay layers (`--kator-z-overlay`, `--kator-z-popover`, `--kator-z-modal`, `--kator-z-toast`) in `tokens.css` without forcing domain-specific timeline/preview internal stacking into global tokens.
4. **Khmer & mixed-script text contract:**
   - Never lock text inputs to fixed `height: 28px`; use `min-height` (`>= 28px` compact, `>= 32px` default) with `line-height: 1.5` so Khmer subscripts (`្ក`, `្ត`) never clip.
   - Keep UI readability improvements separate from FFmpeg/libass caption-rendering parity; do not unintentionally change exported subtitles.
5. **Overlays & portaling:**
   - Use portals selectively where clipping or viewport positioning requires them (e.g., `TimelinePanel` `Add title` popover inside `overflow: hidden` panes, dropdown menus, modal dialogs)—not indiscriminately for every overlay.
6. **Single-source styling (no contextual overrides):**
   - Remove `shell.css` completely once legacy classes are migrated.
   - Variant, size, and state differences (e.g., `Button variant="export"`, `Tabs variant="segmented" | "bar"`, `Segmented size="sm" | "md"`) live on primitive props—never parent selectors like `.kator-modal .kator-input` or `.kator-settings__row .kator-segmented`.
   - Establish intended `Before`/`After` selection semantics (`Segmented` vs non-primary toggle) before changing `.kator-btn[aria-pressed='true']`.
7. **Baseline & test discipline:**
   - Preserve `playback-rerender.test.tsx` and `@ui-sdk/react` `agent.snapshot()`/`agent.act()` naming invariants (`ui-sdk-integration.test.tsx`).
   - Review changed screenshot baselines **incrementally** in each migration PR (`PR A.1`, `PR B`, `PR C`, `PR D`, `PR E`) rather than accumulating all baseline updates until `PR E`.

---

## 9. Prioritized Migration Plan (PR A.1–E)

### Dependency order

```
PR A (this audit, reproducibility manifest & contract)
  └─▶ PR A.1 (critical layout/overlay defects + regression tests)
        └─▶ PR B (tokens, primitives, patterns, Vite dev gallery)
              ├─▶ PR C (workspace shell, ProjectStart, MediaPanel, Import/Export/Settings dialogs)
              └─▶ PR D (PreviewMonitor, TimelinePanel, Inspector, Captions/ScriptTable, Agent/Review)
                    └─▶ PR E (delete shell.css & dead CSS, update docs, a11y/perf pass, final verification)
```

### PR A.1 — Critical layout & overlay defects (immediate, before PR B)
- **Scope:**
  - `F-01` (**P0**): Move `TimelinePanel` `Add title` popover to a portaled `@ui-sdk/react` `Popover` (or unclipped overlay) so `Title` composer is visible and clickable above the timeline.
  - `F-02` (**P1**): Fix `900×670` Script Table preview timecode collision (`overflow: hidden` / layout containment in `.kator-preview-transport__side`).
  - `F-04` (**P1**): Keep the completed `ExportDialog` `Download` action consistently visible without scrolling `.kator-modal__body` below the fold (e.g., move primary `Download` into modal footer or bound `.kator-export__player` height).
  - `F-05` (**P1**): Fix light-mode `KatorMark` contrast (`1.19:1` -> passing) on the dark disconnected preview stage.
  - Add Playwright/Vitest regression tests for each fix and review any changed baselines incrementally.

### PR B — Design-system foundation & dev-only gallery
- **Scope:**
  - Normalize `tokens.css` (control heights `28/32/40px`, spacing `20/24/32px`, `3px` radius, global overlay `--kator-z-*`, motion tokens, light `--kator-text-muted` fix for `>= 4.5:1` on selected, remove `--kator-statusbar-height` & unused `--kator-graphite`).
  - Finalize `Before`/`After` selection semantics (`F-07`), add `Button` `variant="export"`, `Input` Khmer-safe `min-height` + `SearchField`, `Select`/`Segmented` size parity, `NumberField` `aria-invalid`/`aria-describedby` support, `ContextMenuGroup` icon rendering, CSS `.kator-spacer` utility (no React `<Spacer>`), and shared `Popover`, `DropdownMenu`, `Section`, `InlineError`/`Notice`, `Progress`.
  - Add a **dev-only component gallery** entry in existing Vite (`?gallery=1` or `/gallery.html` gated by `import.meta.env.DEV`) showing all variants, sizes, dark/light themes, keyboard focus, error states, and mixed Khmer/English text.
  - Add Vitest + Playwright component checks and review any incremental baseline changes.

### PR C — Workspace shell, Media & Dialogs consolidation
- **Scope:**
  - `EditorShell`: adopt `IconButton` in header, `Button variant="export"` for Export, preserve `playback-rerender.test.tsx`.
  - `ProjectStart`: unify standalone and modal input/button sizing (`F-10`), replace raw radio/list styling with consistent tokens/components.
  - `MediaPanel`: fix list-view `+` insert overlap (`F-03`), upgrade `23px`/`24px` switches/pills to `28px` / `ToggleButton` / `Segmented`, improve `listbox` keyboard semantics (`F-09`).
  - `ImportDialog` / `FileBrowser` / `SettingsDialog` / `ExportDialog`: unify `Modal` footer pattern, remove `.kator-modal` contextual overrides.
  - Review changed screenshots incrementally.

### PR D — Editing experience (Preview, Timeline, Inspector, Subtitles, Agent/Review)
- **Scope:**
  - `PreviewMonitor`: adopt `IconButton` for transport, move scrub overlay inline hex colors to tokens (`F-14`), verify `.kator-preview-seek` keyboard behavior (`F-09`), evaluate `14px` timecode token alignment.
  - `TimelinePanel`: replace direct `@ui-sdk/react/menu` with shared `DropdownMenu`, expand `22px` track toggle hit targets to `>= 28px`.
  - `StageSettings` & `ClipInspector`: migrate `StageSettings` to `NumberField` + `InlineError`, reconcile `TemplateComposer` `NumberInput` vs `NumberField`, ensure `Covered areas` fields scroll cleanly.
  - `CaptionsPanel`: fix Khmer `Find` input clipping (`F-06`) without altering exported subtitle rendering parity, replace `<details>` with `Section`, unify `Find` inputs on `Input`, prevent side list crushing when `Style` + `Find` are open (`F-12`).
  - `AgentPanel` / `AgentChatPanel` / `ProposalReviewPanel` / `App.tsx`: adopt `PanelHeader` in `AgentPanel`, `StatusBadge` in `ProposalCard`, `Segmented` for `Before`/`After` (`F-07`), and replace `.kator-surface-box` + raw `button.kator-btn` in `App.tsx`.
  - Review changed screenshots incrementally.
- **Documented PR D exceptions:**
  - **Compact track-row toggles (`F-11`, `TimelinePanel.tsx` / `editor.css`)**: `.kator-track-toggle` remains `22×22px` so Lock/Hide/Mute/Remove toggles fit inside `40px` minimum-height track rows without clipping or crowding the track label, while preserving `:focus-visible` outlines and keyboard access.
  - **Media stage scrub overlay (`F-14`, `PreviewMonitor.tsx`)**: The contact-sheet scrub overlay (`data-contact-sheet-overlay="true"`) retains fixed dark canvas colors (`#000`, `rgba(0, 0, 0, 0.85)`, `rgba(0, 0, 0, 0.75)`, `#e5e7eb`) because it renders directly on the black video stage regardless of light/dark UI theme.
  - **Stage dimensions (`StageSettings.tsx`)**: Retains `.kator-field-box` paired `W`/`H` inputs with `<InlineError>` rather than `NumberField` so invalid cross-field dimensions (`16..7680px`) report explicit validation errors instead of clamping silently on blur.
  - **Agent chat status & context pill (`AgentChatPanel.tsx`)**: `.kator-chat-proposal__status` is migrated to shared `<StatusBadge>` in PR E; `.kator-chat-context-pill` is retained as a composer-scoped selection chip rather than `StatusBadge` because it displays ephemeral clip/media context inside the prompt box rather than workflow status.

### PR E — Cleanup, documentation reconciliation & final quality gate
- **Completed** (evidence: [docs/evidence/design-system-pre/verification.md](evidence/design-system-pre/verification.md)):
  - Deleted `apps/web/src/ui/shell.css` (migrating base reset and active `.kator-muted`/`.kator-num`/`.kator-stack`/`.kator-row`/`.kator-field` utilities into `primitives.css`, removing `.kator-surface-box`), migrated `.kator-chat-proposal__status` onto `<StatusBadge>`, and removed obsolete `.kator-chat-proposal__status*` CSS from `editor.css`.
  - Removed the remaining unconsumed selectors/tokens: `.kator-agent-section*`, `.kator-chat-settings`, `.kator-preview-transport__fps`, `.kator-empty-state--centered` and `--kator-graphite` from `tokens.css` (brand source `assets/brand/tokens.css` unchanged).
  - Reconciled [`docs/09-ux-ui-guidelines.md`](09-ux-ui-guidelines.md) with the implemented primitive inventory, `22×22px` compact track-toggle exception (`F-11`), dev-only `?gallery=1` playground, and CSS consistency guardrails.
  - Verified dark/light themes, Khmer typography, `22×22px` track-toggle spacing (`>= 2px` gap), CSS token/selector guardrails, production bundle exclusion of the dev gallery, `40/40` approved baselines, unit/server/performance/playback-isolation suites (`43` web files / `295` tests; `37` server files / `363` tests plus `3` skipped files), and all `75` Playwright Chromium E2E tests.
