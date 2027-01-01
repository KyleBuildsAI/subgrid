import * as THREE from 'three/webgpu';
import {
  abs, attribute, cameraPosition, cameraProjectionMatrix, cameraViewMatrix, cos,
  dot, exp, float, Fn, fract, fwidth, length, mix, normalize, oneMinus, positionGeometry, reflect, sin,
  smoothstep, texture, uniform, varying, varyingProperty, vec2, vec3, vec4, viewportSize,
} from 'three/tsl';
import { SPECTRUM_BANDS, type VizFrame } from '../frame';
import { sceneModel } from '../scene-model';
import { smoothstep as ease, type CameraPose, type SceneColors, type VizScene } from '../scene-types';
import { Reaction } from './reaction';
import { ceiling, companion, level, screenPlate, screenRay, type Scalar } from './screen';

// Metres. Flow along +Z. A two-second free fall has a height of 19.62 m.
const HEIGHT = 19.62;
const LEFT = -18;
const WIDTH = 52;
const ROWS = 128;
const RATE = 60;
const DROPS = 16500;
const TAU = Math.PI * 2;
const WHITE = new THREE.Color(1, 1, 1);
const LIGHT = new THREE.Vector3(0.79, 0.465, -0.68).normalize();
const moon = vec3(LIGHT.x, LIGHT.y, LIGHT.z);

function bell(x: Scalar, scale: number) {
  return exp(x.mul(x).mul(-scale));
}

function bump(x: number, centre: number, radius: number) {
  return Math.exp(-(((x - centre) / radius) ** 2));
}

// The ledge bends back around two scalloped recesses. Deep gaps between
// streams are caused by teeth of stone sticking up through the riverbed.
function rim(x: number) {
  return 1.55 * Math.sin(0.196 * x + 0.4) - 2.8 * bump(x, 5, 6)
    + 0.42 * Math.sin(x * 0.87 + 1.9) + 0.19 * Math.sin(x * 2.11);
}

function divide(x: number) {
  return 1.6 * bump(x, -18, 2.8) + 1.21 * bump(x, -8.3, 1.38)
    + 0.87 * bump(x, -5.8, 0.48) + 1.2 * bump(x, 4.8, 1.91)
    + 1.44 * bump(x, 16.9, 2.4) + 0.8 * bump(x, 22.4, 0.64)
    + 1.55 * bump(x, 34, 3.97);
}

function lip(x: number) {
  return HEIGHT + 0.21 * Math.sin(x * 0.64) + 0.085 * Math.sin(x * 2.43)
    + 0.032 * Math.sin(x * 9.64);
}

