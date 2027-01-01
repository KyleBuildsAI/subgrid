import * as THREE from 'three/webgpu';
import {
  abs, atan, attribute, cameraPosition, cos, dot, exp, float, floor, fract, fwidth,
  length, mix, oneMinus, sin, smoothstep, texture, uniform, varying, vec2, vec3, vec4,
} from 'three/tsl';
import type { VizFrame } from '../frame';
import { sceneModel } from '../scene-model';
import { smoothstep as ease, type CameraPose, type SceneColors, type VizScene } from '../scene-types';
import { Reaction } from './reaction';
import { ceiling, companion, level, screenPlate, screenRay, type Scalar, type Vector2 } from './screen';

const TAU = Math.PI * 2;
const WHITE = new THREE.Color(1, 1, 1);
const RACK = 105;
const SPINDLE = -19.1;
const RANGE = 1.01;

// Shared between views, generated in short batches on the first cue. The four
// channels describe surface grain, wiping arcs, loose particles and worn pits.
function* finish() {
  const size = 1024;
  const pixels = new Uint8Array(4 * size * size);
  let key = 0x5ab319;
  const rnd = () => (key = (Math.imul(key, 1664525) + 1013904223) >>> 0) / 4294967296;
  const dab = (x: number, y: number, channel: number, power: number) => {
    const i = 4 * ((Math.floor(x) & 1023) + size * (Math.floor(y) & 1023)) + channel;
    pixels[i] = Math.min(255, pixels[i] + power);
  };
  for (let i = 0; i < pixels.length; i += 4) {
    if (!(i % 65536)) yield;
    pixels[i] = rnd() * 256;
  }
  for (let i = 0; i < 14700; i++) {
    if (!(i % 100)) yield;
    let x = size * rnd(), y = size * rnd();
    const ch = i < 1740 ? 1 : i < 10400 ? 2 : 3;
    const r = 0.52 + 3.7 * rnd() ** 7;
    const run = ch === 1 ? 13 + 149 * rnd() ** 5 : ch === 2 ? r : 2.5 * r;
    let angle = rnd() * TAU;
    const bend = 0.013 * (rnd() - 0.5);
    const strength = ch === 1 ? 19 + rnd() ** 4 * 114 : 27 + rnd() * 207;
    for (let n = 0; n < run; n++) {
      const a = strength * (0.39 + 0.61 * rnd());
      if (ch === 1) {
        const u = x % 1, v = y % 1, k = a * Math.sin(n / run * Math.PI);
        dab(x, y, ch, k * (1 - u) * (1 - v));
        dab(x + 1, y, ch, k * u * (1 - v));
        dab(x, y + 1, ch, k * (1 - u) * v);
        dab(x + 1, y + 1, ch, k * u * v);
      } else {
        for (let j = 0; j < r * 1.5; j++) dab(x + rnd() * r, y + rnd() * r, ch, a);
      }
      x += Math.cos(angle);
      y += Math.sin(angle);
      angle += bend;
    }
  }
  const map = new THREE.DataTexture(pixels, size, size);
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.magFilter = THREE.LinearFilter;
  map.minFilter = THREE.LinearMipMapLinearFilter;
  map.needsUpdate = map.generateMipmaps = true;
  return map;
}
const surface = sceneModel(finish);

function falloff(d: Scalar, w: number) {
  const u = d.div(w);
  return exp(u.mul(u).negate());
}
function inside(distance: Scalar, penumbra: Scalar) {
  return oneMinus(smoothstep(penumbra.negate(), penumbra, distance));
}
function windowEdge(p: Vector2, w: number, h: number, r: number) {
  const q = abs(p).sub(vec2(w - r, h - r)).toVar();
  return length(q.max(0)).add(q.x.max(q.y).min(0)).sub(r);
}
function notch(t: Scalar) {
  return abs(fract(t.add(0.5)).sub(0.5));
}

/** A moving-coil gauge. Coordinates in millimetres, z = 0 on the scale
 * card. The pointer, cover and housing are separate optical depths. */
