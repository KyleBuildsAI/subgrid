import * as THREE from 'three/webgpu';
import {
  abs, atan, attribute, cameraPosition, cameraProjectionMatrix, cameraViewMatrix, cos, dot, exp, float, Fn, fract,
  fwidth, If, length, mix, normalize, oneMinus, positionGeometry, reflect, sin, smoothstep, sqrt, texture, uniform,
  varying, varyingProperty, vec2, vec3, vec4,
} from 'three/tsl';
import type { VizFrame } from '../frame';
import { sceneModel } from '../scene-model';
import { smoothstep as ease, type CameraPose, type SceneColors, type VizScene } from '../scene-types';
import { Reaction } from './reaction';
import { ceiling, companion, level, screenPlate, screenRay, type Scalar, type Vector2 } from './screen';

const SCALE = 8;
const TAU = Math.PI * 2;
const WHITE = new THREE.Color(1, 1, 1);
const CURVE = 0.156;
const STEPS = 384;
const SAMPLES = 36;
const RATE = 20;
const SEGMENTS = STEPS * (SAMPLES + 1);

// Separate fields for metallic grain, scuffs, dust and the fine emulsion.
// Only the defects are baked. Their lighting depends on the viewing ray.
function* surface() {
  let seed = 0x188ced;
  const noise = () => ((seed = Math.imul(seed, 1664525) + 1013904223 >>> 0) / 4294967296);
  const n = 1024;
  const cells = new Uint8Array(n * n * 4);
  for (let i = 0; i < n * n; i++) {
    if (i % 32768 === 0) yield;
    cells[i * 4] = noise() * 255;
    cells[i * 4 + 3] = noise() * 255;
  }
  const stamp = (x: number, y: number, channel: number, strength: number) => {
    const i = 4 * ((Math.floor(x) & 1023) + n * (Math.floor(y) & 1023)) + channel;
    cells[i] = Math.max(cells[i], Math.min(255, strength));
  };
  for (let j = 0; j < 1780; j++) {
    if (!(j % 128)) yield;
    const a = noise() * TAU, length = 2 + 96 * noise() ** 5;
    const bend = (noise() - 0.5) * 0.004, value = 15 + 206 * noise() ** 2;
    let x = noise() * n, y = noise() * n;
    for (let t = 0; t < length; t += 0.6) {
      x += 0.6 * Math.cos(a + bend * t);
      y += 0.6 * Math.sin(a + bend * t);
      const w = Math.sin(Math.PI * t / length) * value * (0.3 + 0.7 * noise());
      const fx = x - Math.floor(x), fy = y - Math.floor(y);
      stamp(x, y, 1, w * (1 - fx) * (1 - fy));
      stamp(x + 1, y, 1, w * fx * (1 - fy));
      stamp(x, y + 1, 1, w * (1 - fx) * fy);
      stamp(x + 1, y + 1, 1, w * fx * fy);
    }
  }
  for (let j = 0; j < 7100; j++) {
    if (!(j % 512)) yield;
    const x = noise() * n, y = noise() * n;
    const value = 18 + 237 * noise() ** 3;
    stamp(x, y, 2, value);
    if (noise() < 0.064) {
      stamp(x - 1, y, 2, value * 0.58);
      stamp(x, y + 1, 2, value * 0.36);
    }
  }
  const map = new THREE.DataTexture(cells, n, n);
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.generateMipmaps = true;
  map.minFilter = THREE.LinearMipMapLinearFilter;
  map.magFilter = THREE.LinearFilter;
  map.needsUpdate = true;
  return map;
}
const coating = sceneModel(surface);

function bell(x: Scalar, scale: number) {
  return exp(x.mul(x).mul(-scale));
}

function strip(x: Scalar, at: number, inner: number, outer: number) {
  return oneMinus(smoothstep(inner, outer, abs(x.sub(at))));
}

/** The face is a shallow paraboloid. Its normal, etching, trace and
 * specular ghost all refer to the same physical surface in tube radii. */
