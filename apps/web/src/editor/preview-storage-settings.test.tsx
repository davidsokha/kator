// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { PreviewStorageSettings } from './PreviewStorageSettings.js';

afterEach(cleanup);

it('changes the size, and keeps the old one with the reason when that is refused', async () => {
  const write = vi
    .fn()
    .mockRejectedValueOnce(new Error('UNSUPPORTED_MUTATION: Wait for the export.'))
    .mockResolvedValue({ size: 'extended' });
  render(<PreviewStorageSettings api={{ read: async () => ({ size: 'standard' }), write }} />);
  const large = screen.getByRole('button', { name: '2 GB' });
  await waitFor(() => expect(large.hasAttribute('disabled')).toBe(false));
  fireEvent.click(large);
  await screen.findByText('Wait for the export.');
  expect(large.getAttribute('aria-pressed')).toBe('false');
  fireEvent.click(large);
  await waitFor(() => expect(large.getAttribute('aria-pressed')).toBe('true'));
  expect(write).toHaveBeenLastCalledWith('extended');
  expect(screen.queryByText('Wait for the export.')).toBeNull();
  expect(screen.getByText(/1 hour 45 minutes/)).toBeTruthy();
});
