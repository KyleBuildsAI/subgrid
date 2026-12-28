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
