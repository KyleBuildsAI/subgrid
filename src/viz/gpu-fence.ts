/** A software driver shares the CPU with playback. Keep its command queue short.
 * Check the previous frame once per animation tick without blocking the UI. */
export function softwareFrames(gl: WebGL2RenderingContext) {
  const info = gl.getExtension('WEBGL_debug_renderer_info');
  if (!info || !/SwiftShader|llvmpipe|softpipe/i.test(gl.getParameter(info.UNMASKED_RENDERER_WEBGL))) return null;
  let fence: WebGLSync | null = null;
  const clear = () => {
    if (fence) gl.deleteSync(fence);
    fence = null;
  };
  return {
    clear,
    draw(render: () => void) {
      if (fence && gl.clientWaitSync(fence, 0, 0) === gl.TIMEOUT_EXPIRED) return;
      clear();
      render();
      fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      gl.flush();
    },
  };
}

export async function waitForGpu(gl: WebGL2RenderingContext): Promise<void> {
  const fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
  if (!fence) throw new Error('Could not follow the graphics work.');
  gl.flush();
  const channel = new MessageChannel();
  try {
    await new Promise<void>((resolve, reject) => {
      channel.port1.onmessage = () => {
        const status = gl.clientWaitSync(fence, 0, 0);
        if (status === gl.TIMEOUT_EXPIRED) channel.port2.postMessage(null);
        else if (status === gl.WAIT_FAILED) reject(new Error('The graphics work was interrupted.'));
        else resolve();
      };
      channel.port2.postMessage(null);
    });
  } finally {
    channel.port1.close();
    channel.port2.close();
    gl.deleteSync(fence);
  }
}
