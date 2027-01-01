import * as THREE from 'three/webgpu';
import { createFrame, type VizFrame } from '../frame';
import { createPose, type CameraPose, type SceneColors, type VizScene } from '../scene-types';
import { accent, Reaction } from '../scenes/reaction';
import { evenGain } from '../scenes/tint';
import { Batch, Surface } from './batch';
import type { Coating, Finish, Shape, SurfaceFinish } from './materials';

export type Paint = (stage: StudioScene, frame: VizFrame, time: number) => void;
export type Tint = THREE.Color;
export const TAU = 2 * Math.PI;
export const PI = Math.PI;
export const half = PI / 2;
export const { sin, cos, abs, sqrt, floor, pow, max, min, exp } = Math;
export function wrap(value: number, length = 1): number { return value - Math.floor(value / length) * length; }
export function hash(i: number): number {
  let x = Math.imul(Math.round(i * 467) ^ 0x283a14db, 0x7feb352d);
  x = Math.imul(x ^ x >>> 15, 0x846ca68b);
  return ((x ^ x >>> 16) >>> 0) / 4294967296;
}
export function bell(x: number): number { return Math.exp(-x * x); }
export function ease(x: number): number { return x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x); }

const initial: SceneColors = {
  main: new THREE.Color('#9dff1e'), hot: new THREE.Color('#e8ff9a'),
  deep: new THREE.Color('#2c4d00'), background: new THREE.Color('#030402'),
};
const yAxis = new THREE.Vector3(0, 1, 0);

/** Reusable equipment for the native scenes. A score supplies world-space transforms,
 * materials, lights, camera and musical timing. The renderer still owns all post FX. */
export class StudioScene implements VizScene {
  readonly group = new THREE.Group();
  fogNear = 12;
  fogFar = 65;
  readonly main = new THREE.Color();
  readonly hot = new THREE.Color();
  readonly side = new THREE.Color();
  readonly fill = new THREE.Color();
  readonly steel = new THREE.Color();
  readonly dark = new THREE.Color();
  readonly white = new THREE.Color(0.93, 0.96, 1);
  readonly reaction = new Reaction();
  readonly pose = createPose();
  readonly root = this.group.rotation;
  /** A compact bass / transient envelope for physical travel, in [0,1]. */
  hit = 0;
  private readonly pool = new Map<string, Batch>();
  private readonly patches: Surface[] = [];
  private readonly m = new THREE.Matrix4();
  private readonly angles = new THREE.Euler(0, 0, 0, 'ZYX');
  private readonly spin = new THREE.Quaternion();
  private readonly place = new THREE.Vector3();
  private readonly size = new THREE.Vector3();
  private readonly forward = new THREE.Vector3();
  private readonly across = new THREE.Vector3();
  private readonly up = new THREE.Vector3();
  private readonly tint = new THREE.Color();
  private readonly spinX = new THREE.Vector3();
  private readonly spinY = new THREE.Vector3();
  private exposure = 1;

  constructor(readonly name: string, private readonly paint: Paint) {
    // Material, vertex layout and capacity are known before the first GPU compile.
    this.group.name = name;
    this.update(createFrame(), 0, initial, 1);
  }

  update(f: VizFrame, time: number, colors: SceneColors, fade: number): void {
    this.main.copy(colors.main);
    this.hot.copy(colors.hot);
    this.exposure = fade * (0.7 + evenGain(this.main) * 0.3);
    this.hit = 0.48 * f.kick + 0.2 * f.bass + 0.17 * f.sub + 0.15 * f.drop;
    this.reaction.update(f, time);
    this.paint(this, f, time);
    for (const batch of this.pool.values()) batch.finish();
    for (const patch of this.patches) patch.finish();
  }

  /** Two supporting colours follow the chosen palette, even after a live palette change. */
  grade(secondary: number, rim: number, near = 12, far = 65): void {
    this.fogNear = near;
    this.fogFar = far;
    accent(this.side, this.main, secondary);
    accent(this.fill, this.main, rim);
    // Keep a single dominant stage colour and reserve the rim for warm or cool light.
    this.side.lerp(this.main, 0.073).lerp(this.white, 0.06);
    this.fill.lerp(this.side, 0.17).lerp(this.white, 0.055);
    this.steel.copy(this.white).lerp(this.side, 0.37);
    this.dark.copy(this.fill).lerp(this.white, 0.41).multiplyScalar(0.24);
  }

  /** A distant scattering layer with its own rotation. Call after view(). */
  sky(color: Tint, power: number, elevation = 0, yaw = 0, tilt = 0): void {
    const p = this.pose.position;
    this.part('dome', p.x, p.y, p.z, 294, 294, 294, color, power, elevation, yaw, tilt, 'sky');
  }

  /** Scratch colour for one draw, copied immediately into a batch. */
  mix(a: Tint, b: Tint, t: number): Tint { return this.tint.copy(a).lerp(b, t); }

  view(x: number, y: number, z: number, tx: number, ty: number, tz: number, fov = 55, roll = 0): void {
    const pose = this.pose;
    pose.position.set(x, y, z);
    pose.target.set(tx, ty, tz);
    pose.fov = fov;
    pose.roll = roll;
    this.forward.subVectors(pose.position, pose.target).normalize();
    this.across.crossVectors(yAxis, this.forward).normalize();
    this.up.crossVectors(this.forward, this.across);
  }