function* makeRavine() {
  let seed = 0xb311e;
  const rand = () => ((seed = Math.imul(seed, 1664525) + 1013904223 >>> 0) / 4294967296);
  // A continuous periodic field for spray, strata and turbulent advection.
  // The coarse, fine and uncorrelated components filter separately.
  const size = 512;
  const source = new Float32Array(size * size);
  for (let i = 0; i < source.length; i++) {
    if (i % 16384 === 0) yield;
    source[i] = rand() - 0.5;
  }
  function noise(x: number, y: number, mask = 511) {
    const i = Math.floor(x), j = Math.floor(y);
    const l = i & mask, r = (i + 1) & mask;
    const a = (j & mask) * size, b = ((j + 1) & mask) * size;
    const u = ease(0, 1, x - i), v = ease(0, 1, y - j);
    return (source[a + l] * (1 - u) + source[a + r] * u) * (1 - v)
      + (source[b + l] * (1 - u) + source[b + r] * u) * v;
  }

  const cells = new Uint8Array(size * size * 4);
  const encode = (x: number) => Math.min(255, Math.max(0, 128 + 235 * x));
  for (let j = 0; j < size; j++) {
    if (!(j % 4)) yield;
    for (let i = 0; i < size; i++) {
      const k = j * size + i;
      const x = i / size, y = j / size;
      let a = 0, b = 0, gain = 0.69;
      for (let f = 8; f <= 256; f *= 2) {
        a += gain * noise(x * f, y * f, f - 1);
        b += gain * noise(x * f + f * 0.5, y * f + 3.13, f - 1);
        gain *= 0.535;
      }
      cells[k * 4] = encode(a);
      cells[k * 4 + 1] = encode(b);
      cells[k * 4 + 2] = encode(noise(x * 128, y * 128, 127));
      cells[k * 4 + 3] = encode(source[k]);
    }
  }
  const map = new THREE.DataTexture(cells, size, size);
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.generateMipmaps = true;
  map.minFilter = THREE.LinearMipMapLinearFilter;
  map.magFilter = THREE.LinearFilter;
  map.needsUpdate = true;

  const xyz: number[] = [], index: number[] = [];
  const link = (n: number, stride: number) =>
    index.push(n - stride - 1, n - 1, n, n - stride - 1, n, n - stride);

  // A fractured scarp with the same survey as the waterfall. Recess its
  // lower layers and let buttresses break the flow at the drainage divides.
  const across = 434, rows = 91;
  for (let j = 0; j <= rows; j++) {
    if (!(j % 4)) yield;
    for (let i = 0; i <= across; i++) {
      const x = -36 + 104 * i / across, u = j / rows;
      const fin = divide(x);
      const bank = 1 - ease(-24, -16, x) + ease(30, 46, x);
      const y = (lip(x) - 0.38 + fin * 0.81 + bank * 7.6 + 2.5) * u - 2.5;
      const seam = noise(x * 0.64, y * 0.23) + 0.36 * noise(x * 1.89, y * 0.8);
      const shelf = noise(x * 0.19, y * 0.81 + x * 0.071);
      const broken = noise(x * 4.46, y * 3.11);
      const toe = 1 - ease(0, 9, y);
      const wall = 1 - ease(0.62, 1, u);
      const z = rim(x) - 0.24 - 1.15 * wall + 0.52 * fin + 3.7 * bank
        + toe * (1.3 + fin) + (2.4 * seam + 1.4 * shelf) * (0.22 + wall) + 0.25 * broken;
      if (i && j) link(xyz.length / 3, across + 1);
      xyz.push(x + 0.14 * seam, y + 0.31 * shelf + 0.12 * broken, z);
    }
  }

  // Outcrops rise from the river bed. Cut facets from warped, tilted
  // superellipsoids. Each is continuous across the back and closed on top.
  function* rock(x: number, z: number, w: number, h: number, d: number, res: number) {
    const angle = (rand() - 0.5) * 1.8, c = Math.cos(angle), s = Math.sin(angle);
    const lean = (rand() - 0.5) * 0.48, id = rand() * 50;
    const power = (res <= 13 ? 0.61 : 0.38) + 0.49 * rand();
    const shape = (p: number) => Math.sign(p) * Math.abs(p) ** power;
    for (let j = 0; j <= res; j++) {
      if (!(j % 9)) yield;
      const t = (1 - j / res) * 1.87;
      const r = shape(Math.sin(t)), b = shape(Math.cos(t));
      for (let i = 0; i <= 2 * res; i++) {
        const a = i / (2 * res) * TAU;
        const u = shape(Math.cos(a)) * r, v = shape(Math.sin(a)) * r;
        const cutting = 0.37 * noise(id + 2.58 * u + b, 2.5 * v - b)
          + 0.18 * noise(5.7 * u + b * 2.6, id + 6.7 * v + b)
          + 0.069 * noise(id + 18.1 * u + 4 * b, 19.2 * v - b * 2);
        const dx = w * (u * (1 + cutting) + lean * b), dz = d * v * (1 + cutting);
        if (i && j) link(xyz.length / 3, 2 * res + 1);
        xyz.push(x + dx * c - dz * s, h * (b * (1 + cutting) - lean * u * 0.71), z + dz * c + dx * s);
      }
    }
  }
  yield* rock(-17.7, 14.2, 4, 6.2, 3.6, 43);
  yield* rock(-14.8, 16.7, 3.4, 3.33, 2.6, 41);
  yield* rock(-11.7, 19.6, 1.84, 2.67, 2.74, 34);
  yield* rock(-9.3, 18.1, 1.2, 1.29, 1.6, 25);
  yield* rock(5.3, 18, 4.1, 4.23, 3.8, 41);
  yield* rock(1, 18.7, 2.29, 1.55, 2.66, 32);
  yield* rock(8.5, 13.4, 3.65, 2.4, 2.9, 34);
  for (let i = 0; i < 49; i++) {
    const x = -24 + 68 * rand(), z = rim(x) + 1 + rand() * 4;
    const r = 0.46 + rand() * 1.82;
    yield* rock(x, z, r * 1.22, r * (0.18 + 1.14 * divide(x)), r, 13);
  }

  const wall = new THREE.BufferGeometry();
  wall.setAttribute('position', new THREE.Float32BufferAttribute(xyz, 3));
  yield;
  wall.setIndex(index);
  yield;
  // Average the true area normals across each fan. Split the work here
  // as even a one-off normal pass runs on the outgoing scene's thread.
  const normals = new Float32Array(xyz.length);
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  for (let i = 0; i < index.length; i += 3) {
    if (i % 6144 === 0) yield;
    a.fromArray(xyz, index[i] * 3);
    b.fromArray(xyz, index[i + 1] * 3).sub(a);
    c.fromArray(xyz, index[i + 2] * 3).sub(a);
    b.cross(c);
    for (let j = i; j < i + 3; j++) {
      const k = index[j] * 3;
      normals[k] += b.x;
      normals[k + 1] += b.y;
      normals[k + 2] += b.z;
    }
  }
  for (let i = 0; i < normals.length; i += 3) {
    if (i % 24576 === 0) yield;
    a.fromArray(normals, i);
    if (a.lengthSq() < 1e-20) a.set(0, 1, 0);
    a.normalize().toArray(normals, i);
  }
  wall.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  yield;

  xyz.length = index.length = 0;
  const sourceUV: number[] = [];
  const lanes = 458, slices = 78;
  // Index the thin back veil first, then the irregular streams in front.
  for (const front of [0, 1]) {
    for (let j = 0; j <= slices; j++) {
      if (!(j % 5)) yield;
      const age = (j - 3) * 2.06 / (slices - 3);
      for (let i = 0; i <= lanes; i++) {
        const u = i / lanes, x = LEFT + u * WIDTH;
        const groove = 0.52 * noise(0.53 * x, front * 1.7) + 0.3 * noise(2.3 * x, 0.38)
          + 0.17 * noise(7 * x, 6.5);
        const edge = 0.59 - 0.79 * divide(x) + groove;
        if (i && j) link(xyz.length / 3, lanes + 1);
        xyz.push(x, lip(x) - 4.905 * Math.max(0, age) ** 2,
          rim(x) + (front * 0.63 + 1.64 + groove) * age + 0.31 * front);
        sourceUV.push(u, age, edge, front);
      }
    }
  }
  const curtain = new THREE.BufferGeometry();
  curtain.setAttribute('position', new THREE.Float32BufferAttribute(xyz, 3));
  curtain.setAttribute('run', new THREE.Float32BufferAttribute(sourceUV, 4));
  curtain.setIndex(index);
  yield;

  const spray = new Float32Array(DROPS * 4), motion = new Float32Array(DROPS * 4);
  for (let i = 0; i < DROPS; i++) {
    if (!(i % 2048)) yield;
    const x = LEFT + WIDTH * rand();
    spray.set([x, lip(x), rim(x), divide(x)], i * 4);
    motion.set([rand(), rand(), rand(), rand()], i * 4);
  }
  // R and G store the coverage of the two wooded banks. Keep the sky
  // between boughs and filter the coverage as the camera moves.
  const cols = 2048, lines = 256;
  const horizon = new Uint8Array(cols * lines * 2);
  for (let layer = 0; layer <= 1; layer++) {
    const slope = (i: number) => (0.063 + 0.024 * layer + 0.046 * noise(i / 334, layer + 0.47)
      + 0.018 * noise(i / 94.5, layer * 1.3) + 0.007 * noise(i / 15.5, 1.32)) * lines / 0.18;
    function stroke(x: number, low: number, high: number) {
      const u = Math.round(x);
      if (u < 0 || u >= cols) return;
      const last = Math.min(lines - 1, Math.round(high));
      for (let y = Math.max(0, Math.round(low)); y <= last; y++) horizon[2 * (u + y * cols) + layer] = 255;
    }
    for (let i = 0; i < cols; i++) {
      if (!(i % 256)) yield;
      stroke(i, 0, slope(i));
    }
    for (let j = 0; j < 308; j++) {
      if (!(j % 20)) yield;
      const x = rand() * cols, h = 15 + rand() ** 2 * (41 - layer * 9);
      const ground = slope(x) - 3, lean = (rand() - 0.5) * 0.093;
      const spread = h * (0.18 + 0.16 * rand());
      for (let y = 0; y < h; y++) {
        const trunk = x + lean * y;
        stroke(trunk, ground + y, ground + y + 1);
        if (y < h * 0.65) stroke(trunk + 1, ground + y, ground + y + 1);
      }
      for (let side = -1; side <= 1; side += 2) {
        for (let t = 0.04; t < 1; t += 0.045 + rand() * 0.067) {
          const y = h * (1 - t), reach = (t ** 0.75) * spread * (0.57 + rand() * 0.67);
          const droop = 0.23 + rand() * 0.32;
          for (let k = 0; k < reach; k++) {
            const height = ground + y - droop * k + 1.7 * rand();
            stroke(x + lean * y + k * side, height - (1 + rand() * 4.1), height);
          }
        }
      }
    }
  }
  const ridge = new THREE.DataTexture(horizon, cols, lines, THREE.RGFormat);
  ridge.minFilter = THREE.LinearMipMapLinearFilter;
  ridge.magFilter = THREE.LinearFilter;
  ridge.generateMipmaps = true;
  ridge.needsUpdate = true;
  return { map, wall, curtain, spray, motion, ridge };
}

