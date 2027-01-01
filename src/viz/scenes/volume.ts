import * as THREE from 'three/webgpu';
import {
  abs, attribute, cameraPosition, cameraProjectionMatrix, cameraViewMatrix, cos, dot, exp,
  float, Fn, fract, fwidth, length, max, min, mix, normalize, oneMinus, positionGeometry,
  reflect, sin, smoothstep, texture, texture3D, uniform, varying, varyingProperty, vec2, vec3, vec4,
} from 'three/tsl';
import type { VizFrame } from '../frame';
import { sceneModel } from '../scene-model';
import { smoothstep as ease, type CameraPose, type SceneColors, type VizScene } from '../scene-types';
import { Reaction } from './reaction';
import { ceiling, companion, level, screenPlate, screenRay, type Scalar, type Vector2 } from './screen';

const WHITE = new THREE.Color(1, 1, 1);
const EYE = new THREE.Vector3(2.83, 1.18, -0.46);
const BED = -1.654;
const TAU = Math.PI * 2;
const SIZE = 64;

function soft(x: Scalar, k: number | Scalar) {
  return exp(x.mul(x).mul(k).negate());
}

/** Four smooth, independent fields in one tile. Sample anywhere along the optical path. */
function* eddies(rand: () => number) {
  const data = new Uint8ClampedArray(SIZE ** 3 * 4);
  const fields = new Float32Array(16 ** 3);
  for (let channel = 0; channel < 4; channel++) {
    const n = [6, 7, 9, 13][channel];
    const space = n / SIZE;
    for (let i = 0; i < n ** 3; i++) fields[i] = (rand() + rand() - 1) * 0.82;
    for (let k = 0; k < SIZE; k++) {
      const z = Math.floor(space * k), w = ease(0, 1, space * k - z);
      const top = z * n * n, below = ((z + 1) % n) * n * n;
      for (let j = 0; j < SIZE; j++) {
        if (!(j % 32)) yield;
        const y = Math.floor(space * j), v = ease(0, 1, space * j - y);
        const a = y * n, b = ((y + 1) % n) * n;
        for (let i = 0; i < SIZE; i++) {
          const x = Math.floor(space * i), u = ease(0, 1, space * i - x);
          const l = (x + 1) % n;
          const lo = ((1 - u) * fields[top + a + x] + u * fields[top + a + l]) * (1 - v)
            + ((1 - u) * fields[top + b + x] + u * fields[top + b + l]) * v;
          const hi = ((1 - u) * fields[below + a + x] + u * fields[below + a + l]) * (1 - v)
            + ((1 - u) * fields[below + b + x] + u * fields[below + b + l]) * v;
          const index = ((k * SIZE + j) * SIZE + i) * 4 + channel;
          data[index] = 128 + (lo + (hi - lo) * w) * 158;
        }
      }
    }
  }
  const volume = new THREE.Data3DTexture(new Uint8Array(data.buffer), SIZE, SIZE, SIZE);
  volume.magFilter = volume.minFilter = THREE.LinearFilter;
  volume.wrapR = volume.wrapT = volume.wrapS = THREE.RepeatWrapping;
  volume.needsUpdate = true;
  return volume;
}

/** Sub-grid shear in the laser slice. Backtrace through staggered counter-rotating
 * eddies at successive scales. Their speed and first derivative vanish at the rim.
 * The small entrained strands need real area filtering in steep parts of the flow. */
function* vapour() {
  const size = 640;
  const density = new Uint8ClampedArray(size * size * 4);
  const spin = new Float32Array(128 * 128);
  let seed = 473;
  for (let i = 0; i < spin.length; i++) {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    spin[i] = ((seed & 0xffff) / 65536 - 0.5) * 10;
  }
  for (let y = 0; y < size; y++) {
    if (!(y % 2)) yield;
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4;
      let u = x / size, v = y / size;
      for (let n = 128; n >= 4; n >>= 1) {
        const ix = u * n + n * 0.071, iy = v * n - n * 0.203;
        const j = Math.round(ix), k = Math.round(iy);
        const dx = ix - j, dy = iy - k;
        const radius = 1 - 4 * (dx * dx + dy * dy);
        if (radius <= 0) continue;
        const a = spin[(j & (n - 1)) + ((k & (n - 1)) << 7)] * radius * radius;
        const s = Math.sin(a), c = Math.cos(a) - 1;
        u += (dx * c - dy * s) / n;
        v += (dy * c + dx * s) / n;
      }
      const a = TAU * u, b = TAU * v;
      const ridge = Math.sin(4 * a + 1.71 * Math.sin(2 * b + a) + 0.55 * Math.cos(3 * a - 4 * b));
      const tear = Math.sin(3 * b - 2 * a + 1.56 * Math.sin(3 * b + a) + Math.cos(2 * a - 3 * b));
      const A = 1 / (1 + 52 * ridge * ridge), B = 1 / (1 + 32 * tear * tear);
      density[i] = 196 * A + 81 * B + 25 * (1 - Math.abs(ridge));
      density[i + 1] = 139 * B + 87 * Math.exp(-4 * (ridge - 0.32) ** 2) + 22 * A;
      density[i + 2] = 128 + 79 * ridge + 45 * tear;
      density[i + 3] = seed >>> 24;
      seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    }
  }
  const veil = new THREE.DataTexture(new Uint8Array(density.buffer), size, size);
  veil.wrapS = veil.wrapT = THREE.RepeatWrapping;
  veil.magFilter = THREE.LinearFilter;
  veil.minFilter = THREE.LinearMipMapLinearFilter;
  veil.generateMipmaps = veil.needsUpdate = true;
  return veil;
}

