import * as THREE from 'three/webgpu';
import {
  abs, atan, attribute, cameraPosition, cos, dot, exp, float, Fn, fwidth, If, length, mix, normalize, oneMinus,
  positionGeometry, reflect, sin, smoothstep, texture, uniform, varying, vec2, vec3, vec4,
} from 'three/tsl';
import type { VizFrame } from '../frame';
import { smoothstep as ease, type CameraPose, type SceneColors, type VizScene } from '../scene-types';
import { Reaction } from './reaction';
import { ceiling, companion, level, screenPlate, screenRay, type Scalar } from './screen';

// Millimetres, measured from the point where the diamond touches the lacquer.
// The axis and the light rig are fixed. Only the pressing turns.
const SCALE = 2.7;
const TAU = Math.PI * 2;
const DROP = 2;
const DECEL = 0.64;
const RESUME = 0.89;
const SPIN = TAU / 81; // Slow-motion macro lens
const CX = -64, CZ = -46;
const CUT = Math.hypot(CX, CZ);
const PITCH = 0.208;
const WHITE = new THREE.Color(1, 1, 1);
const AXLE = new THREE.Vector3(0.84, 0.316, -0.441).normalize();
const PIN = new THREE.Vector3(0, 0.41, 0);
const UP = new THREE.Vector3(0, 1, 0);
const square = (v: Scalar) => v.mul(v);
const gauss = (v: Scalar, sharp: number) => exp(square(v).mul(-sharp));

// Integral of a smoothstep ramp. Subtract the area lost to braking instead
// of stepping angular velocity, so two refresh rates engrave the same spiral.
function ramp(t: number, seconds: number) {
  if (t <= 0) return 0;
  if (t >= seconds) return t - 0.5 * seconds;
  const x = t / seconds;
  return seconds * x * x * x * (1 - 0.5 * x);
}
function lost(age: number) {
  return ramp(age, DECEL) - ramp(age - RESUME, DROP - RESUME);
}

// Reflectance, balance between palette and hot metal, roughness, crystal.
type Finish = [number, number, number, number];
const BLACK: Finish = [0.19, 0.11, 0.61, 0];
const RESIN: Finish = [0.46, 0.06, 0.23, 0];
const STEEL: Finish = [1.07, 0.75, 0.32, 0];
const EDGE: Finish = [1.78, 0.84, 0.09, 0];
const BRASS: Finish = [1.08, -0.83, 0.19, 0];
const RUBBER: Finish = [0.068, 0.19, 0.93, 0];
const GLASS: Finish = [1.55, 0.91, 0.055, 1];
type Ring = [along: number, width: number, height?: number, rise?: number];

/** Closed lofts, concentric sockets and flat-cut crystal facets in one mesh.
 * A second winding under the playing surface supplies the virtual image. */
