import * as THREE from 'three/webgpu';
import {
  cameraProjectionMatrixInverse, cameraWorldMatrix, dot, exp, float, floor, Fn, fract, max, mix, positionGeometry, varying, vec2, vec3, vec4,
} from 'three/tsl';
import { accent } from './reaction';

export type Scalar = THREE.Node<'float'>;
export type Vector2 = THREE.Node<'vec2'>;
export type Vector = THREE.Node<'vec3'>;
export type Vector4 = THREE.Node<'vec4'>;

/** Two random numbers in 0..1 for a lattice point, without a sine, so both backends agree. */
export const hash2 = Fn(([point]: [Vector2]) => {
  const p = fract(vec3(point.x, point.y, point.x).mul(vec3(0.1031, 0.103, 0.0973))).toVar();
  p.addAssign(dot(p, p.yzx.add(33.33)));
  return fract(vec2(p.x.add(p.y).mul(p.z), p.x.add(p.z).mul(p.y)));
}).setLayout({ name: 'latticeHash', type: 'vec2', inputs: [{ name: 'point', type: 'vec2' }] });

/** exp() of three numbers at once. */
export function exp3(value: Vector): Vector {
  return vec3(exp(value.x), exp(value.y), exp(value.z));
}

/** Smooth noise in 0..1. The x axis repeats after `period` cells, so that angles close without a seam. */
export const wrapNoise = Fn(([point, period]: [Vector2, Scalar]) => {
  const cell = floor(point).toVar();
  const f = fract(point).toVar();
  const s = f.mul(f).mul(vec2(3).sub(f.mul(2))).toVar();
  const left = cell.x.sub(floor(cell.x.div(period)).mul(period)).toVar();
  const next = cell.x.add(1).toVar();
  const right = next.sub(floor(next.div(period)).mul(period)).toVar();
  const low = mix(hash2(vec2(left, cell.y)).x, hash2(vec2(right, cell.y)).x, s.x);
  const high = mix(hash2(vec2(left, cell.y.add(1))).x, hash2(vec2(right, cell.y.add(1))).x, s.x);
  return mix(low, high, s.y);
}).setLayout({ name: 'wrapNoise', type: 'float', inputs: [{ name: 'point', type: 'vec2' }, { name: 'period', type: 'float' }] });

/** Smooth noise in 0..1 on an open plane. The period is far outside every picture. */
export function planeNoise(point: Vector2): Scalar {
  return wrapNoise(point, float(4096));
}

/**
 * Dims a palette colour whose luminance is above `most`. The bloom picks pixels by luminance with
 * a hard limit of 0.3, and pure green passes it at a third of the strength that violet needs: without
 * this, the same wide surface is a gradient in one palette and a flat glowing patch in another.
 */
export function level(color: THREE.Color, most: number): THREE.Color {
  const luminance = 0.2126 * color.r + 0.7152 * color.g + 0.0722 * color.b;
  return luminance > most ? color.multiplyScalar(most / luminance) : color;
}

/**
 * The second colour of a picture, 36 degrees from the palette colour on the side where the two
 * stay apart: amber beside lime, crimson beside orange, but blue beside cyan and magenta beside violet.
 */
export function companion(out: THREE.Color, main: THREE.Color): THREE.Color {
  const cold = main.b > main.r || main.b > main.g;
  return accent(out, main, cold ? 36 : -36);
}

/** Presses bright colours below 1 / softness without changing their hue, so that lit areas keep their drawing. */
export function ceiling(color: Vector, softness: number): Vector {
  return color.div(max(color.r, max(color.g, color.b)).mul(softness).add(1));
}

/** Direction of the camera ray through this pixel, not normalised, for a plate from screenPlate. */
export function screenRay(): Vector {
  // At clip w = 1 the inverse projection leaves z at -1, so the direction is linear across the screen.
  const view = cameraProjectionMatrixInverse.mul(vec4(positionGeometry.xy, 0.5, 1)).xyz;
  return varying(cameraWorldMatrix.mul(vec4(view, 0)).xyz);
}

/** A plate that covers the picture from any camera and hides what was drawn before it. */
export function screenPlate(name: string, color: () => Vector4, order: number): THREE.Mesh {
  const material = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, depthTest: false, fog: false });
  material.name = name;
  material.vertexNode = vec4(positionGeometry.xy, 0, 1);
  material.fragmentNode = Fn(color)();
  const plate = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
  plate.frustumCulled = false;
  plate.renderOrder = order;
  return plate;
}
