// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { clampOcrRegion, nudgeOcrRegion, OcrRegionOverlay } from './OcrRegionOverlay.js';

afterEach(() => cleanup());

describe('OCR region overlay', () => {
  it('keeps the region inside the picture and above its minimum size', () => {
    expect(clampOcrRegion({ x: -5, y: 95, w: 2, h: 90 })).toEqual({
      x: 0,
      y: 40,
      w: 12,
      h: 60,
    });
    expect(clampOcrRegion({ x: 80, y: 10, w: 50, h: 20 })).toEqual({
      x: 50,
      y: 10,
      w: 50,
      h: 20,
    });
  });

  it('moves with arrows and resizes with Shift+arrows', () => {
    const region = { x: 10, y: 20, w: 40, h: 20 };
    expect(nudgeOcrRegion(region, 'ArrowRight', false)).toEqual({
      x: 10.5,
      y: 20,
      w: 40,
      h: 20,
    });
    expect(nudgeOcrRegion(region, 'ArrowUp', true, 2)).toEqual({
      x: 10,
      y: 20,
      w: 40,
      h: 18,
    });
  });

  it('exposes a keyboard focus stop that nudges and resizes the transient region', () => {
    const onChange = vi.fn();
    render(<OcrRegionOverlay region={{ x: 10, y: 20, w: 40, h: 20 }} onChange={onChange} />);
    const region = screen.getByRole('group', { name: 'Subtitle OCR area' });
    expect(region.getAttribute('tabindex')).toBe('0');
    fireEvent.keyDown(region, { key: 'ArrowLeft' });
    expect(onChange).toHaveBeenLastCalledWith({ x: 9.5, y: 20, w: 40, h: 20 });
    fireEvent.keyDown(region, { key: 'ArrowDown', shiftKey: true });
    expect(onChange).toHaveBeenLastCalledWith({ x: 10, y: 20, w: 40, h: 22 });
    expect(onChange).toHaveBeenCalledTimes(2);
  });

  it('ignores input when disabled', () => {
    const onChange = vi.fn();
    render(
      <OcrRegionOverlay region={{ x: 10, y: 20, w: 40, h: 20 }} onChange={onChange} disabled />,
    );
    const region = screen.getByRole('group', { name: 'Subtitle OCR area' });
    expect(region.getAttribute('tabindex')).toBe('-1');
    expect(region.getAttribute('aria-disabled')).toBe('true');
    fireEvent.keyDown(region, { key: 'ArrowLeft' });
    expect(onChange).not.toHaveBeenCalled();
  });

  it('drags the region with pointer movement scaled to the overlay size', () => {
    const onChange = vi.fn();
    render(<OcrRegionOverlay region={{ x: 10, y: 20, w: 40, h: 20 }} onChange={onChange} />);
    const region = screen.getByRole('group', { name: 'Subtitle OCR area' });
    const overlay = region.parentElement!;
    vi.spyOn(overlay, 'getBoundingClientRect').mockReturnValue({
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: 100,
      bottom: 100,
      width: 100,
      height: 100,
      toJSON: () => ({}),
    });
    fireEvent.pointerDown(region, { button: 0, clientX: 10, clientY: 10, pointerId: 1 });
    fireEvent.pointerMove(region, { clientX: 20, clientY: 15, pointerId: 1 });
    expect(onChange).toHaveBeenLastCalledWith({ x: 20, y: 25, w: 40, h: 20 });
    fireEvent.pointerUp(region, { pointerId: 1 });
    fireEvent.pointerMove(region, { clientX: 40, clientY: 40, pointerId: 1 });
    expect(onChange).toHaveBeenCalledTimes(1);
  });
});
