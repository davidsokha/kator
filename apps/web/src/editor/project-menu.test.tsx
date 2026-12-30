// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import type { LibraryProject } from '../agent-client.js';
import { ProjectStart } from './ProjectStart.js';

beforeAll(() => {
  Element.prototype.getAnimations ??= () => [];
  Element.prototype.scrollIntoView ??= () => {};
});
afterEach(() => {
  cleanup();
  window.localStorage.clear();
  Reflect.deleteProperty(window, '__TAURI__');
});

const item = (name: string, available = true): LibraryProject => ({
  name,
  path: `/p/${name}`,
  openedAt: '2026-12-01T00:00:00.000Z',
  available,
});

function show(projects = [item('Mine'), item('Other'), item('Gone', false)]) {
  const handlers = {
    onOpen: vi.fn(async () => {}),
    onRename: vi.fn(async (_path: string, _name: string) => {}),
    onDuplicate: vi.fn(async (_path: string, _name: string) => {}),
    onRemove: vi.fn(async (_path: string) => {}),
  };
  render(
    <ProjectStart
      library={{ projectId: 'p', projectPath: '/p/Mine', projectsDir: '/p', projects }}
      listFolder={vi.fn()}
      onCreate={vi.fn()}
      onCreateWithMedia={vi.fn()}
      {...handlers}
    />,
  );
  return handlers;
}

async function openMenu(name: string) {
  const row = screen.getByRole('button', { name: new RegExp(`^${name}`) }).closest('li')!;
  fireEvent.contextMenu(row, { clientX: 20, clientY: 20 });
  const menu = await screen.findByRole('menu', { hidden: true });
  return within(menu).getAllByRole('menuitem', { hidden: true });
}
const labels = (entries: HTMLElement[]) => entries.map((entry) => entry.textContent);

it('offers only what applies to a project', async () => {
  show();
  expect(labels(await openMenu('Mine'))).toEqual(['Rename…', 'Duplicate']);
  cleanup();
  show();
  expect(labels(await openMenu('Other'))).toEqual(['Rename…', 'Duplicate', 'Remove from list…']);
  cleanup();
  show();
  expect(labels(await openMenu('Gone'))).toEqual(['Remove from list…']);
});

it('renames in a dialog that stays open with the reason when it fails', async () => {
  const { onRename, onOpen } = show();
  fireEvent.click((await openMenu('Other'))[0]!);
  const dialog = await screen.findByRole('dialog', { hidden: true });
  expect(within(dialog).getByText('Rename project')).toBeTruthy();
  const input = within(dialog).getByRole<HTMLInputElement>('textbox', {
    hidden: true,
    name: 'Name',
  });
  const save = within(dialog).getByRole<HTMLButtonElement>('button', {
    hidden: true,
    name: 'Rename',
  });
  expect(input.value).toBe('Other');
  expect(save.getAttribute('data-agent-confirm')).toBeTruthy();
  for (const value of ['  ', 'x'.repeat(81)]) {
    fireEvent.input(input, { target: { value } });
    expect(save.disabled).toBe(true);
  }
  onRename.mockRejectedValueOnce(new Error('PROJECT_IN_USE: Close it there.'));
  fireEvent.input(input, { target: { value: ' New name ' } });
  fireEvent.click(save);
  expect(await within(dialog).findByText('Close it there.')).toBeTruthy();
  fireEvent.submit(input.closest('form')!);
  await waitFor(() => expect(screen.queryByRole('dialog', { hidden: true })).toBeNull());
  expect(onRename.mock.calls).toEqual([
    ['/p/Other', 'New name'],
    ['/p/Other', 'New name'],
  ]);
  expect(onOpen).not.toHaveBeenCalled();
});

it('duplicates at once, with a name that is never too long', async () => {
  const long = 'x'.repeat(80);
  const { onDuplicate } = show([item('Other'), item(long)]);
  const entry = (await openMenu('Other'))[1]!;
  expect(entry.getAttribute('data-agent-confirm')).toBeTruthy();
  fireEvent.click(entry);
  await waitFor(() => expect(onDuplicate).toHaveBeenCalledWith('/p/Other', 'Other copy'));
  expect(await screen.findByText('Copy created: Other copy')).toBeTruthy();
  fireEvent.click((await openMenu(long))[1]!);
  await waitFor(() =>
    expect(onDuplicate).toHaveBeenLastCalledWith(`/p/${long}`, `${'x'.repeat(75)} copy`),
  );
});

it('says that removing deletes nothing, and removes only after the answer', async () => {
  const { onRemove } = show();
  fireEvent.click((await openMenu('Other'))[2]!);
  let dialog = await screen.findByRole('dialog', { hidden: true });
  expect(dialog.textContent).toContain('Remove “Other” from the list?');
  expect(dialog.textContent).toContain('No files are deleted.');
  expect(dialog.textContent).toContain('/p/Other');
  fireEvent.click(within(dialog).getByRole('button', { hidden: true, name: 'Cancel' }));
  await waitFor(() => expect(screen.queryByRole('dialog', { hidden: true })).toBeNull());
  expect(onRemove).not.toHaveBeenCalled();
  fireEvent.click((await openMenu('Other'))[2]!);
  dialog = await screen.findByRole('dialog', { hidden: true });
  fireEvent.click(within(dialog).getByRole('button', { hidden: true, name: 'Remove' }));
  await waitFor(() => expect(onRemove).toHaveBeenCalledWith('/p/Other'));
});

it('deletes a project only after confirmation and keeps the open project undeletable', async () => {
  const onDelete = vi.fn(async () => {});
  const renderWithDelete = () =>
    render(
      <ProjectStart
        library={{
          projectId: 'p',
          projectPath: '/p/Mine',
          projectsDir: '/p',
          projects: [item('Mine'), item('Other')],
        }}
        listFolder={vi.fn()}
        onCreate={vi.fn(async () => {})}
        onCreateWithMedia={vi.fn(async () => {})}
        onOpen={vi.fn(async () => {})}
        onRename={vi.fn(async () => {})}
        onDuplicate={vi.fn(async () => {})}
        onRemove={vi.fn(async () => {})}
        onDelete={onDelete}
      />,
    );
  renderWithDelete();
  expect(labels(await openMenu('Mine'))).not.toContain('Delete project…');
  cleanup();
  renderWithDelete();
  const entries = await openMenu('Other');
  const del = entries.find((e) => e.textContent === 'Delete project…')!;
  expect(del).toBeTruthy();
  expect(del.getAttribute('data-agent-confirm')).toBeTruthy();
  fireEvent.click(del);
  const dialog = await screen.findByRole('dialog', { hidden: true });
  expect(dialog.textContent).toContain('Delete “Other”?');
  expect(dialog.textContent).toContain(
    'Your original media and any other files in its folder are kept.',
  );
  fireEvent.click(within(dialog).getByRole('button', { hidden: true, name: 'Delete project' }));
  await waitFor(() => expect(onDelete).toHaveBeenCalledWith('/p/Other'));
});

it('opens the folder from the desktop app', async () => {
  const invoke = vi.fn(async () => undefined);
  Object.defineProperty(window, '__TAURI__', {
    configurable: true,
    value: { core: { invoke }, event: { listen: vi.fn(async () => () => {}) } },
  });
  show();
  const entries = await openMenu('Other');
  expect(labels(entries)[2]).toBe('Show in folder');
  fireEvent.click(entries[2]!);
  await waitFor(() => expect(invoke).toHaveBeenCalledWith('open_folder', { path: '/p/Other' }));
});