const ravine = sceneModel(makeRavine);

/** A moonlit river cut into broken rock, seen from just above its plunge pool. */
export class WaterfallScene implements VizScene {
  static readonly prepare = ravine.prepare;
  readonly name = 'WATERFALL';
  readonly fogNear = 23;
  readonly fogFar = 105;
  readonly rgbShiftFactor = 0.058;
  readonly group = new THREE.Group();
  private readonly model = ravine.get();
  private readonly hit = new Reaction();
  private readonly main = uniform(new THREE.Color());
  private readonly side = uniform(new THREE.Color());
  private readonly hot = uniform(new THREE.Color());
  private readonly clock = uniform(new THREE.Vector4());
  private readonly flood = uniform(new THREE.Vector4());
  private readonly sound = uniform(new THREE.Vector4());
  private readonly fade = uniform(1);
  private readonly tint = new THREE.BufferAttribute(new Float32Array(12), 3);

  // One row per 1/60 s. Red holds the unmodified spectrum. Green carries
  // the kick packet. Sampling through the wrap is bilinear in space and time.
  private readonly rows = new Uint8Array(ROWS * SPECTRUM_BANDS * 2);
  private readonly record = new THREE.DataTexture(this.rows, SPECTRUM_BANDS, ROWS, THREE.RGFormat);
  private readonly previous = new Float32Array(SPECTRUM_BANDS);
  private last = -Infinity;
  private tick = 0;
  private dropAt = -Infinity;
  private observed = 0;
  private readonly solid: THREE.Material[];

  constructor() {
    this.record.wrapT = THREE.RepeatWrapping;
    this.record.magFilter = this.record.minFilter = THREE.LinearFilter;
    this.record.needsUpdate = true;
    // Shade the distant sky only through the gaps left by opaque stone and water.
    const sky = screenPlate('WATERFALL cloud, moon and distant rim', () => this.sky(), 12.5);
    const background = sky.material as THREE.MeshBasicNodeMaterial;
    background.depthTest = true;
    background.vertexNode = vec4(positionGeometry.xy, 0.99996, 1);
    sky.geometry.setAttribute('color', this.tint.setUsage(THREE.DynamicDrawUsage));
    const rock = this.stone(), pool = this.pool();
    this.solid = [background, rock.material, pool.material];
    for (const material of this.solid) material.blending = THREE.NoBlending;
    this.group.add(sky, rock, pool, this.fall(), this.spray(), this.mist());
  }

  private history(u: Scalar, age: Scalar) {
    const x = u.clamp(0, 1).mul((SPECTRUM_BANDS - 1) / SPECTRUM_BANDS).add(0.5 / SPECTRUM_BANDS);
    const samples = age.clamp(0, 2).mul(RATE).sub(this.clock.z).max(0);
    return texture(this.record, vec2(x, this.clock.y.sub(samples).add(0.5).div(ROWS)), 0).rg;
  }