export class VuWallScene implements VizScene {
  static readonly prepare = surface.prepare;
  readonly name = 'VU WALL';
  readonly group = new THREE.Group();
  readonly rgbShiftFactor = 0.039;
  readonly fogNear = 42;
  readonly fogFar = 198;
  private readonly events = new Reaction();
  private readonly map = surface.get();
  private readonly main = uniform(new THREE.Color());
  private readonly side = uniform(new THREE.Color());
  private readonly hot = uniform(new THREE.Color());
  private readonly fade = uniform(1);
  private readonly movement = uniform(new THREE.Vector3());
  private readonly lamp = uniform(new THREE.Vector4());
  private readonly glass = uniform(new THREE.Vector2());
  private readonly surfaceColor = new THREE.BufferAttribute(new Float32Array(12), 3);
  private readonly material: THREE.Material;
  private readonly deflection = new Float64Array(3);
  private readonly speed = new Float64Array(3);
  private readonly demand = new Float64Array(3);
  private last = -Infinity;
  private drop = 0;

  constructor() {
    const face = screenPlate('VU WALL moving coil', () => this.picture(), 10);
    this.material = face.material as THREE.Material;
    this.material.blending = THREE.NoBlending;
    face.geometry.setAttribute('color', this.surfaceColor.setUsage(THREE.DynamicDrawUsage));
    this.group.add(face);
  }

