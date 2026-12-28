import { describe, expect, it, vi } from 'vitest';
import { softwareFrames } from '../src/viz/gpu-fence';

function fakeGl(renderer = 'ANGLE (Google, Vulkan SwiftShader Device)') {
  return {
    SYNC_GPU_COMMANDS_COMPLETE: 1, TIMEOUT_EXPIRED: 2, CONDITION_SATISFIED: 3, WAIT_FAILED: 4,
    getExtension: vi.fn(() => ({ UNMASKED_RENDERER_WEBGL: 5 })), getParameter: vi.fn(() => renderer),
    clientWaitSync: vi.fn(() => 2), fenceSync: vi.fn(() => ({})), deleteSync: vi.fn(), flush: vi.fn(),
  };
}

describe('CPU graphics backpressure', () => {
  it('does not fence native GPUs or devices that hide their renderer', () => {
    const gl = fakeGl('ANGLE (Apple, ANGLE Metal Renderer: Apple M3)');
    expect(softwareFrames(gl as unknown as WebGL2RenderingContext)).toBeNull();
    gl.getExtension.mockReturnValueOnce(null as never);
    expect(softwareFrames(gl as unknown as WebGL2RenderingContext)).toBeNull();
    expect(gl.fenceSync).not.toHaveBeenCalled();
  });

  it.each(['SwiftShader', 'llvmpipe (LLVM 18.1.8)', 'softpipe'])('keeps one frame in flight on %s', name => {
    const gl = fakeGl(name);
    const frames = softwareFrames(gl as unknown as WebGL2RenderingContext)!;
    const draw = vi.fn();
    frames.draw(draw);
    frames.draw(draw);
    expect(draw).toHaveBeenCalledOnce();
    expect(gl.clientWaitSync).toHaveBeenCalledWith(gl.fenceSync.mock.results[0].value, 0, 0);
    expect(gl.flush).toHaveBeenCalledOnce();
    gl.clientWaitSync.mockReturnValueOnce(gl.CONDITION_SATISFIED);
    frames.draw(draw);
    expect(draw).toHaveBeenCalledTimes(2);
    expect(gl.deleteSync).toHaveBeenCalledOnce();
    frames.clear();
    frames.clear();
    expect(gl.deleteSync).toHaveBeenCalledTimes(2);
    frames.draw(draw);
    gl.clientWaitSync.mockReturnValueOnce(gl.WAIT_FAILED);
    frames.draw(draw);
    expect(draw).toHaveBeenCalledTimes(4);
  });
});
