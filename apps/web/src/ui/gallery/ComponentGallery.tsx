import { useId, useState } from 'react';
import {
  CheckIcon,
  DarkThemeIcon,
  DownloadIcon,
  FilmIcon,
  KatorMark,
  LightThemeIcon,
  PlusIcon,
  ScissorsIcon,
  TrashIcon,
} from '../icons.js';
import {
  Button,
  CheckField,
  ContextMenuGroup,
  ContextMenuTrigger,
  DropdownMenu,
  EmptyState,
  IconButton,
  InlineError,
  Input,
  Modal,
  Notice,
  NumberField,
  NumberInput,
  PanelHeader,
  Popover,
  Progress,
  RangeField,
  SearchField,
  Section,
  Segmented,
  Select,
  StatusBadge,
  Tabs,
  ToggleButton,
  type ContextMenuEntry,
  type TabItem,
} from '../primitives.js';
import { useThemePreference } from '../theme.js';
import './gallery.css';

const SWATCH_TOKENS = [
  { name: 'Base', token: '--kator-surface-base' },
  { name: 'Elevated', token: '--kator-surface-elevated' },
  { name: 'Subtle', token: '--kator-surface-subtle' },
  { name: 'Control', token: '--kator-surface-control' },
  { name: 'Hover', token: '--kator-surface-hover' },
  { name: 'Selected', token: '--kator-surface-selected' },
  { name: 'Accent', token: '--kator-accent' },
  { name: 'Export', token: '--kator-export' },
] as const;

const SAMPLE_TABS: readonly TabItem<'inspector' | 'captions' | 'review'>[] = [
  { id: 'inspector', label: 'Inspector', panelId: 'gallery-tab-inspector' },
  { id: 'captions', label: 'Subtitles · អក្សររត់', panelId: 'gallery-tab-captions' },
  { id: 'review', label: 'Review', panelId: 'gallery-tab-review', dot: true },
];

const SELECT_OPTIONS = [
  { value: 'fit', label: 'Fit' },
  { value: '100%', label: '100% · ទំហំដើម' },
  { value: '200%', label: '200%' },
] as const;

/**
 * Development-only component gallery rendered via ?gallery=1 without launching a server project.
 * Exercises canonical variants, sizes, themes, keyboard focus, error states, and mixed Khmer/English text.
 */
