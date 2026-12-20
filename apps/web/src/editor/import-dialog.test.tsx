// @vitest-environment jsdom
import { StrictMode } from 'react';
import { cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ImportDialog } from './ImportDialog.js';

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(window, '__TAURI__');
});

it.each([[], ['C:/a.mp4', 'C:/b.wav']].map((paths) => ({ paths })))(
  'opens one desktop picker and handles $paths',
  async ({ paths }) => {
    const invoke = vi.fn(async () => paths);
    Object.defineProperty(window, '__TAURI__', {
      configurable: true,
      value: { core: { invoke }, event: { listen: vi.fn() } },
    });
    const onImport = vi.fn(async () => ({ unreadable: [], alreadyThere: 0 }));
    const onClose = vi.fn();
    const listFolder = vi.fn();
    render(
      <StrictMode>
        <ImportDialog
          open
          timelineEmpty
          progress={null}
          onClose={onClose}
          onImport={onImport}
          listFolder={listFolder}
        />
      </StrictMode>,
    );
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledWith(
      'pick_media_files',
      expect.objectContaining({ filterName: expect.any(String) }),
    );
    expect(listFolder).not.toHaveBeenCalled();
    if (paths.length) expect(onImport).toHaveBeenCalledWith(paths, true);
    else expect(onImport).not.toHaveBeenCalled();
  },
);