  private sky() {
    const ray = normalize(screenRay()).toVar();
    const direction = ray.xy.div(ray.z.negate().max(0.21)).toVar();
    const uv = direction.mul(vec2(0.26, 0.97)).add(this.clock.x.mul(vec2(0.0022, -0.0011)));
    const fog = texture(this.model.map, uv).toVar();
    const waves = texture(this.model.map, uv.mul(3.1).add(fog.rg.mul(0.07))).toVar();
    const veil = smoothstep(0.26, 0.88, fog.r.mul(0.8).add(waves.g.mul(0.35))).toVar();
    const eye = cameraViewMatrix.mul(vec4(ray, 0));
    const source = cameraViewMatrix.mul(vec4(moon, 0));
    const radial = eye.xy.div(eye.z).sub(source.xy.div(source.z)).mul(abs(source.z));
    const radius = length(radial).toVar();
    const close = bell(radius, 47);
    const disc = oneMinus(smoothstep(0.0265, 0.0285, radius)).toVar();
    const craters = texture(this.model.map, ray.xy.mul(7.5)).rg;
    const relief = craters.r.mul(0.44).add(craters.g.mul(0.29)).add(0.49);
    const haze = oneMinus(veil.mul(0.77).add(waves.r.sub(0.5).mul(0.29))).toVar();
    const corona = bell(radius, 3).mul(0.25).add(close.mul(0.32)).mul(haze);
    const scattered = this.main.mul(corona.add(0.019))
      .add(this.side.mul(waves.r.mul(veil).mul(close.mul(0.18).add(0.071))))
      .add(this.hot.mul(close.mul(0.105).mul(haze)));
    const sky = ceiling(scattered, 1.19).add(this.hot.mul(disc.mul(relief).mul(1.46)).mul(haze));
    const ridge = texture(this.model.ridge, vec2(direction.x.sub(0.2).mul(0.37), ray.y.sub(0.175).div(0.18))).rg;
    const far = oneMinus(ridge.g);
    const trees = oneMinus(ridge.r);
    const bounce = varying(attribute<'vec3'>('color', 'vec3'));
    const hills = mix(this.main.mul(0.037).add(bounce.mul(0.058)), sky, far);
    const near = bounce.mul(0.039).add(sky.mul(0.079));
    return vec4(mix(near, hills, trees), this.fade);
  }

  private surface(name: string, geo: THREE.BufferGeometry, order: number, solid = false) {
    const material = new THREE.MeshBasicNodeMaterial({
      transparent: true, depthTest: true, depthWrite: solid, fog: false,
      side: THREE.DoubleSide, forceSinglePass: true,
    });
    material.name = 'WATERFALL ' + name;
    const mesh = new THREE.Mesh(geo, material);
    mesh.frustumCulled = false;
    mesh.renderOrder = order;
    return mesh;
  }

  private stone() {
    const mesh = this.surface('wet rock and eroded shelf', this.model.wall, 11, true);
    mesh.material.fragmentNode = Fn(() => {
      const p = varying(positionGeometry);
      const eye = normalize(cameraPosition.sub(p)).toVar();
      const face = varying(attribute<'vec3'>('normal', 'vec3'));
      const uv = vec2(p.x.add(p.z.mul(0.44)), p.y.add(p.z.mul(0.57))).toVar();
      const ledge = texture(this.model.map, uv.mul(vec2(0.061, 0.21))).toVar();
      const vein = texture(this.model.map, uv.mul(vec2(0.41, 0.51)).add(ledge.rg.mul(0.11))).toVar();
      const chip = texture(this.model.map, vec2(p.z.sub(p.x), p.y.add(p.x.mul(0.6))).mul(0.77)
        .add(vein.rg.mul(0.12))).toVar();
      const grit = vec3(ledge.b, vein.g, chip.r).add(chip.gba.mul(0.56)).sub(0.78).mul(1.24);
      const n = normalize(face.mul(mix(-1, 1, smoothstep(-0.004, 0.004, dot(face, eye)))).add(grit)).toVar();
      const r = reflect(eye.negate(), n).toVar();
      const wet = smoothstep(0.25, 0.69, ledge.r.mul(0.51).add(vein.r.mul(0.57))).toVar();
      const sky = smoothstep(14, 21, p.y.add(p.z.mul(0.71))).toVar();
      const crust = ledge.g.mul(0.68).add(vein.r.mul(0.32)).mul(chip.b.mul(0.55).add(0.74));
      const diffuse = dot(moon, n).max(0).mul(sky).add(n.y.max(0).mul(0.61)).add(0.052);
      const gleam = exp(dot(r, moon).sub(1).mul(54)).mul(sky).mul(wet).mul(0.29);
      const reflected = smoothstep(0.0, 0.42, r.y).mul(oneMinus(smoothstep(0.44, 0.94, r.y)))
        .mul(smoothstep(0.08, 0.62, r.z.negate())).mul(wet).toVar();
      const ripple = sin(p.x.mul(1.4).add(p.z).add(this.clock.x.mul(1.2))).mul(0.28).add(0.73);
      const cut = smoothstep(0.34, 0.77, vein.g.mul(0.41).add(chip.r.mul(0.66)));
      const wash = reflected.mul(ripple).mul(this.sound.x.mul(0.15).add(this.flood.y.mul(0.09)).add(0.19))
        .mul(cut).mul(smoothstep(0.07, 0.63, n.y).mul(0.59).add(0.39));
      const albedo = this.main.mul(crust.mul(diffuse).mul(0.24));
      const cool = bell(r.y.sub(0.25), 19).mul(smoothstep(0.08, 0.84, r.z.negate()))
        .mul(wet).mul(chip.r).mul(smoothstep(6, 16, p.z)).mul(this.flood.z.mul(0.26).add(0.24));
      const color = albedo.add(mix(this.main, this.side, 0.53).mul(wash))
        .add(this.hot.mul(gleam.add(wash.mul(0.18)))).add(mix(this.main, this.hot, 0.32).mul(cool));
      return vec4(color, this.fade);
    })();
    return mesh;
  }

