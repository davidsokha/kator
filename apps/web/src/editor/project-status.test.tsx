// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { EditorShell } from './EditorShell.js';
import type { WorkspaceProjectView } from './workspace-store.js';

afterEach(() => cleanup());

const PROJECT: WorkspaceProjectView = {
  projectId: 'proj-1',
  projectName: 'Harbour Cut',
  revision: 'rev-0007',
  fpsNumerator: 30,
  fpsDenominator: 1,
  media: [],
  tracks: [],
  clips: [],
};

describe('project status in the header', () => {
  it('always shows whether edits are saved, and says so in words', () => {
    const { rerender } = render(
      <EditorShell initialProject={PROJECT} connected pendingEdits={0} />,
    );
    const state = screen.getByRole('status');
    expect(state.textContent).toBe('Saved');
    rerender(<EditorShell initialProject={PROJECT} connected pendingEdits={2} />);
    expect(screen.getByRole('status').textContent).toBe('Saving…');
    rerender(<EditorShell initialProject={PROJECT} connected={false} pendingEdits={0} />);
    expect(screen.getByRole('status').textContent).toBe('Not connected');
  });

  it('opens the technical details from the title and closes them with Escape', () => {
    render(
      <EditorShell
        initialProject={PROJECT}
        connected
        serverStatusLabel="Server: connected (127.0.0.1:4173)"
      />,
    );
    const button = screen.getByRole('button', { name: /Harbour Cut/ });
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('dialog', { name: 'Project details' })).toBeNull();

    fireEvent.click(button);
    const details = screen.getByRole('dialog', { name: 'Project details' });
    expect(button.getAttribute('aria-expanded')).toBe('true');
    expect(details.textContent).toContain('connected (127.0.0.1:4173)');
    expect(details.textContent).toContain('rev-0007');
    expect(details.textContent).toContain('Schema v');
    expect(details.textContent).toContain('30 fps');

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Project details' })).toBeNull();
    expect(document.activeElement).toBe(button);
  });

  it('closes the details when the pointer goes down elsewhere', () => {
    render(<EditorShell initialProject={PROJECT} connected />);
    fireEvent.click(screen.getByRole('button', { name: /Harbour Cut/ }));
    expect(screen.getByRole('dialog', { name: 'Project details' })).toBeTruthy();
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole('dialog', { name: 'Project details' })).toBeNull();
  });
});