type Section = [axial: number, radius: number];
const V = THREE.Vector3;

/** Turn the glass, retaining rings, fin stack and yoke around their actual shafts. */
function* chamber() {
  let seed = 0x9aac5;
  const random = () => ((seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 4294967296);
  const gas = yield* eddies(random);
  const veil = yield* vapour();
  const axis = new V(0.748, 0.271, -0.598).normalize();
  const up = new V(0, 1, 0), across = new V().crossVectors(axis, up).normalize();
  const crown = new V().crossVectors(across, axis);
  const points = new Float32Array(48000 * 3);
  const coat = new Float32Array(48000 * 3);
  const triangles = new Uint16Array(245760);
  let count = 0, index = 0;
  function turn(at: THREE.Vector3, d: THREE.Vector3, finish: number, sides: number, ...section: Section[]) {
    const right = new V().crossVectors(d, Math.abs(d.y) > 0.99 ? across : up).normalize();
    const top = new V().crossVectors(right, d).normalize();
    const u = new V();
    for (let j = 0; j < section.length; j++) {
      const [along, radius] = section[j];
      for (let i = 0; i < sides; i++) {
        const a = i / sides * TAU;
        u.copy(at).addScaledVector(d, along).addScaledVector(right, radius * Math.cos(a))
          .addScaledVector(top, radius * Math.sin(a));
        u.toArray(points, count * 3);
        coat[count * 3] = finish;
        coat[count * 3 + 1] = radius;
        coat[count * 3 + 2] = along;
        if (j > 0) {
          const next = i === sides - 1 ? count - sides + 1 : count + 1;
          triangles[index++] = count - sides;
          triangles[index++] = count;
          triangles[index++] = next;
          triangles[index++] = next;
          triangles[index++] = next - sides;
          triangles[index++] = count - sides;
        }
        count++;
      }
    }
  }
  const nose = (finish: number, ...steps: Section[]) => turn(EYE, axis, finish, 112, ...steps);
  // Convex corrector, iris and an undercut at the inside lip.
  nose(-1, [0, 0], [0.002, 0.061], [0.013, 0.134], [0.03, 0.202], [0.059, 0.263]);
  nose(0.13, [0.061, 0.244], [-0.012, 0.242], [-0.022, 0.252], [-0.022, 0.32],
    [0.068, 0.338], [0.073, 0.382], [0.091, 0.397], [0.28, 0.397]);
  nose(0.91, [-0.018, 0.311], [-0.031, 0.318], [-0.029, 0.333], [-0.018, 0.341],
    [-0.014, 0.341], [-0.009, 0.323]);
  yield;
  nose(0.49, [0.056, 0.36], [0.048, 0.373], [0.057, 0.386], [0.073, 0.386], [0.095, 0.364]);
  nose(0.21, [0.179, 0.389], [0.191, 0.473], [0.204, 0.483], [0.26, 0.483],
    [0.283, 0.45], [0.324, 0.448], [0.391, 0.49], [1.95, 0.494], [2.26, 0.352], [2.28, 0.01]);
  for (let i = 0; i < 11; i++) {
    yield;
    const x = 0.369 + 0.103 * i, h = 0.581 - 0.03 * Math.cos(i * 0.41);
    nose(0.36, [x, 0.47], [x + 0.001, h - 0.019], [x + 0.012, h], [x + 0.036, h],
      [x + 0.044, h - 0.012], [x + 0.046, 0.48]);
  }
  for (let i = 0; i < 9; i++) {
    const a = (i + 0.24) / 9 * TAU;
    const pt = EYE.clone().addScaledVector(axis, 0.177)
      .addScaledVector(across, Math.cos(a) * 0.434).addScaledVector(crown, Math.sin(a) * 0.434);
    turn(pt, axis, 0.81, 14, [0.015, 0.002], [0, 0.018], [0, 0.029], [0.004, 0.035], [0.029, 0.035]);
    turn(pt, axis, 0.04, 6, [0.012, 0.001], [0.012, 0.018], [0, 0.018]);
  }
  yield;
  // Rubber saddle, clamp bolts and a chromed vertical optical post.
  nose(0.095, [1.48, 0.49], [1.51, 0.594], [1.54, 0.62], [1.91, 0.62], [1.94, 0.49]);
  const mid = EYE.clone().addScaledVector(axis, 1.69);
  for (const side of [-1, 1]) {
    const mount = mid.clone().addScaledVector(across, side * 0.596);
    const shaft = across.clone().multiplyScalar(side);
    turn(mount, shaft, 0.15, 56, [-0.18, 0.23], [0.122, 0.24], [0.147, 0.208], [0.147, 0.048]);
    turn(mount, shaft, 0.56, 6, [0.14, 0.134], [0.203, 0.122], [0.228, 0.065], [0.228, 0]);
    turn(mount, up, 0.138, 32, [-1.02, 0.104], [-0.98, 0.136], [-0.17, 0.157], [0, 0.126]);
    turn(mid.clone().addScaledVector(up, -0.96), shaft, 0.195, 36,
      [0, 0.157], [0.63, 0.145], [0.67, 0.065], [0.67, 0]);
    yield;
  }
  const base = new V(mid.x, BED, mid.z);
  turn(base, up, 0.586, 72, [0, 0.449], [0.069, 0.449], [0.089, 0.419], [0.095, 0.209],
    [0.149, 0.161], [0.637, 0.158], [0.659, 0.109], [mid.y - BED - 0.93, 0.109]);
  turn(base, up, 0.16, 72, [0.411, 0.176], [0.48, 0.216], [0.698, 0.212], [0.736, 0.108]);
  const stop = base.clone().addScaledVector(up, 0.551);
  const lock = new V(-0.99, 0, 0.148).normalize();
  turn(stop, lock, 0.74, 32, [0.143, 0.067], [0.286, 0.071], [0.301, 0.113],
    [0.323, 0.117], [0.34, 0.085], [0.429, 0.088], [0.452, 0.031], [0.452, 0]);
  turn(stop, lock, 0.225, 12, [0.329, 0.099], [0.337, 0.116], [0.443, 0.116], [0.449, 0.095]);
  turn(base, up, 0.285, 64, [0.74, 0.114], [0.751, 0.186], [0.773, 0.177],
    [0.784, 0.124], [0.858, 0.117], [0.886, 0.151], [0.913, 0.151], [0.927, 0.108]);
  for (let j = 0; j < 5; j++) {
    const a = j * TAU / 5;
    const bolt = base.clone().add(new V(Math.cos(a) * 0.34, 0.082, Math.sin(a) * 0.34));
    turn(bolt, up, 0.36, 17, [0, 0.049], [0.018, 0.042], [0.018, 0.021], [0, 0.017], [0, 0]);
  }
  yield;
  // Rubber power lead, boot and slack loop, resting on the bench in front of the foot.
  const cable = new THREE.CatmullRomCurve3([
    mid.clone().add(new V(0.22, -0.24, 0.09)), mid.clone().add(new V(0.44, -0.791, 0.04)),
    stop.clone().add(new V(0.239, 0.508, 0.33)), stop.clone().add(new V(-0.405, 0.16, 0.16)),
    base.clone().add(new V(-0.811, 0.094, 0.069)), base.clone().add(new V(-0.981, 0.039, 0.58)),
    base.clone().add(new V(-0.44, 0.036, 0.894)), base.clone().add(new V(2.32, 0.036, 1.06)),
  ]);
  for (let i = 0; i < 85; i++) {
    if (!(i % 28)) yield;
    const from = cable.getPoint(i / 85), d = cable.getPoint((i + 1) / 85).sub(from);
    const end = d.length();
    turn(from, d.normalize(), 0.166, 15, [-0.006, 0.034], [end + 0.006, 0.034]);
  }
  const plug = cable.getPoint(0.105);
  turn(plug, cable.getTangent(0.105), 0.36, 24, [-0.306, 0.087], [-0.036, 0.082],
    [-0.015, 0.061], [0.055, 0.059], [0.085, 0.034]);
  if (count * 3 > points.length || index > triangles.length) throw Error('Optics capacity exceeded');
  yield;
  const head = new THREE.BufferGeometry();
  head.setAttribute('position', new THREE.BufferAttribute(points.slice(0, count * 3), 3));
  head.setAttribute('coat', new THREE.BufferAttribute(coat.slice(0, count * 3), 3));
  head.setIndex(new THREE.BufferAttribute(triangles.slice(0, index), 1));
  head.computeVertexNormals();
  yield;
  // The scanner pivots around the same point as the centre of the glass.
  const fan = new THREE.BufferGeometry();
  fan.setAttribute('position', new THREE.Float32BufferAttribute([
    0, 0, 0, 12, 6.9, 0, 12, BED - EYE.y, 0,
    0, 0, 0, 12, BED - EYE.y, 0, 2.31, BED - EYE.y, 0,
  ], 3));
  const motes = new THREE.InstancedBufferGeometry();
  const quad = new THREE.PlaneGeometry(2, 2);
  motes.setIndex(quad.index);
  motes.setAttribute('position', quad.getAttribute('position'));
  const grains = new Float32Array(3150 * 4);
  for (let i = 0; i < grains.length; i++) grains[i] = random();
  motes.setAttribute('drift', new THREE.InstancedBufferAttribute(grains, 4));
  motes.instanceCount = grains.length / 4;
  return { gas, veil, head, fan, motes };
}

const laboratory = sceneModel(chamber);

/** A moving plane of light intersects a rolling, three-dimensional smoke flow. */
export class VolumeScene implements VizScene {
  static readonly prepare = laboratory.prepare;
  readonly name = 'VOLUME';
  readonly fogNear = 2;
  readonly fogFar = 18;
  readonly rgbShiftFactor = 0.065;
  readonly group = new THREE.Group();
  private readonly model = laboratory.get();
  private readonly hit = new Reaction();
  private readonly main = uniform(new THREE.Color());
  private readonly side = uniform(new THREE.Color());
  private readonly hot = uniform(new THREE.Color());
  private readonly time = uniform(new THREE.Vector4());
  private readonly scan = uniform(new THREE.Vector4());
  private readonly ring = uniform(new THREE.Vector4());
  private readonly fade = uniform(1);
  private readonly paint = new THREE.BufferAttribute(new Float32Array(12), 3);
  private readonly solid: THREE.Material[];
  private last = -Infinity;
  private old = 0;
  private bearing = 0;
  private changed = -Infinity;
  private released = -Infinity;
  private launched = -Infinity;

  constructor() {
    const room = screenPlate('VOLUME blackout cloth and optical bench', () => this.room(), 10);
    room.geometry.setAttribute('color', this.paint.setUsage(THREE.DynamicDrawUsage));
    const projector = this.projector();
    this.solid = [room.material as THREE.Material, projector.material];
    for (const material of this.solid) material.blending = THREE.NoBlending;
    this.group.add(room, projector, this.sheet(), this.particles());
  }

  private layer(geometry: THREE.BufferGeometry, name: string, order: number, light = true) {
    const mat = new THREE.MeshBasicNodeMaterial({
      fog: false, transparent: true, side: THREE.DoubleSide, forceSinglePass: true, depthWrite: !light,
      blending: light ? THREE.AdditiveBlending : THREE.NoBlending,
    });
    mat.name = 'VOLUME ' + name;
    const mesh = new THREE.Mesh(geometry, mat);
    mesh.frustumCulled = false;
    mesh.renderOrder = order;
    return mesh;
  }

  private planeDepth(dx: Scalar, dy: Scalar) {
    return dx.mul(this.scan.x).add(dy.mul(0.124)).add(EYE.z);
  }

  private room() {
    const bounce = varying(attribute<'vec3'>('color', 'vec3'));
    const ray = screenRay();
    const t = this.time.x;
    const wall = cameraPosition.xy.sub(ray.xy.mul(cameraPosition.z.add(5.8).div(ray.z))).toVar();
    const x = wall.x, y = wall.y;
    const folds = sin(x.mul(6.23).add(sin(x.mul(1.4))).add(sin(y.mul(0.7).add(t.mul(0.19))).mul(0.29)));
    const ridge = folds.mul(0.5).add(0.5);
    const wash = soft(x.sub(4.71), 0.097).mul(soft(y.add(1), 0.19));
    const cloth = bounce.mul(wash.mul(ridge.mul(ridge).mul(0.064).add(0.012))).toVar();
    const strip = soft(x.sub(4.02), 116).mul(soft(y.sub(1.32), 0.46));
    const rim = soft(y.add(1.34).sub(x.mul(0.024)), 162);
    const lamp = wall.sub(vec2(5.43, -0.86));
    const d = dot(lamp, lamp);
    const light = exp(d.mul(-1.32)).mul(0.107).add(oneMinus(smoothstep(0.001, 0.045, d)).mul(0.287));
    cloth.addAssign(this.side.mul(strip.mul(0.151).add(rim.mul(wash).mul(0.082)).add(light)));
    const p = cameraPosition.xz.add(ray.xz.mul(cameraPosition.y.sub(BED).div(max(ray.y.negate(), 0.01)))).toVar();
    const floor = smoothstep(-5.9, -5.71, p.y);
    const range = float(EYE.x).sub(p.x);
    const gap = p.y.sub(this.planeDepth(range, float(BED - EYE.y))).toVar();
    const grit = texture(this.model.veil, p.mul(vec2(0.327, 1.31))).toVar();
    const brush = texture(this.model.veil, p.mul(vec2(0.044, 0.91))).a;
    const marks = grit.a.mul(0.69).add(brush.mul(0.55)).add(grit.g.mul(0.28)).toVar();
    const slot = abs(fract(p.y.add(p.x.mul(0.207)).mul(1.16)).sub(0.5));
    const bevel = soft(slot.sub(0.039), 7341);
    const cut = smoothstep(0.011, 0.045, slot);
    const trough = texture(this.model.veil, p.mul(vec2(0.25, 0.131))).b;
    const edge = soft(gap.add(marks.sub(0.5).mul(0.066)), 1501).mul(trough.mul(1.04).add(0.649));
    const line = soft(gap, 6.08).mul(0.271).add(edge).mul(smoothstep(3.303, 3.39, range));
    const rimLight = soft(p.y.add(3.04), 62).mul(soft(p.x.sub(2.89), 0.081));
    const foot = p.sub(vec2(4.09, -1.47));
    const contact = smoothstep(0.388, 0.73, length(foot));
    const reflection = soft(foot.x.add(foot.y.mul(0.82)).add(grit.b.mul(0.19)), 11.1)
      .mul(soft(foot.y.sub(0.664), 0.81)).mul(marks).mul(0.56);
    const streak = soft(p.x.add(p.y.mul(0.76)).sub(2.91), 8.29).mul(marks).mul(0.29);
    const surface = this.main.mul(line.mul(marks).add(0.016).add(soft(gap, 0.86).mul(0.122)).add(reflection))
      .add(this.side.mul(rimLight.mul(0.213).add(streak).add(soft(p.x.sub(2.93), 1.79).mul(marks).mul(0.183))))
      .mul(contact).mul(cut.mul(0.756).add(bevel.mul(1.16)).add(0.096));
    const band = oneMinus(smoothstep(1.65, 1.94, p.y.sub(p.x.mul(0.133))));
    return vec4(mix(cloth, surface.mul(band), floor), this.fade);
  }

  private projector() {
    const mesh = this.layer(this.model.head, 'anodised alloy and optical glass', 11, false);
    mesh.material.fragmentNode = Fn(() => {
      const p = varying(positionGeometry);
      const coat = varying(attribute<'vec3'>('coat', 'vec3'));
      const n = normalize(varying(attribute<'vec3'>('normal', 'vec3'))).toVar();
      const roughness = smoothstep(0.14, 0.98, length(fwidth(n)));
      const v = normalize(p.sub(cameraPosition));
      const r = reflect(v, n).toVar();
      const glass = oneMinus(smoothstep(-0.88, -0.03, coat.x));
      const grazing = oneMinus(abs(dot(n, v))).max(0);
      const brushed = texture3D(this.model.gas, p.mul(3.72));
      const width = brushed.b.mul(0.513).add(0.644);
      const strip = soft(r.y.sub(0.51), 210).mul(smoothstep(-0.73, 0.28, r.z));
      const rim = soft(r.y.add(0.58), 170).mul(soft(r.x, 1.56));
      const lamp = soft(r.x.add(0.83), 41).mul(soft(r.y.sub(0.17), 31));
      const gloss = lamp.mul(1.36).add(strip.mul(0.787)).add(rim.mul(0.91))
        .mul(grazing.mul(2.1).add(0.306)).mul(width).mul(oneMinus(roughness.mul(0.72)));
      const opacity = soft(coat.z, 1.19).mul(0.86).add(0.96);
      const sweep = soft(n.y.sub(n.z.mul(0.32)).sub(0.56), 47);
      const shine = soft(n.x.add(0.72), 68).mul(n.y.mul(0.38).add(0.43));
      const box = soft(r.x.add(0.43), 38).mul(soft(r.y.sub(0.078), 2.63));
      const metal = mix(this.main, this.hot, 0.352).mul(gloss.mul(0.93).add(shine.mul(0.41)).add(sweep.mul(0.331))
        .add(box.mul(0.476).mul(smoothstep(-0.21, 0.7, r.z))))
        .add(this.side.mul(r.y.mul(0.085).add(0.083).add(grazing.mul(grazing).mul(0.392))))
        .mul(coat.x.max(0.025).mul(opacity));
      const lens = this.main.mul(soft(coat.y, 286).mul(3.81).add(soft(coat.y, 35).mul(0.38)).add(gloss.mul(0.39)))
        .add(this.hot.mul(soft(coat.y, 1143).mul(13.4))).add(this.side.mul(soft(coat.y.sub(0.201), 940).mul(0.152)));
      return vec4(mix(metal, lens, glass), this.fade);
    })();
    return mesh;
  }

  /** Inverse rotation of the entrained air. Separate speeds across the core wind up the sheet. */
  private roll(p: Vector2, x: Scalar, y: Scalar, rate: number, width: number) {
    const d = p.sub(vec2(x, y)).toVar();
    const a = exp(dot(d, d).mul(-width)).mul(rate).toVar();
    return p.add(d.mul(cos(a).sub(1))).add(vec2(d.y.negate(), d.x).mul(sin(a))).toVar();
  }

  private sheet() {
    const mesh = this.layer(this.model.fan, 'cross section of smoke', 12);
    const site = varyingProperty('vec3', 'volumeSite');
    mesh.material.vertexNode = Fn(() => {
      const x = positionGeometry.x, y = positionGeometry.y;
      site.assign(vec3(float(EYE.x).sub(x), y.add(EYE.y), this.planeDepth(x, y)));
      return cameraProjectionMatrix.mul(cameraViewMatrix.mul(vec4(site, 1)));
    })();
    mesh.material.fragmentNode = Fn(() => {
      const p = site;
      const x = float(EYE.x).sub(p.x).max(0.0001);
      const fall = float(EYE.y).sub(p.y);
      const slope = fall.div(x.add(0.013)).toVar();
      const slit = min(slope.add(0.197), float(0.847).sub(slope));
      const inside = smoothstep(-0.012, 0.031, slit).mul(smoothstep(BED, BED + 0.012, p.y));
      // Deflect the local field at three scales before advecting the large structures.
      // A shear layer running up past the lens rolls out in opposite directions.
      const t = this.time.x, bass = this.time.y, gas = this.model.gas;
      const scroll = vec3(t.mul(0.105), t.mul(-0.376), t.mul(0.047));
      const fineWind = texture3D(gas, p.mul(1.164).add(scroll)).sub(0.5).toVar();
      const rough = texture3D(gas, p.add(fineWind.rgb.mul(0.064)).mul(0.517)
        .add(scroll.mul(0.388))).sub(0.5).toVar();
      const turn = p.add(rough.rbg.mul(0.219)).add(fineWind.bgr.mul(0.029)).toVar();
      const wind = texture3D(gas, turn.add(scroll).mul(0.208)).sub(0.5).toVar();
      const start = turn.xy.add(wind.rg.mul(vec2(0.537, 0.366))).toVar();
      const sway = sin(t.mul(0.483)).mul(0.38);
      const center = p.z.mul(-0.28).add(sway).sub(0.947);
      const left = this.roll(start, center, sin(t.mul(0.541)).mul(0.36).add(0.48), 2.72, 3.19);
      const right = this.roll(left, p.z.mul(0.32).add(0.27), sway.sub(0.09), -2.85, 8.74);
      const flow = this.roll(right, center.sub(0.76), sway.mul(0.72).sub(0.61), -2.78, 5.8);
      const v = vec3(flow, turn.z).add(scroll).toVar();
      const large = texture3D(gas, v.mul(0.139)).sub(0.5).toVar();
      const q = v.add(large.rgb.mul(0.957)).toVar();
      const fold = texture3D(gas, q.mul(0.351).sub(scroll.mul(0.082))).sub(0.5).toVar();
      const w = q.add(fold.gbr.mul(0.338)).toVar();
      const billow = texture3D(gas, w.mul(0.926)).sub(0.5).toVar();
      const u = w.add(billow.bgr.mul(0.101));
      const small = fineWind;
      const spine = flow.x.add(p.z.mul(0.41)).add(1.39).sub(p.y.mul(0.189)).add(large.g.mul(1.53));
      const band = soft(spine, float(1.41).sub(bass.mul(0.83))).add(soft(spine.sub(1.83), 5.13).mul(0.28)).toVar();
      const depth = soft(p.z.sub(0.04).sub(large.b), 0.47);
      const smoke = large.r.add(fold.x.mul(0.51)).add(billow.g.mul(0.171))
        .add(small.b.mul(0.051)).toVar();
      const curl = texture(this.model.veil, q.xy.mul(vec2(0.376, 0.179)).add(q.z.mul(0.114))
        .add(fold.gb.mul(0.077)).add(small.rb.mul(0.01))).toVar();
      const strand = texture(this.model.veil, u.yx.mul(vec2(0.234, 0.411)).sub(u.z.mul(0.17))
        .add(scroll.yx.mul(0.067))).toVar();
      const thread = soft(smoke.sub(0.112), 481).mul(0.92).add(soft(smoke, 74).mul(0.63))
        .add(soft(smoke.add(0.18), 388).mul(0.44)).toVar();
      const shade = smoothstep(-0.17, 0.36, large.g.add(fold.y.mul(0.78)).add(small.r.mul(0.151)));
      const fibre = curl.r.mul(0.82).add(curl.g.mul(0.36)).mul(0.26).add(strand.r.mul(0.35))
        .add(curl.r.mul(strand.g).mul(1.37)).add(curl.r.mul(curl.r).mul(0.746));
      const breath = texture(this.model.veil, mix(start.yx.add(scroll.yx), v.yx, 0.64).mul(vec2(0.216, 0.322))
        .add(rough.rg.mul(0.091)).add(large.xy.mul(0.071))).toVar();
      const air = thread.mul(0.921).add(0.253).mul(band.add(0.068)).mul(fibre.mul(1.91).add(0.138))
        .mul(breath.g.mul(0.782).add(breath.r.mul(0.518)).add(0.698))
        .mul(shade.mul(1.26).add(0.36)).mul(depth).toVar();

      // Advect the annulus out of the plane. Its wake unrolls along the minor radius.
      const age = this.ring.x, front = this.ring.y;
      const xy = p.xy.sub(vec2(this.ring.z, this.ring.w)).mul(vec2(0.83, 1.1))
        .add(wind.rb.mul(0.367)).add(rough.gb.mul(0.137));
      const radius = length(xy).toVar();
      const shell = radius.sub(age.mul(0.89).add(0.72))
        .add(rough.r.mul(0.063)).add(small.g.mul(0.049)).toVar();
      const forward = p.z.add(xy.x.mul(0.264)).sub(xy.y.mul(0.22)).sub(age.mul(1.52)).add(0.14);
      const rotation = soft(shell, 14.3).mul(age.mul(8).add(3.52));
      const winding = shell.mul(cos(rotation)).add(forward.mul(sin(rotation)).mul(0.28))
        .add(rough.r.mul(0.213)).add(small.b.mul(0.053));
      const vortex = soft(shell, 16.3).mul(front).mul(soft(forward, 1.21)).toVar();
      const filaments = texture(this.model.veil, xy.mul(0.342).add(vec2(winding, shell).mul(0.73))
        .add(turn.z.mul(0.146)).add(rough.rg.mul(0.043))).toVar();
      const crests = filaments.r.add(filaments.g.mul(0.3)).mul(0.78).add(curl.r.mul(0.38)).add(0.156);
      const tuft = vortex.mul(soft(winding, 86).mul(0.89).add(thread.mul(0.48)).add(0.29))
        .mul(wind.b.mul(1.21).add(1.17)).mul(crests).toVar();
      const clear = oneMinus(soft(radius, 0.322).mul(front).mul(0.994));
      const shaft = texture3D(gas, vec3(slope.mul(2.81), this.scan.x, 0.64)).r;
      const streak = shaft.mul(1.17).add(0.36);
      const shafts = texture(this.model.veil, vec2(slope.mul(0.27), 0.88));
      const haze = soft(x, 0.112).mul(0.147).add(soft(x, 2.96).mul(1.18))
        .mul(shafts.g.mul(1.56).add(0.68)).mul(streak);
      const power = this.time.w.mul(0.47).add(1.01);
      const scatter = air.mul(clear).mul(1.03).mul(streak).mul(power).toVar();
      const colour = mix(this.side, this.main, smoothstep(-0.35, 0.19, smoke.add(wind.g.mul(0.64))));
      const fine = colour.mul(scatter).add(this.main.mul(haze))
        .add(this.hot.mul(scatter.mul(breath.r.mul(0.261).add(0.158))));
      const core = mix(this.main, this.hot, 0.46).mul(tuft.mul(0.769).div(tuft.mul(0.31).add(1)));
      const bright = soft(winding.add(0.066), 529).mul(tuft).mul(filaments.r).mul(0.68);
      // Integrate a wider, low frequency plume around the focal plane as the blade sweeps.
      const toEye = normalize(cameraPosition.sub(p));
      const span = p.sub(toEye.mul(p.z.div(max(toEye.z, 0.26))));
      const current = span.add(scroll).mul(0.17);
      const broad = texture3D(gas, current.add(toEye.mul(0.196))).rgb.sub(0.5);
      const low = texture3D(gas, current.add(broad.mul(0.14)).sub(toEye.mul(0.164))).rgb.sub(0.5);
      const tissue = texture(this.model.veil, span.xy.mul(0.192)
        .add(broad.rb.mul(0.197)).add(low.xy.mul(0.085)).add(scroll.xy.mul(0.198))).toVar();
      const wall = smoothstep(-0.13, 0.55, broad.r.add(low.g).add(tissue.b.mul(0.151)));
      const body = wall.mul(soft(span.x.add(1.2).sub(low.r.mul(2.13)), 0.314)).mul(this.scan.y);
      const wide = smoothstep(-0.373, 0.069, slit).mul(smoothstep(BED, BED + 0.28, p.y));
      const far = body.mul(wide).mul(tissue.g.mul(0.514).add(tissue.r.mul(0.66)).add(0.244));
      const wake = mix(mix(this.side, this.main, 0.34), this.hot, wall.mul(0.33)).mul(far.mul(0.839));
      const light = ceiling(fine.mul(inside).add(wake), 1.42);
      return vec4(light.add(core.add(this.hot.mul(bright)).mul(inside)), this.fade);
    })();
    return mesh;
  }

  private particles() {
    const mesh = this.layer(this.model.motes, 'oil in the light', 13);
    const ink = varyingProperty('vec3', 'volumeGrain');
    mesh.material.vertexNode = Fn(() => {
      const s = attribute<'vec4'>('drift', 'vec4');
      const t = this.time.x;
      const y = fract(s.y.add(t.mul(s.w.mul(0.051).add(0.041)))).mul(5.71).sub(2.58);
      const x = s.x.mul(9.18).sub(5.29).add(sin(t.mul(0.49).add(s.y.mul(19))).mul(0.25));
      const z = s.z.mul(3.89).sub(1.74).add(cos(t.mul(0.77).add(s.w.mul(9))).mul(0.13));
      const dx = float(EYE.x).sub(x), dy = y.sub(EYE.y);
      const distance = z.sub(this.planeDepth(dx, dy));
      const mask = smoothstep(0.01, 0.15, min(dx.mul(0.197).sub(dy), dy.add(dx.mul(0.847))))
        .mul(smoothstep(BED, BED + 0.06, y));
      const glare = soft(distance, 138).mul(mask).mul(this.time.z.mul(4.61).add(0.33))
        .add(this.scan.y.mul(mask).mul(soft(distance, 2.72)).mul(0.44));
      const bokeh = smoothstep(0.54, 2.21, z);
      const size = s.w.mul(0.011).add(0.005).add(bokeh.mul(0.048));
      const view = cameraViewMatrix.mul(vec4(x, y, z, 1));
      const corner = positionGeometry.xy;
      ink.assign(vec3(corner, glare.div(bokeh.mul(7).add(1))));
      return cameraProjectionMatrix.mul(vec4(view.xy.add(corner.mul(size)), view.z, 1));
    })();
    mesh.material.fragmentNode = Fn(() => {
      const dotSize = dot(ink.xy, ink.xy);
      return vec4(mix(this.main, this.hot, 0.61).mul(exp(dotSize.mul(-5.41)).mul(ink.z)), this.fade);
    })();
    return mesh;
  }

  update(frame: VizFrame, time: number, colors: SceneColors, fade: number) {
    const gap = time - this.last;
    this.last = time;
    if (gap < 0 || gap > 0.105 || gap > frame.dt * 2 + 0.001) {
      this.launched = this.changed = this.released = -Infinity;
      this.old = this.bearing = 0;
    }
    const { kickCount, snareCount, dropCount } = this.hit;
    this.hit.update(frame, time);
    const kick = time - this.hit.kickAge, snap = time - this.hit.snareAge, drop = time - this.hit.dropAge;
    if (this.hit.kickCount !== kickCount && kick - this.launched >= 0.456) this.launched = kick;
    if (this.hit.snareCount !== snareCount && snap - this.changed >= 0.155) {
      this.old = this.bearing;
      this.bearing = this.bearing > 0 ? -1 : 1;
      this.changed = snap;
    }
    if (this.hit.dropCount !== dropCount && drop - this.released >= 2) this.released = drop;
    const age = time - this.released;
    const away = ease(0, 0.31, age), across = ease(0.31, 1.09, age), home = ease(1.16, 2, age);
    const z = -0.238 * away + 0.514 * across - 0.276 * home;
    const reveal = ease(0, 0.59, age) * (1 - ease(1.02, 2, age));
    const flip = this.old + (this.bearing - this.old) * ease(0, 0.119, time - this.changed);
    const k = Math.min(0.456, time - this.launched);
    const weight = ease(0, 0.069, k) * (1 - ease(0.199, 0.456, k));
    const depth = 0.151 + 0.041 * Math.sin(time * 0.39) + 0.084 * flip * (1 - reveal) + z;
    this.time.value.set(time, frame.bass, frame.high, frame.level);
    this.scan.value.set(depth, reveal, flip, z);
    this.ring.value.set(k, weight, -0.99 + 1.13 * k, -0.128 + 1.61 * k);
    level(this.main.value.copy(colors.main), 0.47);
    level(companion(this.side.value, colors.main), 0.394);
    this.hot.value.copy(colors.hot).lerp(WHITE, 0.917);
    this.fade.value = fade;
    for (let i = 0; i < 4; i++) {
      const c = i % 2 ? this.main.value : this.side.value;
      const amount = 0.88 + 0.53 * frame.level;
      this.paint.setXYZ(i, c.r * amount, c.g * amount, c.b * amount);
    }
    this.paint.needsUpdate = true;
    for (const mat of this.solid) mat.blending = fade < 1 ? THREE.NormalBlending : THREE.NoBlending;
  }

  cameraPose(_frame: VizFrame, time: number, pose: CameraPose) {
    pose.position.set(-2.354 + Math.sin(time * 0.29) * 0.259, 0.376 + 0.12 * Math.cos(time * 0.31), 5.85 + 0.16 * Math.sin(time * 0.278));
    pose.target.set(-0.544 + 0.11 * Math.sin(time * 0.27), -0.092 + 0.076 * Math.sin(time * 0.421), 0.196);
    pose.roll = 0.104 + 0.023 * Math.sin(time * 0.23);
    pose.fov = 34 + this.scan.value.y * 2.57;
  }
}