  private pool() {
    const bed = new THREE.PlaneGeometry(142, 44).rotateX(-Math.PI / 2).translate(0, 0, 8);
    const mesh = this.surface('broken reflections in the plunge pool', bed, 12, true);
    mesh.material.fragmentNode = Fn(() => {
      const p = varying(positionGeometry);
      const t = this.clock.x;
      const uv = vec2(p.x.mul(0.137).add(p.z.mul(0.048)), p.z.mul(0.121).sub(t.mul(0.109)));
      const swells = texture(this.model.map, uv).toVar();
      const froth = texture(this.model.map, uv.mul(3.3).add(swells.rg.mul(0.14))
        .add(vec2(0, t.mul(0.31)))).toVar();
      const caps = texture(this.model.map, uv.mul(5.3).add(froth.rg.mul(0.12))
        .add(vec2(t.mul(0.037), t.mul(0.17)))).toVar();
      const d = length(vec2(p.x, p.z.mul(2.51))).toVar();
      const ripple = sin(d.mul(1.65).sub(t.mul(5.2)).add(swells.r.mul(2)));
      const amp = this.sound.y.mul(0.36).add(0.53);
      const n = normalize(vec3(swells.g.add(caps.r).sub(1).mul(0.46),
        1, swells.r.sub(0.5).add(froth.g.sub(0.5).mul(0.67)).add(caps.g.sub(0.5).mul(0.68)).add(ripple.mul(0.082)).mul(amp))).toVar();
      const ray = reflect(normalize(p.sub(cameraPosition)), n).toVar();
      const q = p.add(ray.mul(p.z.div(ray.z.negate().max(0.12)))).toVar();
      const u = q.x.sub(LEFT).div(WIDTH);
      const column = this.history(u, oneMinus(q.y.div(HEIGHT)).max(0).sqrt().mul(2)).x;
      const beam = smoothstep(-0.13, 0.15, ray.y).mul(oneMinus(smoothstep(16, 23, q.y)))
        .mul(column.mul(1.04).add(this.flood.y.mul(0.23)).add(0.33));
      const glint = exp(dot(ray, moon).sub(1).mul(224)).mul(1.3);
      const foam = smoothstep(0.61, 0.84, froth.r.mul(0.59).add(swells.r.mul(0.19)).add(caps.g.mul(0.38)))
        .mul(oneMinus(smoothstep(5, 14, p.z))).mul(this.clock.w.mul(0.54).add(0.45));
      const impact = this.history(p.x.sub(LEFT).div(WIDTH), float(2)).x;
      const edge = swells.r.mul(2.43).add(froth.g.mul(1.64)).add(impact.mul(2.7));
      const shoal = p.z.sub(edge).toVar();
      const shell = cos(shoal.mul(2.81).sub(t.mul(4.6)).add(caps.r.mul(3.17))).mul(0.27);
      const churn = smoothstep(0.31, 0.81, caps.g.add(shell)).mul(bell(shoal.sub(2.31), 0.084));
      const splash = churn.mul(impact.add(this.flood.z.mul(0.42)).add(0.46)).mul(0.35);
      const color = this.main.mul(beam.mul(0.31).add(0.027)).add(this.hot.mul(glint.add(foam.mul(0.39))))
        .add(this.side.mul(foam.mul(0.37))).add(mix(this.hot, this.main, 0.47).mul(splash));
      return vec4(color, this.fade);
    })();
    return mesh;
  }

