import { describe, expect, it, vi } from 'vitest';

// Load the Node script without starting its lab. Only the captured bitmap matters here.
const script = '../scripts/dj-shots.mjs';

describe('DJ pictures', () => {
  it('rejects two identical stale frames and crops the stamp off the first fresh one', async () => {
    const { freshPicture } = await import(script);
    const rect = { x: 0, y: 0, width: 592, height: 592 };
    const area = { ...rect, height: rect.height + 4 };
    const frame = (shade: number) => {
      const pixels = new Uint8Array(area.width * area.height * 4);
      pixels.set([255, shade, 255, 255], ((rect.height + 2) * area.width + 2) * 4);
      return { isEmpty: () => false, getSize: () => area, toBitmap: () => pixels, crop: vi.fn(() => shade) };
    };
    const stale = frame(144);
    const fresh = frame(168);
    const capturePage = vi.fn().mockResolvedValueOnce(stale).mockResolvedValueOnce(stale).mockResolvedValue(fresh);
    expect(await freshPicture({ capturePage }, 'wheel-2x', rect, 168)).toBe(168);
    expect(capturePage).toHaveBeenCalledTimes(3);
    expect(capturePage).toHaveBeenCalledWith(area, { stayHidden: true });
    expect(stale.crop).not.toHaveBeenCalled();
    expect(fresh.crop).toHaveBeenCalledExactlyOnceWith(rect);
  });
});
