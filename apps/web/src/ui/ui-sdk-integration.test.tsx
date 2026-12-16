// @vitest-environment jsdom
import { useState } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { createRationalTime } from '@kator/core';
import { createAgent } from '@ui-sdk/react/agent';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { EditorShell } from '../editor/EditorShell.js';
import type { WorkspaceProjectView } from '../editor/workspace-store.js';
import { createKatorUiBridge, KatorUiBridgeRegistry } from './agent-bridge.js';
import {
  Button,
  Input,
  NumberInput,
  ResizableDivider,
  ResizableGroup,
  ResizablePane,
  Select,
  Tabs,
  ToggleButton,
  type TabItem,
} from './primitives.js';

declare global {
  var __UI_SDK_STRICT__: boolean | undefined;
}

let sharedAgent: ReturnType<typeof createAgent> | null = null;
let approveConfirms = false;

function getSharedAgent(): ReturnType<typeof createAgent> {
  sharedAgent ??= createAgent({ allow: (step) => !step.confirm || approveConfirms });
  return sharedAgent;
}

beforeAll(() => {
  globalThis.__UI_SDK_STRICT__ = true;
  HTMLElement.prototype.showPopover = function () {};
  HTMLElement.prototype.hidePopover = function () {};
  Element.prototype.getAnimations = () => [];
  Element.prototype.scrollIntoView = function () {};
  Element.prototype.checkVisibility = () => true;
  Element.prototype.getClientRects = () => [] as unknown as DOMRectList;
  document.elementFromPoint = () => null;
  document.elementsFromPoint = () => [];
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  document.head.append(
    Object.assign(document.createElement('style'), {
      textContent: '[popover] { display: block !important }',
    }),
  );
});

afterEach(() => {
  approveConfirms = false;
  cleanup();
});

const SAMPLE_TABS: readonly TabItem<'inspector' | 'agent' | 'review'>[] = [
  { id: 'inspector', label: 'Inspector', panelId: 'panel-inspector' },
  { id: 'agent', label: 'Agent', panelId: 'panel-agent' },
  { id: 'review', label: 'Review', panelId: 'panel-review' },
];

const ZOOM_OPTIONS = [
  { value: 'fit', label: 'Fit' },
  { value: '100%', label: '100%' },
  { value: '200%', label: '200%' },
] as const;

function TestWorkspaceControls() {
  const [activeTab, setActiveTab] = useState<'inspector' | 'agent' | 'review'>('inspector');
  const [mediaVisible, setMediaVisible] = useState(true);
  const [zoom, setZoom] = useState<'fit' | '100%' | '200%'>('fit');
  const [exports, setExports] = useState(0);

  return (
    <div>
      <Button aria-label="Export sequence" onClick={() => setExports((c) => c + 1)}>
        Export
      </Button>
      <ToggleButton
        aria-label="Toggle media bin"
        pressed={mediaVisible}
        onClick={() => setMediaVisible((prev) => !prev)}
      >
        Media
      </ToggleButton>
      <Tabs
        ariaLabel="Context panels"
        items={SAMPLE_TABS}
        activeId={activeTab}
        onSelect={setActiveTab}
      />
      <Select ariaLabel="Preview zoom" value={zoom} options={ZOOM_OPTIONS} onChange={setZoom} />
      <output data-testid="state-readout">
        {`${activeTab}|${mediaVisible}|${zoom}|${exports}`}
      </output>
    </div>
  );
}