  private picture() {
    const ray = screenRay(), eye = cameraPosition;
    const slope = ray.xy.div(ray.z.negate()).toVar();
    const plane = eye.xy.add(slope.mul(eye.z)).toVar();
    const front = plane.sub(slope.mul(9)).toVar();
    const cell = floor(front.x.div(RACK).add(0.5)).clamp(-1, 1).toVar();
    // The outer bays fold back from either side of the centre movement.
    const edgeX = front.x.sub(cell.mul(RACK / 2));
    const fan = edgeX.mul(abs(cell)).mul(float(0.48).add(abs(edgeX).mul(0.006)));
    const offset = vec2(cell.mul(RACK).sub(fan), 0);
    const at = front.sub(offset).toVar();
    const pane = at.add(slope.mul(0.78)).add(this.glass).toVar();
    const vignette = abs(cell).min(1).toVar();
    const pixel = fwidth(front.x).max(0.025).toVar();
    const blur = pixel.mul(0.71).add(vignette.mul(cell.mul(0.21).add(1.53))).toVar();
    const lod = vignette.mul(4.4).toVar();
    const sample = (p: Vector2) => texture(this.map, p, null, lod).toVar();
    const grit = sample(pane.mul(0.0101).add(0.5));
    const haze = sample(pane.mul(0.0012).add(0.241));
    // A slight bow and the bevel refract the card. Depth parallax stays
    // attached to the eye, even under the shared camera movement.
    const frame = windowEdge(at, 44, 30, 5.2).toVar();
    const bevel = falloff(frame.add(0.26), 1.15).toVar();
    const lens = pane.mul(pane.mul(vec2(0.024, 0.031)).dot(pane.mul(vec2(0.024, 0.031))).mul(0.009))
      .add(this.glass.mul(0.42)).add(slope.mul(0.48)).add(at.mul(bevel.mul(0.036).mul(oneMinus(vignette)))).toVar();
    const face = plane.sub(offset).sub(lens).toVar();
    const point = face.sub(slope.mul(2.7)).toVar();
    const turn = mix(this.movement.y, mix(this.movement.x, this.movement.z, cell.max(0)), vignette);
    const angle = turn.mul(2 * RANGE).sub(RANGE);
    const axis = vec2(sin(angle), cos(angle)).toVar();
    const cross = vec2(axis.y, axis.x.negate());
    const value = this.lamp.x.mul(oneMinus(vignette.mul(0.38))).toVar();
    const peak = this.lamp.y.mul(oneMinus(vignette.mul(0.852))), strike = this.lamp.z;
    const bulb = vec2(-18.4, -26.85);
    const pivot = vec2(0, SPINDLE);
    const stock = face.sub(pivot).toVar();
    const radius = length(stock).toVar();
    const sweep = atan(stock.x, stock.y.max(0.01)).div(2 * RANGE).add(0.5).toVar();
    const paper = sample(face.mul(0.016));
    const age = sample(face.mul(0.00037).add(0.458));
    const fibre = sample(face.mul(vec2(0.0143, 0.0067)).add(0.134));
    const edge = windowEdge(plane.sub(offset).sub(slope.mul(5.6)), 44, 30, 5.2);
    const aperture = smoothstep(-2.1, 5.4, edge.negate()).mul(0.86).add(0.09)
      .mul(smoothstep(-0.36, 2.88, frame.negate()).mul(0.79).add(0.21));
    const stain = age.r.mul(0.097).add(fibre.r.mul(0.106)).add(paper.r.mul(0.119)).add(0.84)
      .mul(oneMinus(paper.a.mul(0.62))).mul(oneMinus(fibre.g.mul(0.48))).toVar();
    const room = varying(attribute<'vec3'>('color', 'vec3')).mul(0.006);
    const key = face.sub(bulb).toVar();
    const light = oneMinus(smoothstep(8, 87, length(key.mul(vec2(0.81, 1))))).toVar();
    const spot = falloff(length(key), 8.2).toVar();
    const cove = falloff(face.x.add(5), 36).mul(falloff(face.y.sub(5), 29));
    const cream = mix(this.main, this.hot, 0.38);
    const white = mix(this.side, this.hot, 0.67);
    const span = key.y.max(0).mul(0.74).add(7);
    const cone = oneMinus(smoothstep(0.54, 1.22, abs(key.x.sub(key.y.mul(0.31))).div(span)))
      .mul(falloff(key.y, 41));
    // Shade the sector screened from the lamp by the coil housing.
    const screen = smoothstep(-7, 29, face.x).mul(oneMinus(smoothstep(4, 28, abs(key.y.sub(key.x.mul(0.42))))));
    const field = mix(this.side, this.main, light).mul(light.mul(0.107).add(0.047))
      .add(cream.mul(light.mul(0.107))).add(white.mul(cove.mul(0.116)))
      .add(this.side.mul(spot.mul(0.713).add(cone.mul(0.225))))
      .mul(oneMinus(screen.mul(0.495))).add(white.mul(falloff(radius.sub(36), 7.76).mul(0.072)));
    const card = field.mul(stain).mul(aperture).mul(value).toVar();
    // Keep the broad card below the 0.3 bloom threshold while leaving
    // the filament, jewel and glass highlights free to bloom.
    const luminance = dot(card, vec3(0.2126, 0.7152, 0.0722)).toVar();
    const excess = luminance.sub(0.142).max(0);
    card.mulAssign(oneMinus(excess.mul(excess).div(excess.add(0.128)).div(luminance.max(0.001))));

    // Hand-set major divisions over a tapered minor scale. Paper shows
    // through the black print at rubbed spots, especially at the right stop.
    const t = sweep.mul(float(1.24).sub(sweep.mul(0.24))).mul(40).toVar();
    const distance = radius.mul(0.0505);
    const major = oneMinus(smoothstep(0.28, 0.39, notch(t.mul(0.2)).mul(5))).toVar();
    const middle = oneMinus(smoothstep(0.24, 0.31, notch(t.mul(0.4)).mul(2.5)));
    const ticks = inside(notch(t).mul(distance).sub(major.mul(0.146).add(0.109)), blur)
      .mul(inside(abs(radius.sub(38.27)).sub(major.mul(1.96).add(middle.mul(0.4)).add(1.4)), blur));
    const guide = inside(abs(radius.sub(34.46)).sub(0.127), blur);
    const outer = inside(abs(radius.sub(43.02)).sub(0.214), blur);
    const inner = inside(abs(radius.sub(31.72)).sub(0.061), blur);
    const fine = inside(notch(sweep.mul(50)).mul(radius.mul(0.0404)).sub(0.067), blur)
      .mul(inside(abs(radius.sub(32.37)).sub(0.61), blur));
    const ends = inside(abs(sweep.sub(0.5)).sub(0.504).mul(74), blur);
    const fineFocus = oneMinus(smoothstep(0.098, 0.254, pixel)).mul(oneMinus(vignette)).toVar();
    const fadeLines = fineFocus.mul(0.78).add(0.22);
    const mark = ticks.max(guide).max(inner.max(fine).mul(fadeLines)).max(outer).mul(ends).toVar();
    const redline = inside(abs(radius.sub(45.58)).sub(1.57), blur)
      .mul(inside(abs(sweep.sub(0.863)).sub(0.144).mul(93), blur)).toVar();
    const gritLoss = oneMinus(paper.b.mul(0.73).add(paper.g.mul(0.57)).min(0.93));
    card.assign(mix(card, this.side.mul(stain).mul(value).mul(0.279), redline.mul(gritLoss)));
    card.mulAssign(oneMinus(mark.mul(gritLoss).mul(0.986)));
    card.mulAssign(oneMinus(falloff(radius.sub(14), 4.5).mul(0.18)));

    // Project the needle back onto the paper from the off-centre bulb.
    // Shadow gets softer toward the tip where the wire sits higher.
    const cast = stock.sub(pivot.sub(bulb).mul(0.204)).toVar();
    const across = dot(cast, cross);
    const along = dot(cast, axis);
    const shade = falloff(across.div(radius.mul(0.036).add(blur).add(0.63)), 1)
      .mul(smoothstep(-3, 6, along)).mul(oneMinus(smoothstep(49, 54, along)));
    card.mulAssign(oneMinus(shade.mul(0.5)));
    const foot = point.sub(pivot).toVar();
    const u = dot(foot, axis).toVar(), v = dot(foot, cross).toVar();
    const half = float(0.84).sub(u.mul(0.012)).add(oneMinus(smoothstep(8, 12, u)).mul(0.51))
      .sub(smoothstep(43.78, 45.22, u).mul(0.19));
    const needle = inside(abs(v).sub(half), blur)
      .mul(inside(abs(u.sub(20.46)).sub(24.68), blur)).toVar();
    const paint = this.main.mul(0.017).add(this.hot.mul(0.008));
    const stripe = inside(abs(v).sub(half.mul(0.71)), blur).mul(smoothstep(37.7, 38.1, u));
    const enamel = mix(paint, white.mul(value.mul(0.46).add(0.17)).mul(stain), stripe);
    const highlight = falloff(v.add(half).sub(0.09), 0.071).mul(fadeLines);
    const line = enamel.add(white.mul(highlight.mul(0.29).mul(oneMinus(u.div(56)))));
    card.assign(mix(card, line, needle));

    // Set a tangent stop at full throw. Project the stem and its cap
    // separately, so the contact does not float when the eye moves.
    const run = 42.7, clearance = 1.03 + 0.84 - run * 0.012;
    const dx = Math.sin(RANGE), dy = Math.cos(RANGE);
    const stem = point.sub(vec2(dx * run + dy * clearance, SPINDLE + dy * run - dx * clearance)).toVar();
    const pinTop = stem.sub(slope.mul(0.87)).toVar();
    const stop = length(pinTop).toVar();
    const pin = this.side.mul(0.067).add(white.mul(falloff(pinTop.x.add(0.43), 0.23).mul(0.32)))
      .add(this.hot.mul(falloff(stop.sub(0.87), 0.131).mul(smoothstep(-0.72, 0.18, pinTop.y.negate())).mul(fadeLines).mul(0.53)));
    const barrel = mix(paint, pin, inside(stop.sub(1.03), blur));
    const shadow = falloff(length(stem.sub(vec2(1.52, 0.86))), 2.81);
    card.mulAssign(oneMinus(shadow.mul(oneMinus(needle)).mul(0.67)));
    card.assign(mix(card, barrel, inside(stop.min(length(stem.add(slope.mul(1.43)))).sub(1.03), blur)));

    // Turned pivot cap with a brushed shoulder and a slotted zero adjuster.
    const hub = point.sub(slope.mul(1.6)).sub(pivot).toVar();
    const ring = length(hub).toVar(), radial = hub.div(ring.max(0.001)).toVar();
    const castHub = length(stock.sub(vec2(4.1, 2.2)));
    card.mulAssign(smoothstep(5.6, 13.6, castHub).mul(0.78).add(0.22));
    const litArc = dot(radial, vec2(-0.901, -0.431)).toVar();
    const glint = falloff(litArc.sub(0.958), 0.088).add(falloff(litArc.add(0.821), 0.104).mul(0.5));
    const wheel = falloff(ring.sub(7.51), 0.39).add(falloff(ring.sub(6.87), 0.12).mul(0.41))
      .add(falloff(ring.sub(3.93), 0.36).mul(0.67)).mul(glint.add(0.09));
    const tool = cos(ring.mul(17.2)).mul(0.14).mul(fineFocus).add(1);
    const knurl = cos(atan(hub.y, hub.x).mul(92)).mul(fineFocus).mul(0.42).add(0.56);
    const shoulderGrip = falloff(ring.sub(5.78), 0.7).mul(knurl);
    const keyway = dot(hub, vec2(0.716, -0.698)).toVar();
    const head = falloff(litArc.add(0.306), 0.18).mul(0.31).add(falloff(litArc.sub(0.47), 0.42).mul(0.119))
      .add(falloff(keyway.sub(0.5), 0.086).mul(0.36)).mul(inside(ring.sub(3.65), blur));
    const dome = white.mul(wheel.mul(0.87))
      .add(mix(this.main, this.side, 0.43).mul(shoulderGrip.mul(glint.mul(0.36).add(0.15))))
      .add(this.hot.mul(head));
    const slit = inside(abs(keyway).sub(0.44), blur).mul(inside(ring.sub(3.38), blur));
    const sharp = dome.mul(tool).mul(stain).mul(oneMinus(slit.mul(0.96)));
    const defocused = white.mul(falloff(ring.sub(6.8), 1.98).mul(glint.mul(0.14).add(0.05)).add(0.047));
    const cover = mix(defocused, sharp, fineFocus).mul(value).add(this.main.mul(0.018));
    card.assign(mix(card, cover, inside(ring.sub(8.17), blur)));

    // Filament under the lip and a separate prismatic peak lamp.
    const wire = point.sub(bulb).toVar();
    const capsule = windowEdge(wire, 6.3, 1.83, 1.73).toVar();
    const filament = abs(wire.y.add(sin(wire.x.mul(9)).mul(0.24))).add(abs(wire.x).sub(4.54).max(0));
    const coil = mix(falloff(filament, 0.23).mul(4.39), falloff(wire.y, 1.39).mul(0.68), vignette);
    const lightGuide = falloff(capsule.sub(0.17), 0.216).mul(0.14)
      .add(falloff(wire.y, 0.91).mul(0.32)).add(coil);
    const bulbColor = this.side.mul(0.22).add(white.mul(lightGuide.mul(value)));
    const well = this.main.mul(0.014).add(white.mul(falloff(capsule.sub(0.9), 0.19).mul(0.31)
      .mul(smoothstep(-0.3, 2, wire.y.negate()))));
    card.mulAssign(smoothstep(-0.72, 3.49, capsule).mul(0.75).add(0.25));
    card.assign(mix(card, mix(well, bulbColor, inside(capsule, blur)), inside(capsule.sub(1.34), blur)));
    const jewel = point.sub(vec2(34.2, 20.8)).toVar();
    const jr = length(jewel).toVar();
    const facet = cos(atan(jewel.y, jewel.x).mul(18)).mul(0.27).mul(fadeLines).add(0.69);
    const lensColor = this.side.mul(facet.mul(peak.mul(2.2).add(0.21)))
      .add(this.hot.mul(falloff(jr, 1.94).mul(peak.mul(2.44))))
      .add(this.hot.mul(falloff(length(jewel.add(vec2(0.96, 1.3))), 0.51).mul(0.89)));
    const brightRim = mix(falloff(jr.sub(3.64), 0.193), falloff(jr.sub(3.64), 0.93).mul(0.33), vignette);
    const chrome = white.mul(brightRim.mul(smoothstep(-0.4, 2.4, jewel.y.negate())).mul(0.79));
    card.mulAssign(smoothstep(2.78, 6.65, length(jewel.sub(vec2(1.4, 1.65)))).mul(0.72).add(0.28));
    card.assign(mix(card, mix(chrome, lensColor, inside(jr.sub(2.82), blur)), inside(jr.sub(4.34), blur)));
    card.addAssign(this.side.mul(peak.mul(0.43).mul(falloff(jr, 8.36))));

    // Specular reflection on the slightly domed window. The rack above
    // the desk interrupts the long strip light. Dust catches both lamps.
    const mirror = slope.mul(32).add(pane.mul(vec2(1.28, 1.52))).add(this.glass.mul(2.8)).toVar();
    const strip = mirror.x.add(mirror.y.mul(0.42)).add(mirror.y.mul(mirror.y).mul(0.003)).add(38).toVar();
    const cut = smoothstep(2, 3, abs(mirror.y.sub(11)));
    // A hand has partly cleared the glass. Narrow trails of residue
    // catch a grazing reflection where the wipe ends.
    const arc = length(pane.add(vec2(-12.4, 57.2))).add(haze.r.mul(0.94)).toVar();
    const feather = smoothstep(0.12, 0.76, haze.r).mul(smoothstep(8, 37, pane.x.negate()));
    const wiped = oneMinus(smoothstep(7, 14, abs(arc.sub(53)))).mul(feather);
    const streak = cos(arc.mul(9.57)).mul(0.4).add(0.65).mul(falloff(arc.sub(43), 2.1))
      .mul(feather).mul(fineFocus);
    const scratch = grit.g.mul(0.88).add(grit.b.mul(1.19)).mul(oneMinus(wiped.mul(0.86))).toVar();
    const top = falloff(strip, 2.4).mul(0.081).add(falloff(strip.add(5.1), 0.62).mul(0.19)).mul(cut);
    const rack = mirror.y.add(mirror.x.mul(0.18)).sub(18.6).toVar();
    const softbox = inside(abs(rack).sub(1.9), blur.add(1.77))
      .mul(inside(abs(mirror.x.sub(34)).sub(19), blur.add(2.5)))
      .mul(smoothstep(0.79, 2.91, abs(mirror.x.add(rack.mul(0.3)).sub(40.4))));
    const bar = falloff(strip.sub(7), 11.6).mul(0.081).add(top).mul(smoothstep(-21, 25, mirror.y)).add(softbox.mul(0.109));
    const sheen = falloff(mirror.y.sub(23).sub(mirror.x.mul(0.17)), 3.2).mul(falloff(mirror.x.sub(41), 19));
    const rake = cone.mul(value.mul(0.96).div(value.mul(0.37).add(0.63))).mul(falloff(key.x.add(key.y.mul(0.18)), 13.5)).toVar();
    const sparkle = bar.mul(3).add(spot.mul(1.1)).add(rake.mul(0.47)).add(falloff(jr, 13.1).mul(peak)).add(0.15);
    const dust = scratch.mul(sparkle).mul(this.lamp.w.mul(0.61).add(0.61)).mul(fadeLines);
    card.addAssign(white.mul(dust).add(cream.mul(bar.add(sheen.mul(0.048)).mul(haze.r.mul(0.41).add(0.76)))));
    const rim = falloff(frame.add(0.51), 0.18).mul(0.21).add(falloff(frame.add(1.16), 0.36).mul(0.093));
    const reflected = falloff(mirror.x.sub(mirror.y.mul(0.36)).add(45.1), 6)
      .add(falloff(at.y.sub(31), 4.6).mul(falloff(at.x.sub(25), 12))).add(rake.mul(0.87));
    card.addAssign(this.side.mul(rim.mul(reflected.add(0.094)).mul(value))
      .add(white.mul(streak.mul(rake.add(bar).add(0.138)).mul(0.17)))
      .add(cream.mul(rake.mul(0.041).mul(haze.r.add(0.5)))));
    card.addAssign(this.main.mul(falloff(strip, 18).mul(0.039).mul(strike)));

    // Pressed outer shell, rolled metal lips and countersunk fittings.
    const shell = windowEdge(at, 51.3, 38.1, 8).toVar();
    const coat = sample(at.mul(0.013).add(0.74));
    const brushed = sample(at.mul(vec2(0.0011, 0.011)));
    const wear = coat.r.mul(0.54).add(brushed.r.mul(0.51)).add(0.43)
      .mul(oneMinus(coat.a.mul(0.74))).add(coat.g.mul(0.61)).toVar();
    const rimHit = falloff(at.x.add(19), 17).mul(smoothstep(18, 25, at.y.negate())).mul(value);
    const rail = falloff(strip, 7).add(falloff(at.x.sub(24).add(at.y.mul(0.47)), 4.9).mul(0.42));
    const shoulder = falloff(frame.sub(1.32), 0.39).mul(0.69)
      .add(falloff(frame.sub(2.16), 0.19).mul(0.4)).add(falloff(frame.sub(3.41), 1.31).mul(0.11));
    const spill = falloff(length(at.sub(vec2(33, 28))), 11.5).mul(peak);
    const brass = this.side.mul(shoulder.mul(0.117).add(spill.mul(0.235)))
      .add(white.mul(shoulder.mul(rail.add(rimHit).add(spill.mul(1.7)))));
    const seam = falloff(shell.add(1.36), 0.75).mul(rail.add(0.075));
    const metal = brass.add(cream.mul(seam.mul(0.371)))
      .add(this.main.mul(brushed.r.mul(0.042).add(rimHit.mul(0.065)))).mul(wear);
    const q = abs(at).sub(vec2(46.28, 32.72)).toVar();
    const sr = length(q).toVar();
    const sideX = at.x.div(46.28), sideY = at.y.div(32.72);
    const twist = smoothstep(-1, 1, at.x).mul(1.69).add(smoothstep(-1, 1, at.y).mul(1.07)).sub(0.871);
    const slot = dot(q, vec2(sin(twist), cos(twist)));
    const nick = inside(abs(slot).sub(0.346), blur).mul(inside(sr.sub(2.19), blur));
    const bounce = q.y.mul(sideY).add(q.x.mul(sideX).mul(0.41)).toVar();
    const screw = white.mul(smoothstep(-1.81, 0.47, bounce.negate()).mul(0.143)
      .add(falloff(slot.add(0.46), 0.084).mul(0.21).mul(fadeLines))
      .add(falloff(sr.sub(2.19), 0.12).mul(smoothstep(-1.85, 1.2, bounce)).mul(0.47)))
      .mul(oneMinus(nick)).mul(wear).mul(spill.mul(3.2).add(1)).mul(inside(sr.sub(2.41), blur))
      .add(this.side.mul(falloff(sr.sub(3.02), 0.216).mul(smoothstep(-1, 2.9, bounce)).mul(0.193)));
    const housing = mix(metal, screw, inside(sr.sub(3.37), blur)).mul(inside(shell, blur));
    const result = mix(housing, card, inside(frame, blur)).add(room);
    return vec4(ceiling(result, 0.32), this.fade);
  }