  private fall() {
    const mesh = this.surface('spectrum carried by two veils of free-falling water', this.model.curtain, 13);
    const run = varyingProperty('vec4', 'fallsStream');
    const site = varyingProperty('vec3', 'fallsSite');
    mesh.material.vertexNode = Fn(() => {
      const channel = attribute<'vec4'>('run', 'vec4');
      run.assign(channel);
      const a = channel.y, front = channel.w;
      const t = a.sub(this.clock.x);
      const turbulence = texture(this.model.map, vec2(channel.x.mul(3.19).add(front.mul(0.32)), t.mul(0.34)), 1).toVar();
      const delay = turbulence.r.sub(0.5).mul(a).mul(0.24);
      const flow = this.history(channel.x, a.add(delay)).toVar();
      const surge = flow.y.mul(0.48).add(this.flood.y.mul(0.83)).add(flow.x.mul(0.38));
      const wave = turbulence.r.sub(0.5).mul(0.36).add(surge).toVar();
      const depth = smoothstep(-0.071, 0.16, a).toVar();
      const dx = turbulence.g.sub(0.5).mul(a.mul(0.36).add(0.11)).mul(depth);
      const dy = wave.mul(oneMinus(smoothstep(0, 0.51, a))).mul(0.68);
      const dz = wave.mul(0.26).mul(depth);
      site.assign(positionGeometry.add(vec3(dx, dy, dz)));
      return cameraProjectionMatrix.mul(cameraViewMatrix.mul(vec4(site, 1)));
    })();
    mesh.material.fragmentNode = Fn(() => {
      const age = run.y, front = run.w;
      const x = run.x.mul(WIDTH).toVar();
      const emitted = age.sub(this.clock.x).toVar();
      const wind = texture(this.model.map, vec2(x.mul(0.047), emitted.mul(0.26).add(front.mul(0.45)))).toVar();
      const uv = vec2(x.mul(0.19).add(wind.g.mul(0.131)).add(front.mul(0.37)),
        emitted.mul(0.57).add(wind.r.mul(0.093))).toVar();
      const swell = texture(this.model.map, uv).toVar();
      const shear = age.max(0).mul(0.008).add(0.007);
      const warp = swell.r.sub(0.5).mul(shear).add(wind.g.sub(0.5).mul(0.011));
      const streakUV = vec2(x.mul(0.47).add(front).add(warp.mul(3.41)), emitted.mul(0.12)).toVar();
      const streak = texture(this.model.map, streakUV).toVar();
      const fine = texture(this.model.map, streakUV.mul(vec2(4.2, 1.44)).add(swell.rg.mul(0.046))).toVar();
      // The fine streamlets need less contrast both at the far end and
      // when the output shrinks to the mixer thumbnail.
      const pixel = fwidth(x).toVar();
      const threads = fine.g.sub(0.5).mul(oneMinus(smoothstep(0.031, 0.106, pixel)));
      // Water caught on the shoulders of a divide leaves at a different
      // speed from the adjacent free channel. Break the cross-stream front.
      const delay = oneMinus(smoothstep(-0.31, 0.29, run.z)).mul(streak.g.sub(0.54)).mul(0.23);
      const slip = wind.r.sub(0.5).mul(0.28).add(swell.g.sub(0.5).mul(0.17)).add(delay)
        .mul(smoothstep(0, 0.69, age)).toVar();
      const flow = this.history(run.x.add(warp.mul(0.37)), age.add(slip)).toVar();
      const crest = oneMinus(smoothstep(0.02, 0.32, age)).toVar();
      const frontAge = this.flood.x.sub(age).sub(slip);
      const flood = smoothstep(-0.085, 0.053, frontAge).mul(this.flood.y)
        .add(bell(frontAge, 38).mul(this.flood.w).mul(0.67)).toVar();
      const vein = bell(site.x.add(site.y.mul(0.09)).add(0.52), 0.079);
      const braid = bell(site.x.sub(7.42).add(wind.r.mul(0.39)), 2.61)
        .add(bell(site.x.sub(11.96), 7.51));
      const feeder = mix(0.73, 1.05, smoothstep(-0.42, 0.23, run.z));
      const mass = run.z.add(braid.mul(0.43)).add(vein.mul(0.14))
        .add(flow.x.mul(feeder)).add(flow.y.mul(0.194)).add(flood.mul(1.21))
        .add(wind.g.sub(0.5).mul(0.61)).toVar();
      const grain = streak.r.sub(0.5).mul(0.86).add(threads.mul(0.68)).add(swell.g.sub(0.5).mul(0.63));
      const body = mass.add(grain).sub(front.mul(0.198)).toVar();
      const water = smoothstep(0.16, 0.94, body).mul(smoothstep(-0.081, 0, age))
        .mul(smoothstep(0, 0.046, run.x)).mul(oneMinus(smoothstep(0.942, 1, run.x))).toVar();
      const shadow = smoothstep(3, 19, site.y.add(site.z.mul(0.62))).mul(0.59).add(0.41);
      const shaft = bell(site.x.sub(site.y.mul(0.86)).add(10.2), 0.0029).mul(0.53).add(0.63);
      // A fall entrains air as the sheets accelerate. The core of an
      // aerated packet breaks into narrower forks all travelling with it.
      const spin = texture(this.model.map, vec2(x.mul(0.141), emitted.mul(0.92))
        .add(wind.rg.mul(0.3))).toVar();
      const eddy = texture(this.model.map, vec2(x.mul(0.39), emitted.mul(1.62))
        .add(spin.rg.mul(0.155)).add(wind.rg.mul(0.29))).toVar();
      const roll = eddy.r.add(spin.r.mul(0.69)).add(swell.g.mul(0.46)).sub(1.092).toVar();
      const lace = smoothstep(-0.31, 0.51, roll.add(threads.mul(0.61)));
      const foam = smoothstep(0.19, 1.27, mass).mul(lace).mul(streak.g.mul(0.84).add(0.61));
      const volume = streak.g.mul(0.35).add(wind.r.mul(0.56)).add(threads.mul(0.43))
        .add(swell.g.mul(0.36)).add(fine.r.mul(0.42)).sub(0.22).max(0).toVar();
      const brightness = flow.x.mul(0.96).add(flow.y.mul(0.18)).add(0.66).add(vein.mul(0.31)).add(flood.mul(0.15))
        .mul(front.mul(0.37).add(0.76)).mul(shadow).mul(shaft).toVar();
      const lit = volume.mul(brightness).toVar();
      const tip = crest.mul(streak.b.mul(0.58).add(0.43));
      const tint = mix(this.side, this.main, smoothstep(-0.15, 0.86, lit.add(front.mul(0.31))).mul(0.62).add(0.37));
      const base = tint.mul(lit.mul(0.51).add(0.04)).add(this.hot.mul(lit.mul(0.073)));
      const sparkle = smoothstep(0.73, 1.06, streak.b.mul(0.49).add(swell.b.mul(0.57)))
        .mul(tip.add(0.23)).mul(brightness);
      const backLight = mix(this.main, this.hot, 0.57);
      const broken = tip.mul(flow.y.mul(0.35).add(0.164)).mul(spin.r.mul(1.18).add(0.31));
      const impact = oneMinus(smoothstep(-0.67, 2.07, site.y.sub(wind.g.mul(1.19))));
      const whiteWater = foam.mul(brightness).mul(0.43).add(broken).add(impact.mul(eddy.r).mul(0.81));
      const scattered = base.add(backLight.mul(whiteWater)).toVar();
      const y = dot(scattered, vec3(0.2126, 0.7152, 0.0722));
      const split = smoothstep(0.59, 1.76, age);
      const wisps = streak.g.add(threads.mul(0.81)).add(swell.r.mul(0.25))
        .add(eddy.g.sub(0.49).mul(split).mul(0.52));
      const plume = smoothstep(0.741, 1.29, wisps).mul(lace).mul(brightness).mul(0.379);
      const bright = plume.add(sparkle.mul(0.84)).add(broken.mul(0.54));
      // Light from inside the flow rolls off before the glints are added.
      const rgb = scattered.div(y.mul(3.21).add(0.57)).add(backLight.mul(bright));
      return vec4(rgb, water.mul(this.fade));
    })();
    return mesh;
  }

