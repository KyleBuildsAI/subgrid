import * as THREE from 'three/webgpu';
import {
  abs, asin, attribute, cameraPosition, cameraProjectionMatrix, cameraViewMatrix, cos, dot, exp, exp2,
  float, floor, Fn, fract, fwidth, length, log2, mix, oneMinus, positionGeometry, sin,
  smoothstep, sqrt, texture, uniform, varying, varyingProperty, vec2, vec4,
} from 'three/tsl';
import type { VizFrame } from '../frame';
import { sceneModel } from '../scene-model';
import { smoothstep as ease, type CameraPose, type SceneColors, type VizScene } from '../scene-types';
import { Reaction } from './reaction';
import { ceiling, companion, level, screenPlate, screenRay, type Scalar, type Vector2 } from './screen';

// Millimetres from the bridge. The last fret (#24) is one quarter of the scale away.
const SCALE = 864;
const DIVISIONS = 432;
const SAMPLES = DIVISIONS + 1;
const GAUGE = [1.42, 1.12, 0.92, 0.72];
const PITCH = [0.58, 0.5, 0.435, 0.358];
const BANDS = [0, 33, 64, 94, 128];
const WHITE = new THREE.Color(1, 1, 1);
const TAU = 2 * Math.PI;
const CROWN = 1.19;
const fretAt = (distance: number) => SCALE * 2 ** (-Math.min(24, Math.round(12 * Math.log2(SCALE / distance))) / 12);

// Grain channels: long pores, sanding marks, dents and the short fibres of the cut.
// The fields are re-sampled at different scales for wood, shell and tarnished metal.
function* grainMap() {
  let seed = 0x4f00d11;
  const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
  const n = 1024, field = new Uint8Array(n * n * 4);
  for (let i = 0; i < n * n; i++) {
    if (i % 32768 === 0) yield;
    field[4 * i + 3] = random() * 256;
  }
  for (let j = 0; j < 28600; j++) {
    if (!(j % 128)) yield;
    const ch = j < 18400 ? 0 : j < 20900 ? 1 : 2;
    const x = n * random(), y = n * random();
    const angle = ch === 0 ? (random() - 0.5) * 0.017 : ch === 1 ? 1.43 + random() * 0.6 : random() * TAU;
    const dx = Math.sin(angle), dy = Math.cos(angle);
    const width = ch === 2 ? 0.53 + 2.4 * random() ** 5 : random() + 0.39;
    const extent = 3 + [91, 146, 12][ch] * random() ** 3;
    const strength = 54 + random() * 201;
    for (let k = 0; k <= extent; k++) {
      const edge = strength * Math.sin(k * Math.PI / extent) * (0.56 + 0.44 * random());
      for (let w = -Math.ceil(width); w <= width; w++) {
        const u = Math.floor(x + dx * k + dy * w) & (n - 1);
        const v = Math.floor(y + dy * k - dx * w) & (n - 1);
        const at = 4 * (v * n + u) + ch;
        field[at] = Math.max(field[at], edge * Math.max(0, 1 - w * w / (width * width)));
      }
    }
  }
  const map = new THREE.DataTexture(field, n, n);
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.magFilter = THREE.LinearFilter;
  map.minFilter = THREE.LinearMipMapLinearFilter;
  map.generateMipmaps = map.needsUpdate = true;
  return map;
}
const surface = sceneModel(grainMap);

function bell(x: Scalar, width: number) {
  const u = x.div(width);
  return exp(u.mul(u).negate());
}
function glow(p: Vector2, x: number, y: number, r: number) {
  const d = length(p.sub(vec2(x, y))).div(r).toVar();
  return oneMinus(smoothstep(0.79, 1.09, d)).mul(0.78).add(bell(d, 1.6).mul(0.48));
}

/** Looking down the neck. The four moving centre lines also drive the
 * light occlusion on the fingerboard and the reflected lines on each fret. */