  // Exact response to a linear change of drive between two samples of
  // x'' + 2d x' + (d^2 + w^2) x = (d^2 + w^2) drive(t).
  private follow(i: number, target: number, dt: number, decay: number, omega: number) {
    if (dt < 0) {
      this.deflection[i] = target;
      this.speed[i] = 0;
    } else if (dt > 0) {
      const ramp = (target - this.demand[i]) / dt;
      const lag = 2 * decay * ramp / (decay * decay + omega * omega);
      const a = this.deflection[i] - this.demand[i] + lag;
      const b = (this.speed[i] - ramp + decay * a) / omega;
      const c = Math.cos(omega * dt), s = Math.sin(omega * dt);
      const e = Math.exp(-decay * dt);
      const d = (a * c + b * s) * e;
      this.deflection[i] = target - lag + d;
      this.speed[i] = ramp + omega * (b * c - a * s) * e - decay * d;
    }
    this.demand[i] = target;
  }

  update(frame: VizFrame, time: number, colors: SceneColors, fade: number) {
    this.events.update(frame, time);
    const elapsed = time - this.last;
    const dt = elapsed > Math.min(0.105, frame.dt * 2 + 0.001) ? -1 : elapsed;
    this.last = time;
    const bass = frame.playing ? frame.bass : 0;
    const high = frame.playing ? frame.high : 0;
    const drive = frame.playing ? frame.loudness * 0.64 + frame.level * 0.27 + bass * 0.18 : 0;
    // Do not interpolate the leading edge of a grid transient back
    // into the previous eighth. Split the integration at the attack.
    const since = frame.hasGrid && frame.bpm > 0 ? frame.beatPhase % 0.5 * 60 / frame.bpm : Infinity;
    const move = (i: number, target: number, decay: number, omega: number) => {
      if (dt > 0 && since <= dt + 1e-7) {
        this.follow(i, this.demand[i], Math.max(0, dt - since), decay, omega);
        this.demand[i] = target;
        this.follow(i, target, since, decay, omega);
      } else this.follow(i, target, dt, decay, omega);
    };
    move(0, bass * 1.09, 10, 12);
    move(1, drive, 14, 17);
    move(2, high * 1.16, 19, 26);
    const { kickAge, snareAge, dropAge } = this.events;
    const hit = kickAge * 14.3 * Math.exp(1 - kickAge * 14.3);
    const jolt = ease(0, 0.03, kickAge) * Math.exp(-kickAge * 10);
    const peak = ease(0, 0.024, snareAge) * (1 - ease(0.062, 0.24, snareAge));
    const t = Math.max(0, dropAge - 0.104);
    const bounce = Math.abs(Math.sin(t * 31)) * 0.096 * Math.exp(-t * 6);
    this.drop = ease(0, 0.094, dropAge) * (1 - ease(0.26, 2, dropAge));
    const push = this.drop * this.drop;
    for (let i = 0; i < 3; i++) {
      const reading = Math.min(0.96, Math.max(0, this.deflection[i] + hit * (i === 1 ? 0.254 : 0.154)));
      this.movement.value.setComponent(i, reading + (1 - bounce - reading) * push);
    }
    const power = 0.81 + drive * 0.28 + jolt * 0.49 + this.drop * 0.238;
    this.lamp.value.set(power, Math.max(peak, this.drop * 0.77), this.drop, high);
    const glassAge = Math.max(0, dropAge - 0.078);
    const tremor = this.drop * Math.exp(-glassAge * 2.76);
    this.glass.value.set(tremor * 0.28 * Math.sin(glassAge * 86), tremor * 0.21 * Math.sin(glassAge * 112));
    this.fade.value = fade;
    this.material.blending = fade < 1 ? THREE.NormalBlending : THREE.NoBlending;
    level(this.main.value.copy(colors.main), 0.591);
    level(companion(this.side.value, colors.main), 0.497);
    this.hot.value.copy(colors.hot).lerp(WHITE, 0.87);
    for (let i = 0; i < 4; i++) {
      const c = i < 2 ? this.main.value : this.side.value;
      const v = i < 2 ? 0.4 + high : power + 0.17 * peak;
      this.surfaceColor.setXYZ(i, c.r * v, c.g * v, c.b * v);
    }
    this.surfaceColor.needsUpdate = true;
  }

  cameraPose(_frame: VizFrame, time: number, pose: CameraPose) {
    pose.position.set(31 + 8.6 * Math.cos(time * 0.437), 31 + Math.sin(time * 0.54) * 4, 150 - this.drop * 5.1);
    pose.target.set(2.7 * Math.sin(time * 0.39), 0.7 + this.drop * 1.86, 2);
    pose.roll = -0.081 + Math.cos(time * 0.261) * 0.048;
    pose.fov = 32.3;
  }
}
