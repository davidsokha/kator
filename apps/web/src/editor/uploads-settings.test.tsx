// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { UploadsResponse } from '@kator/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { UploadsSettings } from './UploadsSettings.js';

afterEach(cleanup);

const copy = (id: string, usedBy: string[] = [], missingProjects: string[] = []) => ({
  id,
  name: `${id}.mp4`,
  sizeBytes: 1024 ** 2,
  usedBy,
  missingProjects,
});
const response = (...uploads: ReturnType<typeof copy>[]): UploadsResponse => ({
  uploads,
  totalBytes: uploads.length * 1024 ** 2,
});
const button = (name: RegExp) => screen.queryByRole('button', { name, hidden: true });
const confirmation = () => screen.getAllByRole('dialog', { hidden: true }).at(-1)!;

describe('uploaded media settings', () => {
  it('removes all unused copies after confirmation, never used or uncertain ones', async () => {
    const list = vi
      .fn()
      .mockResolvedValue(
        response(copy('used', ['Wedding']), copy('a'), copy('b'), copy('moved', [], ['Trip'])),
      );
    const remove = vi.fn().mockResolvedValue(response(copy('used', ['Wedding'])));
    render(<UploadsSettings api={{ list, remove }} />);
    await screen.findByText('Used by Wedding');
    expect(button(/^Remove used\.mp4/)).toBeNull();
    fireEvent.click(button(/^Remove unused/)!);
    expect(remove).not.toHaveBeenCalled();
    const confirm = within(confirmation()).getByRole('button', { name: 'Remove', hidden: true });
    expect(confirm.hasAttribute('data-agent-confirm')).toBe(true);
    fireEvent.click(confirm);
    await waitFor(() => expect(remove).toHaveBeenCalledWith(['a', 'b']));
    await waitFor(() => expect(screen.queryByText('a.mp4')).toBeNull());
  });

  it('warns about a missing project and shows why a removal was refused', async () => {
    const list = vi.fn().mockResolvedValue(response(copy('moved', [], ['Trip'])));
    const remove = vi.fn().mockRejectedValue(new Error('UNSUPPORTED_MUTATION: Still in use.'));
    render(<UploadsSettings api={{ list, remove }} />);
    await screen.findByText('moved.mp4');
    fireEvent.click(button(/^Remove moved\.mp4/)!);
    expect(confirmation().textContent).toContain('If you moved Trip');
    fireEvent.click(within(confirmation()).getByRole('button', { name: 'Remove', hidden: true }));
    await screen.findByText('Still in use.');
    expect(list).toHaveBeenCalledTimes(2);
  });

  it('says when there are no uploads', async () => {
    render(<UploadsSettings api={{ list: async () => response(), remove: vi.fn() }} />);
    await screen.findByText('No uploaded media');
  });
});