export class BasslineScene implements VizScene {
  static readonly prepare = surface.prepare;
  readonly name = 'BASSLINE';
  readonly group = new THREE.Group();
  readonly rgbShiftFactor = 0.041;
  readonly fogNear = 30;
  readonly fogFar = 196;
  private readonly reaction = new Reaction();
  private readonly grain = surface.get();
  private readonly main = uniform(new THREE.Color());
  private readonly side = uniform(new THREE.Color());
  private readonly hot = uniform(new THREE.Color());
  private readonly fade = uniform(1);
  private readonly drive = uniform(new THREE.Vector2());
  private readonly slap = uniform(new THREE.Vector3());
  private readonly focus = uniform(48);
  private readonly plate: THREE.Material;
  private readonly ambient = new THREE.BufferAttribute(new Float32Array(12), 3);
  private readonly position = new THREE.BufferAttribute(new Float32Array(4 * SAMPLES * 2 * 3), 3);
  private readonly motion = new THREE.BufferAttribute(new Float32Array(4 * SAMPLES * 2 * 2), 2);
  private readonly centres = new Uint8Array(SAMPLES * 8);
  private readonly occluders = new THREE.DataTexture(this.centres, SAMPLES, 2);
  private readonly energy = new Float64Array(4);
  private previous = -Infinity;
  private drops = 0;
  private snares = 0;
  private run = -Infinity;
  private start = 202;
  private end = 202;
  private along = 202;
  private dive = 0;
  private impact = 0;

  constructor() {
    this.occluders.magFilter = this.occluders.minFilter = THREE.LinearFilter;
    const board = screenPlate('BASSLINE fingerboard', () => this.fingerboard(), 10);
    this.plate = board.material as THREE.Material;
    this.plate.blending = THREE.NoBlending;
    board.geometry.setAttribute('color', this.ambient.setUsage(THREE.DynamicDrawUsage));
    this.group.add(board, this.strings());
  }