export function ComponentGallery() {
  const errorInputId = useId();
  const { preference: theme, setPreference: setTheme } = useThemePreference();
  const [khmerText, setKhmerText] = useState('សួស្តី អ្នកទាំងអស់គ្នា · ្ក្ត្ញ Khmer Reel 01');
  const [invalidText, setInvalidText] = useState('ខ្ញុំស្រឡាញ់ប្រទេសកម្ពុជា');
  const [searchText, setSearchText] = useState('ភាគ ១ · Episode');
  const [togglePressed, setTogglePressed] = useState(true);
  const [segmentValue, setSegmentValue] = useState<'before' | 'after'>('after');
  const [tabId, setTabId] = useState<'inspector' | 'captions' | 'review'>('inspector');
  const [selectValue, setSelectValue] = useState<'fit' | '100%' | '200%'>('fit');
  const [duration, setDuration] = useState(3.5);
  const [posX, setPosX] = useState(0);
  const [opacity, setOpacity] = useState(100);
  const [checked, setChecked] = useState(true);
  const [popoverOpen, setPopoverOpen] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const [contextSelection, setContextSelection] = useState('None');

  const menuItems: readonly ContextMenuEntry[] = [
    {
      id: 'split',
      label: 'Split at playhead',
      shortcut: 'S',
      icon: <ScissorsIcon size={16} />,
      onSelect: () => setContextSelection('Split at playhead'),
    },
    { id: 'sep-1', type: 'separator' },
    {
      id: 'delete',
      label: 'Remove clip',
      shortcut: 'Del',
      tone: 'danger',
      icon: <TrashIcon size={16} />,
      onSelect: () => setContextSelection('Remove clip'),
    },
  ];

  return (
    <div className="kator-gallery">
      <div className="kator-gallery__shell">
        <header className="kator-gallery__header">
          <div className="kator-gallery__brand">
            <KatorMark size={24} />
            <div>
              <h1 className="kator-gallery__title">Kator Design System Gallery (Dev)</h1>
              <p className="kator-gallery__subtitle">
                Canonical tokens, primitives, states, dark/light themes, and mixed Khmer/English
                text
              </p>
            </div>
          </div>
          <div className="kator-gallery__controls">
            <div className="kator-gallery__stage-mark" title="KatorMark on #000000 stage canvas">
              <KatorMark size={20} />
              <span className="kator-num">Stage #000000</span>
            </div>
            <Segmented
              ariaLabel="Gallery theme"
              size="sm"
              fit="content"
              value={theme}
              options={[
                { value: 'dark', label: 'Dark', icon: <DarkThemeIcon size={12} /> },
                { value: 'light', label: 'Light', icon: <LightThemeIcon size={12} /> },
                { value: 'system', label: 'System' },
              ]}
              onChange={setTheme}
            />
          </div>
        </header>

        <div className="kator-gallery__grid">
          <section className="kator-gallery__card" aria-label="Tokens and swatches">
            <h2 className="kator-gallery__card-title">Tokens & Palette</h2>
            <div className="kator-gallery__swatches">
              {SWATCH_TOKENS.map((item) => (
                <div key={item.token} className="kator-gallery__swatch">
                  <div
                    className="kator-gallery__chip"
                    style={{ backgroundColor: `var(${item.token})` }}
                  />
                  <span>{item.name}</span>
                  <span className="kator-muted">{item.token}</span>
                </div>
              ))}
            </div>
            <p className="kator-gallery__khmer-sample">
              កាត់តវីដេអូ · Subscripts ្ក ្ត ្ញ · Mixed Khmer/English Title 1080×1920
            </p>
          </section>

          <section className="kator-gallery__card" aria-label="Actions">
            <h2 className="kator-gallery__card-title">Actions (28 / 32 / 40 px)</h2>
            <div className="kator-gallery__row">
              <Button variant="primary" size="sm">
                Primary sm
              </Button>
              <Button variant="secondary" size="md">
                Secondary md
              </Button>
              <Button variant="ghost" size="md">
                Ghost md
              </Button>
              <Button variant="danger" size="md">
                Danger
              </Button>
              <Button variant="export" size="md">
                <DownloadIcon size={16} />
                Export
              </Button>
            </div>
            <div className="kator-gallery__row">
              <Button variant="primary" size="lg">
                Prominent lg (40px)
              </Button>
              <Button variant="primary" size="sm" disabled>
                Disabled primary
              </Button>
              <Button variant="export" size="sm" disabled>
                Disabled export
              </Button>
            </div>
            <div className="kator-gallery__row">
              <IconButton size="sm" aria-label="Add sm" title="Add sm">
                <PlusIcon size={16} />
              </IconButton>
              <IconButton size="md" aria-label="Add md" title="Add md">
                <PlusIcon size={16} />
              </IconButton>
              <IconButton size="lg" aria-label="Add lg" title="Add lg">
                <PlusIcon size={20} />
              </IconButton>
              <ToggleButton
                size="sm"
                pressed={togglePressed}
                onPressedChange={setTogglePressed}
                aria-label="Toggle sample"
              >
                <CheckIcon size={16} />
                {togglePressed ? 'Active toggle' : 'Inactive toggle'}
              </ToggleButton>
            </div>
          </section>

          <section className="kator-gallery__card" aria-label="Forms and Khmer inputs">
            <h2 className="kator-gallery__card-title">Forms & Mixed Khmer/English Inputs</h2>
            <div className="kator-gallery__col">
              <SearchField
                ariaLabel="Search Khmer and English sm"
                value={searchText}
                onValueChange={setSearchText}
                size="sm"
              />
              <SearchField
                ariaLabel="Search Khmer and English md"
                value={searchText}
                onValueChange={setSearchText}
                size="md"
              />
              <SearchField
                ariaLabel="Search Khmer and English lg"
                value={searchText}
                onValueChange={setSearchText}
                size="lg"
              />
              <Input
                ariaLabel="Khmer text sm (28px min)"
                size="sm"
                value={khmerText}
                onValueChange={setKhmerText}
              />
              <Input
                ariaLabel="Khmer text lg (40px)"
                size="lg"
                value={khmerText}
                onValueChange={setKhmerText}
              />
              <Input
                ariaLabel="Invalid input example"
                ariaDescribedBy={errorInputId}
                invalid
                size="md"
                value={invalidText}
                onValueChange={setInvalidText}
              />
              <InlineError id={errorInputId}>
                Validation example: ខ្ញុំស្រឡាញ់ប្រទេសកម្ពុជា requires subtitle track support.
              </InlineError>
            </div>
            <div className="kator-gallery__row">
              <Select
                ariaLabel="Zoom select md"
                size="md"
                value={selectValue}
                options={SELECT_OPTIONS}
                onChange={setSelectValue}
              />
              <NumberInput
                ariaLabel="Duration input"
                size="sm"
                value={duration}
                min={0.5}
                max={15}
                step={0.5}
                unit="s"
                onValueChange={setDuration}
              />
              <NumberField
                label="X"
                ariaLabel="Position X"
                value={posX}
                unit="px"
                onCommit={setPosX}
              />
            </div>
            <RangeField
              label="Opacity"
              value={opacity}
              min={0}
              max={100}
              step={1}
              unit="%"
              onChange={setOpacity}
              onCommit={setOpacity}
            />
            <CheckField label="Preserve audio sync" checked={checked} onChange={setChecked} />
          </section>

          <section className="kator-gallery__card" aria-label="Navigation and layout">
            <h2 className="kator-gallery__card-title">Navigation & Layout Patterns</h2>
            <PanelHeader
              title="Media · មេឌៀ"
              subtitle="3 clips"
              badge={<StatusBadge tone="info" label="Ready" />}
              actions={
                <DropdownMenu
                  triggerLabel="Actions"
                  ariaLabel="Gallery actions menu"
                  items={menuItems}
                />
              }
            />
            <Tabs
              ariaLabel="Underline tabs"
              items={SAMPLE_TABS}
              activeId={tabId}
              onSelect={setTabId}
              variant="underline"
            />
            <Tabs
              ariaLabel="Segmented tabs"
              items={SAMPLE_TABS}
              activeId={tabId}
              onSelect={setTabId}
              variant="segmented"
            />
            <Tabs
              ariaLabel="Bar tabs"
              items={SAMPLE_TABS}
              activeId={tabId}
              onSelect={setTabId}
              variant="bar"
            />
            <div className="kator-gallery__row">
              <Segmented
                ariaLabel="Proposal comparison"
                size="md"
                value={segmentValue}
                options={[
                  { value: 'before', label: 'Before' },
                  { value: 'after', label: 'After' },
                ]}
                onChange={setSegmentValue}
              />
            </div>
            <Section title="Collapsible section · ផ្នែកបើកបិទ" defaultOpen>
              <ContextMenuGroup items={() => menuItems}>
                <ContextMenuTrigger payload="clip">
                  <div className="kator-gallery__surface">
                    Right-click area (last menu action: {contextSelection})
                  </div>
                </ContextMenuTrigger>
              </ContextMenuGroup>
              <div className="kator-gallery__row">
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => setContextSelection('Inside section')}
                >
                  Section inner action
                </Button>
              </div>
            </Section>
          </section>

          <section className="kator-gallery__card" aria-label="Overlays and feedback">
            <h2 className="kator-gallery__card-title">Overlays & Feedback States</h2>
            <div className="kator-gallery__row">
              <StatusBadge tone="neutral" label="Neutral" />
              <StatusBadge tone="success" label="Saved" />
              <StatusBadge tone="warning" label="Needs attention" />
              <StatusBadge tone="danger" label="Failed" />
              <StatusBadge tone="info" label="Previewing" />
            </div>
            <Progress ariaLabel="Export progress" label="Rendering · កំពុងនាំចេញ" value={64} />
            <Progress ariaLabel="Connecting progress" label="Indeterminate probe" value={null} />
            <Notice tone="warning">Warning notice: Lock conflict on track V1.</Notice>
            <div className="kator-gallery__row">
              <Popover
                open={popoverOpen}
                onOpenChange={setPopoverOpen}
                triggerLabel="Open Popover"
                triggerVariant="secondary"
                ariaLabel="Gallery popover"
              >
                <div className="kator-gallery__col">
                  <strong>Anchored Popover</strong>
                  <Select
                    ariaLabel="Nested popover select"
                    size="sm"
                    value={selectValue}
                    options={SELECT_OPTIONS}
                    onChange={setSelectValue}
                  />
                  <Button size="sm" variant="primary" onClick={() => setPopoverOpen(false)}>
                    Done
                  </Button>
                </div>
              </Popover>
              <Button variant="secondary" size="sm" onClick={() => setModalOpen(true)}>
                Open Modal
              </Button>
            </div>
            <EmptyState
              title="No matching media · គ្មានមេឌៀត្រូវគ្នា"
              description="Try clearing the search query or import footage."
              action={
                <Button size="sm" variant="secondary" onClick={() => setSearchText('')}>
                  <FilmIcon size={16} />
                  Reset filter
                </Button>
              }
            />
            <Modal
              open={modalOpen}
              onClose={() => setModalOpen(false)}
              title="Sample Dialog · ផ្ទាំងសាកល្បង"
              description="Verifies footer actions, focus trap, Escape, and Khmer legibility."
              size="sm"
              footer={
                <>
                  <Button size="md" variant="ghost" onClick={() => setModalOpen(false)}>
                    Cancel
                  </Button>
                  <Button size="md" variant="primary" onClick={() => setModalOpen(false)}>
                    Confirm
                  </Button>
                </>
              }
            >
              <p className="kator-muted">Modal body content with Khmer script: សួស្តី កាត់តវីដេអូ.</p>
            </Modal>
          </section>
        </div>
      </div>
    </div>
  );
}
