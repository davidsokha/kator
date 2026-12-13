// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createRationalTime } from '@kator/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { App } from '../App.js';
import { EditorShell } from './EditorShell.js';
import { timelineRows } from './TimelinePanel.js';
import type { TimelineTrackView, WorkspaceProjectView } from './workspace-store.js';

const track = (id: string, kind: TimelineTrackView['kind']): TimelineTrackView => ({
  id,
  label: id.toUpperCase(),
  kind,
  locked: false,
  muted: false,
});

// Stored bottom layer first, the way the project document keeps them.
const TRACKS = [
  track('v1', 'video'),
  track('v2', 'video'),
  track('t1', 'overlay'),
  track('t-captions', 'captions'),
  track('a1', 'audio'),
  track('a2', 'audio'),
];

const clip = (id: string, trackId: string) => ({
  id,
  mediaId: 'm1',
  trackId,
  label: id,
  startTime: createRationalTime('0', 30, 1),
  durationTime: createRationalTime('60', 30, 1),
  locked: false,
  missing: false,
});

const PROJECT: WorkspaceProjectView = {
  projectId: 'proj-1',
  projectName: 'Harbour Cut',
  revision: 'rev-0001',
  fpsNumerator: 30,
  fpsDenominator: 1,
  media: [
    {
      id: 'm1',
      name: 'intro.mp4',
      kind: 'video',
      durationSeconds: 6,
      timebaseNumerator: 30,
      timebaseDenominator: 1,
      status: 'ready',
    },
  ],
  tracks: TRACKS,
  clips: [clip('low', 'v1'), clip('high', 'v2'), clip('title', 't1'), clip('sound', 'a1')],
};

beforeEach(() => window.localStorage.clear());
afterEach(() => cleanup());

const agent = () => screen.queryByRole('complementary', { name: 'Agent panel' });
const inspector = () => screen.queryByRole('complementary', { name: 'Inspector panel' });
const renderShell = () =>
  render(<EditorShell initialProject={PROJECT} connected agentSlot={<p>Conversation</p>} />);

const media = () => screen.queryByRole('complementary', { name: 'Media panel' });
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const selectView = (name: string) => fireEvent.click(screen.getByRole('tab', { name }));

describe('left column', () => {
  it('shows the media or the agent, never both, and leaves the inspector alone', () => {
    renderShell();
    expect(media()).toBeTruthy();
    expect(agent()).toBeNull();
    selectView('Agent');
    expect(agent()?.textContent).toContain('Conversation');
    expect(media()).toBeNull();
    expect(inspector()).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'Agent' }).getAttribute('aria-selected')).toBe('true');
    selectView('Media');
    expect(media()).toBeTruthy();
    expect(agent()).toBeNull();
  });

  it('restores the last view after hiding the sidebar and follows the [ and \\ keys', () => {
    renderShell();
    selectView('Agent');
    press('Toggle sidebar');
    expect(media()).toBeNull();
    expect(agent()).toBeNull();
    expect(screen.queryByRole('separator', { name: 'Resize sidebar' })).toBeNull();
    press('Toggle sidebar');
    expect(agent()).toBeTruthy();
    fireEvent.keyDown(document.body, { key: '\\' });
    expect(agent()).toBeNull();
    fireEvent.keyDown(document.body, { key: '\\' });
    expect(agent()).toBeTruthy();
    fireEvent.keyDown(document.body, { key: '[' });
    expect(media()).toBeTruthy();
    expect(agent()).toBeNull();
  });

  it('reports a running agent turn on the sidebar trigger while closed', () => {
    render(<EditorShell initialProject={PROJECT} connected agentBusy />);
    press('Toggle sidebar');
    const trigger = screen.getByRole('button', { name: 'Toggle sidebar' });
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(trigger.getAttribute('aria-description')).toBe('Agent is working');
  });

  it('offers the connection settings before any project is open', () => {
    render(<App />);
    selectView('Agent');
    expect(screen.getByText('Not connected to a project.')).toBeTruthy();
    expect(screen.getByRole('textbox', { name: 'Message the agent' })).toBeTruthy();
    fireEvent.click(screen.getAllByRole('button', { name: 'Connection settings' })[0]!);
    const dialog = screen.getByRole('dialog', { hidden: true });
    expect(dialog.textContent).toContain('Server connection');
  });
});

describe('inspector sections', () => {
  it('folds a section and keeps that choice for the next clip', () => {
    const { container } = renderShell();
    const pick = (id: string) =>
      fireEvent.click(container.querySelector(`[data-clip-id="${id}"]`)!);
    const toggle = (name: string) => screen.getByRole('button', { name });
    pick('low');
    // Technical details start folded.
    expect(toggle('Details').getAttribute('aria-expanded')).toBe('false');
    expect(toggle('Timing').getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(toggle('Timing'));
    pick('high');
    expect(toggle('Timing').getAttribute('aria-expanded')).toBe('false');
  });
});

describe('timeline row order', () => {
  it('lists the top layer first and sound last, without changing the stored order', () => {
    const before = TRACKS.map((item) => item.id);
    expect(timelineRows(TRACKS).map((item) => item.id)).toEqual([
      't-captions',
      't1',
      'v2',
      'v1',
      'a1',
      'a2',
    ]);
    expect(TRACKS.map((item) => item.id)).toEqual(before);
  });

  it('draws rows in that order and selects ranges down the rows', () => {
    const { container } = renderShell();
    expect(
      [...container.querySelectorAll('.kator-timeline-track-row .kator-track-badge')].map(
        (badge) => badge.textContent,
      ),
    ).toEqual(['SUB', 'T1', 'V2', 'V1', 'A1', 'A2']);
    const el = (id: string) => container.querySelector<HTMLElement>(`[data-clip-id="${id}"]`)!;
    fireEvent.click(el('title'));
    fireEvent.click(el('high'), { shiftKey: true });
    expect(
      ['title', 'high', 'low', 'sound'].map((id) => el(id).getAttribute('aria-selected')),
    ).toEqual(['true', 'true', 'false', 'false']);
  });
});