  private fingerboard() {
    const ray = screenRay(), eye = cameraPosition;
    const view = ray.xy.div(ray.z.negate()).toVar();
    const room = view.add(vec2(eye.x.mul(0.00072), eye.y.mul(0.00057))).toVar();
    const lamp = this.drive.x, rush = this.drive.y;
    const rack = room.add(vec2(rush.mul(0.08), room.x.mul(-0.17))).toVar();
    const rear = glow(rack, -0.29, 0.186, 0.067).mul(0.22).add(glow(rack, -0.17, 0.178, 0.041).mul(0.35))
      .add(glow(rack, -0.091, 0.169, 0.034).mul(0.22));
    const flag = smoothstep(0.002, 0.045, abs(rack.x.add(rack.y.mul(0.7)).add(0.13)));
    const fill = varying(attribute<'vec3'>('color', 'vec3')).mul(0.0024);
    const falloff = room.y.add(room.x.mul(0.19)).sub(0.051).toVar();
    const halo = bell(falloff, 0.092).mul(bell(room.x.sub(0.22), 0.34));
    const bar = glow(room, 0.222, 0.055, 0.031).mul(0.286)
      .add(glow(room, 0.298, 0.049, 0.037).mul(0.153)).add(glow(room, 0.341, 0.031, 0.023).mul(0.07));
    const bounce = glow(room, -0.222, 0.01, 0.028).add(glow(room, -0.28, 0.026, 0.058).mul(0.36));
    const back = this.main.mul(halo.mul(0.13).add(bar).mul(lamp))
      .add(this.side.mul(bounce.mul(0.251).add(rear.mul(flag).mul(lamp)))).add(fill).toVar();
    const haze = bell(room.y.sub(0.16).add(room.x.mul(0.3)), 0.094).mul(bell(room.x.add(0.11), 0.24));
    back.addAssign(this.main.mul(haze.mul(rush.mul(0.075).add(0.018))));
    // The four pegs are behind the nut, far outside the macro lens's focal plane.
    const peg = room.mul(eye.z.add(1040)).toVar();
    const post = abs(fract(peg.x.add(9).div(18)).sub(0.5)).toVar();
    const bridge = oneMinus(smoothstep(19, 47, abs(peg.x))).mul(oneMinus(smoothstep(4, 25, peg.y)));
    const reflection = bell(peg.y.sub(12), 11).mul(bell(post, 0.26));
    back.assign(mix(back, mix(this.hot, this.side, 0.54).mul(reflection.mul(0.158).add(0.016)), bridge));

    // Intersect the tangent plane at fret height first, then find the first crown
    // behind that point. Semitone spacing is geometric, even during the dolly.
    const slope = view.y.negate().max(0.0001).toVar();
    const base = eye.y.div(slope).min(1300).toVar();
    const s = base.sub(eye.z).toVar(), x = eye.x.add(view.x.mul(base)).toVar();
    const entry = eye.y.sub(CROWN).sub(0.204).div(slope).sub(eye.z).toVar();
    const fret = floor(log2(float(SCALE).div(entry.max(1))).mul(12)).clamp(0, 24).toVar();
    const crown = exp2(fret.div(-12)).mul(SCALE).toVar();
    const reach = crown.add(eye.z).toVar();
    const y = s.sub(crown).mul(slope).div(CROWN).toVar();
    const height = y.clamp(0, 1).toVar();
    const px = fwidth(view.y).max(0.00001).toVar();
    const coc = abs(reach.div(this.focus).sub(1)).mul(0.193).add(reach.mul(px)).add(0.028).toVar();
    // Passing a fret at full speed takes less than one film frame. Integrate
    // its return towards a broad, dim reflection inside the near focus limit.
    const close = oneMinus(smoothstep(2.5, 23, reach)).mul(rush).toVar();
    const shutter = oneMinus(smoothstep(6, 37, base)).mul(rush).toVar();
    const soft = smoothstep(0.18, 0.96, coc).toVar();
    const roll = coc.min(0.165);
    const visible = smoothstep(coc.negate(), coc, y.add(slope.mul(0.51)))
      .mul(oneMinus(smoothstep(oneMinus(roll), roll.add(1), y)))
      .mul(smoothstep(0.32, 4, reach)).toVar();
    const fx = eye.x.add(view.x.mul(reach)).toVar();
    const lookup = crown.div(SCALE).mul(DIVISIONS / SAMPLES).add(0.5 / SAMPLES);
    const wx = texture(this.occluders, vec2(lookup, 0.25)).mul(60).sub(30).toVar();
    const wy = texture(this.occluders, vec2(lookup, 0.75)).mul(10).toVar();
    const holes = abs(wx.sub(wy.mul(0.63)).sub(fx)).toVar();
    const dist = holes.x.min(holes.y).min(holes.z.min(holes.w));
    // Evaluate the occlusion on the wood at the wood hit, including the
    // intermediate gap between the nearest fret and the following crown.
    const uv = s.div(SCALE).mul(DIVISIONS / SAMPLES).add(0.5 / SAMPLES);
    const feet = texture(this.occluders, vec2(uv, 0.25)).mul(60).sub(30);
    const drop = texture(this.occluders, vec2(uv, 0.75)).mul(6.3);
    const onWood = abs(feet.sub(drop).sub(x)).toVar();
    const shadow = smoothstep(0.23, 3.21, onWood.x.min(onWood.y).min(onWood.z.min(onWood.w))).mul(0.67).add(0.33);
    const shade = smoothstep(0.27, 2.36, dist).mul(0.71).add(0.29).toVar();
    const grooves = abs(wx.sub(fx)).toVar();
    const notch = grooves.x.min(grooves.y).min(grooves.z.min(grooves.w));
    const streak = bell(notch, 1.37).toVar();

    // Oil darkens the open grain. Pores run down the board, the sanding
    // scratches run across it. Let the footprint filter both independently.
    const p = vec2(x, s).toVar();
    const ripple = texture(this.grain, p.mul(vec2(0.0014, 0.00009))).a.sub(0.5).toVar();
    const warp = x.add(sin(s.mul(0.043).add(x.mul(0.14))).mul(0.19)).add(ripple.mul(0.18)).toVar();
    const wood = texture(this.grain, vec2(warp.mul(0.021), s.mul(0.012)), null, shutter.mul(3.3)).toVar();
    const grain = texture(this.grain, vec2(warp.mul(0.009), s.mul(0.00074)), null, shutter.mul(2.1)).toVar();
    const raw = grain.a.mul(0.53).add(wood.a.mul(0.34)).add(0.27).mul(oneMinus(wood.r.mul(0.8))).toVar();
    const width = float(31.5).sub(s.mul(0.011));
    const margin = width.sub(abs(x)).toVar();
    const edge = bell(margin.sub(0.73), 0.49);
    const cell = log2(float(SCALE).div(s.max(1))).mul(12).toVar();
    const key = floor(cell).add(1).toVar();
    const centre = exp2(key.sub(0.618).div(-12)).mul(SCALE);
    const double = oneMinus(smoothstep(0, 0.5, abs(fract(key.div(12).add(0.5)).sub(0.5)).mul(12)));
    const dots = abs(fract(key.div(12)).sub(0.5)).mul(12);
    const single = smoothstep(0.1, 0.6, fract(key.div(2)).mul(2)).mul(oneMinus(smoothstep(3.5, 4.1, dots)));
    const r = length(vec2(abs(x).sub(width.mul(double).mul(0.46)), s.sub(centre))).toVar();
    const rim = fwidth(r).max(0.09).add(soft).add(shutter.mul(0.89)).min(2);
    const dotMark = oneMinus(smoothstep(float(2.65).sub(rim), rim.add(2.65), r)).mul(single.max(double)).toVar();
    const shard = texture(this.grain, p.mul(vec2(0.0084, 0.0037))).a.toVar();
    const pearl = texture(this.grain, p.mul(vec2(0.0028, 0.00098))).a.toVar();
    // Elongate the reflection across the oily finger wear between the two
    // centre wires. Pores and scuffs expose the darker fibres below.
    const strip = x.sub(4.2).add(base.mul(0.045)).add(grain.a.mul(1.76)).toVar();
    const silky = raw.mul(0.41).add(0.49).sub(wood.r.mul(0.28));
    const oily = bell(strip.add(ripple.mul(2.56)), 7.13).mul(silky).mul(bell(base.sub(51), 39));
    const polished = bell(x.sub(11), 6.8).mul(raw).mul(0.89).add(bell(x.add(13), 9).mul(0.136)).mul(shadow);
    const wear = mix(this.main, this.hot, 0.33).mul(polished.mul(0.185).add(edge.mul(0.17)));
    const fingerboard = mix(this.side, this.hot, 0.35).mul(raw.mul(0.114))
      .add(wear).add(mix(this.main, this.hot, 0.08).mul(oily.mul(0.303).mul(shadow))).mul(oneMinus(wood.b.mul(0.8))).add(this.side.mul(wood.g.mul(0.39))).toVar();
    const patch = pearl.mul(0.093).add(shard.mul(0.106)).add(raw.mul(0.067)).add(0.062);
    const seam = bell(r.sub(2.45), 0.113).mul(oneMinus(shutter));
    const inlay = mix(this.side, this.hot, 0.51).mul(patch.mul(shadow.mul(0.35).add(1.07).mul(oneMinus(rush.mul(0.44)))))
      .mul(oneMinus(seam.mul(0.81))).add(this.hot.mul(bell(r.sub(2.13), 0.058).mul(0.098).mul(oneMinus(shutter))));
    fingerboard.assign(mix(fingerboard, inlay, dotMark));
    const fromFret = abs(fract(cell.add(0.5)).sub(0.5)).mul(s).mul(Math.LN2 / 12);
    fingerboard.mulAssign(smoothstep(0.13, 3.1, fromFret).mul(0.66).add(0.34));

    const detail = texture(this.grain, vec2(fx.mul(0.026), crown.mul(0.0097).add(height.mul(0.057)))).toVar();
    const rough = texture(this.grain, vec2(fx.mul(0.003), crown.mul(0.043))).a.toVar();
    const h = height.add(detail.a.sub(0.5).mul(0.047)).add(rough.mul(0.063)).add(streak.mul(0.096)).toVar();
    const pool = bell(fx.sub(10).add(sin(crown.mul(0.074)).mul(6)), 9.2);
    const source = pool.mul(0.68).add(0.119).mul(shade).mul(rough.mul(0.43).add(0.65));
    const j = bell(h.sub(0.862), 0.087).mul(source).mul(0.72)
      .add(bell(h.sub(0.922), 0.042).mul(bell(fx.sub(15), 4.6)).mul(0.37).mul(shade));
    const tarnish = oneMinus(detail.b.mul(0.78)).mul(rough.mul(0.59).add(0.55)).mul(oneMinus(streak.mul(0.67)));
    const nickel = mix(this.main, this.hot, 0.57).mul(bell(height.sub(0.84), 0.32).mul(source).mul(0.45)
      .add(mix(j, source.mul(0.16), soft))).add(this.side.mul(bell(h.sub(0.21), 0.13).mul(0.165)))
      .add(this.hot.mul(0.033).mul(rough)).mul(tarnish).toVar();
    const flash = bell(fx.sub(this.slap.z), 1.84).mul(bell(h.sub(0.84), 0.14));
    const contact = bell(crown.sub(this.slap.x), 1.6).mul(this.slap.y).mul(flash);
    nickel.addAssign(this.hot.mul(contact.mul(1.82)).add(this.main.mul(contact)));
    const scatter = mix(this.main, this.hot, 0.39)
      .mul(bell(height.sub(0.73), 0.42).mul(pool.mul(0.104).add(0.069)).add(0.027));
    const blurred = mix(nickel, scatter, close);
    const face = mix(fingerboard, blurred, visible).toVar();
    const depth = mix(base, reach, visible.mul(oneMinus(soft))).toVar();
    const far = smoothstep(82, 193, depth.mul(rush.mul(1.38).add(1))).toVar();
    const mist = this.main.mul(bell(view.x.sub(0.068), 0.095).mul(0.198)).add(this.side.mul(0.093));
    const neck = mix(face, mist, far).mul(lamp).add(this.main.mul(rush.mul(0.036)));
    const neckWidth = mix(margin, float(31.5).sub(crown.mul(0.011)).sub(abs(fx)), visible.mul(oneMinus(far)));
    const taper = far.mul(12).add(soft.mul(4.3)).add(1.61);
    const bounds = smoothstep(taper.negate(), taper, neckWidth).mul(oneMinus(smoothstep(670, SCALE, s)));
    return vec4(ceiling(mix(back, neck, bounds), 0.22), this.fade);
  }

