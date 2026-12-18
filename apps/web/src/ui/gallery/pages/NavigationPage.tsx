import { useState, type CSSProperties } from 'react';
import { ScissorsIcon, TrashIcon } from '../../icons.js';
import {
  Button,
  ContextMenuGroup,
  ContextMenuTrigger,
  DropdownMenu,
  PanelHeader,
  ResizableDivider,
  ResizableGroup,
  ResizablePane,
  Section,
  Segmented,
  SplitHandle,
  StatusBadge,
  Tabs,
  type ContextMenuEntry,
  type TabItem,
} from '../../primitives.js';

const SAMPLE_TABS: readonly TabItem<'inspector' | 'captions' | 'review'>[] = [
  { id: 'inspector', label: 'Inspector', panelId: 'gallery-tab-inspector' },
  { id: 'captions', label: 'Subtitles · អក្សររត់', panelId: 'gallery-tab-captions' },
  { id: 'review', label: 'Review', panelId: 'gallery-tab-review', dot: true },
];

export function NavigationPage() {
  const [tabId, setTabId] = useState<'inspector' | 'captions' | 'review'>('inspector');
  const [segmentValue, setSegmentValue] = useState<'before' | 'after'>('after');
  const [contextSelection, setContextSelection] = useState('None');
  const [handleWidth, setHandleWidth] = useState(180);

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
    <div className="kator-gallery__grid">
      <section className="kator-gallery__card" aria-label="Navigation patterns">
        <h3 className="kator-gallery__card-title">Navigation &amp; Layout Patterns</h3>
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

      <section className="kator-gallery__card" aria-label="Resizable layout">
        <h3 className="kator-gallery__card-title">Resizable layout</h3>
        <div className="kator-gallery__resizable">
          <ResizableGroup
            orientation="horizontal"
            ariaLabel="Gallery resizable layout"
            className="kator-gallery__resizable-group"
          >
            <ResizablePane
              id="gallery-resize-left"
              defaultSize={40}
              minSize={25}
              className="kator-gallery__resizable-pane"
            >
              <span>Narrow pane</span>
            </ResizablePane>
            <ResizableDivider orientation="vertical" label="Resize gallery panes" />
            <ResizablePane
              id="gallery-resize-right"
              minSize={25}
              className="kator-gallery__resizable-pane"
            >
              <span>Wide pane</span>
            </ResizablePane>
          </ResizableGroup>
        </div>
      </section>

      <section className="kator-gallery__card" aria-label="Legacy split handle">
        <h3 className="kator-gallery__card-title">SplitHandle (legacy, unused)</h3>
        <p className="kator-gallery__note">
          Standalone separator retained for compatibility; workspace layouts use ResizableGroup,
          ResizablePane and ResizableDivider instead.
        </p>
        <div className="kator-gallery__split">
          <div
            className="kator-gallery__split-pane"
            style={{ width: `${String(handleWidth)}px` } as CSSProperties}
          >
            {String(handleWidth)} px
          </div>
          <SplitHandle
            orientation="vertical"
            label="Gallery split handle"
            value={handleWidth}
            min={120}
            max={260}
            step={16}
            onResize={setHandleWidth}
          />
          <div className="kator-gallery__split-pane kator-gallery__split-pane--flex">
            Remaining pane
          </div>
        </div>
      </section>
    </div>
  );
}