function cartridge() {
  const pos: number[] = [], face: number[] = [], finish: number[] = [];
  const lateral = UP.clone().cross(AXLE).normalize();
  const crown = AXLE.clone().cross(lateral);
  const at = (s: number, up: number, side: number) =>
    PIN.clone().addScaledVector(AXLE, s).addScaledVector(crown, up).addScaledVector(lateral, side);
  function lathe(section: Ring[], metal: Finish, axis = AXLE, origin = PIN, exponent = 1, count = 48, flutes = 0) {
    const across = (Math.abs(axis.y) > 0.95 ? new THREE.Vector3(1, 0, 0) : lateral).clone();
    const high = axis.clone().cross(across).normalize();
    const shape = (v: number) => Math.sign(v) * Math.pow(Math.abs(v), exponent);
    for (const [i, [z, a, b = a, lift = 0]] of section.entries()) {
      const base = pos.length / 3;
      for (let j = 0; j < count; j++) {
        const t = TAU * j / count;
        const facet = 1 + (flutes ? Math.cos(t * flutes) * 0.024 : 0);
        const u = a * shape(Math.cos(t)) * facet, v = lift + b * shape(Math.sin(t)) * facet;
        pos.push(origin.x + axis.x * z + across.x * u + high.x * v,
          origin.y + axis.y * z + across.y * u + high.y * v,
          origin.z + axis.z * z + across.z * u + high.z * v);
        finish.push(...metal);
        if (i) {
          const p = base + j, q = base + (j + 1) % count;
          face.push(p - count, q - count, q, p - count, q, p);
        }
      }
    }
  }

  // A long, lightly swaged cantilever, a crimp at the head, a folded rim.
  lathe([[-0.205, 0.001], [-0.202, 0.092], [-0.175, 0.154], [-0.117, 0.189],
    [0.021, 0.201], [0.245, 0.183], [0.68, 0.14], [3.04, 0.171],
    [4.59, 0.215], [4.79, 0.249], [5.45, 0.262]], STEEL);
  lathe([[0.19, 0.188], [0.201, 0.196], [0.226, 0.196], [0.245, 0.184]], EDGE);
  lathe([[0.259, 0.184], [0.274, 0.189], [0.304, 0.187], [0.331, 0.175]], BLACK);
  lathe([[3.91, 0.197], [3.95, 0.209], [4.19, 0.22], [4.24, 0.214]], BRASS);
  lathe([[4.23, 0.218], [4.29, 0.267], [4.36, 0.279], [4.52, 0.278], [4.63, 0.37], [5.59, 0.38]], BLACK);
  for (let i = 0; i < 4; i++) {
    const x = 4.61 + i * 0.15, r = 0.36 + i * 0.076;
    lathe([[x, r - 0.04], [x + 0.035, r], [x + 0.086, r], [x + 0.135, r - 0.035]], RESIN);
  }
  lathe([[5.06, 0.62], [5.09, 0.584], [5.38, 0.318], [5.52, 0.262]], RUBBER);
  lathe([[5.18, 0.63], [5.036, 0.628], [4.998, 0.659], [5.001, 0.72], [5.029, 0.743], [5.237, 0.755]], EDGE);
  lathe([[5.13, 0.718], [5.034, 0.784], [5.046, 0.861], [5.12, 0.886], [5.24, 0.89]], BLACK, AXLE, PIN, 1, 112, 28);

  // Swept shoulder of the pickup. Its cross-section changes from a small
  // rounded nose to a flattened saddle which runs out through the top edge.
  lathe([[5.21, 0.56, 0.66], [5.132, 1.14, 1.12, 0.16], [5.171, 1.24, 1.22, 0.18],
    [5.31, 1.35, 1.27, 0.18], [6.71, 1.71, 1.38, 0.21], [9.27, 1.92, 1.54, 0.32],
    [13.8, 1.92, 1.57, 0.33]], RESIN, AXLE, PIN, 0.54, 64);
  lathe([[5.23, 1.292, 1.252, 0.18], [5.26, 1.336, 1.279, 0.18],
    [5.32, 1.364, 1.294, 0.18], [5.34, 1.343, 1.272, 0.18]], BRASS, AXLE, PIN, 0.54, 64);
  lathe([[6.88, 1.72, 1.39, 0.22], [6.92, 1.784, 1.41, 0.22],
    [7.24, 1.811, 1.44, 0.22], [7.28, 1.76, 1.39, 0.22]], RUBBER, AXLE, PIN, 0.54, 64);
  for (const side of [-1, 1]) {
    const rivet = at(5.135, 0.865, side * 0.812);
    lathe([[-0.02, 0.001], [-0.019, 0.166], [0, 0.186], [0.084, 0.19]], RUBBER, AXLE, rivet, 1, 24);
    lathe([[-0.052, 0.001], [-0.051, 0.068], [-0.038, 0.137], [0.013, 0.144]], STEEL, AXLE, rivet, 1, 24);
    lathe([[-0.055, 0.001], [-0.057, 0.072], [-0.048, 0.081]], BLACK, AXLE, rivet, 1, 6);
  }
  lathe([[4.18, 0.01, 0.01, 2.27], [4.21, 1.31, 0.765, 2.21],
    [4.32, 1.56, 0.887, 2.18], [4.73, 1.74, 0.989, 2.04],
    [7.41, 2.235, 1.389, 1.78], [16, 2.53, 1.98, 1.8]], BLACK, AXLE, PIN, 0.31, 72);
  lathe([[4.693, 1.73, 0.99, 2.04], [4.72, 1.76, 1.021, 2.04],
    [4.81, 1.781, 1.015, 2.03], [4.84, 1.761, 0.99, 2.03]], STEEL, AXLE, PIN, 0.31, 72);

  // Ferrule, polished lip and a two-tier cut with independent face normals.
  const base = new THREE.Vector3();
  lathe([[0.212, 0.075], [0.204, 0.1], [0.223, 0.132], [0.326, 0.139]], BRASS, UP, base);
  lathe([[0.217, 0.127], [0.224, 0.143], [0.25, 0.148], [0.26, 0.132]], EDGE, UP, base);
  const facet = (a: number[], b: number[], c: number[]) => {
    const i = pos.length / 3;
    pos.push(...a, ...b, ...c);
    face.push(i, i + 1, i + 2);
    finish.push(...GLASS, ...GLASS, ...GLASS);
  };
  const gem = (i: number, r: number, y: number) => {
    const t = i * TAU / 9;
    return [Math.sin(t) * r, y, Math.cos(t) * r * 0.72];
  };
  for (let i = 0; i < 9; i++) {
    const a = gem(i, 0.119, 0.139), b = gem(i + 1, 0.119, 0.139);
    const l = gem(i - 0.5, 0.086, 0.23), r = gem(i + 0.5, 0.086, 0.23);
    facet([0, 0.001, 0], b, a);
    facet(a, b, r);
    facet(a, r, l);
  }
  const vertices = pos.length / 3, indices = face.length;
  for (let i = 0; i < vertices; i++) {
    pos.push(pos[3 * i], -pos[3 * i + 1], pos[3 * i + 2]);
    const k = 4 * i;
    finish.push(finish[k], finish[k + 1], finish[k + 2], finish[k + 3]);
  }
  for (let i = 0; i < indices; i += 3) {
    if (Math.min(pos[3 * face[i] + 1], pos[3 * face[i + 1] + 1], pos[3 * face[i + 2] + 1]) < 0.91) {
      face.push(face[i] + vertices, face[i + 2] + vertices, face[i + 1] + vertices);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geometry.setAttribute('finish', new THREE.Float32BufferAttribute(finish, 4));
  geometry.setIndex(face);
  geometry.computeVertexNormals();
  return geometry;
}

function grainMap() {
  const values = new Uint8Array(256 * 256 * 4);
  let seed = 9331;
  for (let i = 0; i < values.length; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    values[i] = seed >>> 24;
  }
  const tex = new THREE.DataTexture(values, 256, 256);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipMapLinearFilter;
  tex.generateMipmaps = tex.needsUpdate = true;
  return tex;
}

/** A raking lamp picks out one wall of each passing groove. A second,
 * much smaller softbox catches the facets on the end of the cantilever. */
export class PlatterScene implements VizScene {
  readonly name = 'PLATTER';
  readonly group = new THREE.Group();
  readonly fogNear = 6;
  readonly fogFar = 148;
  private readonly reaction = new Reaction();
  private readonly main = uniform(new THREE.Color());
  private readonly side = uniform(new THREE.Color());
  private readonly hot = uniform(new THREE.Color());
  private readonly fade = uniform(1);
  private readonly table = uniform(new THREE.Vector4());
  private readonly plate: THREE.Material;
  private readonly strike = uniform(0);
  private readonly sweep = uniform(0);
  private readonly lamp = uniform(new THREE.Vector3());
  private readonly wave = uniform(new THREE.Vector2());
  private readonly dust = grainMap();
  private readonly ambient = new THREE.BufferAttribute(new Float32Array(12), 3);
  private readonly cutData = new Uint8Array(128);
  private readonly cuts = new THREE.DataTexture(this.cutData, 128, 1, THREE.RedFormat);
  private last = -Infinity;
  private angle = 0;
  private speed = SPIN;
  private drops = 0;
  private snares = 0;
  private brake = -Infinity;
  private glint = -Infinity;

  constructor() {
    this.cuts.minFilter = this.cuts.magFilter = THREE.LinearFilter;
    const disc = screenPlate('PLATTER microgroove', () => this.record(), 10);
    this.plate = disc.material as THREE.Material;
    this.plate.blending = THREE.NoBlending;
    disc.geometry.setAttribute('color', this.ambient.setUsage(THREE.DynamicDrawUsage));
    const metal = new THREE.MeshBasicNodeMaterial({
      transparent: true, depthTest: true, depthWrite: true, fog: false,
    });
    metal.name = 'PLATTER diamond';
    metal.fragmentNode = Fn(() => this.metal())();
    const stylus = new THREE.Mesh(cartridge(), metal);
    stylus.scale.setScalar(SCALE);
    stylus.frustumCulled = false;
    stylus.renderOrder = 11;
    this.group.add(disc, stylus);
  }

  private metal() {
    const p = varying(positionGeometry).toVar();
    const n = varying(attribute<'vec3'>('normal', 'vec3'));
    const finish = varying(attribute<'vec4'>('finish', 'vec4'));
    const back = oneMinus(smoothstep(-0.001, 0, p.y)).toVar();
    const eye = cameraPosition.div(SCALE);
    const v = normalize(p.sub(eye)).toVar();
    const real = vec3(p.x, abs(p.y), p.z).toVar();
    const axis = vec3(AXLE.x, AXLE.y, AXLE.z);
    const along = dot(real.sub(vec3(0, PIN.y, 0)), axis).toVar();
    const machining = vec2(along.mul(0.83), real.y.add(real.z).mul(0.029));
    const tool = texture(this.dust, machining).xy.sub(0.5).toVar();
    const normal = normalize(n.add(axis.mul(tool.x.mul(0.077).mul(finish.z)))).toVar();
    const r = reflect(v, normal).toVar();
    const grazing = square(oneMinus(abs(dot(normal, v)).clamp(0, 1))).toVar();
    const rear = smoothstep(3.33, 6.31, along).toVar();
    const rough = finish.z.add(back.mul(0.31)).add(rear.mul(this.sweep.mul(0.41).add(0.38))).toVar();
    const lamps = r.x.add(this.lamp.y.mul(0.22)).add(along.sub(1.42).mul(0.106)).toVar();
    const slot = gauss(along.sub(0.46), 1.96).add(gauss(along.sub(3.52), 1.01)).mul(0.82).add(0.17)
      .add(gauss(along.sub(7.47), 0.64).mul(0.67)).toVar();
    const band = (s: Scalar, width: number) => {
      const extent = rough.mul(0.171).add(width).add(fwidth(s).mul(0.71));
      return gauss(s.div(extent), 1.64);
    };
    const edge = band(r.y.add(lamps.mul(0.16)).sub(0.42), 0.093);
    const slit = band(r.y.sub(lamps.mul(0.25)).add(0.55), 0.033);
    const front = band(lamps.sub(r.z.mul(0.19)).add(0.34), 0.112);
    const softbox = gauss(r.y.sub(0.74).add(lamps.mul(0.31)), 8.7);
    const room = softbox.mul(0.26).add(front.mul(0.19)).add(grazing.mul(0.72)).add(0.027);
    const colour = mix(mix(this.main, this.side, finish.y.negate().max(0)), this.hot, finish.y.max(0));
    const polish = colour.mul(room.mul(slot)).add(this.side.mul(slit.mul(0.71))).add(this.hot.mul(edge.mul(slot).mul(0.86)));
    const sheen = gauss(along.sub(5.55), 0.86).mul(softbox).mul(rear).mul(0.17);
    const reflection = polish.add(this.main.mul(sheen)).mul(finish.x).mul(1.45)
      .mul(this.lamp.z).mul(tool.y.mul(0.33).add(1));
    const sleeve = abs(along.sub(5.03)).toVar();
    const socket = oneMinus(gauss(sleeve, 7.9).mul(oneMinus(smoothstep(0.44, 0.71, length(real.sub(axis.mul(along)).sub(vec3(0, PIN.y, 0)))))).mul(0.79));
    const contact = smoothstep(0.01, 0.33, real.y).mul(0.64).add(0.36);
    const spread = this.sweep.mul(smoothstep(0.32, 4.46, along));
    const bounce = this.main.mul(spread).mul(softbox.add(0.12)).mul(0.164);
    const metal = ceiling(reflection.mul(contact).mul(socket).mul(oneMinus(spread.mul(0.48))).add(bounce), 1.51);
    const lip = smoothstep(1.2, 1.72, finish.x).mul(square(edge)).mul(0.45).mul(slot);
    const glint = gauss(real.x.sub(0.035), 199).mul(gauss(real.y.sub(0.168), 570)).mul(this.strike);
    // Dark facets between the reflected strip and the near-white glint.
    const brilliance = square(square(r.x.mul(0.81).add(r.z.mul(0.71))));
    const split = square(r.z.sub(r.x.mul(0.33)));
    const underside = gauss(r.x.sub(r.z.mul(0.24)).add(0.32), 11);
    const diamond = this.hot.mul(brilliance.mul(1.11).add(square(grazing)).add(0.019))
      .add(this.main.mul(split.mul(0.58).add(underside.mul(0.64)).add(0.13)));
    const head = mix(metal.add(this.hot.mul(lip)), diamond, finish.w).add(this.hot.mul(glint));
    // Virtual image fades rapidly with height and the roughness of the vinyl.
    const image = head.mul(exp(real.y.mul(-2.14))).mul(0.56);
    const coating = mix(head, image, back);
    const opacity = mix(float(1), exp(real.y.mul(-3.96)).mul(oneMinus(smoothstep(0.5, 0.9, real.y))), back);
    return vec4(coating, opacity.mul(this.fade));
  }

  private record() {
    const ray = normalize(screenRay()).toVar();
    const eye = cameraPosition.div(SCALE);
    const view = ray.x.div(ray.z.negate()).toVar();
    const fall = ray.y.negate().toVar();
    const edge = smoothstep(0.002, 0.051, fall).toVar();
    const ground = vec3(0).toVar();
    // At this magnification the far shoulder and the lamps behind it
    // merge. Resolve the playing surface only where it can be seen.
    const sky = varying(attribute<'vec3'>('color', 'vec3'));
    If(fall.lessThan(0.051), () => {
      const air = gauss(fall, 468);
      const window = gauss(view.add(0.24), 32).mul(0.41).add(gauss(view.sub(0.211), 49));
      const bulb = (x: number, y: number, radius: number) => {
        const d = length(vec2(view.add(x), fall.add(y).mul(1.14))).div(radius);
        return oneMinus(smoothstep(0.38, 1.32, d)).mul(0.57).add(gauss(d, 0.71).mul(0.43));
      };
      const bounce = bulb(0.291, 0.079, 0.042).mul(0.073).add(bulb(0.182, 0.048, 0.022).mul(0.19))
        .add(bulb(0.147, 0.054, 0.017).mul(0.112));
      ground.assign(sky.mul(air.mul(window.add(0.14)).add(0.017)).add(this.main.mul(bounce).mul(this.lamp.z)));
    });
    const distance = eye.y.div(fall.max(0.013)).toVar();
    const point = eye.xz.add(ray.xz.mul(distance)).toVar();
    const radial = point.sub(vec2(CX, CZ)).toVar();
    const radius = length(radial).max(0.01).toVar();
    const r = radius.sub(CUT).toVar();
    // Gradients must be taken together across each fragment quad, even
    // at the transition between defocus and individual groove walls.
    const dr = fwidth(r).toVar();
    If(fall.greaterThan(0.002), () => {
      const direction = radial.div(radius);
      const rake = dot(direction, vec2(-0.725, 0.688));
      const focus = abs(fall.sub(eye.y.div(14.85)));
      const circle = smoothstep(0.005, 0.079, focus).toVar();
      const sharp = oneMinus(circle).toVar();
      const ridges = float(0.52 * (0.41 * 1.48 + 0.327)).toVar(), level = float(0.41).toVar();
      const grains = vec3(0.5, 1, 0).toVar();
      If(sharp.greaterThan(0), () => {
        // An Archimedean cut. All texture axes turn with the disc. Integral
        // winding counts make the seam invisible through angle wraparound.
        const turns = atan(radial.y, radial.x).div(TAU).sub(this.table.x).toVar();
        const speed = this.table.y.mul(1 / SPIN);
        const fibre = texture(this.dust, vec2(turns.mul(6), r.mul(0.033)), circle.mul(1.7)).toVar();
        const wax = texture(this.dust, vec2(turns, r.mul(0.0031)), float(0)).toVar();
        const track = texture(this.cuts, vec2(r.mul(0.025).add(0.48), 0.5), float(0)).r;
        const envelope = sin(r.mul(1.83).add(sin(r.mul(0.82)))).mul(0.29).add(sin(r.mul(3.93)).mul(0.23)).toVar();
        const energy = envelope.add(0.27).add(track.mul(0.43)).add(this.table.w.mul(0.29));
        level.assign(mix(level, smoothstep(0.22, 0.91, energy), sharp));
        const pitch = r.mul(TAU / PITCH).sub(turns.mul(TAU)).add(envelope.mul(6.7)).add(wax.b.mul(2.1));
        const signal = pitch.add(fibre.g.sub(0.5).mul(level).mul(2.79));
        // Two cosines with independent roll-offs. Fade the sharp upper lip
        // before the fundamental approaches the pixel Nyquist limit.
        const foot = dr.mul(TAU / PITCH).toVar();
        const resolution = oneMinus(smoothstep(0.77, 2.32, foot)).mul(sharp).mul(oneMinus(smoothstep(0.016, 0.061, focus))).toVar();
        const tip = oneMinus(smoothstep(0.53, 1.43, foot)).mul(resolution).toVar();
        const tooth = cos(signal).toVar();
        const shoulder = tooth.mul(level.mul(0.183).add(0.302)).mul(resolution);
        const lip = square(tooth).mul(2).sub(1).mul(0.175).mul(tip);
        const chatter = fibre.a.mul(0.39).add(0.78);
        const body = level.mul(1.48).add(0.327).toVar();
        ridges.assign(shoulder.add(lip).mul(chatter).add(0.52).mul(body));
        const grit = texture(this.dust, vec2(turns.mul(17), r.mul(0.041)), speed.mul(0.29)).toVar();
        const glitter = smoothstep(0.782, 0.962, grit.r).mul(smoothstep(0.27, 1, tooth)).mul(resolution);
        const wall = fibre.r.mul(0.81).add(0.33).add(grit.b.mul(0.47));
        grains.assign(vec3(mix(float(0.5), wax.r, sharp), mix(float(1), wall, sharp), glitter));
      });

      // A travelling perturbation of the normal deflects the two stationary strips.
      const front = length(point.mul(vec2(0.78, 1))).sub(this.wave.x);
      const wave = sin(front.mul(2.84)).mul(gauss(front, 0.43)).mul(this.wave.y);
      const bow = fall.sub(0.12).mul(0.21).add(rake.mul(0.064));
      const deflect = wave.mul(0.047).add(this.lamp.y).add(grains.x.sub(0.5).mul(0.017)).toVar();
      const width = this.lamp.x.add(level.mul(0.084)).add(circle.mul(0.41)).toVar();
      const key = view.add(bow).add(0.118).add(deflect).div(width).toVar();
      const rim = view.sub(bow.mul(0.81)).sub(0.118).add(deflect.mul(0.69)).div(width).toVar();
      const spot = gauss(key, 83).mul(0.29).add(gauss(key, 576).mul(0.79)).add(gauss(key.sub(0.072), 1207).mul(0.31)).toVar();
      const strip = gauss(rim, 166).mul(0.08).add(gauss(rim, 1401).mul(0.6)).add(gauss(rim.sub(0.06), 2391).mul(0.18)).toVar();
      const returnLight = gauss(length(point), 0.09).mul(0.16).mul(this.sweep);
      const beam = this.main.mul(spot.mul(2.71).add(returnLight)).add(this.side.mul(strip.mul(1.53)));
      // Broad neighbouring bands still interrupt the near softbox long
      // after fine grooves have dropped below the depth of field.
      const close = smoothstep(0.159, 0.229, fall);
      const patina = sin(r.mul(4.11).add(sin(r.mul(1.68)))).mul(0.31).add(0.12);
      const path = this.lamp.z.mul(oneMinus(circle.mul(0.76))).mul(ridges)
        .mul(close.mul(patina.add(wave.mul(0.36))).add(1)).toVar();
      const reflection = beam.mul(grains.y).mul(path);
      const black = this.main.mul(ridges.mul(0.021).add(0.005));
      const mark = gauss(rim, 9901).mul(0.76).add(gauss(key.add(0.021), 4792)).mul(0.62);
      const silver = this.hot.mul(mark).mul(path);
      const shadows = oneMinus(gauss(length(point), 3.8).mul(0.92));
      const plate = ceiling(black.add(reflection).add(silver), 1.81).mul(shadows);
      const accent = this.hot.mul(grains.z.mul(this.table.z).mul(spot.add(strip)).mul(1.39));
      const contact = this.hot.mul(gauss(length(point), 48)).mul(this.strike).mul(0.32);
      ground.assign(mix(ground, plate.add(accent).add(contact), edge));
    });
    return vec4(ground, this.fade);
  }

  update(frame: VizFrame, time: number, colors: SceneColors, fade: number) {
    const hit = this.reaction;
    hit.update(frame, time);
    const dt = time - this.last;
    const reset = dt < 0 || dt > 0.105 || dt > frame.dt * 2 + 0.001;
    if (reset) {
      this.brake = this.glint = -Infinity;
      this.angle = (time * SPIN) % TAU;
    }
    if (hit.dropCount !== this.drops) {
      this.drops = hit.dropCount;
      const start = time - hit.dropAge;
      if (start - this.brake >= DROP) this.brake = start;
    }
    const age = Math.min(DROP, time - this.brake);
    const factor = frame.playing ? SPIN : SPIN * 0.16;
    if (!reset) this.angle = (this.angle + factor * (dt - lost(age) + lost(Math.min(DROP, this.last - this.brake)))) % TAU;
    this.last = time;
    this.speed = factor * (1 - ease(0, DECEL, age) + ease(RESUME, DROP, age));
    this.plate.blending = fade < 1 ? THREE.NormalBlending : THREE.NoBlending;
    const sweep = ease(0, 0.87, age) * (1 - ease(0.93, DROP, age));
    this.sweep.value = ease(0, 0.09, age) * (1 - ease(0.93, DROP, age));
    const push = 0.44 + 0.52 * frame.bass;
    this.lamp.value.set(0.29 + push - 0.12 * sweep, -0.225 * sweep, 1.1 + 0.45 * frame.intensity + 0.28 * sweep);
    if (hit.snareCount !== this.snares) {
      this.snares = hit.snareCount;
      const start = time - hit.snareAge;
      if (start - this.glint >= 1 / 3) this.glint = start;
    }
    const flash = time - this.glint;
    this.strike.value = 0.055 + 7.5 * ease(0, 0.036, flash) * Math.exp(-flash / 0.12);
    const kick = Math.min(1, hit.kickAge / 0.51);
    this.wave.value.set(12.9 * kick, ease(0, 0.08, kick) * (1 - ease(0.56, 1, kick)));
    this.table.value.set(this.angle / TAU, this.speed, 4.8 * frame.high, frame.loudness);
    for (let i = 0; i < this.cutData.length; i++) this.cutData[i] = Math.min(255, Math.round(frame.spectrum[i] * 255));
    this.cuts.needsUpdate = true;
    this.fade.value = fade;
    level(this.main.value.copy(colors.main), 0.38);
    level(companion(this.side.value, colors.main), 0.39);
    this.hot.value.copy(colors.hot).lerp(WHITE, 0.84);
    for (let i = 0; i < 4; i++) {
      const c = i % 2 ? this.side.value : this.main.value;
      const e = this.lamp.value.z * (i < 2 ? 0.27 : 0.56);
      this.ambient.setXYZ(i, e * c.r, e * c.g, e * c.b);
    }
    this.ambient.needsUpdate = true;
  }

  cameraPose(_frame: VizFrame, time: number, out: CameraPose) {
    const x = 1.88 + 0.51 * Math.sin(time * 0.35);
    const y = 1.92 + 0.061 * Math.sin(time * 0.48);
    out.position.set(x, y, 14.85 + 0.44 * Math.cos(time * 0.27)).multiplyScalar(SCALE);
    out.target.set(1.81 + 0.09 * Math.sin(0.31 * time), 0.82, 0).multiplyScalar(SCALE);
    out.fov = 22;
    out.roll = 0.013 * Math.sin(time * 0.21);
  }
}