  private spray() {
    const geo = new THREE.InstancedBufferGeometry(), tile = new THREE.PlaneGeometry(2, 2);
    geo.setIndex(tile.index);
    geo.setAttribute('position', tile.getAttribute('position'));
    geo.setAttribute('launch', new THREE.InstancedBufferAttribute(this.model.spray, 4));
    geo.setAttribute('motion', new THREE.InstancedBufferAttribute(this.model.motion, 4));
    geo.instanceCount = DROPS;
    const mesh = this.surface('detached drops and rebound', geo, 14);
    mesh.material.blending = THREE.AdditiveBlending;
    const point = varyingProperty('vec2', 'fallsPoint');
    const color = varyingProperty('vec3', 'fallsColor');
    mesh.material.vertexNode = Fn(() => {
      const p = attribute<'vec4'>('launch', 'vec4'), motion = attribute<'vec4'>('motion', 'vec4');
      const rebound = smoothstep(0.69, 0.7, motion.w);
      const t = this.clock.x;
      const age = fract(t.mul(0.4).add(motion.x)).mul(2.5).toVar();
      const u = p.x.sub(LEFT).div(WIDTH);
      const gush = this.history(u, age).toVar();
      const vx = motion.z.sub(0.5).mul(2.9), vz = motion.y.mul(3.1).add(1.86);
      const lift = gush.y.mul(0.36).add(gush.x.mul(0.24)).add(this.flood.y.mul(0.51));
      const start = p.y.add(lift).mul(oneMinus(rebound));
      const jet = motion.y.mul(3.25).add(2.63).add(gush.x.mul(1.57));
      const vy = motion.z.mul(2.1).add(rebound.mul(jet)).sub(0.43).toVar();
      const launch = vec3(p.x, start, p.z.add(rebound.mul(4.5)).add(0.37));
      const ball = launch.add(vec3(vx, vy.sub(age.mul(4.905)), vz).mul(age)).toVar();
      const view = cameraViewMatrix.mul(vec4(ball, 1)).toVar();
      const pixel = abs(view.z).mul(0.8039).div(viewportSize.y);
      const radius = motion.y.mul(motion.y).mul(0.029).add(0.011);
      const size = radius.mul(radius).add(pixel.mul(pixel).mul(1.58)).toVar();
      const velocity = cameraViewMatrix.mul(vec4(vx, vy.sub(age.mul(9.81)), vz, 0)).toVar();
      const trail = velocity.xy.sub(view.xy.mul(velocity.z.div(view.z))).mul(0.0087).toVar();
      const minor = size.sqrt().toVar(), major = size.add(dot(trail, trail)).sqrt().toVar();
      const coverage = radius.mul(radius).div(minor.mul(major));
      const glitter = smoothstep(0.42, 0.96, cos(t.mul(7.4).add(motion.z.mul(153))));
      const flash = this.sound.z.mul(1.32).add(this.sound.w.mul(rebound).mul(2.21));
      const flux = gush.x.add(gush.y.mul(0.53)).add(this.flood.z.mul(0.87)).add(0.29);
      const gate = smoothstep(0, 0.064, age).mul(oneMinus(smoothstep(2.29, 2.5, age)))
        .mul(oneMinus(smoothstep(0.28, 1.38, p.w))).mul(smoothstep(0, 0.39, ball.y));
      color.assign(mix(this.main, this.hot, motion.w).mul(coverage).mul(glitter.add(0.23))
        .mul(flash.add(0.56)).mul(flux).mul(gate).mul(2.55));
      point.assign(positionGeometry.xy);
      const offset = point.mul(minor).add(trail.mul(dot(point, trail).div(major.add(minor))));
      return cameraProjectionMatrix.mul(vec4(view.xy.add(offset), view.z, 1));
    })();
    const disc = oneMinus(dot(point, point)).max(0);
    mesh.material.fragmentNode = vec4(color.mul(disc).mul(disc), this.fade);
    return mesh;
  }

