import * as THREE from 'three/webgpu';
import {
  abs, attribute, cameraPosition, cameraProjectionMatrix, cameraViewMatrix, cos, dot, exp, Fn,
  fwidth, length, max, mix, normalize, oneMinus, positionGeometry, reflect, select, sin, smoothstep,
  texture, uniform, varying, varyingProperty, vec2, vec3, vec4, viewportSize,
} from 'three/tsl';
import type { VizFrame } from '../frame';
import { sceneModel } from '../scene-model';
import { smoothstep as ease, type CameraPose, type SceneColors, type VizScene } from '../scene-types';
import { Reaction } from './reaction';
import { ceiling, companion, level, screenPlate, screenRay, type Scalar } from './screen';

const TAU = 2 * Math.PI;
const WHITE = new THREE.Color(1, 1, 1);
const SCALE = 24;
const BEADS = 2870, MIST = 6620;
const FOV = 36;
const IMPACT = [-0.132, 0.05] as const;

function bell(x: Scalar, k: number) {
  return exp(x.mul(x).mul(-k));
}

// One length unit is the radius of the head. Positions in the splash are
// measured from the same point as the travel time of the membrane wave.
function* forge() {
  let state = 0x7813f11;
  const rand = () => ((state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 4294967296);
  const size = 512;
  const pixels = new Uint8Array(size * size * 4);
  const cells = Float32Array.from({ length: 65536 }, rand);
  const at = (x: number, y: number, n: number) => cells[(x & (n - 1)) + ((y & (n - 1)) << 8)];
  function noise(u: number, v: number, n: number) {
    const a = Math.floor(u * n), b = Math.floor(v * n);
    const x = ease(0, 1, u * n - a), y = ease(0, 1, v * n - b);
    return (1 - y) * ((1 - x) * at(a, b, n) + x * at(a + 1, b, n))
      + y * ((1 - x) * at(a, b + 1, n) + x * at(a + 1, b + 1, n));
  }
  for (let y = 0; y < size; y++) {
    if (!(y % 5)) yield;
    for (let x = 0; x < size; x++) {
      const k = (y * size + x) * 4, u = x / size, v = y / size;
      pixels[k] = 255 * rand();
      pixels[k + 1] = 255 * rand();
      pixels[k + 2] = 255 * (0.48 * noise(u, v, 8) + 0.27 * noise(u, v, 16)
        + 0.15 * noise(u, v, 32) + 0.07 * noise(u, v, 64) + 0.03 * noise(u, v, 128));
      pixels[k + 3] = 255 * noise(v, u, 64);
    }
  }
  const stock = new THREE.DataTexture(pixels, size, size);
  stock.wrapS = stock.wrapT = THREE.RepeatWrapping;
  stock.generateMipmaps = true;
  stock.minFilter = THREE.LinearMipMapLinearFilter;
  stock.magFilter = THREE.LinearFilter;
  stock.needsUpdate = true;
  yield;

  // Roll the steel outwards around the gasket. The lugs have a forged
  // foot, a threaded rod, a washer, and a recessed square tuning key.
  const xyz: number[] = [], normal: number[] = [], surface: number[] = [], faces: number[] = [];
  const spin = (x: number, z: number, profile: number[][], n: number, phase = 0) => {
    for (let j = 0; j < profile.length; j++) {
      const [r, h, shine, ao] = profile[j];
      const a = profile[Math.max(0, j - 1)], b = profile[Math.min(profile.length - 1, j + 1)];
      const dr = b[0] - a[0], dy = b[1] - a[1], scale = 1 / (Math.hypot(dr, dy) || 1);
      for (let i = 0; i <= n; i++) {
        const angle = TAU * i / n + phase;
        const c = Math.cos(angle), s = Math.sin(angle), p = xyz.length / 3;
        xyz.push(x + c * r, h, z + s * r);
        normal.push(c * dy * scale, -dr * scale, s * dy * scale);
        surface.push(shine, ao, r * angle, h);
        if (j && i) faces.push(p - n - 2, p - n - 1, p, p - n - 2, p, p - 1);
      }
    }
  };
  spin(0, 0, [
    [0.986, -0.44, 0.22, 0.44], [0.986, -0.19, 0.22, 0.7], [0.994, -0.18, 0.53, 0.8],
    [0.994, -0.158, 0.75, 0.62], [0.986, -0.154, 0.19, 0.44], [0.986, -0.083, 0.24, 0.75],
    [1.003, -0.073, 0.38, 0.35], [1.046, -0.069, 0.91, 0.8], [1.056, -0.062, 1, 0.96],
    [1.056, -0.052, 1, 1], [1.049, -0.045, 0.8, 1], [1.024, -0.042, 0.78, 0.66],
    [1.014, -0.035, 0.65, 0.45], [1.014, 0.014, 0.94, 0.99], [1.026, 0.034, 0.75, 0.82],
    [1.029, 0.043, 0.89, 1], [1.027, 0.047, 1, 1], [1.019, 0.051, 0.94, 1],
    [1.014, 0.05, 1, 1], [1.002, 0.032, 0.87, 0.84], [0.998, 0.016, 0.96, 0.74],
    [0.996, 0.007, 0.52, 0.32], [0.989, 0.006, 0.09, 0.22], [0.985, -0.002, 0.04, 0.36],
  ], 384);
  for (let i = 0; i < 10; i++) {
    yield;
    const a = TAU * i / 10 + 0.28, x = Math.sin(a) * 1.073, z = Math.cos(a) * 1.073;
    spin(x, z, [
      [0.012, -0.33, 0.18, 0.55], [0.03, -0.32, 0.47, 0.91], [0.036, -0.26, 0.79, 1],
      [0.035, -0.21, 0.72, 0.78], [0.027, -0.201, 1, 0.88], [0.023, -0.198, 0.7, 0.6],
      [0.022, -0.177, 0.87, 0.85], [0.014, -0.17, 0.95, 0.81], [0.011, -0.17, 0.6, 0.57],
      [0.011, -0.071, 0.89, 0.69], [0.039, -0.061, 0.64, 0.92], [0.043, -0.053, 0.94, 1],
      [0.042, -0.047, 0.86, 1], [0.037, -0.043, 1, 0.87], [0.031, -0.043, 0.42, 0.5],
      [0.028, -0.036, 0.7, 0.9], [0.03, -0.031, 0.99, 1], [0.029, -0.021, 1, 0.87],
      [0.026, -0.017, 0.81, 0.78], [0.008, -0.017, 0.44, 0.4],
    ], 28);
    spin(x, z, [
      [0.02, -0.018, 0.32, 0.39], [0.02, 0.012, 1, 0.95], [0.056, 0.016, 0.81, 0.8],
      [0.058, 0.03, 0.99, 1], [0.056, 0.035, 0.85, 1], [0.039, 0.035, 0.52, 0.6],
      [0.036, 0.04, 0.37, 0.55], [0.04, 0.042, 1, 1], [0.04, 0.049, 0.89, 0.89],
      [0.037, 0.054, 0.95, 1], [0.022, 0.054, 0.48, 0.4],
    ], 32);
    spin(x, z, [[0.023, 0.052, 0.67, 0.52], [0.024, 0.079, 0.91, 1],
      [0.021, 0.083, 0.94, 0.94], [0, 0.083, 0.68, 0.93]], 4, a + rand());
  }
  const hoop = new THREE.BufferGeometry();
  hoop.setAttribute('position', new THREE.Float32BufferAttribute(xyz, 3));
  hoop.setAttribute('normal', new THREE.Float32BufferAttribute(normal, 3));
  hoop.setAttribute('metal', new THREE.Float32BufferAttribute(surface, 4));
  hoop.setIndex(faces);
  yield;

  const head = new THREE.CircleGeometry(0.994, 384);
  head.rotateX(-Math.PI / 2);
  const site = new Float32Array((2 * BEADS + MIST) * 4);
  const launch = new Float32Array(site.length);
  // Large beads sit on the film. A much finer fan detaches on a downbeat.
  for (let i = 0; i < BEADS + MIST; i++) {
    if (!(i % 1024)) yield;
    const a = TAU * rand(), fine = i >= BEADS;
    const r = fine ? 0.19 + rand() * 0.27 : Math.sqrt(rand()) * 0.958;
    const x = r * Math.cos(a), z = r * Math.sin(a);
    const size = fine ? 0.00071 + 0.0036 * rand() ** 3 : 0.0012 + 0.011 * rand() ** 4;
    site.set([x + (fine ? IMPACT[0] : 0), z + (fine ? IMPACT[1] : 0), size, +fine], i * 4);
    launch.set([rand(), rand(), rand(), rand()], i * 4);
  }
  site.copyWithin(BEADS * 4, 0, (BEADS + MIST) * 4);
  launch.copyWithin(BEADS * 4, 0, (BEADS + MIST) * 4);
  for (let i = 0; i < BEADS; i++) site[4 * i + 3] = -1;
  const tube = new THREE.PlaneGeometry(1, 1, 272, 32);
  const splines = new Float32Array(273 * 33 * 4);
  for (let i = 0; i <= 272; i++) {
    const a = TAU * i / 272;
    const lobe = Math.sin(7 * a) * 0.23 + Math.cos(13 * a - 0.9) * 0.21 + Math.sin(23 * a + 0.9) * 0.14;
    const ridge = Math.cos(a * 5.0 + Math.sin(a * 3) * 1.9);
    const spray = Math.sin(a * 18.0 + 1.6 * Math.cos(a * 8.0));
    const tip = 0.78 + ridge * 0.15 + spray * 0.09 + 0.041 * Math.sin(a * 33.0);
    for (let k = 0; k <= 32; k++) {
      splines.set([Math.cos(a), Math.sin(a), 1 + lobe, tip], 4 * (i + k * 273));
    }
  }
  for (let j = 0; j <= 32; j++) splines.copyWithin(4 * (j * 273 + 272), 4 * (j * 273), 4 * (j * 273 + 1));
  tube.setAttribute('jet', new THREE.BufferAttribute(splines, 4));
  return { stock, hoop, head, site, launch, tube };
}
const metalwork = sceneModel(forge);

/** The bearing edge and droplet bed share the same physical origin. */
export class DrumlineScene implements VizScene {
  static readonly prepare = metalwork.prepare;
  readonly name = 'DRUMLINE';
  readonly fogNear = 14;
  readonly fogFar = 94;
  readonly rgbShiftFactor = 0.052;
  readonly group = new THREE.Group();
  private readonly model = metalwork.get();
  private readonly hit = new Reaction();
  private readonly main = uniform(new THREE.Color());
  private readonly side = uniform(new THREE.Color());
  private readonly hot = uniform(new THREE.Color());
  private readonly time = uniform(new THREE.Vector4());
  private readonly impact = uniform(new THREE.Vector4());
  private readonly previous = uniform(new THREE.Vector2());
  private first = -Infinity;
  private second = -Infinity;
  private third = -Infinity;
  private kicks = 0;
  private readonly light = uniform(new THREE.Vector4());
  private readonly fade = uniform(1);
  private readonly paint = new THREE.BufferAttribute(new Float32Array(12), 3);
  private readonly solids: THREE.Material[];
  private last = -Infinity;
  private dropAt = -Infinity;
  private triggers = 0;

  constructor() {
    const toms = screenPlate('DRUMLINE rehearsal room and distant toms', () => this.room(), 10);
    toms.geometry.setAttribute('color', this.paint.setUsage(THREE.DynamicDrawUsage));
    const hoop = this.chrome(), skin = this.skin();
    this.solids = [toms.material as THREE.Material, skin.material, hoop.material];
    for (const m of this.solids) m.blending = THREE.NoBlending;
    this.group.add(toms, hoop, skin, this.crown(), this.water(), this.stick());
  }

  private room() {
    const ray = screenRay();
    const eye = cameraPosition.div(SCALE);
    const q = eye.xy.sub(ray.xy.mul(eye.z.add(1.56).div(ray.z))).toVar();
    const shaft = q.x.sub(q.y.mul(0.64)).sub(0.19).toVar();
    const smoke = texture(this.model.stock, q.mul(0.32).add(this.time.x.mul(vec2(0.011, -0.007)))).b;
    const room = this.main.mul(bell(shaft, 5.4).mul(smoke.add(0.12)).mul(0.15))
      .add(this.side.mul(bell(shaft.add(0.66), 11).mul(0.055))).mul(this.light.x).toVar();
    const rail = bell(q.x.sub(q.y.mul(0.38)).add(0.21), 164);
    room.mulAssign(oneMinus(rail.mul(0.91)));
    // The beam grazes the top of a boom and the stacked lock nuts at
    // its pivot, then vanishes behind the nearer tom.
    const bar = q.y.add(q.x.mul(0.194)).sub(0.822).toVar();
    const joint = q.x.add(0.403).sub(q.y.mul(0.086)).toVar();
    const follow = oneMinus(smoothstep(-0.13, 0.29, joint));
    const stem = bell(joint, 48).mul(oneMinus(smoothstep(-0.19, 0.074, bar)));
    const sleeve = bell(joint, 131).mul(bell(bar, 112));
    const edge = bell(bar.add(0.042), 739).mul(follow).mul(bell(joint.add(0.39), 2.6));
    const glint = bell(joint.add(0.059), 551).mul(stem).add(edge);
    room.mulAssign(oneMinus(stem.mul(0.69)));
    room.addAssign(this.side.mul(glint.mul(0.076).add(sleeve.mul(0.104)))
      .add(this.hot.mul(sleeve.mul(edge).mul(0.3))).mul(this.light.x));
    // A rack tom seen in a plane through its stand. The defocus radius
    // is in world space, so the further shell loses the most detail.
    const tom = (x: number, y: number, z: number, radius: number, twist: number, blur: number) => {
      const p = eye.xy.sub(ray.xy.mul(eye.z.sub(z).div(ray.z))).sub(vec2(x, y)).div(radius).toVar();
      const u = p.x, v = p.y.sub(u.mul(twist)).toVar();
      const edge = oneMinus(u.mul(u)).max(0).sqrt().toVar();
      const distance = length(vec2(u, v.mul(6.7)));
      const ripple = bell(distance.sub(this.time.w.mul(2.23)), 31).mul(this.impact.w)
        .mul(smoothstep(0.01, 0.1, edge));
      const lip = edge.mul(0.147).add(ripple.mul(0.036)).toVar();
      const front = v.add(lip).toVar(), back = v.sub(lip);
      const cover = oneMinus(smoothstep(1 - blur, 1 + blur, abs(u)))
        .mul(oneMinus(smoothstep(-blur, blur, back))).mul(smoothstep(-0.84, -0.74, front));
      const membrane = smoothstep(-blur, blur, front);
      const sheen = bell(u.sub(0.33), 17).add(bell(u.add(0.75), 98).mul(1.9));
      const rod = bell(cos(u.mul(7.8).add(1.7)), 9.2).mul(smoothstep(-0.68, -0.26, front));
      const stripe = bell(front, 0.62 / (blur * blur)).add(bell(back, 0.35 / (blur * blur)).mul(0.42))
        .add(bell(front.add(0.11), 0.91 / (blur * blur)).mul(0.33));
      const rail = bell(front.add(0.12), 289).mul(0.19);
      const shaft = bell(cos(u.mul(7.8).add(1.7)), 29).mul(smoothstep(-0.82, -0.49, front));
      const body = sheen.mul(0.11).add(rod.mul(0.068)).add(shaft.mul(0.061)).mul(bell(front.add(0.28), 3.6));
      const top = sheen.mul(0.059).add(0.051).mul(this.light.w.mul(0.59).add(1)).add(ripple.mul(0.43));
      const hot = sheen.mul(stripe).mul(0.154).add(rod.mul(bell(front.add(0.16), 232)).mul(0.28));
      const color = mix(this.side, this.main, smoothstep(-1.34, 1.62, p.x.mul(1.41).add(x)));
      const surface = color.mul(mix(body, top, membrane).add(stripe.mul(0.138).add(rail.mul(sheen).mul(0.51))))
        .add(this.hot.mul(hot)).mul(this.light.x).add(0.00045);
      const spill = texture(this.model.stock, vec2(u.mul(0.83), v.mul(0.23).sub(this.time.w.mul(0.27))));
      const spray = smoothstep(0.48, 0.84, spill.b).mul(bell(back.sub(this.impact.w.mul(0.11)), 16))
        .mul(this.impact.w).mul(smoothstep(0, 0.79, edge)).mul(smoothstep(0.02, 0.147, back));
      room.assign(mix(room, surface.mul(0.79), cover).add(this.hot.mul(spray.mul(0.36))));
    };
    tom(-1.22, 0.442, -2.48, 0.97, -0.156, 0.044);
    tom(1.32, 0.247, -1.58, 0.925, 0.096, 0.036);
    const fill = varying(attribute<'vec3'>('color', 'vec3'));
    return vec4(room.add(fill.mul(bell(q.y, 13).mul(0.009))), this.fade);
  }

  private piece(label: string, shape: THREE.BufferGeometry, order: number, depthWrite = false) {
    const m = new THREE.MeshBasicNodeMaterial({
      transparent: true, side: THREE.DoubleSide, forceSinglePass: true, fog: false, depthWrite,
    });
    m.name = 'DRUMLINE ' + label;
    const mesh = new THREE.Mesh(shape, m);
    mesh.frustumCulled = false;
    mesh.renderOrder = order;
    return mesh;
  }

  private chrome() {
    const mesh = this.piece('tension hoop, brass receivers and tuning screws', this.model.hoop, 11, true);
    const m = mesh.material;
    m.vertexNode = cameraProjectionMatrix.mul(cameraViewMatrix.mul(vec4(positionGeometry.mul(SCALE), 1)));
    m.fragmentNode = Fn(() => {
      const p = varying(positionGeometry);
      const stock = varying(attribute<'vec4'>('metal', 'vec4'));
      const tool = texture(this.model.stock, stock.zw.mul(vec2(0.27, 9))).toVar();
      const n = normalize(varying(attribute<'vec3'>('normal', 'vec3')).add(tool.rgb.sub(0.5).mul(0.016)));
      const view = normalize(cameraPosition.div(SCALE).sub(p));
      const r = reflect(view.negate(), n).toVar();
      const strip = bell(r.x.sub(0.411), 32).mul(smoothstep(-0.18, 0.89, r.y.sub(r.z)));
      const soft = bell(r.x.add(0.46), 7.27).mul(smoothstep(-0.8, 0.6, r.z.add(r.y)));
      const rear = bell(r.y.sub(0.24), 101).mul(smoothstep(-0.84, 0.33, r.z.negate()));
      const thread = sin(p.y.mul(1270)).mul(oneMinus(smoothstep(0.0016, 0.0059, fwidth(p.y))))
        .mul(smoothstep(-0.19, -0.154, p.y)).mul(oneMinus(smoothstep(-0.08, -0.067, p.y)));
      const washer = smoothstep(0.038, 0.044, p.y).mul(oneMinus(smoothstep(0.049, 0.054, p.y)));
      const bevel = abs(dot(n, view));
      const ridges = oneMinus(smoothstep(0.0008, 0.004, fwidth(p.y))).mul(washer).mul(sin(p.y.mul(2481)));
      const knurl = texture(this.model.stock, p.xz.mul(6.4)).ba;
      const key = smoothstep(0.079, 0.082, p.y).mul(knurl.x.mul(0.28).add(knurl.y.mul(0.37)).sub(0.44));
      const finish = stock.y.mul(stock.x).mul(tool.b.mul(0.47).add(0.77).add(thread.mul(0.31))
        .add(ridges.mul(0.21)).add(key)).mul(smoothstep(0.018, 0.24, bevel).mul(0.73).add(0.27));
      const glint = strip.mul(strip).mul(1.3).add(rear.mul(0.48)).add(soft.mul(soft).mul(0.19));
      const specular = this.hot.mul(glint).add(this.main.mul(strip.mul(0.43).add(0.029)))
        .add(this.side.mul(soft.mul(0.38).add(rear.mul(0.13))));
      const tube = bell(r.y.sub(0.67), 184).mul(0.23).add(bell(r.x.sub(0.078), 991).mul(0.091));
      const steel = specular.add(this.hot.mul(tube)).mul(finish).mul(this.light.x);
      return vec4(steel, this.fade);
    })();
    return mesh;
  }

  private skin() {
    const mesh = this.piece('coated head and wire bed', this.model.head, 12, true);
    const m = mesh.material;
    m.vertexNode = cameraProjectionMatrix.mul(cameraViewMatrix.mul(vec4(positionGeometry.mul(SCALE), 1)));
    m.fragmentNode = Fn(() => {
      const p = varying(positionGeometry), q = p.xz;
      const off = q.sub(vec2(...IMPACT)).toVar();
      const radius = length(off).toVar(), rim = length(q).toVar();
      const footprint = length(fwidth(q)).toVar();
      const grit = texture(this.model.stock, q.mul(1.94)).toVar();
      const oil = texture(this.model.stock, q.mul(0.436)).toVar();
      const wear = bell(radius, 9.4).mul(oil.b.mul(0.68).add(0.33)).toVar();
      const brush = texture(this.model.stock, q.mul(vec2(1.38, 8.21)).add(q.yx.mul(0.241))).a;
      const pits = smoothstep(0.37, 0.865, brush.mul(oil.b).add(grit.a.mul(0.27)));
      const silk = pits.mul(wear.mul(0.53).add(0.22)).toVar();
      const age = this.time.y;
      const r = radius.sub(age.mul(4.13)).add(oil.b.sub(0.5).mul(0.047)).toVar();
      const initial = cos(r.mul(48)).mul(bell(r, 85)).add(sin(r.mul(93)).mul(bell(r.add(0.167), 48)).mul(0.24));
      const roll = sin(radius.mul(32).sub(this.time.w.mul(15))).mul(this.impact.w).mul(0.043);
      const ripple = initial.mul(0.174).mul(this.impact.x).add(roll)
        .add(sin(radius.mul(64).sub(this.time.z.mul(34))).mul(this.impact.y).mul(0.027));
      const drift = sin(q.x.mul(17).add(q.y.mul(6)).add(this.time.x.mul(1.7))).mul(0.0041);
      const slope = off.div(max(radius, 0.003)).mul(ripple).add(q.mul(this.impact.z.mul(0.045).add(0.012)))
        .add(grit.xy.sub(0.5).mul(0.069)).add(oil.ba.sub(0.5).mul(0.04)).add(drift);
      const n = normalize(vec3(slope.x, 1, slope.y)).toVar();
      const eye = cameraPosition.div(SCALE);
      const ray = normalize(p.sub(eye)).toVar();
      const mirror = reflect(ray, n).toVar();
      const bounce = mirror.x.sub(0.23).add(p.x.mul(0.51)).sub(q.y.mul(0.088)).toVar();
      const light = bell(bounce, 33).mul(bell(mirror.y.sub(0.196), 19));
      const flood = bell(bounce.add(0.823), 28).mul(bell(mirror.y.sub(0.33), 14));
      const contact = smoothstep(0.914, 0.99, rim);
      const occlude = oneMinus(contact.mul(0.92)).mul(smoothstep(-0.94, -0.68, q.y));
      const comb = q.x.add(q.y.mul(0.42)).sub(0.23)
        .add(sin(q.y.mul(23).sub(this.time.z.mul(68))).mul(this.impact.y).mul(0.018)).toVar();
      const bed = oneMinus(smoothstep(0.091, 0.101, abs(comb)));
      const visible = oneMinus(smoothstep(0.003, 0.012, fwidth(comb)));
      const wire = bed.mul(visible).mul(cos(comb.mul(544)).mul(0.42).add(0.58));
      const rough = grit.r.mul(0.57).add(0.72).mul(oil.a.mul(0.47).add(0.76)).add(wear.mul(0.4));
      const skin = this.main.mul(light.mul(0.279).add(0.021).add(oil.b.mul(0.036)))
        .add(this.side.mul(flood.mul(0.192).add(wear.mul(0.025)))).mul(rough).mul(oneMinus(wire.mul(0.51)));
      const shine = bell(bounce, 216).mul(bell(mirror.y.sub(0.196), 112)).mul(grit.g.mul(0.34).add(0.095).add(silk));
      const wireFlash = bell(q.y.add(0.08), 10).mul(this.impact.y.mul(0.278).add(0.043));
      const white = shine.add(wire.mul(wireFlash)).add(wear.mul(0.026)).add(silk.mul(0.112));
      const tap = this.time.z.sub(0.053);
      const stick = bell(off.y.sub(off.x.mul(1.96)).sub(tap.mul(tap).mul(109)).add(ripple), 27)
        .mul(bell(radius, 4.1)).mul(this.light.y);
      const reflection = skin.add(this.hot.mul(white)).add(this.side.mul(stick.mul(0.23)))
        .mul(oneMinus(wear.mul(this.light.y).mul(0.54))).mul(occlude).mul(this.light.x);
      const crest = bell(r, 1462).add(bell(r.add(0.13), 3085).mul(0.48)).mul(this.impact.x);
      const relief = oneMinus(bell(r.add(0.081), 594).mul(this.impact.x).mul(0.92));
      const arc = crest.mul(oil.b.mul(0.35).add(0.27)).mul(oneMinus(contact))
        .mul(light.mul(1.43).add(mirror.y).add(0.24));
      const focus = oneMinus(smoothstep(0.004, 0.017, footprint));
      return vec4(ceiling(reflection.mul(relief)
        .add(this.main.mul(arc).mul(focus))
        .add(this.hot.mul(crest.mul(focus).mul(grit.r.add(pits)).mul(0.234))), 0.92), this.fade);
    })();
    return mesh;
  }

  private crown() {
    const mesh = this.piece('torn film at the wave front', this.model.tube, 13);
    const m = mesh.material;
    const loc = varyingProperty('vec4', 'drumStream');
    const shape = varyingProperty('vec4', 'drumFold');
    m.vertexNode = Fn(() => {
      const jet = attribute<'vec4'>('jet', 'vec4');
      const uv = attribute<'vec2'>('uv', 'vec2');
      const h = uv.y, age = this.time.w;
      const swell = this.impact.w;
      const t = uv.x.mul(TAU);
      const vein = sin(t.mul(39).add(h.mul(4.8)).add(age.mul(9))).mul(0.011)
        .add(sin(t.mul(14).sub(h.mul(2.66)).add(age.mul(1.8))).mul(0.028));
      const curl = jet.z.mul(0.114).add(jet.w.mul(0.11)).add(0.028);
      const radius = h.mul(h).mul(curl.mul(swell).add(vein)).add(0.127)
        .add(swell.mul(0.171)).add(age.mul(0.161)).toVar();
      const hook = h.mul(h).mul(h).mul(h).mul(smoothstep(0.28, 0.85, age));
      const distance = jet.xy.mul(radius.add(hook.mul(0.081)));
      const y = h.sub(hook.mul(0.168)).mul(swell).mul(jet.z.mul(0.26).add(0.46))
        .mul(mix(1, jet.w, h.mul(h)));
      const p = vec3(distance.x.add(IMPACT[0]), y, distance.y.add(IMPACT[1]));
      loc.assign(vec4(uv, jet.x, y));
      shape.assign(vec4(vein, jet.z, jet.w, jet.y));
      return cameraProjectionMatrix.mul(cameraViewMatrix.mul(vec4(p.mul(SCALE), 1)));
    })();
    m.fragmentNode = Fn(() => {
      const drift = this.time.w.mul(0.35);
      const q = loc.xy.mul(vec2(3, 0.32)).sub(vec2(0, drift));
      const grain = texture(this.model.stock, q).toVar();
      const fine = texture(this.model.stock, loc.xy.mul(vec2(11, 0.76)).add(vec2(0, drift))).toVar();
      const veins = texture(this.model.stock, q.mul(vec2(3, 3.9)).add(grain.ba.mul(0.074))).b;
      const body = grain.b.mul(0.49).add(fine.b.mul(0.36)).add(shape.x).add(0.178)
        .add(veins.mul(0.32)).sub(loc.y.mul(0.784)).toVar();
      const hole = smoothstep(0.047, 0.128, body).mul(oneMinus(smoothstep(0.933, 1, loc.y)));
      const shoulder = bell(loc.y.sub(grain.b.mul(0.27)).sub(0.031), 514);
      const thin = bell(fine.b.sub(0.5).add(veins.sub(0.41).mul(0.31)), 1637);
      const bright = shoulder.mul(0.73).add(thin.mul(0.48)).add(bell(body.sub(0.127), 2700)).add(bell(veins.sub(0.44), 977).mul(0.42))
        .add(bell(grain.b.add(shape.x).sub(0.6), 1055).mul(0.67));
      const cosine = loc.z.mul(0.71).sub(shape.a.mul(0.45));
      const reflection = mix(this.side, this.main, smoothstep(-0.75, 0.62, cosine));
      const fill = reflection.mul(veins.mul(0.26).add(0.074)).mul(grain.b.add(0.34));
      const light = this.hot.mul(bright.mul(fine.a.mul(0.77).add(0.128)).mul(cosine.abs().add(0.38)));
      const alpha = hole.mul(smoothstep(0.0001, 0.023, loc.w)).mul(smoothstep(0.015, 0.34, this.impact.w));
      return vec4(fill.add(light), this.fade.mul(alpha).mul(0.8));
    })();
    return mesh;
  }

  private water() {
    const geo = new THREE.InstancedBufferGeometry(), quad = new THREE.PlaneGeometry(2, 2);
    geo.setIndex(quad.index);
    geo.setAttribute('position', quad.getAttribute('position'));
    geo.setAttribute('bed', new THREE.InstancedBufferAttribute(this.model.site, 4));
    geo.setAttribute('throwData', new THREE.InstancedBufferAttribute(this.model.launch, 4));
    geo.instanceCount = this.model.site.length / 4;
    const mesh = this.piece('beads, reflections and detached spray', geo, 14);
    const m = mesh.material;
    const spot = varyingProperty('vec2', 'drumDisc');
    const data = varyingProperty('vec4', 'drumBrightness');
    const wet = varyingProperty('vec4', 'drumLens');
    m.vertexNode = Fn(() => {
      const start = attribute<'vec4'>('bed', 'vec4');
      const v = attribute<'vec4'>('throwData', 'vec4');
      const fine = start.w.max(0), shadow = start.w.negate().max(0);
      const offset = start.xy.sub(vec2(...IMPACT));
      const range = length(offset);
      const delay = range.mul(0.241).add(v.z.mul(0.014));
      // Each flight lasts up to 244 ms after the local wave arrives.
      // At high tempo an earlier crest can still be travelling at the rim.
      const speed0 = v.z.mul(1.91).add(0.87).toVar();
      const ballisticAge = (age: Scalar) => age.sub(delay).max(0).toVar();
      const flight = (t: Scalar) => t.mul(speed0.sub(t.mul(11.4))).max(0).toVar();
      const a = ballisticAge(this.time.y), b = ballisticAge(this.previous.x), c = ballisticAge(this.previous.y);
      const ha = flight(a), hb = flight(b), hc = flight(c);
      const height = ha.max(hb).max(hc).toVar();
      const jump = select(ha.greaterThanEqual(height), a, select(hb.greaterThanEqual(hc), b, c));
      const tap = this.time.z.mul(v.y.mul(0.17).add(0.093).sub(this.time.z)).max(0).mul(11.4).mul(bell(range, 21));
      const t = this.time.w.sub(v.y.mul(0.12)).max(0).toVar();
      const speed = v.x.mul(1.86).add(1.46).add(sin(start.x.mul(34)).mul(0.42));
      const mass = mix(0.31, 1, fine);
      const plume = t.mul(speed.sub(t.mul(3.94))).max(0).mul(mass);
      const rebound = t.sub(speed.div(3.94)).max(0).toVar();
      const spray = rebound.mul(v.z.mul(1.24).sub(rebound.mul(3.94))).max(0).mul(mass);
      const w = plume.add(spray).toVar();
      const base = height.add(tap).mul(oneMinus(this.impact.w.mul(0.7))).mul(oneMinus(fine));
      const lift = w.add(base).toVar();
      const sideways = offset.div(max(range, 0.002)).mul(v.w.mul(0.39).add(0.2)).add(v.yz.sub(0.5).mul(0.57));
      const xz = start.xy.add(sideways.mul(t.min(1.31)).mul(fine))
        .add(sideways.mul(base).mul(v.x.mul(0.31).add(0.063)));
      const pos = vec3(xz.x, lift.add(start.z.mul(0.69)), xz.y);
      const centre = cameraViewMatrix.mul(vec4(pos.mul(SCALE), 1)).toVar();
      const focal = abs(centre.z).div(SCALE);
      const pixel = focal.mul(0.653).div(viewportSize.y);
      const coc = focal.sub(1.53).abs().mul(0.0068).add(pixel.mul(0.58));
      const size = start.z.mul(start.z).add(coc.mul(coc)).toVar();
      const gate = smoothstep(0.0001, 0.034, w);
      const moving = smoothstep(0.002, 0.041, lift);
      const ballistic = mix(speed.sub(t.mul(7.88)), v.z.mul(1.24).sub(rebound.mul(7.88)), smoothstep(0, 0.019, rebound));
      const impactSpeed = speed0.sub(jump.mul(22.8)).mul(smoothstep(0, 0.007, height));
      const snareSpeed = v.y.mul(0.17).add(0.093).sub(this.time.z.mul(2))
        .mul(11.4).mul(bell(range, 21)).mul(smoothstep(0, 0.007, tap));
      const velocity = impactSpeed.add(snareSpeed).mul(oneMinus(fine)).add(ballistic.mul(mass).mul(gate)).clamp(-4, 4);
      const minor = size.sqrt(), major = size.add(velocity.mul(velocity).mul(moving).mul(0.0000052)).sqrt();
      const strength = start.z.mul(start.z).div(minor.mul(major)).sqrt().mul(mix(1, gate, fine));
      const shine = cos(this.time.x.mul(3.8).add(v.x.mul(236)).add(lift.mul(13.4))).mul(0.36).add(0.66);
      const power = strength.mul(shine).mul(this.light.x).mul(v.y.mul(1.47).add(0.53))
        .mul(oneMinus(fine.mul(bell(this.time.w.sub(0.096), 46)).mul(0.61)));
      data.assign(vec4(power.mul(mix(0.94, 0.74, fine)), start.x.mul(0.22).add(v.z.mul(0.18)).sub(0.09), shadow, fine));
      const dry = oneMinus(bell(range.sub(this.time.w.mul(0.161)).sub(this.impact.w.mul(0.171)).sub(0.127), 17)
        .mul(smoothstep(0.03, 0.34, this.impact.w)));
      wet.assign(vec4(moving, oneMinus(smoothstep(0.009, 0.079, lift)).mul(dry), strength, coc.div(minor)));
      spot.assign(positionGeometry.xy);
      const edge = vec2(minor, major.mul(mix(0.74, 1, moving))).mul(spot).mul(SCALE);
      const normal = vec4(centre.xy.add(edge), centre.z, 1);
      const stain = vec3(xz.x.add(spot.x.mul(minor).mul(1.45)), 0.0002,
        xz.y.add(spot.y.mul(minor).mul(2.24)).add(minor.mul(0.62)));
      const blot = cameraViewMatrix.mul(vec4(stain.mul(SCALE), 1));
      return cameraProjectionMatrix.mul(mix(normal, blot, shadow));
    })();
    m.fragmentNode = Fn(() => {
      const r = dot(spot, spot).toVar();
      const angle = spot.x.mul(data.y.mul(2.66)).sub(spot.y);
      const crescent = bell(r.sub(0.606), 28).mul(angle.max(0))
        .mul(bell(spot.x.sub(data.y), 3).mul(0.75).add(0.46));
      const pin = bell(spot.x.sub(0.35).add(data.y), 33).mul(bell(spot.y.sub(0.48), 31));
      const reflect = bell(spot.x.add(0.63).add(data.y.mul(0.41)), 61).mul(bell(spot.y.sub(0.16), 6));
      const gate = bell(spot.x.sub(spot.y.mul(data.y)).add(data.y), 67);
      const refracted = gate.mul(bell(spot.y.add(0.28), 11)).mul(1.46).add(0.15);
      const lens = this.side.mul(reflect.mul(0.78)).add(this.main.mul(crescent.mul(0.39).add(0.133).mul(refracted)));
      const spark = pin.mul(3.71).add(crescent.mul(0.22)).add(data.w.mul(0.186))
        .mul(this.light.z.mul(1.71).add(0.62)).add(wet.x.mul(0.089)).add(crescent.mul(0.103));
      const light = mix(lens.add(this.hot.mul(spark)), this.main.mul(0.19).add(this.hot.mul(0.077)), wet.w.mul(wet.w));
      const spread = wet.w.mul(0.47).add(0.25);
      const cov = oneMinus(smoothstep(oneMinus(spread), 1, r)).mul(wet.z.min(1));
      const shadow = oneMinus(smoothstep(0.16, 1, r)).mul(0.75).mul(wet.y).mul(smoothstep(0, 0.54, wet.z));
      const pool = bell(spot.x.add(0.19), 19).mul(bell(spot.y.add(0.53), 71)).mul(0.537);
      const reflection = this.main.mul(pool).add(this.hot.mul(pool.mul(0.41)));
      return vec4(mix(light, reflection, data.z).mul(data.x), mix(cov, shadow, data.z).mul(this.fade));
    })();
    return mesh;
  }

  private stick() {
    const geo = new THREE.InstancedBufferGeometry(), plane = new THREE.PlaneGeometry(1, 1);
    geo.setIndex(plane.index);
    geo.setAttribute('position', plane.getAttribute('position'));
    geo.setAttribute('shutter', new THREE.InstancedBufferAttribute(Float32Array.from({ length: 9 }, (_, i) => i / 8 - 0.5), 1));
    geo.instanceCount = 9;
    const mesh = this.piece('tip across the shutter', geo, 15);
    const m = mesh.material;
    const loc = varyingProperty('vec2', 'drumStickUV');
    m.vertexNode = Fn(() => {
      const v = positionGeometry;
      const exposure = attribute<'float'>('shutter', 'float').mul(0.023);
      const dt = this.time.z.add(exposure).sub(0.053);
      const lift = dt.mul(dt).mul(37).min(1);
      const axis = v.x.add(0.5).mul(1.58);
      const y = lift.mul(oneMinus(axis.mul(0.54))).add(axis.mul(0.55)).add(0.028);
      loc.assign(vec2(axis, v.y.mul(2)));
      const p = vec3(axis.add(IMPACT[0]).sub(0.037).sub(lift.mul(0.18)),
        y.add(v.y.mul(0.086)), axis.mul(-0.25).add(IMPACT[1]));
      return cameraProjectionMatrix.mul(cameraViewMatrix.mul(vec4(p.mul(SCALE), 1)));
    })();
    m.fragmentNode = Fn(() => {
      const x = loc.x, y = loc.y;
      const bulge = bell(x.sub(0.036), 1592);
      const width = smoothstep(-0.06, 0.43, x).mul(0.43).add(0.31).add(bulge.mul(0.38));
      const body = oneMinus(smoothstep(width.sub(0.18), width.add(0.19), abs(y)));
      const fiber = texture(this.model.stock, loc.mul(vec2(0.41, 0.2))).a;
      const sheen = bell(y.sub(0.27), 8.8).mul(0.38).add(0.059);
      const color = this.side.mul(sheen).add(this.hot.mul(sheen.mul(sheen).mul(0.95))).mul(fiber.mul(0.5).add(0.82));
      return vec4(color, body.mul(smoothstep(0, 0.033, x)).mul(this.light.y).mul(0.221).mul(this.fade));
    })();
    return mesh;
  }

  update(frame: VizFrame, time: number, colors: SceneColors, fade: number) {
    this.hit.update(frame, time);
    const dt = time - this.last;
    if (dt < 0 || dt > 0.105 || dt > frame.dt * 2 + 0.001) {
      this.dropAt = this.first = this.second = this.third = -Infinity;
    }
    this.last = time;
    if (this.kicks !== this.hit.kickCount) {
      this.kicks = this.hit.kickCount;
      this.third = this.second;
      this.second = this.first;
      this.first = time - this.hit.kickAge;
    }
    this.previous.value.set(Math.min(0.62, time - this.second), Math.min(0.62, time - this.third));
    if (this.triggers !== this.hit.dropCount) {
      this.triggers = this.hit.dropCount;
      if (time - this.hit.dropAge >= this.dropAt + 2) this.dropAt = time - this.hit.dropAge;
    }
    const kick = Math.min(0.62, this.hit.kickAge);
    const age = Math.min(2, time - this.dropAt);
    const snare = Math.min(0.65, this.hit.snareAge, age);
    const impulse = Math.exp(-4.45 * kick) * (1 - ease(0.27, 0.36, kick));
    const rattle = Math.exp(-15.4 * snare) * (1 - ease(0.27, 0.38, snare));
    const swell = (1 - (Math.min(1, Math.abs(age - 0.37) / (age < 0.37 ? 0.37 : 0.59))) ** 2);
    const tail = ease(0, 0.089, age) * (1 - ease(0.33, 2, age));
    const lift = ease(0, 0.037, snare) * (1 - ease(0.086, 0.183, snare));
    this.time.value.set(time, kick, snare, age);
    this.impact.value.set(impulse, rattle, frame.bass, swell);
    this.light.value.set(0.92 + frame.level * 0.31 + 0.21 * impulse + 0.2 * tail,
      lift, frame.high, tail);
    this.fade.value = fade;
    level(this.main.value.copy(colors.main), 0.52);
    level(companion(this.side.value, colors.main), 0.48);
    this.hot.value.copy(colors.hot).lerp(WHITE, 0.87);
    for (const m of this.solids) m.blending = fade < 1 ? THREE.NormalBlending : THREE.NoBlending;
    // Carry the strip level into the defocused spill from the rack toms.
    const bounce = this.light.value.x;
    for (let i = 0; i < 4; i++) {
      const c = i % 2 ? this.main.value : this.side.value;
      this.paint.setXYZ(i, c.r * bounce, c.g * bounce, c.b * bounce);
    }
    this.paint.needsUpdate = true;
  }

  cameraPose(_frame: VizFrame, time: number, pose: CameraPose) {
    pose.position.set(0.178 + 0.098 * Math.sin(time * 0.349),
      0.328 + 0.033 * Math.cos(time * 0.38) + 0.058 * this.light.value.w,
      1.57 + 0.06 * Math.sin(time * 0.29)).multiplyScalar(SCALE);
    pose.target.set(-0.041 + 0.033 * Math.sin(time * 0.41), 0.128 + 0.067 * this.light.value.w, 0).multiplyScalar(SCALE);
    pose.roll = -0.091 + 0.032 * Math.cos(time * 0.33);
    pose.fov = FOV;
  }
}