export class OscilloscopeScene implements VizScene {
  static readonly prepare = coating.prepare;
  readonly name = 'OSCILLOSCOPE';
  readonly fogNear = 12;
  readonly fogFar = 80;
  readonly rgbShiftFactor = 0.045;
  readonly group = new THREE.Group();
  private readonly reaction = new Reaction();
  private readonly surface = coating.get();
  private readonly main = uniform(new THREE.Color());
  private readonly hot = uniform(new THREE.Color());
  private readonly side = uniform(new THREE.Color());
  private readonly captureAge = uniform(2);
  private readonly spot = uniform(new THREE.Vector3());
  private readonly light = uniform(new THREE.Vector4());
  private readonly drive = uniform(new THREE.Vector4());
  private readonly fade = uniform(1);
  private readonly ambient = new THREE.BufferAttribute(new Float32Array(12), 3);
  private readonly plate: THREE.Material;
  private readonly points = new THREE.InstancedBufferAttribute(new Float32Array(SEGMENTS * 4), 4);
  private readonly ends = new THREE.InstancedBufferAttribute(new Float32Array(SEGMENTS * 3), 3);
  private readonly trace = new Float32Array((STEPS + 1) * 2);
  private readonly previous = new Float32Array(this.trace.length);
  private readonly shape = new Float32Array(this.trace.length);
  private readonly stamps = new Float64Array(SAMPLES).fill(-Infinity);
  private last = -Infinity;
  private sample = 0;
  private folded = -Infinity;
  private lastDrop = 0;
  private lastKick = 0;
  private struck = -Infinity;

  constructor() {
    const face = screenPlate('OSCILLOSCOPE tube and hood', () => this.face(), 10);
    this.plate = face.material as THREE.Material;
    this.plate.blending = THREE.NoBlending;
    face.geometry.setAttribute('color', this.ambient.setUsage(THREE.DynamicDrawUsage));
    this.group.add(face, this.phosphor());
  }

