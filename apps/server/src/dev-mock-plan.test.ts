import { describe, expect, it } from 'vitest';
import { planMockTrim, planMockUiCalls, requestedSeconds } from './dev-mock-plan.js';

describe('dev mock agent trim planning', () => {
  it('reads the length the prompt asks for', () => {
    expect(requestedSeconds('Trim the intro to 5 seconds')).toBe(5);
    expect(requestedSeconds('make it 2.5s')).toBe(2.5);
    expect(requestedSeconds('Cut a 15-second version')).toBe(15);
    expect(requestedSeconds('Make a quick reel')).toBe(3);
    expect(requestedSeconds('Make the intro shorter')).toBeNull();
  });

  it('trims to the requested length when the clip is long enough', () => {
    expect(planMockTrim('Trim the intro to 3 seconds', 'clip one', 4, 24, 1)).toEqual({
      kind: 'trim',
      targetSeconds: 3,
      frames: 72,
    });
  });

  it('explains instead of staging an edit the clip cannot meet', () => {
    const plan = planMockTrim('Trim the intro to 5 seconds', 'clip one', 4, 24, 1);
    expect(plan.kind).toBe('explain');
    if (plan.kind === 'explain') {
      expect(plan.message).toContain('only 4s long');
      expect(plan.message).toContain("can't make it 5s");
    }
    expect(planMockTrim('Trim to 4 seconds', 'clip one', 4, 24, 1).kind).toBe('explain');
  });

  it('picks a length that fits when none is named', () => {
    const plan = planMockTrim('Make the intro shorter', 'clip one', 3.958, 24, 1);
    expect(plan).toEqual({ kind: 'trim', targetSeconds: 3, frames: 72 });
    const short = planMockTrim('Make the intro shorter', 'clip one', 1, 24, 1);
    expect(short.kind).toBe('trim');
    if (short.kind === 'trim') expect(short.frames).toBeLessThan(24);
  });
});

describe('dev mock agent UI planning', () => {
  it('turns view requests into UI tool calls and leaves edit requests alone', () => {
    expect(planMockUiCalls('seek to 3s')).toEqual([{ tool: 'ui_seek', args: { seconds: 3 } }]);
    expect(planMockUiCalls('Select clip-02 please')).toEqual([
      { tool: 'ui_select_clip', args: { clipId: 'clip-02' } },
      { tool: 'ui_open_tab', args: { tab: 'inspector' } },
    ]);
    expect(planMockUiCalls('Trim the intro to 5 seconds')).toEqual([]);
  });
});