describe('UI SDK primitive wrappers and agent bridge (Gate 4)', () => {
  it('supports keyboard and click interactions across wrapped Button, ToggleButton, Tabs, and Select', () => {
    render(<TestWorkspaceControls />);
    expect(screen.getByTestId('state-readout').textContent).toBe('inspector|true|fit|0');

    fireEvent.click(screen.getByRole('button', { name: 'Export sequence' }));
    expect(screen.getByTestId('state-readout').textContent).toBe('inspector|true|fit|1');

    fireEvent.click(screen.getByRole('button', { name: 'Toggle media bin' }));
    expect(screen.getByTestId('state-readout').textContent).toBe('inspector|false|fit|1');

    const inspectorTab = screen.getByRole('tab', { name: 'Inspector' });
    inspectorTab.focus();
    fireEvent.keyDown(inspectorTab, { key: 'ArrowRight' });
    expect(screen.getByTestId('state-readout').textContent).toBe('agent|false|fit|1');

    const zoomTrigger = screen.getByRole('combobox', { name: 'Preview zoom' });
    fireEvent.click(zoomTrigger);
    const option100 = screen.getByRole('option', { name: '100%' });
    fireEvent.click(option100);
    expect(screen.getByTestId('state-readout').textContent).toBe('agent|false|100%|1');
  });

  it('exposes named controls in agent.snapshot() and updates React state via agent.act()', async () => {
    const agent = getSharedAgent();
    render(<TestWorkspaceControls />);

    const components = agent
      .snapshot()
      .filter(
        (entry) => !entry.offPage && entry.component !== 'more' && entry.component !== 'closed',
      );
    for (const entry of components) {
      expect(entry.label, `${entry.component} ${entry.ref} has no accessible label`).toBeTruthy();
    }

    const labels = components.map((entry) => entry.label);
    expect(labels).toContain('Export sequence');
    expect(labels).toContain('Toggle media bin');
    expect(labels).toContain('Context panels');
    expect(labels).toContain('Preview zoom');

    const result = await agent.act({
      steps: [
        { ref: 'Export sequence', action: 'press' },
        { ref: 'Toggle media bin', action: 'toggle' },
        { ref: 'Context panels', action: 'select', args: ['review'] },
        { ref: 'Preview zoom', action: 'setValue', args: ['200%'] },
      ],
    });
    expect(result.ok, result.error?.message).toBe(true);
    expect(screen.getByTestId('state-readout').textContent).toBe('review|false|200%|1');
  });

  it('scopes UI commands to the targeted client and project and returns UNAVAILABLE when disconnected or mismatched', async () => {
    const agent = getSharedAgent();
    function DualWindows() {
      const [winA, setWinA] = useState(false);
      const [winB, setWinB] = useState(false);
      return (
        <>
          <ToggleButton
            aria-label="Window A lock"
            pressed={winA}
            onClick={() => setWinA((v) => !v)}
          >
            Win A
          </ToggleButton>
          <ToggleButton
            aria-label="Window B lock"
            pressed={winB}
            onClick={() => setWinB((v) => !v)}
          >
            Win B
          </ToggleButton>
          <output data-testid="dual-state">{`${winA}|${winB}`}</output>
        </>
      );
    }

    render(<DualWindows />);
    const bridgeA = createKatorUiBridge({
      clientId: 'client-a',
      projectId: 'proj-alpha',
      connected: true,
      agent,
    });
    const bridgeB = createKatorUiBridge({
      clientId: 'client-b',
      projectId: 'proj-beta',
      connected: true,
      agent,
    });
    const registry = new KatorUiBridgeRegistry();
    registry.register(bridgeA);
    registry.register(bridgeB);

    const actA = await registry.dispatchAct(
      { clientId: 'client-a', projectId: 'proj-alpha' },
      { steps: [{ ref: 'Window A lock', action: 'toggle' }] },
    );
    expect(actA.ok).toBe(true);
    expect(screen.getByTestId('dual-state').textContent).toBe('true|false');

    const wrongProject = await registry.dispatchAct(
      { clientId: 'client-a', projectId: 'proj-beta' },
      { steps: [{ ref: 'Window A lock', action: 'toggle' }] },
    );
    expect(wrongProject).toMatchObject({
      ok: false,
      error: { code: 'UNAVAILABLE' },
    });
    expect(screen.getByTestId('dual-state').textContent).toBe('true|false');

    bridgeB.setContext({ connected: false });
    const disconnectedSnap = registry.dispatchSnapshot({
      clientId: 'client-b',
      projectId: 'proj-beta',
    });
    expect(disconnectedSnap).toMatchObject({
      ok: false,
      error: { code: 'UNAVAILABLE' },
    });

    const missingClient = await registry.dispatchAct(
      { clientId: 'client-c', projectId: 'proj-gamma' },
      { steps: [{ ref: 'Window B lock', action: 'toggle' }] },
    );
    expect(missingClient).toMatchObject({
      ok: false,
      error: { code: 'UNAVAILABLE' },
    });
  });

  it('wraps Input and NumberInput primitives for agent snapshot and setValue', async () => {
    const agent = getSharedAgent();
    function FieldControls() {
      const [query, setQuery] = useState('');
      const [playheadSec, setPlayheadSec] = useState(1.5);
      return (
        <div>
          <Input ariaLabel="Media filter query" value={query} onValueChange={setQuery} />
          <NumberInput
            ariaLabel="Clip playhead seconds"
            value={playheadSec}
            min={0}
            max={30}
            step={0.5}
            unit="s"
            onValueChange={setPlayheadSec}
          />
          <output data-testid="input-number-state">{`${query}|${playheadSec}`}</output>
        </div>
      );
    }

    render(<FieldControls />);
    const labels = agent
      .snapshot()
      .filter(
        (entry) => !entry.offPage && entry.component !== 'more' && entry.component !== 'closed',
      )
      .map((entry) => entry.label);
    expect(labels).toContain('Media filter query');
    expect(labels).toContain('Clip playhead seconds');

    const result = await agent.act({
      steps: [
        { ref: 'Media filter query', action: 'setValue', args: ['aerial'] },
        { ref: 'Clip playhead seconds', action: 'setValue', args: [4.5] },
      ],
    });
    expect(result.ok, result.error?.message).toBe(true);
    expect(screen.getByTestId('input-number-state').textContent).toBe('aerial|4.5');
  });

  it('routes transient UI tools across two live EditorShell windows independently', () => {
    function buildProject(
      projectId: string,
      projectName: string,
      clipId: string,
      clipLabel: string,
    ): WorkspaceProjectView {
      return {
        projectId,
        projectName,
        revision: 'rev-0001',
        fpsNumerator: 30000,
        fpsDenominator: 1001,
        media: [
          {
            id: `${projectId}-m1`,
            name: `${projectId}-shot.mp4`,
            kind: 'video',
            durationSeconds: 10,
            timebaseNumerator: 30000,
            timebaseDenominator: 1001,
            status: 'ready',
          },
        ],
        tracks: [{ id: 'v1', label: 'V1 Video', kind: 'video', locked: false, muted: false }],
        clips: [
          {
            id: clipId,
            mediaId: `${projectId}-m1`,
            trackId: 'v1',
            label: clipLabel,
            startTime: createRationalTime('0', 30000, 1001),
            durationTime: createRationalTime('300', 30000, 1001),
            locked: false,
            missing: false,
          },
        ],
      };
    }

    const registry = new KatorUiBridgeRegistry();
    const projectA = buildProject('proj-a', 'Window One Edit', 'clip-a1', 'Win1 Intro');
    const projectB = buildProject('proj-b', 'Window Two Edit', 'clip-b1', 'Win2 Intro');

    function DualShellHarness({ showSecond }: { readonly showSecond: boolean }) {
      return (
        <div>
          <div data-testid="win-1">
            <EditorShell
              clientId="client-win-1"
              initialProject={projectA}
              uiBridgeRegistry={registry}
            />
          </div>
          {showSecond ? (
            <div data-testid="win-2">
              <EditorShell
                clientId="client-win-2"
                initialProject={projectB}
                uiBridgeRegistry={registry}
              />
            </div>
          ) : null}
        </div>
      );
    }

    const { rerender } = render(<DualShellHarness showSecond />);

    act(() => {
      const seekRes = registry.dispatchUiTool(
        { clientId: 'client-win-1', projectId: 'proj-a' },
        { tool: 'seek', seconds: 3.0 },
      );
      expect(seekRes.ok).toBe(true);

      const selectRes = registry.dispatchUiTool(
        { clientId: 'client-win-1', projectId: 'proj-a' },
        { tool: 'select_clip', clipId: 'clip-a1' },
      );
      expect(selectRes).toMatchObject({
        ok: true,
        clientId: 'client-win-1',
        state: { selectedClipId: 'clip-a1' },
      });

      const tabRes = registry.dispatchUiTool(
        { clientId: 'client-win-1', projectId: 'proj-a' },
        { tool: 'open_tab', tab: 'inspector' },
      );
      expect(tabRes.ok).toBe(true);
    });

    const win1 = screen.getByTestId('win-1');
    const win2 = screen.getByTestId('win-2');
    expect(within(win1).getAllByText('00:00:03.003')[0]).toBeTruthy();
    expect(within(win1).getAllByText('rev-0001')[0]).toBeTruthy();
    expect(within(win2).getAllByText('00:00:00.000')[0]).toBeTruthy();

    const wrongProject = registry.dispatchUiTool(
      { clientId: 'client-win-1', projectId: 'proj-b' },
      { tool: 'seek', seconds: 1.0 },
    );
    expect(wrongProject).toMatchObject({ ok: false, error: { code: 'UNAVAILABLE' } });

    const missingClip = registry.dispatchUiTool(
      { clientId: 'client-win-2', projectId: 'proj-b' },
      { tool: 'select_clip', clipId: 'nonexistent-clip' },
    );
    expect(missingClip).toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });

    rerender(<DualShellHarness showSecond={false} />);
    const disconnectedWin2 = registry.dispatchUiTool(
      { clientId: 'client-win-2', projectId: 'proj-b' },
      { tool: 'open_tab', tab: 'agent' },
    );
    expect(disconnectedWin2).toMatchObject({ ok: false, error: { code: 'UNAVAILABLE' } });
  });

  it('gates data-agent-confirm controls behind allow', async () => {
    const agent = getSharedAgent();
    function ConfirmControl() {
      const [count, setCount] = useState(0);
      return (
        <div>
          <Button
            data-agent-confirm="Deletes the project"
            onClick={() => setCount((value) => value + 1)}
          >
            Delete project
          </Button>
          <output data-testid="confirm-count">{count}</output>
        </div>
      );
    }

    render(<ConfirmControl />);
    const entry = agent.snapshot().find((component) => component.label === 'Delete project');
    expect(entry?.confirm).toBe('Deletes the project');

    approveConfirms = false;
    const refused = await agent.act({
      steps: [{ ref: 'Delete project', action: 'press' }],
    });
    expect(refused.ok).toBe(false);
    expect(screen.getByTestId('confirm-count').textContent).toBe('0');

    approveConfirms = true;
    const allowed = await agent.act({
      steps: [{ ref: 'Delete project', action: 'press' }],
    });
    expect(allowed.ok, allowed.error?.message).toBe(true);
    expect(screen.getByTestId('confirm-count').textContent).toBe('1');
  });

  it('keeps EditorShell generic page actions refused and marks edit surfaces for confirmation', async () => {
    const registry = new KatorUiBridgeRegistry();
    const project: WorkspaceProjectView = {
      projectId: 'proj-policy',
      projectName: 'Policy Check',
      revision: 'rev-0001',
      fpsNumerator: 30000,
      fpsDenominator: 1001,
      media: [],
      tracks: [{ id: 'v1', label: 'V1 Video', kind: 'video', locked: false, muted: false }],
      clips: [],
    };
    render(
      <EditorShell clientId="client-policy" initialProject={project} uiBridgeRegistry={registry} />,
    );
    const target = { clientId: 'client-policy', projectId: 'proj-policy' };

    const snapshot = registry.dispatchSnapshot(target);
    expect(snapshot.ok).toBe(true);
    if (!snapshot.ok) return;
    const timelineControl = snapshot.components.find(
      (entry) => entry.label === 'Fit timeline to view',
    );
    expect(timelineControl?.confirm).toBeTruthy();

    const refused = await registry.dispatchAct(target, {
      steps: [{ ref: 'Fit timeline to view', action: 'press' }],
    });
    expect(refused.ok).toBe(true);
    if (refused.ok) {
      expect(refused.result?.ok).toBe(false);
      expect(refused.result?.error?.message).toBeTruthy();
    }
  });

  it('mounts UI SDK Resizable separators in EditorShell and supports keyboard resize', async () => {
    const agent = getSharedAgent();
    render(
      <ResizableGroup orientation="horizontal" ariaLabel="Split test">
        <ResizablePane id="left" defaultSize={30} minSize={10} maxSize={70}>
          <div>Left</div>
        </ResizablePane>
        <ResizableDivider orientation="vertical" label="Resize left pane" />
        <ResizablePane id="right" minSize={20}>
          <div>Right</div>
        </ResizablePane>
      </ResizableGroup>,
    );

    const separator = screen.getByRole('separator', { name: 'Resize left pane' });
    await act(async () => {
      await Promise.resolve();
    });
    const rawNow = separator.getAttribute('aria-valuenow');
    const beforeKey = Number(rawNow ?? '0');

    separator.focus();
    fireEvent.keyDown(separator, { key: 'ArrowRight' });
    expect(Number(separator.getAttribute('aria-valuenow'))).toBeGreaterThan(beforeKey);

    const layoutRes = await agent.act({
      steps: [{ ref: 'Split test', action: 'setLayout', args: [[45, 55]] }],
    });
    expect(layoutRes.ok, layoutRes.error?.message).toBe(true);
    expect(separator.getAttribute('aria-valuenow')).toBe('45');

    cleanup();
    render(<EditorShell clientId="client-resizable-test" />);
    expect(screen.getByRole('separator', { name: 'Resize sidebar' })).toBeTruthy();
    expect(screen.getByRole('separator', { name: 'Resize inspector panel' })).toBeTruthy();
    expect(screen.getByRole('separator', { name: 'Resize timeline height' })).toBeTruthy();
  });
});
