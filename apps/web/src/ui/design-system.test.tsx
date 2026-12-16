// @vitest-environment jsdom
import fs from 'node:fs';
import path from 'node:path';
import { useState } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { ScissorsIcon } from './icons.js';
import {
  Button,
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
  SearchField,
  Section,
  Segmented,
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
    expect(readToken(tokensCss, '--kator-z-overlay')).toBe('100');
    expect(readToken(tokensCss, '--kator-z-popover')).toBe('200');
    expect(readToken(tokensCss, '--kator-z-modal')).toBe('300');
    expect(readToken(tokensCss, '--kator-z-toast')).toBe('400');
    expect(tokensCss).not.toContain('--kator-statusbar-height');
    expect(tokensCss).not.toContain('--kator-graphite');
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
      /^\s*(\.(?:kator-btn|kator-input|kator-select|kator-number-input|kator-tabs|kator-segmented|kator-search-field|kator-popover|kator-section|kator-inline-error|kator-notice|kator-progress|kator-badge|kator-panel-header|kator-empty|kator-modal|kator-menu-item|kator-context-menu|kator-statusbar|kator-shell)[a-z0-9_-]*)\b/gm;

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
});

describe('Dev-only ComponentGallery gating and rendering', () => {
  it('blocks ?gallery=1 outside DEV mode and renders all families in DEV', () => {
    expect(isDevGalleryRequested('?gallery=1', false)).toBe(false);
    expect(isDevGalleryRequested('?gallery=0', true)).toBe(false);
    expect(isDevGalleryRequested('?gallery=1', true)).toBe(true);

    render(<ComponentGallery />);
    expect(screen.getByRole('heading', { name: /Kator Design System Gallery/ })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Light' }));
    expect(document.documentElement.dataset['theme']).toBe('light');
    fireEvent.click(screen.getByRole('button', { name: 'Dark' }));
    expect(document.documentElement.dataset['theme']).toBe('dark');
  });
});

describe('PR C workspace consolidation parity', () => {
  it('F-10: ProjectStart uses identical md Input and Button sizing standalone and inside Modal', () => {
    const props = {
      library: null,
      listFolder: vi.fn(async () => ({
        path: '/tmp',
        name: 'tmp',
        parent: null,
        entries: [],
        truncated: false,
        roots: [],
      })),
      onCreate: vi.fn(async () => {}),
      onOpen: vi.fn(async () => {}),
    };

    const { unmount } = render(
      <main className="kator-start-page">
        <ProjectStart {...props} />
      </main>,
    );
    const standaloneInputClass = screen.getByRole('textbox', { name: 'Project name' }).className;
    const standaloneBtnClass = screen.getByRole('button', { name: 'Create project' }).className;
    expect(standaloneInputClass).toContain('kator-input--md');
    expect(standaloneBtnClass).toContain('kator-btn--md');
    unmount();

    render(
      <Modal open onClose={() => {}} title="Projects">
        <ProjectStart {...props} />
      </Modal>,
    );
    const modalInputClass = screen.getByRole('textbox', { name: 'Project name' }).className;
    const modalBtnClass = screen.getByRole('button', { name: 'Create project' }).className;
    expect(modalInputClass).toBe(standaloneInputClass);
    expect(modalBtnClass).toBe(standaloneBtnClass);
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