  cameraPose(_f: VizFrame, _time: number, out: CameraPose): void {
    out.position.copy(this.pose.position);
    out.target.copy(this.pose.target);
    out.fov = this.pose.fov;
    out.roll = this.pose.roll;
  }

  private draw(form: Shape, finish: Finish, tint: Tint, power: number): void {
    const key = form + ':' + finish;
    let batch = this.pool.get(key);
    if (!batch) {
      batch = new Batch(this.group, form, finish);
      this.pool.set(key, batch);
    }
    batch.add(this.m, tint, Math.max(0, power) * this.exposure);
  }

  /** Rotations are local X, then Y, then world Z. Lit geometry writes depth. */
  part(form: Shape, x: number, y: number, z: number, w: number, h: number, d: number,
    color: Tint, power = 1, rx = 0, ry = 0, rz = 0, coat: Coating = 'alloy'): void {
    if (rx || ry || rz) {
      this.spin.setFromEuler(this.angles.set(rx, ry, rz));
      this.m.compose(this.place.set(x, y, z), this.spin, this.size.set(w, h, d));
    } else this.m.makeScale(w, h, d).setPosition(x, y, z);
    this.draw(form, coat, color, power);
  }

  box(x: number, y: number, z: number, w: number, h: number, d: number, color: Tint,
    power = 1, rx = 0, ry = 0, rz = 0): void {
    this.part('box', x, y, z, w, h, d, color, power, rx, ry, rz);
  }

  light(x: number, y: number, z: number, w: number, h: number, d: number, color: Tint,
    power = 1, rx = 0, ry = 0, rz = 0): void {
    this.part('box', x, y, z, w, h, d, color, power, rx, ry, rz, 'lit');
  }

  sphere(x: number, y: number, z: number, radius: number, color: Tint, power = 1, bright = false): void {
    const d = radius * 2;
    this.m.makeScale(d, d, d).setPosition(x, y, z);
    this.draw('sphere', bright ? 'lit' : 'alloy', color, power);
  }

  gem(x: number, y: number, z: number, radius: number, color: Tint, power = 1): void {
    const d = radius * 2;
    this.m.makeScale(d, d, d).setPosition(x, y, z);
    this.draw('pearl', 'lit', color, power);
  }

  ring(x: number, y: number, z: number, r: number, color: Tint,
    power = 1, rx = 0, ry = 0, rz = 0, thick = false): void {
    this.part(thick ? 'tyre' : 'ring', x, y, z, r, r, r, color, power, rx, ry, rz, thick ? 'alloy' : 'lit');
  }

  /** Place a model in a moving orthonormal frame without Euler singularities.
   * +X is the supplied right vector, +Z is the forward direction. */
  directed(form: Shape, x: number, y: number, z: number, w: number, h: number, d: number,
    rx: number, ry: number, rz: number, fx: number, fy: number, fz: number,
    color: Tint, power = 1, coat: Coating = 'alloy'): void {
    this.place.set(fx, fy, fz);
    this.spinX.set(rx, ry, rz);
    this.spinY.crossVectors(this.place, this.spinX);
    this.m.makeBasis(this.spinX, this.spinY, this.place).scale(this.size.set(w, h, d)).setPosition(x, y, z);
    this.draw(form, coat, color, power);
  }

  /** World-space rod. Width is the diameter. */
  beam(x: number, y: number, z: number, xx: number, yy: number, zz: number, width: number,
    color: Tint, power = 1, solid = false): void {
    this.rod(solid ? 'box' : 'tube', x, y, z, xx, yy, zz, width, color, power, solid ? 'alloy' : 'lit');
  }

  /** Aim the local vertical axis of a turned or tapered part at two sockets. */
  rod(form: Shape, x: number, y: number, z: number, xx: number, yy: number, zz: number,
    width: number, color: Tint, power = 1, coat: Coating = 'alloy'): void {
    this.place.set(xx - x, yy - y, zz - z);
    const length = this.place.length();
    if (length < 1e-6) return;
    this.spin.setFromUnitVectors(yAxis, this.place.multiplyScalar(1 / length));
    this.m.compose(this.place.set((x + xx) / 2, (y + yy) / 2, (z + zz) / 2), this.spin, this.size.set(width, length, width));
    this.draw(form, coat, color, power);
  }

  /** Camera-facing glow or star. Its source is depth tested, even when its halo is large. */
  halo(x: number, y: number, z: number, width: number, color: Tint, gain: number, height = width, star = false): void {
    this.m.makeBasis(this.across, this.up, this.forward).scale(this.size.set(width, height, 1)).setPosition(x, y, z);
    this.draw('quad', star ? 'star' : 'glow', color, gain);
  }

  shaft(x: number, y: number, z: number, xx: number, yy: number, zz: number, width: number, color: Tint, gain: number): void {
    this.spinY.set(xx - x, yy - y, zz - z);
    this.spinX.crossVectors(this.spinY, this.forward).normalize().multiplyScalar(width);
    this.m.makeBasis(this.spinX, this.spinY, this.forward).setPosition((x + xx) / 2, (y + yy) / 2, (z + zz) / 2);
    this.draw('quad', 'shaft', color, gain);
  }

  surface(index: number, columns: number, rows: number, material: boolean | SurfaceFinish = false): Surface {
    return this.patches[index] ??= new Surface(this.group, columns, rows,
      typeof material === 'string' ? material : material ? 'silk' : 'surface');
  }
}