  private strings() {
    const geo = new THREE.BufferGeometry();
    const index: number[] = [];
    const profile = new THREE.BufferAttribute(new Float32Array(4 * SAMPLES * 2 * 3), 3);
    for (let k = 0; k < 4; k++) {
      for (let j = 0; j < SAMPLES; j++) {
        const i = 2 * (k * SAMPLES + j);
        profile.setXYZ(i, -1, GAUGE[k], PITCH[k]);
        profile.setXYZ(i + 1, 1, GAUGE[k], PITCH[k]);
        if (j < DIVISIONS) index.push(i, i + 1, i + 2, i + 2, i + 1, i + 3);
      }
    }
    geo.setIndex(index);
    geo.setAttribute('position', this.position.setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('shutter', this.motion.setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('wire', profile);
    const metal = new THREE.MeshBasicNodeMaterial({
      transparent: true, side: THREE.DoubleSide, forceSinglePass: true, fog: false, depthWrite: false, depthTest: false,
    });
    metal.name = 'BASSLINE roundwounds';
    const section = varyingProperty('vec4', 'wireSection');
    const scale = varyingProperty('vec4', 'wireAlong');
    const axis = varyingProperty('vec2', 'wireAxis');
    metal.vertexNode = Fn(() => {
      const wire = attribute<'vec3'>('wire', 'vec3'), motion = attribute<'vec2'>('shutter', 'vec2');
      const p = positionGeometry, d = cameraPosition.sub(p).toVar();
      const h = length(d.xy).max(0.13).toVar();
      const face = d.xy.div(h);
      const width = motion.x.add(abs(d.z.div(this.focus).sub(1)).mul(0.23)).add(0.032);
      const offset = width.mul(1.54).add(wire.y).mul(wire.x);
      const pos = p.xy.add(vec2(face.y.negate(), face.x).mul(offset));
      axis.assign(face);
      section.assign(vec4(offset, width, wire.y, wire.z));
      scale.assign(vec4(p.z.negate(), d.z, h, motion.y));
      const clip = cameraProjectionMatrix.mul(cameraViewMatrix.mul(vec4(pos, p.z, 1)));
      // The scene uses its own occlusion. The string can run beyond the
      // usual 200-unit far plane and the camera travels inside that span.
      return vec4(clip.xy, 0, clip.w);
    })();
    metal.fragmentNode = Fn(() => {
      const q = section.x, width = section.y, radius = section.z;
      const dist = scale.y, softness = width.div(radius).toVar();
      const span = width.add(fwidth(q).min(0.24)).toVar();
      const mask = smoothstep(span.negate(), span, radius.sub(q))
        .sub(smoothstep(span.negate(), span, q.negate().sub(radius))).toVar();
      const side = q.div(radius.add(width.mul(0.38))).clamp(-0.999, 0.999).toVar();
      const front = sqrt(oneMinus(side.mul(side))).toVar();
      const n = vec2(axis.x.mul(front).sub(axis.y.mul(side)), axis.y.mul(front).add(axis.x.mul(side))).toVar();
      // The visible surface of the winding lies *ahead* of its centreline along
      // this grazing ray. Follow the helical groove back to that surface.
      const z = scale.x.sub(front.mul(radius).mul(dist).div(scale.z.max(1.8))).toVar();
      const groove = z.div(section.w).add(asin(side).div(TAU)).toVar();
      const phase = fract(groove).mul(TAU).toVar();
      const freq = fwidth(groove);
      const shutter = oneMinus(this.drive.y.mul(0.74));
      const crisp = oneMinus(smoothstep(0.136, 0.44, freq))
        .mul(oneMinus(smoothstep(0.069, 0.59, softness))).mul(shutter).toVar();
      const curl = sin(phase).mul(crisp);
      const shine = cos(phase).mul(crisp).mul(0.59).add(0.81).toVar();
      const scuff = texture(this.grain, vec2(z.mul(0.017), side.mul(0.095)), null, this.drive.y.mul(1.87)).toVar();
      const wear = scuff.a.mul(0.46).add(0.76).mul(oneMinus(scuff.r.mul(0.67)));
      const key = dot(n, vec2(0.833, 0.553)).add(curl.mul(0.115)).add(scuff.a.sub(0.5).mul(0.06)).toVar();
      const hair = bell(key.sub(0.975), 0.026).mul(oneMinus(smoothstep(0.09, 0.41, softness)));
      const broad = bell(key.sub(0.965), 0.135);
      const dark = bell(key.add(0.72), 0.21);
      const light = bell(z.sub(cameraPosition.z.negate()).sub(50), 33).mul(0.68).add(0.165);
      const strip = this.main.mul(broad.mul(0.36).add(0.029)).add(this.hot.mul(hair.mul(1.21).add(broad.mul(0.25))));
      const sky = dot(n, vec2(-0.445, 0.895));
      const rimBox = bell(sky.sub(0.918), 0.056).mul(bell(side.add(0.53), 0.49));
      const wall = this.side.mul(dark.mul(0.51).add(bell(sky.sub(0.97), 0.066).mul(0.38)).add(0.057))
        .add(mix(this.main, this.hot, 0.61).mul(rimBox.mul(0.66).mul(light)));
      const rim = abs(side);
      const edge = this.hot.mul(bell(rim.sub(0.93), 0.035).mul(0.51)).add(this.main.mul(0.14));
      const sparkle = bell(cos(phase).sub(0.89), 0.27).mul(crisp).mul(0.42).mul(key.max(0))
        .mul(oneMinus(smoothstep(0.068, 0.22, freq)));
      const lobe = strip.mul(light).add(wall).mul(shine).mul(wear)
        .add(edge.mul(smoothstep(0.71, 0.91, rim))).add(this.hot.mul(sparkle)).toVar();
      const steel = mix(this.main, this.hot, 0.42).mul(0.36).add(this.side.mul(0.061));
      const wire = mix(lobe, steel.mul(0.71), smoothstep(0.24, 1.12, softness));
      const rimLight = bell(key.sub(0.8), 0.069).add(bell(key.add(0.84), 0.034).mul(0.37));
      const gleam = bell(side.sub(0.4), 0.17).mul(0.67).add(0.038);
      const hit = mix(this.main, this.hot, 0.37).mul(scale.w).mul(rimLight.mul(0.82).add(gleam)).mul(shine).mul(0.78);
      const a = mask.mul(oneMinus(smoothstep(160, 417, dist))).mul(this.fade);
      return vec4(wire.mul(this.drive.x).add(hit), a);
    })();
    const mesh = new THREE.Mesh(geo, metal);
    mesh.renderOrder = 11;
    mesh.frustumCulled = false;
    return mesh;
  }

  private vibrate(frame: VizFrame, time: number) {
    const { kickAge, snareAge } = this.reaction;
    const attack = ease(0, 0.025, kickAge) * Math.exp(-kickAge * 5.8);
    const slap = ease(0, 0.061, snareAge) * (1 - ease(0.075, 0.19, snareAge));
    const slapLight = ease(0.02, 0.062, snareAge) * Math.exp(-Math.max(0, snareAge - 0.062) * 32);
    const front = this.along + 6 + 757 * kickAge;
    const motion = this.motion, pos = this.position;
    for (let k = 0; k < 4; k++) {
      let power = 0;
      const last = Math.min(BANDS[k + 1], frame.spectrum.length);
      for (let j = BANDS[k]; j < last; j++) power += frame.spectrum[j] ** 2;
      const band = frame.playing ? Math.sqrt(power / (BANDS[k + 1] - BANDS[k])) : 0;
      this.energy[k] = band;
      // Long exposure integrates the fast vibration over many positions. Only
      // the slow beat between close modes and the attack move the centre line.
      const phase = TAU * ((time * (2.14 + k * 0.77)) % 1) + 1.34 * k;
      const swing = Math.sin(phase), other = Math.cos(phase * 2 + 0.5);
      const bass = k === 0 ? frame.bass * 0.74 : 0;
      const treble = k === 3 ? frame.high : 0;
      const drive = band * (2.7 - k * 0.32) + bass;
      const radius = GAUGE[k];
      for (let j = 0; j < SAMPLES; j++) {
        const u = j / DIVISIONS, s = u * SCALE;
        const node = Math.sin(Math.PI * u), partial = Math.sin(Math.PI * 3 * u);
        const modal = drive * (node * swing * 0.59 + 0.24 * other * partial)
          + treble * Math.sin(9 * Math.PI * u) * other * 0.36;
        const t = (s - front) / 57;
        const hit = k === 0 && t * t < 12 ? Math.exp(-t * t) * node * attack : 0;
        const pull = hit * 4.56 * Math.cos(t * 3.5);
        const bend = k === 2 ? Math.exp(-(((s - this.impact) / 51) ** 2)) * ease(0, 0.13, Math.min(u, 1 - u)) : 0;
        const x = (17.3 - u * 5.78) * (k - 1.5) + modal + pull;
        const gap = Math.max(0, (1.93 * (1 - u) + 0.25) + node * 0.23 * drive * Math.cos(phase)
          + partial * 0.23 * modal + hit * 1.68);
        const y = CROWN + radius + gap * (1 - bend * slap);
        const blur = (node * 0.28 + Math.abs(partial) * 0.082) * drive
          + 0.15 * hit + 0.138 * treble * Math.abs(partial) + 0.14 * bend * slap;
        const bright = hit * 1.07 * Math.exp(-kickAge * 1.41) + 0.66 * slapLight * bend + treble * Math.abs(partial) * 0.26;
        const i = 2 * (k * SAMPLES + j);
        pos.setXYZ(i, x, y, -s);
        pos.setXYZ(i + 1, x, y, -s);
        motion.setXY(i, blur, bright);
        motion.setXY(i + 1, blur, bright);
        const ix = 4 * j + k;
        this.centres[ix] = Math.round(255 * (x + 30) / 60);
        this.centres[ix + 4 * SAMPLES] = Math.round(255 * y / 10);
      }
    }
    this.slap.value.set(this.impact, slapLight, pos.getX(2 * (2 * SAMPLES + Math.round(this.impact / 2))));
    this.occluders.needsUpdate = pos.needsUpdate = motion.needsUpdate = true;
  }

  update(frame: VizFrame, time: number, colors: SceneColors, fade: number) {
    this.reaction.update(frame, time);
    const hit = this.reaction, dt = time - this.previous;
    if (dt < 0 || dt > 0.105 || dt > frame.dt * 2 + 0.001) {
      this.end = this.start = this.along = 202;
      this.run = -Infinity;
    }
    this.previous = time;
    if (this.drops !== hit.dropCount) {
      this.drops = hit.dropCount;
      if (time - hit.dropAge - this.run >= 2) {
        this.start = this.end;
        this.end = this.start < 400 ? 526 : 202;
        this.run = time - hit.dropAge;
      }
    }
    const age = Math.min(time - this.run, 2);
    this.dive = ease(0, 0.33, age) * (1 - ease(1.51, 2, age));
    this.along = this.start + (this.end - this.start) * ease(0, 2, age);
    if (this.snares !== hit.snareCount) {
      this.snares = hit.snareCount;
      this.impact = fretAt(this.along + 52);
    }
    this.vibrate(frame, time);
    this.focus.value = 48 + Math.sin(time * 0.47) * 5 + this.dive * 17;
    this.drive.value.set(1 + 0.52 * frame.level + 0.17 * this.dive, this.dive);
    this.fade.value = fade;
    this.plate.blending = fade < 1 ? THREE.NormalBlending : THREE.NoBlending;
    level(this.main.value.copy(colors.main), 0.44);
    level(companion(this.side.value, colors.main), 0.39);
    this.hot.value.copy(colors.hot).lerp(WHITE, 0.84);
    for (let i = 0; i < 4; i++) {
      const c = i % 2 ? this.main.value : this.side.value;
      const e = (this.energy[i] + 0.15) * this.drive.value.x;
      this.ambient.setXYZ(i, e * c.r, e * c.g, e * c.b);
    }
    this.ambient.needsUpdate = true;
  }

  cameraPose(_frame: VizFrame, time: number, pose: CameraPose) {
    const up = 1 - this.dive;
    const x = up * (-4.2 + 1.94 * Math.sin(time * 0.47)) + this.dive * Math.sin(time * 2.7) * 1.86;
    const y = 2.03 + up * (10.04 + 0.88 * Math.sin(time * 0.35));
    const s = this.along + 4.76 * Math.sin(time * 0.56);
    pose.position.set(x, y, -s);
    pose.target.set(x + up * 4.7, y - 9.56 * up + this.dive * 0.3, -s - 82);
    pose.fov = 26.8 + this.dive * 12;
    pose.roll = up * (0.115 + 0.037 * Math.cos(time * 0.37)) + this.dive * Math.sin(time * 3) * 0.109;
  }
}