  private phosphor() {
    const geo = new THREE.InstancedBufferGeometry();
    const quad = new THREE.PlaneGeometry(2, 2);
    geo.setIndex(quad.index);
    geo.setAttribute('position', quad.getAttribute('position'));
    geo.setAttribute('origin', this.points.setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('tip', this.ends.setUsage(THREE.DynamicDrawUsage));
    geo.instanceCount = this.points.count;
    const material = new THREE.MeshBasicNodeMaterial({
      transparent: true, depthTest: false, depthWrite: false, fog: false,
      blending: THREE.AdditiveBlending, side: THREE.DoubleSide, forceSinglePass: true,
    });
    material.name = 'OSCILLOSCOPE phosphor decay';
    const sample = varyingProperty('vec4', 'scopePass');
    const local = varyingProperty('vec2', 'scopeLocal');
    const end = varyingProperty('vec2', 'scopeEnd');
    material.vertexNode = Fn(() => {
      const a = attribute<'vec4'>('origin', 'vec4');
      const b = attribute<'vec3'>('tip', 'vec3');
      const age = this.drive.x.sub(a.z).max(0).toVar();
      const live = b.z;
      // A longer hold starts with the drop. It cannot bring back traces
      // that had already decayed by the time the trigger fired.
      const hold = this.light.w.mul(oneMinus(smoothstep(0.001, 0.097, age.sub(this.captureAge))));
      const retrace = this.light.z.mul(0.27).mul(oneMinus(smoothstep(0.046, 0.17, age)));
      const energy = exp(age.mul(hold.mul(19).sub(21))).mul(hold.mul(0.038).add(0.081).add(retrace))
        .mul(smoothstep(0, 0.036, age)).mul(oneMinus(smoothstep(1.46, 1.76, age))).toVar();
      const power = mix(energy, 1, live).toVar();
      const width = mix(0.005, 0.014, live).mul(smoothstep(0.0003, 0.001, power)).toVar();
      const dir = b.xy.sub(a.xy).toVar();
      const span = length(dir).toVar();
      const axis = dir.div(span.max(0.0000001)).toVar();
      const t = positionGeometry.x.mul(0.5).add(0.5);
      const x = t.mul(span).add(positionGeometry.x.mul(0.0034)).toVar();
      const y = positionGeometry.y.mul(width).toVar();
      const p = a.xy.add(axis.mul(x)).add(vec2(axis.y, axis.x.negate()).mul(y)).toVar();
      local.assign(p);
      end.assign(vec2(x, x.sub(span)));
      sample.assign(vec4(a.w.add(t.div(STEPS)), y, live, power));
      const z = float(0.922).sub(dot(p, p)).mul(CURVE).sub(0.018);
      return cameraProjectionMatrix.mul(cameraViewMatrix.mul(vec4(vec3(p, z).mul(SCALE), 1)));
    })();
    material.fragmentNode = Fn(() => {
      const u = sample.x, live = sample.z;
      const d = sample.y;
      const footprint = fwidth(local.x).mul(0.54).toVar();
      const cut = oneMinus(smoothstep(0.844, 0.934, length(local))).toVar();
      const toSpot = local.sub(this.spot.xy).toVar();
      const head = bell(u.sub(this.drive.y), 1410).mul(exp(dot(toSpot, toSpot).mul(-283))).mul(this.spot.z).toVar();
      const thin = mix(0.0014, this.drive.z.mul(-0.00018).add(0.00115), live).toVar();
      const focus = sqrt(thin.mul(thin).add(footprint.mul(footprint))).toVar();
      // Finite exposure of a round spot sweeping one segment. On a straight
      // run the falling and rising ends sum to 1. At a reversal the two caps
      // still meet without twisting a ribbon across the line.
      const cap = focus.mul(1.66).min(0.0034).toVar();
      const window = smoothstep(cap.negate(), cap, end.x).sub(smoothstep(cap.negate(), cap, end.y));
      const core = bell(d.div(focus), 1.02).mul(thin.div(focus)).toVar();
      const fog = bell(d, 29300).mul(0.106).add(bell(d, 99000).mul(0.26));
      const scan = fract(this.drive.y.sub(u).add(0.012));
      const heat = exp(scan.mul(-2.65)).mul(smoothstep(0, 0.018, scan)).mul(0.65).add(0.56).add(head.mul(1.88)).toVar();
      const energy = live.mul(heat.sub(1)).add(1).mul(sample.w).mul(cut).mul(this.light.x).mul(window).toVar();
      const color = this.hot.mul(core.mul(live).mul(head.mul(2.9).add(1.23))).add(this.main.mul(core.mul(2.85).add(fog)));
      return vec4(color.mul(energy), this.fade);
    })();
    const mesh = new THREE.Mesh(geo, material);
    mesh.frustumCulled = false;
    mesh.renderOrder = 11;
    return mesh;
  }

  private face() {
    const ray = screenRay();
    const eye = cameraPosition.div(SCALE);
    const slope = ray.xy.div(ray.z).toVar();
    const plane = eye.xy.sub(slope.mul(eye.z)).toVar();
    const pixel = fwidth(plane.x).max(0.00008).toVar();
    const a = dot(slope, slope).mul(CURVE);
    const b = dot(plane, slope).mul(2 * CURVE).add(1);
    const c = float(0.922).sub(dot(plane, plane)).mul(CURVE);
    const z = c.mul(2).div(b.add(sqrt(b.mul(b).add(a.mul(c).mul(4)).max(0.01)))).toVar();
    const pane = plane.add(slope.mul(z.max(0))).toVar();
    const r = length(pane).toVar();
    const hood = plane.add(slope.mul(0.079)).toVar();
    const rim = length(hood).toVar();
    const fine = texture(this.surface, pane.mul(0.79).add(0.5)).toVar();
    const rough = texture(this.surface, plane.mul(0.085).add(0.19)).toVar();
    const polish = fine.r.mul(0.37).add(fine.a.mul(0.21)).add(rough.r.mul(0.42)).toVar();
    const metal = mix(this.side, this.hot, 0.45).toVar();
    const ambient = varying(attribute<'vec3'>('color', 'vec3'));
    const rgb = ambient.mul(0.001).toVar();
    const strike = this.light.y;
    const fire = this.light.x;
    const snare = this.light.z;
    const exposed = smoothstep(0.94, 0.953, rim).toVar();
    If(rim.lessThan(0.961), () => {
      // Polished front and a dimmer reflection off the back of the glass.
      const n = normalize(vec3(pane.mul(2 * CURVE), 1));
      const bounce = reflect(normalize(ray), n).toVar();
      const lamp = bounce.xy.div(bounce.z.max(0.13)).toVar();
      const roof = lamp.y.sub(lamp.x.mul(0.034)).add(lamp.x.mul(lamp.x).mul(0.041)).toVar();
      const shade = strip(lamp.x, 0.26, 0.315, 0.37).mul(smoothstep(0.015, 0.027, abs(lamp.x.sub(0.175))));
      const glass = strip(roof, 0.341, 0.002, 0.013).add(strip(roof, 0.368, 0.005, 0.015).mul(0.45));
      const haze = bell(roof.sub(0.35), 126).mul(0.34).add(bell(roof.sub(0.375), 1120).mul(0.15));
      const bright = shade.mul(glass.add(haze)).mul(snare.mul(0.016).add(0.025)).toVar();
      const strut = smoothstep(0.015, 0.067, abs(lamp.x.sub(0.47))).mul(smoothstep(0.014, 0.042, abs(lamp.x.sub(0.664))));
      const room = strut.mul(smoothstep(0.03, 0.13, lamp.y)).mul(bell(lamp.x.sub(0.67), 18)).mul(0.022);
      const gate = smoothstep(0.039, 0.105, float(0.98).sub(r)).mul(oneMinus(exposed)).toVar();
      const halo = bell(pane.y.add(0.02), 9.5).mul(bell(pane.x, 1.38)).toVar();
      const scatter = pane.sub(this.spot.xy).toVar();
      const d2 = dot(scatter, scatter).toVar();
      const wake = exp(d2.mul(-67)).mul(0.044).add(exp(d2.mul(-1002)).mul(0.094)).mul(this.spot.z).toVar();
      const field = this.main.mul(halo.mul(fire.mul(0.023)).add(wake).add(0.0109).mul(rough.r.mul(0.27).add(0.851)))
        .mul(gate.mul(0.69).add(0.31)).mul(fine.a.mul(0.31).add(0.83)).toVar();
      const etch = this.graduations(pane, pixel).sub(this.graduations(pane.add(vec2(0.0011, -0.0019)), pixel).mul(0.43));
      const grid = etch.mul(gate).mul(rough.a.mul(0.55).add(0.72)).toVar();
      const scratch = fine.g.mul(0.87).add(fine.b).mul(bright.mul(3.6).add(room).add(halo.mul(0.064)).add(wake.mul(2.3)).add(0.021));
      const glassLight = this.hot.mul(bright.add(room).mul(0.77).add(scratch)).add(metal.mul(shade).mul(strip(roof, 0.316, 0.0006, 0.008)).mul(0.0031)).add(this.side.mul(haze.mul(shade).mul(0.067)));
      const wall = r.sub(0.909).toVar();
      const bevel = smoothstep(0.804, 0.936, r);
      const grazing = bell(pane.y.sub(this.spot.y), 28).mul(this.spot.z).mul(0.53).add(0.41);
      const facet = bell(wall.add(0.018).add(rough.g.mul(0.015)), 67000).mul(0.147).mul(grazing)
        .mul(polish.mul(0.89).add(0.48));
      const bounceLight = this.main.mul(bell(wall, 1900).mul(0.049).add(bell(wall.sub(0.031), 12850).mul(0.047)).add(facet).add(bell(wall.add(0.031), 11900).mul(0.04)))
        .mul(halo.mul(0.96).add(0.14).add(grazing.mul(0.35))).mul(strike.mul(4.6).add(1.0));
      rgb.assign(field.add(this.main.mul(grid.mul(0.076))).add(glassLight).mul(oneMinus(bevel.mul(0.77))).add(bounceLight));
    });

    // Machined steps around the deep rubber shadow and a rolled retaining
    // ring. A local reflection crosses each curved shoulder at a different angle.
    If(rim.greaterThan(0.938), () => {
      const normal = hood.div(rim).toVar();
      const fromTop = normal.y.mul(0.73).add(normal.x.mul(0.39)).toVar();
      const edge = rim.add(fine.r.sub(0.5).mul(0.00081)).sub(1).toVar();
      const arc = bell(fromTop.sub(0.73), 76).add(bell(fromTop.add(0.079), 286).mul(0.69)).toVar();
      const burn = bell(normal.y.add(0.043), 12).mul(strike.mul(0.69).add(0.19)).toVar();
      const stone = smoothstep(-0.03, 0.05, edge).mul(smoothstep(-0.92, 0.97, fromTop)).toVar();
      const gloss = arc.mul(0.92).add(0.08).mul(polish.mul(1.17).add(0.36)).toVar();
      const shadow = smoothstep(1.12, 1.27, length(plane.add(vec2(0.025, 0.059)))).toVar();
      const enamel = fine.a.mul(0.011).add(fine.r.mul(0.006)).add(rough.a.mul(0.004)).add(0.0047);
      const panel = metal.mul(enamel).mul(shadow).mul(smoothstep(-0.8, 0.61, plane.y).add(0.21))
        .add(ambient.mul(0.003)).toVar();
      const wear = fine.b.mul(0.061).add(fine.g.mul(0.043)).add(0.004).toVar();
      const black = metal.mul(arc.mul(0.028).mul(smoothstep(0.002, 0.05, edge)).add(stone.mul(wear.mul(2.5))));
      const lips = bell(edge.add(0.043), 81000).mul(0.27)
        .add(bell(edge.add(0.016), 65000).mul(0.15)).add(bell(edge.sub(0.021), 18000).mul(0.13))
        .add(bell(edge.sub(0.093), 91000).mul(0.31)).add(bell(edge.sub(0.082), 2100).mul(0.029));
      const lining = this.main.mul(burn.mul(bell(edge.add(0.041), 5200).mul(0.47).add(bell(edge.sub(0.004), 3300).mul(0.21)).add(bell(edge.sub(0.081), 1700).mul(0.043))));
      const flank = bell(edge.sub(0.077), 1810).mul(smoothstep(-0.39, 0.9, normal.y)).mul(0.033);
      const ring = black.add(metal.mul(lips.mul(gloss).mul(0.59).add(flank))).add(lining);
      const mount = mix(ring, panel, smoothstep(1.109, 1.121, rim)).toVar();
      If(plane.x.greaterThan(1.077), () => {
        const screw = plane.sub(vec2(1.276, -0.053)).toVar();
        const bolt = length(screw).toVar();
        const drive = strip(dot(screw, vec2(0.5, 0.866)), 0, 0.0031, 0.0044)
          .mul(oneMinus(smoothstep(0.027, 0.029, bolt)));
        const shine = smoothstep(-0.029, 0.034, screw.y.sub(screw.x.mul(0.78))).toVar();
        const cutOut = oneMinus(smoothstep(0.038, 0.044, bolt));
        mount.mulAssign(oneMinus(cutOut));
        mount.addAssign(metal.mul(
          bell(bolt.sub(0.045), 124000).mul(0.073).mul(oneMinus(shine))
            .add(bell(bolt.sub(0.032), 88000).mul(shine).mul(0.149))
            .add(shine.mul(0.052).mul(cutOut).mul(oneMinus(drive)).mul(fine.r.add(0.47)))
        ));
        // Two fluted bakelite controls. The shafts and caps stand proud of
        // the face at different depths, so the silhouette shifts with the eye.
        const upper = plane.y.greaterThan(-0.061).select(1, 0);
        const hub = vec2(1.43, upper.mul(0.701).sub(0.416));
        const q = plane.sub(hub).mul(upper.mul(-0.162).add(1.162)).toVar();
        const d = length(q);
        const cap = q.add(slope.mul(0.195)).toVar();
        const theta = atan(cap.y, cap.x).toVar();
        const off = length(cap).toVar();
        const tooth = cos(theta.mul(upper.mul(-18).add(66))).toVar();
        const relieved = off.add(tooth.mul(0.0027)).toVar();
        const slots = cos(atan(q.y, q.x).mul(upper.mul(-20).add(92))).mul(0.5).add(0.5);
        const angle = upper.mul(2.3).add(0.54).add(this.drive.w.mul(0.08));
        const pointer = strip(dot(cap, vec2(sin(angle), cos(angle).negate())), 0, 0.002, 0.005)
          .mul(smoothstep(0.052, 0.089, dot(cap, vec2(cos(angle), sin(angle)))));
        const cheek = sin(theta.sub(0.43)).toVar();
        const contrast = smoothstep(-0.28, 0.87, cheek).toVar();
        const echo = cos(theta.sub(upper.mul(0.69).add(2.743))).max(0).toVar();
        const marks = smoothstep(0.925, 0.996, slots).mul(strip(d, 0.249, 0.008, 0.011)).mul(smoothstep(-0.806, -0.56, sin(theta)));
        mount.mulAssign(smoothstep(0.174, 0.289, length(q.add(vec2(-0.014, 0.061)))).mul(0.9).add(0.1));
        mount.addAssign(metal.mul(marks.mul(0.058).add(bell(d.sub(0.216), 37000).mul(contrast.mul(0.115)))));
        const band = length(q.add(slope.mul(0.085))).add(tooth.mul(0.004)).toVar();
        const knurl = contrast.mul(tooth.mul(0.54).add(0.56)).mul(0.048);
        const wall = metal.mul(knurl.add(0.002)).add(this.main.mul(echo.pow(15).mul(0.026).mul(fire.add(0.31)).mul(tooth.mul(0.59).add(0.67))));
        mount.assign(mix(mount, wall, oneMinus(smoothstep(0.188, 0.194, band))));
        const steel = bell(off.sub(0.166), 73000).mul(0.19).add(bell(off.sub(0.151), 74000).mul(0.082));
        const edgeLight = contrast.mul(steel.add(tooth.mul(0.018).mul(smoothstep(0.17, 0.18, off))).add(0.014));
        const bar = sin(theta.add(0.09)).abs().pow(14);
        const lathe = sin(off.mul(1560)).mul(0.09).add(0.91);
        const fineTune = off.add(oneMinus(upper).mul(0.045)).toVar();
        const disc = oneMinus(smoothstep(0.129, 0.134, fineTune));
        const returnLight = metal.mul(bar.mul(0.016).add(0.0028)).mul(disc).mul(lathe)
          .add(this.main.mul(echo.pow(21)).mul(bell(fineTune.sub(0.122), 84000).mul(0.042).add(disc.mul(0.006))));
        const lid = metal.mul(edgeLight.add(wear.mul(0.42)).add(pointer.mul(0.156))).mul(fine.r.mul(0.13).add(0.935))
          .add(returnLight);
        mount.assign(mix(mount, lid, oneMinus(smoothstep(0.188, 0.192, relieved))));
      });
      rgb.assign(mix(rgb, mount, exposed));
    });
    return vec4(ceiling(rgb.max(0).mul(7.55), 1.61), this.fade);
  }

  private graduations(pane: Vector2, pixel: Scalar) {
    const scale = pane.mul(dot(pane, pane).mul(0.057).add(1)).mul(6).toVar();
    const d = abs(fract(scale.add(0.5)).sub(0.5));
    const aa = pixel.mul(4.1).toVar();
    const grid = oneMinus(smoothstep(float(0.0046).sub(aa), aa.add(0.0046), d.x.min(d.y)));
    const line = abs(scale);
    const major = oneMinus(smoothstep(float(0.009).sub(aa), aa.add(0.009), line.x.min(line.y)));
    const tick = (x: Scalar, y: Scalar) => {
      const short = abs(fract(x.mul(5).add(0.5)).sub(0.5)).mul(0.2);
      return oneMinus(smoothstep(float(0.006).sub(aa), aa.add(0.006), short)).mul(oneMinus(smoothstep(0.067, 0.083, y)));
    };
    return grid.mul(0.61).add(major).add(tick(scale.x, line.y)).add(tick(scale.y, line.x));
  }

  private sweep(frame: VizFrame, time: number, fold: number, age: number, kick: number, snare: number) {
    const wave = frame.wave;
    const roll = -0.33 + age * 0.75;
    const cs = Math.cos(roll), sn = Math.sin(roll);
    const lift = 0.055 * Math.sin(time * 0.38) + 0.064 * frame.bass;
    const swing = (0.55 + 0.17 * frame.bass) * (1 + kick * 0.63);
    for (let i = 0; i <= STEPS; i++) {
      const u = i / STEPS;
      const at = u * (wave.length - 1), a = Math.floor(at), b = Math.min(a + 1, wave.length - 1);
      // A short, symmetric aperture. Never lag or average over unrelated
      // analyser frames, which would cancel bass at some refresh rates.
      const l = Math.max(a - 1, 0), r = Math.min(b + 1, wave.length - 1);
      const k = 0.271 - 0.061 * frame.high;
      const from = wave[a] + k * (wave[l] + wave[b] - 2 * wave[a]);
      const to = wave[b] + k * (wave[a] + wave[r] - 2 * wave[b]);
      const sample = frame.playing ? from + (to - from) * (at - a) : 0;
      const x = (u - 0.5) * 1.87;
      const edge = Math.max(0.05, 0.866 - x * x);
      const y = (lift + sample * swing + snare * 0.031 * Math.sin(TAU * 17 * u - 64 * this.reaction.snareAge))
        * Math.min(1, edge * 3.4);
      const turn = TAU * u;
      const wobble = 0.054 * sample * Math.sin(u * Math.PI) ** 2;
      const side = 0.63 * Math.sin(2 * turn + age * 0.76) + wobble;
      const up = 0.403 * Math.sin(3 * turn + 0.39 - 0.56 * age) + wobble;
      this.trace[2 * i] = x + (cs * side - sn * up - x) * fold;
      this.trace[2 * i + 1] = y + (sn * side + cs * up - y) * fold;
    }
  }

  private write(row: number, path: Float32Array, time: number) {
    const start = STEPS * row;
    // History changes at 20 Hz. Queue each dirty row once, even if the
    // renderer advances several simulation steps before a single draw.
    for (const attr of [this.points, this.ends]) {
      const offset = start * attr.itemSize;
      if (!attr.updateRanges.some(r => offset >= r.start && offset < r.start + r.count)) {
        attr.addUpdateRange(offset, STEPS * attr.itemSize);
      }
    }
    for (let i = 0; i < STEPS; i++) {
      this.points.setXYZW(start + i, path[i * 2], path[i * 2 + 1], time, i / STEPS);
      this.ends.setXYZ(start + i, path[i * 2 + 2], path[i * 2 + 3], row === 0 ? 1 : 0);
    }
  }

  update(frame: VizFrame, time: number, colors: SceneColors, fade: number) {
    this.reaction.update(frame, time);
    const elapsed = time - this.last;
    const reset = elapsed < 0 || elapsed > 0.105 || elapsed > frame.dt * 2 + 0.001;
    if (reset) {
      this.folded = this.struck = -Infinity;
      this.stamps.fill(-Infinity);
      this.sample = Math.floor(time * RATE + 1e-6);
      for (const attr of [this.points, this.ends]) {
        attr.array.fill(0);
        attr.clearUpdateRanges();
        attr.addUpdateRange(0, attr.array.length);
      }
    }
    const hit = this.reaction;
    if (this.lastDrop !== hit.dropCount) {
      this.lastDrop = hit.dropCount;
      if (time - hit.dropAge - this.folded >= 2) this.folded = time - hit.dropAge;
    }
    if (this.lastKick !== hit.kickCount) {
      this.lastKick = hit.kickCount;
      if (time - hit.kickAge - this.struck >= 1 / 3) this.struck = time - hit.kickAge;
    }
    const age = Math.min(2, time - this.folded);
    this.captureAge.value = age;
    const fold = ease(0, 0.10, age) * (1 - ease(1.22, 2, age));
    const since = time - this.struck;
    const kick = ease(0, 0.037, since) * Math.exp(-since * 7.25);
    const snare = ease(0, 0.012, hit.snareAge) * Math.exp(-hit.snareAge * 12);
    this.sweep(frame, time, fold, age, kick, snare);
    this.write(0, this.trace, time);
    // Sample past deflections at a time interval, independent of monitor Hz.
    const end = Math.floor(time * RATE + 1e-6);
    while (this.sample < end) {
      const t = ++this.sample / RATE;
      const row = this.sample % SAMPLES;
      const weight = Math.max(0, Math.min(1, (t - this.last) / elapsed));
      for (let i = 0; i < this.trace.length; i++) {
        this.shape[i] = this.previous[i] + (this.trace[i] - this.previous[i]) * weight;
      }
      this.stamps[row] = t;
      this.write(row + 1, this.shape, t);
    }
    this.last = time;
    this.previous.set(this.trace);
    this.points.needsUpdate = this.ends.needsUpdate = true;
    const scan = (time * (frame.playing ? 1.31 : 0.33)) % 1;
    const at = STEPS * scan, i = Math.floor(at), w = at - i;
    const p = this.trace;
    this.spot.value.set(
      p[i * 2] * (1 - w) + p[i * 2 + 2] * w,
      p[i * 2 + 1] * (1 - w) + p[i * 2 + 3] * w,
      ease(0, 0.096, Math.min(scan, 1 - scan)),
    );
    this.drive.value.set(time, scan, frame.high, frame.bass);
    this.light.value.set(0.57 + frame.level * 0.86 + kick * 0.7 + fold * 0.22, kick, snare, fold);
    this.fade.value = fade;
    this.plate.blending = fade < 1 ? THREE.NormalBlending : THREE.NoBlending;
    level(this.main.value.copy(colors.main), 0.42);
    level(companion(this.side.value, colors.main), 0.41);
    this.hot.value.copy(colors.hot).lerp(WHITE, 0.84);
    for (let i = 0; i < 4; i++) {
      const c = i % 2 ? this.side.value : this.main.value;
      const e = (i < 2 ? 1.41 : 0.47) * this.light.value.x;
      this.ambient.setXYZ(i, e * c.r, e * c.g, e * c.b);
    }
    this.ambient.needsUpdate = true;
  }

  cameraPose(_frame: VizFrame, time: number, pose: CameraPose) {
    pose.position.set(-0.54 + Math.sin(0.29 * time) * 0.136, 0.211 + 0.063 * Math.sin(time * 0.31), 3.01)
      .multiplyScalar(SCALE);
    pose.target.set(0.377 + 0.036 * Math.sin(time * 0.34), -0.016, 0).multiplyScalar(SCALE);
    pose.fov = 25.4;
    pose.roll = -0.051 + 0.019 * Math.sin(time * 0.38);
  }
}
