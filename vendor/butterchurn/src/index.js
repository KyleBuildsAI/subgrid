import Visualizer from "./visualizer";

export { resolveSamplerName } from "./rendering/shaders/samplerNames";
export { supportsPrecision } from "./rendering/renderTarget";
export { UPSTREAM_DEFECTS } from "./upstreamDefects";
export {
  lineWidthFor,
  scaleDecay,
  scaleMeshMotion,
  scaleOpacity,
} from "./rendering/motionScale";

/**
 * @param {WebGL2RenderingContext} gl
 * @param {object} opts See index.d.ts (VisualizerOptions).
 * @returns {Promise<Visualizer>}
 */
export function createVisualizer(gl, opts) {
  return Visualizer.create(gl, opts);
}
