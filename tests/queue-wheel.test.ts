import { describe, expect, it } from 'vitest';
import { queueWheel } from '../src/ui/queue';

describe('queue wheel', () => {
  const wheel = { deltaMode: 0, deltaY: 100, deltaX: 0, shiftKey: false, ctrlKey: false };

  it.each([48, 74])('adds whole notches to the pending destination for %i px rows', (height) => {
    expect(queueWheel(wheel, height, 10, 20, 500, false)).toEqual({ target: 20 + height, glide: true });
    expect(queueWheel({ ...wheel, deltaY: -200 }, height, 190, 180, 500, false)).toEqual({ target: 180 - 2 * height, glide: true });
    expect(queueWheel({ ...wheel, deltaMode: 1, deltaY: 3 }, height, 10, 10, 500, true)).toEqual({ target: 10 + height, glide: false });
  });

  it('uses wheel ticks when the system changes the pixel distance per notch', () => {
    expect(queueWheel({ ...wheel, wheelDeltaY: -120, deltaY: 64 }, 48, 0, 0, 500, false)).toEqual({ target: 48, glide: true });
    expect(queueWheel({ ...wheel, wheelDeltaY: 240, deltaY: -360 }, 74, 350, 350, 500, false)).toEqual({ target: 202, glide: true });
  });

  it('scales small steps from the actual position without acceleration or glide', () => {
    expect(queueWheel({ ...wheel, deltaY: 5 }, 48, 10, 90, 500, false)).toEqual({ target: 12.4, glide: false });
    expect(queueWheel({ ...wheel, deltaY: -2 }, 120, 10, 90, 500, false)).toEqual({ target: 8, glide: false });
  });

  it('contains both ends and leaves modified and sideways events alone', () => {
    expect(queueWheel(wheel, 74, 450, 450, 470, false)?.target).toBe(470);
    expect(queueWheel({ ...wheel, deltaY: -100 }, 48, 0, 0, 470, false)?.target).toBe(0);
    for (const change of [{ ctrlKey: true }, { shiftKey: true }, { deltaX: 5 }, { deltaY: 0 }]) {
      expect(queueWheel({ ...wheel, ...change }, 48, 10, 10, 500, false)).toBeNull();
    }
  });
});
