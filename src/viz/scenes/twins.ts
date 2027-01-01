import * as THREE from 'three/webgpu';
import {
  abs, attribute, cameraPosition, cameraProjectionMatrix, cameraViewMatrix, cos, dot, exp, Fn,
  fwidth, length, mix, normalize, oneMinus, positionGeometry, reflect, sin, smoothstep, sqrt, texture,
  uniform, varying, varyingProperty, vec2, vec3, vec4, viewportSize,
} from 'three/tsl';
import type { VizFrame } from '../frame';
import { sceneModel } from '../scene-model';
import { smoothstep as ease, type CameraPose, type SceneColors, type VizScene } from '../scene-types';
import { Reaction } from './reaction';
import { ceiling, companion, level, screenPlate, screenRay, type Scalar } from './screen';

const SCALE = 14;
const FOV = 38.3;
const TAU = Math.PI * 2;
const GRAINS = 38800;

function envelope(age: number) {
  return ease(0, 0.045, age) * Math.exp(-5.9 * age) * (1 - ease(1.5, 2, age));
}

function piston(age: number, attack = envelope(age)) {
  return 0.099 * Math.cos((age - 0.056) * 24) * attack;
}

const WHITE = new THREE.Color(1, 1, 1);

// Radii, distance from centre of the gap, fraction of piston travel, local visibility.
type Section = [number, number, number?, number?];
// Albedo, specular energy, specular exponent, fraction of companion reflection.
const finishes = {
  cloth: [0.19, 0.17, 10, 0.03], paper: [0.31, 0.14, 23, 0.16],
  foam: [0.12, 0.39, 48, 0.04], glue: [0.07, 0.51, 131, 0.08],
  basket: [0.20, 0.58, 83, 0.37], flange: [0.14, 1.65, 206, 0.35],
  copper: [0.18, 0.98, 148, 0.96], seal: [0.105, 0.13, 26, 0.18],
  spider: [0.27, 0.13, 12, 0.91],
};
type Finish = keyof typeof finishes;
type Point = [number, number, number];