  private mist() {
    const plane = new THREE.PlaneGeometry(84, 16).translate(5, 6, 9.3);
    const mesh = this.surface('backlit eddies of spindrift', plane, 15);
    mesh.material.fragmentNode = Fn(() => {
      const p = varying(positionGeometry), t = this.clock.x;
      const x = p.x.add(4), y = p.y;
      const fog = this.flood.z;
      const wind = vec2(x.sub(t.mul(0.79)).mul(0.045), y.sub(t.mul(0.83)).mul(0.074));
      const puff = texture(this.model.map, wind).toVar();
      const wisps = texture(this.model.map, wind.mul(2.37).add(puff.rg.mul(0.14))
        .add(vec2(t.mul(0.073), 0))).toVar();
      const curl = texture(this.model.map, wind.mul(5.7).add(wisps.rg.mul(0.23))).toVar();
      const cloud = puff.g.mul(0.54).add(wisps.r.mul(0.39)).add(curl.r.mul(0.23)).toVar();
      const billow = cloud.sub(0.5).mul(4.7).add(this.clock.w.mul(wisps.g).mul(1.53));
      const depth = oneMinus(smoothstep(0, 5.7, y.sub(billow).sub(fog.mul(3.99))))
        .mul(smoothstep(-0.4, 0.49, y)).mul(smoothstep(0.01, 0.89, cloud));
      const atomized = texture(this.model.map, wind.mul(vec2(1.4, 1.19)).add(vec2(t.mul(-0.053), 0))).toVar();
      const core = bell(y.sub(atomized.r.mul(1.6)).sub(fog.mul(1.81)), 0.19)
        .mul(smoothstep(0.06, 0.87, atomized.g)).mul(smoothstep(-0.5, 0.48, y));
      const shaft = bell(x.sub(y.mul(1.07)).sub(1.8), 0.016).mul(1.31).add(0.19);
      const light = mix(this.main, this.hot, 0.32).mul(shaft.mul(0.51).add(0.24))
        .mul(cloud.mul(0.52).add(0.41)).add(this.hot.mul(core.mul(0.27)));
      const air = mix(this.hot, this.main, 0.48).mul(shaft.mul(fog).mul(wisps.r).mul(0.194));
      return vec4(ceiling(light.add(air), 2.39), depth.mul(fog.mul(0.31).add(0.5)).add(core.mul(0.52))
        .clamp(0, 0.91).mul(this.fade));
    })();
    return mesh;
  }

  private sample(frame: VizFrame, time: number) {
    const dt = time - this.last;
    const now = time * RATE, tick = Math.floor(now + 1e-7);
    const reset = dt < 0 || dt > 0.105;
    if (reset) {
      this.rows.fill(0);
      this.tick = tick - 1;
      this.dropAt = -Infinity;
    }
    // Interpolate through missed display frames. Drawing an identical
    // instant twice must never advance the record.
    for (let n = this.tick + 1; n <= tick; n++) {
      const at = n / RATE, j = (n & (ROWS - 1)) * SPECTRUM_BANDS * 2;
      const blend = reset || dt === 0 ? 1 : Math.min(1, Math.max(0, (at - this.last) / dt));
      const age = this.hit.kickAge - (time - at);
      const surge = ease(0, 0.049, age) * (1 - ease(0.11, 0.44, age));
      for (let i = 0; i < SPECTRUM_BANDS; i++) {
        const value = frame.playing ? frame.spectrum[i] : 0;
        const v = this.previous[i] + (value - this.previous[i]) * blend;
        this.rows[j + 2 * i] = Math.round(Math.min(1, Math.max(0, v)) * 255);
        this.rows[j + 2 * i + 1] = Math.round(surge * 255);
      }
    }
    if (tick !== this.tick) this.record.needsUpdate = true;
    if (frame.playing) this.previous.set(frame.spectrum);
    else this.previous.fill(0);
    this.tick = tick;
    this.last = time;
    return Math.max(0, now - tick);
  }

  update(frame: VizFrame, time: number, colors: SceneColors, fade: number) {
    this.hit.update(frame, time);
    const phase = this.sample(frame, time);
    if (this.observed !== this.hit.dropCount) {
      this.observed = this.hit.dropCount;
      const at = time - this.hit.dropAge;
      if (at - this.dropAt >= 2) this.dropAt = at;
    }
    const a = Math.min(2, time - this.dropAt);
    const surge = ease(0, 0.071, a) * (1 - ease(0.44, 1.64, a));
    const fog = ease(0, 0.68, a) * (1 - ease(1.07, 2, a));
    const wake = ease(0, 0.091, a) * (1 - ease(1.58, 2, a));
    // The droplets respond immediately. It takes a few more frames for
    // the impact to push foam and air above the water.
    const age = this.hit.snareAge;
    const rebound = ease(0, 0.068, age) * Math.exp(-Math.max(0, age - 0.047) * 3.7);
    this.clock.value.set(time, this.tick & (ROWS - 1), phase, rebound);
    this.flood.value.set(a, surge, fog, wake);
    this.sound.value.set(frame.level, frame.bass, frame.high, Math.exp(-this.hit.snareAge * 4.8));
    this.fade.value = fade;
    for (const material of this.solid) material.blending = fade < 1 ? THREE.NormalBlending : THREE.NoBlending;
    level(this.main.value.copy(colors.main), 0.59);
    level(companion(this.side.value, colors.main), 0.51);
    this.hot.value.copy(colors.hot).lerp(WHITE, 0.89);

    // Recent run-off lights the far ridge through the spray.
    for (let i = 0; i < 4; i++) {
      const start = ((this.tick - 3 * i) & (ROWS - 1)) * SPECTRUM_BANDS * 2;
      let sum = 0;
      for (let j = 0; j < SPECTRUM_BANDS; j++) sum += this.rows[start + 2 * j];
      const gain = 0.21 + sum / (SPECTRUM_BANDS * 255) + frame.level * 0.39;
      const c = i % 2 ? this.main.value : this.side.value;
      this.tint.setXYZ(i, c.r * gain, c.g * gain, c.b * gain);
    }
    this.tint.needsUpdate = true;
  }

  cameraPose(_frame: VizFrame, time: number, pose: CameraPose) {
    pose.position.set(-15 + 0.65 * Math.sin(time * 0.27), 4.45 + 0.24 * Math.sin(time * 0.34),
      31.5 - this.flood.value.z * 0.87 + 0.51 * Math.cos(time * 0.23));
    pose.target.set(0.19 * Math.sin(time * 0.17), 10.05, 0);
    pose.fov = 43.8;
    pose.roll = 0;
  }
}
