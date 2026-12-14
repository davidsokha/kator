// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FolderListing } from '../agent-client.js';
import { FileBrowser, type ListFolder } from './FileBrowser.js';

const LISTING: FolderListing = {
  path: '/home/me/subs',
  name: 'subs',
  parent: '/home/me',
  truncated: false,
  roots: [{ name: 'Home', path: '/home/me' }],
  entries: [
    { name: 'season', path: '/home/me/subs/season', type: 'folder' },
    {
      name: 'ep1.srt',
      path: '/home/me/subs/ep1.srt',
      type: 'media',
      kind: 'subtitle',
      sizeBytes: 2048,
    },
    {
      name: 'ep2.vtt',
      path: '/home/me/subs/ep2.vtt',
      type: 'media',
      kind: 'subtitle',
      sizeBytes: 4096,
    },
  ],
};

function Harness({ listFolder }: { readonly listFolder: ListFolder }) {
  const [selected, setSelected] = useState<readonly string[]>([]);
  return (
    <>
      <FileBrowser
        listFolder={listFolder}
        mode="subtitle"
        selected={selected}
        onSelectedChange={setSelected}
      />
      <output aria-label="chosen">{selected.join(',')}</output>
    </>
  );
}

afterEach(() => cleanup());

describe('FileBrowser subtitle mode', () => {
  it('asks the server for subtitle files and offers no select-all', async () => {
    const listFolder = vi.fn<ListFolder>(() => Promise.resolve(LISTING));
    render(<Harness listFolder={listFolder} />);
    await screen.findByText('ep1.srt');
    expect(listFolder).toHaveBeenCalledWith(undefined, 'subtitle');
    expect(screen.queryByRole('button', { name: 'Select all' })).toBeNull();
  });

  it('chooses one file at a time and lets the person clear the choice', async () => {
    render(<Harness listFolder={() => Promise.resolve(LISTING)} />);
    fireEvent.click(await screen.findByRole('button', { name: /ep1\.srt/ }));
    expect(screen.getByLabelText('chosen').textContent).toBe('/home/me/subs/ep1.srt');
    fireEvent.click(screen.getByRole('button', { name: /ep2\.vtt/ }));
    expect(screen.getByLabelText('chosen').textContent).toBe('/home/me/subs/ep2.vtt');
    fireEvent.click(screen.getByRole('button', { name: /ep2\.vtt/ }));
    expect(screen.getByLabelText('chosen').textContent).toBe('');
  });

  it('still opens folders, and says so when a folder has no subtitle files', async () => {
    const listFolder = vi
      .fn<ListFolder>()
      .mockResolvedValueOnce(LISTING)
      .mockResolvedValueOnce({ ...LISTING, path: '/home/me/subs/season', entries: [] });
    render(<Harness listFolder={listFolder} />);
    fireEvent.click(await screen.findByRole('button', { name: /season/ }));
    await waitFor(() =>
      expect(
        screen.getByText('No subtitle files (.srt, .vtt or .ass) in this folder.'),
      ).toBeTruthy(),
    );
    expect(listFolder).toHaveBeenLastCalledWith('/home/me/subs/season', 'subtitle');
  });
});
