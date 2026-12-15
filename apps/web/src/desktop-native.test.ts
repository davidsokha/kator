import { describe, expect, it } from 'vitest';
import { getDesktopBridge, isDesktopShell } from './desktop-native.js';

describe('desktop native bridge', () => {
  it('is absent in a browser build', () => {
    expect(getDesktopBridge({})).toBeNull();
    expect(getDesktopBridge({ __TAURI__: {} })).toBeNull();
    expect(isDesktopShell({})).toBe(false);
  });

  it('exposes invoke and event listen when the shell provides the Tauri global', async () => {
    const calls: unknown[] = [];
    const source = {
      __TAURI__: {
        core: {
          invoke: async (command: string, args?: Record<string, unknown>) => {
            calls.push([command, args]);
            return ['C:/media/clip.mp4'];
          },
        },
        event: {
          listen: async (event: string, handler: (payload: { payload: unknown }) => void) => {
            calls.push(event);
            handler({ payload: ['C:/media/drop.mp4'] });
            return () => {};
          },
        },
      },
    };
    const bridge = getDesktopBridge(source);
    expect(bridge).not.toBeNull();
    expect(isDesktopShell(source)).toBe(true);
    expect(await bridge!.invoke<string[]>('pick_media_files')).toEqual(['C:/media/clip.mp4']);
    let received: string[] = [];
    const unlisten = await bridge!.listen<string[]>('kator://native-drop', (event) => {
      received = event.payload;
    });
    expect(received).toEqual(['C:/media/drop.mp4']);
    expect(unlisten).toBeTypeOf('function');
    expect(calls).toEqual([['pick_media_files', undefined], 'kator://native-drop']);
  });
});
