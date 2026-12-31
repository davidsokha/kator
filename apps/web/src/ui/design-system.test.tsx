// @vitest-environment jsdom
import fs from 'node:fs';
import path from 'node:path';
import { useState } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { ScissorsIcon } from './icons.js';
import * as IconExports from './icons.js';
import {
  EDITOR_GROUPS,
  EDITOR_INVENTORY,
  GALLERY_PAGES,
  ICON_INVENTORY,
  PRIMITIVE_INVENTORY,
  editorComponentsForGroup,
  galleryPageFromSearch,
} from './gallery/inventory.js';
import {
  Button,
  Chip,
  ChipButton,
  ContextMenuGroup,
  ContextMenuTrigger,
  DropdownMenu,
  InlineError,
  Input,
  Modal,
  Notice,
  NumberField,
  Popover,
  Progress,
  RangeField,
  SearchField,
  Section,
  Segmented,
  StatusBadge,
  SwitchField,
  Tabs,
  ToggleButton,
} from './primitives.js';
import { ComponentGallery } from './gallery/ComponentGallery.js';
import { ProjectStart } from '../editor/ProjectStart.js';
import { isDevGalleryRequested } from './gallery/route.js';

function hexLuminance(hex: string): number {
  const clean = hex.replace('#', '');
  const nums = [0, 2, 4].map((offset) => {
    const channel = parseInt(clean.slice(offset, offset + 2), 16) / 255;
    return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * nums[0]! + 0.7152 * nums[1]! + 0.0722 * nums[2]!;
}

function contrastRatio(a: string, b: string): number {
  const la = hexLuminance(a);
  const lb = hexLuminance(b);
  const lighter = Math.max(la, lb);
  const darker = Math.min(la, lb);
  return (lighter + 0.05) / (darker + 0.05);
}

function readToken(cssBlock: string, name: string): string {
  const match = new RegExp(`${name}:\\s*(#[0-9a-fA-F]{6}|[^;]+);`).exec(cssBlock);
  if (!match?.[1]) throw new Error(`Missing CSS token ${name}`);
  return match[1].trim();
}

beforeAll(() => {
  HTMLElement.prototype.showPopover = function () {};
  HTMLElement.prototype.hidePopover = function () {};
  Element.prototype.getAnimations ??= () => [];
  Element.prototype.scrollIntoView ??= () => {};
  Element.prototype.checkVisibility ??= () => true;
  document.head.append(
    Object.assign(document.createElement('style'), {
      textContent: '[popover] { display: block !important }',
    }),
  );
});

afterEach(() => {
  cleanup();
});

describe('PR B tokens and CSS consistency', () => {
  const tokensCss = fs.readFileSync(path.resolve(__dirname, 'tokens.css'), 'utf8');
  const primitivesCss = fs.readFileSync(path.resolve(__dirname, 'primitives.css'), 'utf8');
  const galleryCss = fs.readFileSync(path.resolve(__dirname, 'gallery/gallery.css'), 'utf8');
  const editorCss = fs.readFileSync(path.resolve(__dirname, '../editor/editor.css'), 'utf8');
  const reelCss = fs.readFileSync(path.resolve(__dirname, '../editor/reel.css'), 'utf8');
  const startHeroVisualCss = fs.readFileSync(
    path.resolve(__dirname, '../editor/start-hero-visual.css'),
    'utf8',
  );
  const localAiCss = fs.readFileSync(
    path.resolve(__dirname, '../editor/local-ai/local-ai.css'),
    'utf8',
  );

  it('defines canonical sizing, spacing, icon, motion, and overlay z-index tokens', () => {
    expect(readToken(tokensCss, '--kator-control-sm')).toBe('28px');
    expect(readToken(tokensCss, '--kator-control-md')).toBe('32px');
    expect(readToken(tokensCss, '--kator-control-lg')).toBe('40px');
    expect(readToken(tokensCss, '--kator-space-5')).toBe('20px');
    expect(readToken(tokensCss, '--kator-space-6')).toBe('24px');
    expect(readToken(tokensCss, '--kator-space-8')).toBe('32px');
    expect(readToken(tokensCss, '--kator-radius-xs')).toBe('3px');
    expect(readToken(tokensCss, '--kator-icon-xs')).toBe('12px');
    expect(readToken(tokensCss, '--kator-icon-sm')).toBe('16px');
    expect(readToken(tokensCss, '--kator-icon-md')).toBe('20px');
    expect(readToken(tokensCss, '--kator-icon-lg')).toBe('24px');
    expect(readToken(tokensCss, '--kator-icon-xl')).toBe('32px');
    expect(readToken(tokensCss, '--kator-icon-2xl')).toBe('48px');
    expect(readToken(tokensCss, '--kator-z-overlay')).toBe('100');
    expect(readToken(tokensCss, '--kator-z-popover')).toBe('200');
    expect(readToken(tokensCss, '--kator-z-modal')).toBe('300');
    expect(readToken(tokensCss, '--kator-z-toast')).toBe('400');
    const fontSizes = [
      '--kator-size-hero',
      '--kator-size-page',
      '--kator-size-heading',
      '--kator-size-large',
      '--kator-size-title',
      '--kator-size-base',
      '--kator-size-small',
      '--kator-size-micro',
    ].map((sizeToken) => Number.parseInt(readToken(tokensCss, sizeToken), 10));
    for (const px of fontSizes) {
      expect(px % 2, 'type sizes must use even px values').toBe(0);
    }
    expect([...new Set(fontSizes)].sort((a, b) => b - a)).toEqual([28, 20, 16, 14, 12]);
    expect(tokensCss).not.toContain('--kator-statusbar-height');
    expect(tokensCss).not.toContain('--kator-graphite');
  });

  it('keeps every icon size on the shared scale', () => {
    const allowed = new Set<number>(IconExports.ICON_SIZES);
    const scale = [...allowed].sort((a, b) => a - b);
    expect(scale).toEqual([12, 16, 20, 24, 32, 48]);
    const iconTokens = ['xs', 'sm', 'md', 'lg', 'xl', '2xl'].map((name) =>
      Number.parseInt(readToken(tokensCss, `--kator-icon-${name}`), 10),
    );
    expect(iconTokens).toEqual(scale);

    const root = path.resolve(__dirname, '..');
    const offenders: string[] = [];
    for (const file of collectTsxFiles(root)) {
      const source = fs.readFileSync(file, 'utf8');
      for (const match of source.matchAll(/\bsize=\{(\d+)\}/g)) {
        const value = Number.parseInt(match[1]!, 10);
        if (!allowed.has(value)) {
          const line = source.slice(0, match.index).split('\n').length;
          offenders.push(`${path.relative(root, file)}:${line} size={${value}}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it('stacks Settings surfaces from the workspace base up toward the user', () => {
    const rule = (selector: string) => {
      const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const body = new RegExp(`${escaped}\\s*\\{([^}]*)\\}`).exec(editorCss)?.[1] ?? '';
      expect(body, `Missing ${selector}`).not.toBe('');
      return body;
    };
    expect(editorCss).not.toContain('--kator-settings-rail');
    expect(editorCss).not.toContain('--kator-settings-active-page');
    expect(rule('.kator-settings-dialog')).toMatch(
      /background-color:\s*var\(--kator-surface-base\)/,
    );
    expect(rule('.kator-settings__sidebar')).toMatch(
      /background-color:\s*var\(--kator-surface-subtle\)/,
    );
    expect(rule('.kator-settings__nav-item:hover')).toMatch(
      /background-color:\s*var\(--kator-surface-hover\)/,
    );
    expect(rule(".kator-settings__nav-item[aria-current='page']")).toMatch(
      /background-color:\s*var\(--kator-surface-selected\)/,
    );
    for (const selector of [
      '.kator-settings__row',
      '.kator-settings__card',
      '.kator-local-model',
      '.kator-provider-item',
    ]) {
      expect(rule(selector), selector).toMatch(/background-color:\s*transparent/);
    }
    for (const selector of [
      '.kator-settings__row',
      '.kator-settings__card',
      '.kator-local-model',
      '.kator-provider-list',
      '.kator-provider-item',
      '.kator-shortcuts dl',
      ".chat-edit-mode [role='group']",
      '.kator-runtime__process-list',
    ]) {
      expect(rule(selector), selector).toMatch(/border:\s*1px solid var\(--kator-border-subtle\)/);
    }
    for (const selector of [
      '.kator-settings__card > .kator-settings__row + .kator-settings__row',
      '.kator-settings__card > .kator-local-models:not(:first-child)',
      '.kator-settings__card > .kator-local-models > .kator-local-model + .kator-local-model',
      '.kator-provider-list > .kator-provider-item + .kator-provider-item',
      '.kator-shortcuts__row + .kator-shortcuts__row',
      '.chat-edit-mode .kator-btn + .kator-btn',
      '.kator-runtime__process-row + .kator-runtime__process-row',
    ]) {
      expect(rule(selector), selector).toMatch(
        /border-top:\s*1px solid var\(--kator-border-subtle\)/,
      );
    }
    for (const selector of ['.kator-provider-panel__code', '.kator-provider-row__icon']) {
      expect(rule(selector), selector).toMatch(
        /background-color:\s*var\(--kator-surface-control\)/,
      );
    }
  });

  it('removes legacy shell.css and conflicting button, input, and statusbar rules', () => {
    expect(fs.existsSync(path.resolve(__dirname, 'shell.css'))).toBe(false);
    expect(primitivesCss).toMatch(/\.kator-section__body\[hidden\]\s*\{[^}]*display:\s*none;/);
    expect(primitivesCss).not.toMatch(/\.kator-modal\s+\.kator-segmented\b/);
    expect(primitivesCss).not.toMatch(/\.kator-surface-box\b/);
    expect(editorCss).not.toMatch(/\.kator-surface-box\b/);
    expect(editorCss).not.toMatch(/\.kator-chat-proposal__status\b/);
    expect(editorCss).not.toMatch(/\.kator-agent-section\b/);
    expect(editorCss).not.toMatch(/\.kator-chat-settings\b/);
    expect(editorCss).not.toMatch(/\.kator-preview-transport__fps\b/);
    expect(primitivesCss).not.toMatch(/\.kator-empty-state--centered\b/);
    expect(editorCss).not.toMatch(/\.kator-header-export-btn\b/);
    expect(editorCss).not.toMatch(/\.kator-header-icon-toggle\b/);
    expect(editorCss).not.toMatch(/\.kator-media-view-switch\b/);
    expect(editorCss).not.toMatch(/\.kator-project-status__popover\b/);
    expect(editorCss).not.toMatch(/\.kator-settings__search\s+\.kator-input\b/);
  });

  it('prevents hardcoded UI color literals and new conflicting base selectors outside tokens.css/primitives.css', () => {
    const cssWithoutComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '');
    const colorLiteral = /#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?)\(/g;

    for (const [name, content] of [
      ['primitives.css', primitivesCss],
      ['gallery.css', galleryCss],
      ['editor.css', editorCss],
      ['reel.css', reelCss],
      ['start-hero-visual.css', startHeroVisualCss],
      ['local-ai.css', localAiCss],
    ] as const) {
      const matches = cssWithoutComments(content).match(colorLiteral) ?? [];
      expect(matches, `Unexpected raw color literals in ${name}`).toEqual([]);
    }

    // Documented exceptions isolated to editor.css until PR E cleanup:
    // - .kator-section-label: form/fieldset label spacing (PR E)
    // - .kator-panel-header__actions (> .kator-btn--icon): @container narrow-rail hide rule
    const allowedTransitionalSelectors = new Set([
      '.kator-section-label',
      '.kator-panel-header__actions',
    ]);
    const barePrimitiveSelector =
      /^\s*(\.(?:kator-btn|kator-input|kator-select|kator-number-input|kator-tabs|kator-segmented|kator-search-field|kator-popover|kator-section|kator-inline-error|kator-notice|kator-progress|kator-chip|kator-badge|kator-panel-header|kator-empty|kator-modal|kator-menu-item|kator-context-menu|kator-statusbar|kator-shell)[a-z0-9_-]*)\b/gm;

    for (const [name, content] of [
      ['editor.css', editorCss],
      ['reel.css', reelCss],
    ] as const) {
      const offenders = [...cssWithoutComments(content).matchAll(barePrimitiveSelector)]
        .map((match) => match[1]!)
        .filter((selector) => !allowedTransitionalSelectors.has(selector));
      expect(offenders, `Conflicting base selectors found in ${name}`).toEqual([]);
    }
  });

  it('keeps control corner radius independent of size variants and unifies button and input radii', () => {
    expect(primitivesCss).not.toMatch(
      /\.kator-(?:btn|input|select-trigger|number-input|segmented)--(?:sm|md|lg)\s*\{[^}]*border-radius/,
    );
    expect(primitivesCss).not.toMatch(/\.kator-segmented--lg\s+button\s*\{[^}]*border-radius/);
    for (const selector of [
      /^\.kator-btn\s*\{([^}]*)\}/m,
      /\.kator-input,\s*\.kator-select,\s*\.kator-textarea\s*\{([^}]*)\}/,
      /\.kator-number-input\s*\{([^}]*)\}/,
      /\.kator-select-trigger\s*\{([^}]*)\}/,
      /\.kator-field-box\s*\{([^}]*)\}/,
    ]) {
      const rule = selector.exec(primitivesCss)?.[1] ?? '';
      expect(rule).toMatch(/border-radius:\s*var\(--kator-radius-lg\)/);
    }
    const previewPlayRule = /\.kator-preview-play\s*\{([^}]*)\}/.exec(editorCss)?.[1] ?? '';
    expect(previewPlayRule).not.toMatch(/border-radius/);
    const segmentedRule = /^\.kator-segmented\s*\{([^}]*)\}/m.exec(primitivesCss)?.[1] ?? '';
    expect(segmentedRule).toMatch(/border-radius:\s*var\(--kator-radius-lg\)/);
    const segmentedBtnRule =
      /^\.kator-segmented\s+button\s*\{([^}]*)\}/m.exec(primitivesCss)?.[1] ?? '';
    expect(segmentedBtnRule).toMatch(/border-radius:\s*var\(--kator-radius-md\)/);
    const tabRule = /^\.kator-tab\s*\{([^}]*)\}/m.exec(primitivesCss)?.[1] ?? '';
    expect(tabRule).toMatch(/border-radius:\s*var\(--kator-radius-md\)/);
    expect(tabRule).toMatch(/white-space:\s*nowrap/);
    expect(primitivesCss).toMatch(
      /\.kator-tabs--segmented\s+\.kator-tab\[aria-selected='true'\][\s\S]*?background-color:\s*var\(--kator-surface-active\)/,
    );
    expect(primitivesCss).toMatch(
      /\.kator-segmented\s+button\[aria-pressed='true'\]\s*\{[^}]*background-color:\s*var\(--kator-surface-active\)/,
    );
    expect(primitivesCss).toMatch(
      /\.kator-search-field__input::-webkit-search-cancel-button\s*\{[^}]*appearance:\s*none;/,
    );
    expect(primitivesCss).toMatch(/\.kator-search-field__clear\s*\{[^}]*opacity:\s*0;/);
    expect(primitivesCss).toMatch(
      /\.kator-search-field:hover\s+\.kator-search-field__clear[\s\S]*?opacity:\s*1;/,
    );
  });

  it('renders danger buttons with a solid bright red fill and white text', () => {
    const danger = /\.kator-btn--danger\s*\{([^}]*)\}/.exec(primitivesCss)?.[1] ?? '';
    const dangerHover =
      /\.kator-btn--danger:hover:not\(:disabled\)(?::not\(\[data-disabled\]\))?\s*\{([^}]*)\}/.exec(
        primitivesCss,
      )?.[1] ?? '';
    expect(danger).toMatch(/background-color:\s*var\(--kator-status-danger-solid\)/);
    expect(danger).toMatch(/color:\s*var\(--kator-on-danger\)/);
    expect(dangerHover).toMatch(/background-color:\s*var\(--kator-status-danger-solid-hover\)/);
    expect(dangerHover).toMatch(/color:\s*var\(--kator-on-danger\)/);
  });

  it('meets WCAG AA (>= 4.5:1) for light and dark text-muted on selected surfaces and Export CTA', () => {
    const [darkSection, lightSection = ''] = tokensCss.split(":root[data-theme='light']");
    const darkMuted = readToken(darkSection!, '--kator-text-muted');
    const darkSelected = readToken(darkSection!, '--kator-surface-selected');
    const lime = readToken(darkSection!, '--kator-lime');
    const carbon = readToken(darkSection!, '--kator-carbon');
    const lightMuted = readToken(lightSection, '--kator-text-muted');
    const lightSelected = readToken(lightSection, '--kator-surface-selected');
    const lightBase = readToken(lightSection, '--kator-surface-base');
    const lightElevated = readToken(lightSection, '--kator-surface-elevated');

    expect(contrastRatio(darkMuted, darkSelected)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(lightMuted, lightSelected)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(lightMuted, lightBase)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(lightMuted, lightElevated)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(carbon, lime)).toBeGreaterThanOrEqual(4.5);
  });

  it('styles unified chips with the medium radius, variants, tones, and interactive states', () => {
    expect(primitivesCss).toMatch(
      /\.kator-chip\s*\{[^}]*border-radius:\s*var\(--kator-radius-md\)/,
    );
    for (const variant of ['subtle', 'caption']) {
      expect(primitivesCss).toContain(`.kator-chip--${variant}`);
    }
    for (const tone of ['soft', 'gray', 'success', 'warning', 'danger', 'info', 'overlay']) {
      expect(primitivesCss).toContain(`.kator-chip--${tone}`);
    }
    expect(primitivesCss).toMatch(/\.kator-chip--button\[aria-pressed='true'\]/);
    expect(primitivesCss).toMatch(/\.kator-chip--button:focus-visible/);
  });

  it('keeps semantic status colors vivid and accessible in both themes', () => {
    const [darkSection, lightSection = ''] = tokensCss.split(":root[data-theme='light']");
    const surfaces = [
      '--kator-surface-base',
      '--kator-surface-elevated',
      '--kator-surface-subtle',
      '--kator-surface-control',
      '--kator-surface-hover',
      '--kator-surface-selected',
      '--kator-surface-input',
      '--kator-surface-menu',
    ];
    for (const section of [darkSection!, lightSection]) {
      for (const status of ['success', 'warning', 'danger', 'info']) {
        const text = readToken(section, `--kator-status-${status}`);
        const bg = readToken(section, `--kator-status-${status}-bg`);
        expect(contrastRatio(text, bg)).toBeGreaterThanOrEqual(4.5);
        for (const surface of surfaces) {
          expect(contrastRatio(text, readToken(section, surface))).toBeGreaterThanOrEqual(4.5);
        }
      }
      const solid = readToken(section, '--kator-status-danger-solid');
      const solidHover = readToken(section, '--kator-status-danger-solid-hover');
      const onDanger = readToken(section, '--kator-on-danger');
      const input = readToken(section, '--kator-surface-input');
      expect(contrastRatio(onDanger, solid)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(onDanger, solidHover)).toBeGreaterThanOrEqual(4.5);
      expect(
        contrastRatio(readToken(section, '--kator-status-danger-border'), input),
      ).toBeGreaterThanOrEqual(3);
    }
  });
});

describe('PR B normalized primitives and shared patterns', () => {
  it('supports Button export/lg variants, Input sizes/invalid, and SearchField clearing', () => {
    const onSearch = vi.fn();
    render(
      <div>
        <Button variant="export" size="lg">
          Export reel
        </Button>
        <ToggleButton pressed>Pressed</ToggleButton>
        <Input
          ariaLabel="Title input"
          size="lg"
          invalid
          ariaDescribedBy="err-1"
          value="ខ្ញុំស្រឡាញ់"
          onValueChange={() => {}}
        />
        <SearchField ariaLabel="Search items" size="sm" value="Khmer" onValueChange={onSearch} />
        <SearchField ariaLabel="Search items md" size="md" value="" onValueChange={onSearch} />
        <SearchField ariaLabel="Search items lg" size="lg" value="" onValueChange={onSearch} />
        <NumberField
          label="W"
          ariaLabel="Stage width"
          value={1080}
          invalid
          ariaDescribedBy="err-1"
          inputMode="numeric"
          onCommit={() => {}}
        />
        <InlineError id="err-1">Invalid dimensions</InlineError>
        <Notice tone="warning">Lock active</Notice>
      </div>,
    );

    const exportBtn = screen.getByRole('button', { name: 'Export reel' });
    expect(exportBtn.className).toContain('kator-btn--export');
    expect(exportBtn.className).toContain('kator-btn--lg');

    const titleInput = screen.getByLabelText('Title input');
    expect(titleInput.className).toContain('kator-input--lg');
    expect(titleInput.getAttribute('aria-invalid')).toBe('true');
    expect(titleInput.getAttribute('aria-describedby')).toBe('err-1');

    const widthInput = screen.getByLabelText('Stage width');
    expect(widthInput.getAttribute('aria-invalid')).toBe('true');
    expect(widthInput.getAttribute('inputmode')).toBe('numeric');

    expect(screen.getByRole('searchbox', { name: 'Search items' }).className).toContain(
      'kator-input--sm',
    );
    expect(screen.getByRole('searchbox', { name: 'Search items md' }).className).toContain(
      'kator-input--md',
    );
    expect(screen.getByRole('searchbox', { name: 'Search items lg' }).className).toContain(
      'kator-input--lg',
    );

    fireEvent.click(screen.getByRole('button', { name: 'Clear search' }));
    expect(onSearch).toHaveBeenCalledWith('');
    expect(screen.getByRole('alert').textContent).toBe('Invalid dimensions');
    expect(screen.getByRole('status').textContent).toBe('Lock active');
  });

  it('toggles SwitchField via @ui-sdk/react Switch with accessible state', () => {
    const onSwitch = vi.fn();
    function SwitchHarness() {
      const [enabled, setEnabled] = useState(false);
      return (
        <SwitchField
          label="Auto-duck music"
          checked={enabled}
          onChange={(next) => {
            setEnabled(next);
            onSwitch(next);
          }}
        />
      );
    }
    render(<SwitchHarness />);
    const sw = screen.getByRole('switch', { name: 'Auto-duck music' });
    expect(sw.getAttribute('aria-checked')).toBe('false');
    fireEvent.click(sw);
    expect(sw.getAttribute('aria-checked')).toBe('true');
    expect(onSwitch).toHaveBeenCalledWith(true);
  });

  it('connects a SwitchField description and toggles from its label', () => {
    const onSwitch = vi.fn();
    render(
      <SwitchField
        label="Download updates automatically"
        description="Installs only when you restart."
        checked={false}
        onChange={onSwitch}
      />,
    );
    const sw = screen.getByRole('switch', { name: 'Download updates automatically' });
    const describedBy = sw.getAttribute('aria-describedby') ?? '';
    expect(document.getElementById(describedBy)?.textContent).toBe(
      'Installs only when you restart.',
    );
    fireEvent.click(screen.getByText('Download updates automatically'));
    expect(onSwitch).toHaveBeenCalledWith(true);
  });

  it('renders increment tick marks and snaps typed values on RangeField with showTicks', () => {
    const onCommit = vi.fn();
    render(
      <RangeField
        label="Scale"
        value={100}
        min={50}
        max={200}
        step={25}
        unit="%"
        showTicks
        onChange={() => {}}
        onCommit={onCommit}
      />,
    );
    const ticks = document.querySelectorAll('.kator-range-field__tick');
    expect(ticks).toHaveLength(7);
    const exactInput = screen.getByLabelText('Scale, exact value') as HTMLInputElement;
    fireEvent.change(exactInput, { target: { value: '118' } });
    fireEvent.keyDown(exactInput, { key: 'Enter' });
    expect(onCommit).toHaveBeenCalledWith(125);
  });

  it('scrubs NumberField value when dragging horizontally on its label', () => {
    const onCommit = vi.fn();
    render(
      <NumberField label="X" ariaLabel="Position X" value={0} unit="px" onCommit={onCommit} />,
    );
    const label = document.querySelector('.kator-field-box__scrub') as HTMLElement;
    const input = screen.getByLabelText('Position X') as HTMLInputElement;
    fireEvent.pointerDown(label, { button: 0, clientX: 100, pointerId: 1 });
    fireEvent.pointerMove(label, { clientX: 120, pointerId: 1 });
    expect(input.value).toBe('10');
    fireEvent.pointerUp(label, { pointerId: 1 });
    expect(onCommit).toHaveBeenCalledWith(10);
  });

  it('supports Tabs variants, Segmented sizes, Section toggling, Progress, and Popover focus return', () => {
    function Harness() {
      const [open, setOpen] = useState(false);
      return (
        <div>
          <Tabs
            ariaLabel="Mode tabs"
            variant="segmented"
            items={[
              { id: 'a', label: 'A', panelId: 'pa' },
              { id: 'b', label: 'B', panelId: 'pb' },
            ]}
            activeId="a"
            onSelect={() => {}}
          />
          <Segmented
            ariaLabel="Compare"
            size="md"
            fit="content"
            value="after"
            options={[
              { value: 'before', label: 'Before' },
              { value: 'after', label: 'After' },
            ]}
            onChange={() => {}}
          />
          <Section title="Details" defaultOpen>
            <span>Section body</span>
          </Section>
          <Progress ariaLabel="Render" label="Rendering" value={42} />
          <Progress ariaLabel="Idle probe" value={null} />
          <DropdownMenu
            triggerLabel="More"
            ariaLabel="More options"
            items={[
              { id: 'split', label: 'Split', icon: <ScissorsIcon size={16} />, onSelect: () => {} },
            ]}
          />
          <ContextMenuGroup
            items={() => [
              { id: 'cut', label: 'Cut', icon: <ScissorsIcon size={16} />, onSelect: () => {} },
            ]}
          >
            <ContextMenuTrigger payload="row">
              <div>Target</div>
            </ContextMenuTrigger>
          </ContextMenuGroup>
          <Popover
            open={open}
            onOpenChange={setOpen}
            triggerLabel="Open sample"
            ariaLabel="Sample popover"
          >
            <button type="button" onClick={() => setOpen(false)}>
              Inside action
            </button>
          </Popover>
        </div>
      );
    }

    render(<Harness />);
    expect(screen.getByRole('tablist', { name: 'Mode tabs' }).className).toContain(
      'kator-tabs--segmented',
    );
    expect(screen.getByRole('group', { name: 'Compare' }).className).toContain(
      'kator-segmented--md',
    );
    expect(screen.getByRole('group', { name: 'Compare' }).className).toContain(
      'kator-segmented--content',
    );

    const sectionToggle = screen.getByRole('button', { name: 'Details' });
    const sectionBody = document.getElementById(sectionToggle.getAttribute('aria-controls')!);
    expect(sectionToggle.getAttribute('aria-expanded')).toBe('true');
    expect(sectionBody?.hidden).toBe(false);
    fireEvent.click(sectionToggle);
    expect(sectionToggle.getAttribute('aria-expanded')).toBe('false');
    expect(sectionBody?.hidden).toBe(true);

    expect(screen.getByRole('progressbar', { name: 'Render' }).getAttribute('aria-valuenow')).toBe(
      '42',
    );
    expect(
      screen.getByRole('progressbar', { name: 'Idle probe' }).getAttribute('aria-valuenow'),
    ).toBeNull();

    const trigger = screen.getByRole('button', { name: 'Open sample' });
    fireEvent.click(trigger);
    const inside = screen.getByRole('button', { name: 'Inside action' });
    expect(document.activeElement).toBe(inside);
    // Internal controlled action restores focus to trigger just like Escape.
    fireEvent.click(inside);
    expect(screen.queryByRole('dialog', { name: 'Sample popover' })).toBeNull();
    expect(document.activeElement).toBe(trigger);

    fireEvent.click(trigger);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Inside action' }));
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Sample popover' })).toBeNull();
    expect(document.activeElement).toBe(trigger);

    fireEvent.click(trigger);
    const outsideButton = screen.getByRole('button', { name: 'More options' });
    fireEvent.pointerDown(outsideButton);
    expect(screen.queryByRole('dialog', { name: 'Sample popover' })).toBeNull();
    expect(document.activeElement).not.toBe(trigger);
  });

  it('renders Chip variants/tones, composes StatusBadge on Chip, and toggles ChipButton', () => {
    const onPressedChange = vi.fn();
    render(
      <div>
        <Chip variant="subtle" tone="success">
          4.0s
        </Chip>
        <Chip variant="caption" tone="overlay">
          Stage label
        </Chip>
        <StatusBadge
          tone="warning"
          variant="caption"
          icon={<ScissorsIcon size={12} />}
          label="Draft timing"
        />
        <ChipButton tone="soft" pressed={false} onPressedChange={onPressedChange}>
          Video 3
        </ChipButton>
      </div>,
    );

    const valueChip = screen.getByText('4.0s');
    expect(valueChip.className).toContain('kator-chip');
    expect(valueChip.className).toContain('kator-chip--subtle');
    expect(valueChip.className).toContain('kator-chip--success');

    const overlayChip = screen.getByText('Stage label');
    expect(overlayChip.className).toContain('kator-chip--caption');
    expect(overlayChip.className).toContain('kator-chip--overlay');

    const statusBadge = screen.getByText('Draft timing').closest('.kator-chip');
    expect(statusBadge?.className).toContain('kator-badge');
    expect(statusBadge?.className).toContain('kator-chip--caption');
    expect(statusBadge?.className).toContain('kator-chip--warning');

    const filter = screen.getByRole('button', { name: 'Video 3' });
    expect(filter.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(filter);
    expect(onPressedChange).toHaveBeenCalledWith(true);
  });
});

function collectTsxFiles(dir: string): string[] {
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .flatMap((entry) => {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) return collectTsxFiles(file);
      return entry.isFile() && entry.name.endsWith('.tsx') && !entry.name.includes('.test.')
        ? [file]
        : [];
    })
    .sort();
}

describe('Dev-only ComponentGallery gating and rendering', () => {
  it('keeps Khmer gallery samples as complete clusters without dangling coeng marks', () => {
    const source = fs.readFileSync(path.resolve(__dirname, 'gallery/ComponentGallery.tsx'), 'utf8');
    expect(source).not.toMatch(/(?:^|[\s·])\u17d2/u);
  });

  it('inventories every shared primitive, icon wrapper, and editor component file', () => {
    const primitivesSource = fs.readFileSync(path.resolve(__dirname, 'primitives.tsx'), 'utf8');
    const exportedPrimitives = [...primitivesSource.matchAll(/^export function (\w+)/gm)]
      .map((match) => match[1]!)
      .filter((name) => name !== 'buttonClassName' && name !== 'chipClassName');
    expect(new Set(PRIMITIVE_INVENTORY.map((entry) => entry.name))).toEqual(
      new Set(exportedPrimitives),
    );
    const pages = new Set(GALLERY_PAGES.map((page) => page.id));
    for (const entry of PRIMITIVE_INVENTORY) {
      expect(pages.has(entry.page)).toBe(true);
    }

    const iconExports = Object.entries(IconExports)
      .filter(
        ([name, value]) =>
          typeof value === 'function' && name.endsWith('Icon') && name !== 'ProviderIcon',
      )
      .map(([name]) => name);
    expect(new Set(ICON_INVENTORY.map((entry) => entry.name))).toEqual(new Set(iconExports));

    const editorSources = new Set(EDITOR_INVENTORY.map((entry) => entry.source));
    const editorDir = path.resolve(__dirname, '../editor');
    for (const file of collectTsxFiles(editorDir)) {
      const relative = path.relative(editorDir, file).split(path.sep).join('/');
      expect(editorSources.has(`apps/web/src/editor/${relative}`), relative).toBe(true);
    }
    for (const group of EDITOR_GROUPS) {
      expect(editorComponentsForGroup(group.id).length).toBeGreaterThan(0);
    }
    for (const entry of EDITOR_INVENTORY) {
      expect(
        fs.existsSync(path.resolve(__dirname, '../../../..', entry.source)),
        entry.source,
      ).toBe(true);
    }
  });

  it('maps gallery page query parameters and renders each page in DEV', () => {
    expect(galleryPageFromSearch('?gallery=1&page=forms')).toBe('forms');
    expect(galleryPageFromSearch('?gallery=1&page=missing')).toBeNull();

    render(<ComponentGallery />);
    expect(screen.getByRole('heading', { name: /Kator Design System Gallery/ })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Foundations & tokens' })).toBeTruthy();

    const navigate = (label: string, heading: string) => {
      fireEvent.click(screen.getByRole('button', { name: label }));
      expect(screen.getByRole('heading', { name: heading })).toBeTruthy();
    };
    navigate('Actions & Buttons', 'Actions & Buttons');
    expect(screen.getByRole('link', { name: 'Link button md' })).toBeTruthy();
    navigate('Forms & Inputs', 'Forms & Inputs');
    expect(screen.getByRole('searchbox', { name: 'Search Khmer and English sm' })).toBeTruthy();
    navigate('Chips & Badges', 'Chips & Badges');
    expect(screen.getByText('Saved', { selector: '.kator-chip' })).toBeTruthy();
    navigate('Navigation & Layout', 'Navigation & Layout');
    expect(screen.getByText('Resizable layout')).toBeTruthy();
    expect(screen.getByRole('separator', { name: 'Gallery split handle' })).toBeTruthy();
    navigate('Overlays & Feedback', 'Overlays & Feedback');
    expect(screen.getByRole('button', { name: 'Open Popover' })).toBeTruthy();
    navigate('Icons', 'Icon inventory');
    expect(document.querySelectorAll('.kator-gallery__icon').length).toBe(ICON_INVENTORY.length);
    navigate('Editor Inventory', 'Editor UI inventory');
    expect(screen.getByText('EditorShell', { selector: 'code' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Light' }));
    expect(document.documentElement.dataset['theme']).toBe('light');
    fireEvent.click(screen.getByRole('button', { name: 'Dark' }));
    expect(document.documentElement.dataset['theme']).toBe('dark');
  });
});

describe('PR D editing experience consolidation', () => {
  it('F-07: Segmented supports per-option disabled state with unambiguous aria-pressed selection', () => {
    const onChange = vi.fn();
    render(
      <Segmented
        ariaLabel="Preview comparison"
        value="before"
        options={[
          { value: 'before', label: 'Before' },
          { value: 'after', label: 'After', disabled: true },
        ]}
        onChange={onChange}
      />,
    );
    const beforeBtn = screen.getByRole('button', { name: 'Before' });
    const afterBtn = screen.getByRole('button', { name: 'After' }) as HTMLButtonElement;
    expect(beforeBtn.getAttribute('aria-pressed')).toBe('true');
    expect(beforeBtn.className).not.toContain('kator-btn--primary');
    expect(afterBtn.getAttribute('aria-pressed')).toBe('false');
    expect(afterBtn.disabled).toBe(true);
    fireEvent.click(afterBtn);
    expect(onChange).not.toHaveBeenCalled();
  });
});
