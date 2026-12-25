import * as THREE from 'three/webgpu';
import {
  abs, Break, cameraPosition, cameraProjectionMatrixInverse, cameraWorldMatrix, dot, exp, float, Fn, If, length,
  Loop, max, min, mix, normalize, oneMinus, positionGeometry, reflect, screenSize, sin, smoothstep, step, uniform, varying,
  vec2, vec3, vec4,
} from 'three/tsl';
import type { VizFrame } from '../frame';
import { smoothstep as ease, type CameraPose, type SceneColors, type VizScene } from '../scene-types';
import { Reaction } from './reaction';
import { evenGain, shadeAccent } from './tint';

// One cell of the temple is 2 units wide and is mirrored into the next one. The eye flies toward -z.
const FOLDS = 4;
const SCALE = 2.72; // Size of a fold against the next smaller one.
const PERIOD = 4; // Units after which the mirrored cells repeat along the flight.
const FOV = 68;
const HALL = 0.31; // Half the width of the hall kept free for the flight.
const HALL_SPRING = 0.1; // Height at which its walls turn into the arch.
const SWAY = 0.075; // How far the eye leaves the axis of the hall.
const SPEED = 0.16; // Units per second in silence.
const SPEED_LOUD = 0.34; // Added at full intensity.
const REACH = 7.5; // Units. The haze has closed long before.
const MAX_STEPS = 76;
const HAZE = 0.4; // Extinction per unit.
const VEIN = 0.0062; // Radius of the bright core of a vein.
const PULSE_SPEED = 6.2; // Units per second of the light a kick sends down the veins.
const REFOLD_SECONDS = 2.2;

type Scalar = THREE.Node<'float'>;
type Vector = THREE.Node<'vec3'>;

function square(x: Scalar): Scalar {
  return x.mul(x);
}

/** A flight through the halls of a folded box. Every fold is a mirror or a turn, so the distance estimate stays exact enough to march at full stride. */
export class FractalScene implements VizScene {
  readonly name = 'FRACTAL';
  readonly group = new THREE.Group();
  readonly fogNear = 5;
  readonly fogFar = 20;
  private readonly reaction = new Reaction();
  private readonly main = uniform(new THREE.Color());
  private readonly hot = uniform(new THREE.Color());
  private readonly side = uniform(new THREE.Color());
  private readonly deep = uniform(new THREE.Color());
  private readonly fade = uniform(1);
  private readonly travel = uniform(0);
  private readonly turnA = uniform(new THREE.Vector2(1, 0));
  private readonly turnB = uniform(new THREE.Vector2(1, 0));
  private readonly shape = uniform(new THREE.Vector3(1, 1, 1));
  private readonly vein = uniform(1);
  private readonly pulse = uniform(new THREE.Vector2(99, 0));
  private readonly flash = uniform(new THREE.Vector2(99, 0));
  private readonly dawn = uniform(1);
  private lastTime = -Infinity;
  private lastSpeed = 0;
  private hallAt = 0;
  private snares = 0;