function* makeDrivers() {
  let state = 0x13897;
  const random = () => ((state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 4294967296);
  const pos: number[] = [], normals: number[] = [], faces: number[] = [];
  const finish: number[] = [], surface: number[] = [];
  const n = 176;

  function link(index: number, stride: number) {
    faces.push(index - stride - 1, index - stride, index, index, index - 1, index - stride - 1);
  }

  function add(p: Point, normal: Point, movement: number, uv: number[], type: Finish, shade: number) {
    const [body, gloss, sharpness, metal] = finishes[type];
    pos.push(...p);
    normals.push(...normal);
    finish.push(body, gloss, sharpness, metal);
    surface.push(uv[0], uv[1], movement, shade);
  }

  for (const side of [-1, 1]) {
    function* spin(profile: Section[], kind: Finish) {
      for (let i = 0; i < profile.length; i++) {
        if (!(i % 5)) yield;
        const [r, x, movement = 0, shade = 1] = profile[i];
        const [ra, xa] = profile[Math.max(0, i - 1)];
        const [rb, xb] = profile[Math.min(profile.length - 1, i + 1)];
        const inverse = 1 / Math.hypot(xb - xa, rb - ra);
        for (let j = 0; j <= n; j++) {
          const u = j / n, angle = u * TAU, y = Math.cos(angle), z = Math.sin(angle);
          // The paper is pressed, the lip turned. Neither gets a faceted normal.
          const warp = kind === 'paper' ? 0.0009 * Math.sin(23 * angle + r * 33) * Math.sin(7 * angle - r * 5) : 0;
          const k = pos.length / 3;
          add([side * (x + warp), r * y, r * z],
            [side * (ra - rb) * inverse, y * (xb - xa) * inverse, z * (xb - xa) * inverse],
            -side * movement, r < 0.20 && kind === 'cloth' ? [r * y * 1.7, r * z * 1.7] : [u * 4, 1.62 * (r + x * 0.49)],
            kind, shade);
          if (i && j) link(k, n + 1);
        }
      }
    }
    const dome: Section[] = [];
    for (let j = 0; j <= 21; j++) {
      const a = j / 21 * 1.45;
      dome.push([0.176 * Math.sin(a), 0.419 + 0.138 * (1 - Math.cos(a)), 1, 1 - 0.53 * (j / 21) ** 5]);
    }
    yield* spin(dome, 'cloth');
    yield* spin([[0.174, 0.539, 1, 0.3], [0.181, 0.541, 1], [0.189, 0.551, 1, 0.4],
      [0.196, 0.549, 1, 0.3]], 'glue');

    const paper: Section[] = [];
    for (let i = 0; i <= 66; i++) {
      const u = i / 66, r = 0.182 + u * 0.253;
      const band = Math.sin(8 * TAU * (u ** 0.87) + 0.5);
      const ridge = (0.5 + band * 0.5) ** 2 * ease(0.11, 0.21, u) * (1 - ease(0.89, 1, u));
      paper.push([r, 0.555 - u * (0.045 + 0.028 * u) - 0.0031 * ridge,
        1, (0.39 + 0.5 * Math.sin(Math.PI * u)) * (0.81 + ridge * 0.19)]);
    }
    yield* spin(paper, 'paper');
    yield* spin([[0.420, 0.487, 1], [0.425, 0.476, 1], [0.433, 0.474, 1, 0.73],
      [0.438, 0.482, 1, 0.35]], 'glue');

    const roll: Section[] = [[0.433, 0.481, 1, 0.5]];
    for (let j = 0; j <= 26; j++) {
      const k = j / 26;
      roll.push([0.489 - 0.054 * Math.cos(k * Math.PI), 0.484 - 0.069 * Math.sin(k * Math.PI) + 0.019 * k,
        1 - ease(0, 1, k), 0.39 + 0.61 * Math.sin(k * Math.PI)]);
    }
    roll.push([0.545, 0.516, 0, 0.3], [0.555, 0.513, 0, 0.11]);
    yield* spin(roll, 'foam');
    yield* spin([[0.451, 0.502, 0.92, 0.19], [0.518, 0.566, 0.15, 0.42], [0.55, 0.565, 0, 0.15]], 'seal');

    // Gasket and machined edge sit still while the roll and cloth move.
    yield* spin([[0.543, 0.515], [0.546, 0.489], [0.551, 0.478], [0.556, 0.476],
      [0.563, 0.476], [0.566, 0.483], [0.572, 0.483], [0.576, 0.476],
      [0.593, 0.476], [0.601, 0.481], [0.604, 0.488], [0.604, 0.51], [0.596, 0.531]], 'seal');
    yield* spin([[0.592, 0.504], [0.603, 0.503], [0.609, 0.507], [0.611, 0.512],
      [0.611, 0.523], [0.607, 0.526], [0.606, 0.536]], 'flange');
    yield* spin([[0.601, 0.52], [0.61, 0.529], [0.612, 0.544], [0.61, 0.571],
      [0.603, 0.582], [0.565, 0.584], [0.536, 0.575], [0.536, 0.54]], 'basket');

    // The flange carries its own metalwork. Each socket is recessed inside
    // a rolled seat with six flats. The holes turn with the basket.
    for (let i = 0; i < 10; i++) {
      yield;
      const angle = (i + 0.23) * TAU / 10 - side * 0.078;
      const y = 0.574 * Math.cos(angle), z = 0.574 * Math.sin(angle);
      function boss(profile: Section[], kind: Finish, hex = false) {
        const count = hex ? 6 : 28;
        for (let j = 0; j < profile.length; j++) {
          const [r, x, , shade = 1] = profile[j];
          const [ra, xa] = profile[Math.max(0, j - 1)];
          const [rb, xb] = profile[Math.min(profile.length - 1, j + 1)];
          const d = 1 / Math.hypot(rb - ra, xb - xa);
          for (let k = 0; k <= count; k++) {
            const t = k * TAU / count + angle + i * 0.719;
            const u = Math.cos(t), v = Math.sin(t);
            const index = pos.length / 3;
            add([side * x, y + r * u, z + r * v],
              [side * (ra - rb) * d, u * (xb - xa) * d, v * (xb - xa) * d],
              0, [u * r, v * r], kind, shade);
            if (k && j) link(index, count + 1);
          }
        }
      }
      boss([[0.015, 0.471, 0, 0.25], [0.021, 0.469], [0.022, 0.468], [0.025, 0.468],
        [0.027, 0.47], [0.028, 0.476, 0, 0.41], [0.029, 0.481, 0, 0.11]], 'basket');
      boss([[0.008, 0.46, 0, 0.5], [0.01, 0.458], [0.014, 0.458], [0.017, 0.46],
        [0.018, 0.464], [0.018, 0.47, 0, 0.18]], 'flange');
      boss([[0, 0.466, 0, 0.03], [0.007, 0.466, 0, 0.07], [0.0086, 0.461, 0, 0.29],
        [0.0099, 0.458]], 'seal', true);
    }

    // Rear paper, corrugated centring spider, former and motor behind the windows.
    yield* spin([[0.14, 0.589, 1, 0.18], [0.205, 0.562, 1, 0.3], [0.326, 0.541, 1, 0.44],
      [0.423, 0.495, 1, 0.44], [0.462, 0.517, 0.77, 0.17]], 'paper');
    const spider: Section[] = [];
    for (let i = 0; i <= 32; i++) {
      const t = i / 32;
      spider.push([0.155 + t * 0.2, 0.747 - 0.014 * Math.sin(TAU * 5 * t), 1 - ease(0, 1, t), 0.5]);
    }
    yield* spin(spider, 'spider');
    yield* spin([[0.152, 0.556, 1], [0.155, 0.566, 1, 0.48], [0.155, 0.85, 1, 0.5]], 'copper');
    yield* spin([[0.336, 0.742], [0.366, 0.743], [0.372, 0.75], [0.37, 0.791], [0.358, 0.801],
      [0.321, 0.802], [0.31, 0.815], [0.31, 0.943], [0.296, 0.955]], 'basket');
    yield* spin([[0.312, 0.83], [0.32, 0.836], [0.32, 0.847], [0.306, 0.85]], 'flange');
    // Two flexible leads leave the moving paper and land under a cast arm.
    // Rotate the cross section in each bend. A pair of offset strands picks
    // up the narrow highlight of the wire braid through the open window.
    for (const polarity of [-1, 1]) {
      yield;
      // Seat both ends inside the parts. The left basket is rotated.
      const window = ((side > 0 ? 1 : 3) + 0.2) * TAU / 8 + side * 0.24 + polarity * 0.033;
      const centre = (t: number) => new THREE.Vector3(
        side * (0.552 + t * 0.152 + 0.012 * Math.sin(t * Math.PI)),
        (1 - t) * polarity * 0.033 + 0.459 * t * Math.cos(window) - 0.061 * Math.sin(t * Math.PI),
        0.247 * (1 - t) + 0.459 * t * Math.sin(window) + 0.081 * Math.sin(t * Math.PI),
      );
      for (const strand of [-1, 1]) {
        for (let i = 0; i <= 92; i++) {
          const t = i / 92;
          const direction = centre(t + 0.001).sub(centre(t - 0.001)).normalize();
          const axis = new THREE.Vector3(0, 0, 1).cross(direction).normalize();
          const up = new THREE.Vector3().crossVectors(direction, axis);
          const twist = t * 12 * TAU;
          const offset = centre(t).addScaledVector(axis, Math.cos(twist) * strand * 0.00148)
            .addScaledVector(up, Math.sin(twist) * strand * 0.00148);
          for (let j = 0; j <= 8; j++) {
            const b = j * TAU / 8;
            const normal = axis.clone().multiplyScalar(Math.cos(b)).addScaledVector(up, Math.sin(b));
            const p = offset.clone().addScaledVector(normal, 0.0021);
            const index = pos.length / 3;
            add([p.x, p.y, p.z], [normal.x, normal.y, normal.z], -side * (1 - ease(0, 1, t)),
              [0.03 * b, 0.6 * t], 'copper', 0.69 - 0.58 * Math.cos(TAU * t));
            if (i && j) link(index, 9);
          }
        }
      }
    }

    // Swept cast arms with shoulders that flare into both seats, and a
    // separate quarter-round bead along the forward edge of each arm.
    for (let j = 0; j < 8; j++) {
      yield;
      const at = (j + 0.2) * TAU / 8 + side * 0.24;
      for (const bead of [false, true]) {
        for (let i = 0; i <= 20; i++) {
          const t = i / 20;
          const r = 0.345 + t * 0.244;
          const x = 0.773 - t * (0.089 + 0.124 * t);
          const width = 0.098 + 0.072 * Math.abs(2 * t - 1) ** 2;
          const along = at + (0.4 - t) * 0.083;
          for (let k = 0; k <= 18; k++) {
            const h = k * TAU / 18;
            const w = Math.sin(h), d = Math.cos(h);
            const a = along + width * (bead ? -0.77 + 0.079 * w : Math.sign(w) * Math.abs(w) ** 0.49);
            const y = Math.cos(a), z = Math.sin(a);
            const mag = bead ? 0.0055 * d + 0.025 : 0.026 * Math.sign(d) * Math.sqrt(Math.abs(d));
            const b = Math.atan2(0.089 + 0.248 * t, 0.244);
            const c = Math.cos(b), s = Math.sin(b);
            const len = r + mag * s;
            const index = pos.length / 3;
            add([side * (x + mag * c), len * y, len * z],
              [side * c * d, s * y * d - w * z, s * z * d + w * y],
              0, [0.6 * h / TAU, 0.7 * t], bead ? 'flange' : 'basket', 0.52 + 0.38 * Math.sin(t * Math.PI));
            if (i && k) link(index, 19);
          }
        }
      }
    }
  }

  yield;
  const pair = new THREE.BufferGeometry();
  pair.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  pair.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  yield;
  pair.setAttribute('finish', new THREE.Float32BufferAttribute(finish, 4));
  pair.setAttribute('lathe', new THREE.Float32BufferAttribute(surface, 4));
  yield;
  pair.setIndex(faces);

  // Four independent fields. Filtering the fibres and pores through the
  // mip chain keeps the weave out of the silhouette in a grazing view.
  const size = 768;
  const grain = new Uint8Array(size * size * 4);
  for (let i = 0; i < grain.length; i += 4) {
    if (!(i % 65536)) yield;
    grain[i] = 255 * random();
    grain[i + 1] = 255 * random();
    grain[i + 2] = 255 * random() ** 5;
    grain[i + 3] = random() < 0.998 ? 0 : 255 * random();
  }
  const map = new THREE.DataTexture(grain, size, size);
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.generateMipmaps = true;
  map.minFilter = THREE.LinearMipMapLinearFilter;
  map.magFilter = THREE.LinearFilter;
  map.needsUpdate = true;

  // Each particle keeps its position within the pressure field. Do not
  // respawn particles when the pitch changes or audio stops.
  const sites = new Float32Array(GRAINS * 4), scatter = new Float32Array(GRAINS * 4);
  for (let i = 0; i < GRAINS; i++) {
    if (!(i % 4096)) yield;
    sites[4 * i] = random() - 0.5;
    sites[4 * i + 1] = random() ** 0.59;
    sites[4 * i + 2] = TAU * random();
    sites[4 * i + 3] = random();
    for (let j = 0; j < 4; j++) scatter[4 * i + j] = random();
  }
  return { pair, map, sites, scatter };
}

const drivers = sceneModel(makeDrivers);

function bell(x: Scalar, scale: number) {
  return exp(x.mul(x).mul(-scale));
}

/** A side view of two open drivers in a shaft of light. Coordinates are
 * in decimetres. The standing wave lives in the gap along the X axis. */
export class TwinsScene implements VizScene {
  static readonly prepare = drivers.prepare;
  readonly name = 'TWINS';
  readonly fogNear = 17;
  readonly fogFar = 91;
  readonly rgbShiftFactor = 0.035;
  readonly group = new THREE.Group();
  private readonly model = drivers.get();
  private readonly hit = new Reaction();
  private readonly main = uniform(new THREE.Color());
  private readonly side = uniform(new THREE.Color());
  private readonly hot = uniform(new THREE.Color());
  private readonly stroke = uniform(new THREE.Vector4());
  private readonly air = uniform(new THREE.Vector4());
  private readonly energy = uniform(new THREE.Vector4());
  private readonly fade = uniform(1);
  private readonly tint = new THREE.BufferAttribute(new Float32Array(12), 3);
  private readonly back: THREE.Material;
  private readonly body: THREE.Material;
  private last = -Infinity;
  private average = 0;
  private lastBass = 0;
  private dropAt = -Infinity;
  private triggers = 0;

  constructor() {
    const room = screenPlate('TWINS scattering behind the suspension', () => this.room(), 10);
    room.geometry.setAttribute('color', this.tint.setUsage(THREE.DynamicDrawUsage));
    this.back = room.material as THREE.Material;
    const pair = this.cones();
    this.body = pair.material;
    this.back.blending = this.body.blending = THREE.NoBlending;
    this.group.add(room, pair, this.cloud());
  }

  private room() {
    const ray = screenRay();
    const p = cameraPosition.div(SCALE);
    const uv = p.xy.sub(ray.xy.mul(p.z.add(0.69).div(ray.z))).toVar();
    const axis = uv.x.sub(uv.y.mul(0.18)).add(0.03).toVar();
    const cone = bell(axis, 7.7).mul(smoothstep(-0.61, 0.94, uv.y)).toVar();
    const veil = texture(this.model.map, uv.mul(0.009).add(this.air.x.mul(vec2(-0.0008, 0.00042)))).r;
    const fog = cone.mul(veil.mul(0.21).add(0.88)).mul(this.energy.x);
    const overhead = bell(axis.sub(0.03), 20).mul(smoothstep(0.17, 1.25, uv.y));
    const bounce = bell(uv.y.add(0.21), 7).mul(bell(uv.x.add(0.18), 6));
    const rgb = this.main.mul(fog.mul(0.164).add(bounce.mul(this.energy.z).mul(0.11)))
      .add(this.hot.mul(overhead.mul(0.117))).add(this.side.mul(bounce.mul(0.022)));
    const fill = varying(attribute<'vec3'>('color', 'vec3'));
    return vec4(rgb.add(fill.mul(bounce).mul(0.014)), this.fade);
  }

  private cones() {
    const material = new THREE.MeshBasicNodeMaterial({
      fog: false, side: THREE.DoubleSide, transparent: true, forceSinglePass: true, depthWrite: true,
    });
    material.name = 'TWINS moving coil, pulp, silk and cast alloy';
    const position = varyingProperty('vec3', 'twinsPoint');
    const normal = varyingProperty('vec3', 'twinsNormal');
    const film = varyingProperty('vec3', 'twinsFilm');
    const coat = varyingProperty('vec4', 'twinsCoat');
    material.vertexNode = Fn(() => {
      const joint = attribute<'vec4'>('lathe', 'vec4');
      const p = positionGeometry.add(vec3(joint.z.mul(this.stroke.x), 0, 0)).toVar();
      const n = attribute<'vec3'>('normal', 'vec3');
      position.assign(p);
      normal.assign(n);
      film.assign(vec3(joint.xy, joint.w));
      coat.assign(attribute<'vec4'>('finish', 'vec4'));
      return cameraProjectionMatrix.mul(cameraViewMatrix.mul(vec4(p.mul(SCALE), 1)));
    })();
    material.fragmentNode = Fn(() => {
      const p = position;
      const view = normalize(cameraPosition.div(SCALE).sub(p)).toVar();
      const paper = oneMinus(smoothstep(21, 47, coat.z)).toVar();
      const grit = texture(this.model.map, film.xy).toVar();
      const clumps = texture(this.model.map, film.xy.mul(vec2(0.42, 0.29))).toVar();
      const weave = cos(film.x.mul(2023)).mul(sin(film.y.mul(1853)))
        .mul(oneMinus(smoothstep(0.0004, 0.0021, length(fwidth(film.xy))))).mul(paper);
      const relief = vec3(grit.rg, clumps.r).sub(0.5).mul(mix(0.037, 0.26, paper));
      const n = normalize(normal.add(relief)).toVar();
      const facing = abs(dot(n, view)).toVar();
      const r = reflect(view.negate(), n).toVar();
      const key = normalize(vec3(0.16, 1.06, -0.66).sub(p)).toVar();
      const rim = normalize(vec3(-0.17, -0.29, 0.97).sub(p)).toVar();
      const strip = normalize(vec3(0.15, 0.76, 1.61).sub(p)).toVar();
      const rear = smoothstep(0.51, 0.76, abs(p.x));
      const open = smoothstep(0.23, 0.59, p.y.add(p.z.mul(-0.38)));
      const visible = film.z.mul(oneMinus(rear.mul(oneMinus(open)).mul(0.87))).toVar();
      const graze = oneMinus(facing).pow(3).toVar();
      const matte = dot(n, key).mul(0.86).add(0.14).max(0).mul(visible).mul(this.energy.x).toVar();
      const room = dot(rim, n).max(0).mul(0.24).mul(film.z);
      const back = exp(dot(r, key).sub(1).mul(coat.z.mul(0.62))).mul(visible);
      const reflection = exp(dot(r, rim).sub(1).mul(coat.z)).mul(film.z);
      const scrape = exp(dot(r, normalize(vec3(0.91, 0.31, 0.44))).abs().sub(1).mul(coat.z.mul(1.8)));
      const sheen = coat.y.mul(graze.mul(0.8).add(0.48)).toVar();
      const fibre = grit.b.sub(0.18).mul(paper.mul(1.16).add(0.27)).add(1)
        .add(clumps.r.sub(0.5).mul(0.29)).add(weave.mul(0.27)).toVar();
      const color = mix(this.main, this.side, coat.w).toVar();
      const flash = back.mul(sheen).mul(this.energy.x).add(grit.w.mul(matte).mul(0.36));
      const bounced = bell(p.y, 12).mul(oneMinus(smoothstep(0.43, 0.55, abs(p.x))));
      const cover = smoothstep(0.53, 0.81, abs(p.x)).mul(oneMinus(smoothstep(0.34, 0.55, p.z)));
      const window = dot(n, strip).max(0).mul(1.2).mul(film.z).mul(oneMinus(cover.mul(0.72)));
      const radius = length(p.yz).toVar();
      const belowRoll = oneMinus(smoothstep(0.294, 0.439, radius)).mul(0.84).add(0.16);
      const cap = oneMinus(smoothstep(0.135, 0.18, radius)).mul(paper);
      const hood = smoothstep(-0.072, 0.16, p.y.sub(p.z.mul(0.36))).toVar();
      const shade = mix(1, belowRoll, paper).mul(oneMinus(cap.mul(oneMinus(hood)).mul(0.62)));
      const pool = smoothstep(0.09, 0.38, abs(n.x)).mul(bell(p.y, 15)).mul(film.z)
        .mul(oneMinus(rear)).mul(this.energy.y.mul(0.15).add(0.36)).toVar();
      const base = color.mul(coat.x).mul(matte.mul(1.45).add(room).add(pool).add(window)
        .add(bounced.mul(this.energy.z).mul(0.27)).add(0.042))
        .mul(fibre).mul(shade);
      const glints = mix(this.hot, color, 0.54).mul(flash)
        .add(this.side.mul(reflection.mul(0.55).add(scrape.mul(0.23))).mul(sheen))
        .add(this.hot.mul(graze.mul(matte).mul(paper).mul(0.18)));
      // The long studio reflection follows the rounded edges. The dome
      // catches an additional, broad reflection from the lit powder itself.
      const softbox = bell(r.y.sub(0.54), 45).mul(smoothstep(-0.17, 0.72, r.z)).mul(0.87);
      const ribbon = bell(r.x.add(0.31), 119).mul(smoothstep(0.12, 0.86, r.z)).mul(0.55);
      const gasket = smoothstep(39, 47, coat.z).mul(oneMinus(smoothstep(49, 60, coat.z)));
      const line = bell(r.z.sub(0.64), 103).mul(smoothstep(0.16, 0.82, r.y))
        .mul(gasket).mul(1.64);
      const transom = mix(this.hot, this.side, 0.56).mul(softbox.add(ribbon).add(line)).mul(sheen).mul(film.z);
      const wire = smoothstep(0.9, 0.96, coat.w).mul(smoothstep(60, 118, coat.z)).mul(film.z).mul(film.z);
      const edge = smoothstep(183, 204, coat.z).mul(smoothstep(0.597, 0.604, radius));
      const gleam = mix(this.hot, this.side, 0.38)
        .mul(wire.mul(dot(strip, n).max(0).pow(3).mul(0.34).add(0.039))
          .add(edge.mul(bell(r.y.sub(0.45), 237)).mul(0.48)));
      const scattered = mix(this.hot, this.main, 0.68).mul(pool).mul(cap)
        .mul(smoothstep(0.32, 0.95, abs(n.x))).mul(this.energy.y).mul(0.065);
      const fibreLight = mix(this.main, this.hot, 0.55).mul(pool).mul(graze.add(0.13)).mul(paper)
        .mul(0.135).mul(fibre).mul(shade);
      return vec4(ceiling(base.add(glints).add(transom)
        .add(fibreLight).add(gleam).add(scattered.mul(fibre)), 0.68), this.fade);
    })();
    const mesh = new THREE.Mesh(this.model.pair, material);
    mesh.renderOrder = 11;
    mesh.frustumCulled = false;
    return mesh;
  }

  private cloud() {
    const geometry = new THREE.InstancedBufferGeometry();
    const square = new THREE.PlaneGeometry(2, 2);
    geometry.setIndex(square.index);
    geometry.setAttribute('position', square.getAttribute('position'));
    geometry.setAttribute('site', new THREE.InstancedBufferAttribute(this.model.sites, 4));
    geometry.setAttribute('flow', new THREE.InstancedBufferAttribute(this.model.scatter, 4));
    geometry.instanceCount = GRAINS;
    const material = new THREE.MeshBasicNodeMaterial({
      fog: false, transparent: true, depthTest: true, depthWrite: false, blending: THREE.AdditiveBlending,
    });
    material.name = 'TWINS grains suspended in a longitudinal pressure wave';
    const spot = varyingProperty('vec2', 'twinsGrain');
    const radiance = varyingProperty('vec3', 'twinsLight');
    material.vertexNode = Fn(() => {
      const site = attribute<'vec4'>('site', 'vec4'), flow = attribute<'vec4'>('flow', 'vec4');
      const t = this.air.x, modes = this.stroke.y;
      const radius = site.y;
      const who = flow.w.mul(TAU);
      const fine = smoothstep(0.77, 1, flow.z).toVar();
      const azimuth = site.z.add(t.mul(flow.x.mul(0.39).add(0.11))).add(this.air.z.mul(0.68)).toVar();
      const orbit = cos(azimuth).toVar(), arc = sin(azimuth).toVar();
      const wander = sin(who.add(t.mul(0.94))).toVar();

      // An inverse density map. The derivative is close to zero at each
      // pressure node. A continuous coordinate carries grains through pitch
      // changes, including across the halfway points between two nodes.
      const field = site.x.add(wander.mul(0.008)).mul(modes).toVar();
      const phase = field.mul(TAU).toVar();
      const focused = field.sub(sin(phase).mul(0.207)).add(sin(phase.mul(2)).mul(0.027)).div(modes);
      const shear = sin(site.x.mul(13).add(azimuth).add(t.mul(1.7))).mul(radius);
      const curl = sin(site.x.mul(19).add(arc.mul(3.5)).sub(t.mul(1.3))).toVar();
      const drift = site.w.sub(0.5).mul(radius.mul(0.021).add(0.006).add(fine.mul(0.126))).toVar();
      const wave = this.stroke.w.mul(4.4).sub(site.x).sub(0.61);
      const ripple = bell(wave, 8).mul(this.stroke.z).toVar();
      const squeeze = this.stroke.x.mul(-2.12).add(0.789);
      const bow = radius.mul(radius).sub(0.24).mul(site.x.mul(-0.093).add(curl.mul(0.018)));
      const held = focused.mul(squeeze).add(shear.mul(0.018)).add(drift).add(bow)
        .add(curl.mul(ripple.mul(0.041))).toVar();

      // A radial pressure front, followed by a slower fall. Launch velocity,
      // drag and the return time differ between grains. No random per-frame state.
      const age = this.air.y;
      const a = age.sub(radius.mul(0.048)).sub(flow.x.mul(0.042)).max(0).toVar();
      const lift = smoothstep(0, 0.21, a);
      const settle = oneMinus(smoothstep(0.82, 1.85, a.add(flow.z.mul(0.35))));
      const blast = oneMinus(exp(a.mul(-5.7))).mul(settle).toVar();
      const front = sin(azimuth.mul(4).add(site.x.mul(11)).sub(t.mul(1.29))).mul(0.082);
      const thrust = flow.y.mul(flow.y).mul(0.46).add(0.22).add(front).toVar();
      const flight = thrust.mul(blast).toVar();
      const loose = blast.mul(flow.w.mul(0.48).add(0.28));
      const travel = held.add(site.x.mul(0.73).add(flow.x.sub(0.5).mul(0.21)).sub(held).mul(loose))
        .add(wander.mul(flight).mul(0.12)).add(orbit.mul(flight).mul(0.16)).toVar();
      const limit = this.stroke.x.negate().add(0.386).add(radius.mul(radius).mul(0.037));
      const contact = smoothstep(0.83, 1, abs(travel).div(limit));
      const x = travel.mul(oneMinus(contact.mul(0.079))).toVar();
      const edge = oneMinus(smoothstep(0.22, 0.43, abs(x)).mul(0.28));
      const scatter = this.air.w.mul(fine);
      const r = radius.mul(edge).mul(curl.mul(0.026).add(0.342).add(this.stroke.x.mul(0.89)))
        .add(scatter.mul(0.12)).add(wander.mul(0.012)).add(flight.mul(0.79)).toVar();
      const gravity = a.mul(a).mul(lift).mul(settle).mul(flow.y.mul(0.19).add(0.093));
      const y = arc.mul(r).add(wander.mul(0.018)).add(flight.mul(0.16)).sub(gravity)
        .add(ripple.mul(0.071)).add(fine.mul(this.air.w).mul(0.067)).toVar();
      const z = orbit.mul(r.mul(0.36).add(flight.mul(0.53))).add(fine.mul(site.w.sub(0.5)).mul(0.69)).toVar();
      const point = vec3(x, y, z);
      const view = cameraViewMatrix.mul(vec4(point.mul(SCALE), 1)).toVar();
      const pixel = abs(view.z).mul(2 * Math.tan(FOV * Math.PI / 360) / SCALE).div(viewportSize.y).toVar();
      const size = flow.z.mul(flow.z).mul(0.00107).add(0.00108).toVar();
      const blur = smoothstep(0.07, 0.51, abs(z)).mul(0.0046).toVar();
      const squareRadius = size.mul(size).add(pixel.mul(pixel).mul(1.82)).add(blur.mul(blur)).toVar();
      // Project the two fast motions onto the sensor. The shutter is
      // measured in seconds, independent of the display refresh rate.
      const spread = thrust.mul(exp(a.mul(-5.7))).mul(5.7).mul(settle)
        .mul(smoothstep(0, 0.016, a)).toVar();
      const vx = focused.mul(-2.12).mul(this.energy.w).mul(oneMinus(loose))
        .add(orbit.mul(0.16).add(wander.mul(0.12)).mul(spread));
      const vy = arc.mul(radius).mul(edge).mul(0.89).mul(this.energy.w)
        .add(arc.mul(0.79).add(0.16).mul(spread));
      const velocity = cameraViewMatrix.mul(vec4(vx, vy, orbit.mul(spread).mul(0.81), 0)).toVar();
      const streak = velocity.xy.sub(view.xy.mul(velocity.z.div(view.z))).mul(0.00215).toVar();
      const minor = sqrt(squareRadius).toVar();
      const major = sqrt(squareRadius.add(dot(streak, streak))).toVar();
      const area = size.mul(size).div(minor.mul(major)).toVar();
      const illumination = bell(x.sub(y.mul(0.22)), 6.8).mul(smoothstep(-0.53, 0.46, y).mul(0.71).add(0.43));
      const pearl = smoothstep(0.94, 1, sin(site.z.mul(11).add(who).add(t.mul(1.84)))).mul(flow.z);
      const nodes = cos(phase).mul(0.5).add(0.5).toVar();
      const tail = oneMinus(smoothstep(0.79, 1.065, abs(travel).div(limit)));
      const shaping = oneMinus(oneMinus(nodes).mul(0.65).mul(this.air.z).mul(oneMinus(blast)));
      const slit = bell(y.add(x.mul(0.41)).sub(0.051), 24).toVar();
      const wake = bell(y.add(x.mul(x).mul(1.39)).add(0.27), 63).mul(blast).mul(1.47);
      const backscatter = oneMinus(blast.mul(0.87).mul(bell(y, 28)).mul(bell(x, 11))).add(wake)
        .mul(shaping).mul(tail).mul(nodes.mul(0.91).add(0.57)).mul(slit.mul(0.33).add(0.79));
      const ev = area.mul(illumination).mul(this.energy.y).mul(0.79).mul(backscatter)
        .mul(flow.y.mul(0.77).add(0.34)).mul(scatter.mul(0.51).add(1)).toVar();
      const grain = mix(this.main, this.side, smoothstep(-0.03, 0.49, x.sub(y.mul(0.45))).mul(0.84));
      const spark = smoothstep(0.86, 0.972, flow.x).mul(slit.mul(0.94).add(0.49));
      radiance.assign(grain.mul(1.37).add(this.hot.mul(pearl.mul(2.45).add(0.23).add(spark))).mul(ev));
      spot.assign(positionGeometry.xy);
      // Stretch along the streak without normalising a zero direction.
      const offset = spot.mul(minor).add(streak.mul(dot(spot, streak).div(major.add(minor))));
      return cameraProjectionMatrix.mul(vec4(view.xy.add(offset.mul(SCALE)), view.z, 1));
    })();
    const body = oneMinus(dot(spot, spot)).max(0);
    material.fragmentNode = vec4(radiance.mul(body.mul(body).mul(body)), this.fade);
    const mesh = new THREE.Mesh(geometry, material);
    mesh.frustumCulled = false;
    mesh.renderOrder = 12;
    return mesh;
  }

  update(frame: VizFrame, time: number, colors: SceneColors, fade: number) {
    const hit = this.hit;
    hit.update(frame, time);
    const dt = time - this.last;
    // A low-pass response in seconds keeps the nodes legible on fast kicks.
    if (dt < 0 || dt > 0.105 || dt > frame.dt * 2 + 0.001) {
      this.average = frame.bass;
      this.dropAt = -Infinity;
    } else if (dt > 0) {
      const alpha = -Math.expm1(-dt / 0.22);
      this.average += ((frame.bass + this.lastBass) * 0.5 - this.average) * alpha;
    }
    this.last = time;
    this.lastBass = frame.bass;
    if (this.triggers !== hit.dropCount) {
      this.triggers = hit.dropCount;
      if (time - hit.dropAge - this.dropAt >= 2) this.dropAt = time - hit.dropAge;
    }
    const age = Math.min(2, time - this.dropAt);
    const shock = ease(0, 0.089, age) * (1 - ease(0.35, 2, age));
    const kick = envelope(hit.kickAge);
    const stroke = piston(hit.kickAge, kick)
      + 0.012 * frame.sub * Math.sin(time * 18) + 0.017 * shock;
    this.stroke.value.set(stroke, 2.84 + this.average * 5.16,
      Math.exp(-hit.snareAge * 2.2), Math.min(1, hit.snareAge));
    this.air.value.set(time, age, shock, frame.high);
    this.energy.value.set(0.7 + 0.34 * frame.level + 0.17 * shock,
      1.13 + 0.43 * frame.level + 0.07 * kick + 0.28 * shock - 0.66 * shock * (1 - ease(0.16, 0.5, age)),
      shock + kick, (piston(hit.kickAge + 0.001) - piston(hit.kickAge - 0.001)) * 500);
    this.fade.value = fade;
    this.body.blending = this.back.blending = fade < 1 ? THREE.NormalBlending : THREE.NoBlending;
    level(this.main.value.copy(colors.main), 0.52);
    level(companion(this.side.value, colors.main), 0.49);
    this.hot.value.copy(colors.hot).lerp(WHITE, 0.88);
    for (let i = 0; i < 4; i++) {
      const c = i % 2 ? this.main.value : this.side.value;
      const e = i > 1 ? this.energy.value.y : this.energy.value.x;
      this.tint.setXYZ(i, e * c.r, e * c.g, e * c.b);
    }
    this.tint.needsUpdate = true;
  }

  cameraPose(_frame: VizFrame, time: number, pose: CameraPose) {
    pose.position.set(0.083 * Math.sin(time * 0.327) + 0.119, 0.081 + 0.064 * Math.sin(time * 0.27),
      1.691 + 0.059 * Math.sin(time * 0.201) - 0.066 * this.air.value.z).multiplyScalar(SCALE);
    pose.target.set(0.031 + 0.014 * Math.sin(time * 0.51), 0.019, 0).multiplyScalar(SCALE);
    pose.fov = FOV;
    pose.roll = -0.154 + 0.033 * Math.sin(time * 0.26);
  }
}