  constructor() {
    const material = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, depthTest: false, fog: false });
    material.name = 'FRACTAL temple';
    const corner = positionGeometry.xy;
    material.vertexNode = vec4(corner, 0.5, 1);
    const at = varying(corner);
    material.fragmentNode = Fn(() => this.picture(at))();
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
    mesh.frustumCulled = false;
    // Over the dust, which would otherwise hang in front of the walls.
    mesh.renderOrder = 10;
    this.group.add(mesh);
  }

  /** Distance to the stone (x), to the nearest vein (y), and how far behind the walls of the hall the point lies (z). */
  private field(point: Vector): Vector {
    // Mirror the space into one cell. The mirrors meet, so there is no seam between two cells.
    const q = abs(point.add(vec3(1, 1, 1).add(400)).mod(4).sub(2)).sub(1).toVar();
    const veins = float(9).toVar();
    let scale = 1;
    for (let i = 0; i < FOLDS; i++) {
      // Fold into one of the 48 mirrored wedges of a cube.
      const a = abs(q);
      const high = max(a.x, a.y);
      const low = min(a.x, a.y);
      const x = max(high, a.z);
      const rest = min(high, a.z);
      const y = max(low, rest);
      const z = min(low, rest);
      scale *= SCALE;
      const shift = this.shape.mul(SCALE - 1);
      const lift = shift.z.mul(0.5);
      q.assign(vec3(x.mul(SCALE).sub(shift.x), y.mul(SCALE).sub(shift.y), lift.sub(abs(z.mul(SCALE).sub(lift)))));
      // Two small turns bend the right angles into buttresses and ribs.
      const turn = i % 2 === 0 ? this.turnA : this.turnB;
      const u = i % 2 === 0 ? q.xy : q.yz;
      const c = u.x.mul(turn.x).sub(u.y.mul(turn.y));
      const s = u.x.mul(turn.y).add(u.y.mul(turn.x));
      q.assign(i % 2 === 0 ? vec3(c, s, q.z) : vec3(q.x, c, s));
      if (i === 1 || i === 2) {
        const line = length(q.yz.sub(vec2(-0.62, 0.36))).div(scale);
        veins.assign(min(veins, line));
      }
    }
    const box = abs(q).sub(vec3(1.02, 0.94, 0.86));
    const solid = length(max(box, 0)).add(min(max(box.x, max(box.y, box.z)), 0)).div(scale);
    // The hall is cut out last. Whatever the folds do, the way of the eye stays free.
    const arch = length(vec2(point.x, max(point.y.sub(HALL_SPRING), 0))).sub(HALL);
    const hall = max(arch, point.y.negate().sub(HALL * 0.8));
    return vec3(max(solid, hall.negate()), veins, hall);
  }

  // How much light the veins carry at a depth: a slow flow, and the pulse of the kick running away from the eye.
  private current(ahead: Scalar, z: Scalar): Scalar {
    const flow = sin(z.mul(Math.PI)).mul(0.3).add(0.72);
    const crest = exp(square(ahead.sub(this.pulse.x).div(0.42)).negate()).mul(this.pulse.y);
    return flow.mul(this.vein).add(crest);
  }

  private picture(at: THREE.Node<'vec2'>) {
    const near = cameraProjectionMatrixInverse.mul(vec4(at, 1, 1));
    const ray = normalize(cameraWorldMatrix.mul(vec4(near.xyz.div(near.w), 0)).xyz).toVar();
    const origin = cameraPosition.sub(vec3(0, 0, this.travel)).toVar();
    const pixel = float(2 * Math.tan(FOV * Math.PI / 360)).div(screenSize.y);

    const t = float(0.02).toVar();
    const last = float(0).toVar();
    const glow = float(0).toVar();
    const halo = float(0).toVar();
    Loop(MAX_STEPS, () => {
      const point = origin.add(ray.mul(t));
      const near = this.field(point).toVar();
      last.assign(near.x);
      const cone = t.mul(pixel);
      const stride = near.x.max(cone).toVar();
      // The core of a vein is the closest pass of the ray, never thinner than a pixel. Its halo is summed up.
      const width = cone.mul(1.2).add(VEIN);
      const veil = exp(t.mul(-HAZE));
      // Veins only burn inside the walls, never across the free hall, and die away in the wide side rooms.
      const buried = smoothstep(0.01, 0.09, near.z).mul(oneMinus(smoothstep(0.13, 0.34, near.z).mul(0.9)));
      const power = this.current(ray.z.negate().mul(t), point.z).mul(veil).mul(buried);
      const d2 = square(near.y);
      const pass = square(width).div(d2.add(square(width)));
      glow.assign(max(glow, power.mul(pass).mul(float(VEIN * 1.6).div(width).min(1))));
      halo.addAssign(power.mul(stride).mul(0.0024).div(d2.add(0.0024)));
      If(near.x.lessThan(cone.mul(0.6)), () => { Break(); });
      // Near a vein the steps shrink with its distance, so that none is jumped over.
      const careful = mix(stride, stride.min(near.y.mul(0.75).add(width.mul(0.4))), step(0.01, near.z));
      t.addAssign(careful.mul(0.95));
      If(t.greaterThan(REACH), () => { Break(); });
    });

    const color = vec3(0).toVar();
    const veil = exp(t.mul(-HAZE)).toVar();
    If(t.lessThan(REACH), () => {
      const point = origin.add(ray.mul(t)).toVar();
      const e = t.mul(pixel).mul(1.2).max(0.0009);
      // Four taps on a tetrahedron, as wide as the pixel: detail ends where the picture does.
      const normal = vec3(0).toVar();
      for (const [x, y, z] of [[1, -1, -1], [-1, -1, 1], [-1, 1, -1], [1, 1, 1]]) {
        const tap = vec3(x, y, z);
        normal.addAssign(tap.mul(this.field(point.add(tap.mul(e))).x));
      }
      normal.assign(normalize(normal.add(ray.mul(-0.00001))));
      const outside = this.field(point.add(normal.mul(0.045))).toVar();
      const wide = this.field(point.add(normal.mul(0.16))).x;
      const open = outside.x.div(0.045).clamp(0, 1).mul(0.6).add(wide.div(0.16).clamp(0, 1).mul(0.4)).toVar();
      const facing = dot(normal, ray).negate().clamp(0, 1);
      const rim = square(square(oneMinus(facing))).mul(0.9).add(0.1);

      // The veins light the metal round them.
      const ahead = ray.z.negate().mul(t);
      const current = this.current(ahead, point.z);
      const lit = current.mul(float(0.0016).div(square(outside.y).add(0.0016)).mul(0.9).add(exp(outside.y.mul(-11)).mul(0.1)));
      // Daylight stands far down the hall and grazes the walls.
      const down = vec3(0, 0.12, -1).sub(vec3(point.x, point.y, 0)).normalize();
      const graze = dot(normal, down).max(0);
      const mirror = reflect(ray, normal);
      const gleam = square(square(dot(mirror, down).max(0))).mul(rim);
      const sun = this.main.mul(graze.mul(0.12)).add(mix(this.main, this.hot, 0.4).mul(gleam.mul(1.5))).mul(this.dawn).mul(open);
      // A low lamp at the eye keeps the near stone from going flat.
      const lamp = this.side.mul(facing.mul(0.026).add(square(square(facing)).mul(0.09))).mul(exp(t.mul(-1.5))).mul(open);

      // One hall lights up on the snare.
      const strike = exp(square(ahead.sub(this.flash.x).div(0.55)).negate()).mul(this.flash.y);
      const fill = this.side.mul(strike).mul(facing.mul(0.35).add(rim.mul(0.5))).mul(open.mul(0.85).add(0.15));
      color.assign(this.main.mul(lit).mul(open.mul(0.8).add(0.2)).mul(rim.mul(1.5).add(0.6)).add(sun).add(lamp).add(fill));
      // Lit stone levels off below the veins, so that they stay the brightest thing in the hall.
      const peak = max(color.x, max(color.y, color.z)).toVar();
      color.divAssign(peak.mul(0.7).add(1));
    });

    // The haze is brighter toward the end of the hall.
    const forward = ray.z.negate().max(0);
    const sun = square(square(square(forward)));
    const air = this.deep.mul(0.3).add(mix(this.main, this.hot, 0.2).mul(sun.mul(sun).mul(0.6))).mul(this.dawn);
    color.assign(color.mul(veil).add(air.mul(oneMinus(veil))));
    const core = glow.mul(1.15).toVar();
    const warm = mix(this.side, this.hot, smoothstep(0.15, 1.1, core));
    color.addAssign(warm.mul(core.div(core.mul(0.45).add(1))).add(this.side.mul(halo.div(halo.add(0.5)).mul(0.24))));
    // Where wall, vein and haze add up, the brightness rolls off as a whole and keeps its colour and its drawing.
    const peak = max(color.x, max(color.y, color.z));
    color.divAssign(peak.mul(0.28).add(1));
    return vec4(color.mul(this.fade), 1);
  }

  update(frame: VizFrame, time: number, colors: SceneColors, fade: number): void {
    const hit = this.reaction;
    hit.update(frame, time);
    const energy = frame.intensity;
    const elapsed = time - this.lastTime;
    const refold = ease(0, 0.4, hit.dropAge) * (1 - ease(0.75, REFOLD_SECONDS, hit.dropAge));
    const speed = SPEED + SPEED_LOUD * energy + 0.5 * refold;
    if (elapsed > 0 && elapsed <= frame.dt * 2 + 0.001) {
      this.travel.value = (this.travel.value + elapsed * (speed + this.lastSpeed) * 0.5) % PERIOD;
    }
    this.lastTime = time;
    this.lastSpeed = speed;
    const kick = Math.exp(-hit.kickAge / 0.3);
    this.fade.value = fade;
    this.main.value.copy(colors.main);
    this.hot.value.copy(colors.hot);
    this.deep.value.copy(colors.deep);
    shadeAccent(this.side.value, colors.main, 30);
    const gain = evenGain(colors.main);
    this.main.value.multiplyScalar(gain);
    this.side.value.multiplyScalar(evenGain(this.side.value));
    this.hot.value.multiplyScalar(0.4 + 0.6 * gain);

    // The folds drift for minutes without repeating and lean with the bass.
    const a = 0.1 * Math.sin(time * 0.071) + 0.06 * Math.sin(time * 0.043 + 1) + 0.05 * frame.bass + 0.3 * refold;
    const b = 0.09 * Math.sin(time * 0.057 + 2) - 0.04 * frame.bass - 0.26 * refold;
    this.turnA.value.set(Math.cos(a), Math.sin(a));
    this.turnB.value.set(Math.cos(b), Math.sin(b));
    this.shape.value.set(1 + 0.03 * Math.sin(time * 0.083), 0.97 + 0.05 * Math.sin(time * 0.061 + 1), 1.02 + 0.06 * Math.sin(time * 0.049) + 0.14 * refold);
    // The whole picture flashes on a drop. The light in here holds back for a moment, so that the refolding shows.
    const hold = 1 - 0.75 * Math.exp(-hit.dropAge / 0.3);
    this.vein.value = (0.42 + 0.35 * energy + 0.3 * frame.bass + 0.3 * frame.high * energy + 0.7 * refold) * hold;
    this.pulse.value.set(hit.kickAge * PULSE_SPEED, 1.3 * kick * (0.35 + 0.65 * energy) * hold);
    if (hit.snareCount !== this.snares) {
      this.snares = hit.snareCount;
      this.hallAt = 0.9 + (hit.snareCount * 2 % 3) * 0.75;
    }
    this.flash.value.set(this.hallAt, 0.95 * Math.exp(-hit.snareAge / 0.17) * (0.4 + 0.6 * energy));
    this.dawn.value = (0.72 + 0.42 * energy) * hold;
  }

  cameraPose(_frame: VizFrame, time: number, out: CameraPose): void {
    out.position.set(SWAY * Math.sin(time * 0.19), 0.02 + SWAY * 0.7 * Math.sin(time * 0.27), 0);
    out.target.set(0.5 * Math.sin(time * 0.13 + 0.6), 0.1 + 0.24 * Math.sin(time * 0.17), -1.6);
    out.fov = FOV;
    out.roll = 0.22 * Math.sin(time * 0.11);
  }
}
