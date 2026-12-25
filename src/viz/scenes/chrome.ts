import * as THREE from 'three/webgpu';
import {
  abs, Break, cameraPosition, cos, dot, float, floor, Fn, fwidth, If, int, length, Loop, max, min,
  mix, normalize, positionWorld, reflect, select, sign, sin, smoothstep, sqrt, step, transpose, uniform,
  uniformArray, vec3, vec4,
} from 'three/tsl';
import type { VizFrame } from '../frame';
import { smoothstep as ease, type CameraPose, type SceneColors, type VizScene } from '../scene-types';
import { accent, Reaction } from './reaction';

// World units and degrees. A resting radius of 0.98 fills 63% of the height in perspective.
const CAMERA_DISTANCE = 6;
const FOV = 29.4;
const REST_RADIUS = 0.98;
const NECK = 0.155; // Width of the liquid meniscus where two surfaces meet.
const BEADS = [0.19, 0.078, 0.13, 0.22, 0.094, 0.15];
const BURST_SECONDS = 0.42; // Time to pull the main drop apart.
const FREE_BEAT = 60 / 174; // Seconds per beat without a grid.
const PINCH = 0.64; // Fraction of the way to a satellite where its strand breaks.
const RING_HEIGHT = 0.038; // World units at the crest of the travelling kick wave.
const SPIKE_HEIGHT = 0.43; // Fraction of the breathing radius at maximum pressure.
const FINE_HEIGHT = 0.21; // Shorter, narrower peaks raised by the upper spectrum.
const CELLS = 27; // The 26 neighbours in a 3 x 3 x 3 lattice, plus the unused centre.
const GAPS = 24; // Three valleys per octant, between the main peaks.
const MAJOR = 1 / Math.sqrt(1 + 2 * 0.37 ** 2); // Normalised (1, .37, .37) points into a valley.
const MINOR = MAJOR * 0.37;
// Unit-sphere chord lengths. Both profiles reach zero slope before the nearest cell boundary.
const WIDTH = 0.271;
const TIP = 0.024;
const FINE_WIDTH = 0.165;
const FINE_TIP = 0.018;
const KEY = 1.08; // Linear radiance. Save the brightest light for the fine strip reflections.
const STRIP = 1.52;
const HALO = 0.24;
const MAX_STEPS = 30; // Most rays need fewer than twelve. Reserve the rest for grazing tips.
const MAX_STRIDE = 0.165; // World units. A long step across a valley can skip a fine peak.

type Scalar = THREE.Node<'float'>;
type Vector = THREE.Node<'vec3'>;
type Bead = THREE.Node<'vec4'>;

function square(x: Scalar): Scalar {
  return x.mul(x);
}

// Height and its derivative with respect to the cosine of the angle to the peak.
// Rounding the chord at zero keeps the normal finite right on the tip.
function spike(cosine: Scalar, height: Scalar, width: number, tip: number) {
  const chord = sqrt(max(0, float(2).sub(cosine.mul(2))).add(tip * tip));
  const taper = max(0, float(1).sub(chord.sub(tip).div(width)));
  return { height: height.mul(square(taper)), slope: height.mul(taper).mul(2 / width).div(chord) };
}

// A long light with a bright centre, fading ends and at least a pixel of penumbra.
function box(x: Scalar, y: Scalar, front: Scalar, width: number, height: number, blur: Scalar): Scalar {
  const edge = max(abs(x).sub(width), abs(y).sub(height));
  const falloff = float(1).sub(square(x.div(width)).mul(0.48)).max(0);
  return falloff.mul(smoothstep(0.08, 0.32, front)).mul(smoothstep(blur.negate(), blur, edge.negate()));
}

/** A ferrofluid drop with two scales of spikes, lit by a moving studio rig. */
export class ChromeScene implements VizScene {
  readonly name = 'CHROME';
  readonly group = new THREE.Group();
  readonly fogNear = 9;
  readonly fogFar = 24;
  private readonly reaction = new Reaction();
  private readonly main = uniform(new THREE.Color());
  private readonly hot = uniform(new THREE.Color());
  private readonly side = uniform(new THREE.Color());
  private readonly halo = uniform(new THREE.Color());
  private readonly fade = uniform(1);
  private readonly radius = uniform(1);
  private readonly bound = uniform(1.4);
  private readonly beads = BEADS.map(() => uniform(new THREE.Vector4()));
  private readonly heights = new Array<number>(CELLS).fill(0);
  private readonly fineHeights = new Array<number>(GAPS).fill(0);
  private readonly spikes = uniformArray<'float'>(this.heights, 'float');
  private readonly tips = uniformArray<'float'>(this.fineHeights, 'float');
  private readonly strand = uniform(new THREE.Vector2());
  private readonly ring = uniform(new THREE.Vector2());
  private readonly phase = uniform(new THREE.Vector3());
  private readonly glint = uniform(1);
  private readonly sweep = uniform(0);
  private readonly spin = uniform(new THREE.Matrix3());
  private readonly lights = uniform(new THREE.Matrix3());
  private readonly rotation = new THREE.Matrix4();
  private readonly angles = new THREE.Euler();

  constructor() {
    const material = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, fog: false });
    material.name = 'CHROME liquid metal';
    material.fragmentNode = Fn(() => this.picture())();
    const plate = new THREE.Mesh(new THREE.PlaneGeometry(6.6, 4.8), material);
    plate.renderOrder = 10;
    this.group.add(plate);
  }

  // Only the final sample needs the analytic gradient. Project angular slopes onto
  // the tangent plane before adding the gradient of the underlying sphere.
  private body(point: Vector, gradient?: Vector): Scalar {
    const radius = max(length(point), 0.0001);
    const radial = point.div(radius);
    const direction = this.spin.mul(radial);
    const octant = sign(direction);
    const cell = octant.mul(floor(abs(direction).add(0.69)));
    const axis = cell.div(max(1, length(cell)));
    const band = int(dot(cell, vec3(1, 3, 9)).add(13));
    const large = spike(dot(direction, axis), this.spikes.element(band), WIDTH, TIP);

    // At most one component of a unit vector exceeds .72. Outside those three
    // regions the candidate axis is too short to raise a secondary peak.
    const major = floor(abs(direction).add(0.28));
    const fineAxis = octant.mul(major.mul(MAJOR - MINOR).add(MINOR));
    const gap = int(dot(major, vec3(0, 8, 16)).add(dot(octant, vec3(0.5, 1, 2))).add(3.5));
    const fine = spike(dot(direction, fineAxis), this.tips.element(gap), FINE_WIDTH, FINE_TIP);

    const frequency = vec3(3.1, 4.3, 5.2);
    const amplitude = vec3(0.028, 0.022, 0.014);
    const wave = direction.mul(frequency).add(direction.yzx.mul(1.8)).add(this.phase);
    const ripple = dot(sin(wave), amplitude);
    const pole = vec3(0.16, -0.32, 0.934);
    const offset = dot(radial, pole).sub(this.ring.x);
    const crest = max(0, float(1).sub(square(offset).mul(48)));
    if (gradient) {
      const slopes = cos(wave).mul(amplitude);
      const local = slopes.mul(frequency).add(slopes.zxy.mul(1.8)).add(axis.mul(large.slope)).add(fineAxis.mul(fine.slope));
      const slope = transpose(this.spin).mul(local).sub(pole.mul(crest.mul(offset).mul(this.ring.y).mul(192)));
      const tangent = slope.sub(radial.mul(dot(slope, radial)));
      gradient.assign(radial.sub(tangent.div(radius)));
    }
    return radius.sub(this.radius).sub(ripple).sub(large.height).sub(fine.height).sub(square(crest).mul(this.ring.y));
  }

  // Choose the closest projected spoke once per ray. The six orbits are separated
  // in screen space, so the march only needs one satellite and its thread.
  private satellite(origin: Vector, ray: Vector): Bead {
    const nearest = vec4(0).toVar();
    const best = float(100).toVar();
    for (const bead of this.beads) {
      const spoke = bead.xyz.sub(ray.mul(dot(ray, bead.xyz)));
      const along = dot(origin, spoke).div(max(0.0001, dot(spoke, spoke))).clamp(0, 1);
      const offset = origin.sub(spoke.mul(along));
      const delta = origin.sub(spoke);
      // Give a projected bead priority over the next spoke even at the widest split.
      const score = min(dot(offset, offset), dot(delta, delta).sub(square(bead.w.add(NECK * 0.35)))).toVar();
      nearest.assign(mix(nearest, bead, step(score, best)));
      best.assign(min(best, score));
    }
    return nearest;
  }

  private field(point: Vector, bead: Bead, gap: Scalar, gradient?: Vector): Scalar {
    const body = this.body(point, gradient);
    const delta = point.sub(bead.xyz);
    const size = length(delta);
    const other = size.sub(bead.w).toVar();
    const normal = gradient ? delta.div(max(size, 0.0001)).toVar() : null;
    If(gap.lessThan(0.66), () => {
      // A waist narrows, then opens into two rounded ends that retract into the drops.
      const inverse = float(1).div(max(0.0001, dot(bead.xyz, bead.xyz)));
      const u = dot(point, bead.xyz).mul(inverse);
      const s = select(u.lessThan(PINCH), min(u, float(PINCH).sub(gap)), max(u, gap.add(PINCH))).clamp(0, 1);
      const radial = point.sub(bead.xyz.mul(s));
      const r = length(radial);
      const thickness = this.strand.x.add(square(s.sub(PINCH)).mul(0.28));
      const thread = r.sub(thickness);
      const join = thread.sub(other).mul(0.5 / NECK).add(0.5).clamp(0, 1).toVar();
      if (normal) {
        const slope = s.sub(PINCH).mul(0.56).mul(inverse).mul(step(abs(u.sub(s)), 0.00001));
        const outward = radial.div(max(r, 0.0001)).sub(bead.xyz.mul(slope));
        normal.assign(mix(outward, normal, join));
      }
      other.assign(mix(thread, other, join).sub(join.mul(float(1).sub(join)).mul(NECK)));
    });
    const blend = other.sub(body).mul(0.5 / NECK).add(0.5).clamp(0, 1);
    if (gradient && normal) gradient.assign(mix(normal, gradient, blend));
    return mix(other, body, blend).sub(blend.mul(float(1).sub(blend)).mul(NECK));
  }

  private studio(direction: Vector, blur: Scalar, grazing: Scalar): Vector {
    const x = direction.x;
    const y = direction.y;
    const z = direction.z;
    const white = mix(this.hot, vec3(1), 0.52);
    // A broad key with a separate kicker, a vertical panel and a pair of narrow side strips.
    const sky = y.mul(0.74).add(z.mul(0.673));
    const across = y.mul(0.673).sub(z.mul(0.74));
    const key = box(x, across, sky, 0.84, 0.115, blur.add(0.029));
    const kicker = box(x.add(0.1), across.sub(0.19), sky, 0.66, 0.021, blur);
    const left = box(y, x.mul(0.55).add(z.mul(0.835)), z.mul(0.55).sub(x.mul(0.835)), 0.78, 0.087, blur.add(0.016));
    const right = x.mul(0.35).sub(z.mul(0.937));
    const strips = box(y.sub(0.09), abs(right).sub(0.077), x, 0.76, 0.024, blur);
    const keyTint = mix(this.main, white, smoothstep(-0.12, 0.09, across));
    const rear = x.mul(0.66).sub(z.mul(0.751));
    const bank = x.mul(-0.751).sub(z.mul(0.66));
    const lowStrip = box(y.add(0.31), rear, bank, 0.57, 0.047, blur.add(0.018));
    const panels = keyTint.mul(key.mul(KEY)).add(mix(this.main, white, 0.36).mul(left.mul(0.91)))
      .add(white.mul(kicker.add(strips.mul(0.78)).add(lowStrip.mul(0.88)).mul(this.glint).mul(STRIP)));

    // Below the horizon the floor rolls from a cool edge through black into a travelling pool.
    const horizon = y.add(0.105);
    const floorSide = smoothstep(0, 0.045, horizon.negate());
    const seam = box(x, horizon, z, 0.91, 0.014, blur.add(0.006));
    const shelf = smoothstep(-0.43, -0.12, y).mul(floorSide).mul(smoothstep(-0.54, 0.94, z));
    const sweep = x.add(z.mul(0.31)).sub(this.sweep);
    const pool = float(1).sub(smoothstep(0, 0.39, abs(sweep))).mul(smoothstep(0.14, 0.92, y.negate()));
    const floorBar = box(x.add(0.16), y.mul(0.66).add(z.mul(0.751)), z.sub(y), 0.81, 0.067, blur.add(0.018));
    const bounce = box(x.add(0.39), z.sub(0.015), y.negate(), 0.47, 0.093, blur.add(0.033))
      .mul(smoothstep(-0.16, 0.07, z.negate()));
    const floorLight = this.main.mul(square(shelf).mul(0.185).add(square(pool).mul(0.32)))
      .add(this.hot.mul(floorBar.mul(0.63).add(seam.mul(0.55)).add(bounce.mul(0.92))));

    // A grazing reflection catches a second, tinted bank behind the drop.
    const back = smoothstep(0.65, 0.985, z.negate());
    const edge = square(square(grazing)).mul(grazing);
    const rim = back.mul(smoothstep(-0.21, 0.83, x.sub(y.mul(0.47)))).mul(0.68);
    const fresnel = white.mul(edge.mul(0.54)).add(this.side.mul(rim.add(back.mul(0.012))));
    return panels.add(floorLight).mul(edge.mul(0.32).add(0.84)).add(fresnel);
  }

  private picture() {
    const ray = normalize(positionWorld.sub(cameraPosition));
    const origin = cameraPosition.sub(ray.mul(dot(cameraPosition, ray)));
    const pixel = max(0.0001, fwidth(positionWorld.y)).toVar();
    const bead = this.satellite(origin, ray);
    const gap = smoothstep(0, 1, this.strand.y.sub(bead.w.mul(2.6))).mul(0.67).toVar();

    // Work in distances along the ray from the point nearest the centre. Clip it
    // against the body, the projected bead and (only while attached) its spoke.
    const body = square(this.bound).sub(dot(origin, origin));
    const end = select(body.greaterThan(0), sqrt(max(0, body)), float(-4)).toVar();
    const start = end.negate().toVar();
    const centre = dot(ray, bead.xyz);
    const delta = bead.xyz.sub(origin);
    const chord = square(bead.w.add(NECK * 0.35)).sub(dot(delta, delta)).add(square(centre));
    If(chord.greaterThan(0), () => {
      const reach = sqrt(max(0, chord));
      start.assign(min(start, centre.sub(reach)));
      end.assign(max(end, centre.add(reach)));
    });
    If(gap.lessThan(0.66), () => {
      const spoke = bead.xyz.sub(ray.mul(centre));
      const along = dot(origin, spoke).div(max(0.0001, dot(spoke, spoke))).clamp(0, 1);
      const off = origin.sub(spoke.mul(along));
      If(dot(off, off).lessThan(0.21 ** 2), () => {
        start.assign(min(start, centre.mul(along).sub(0.34)));
        end.assign(max(end, centre.mul(along).add(0.34)));
      });
    });

    const closest = float(4).toVar();
    const reflection = vec3(0, 0, 1).toVar();
    const grazing = float(0).toVar();
    const echo = vec4(0, 0, 0, 2).toVar();
    If(start.lessThan(end), () => {
      const hit = vec3(0).toVar();
      const outside = start.toVar();
      const above = float(1).toVar();
      const inside = end.toVar();
      const below = float(0).toVar();
      Loop(MAX_STEPS, () => {
        const sample = origin.add(ray.mul(start)).toVar();
        const distance = this.field(sample, bead, gap).toVar();
        const error = abs(distance);
        If(error.lessThan(closest), () => {
          closest.assign(error);
          hit.assign(sample);
        });
        If(error.lessThan(pixel.mul(0.12)), () => { Break(); });
        // The radial field can overestimate on steep sides. Once a step crosses
        // the surface, interpolate its bracket instead of shading an interior point.
        If(distance.lessThan(0), () => {
          inside.assign(start);
          below.assign(distance);
        }).Else(() => {
          If(start.greaterThanEqual(end), () => { Break(); });
          outside.assign(start);
          above.assign(distance);
        });
        If(below.lessThan(0), () => {
          const fraction = above.div(max(0.000001, above.sub(below)));
          start.assign(mix(outside, inside, fraction));
        }).Else(() => {
          const speed = float(1.4).sub(min(1, distance.div(0.071)).mul(0.8));
          const stride = distance.mul(speed).clamp(pixel.mul(0.65), MAX_STRIDE);
          start.assign(min(end, start.add(stride)));
        });
      });
      If(closest.lessThan(pixel.mul(2)), () => {
        const normal = vec3(0).toVar();
        this.field(hit, bead, gap, normal);
        const unit = normal.div(max(length(normal), 0.0001));
        grazing.assign(float(1).sub(abs(dot(unit, ray))).clamp(0, 1));
        const outgoing = reflect(ray, unit);
        reflection.assign(this.lights.mul(normalize(outgoing.add(hit.mul(0.18)))));

        // One reflected ray against six spheres, with no second march. Store the
        // nearest silhouette in units of its radius for a dark centre and bright lip.
        for (const orb of this.beads) {
          const toOrb = orb.xyz.sub(hit);
          const along = dot(toOrb, outgoing);
          const miss = toOrb.sub(outgoing.mul(along)).div(max(0.0001, orb.w));
          const d2 = dot(miss, miss);
          const visible = step(0.035, along).mul(step(d2, echo.w));
          echo.assign(mix(echo, vec4(miss, d2), visible));
        }
      });
    });
    const blur = length(fwidth(reflection)).mul(0.53).clamp(0.008, 0.095);
    const studio = this.studio(reflection, blur, grazing);
    const softness = fwidth(echo.w).clamp(0.12, 0.5);
    const mask = smoothstep(float(-1).sub(softness), softness.sub(1), echo.w.negate());
    const lip = smoothstep(0.36, 0.95, echo.w).mul(smoothstep(-0.8, 0.45, echo.y.negate()));
    const metal = mix(studio, this.hot.mul(lip.mul(0.46)), mask.mul(0.89));
    const coverage = float(1).sub(smoothstep(pixel.mul(0.14), pixel.mul(1.8), closest));
    const haze = square(float(1).sub(smoothstep(0.64, 2.14, length(origin))));
    const alpha = mix(haze, 1, coverage);
    const rgb = mix(this.halo.mul(haze), metal, coverage).div(max(alpha, 0.0001));
    return vec4(rgb, alpha.mul(this.fade));
  }

  update(frame: VizFrame, time: number, colors: SceneColors, fade: number): void {
    this.reaction.update(frame, time);
    const { kickAge, snareAge, dropAge } = this.reaction;
    const beat = frame.hasGrid && frame.bpm > 0 ? 60 / frame.bpm : FREE_BEAT;
    const returnPhase = dropAge / (8 * beat);
    const burst = (1 - Math.pow(1 - Math.min(1, dropAge / BURST_SECONDS), 3)) * (1 - ease(0.2, 0.91, returnPhase));
    const recoil = ease(0.48, 0.93, returnPhase) * (1 - ease(1, 1.24, returnPhase));
    const pulse = kickAge / beat;
    const kick = ease(0, 0.095, pulse) * (1 - ease(0.24, 0.97, pulse));
    const snare = Math.exp(-snareAge / 0.14);
    this.fade.value = fade;
    this.main.value.copy(colors.main);
    this.hot.value.copy(colors.hot);
    accent(this.side.value, colors.main);
    this.halo.value.copy(colors.deep).multiplyScalar(HALO + burst * 0.15);
    this.glint.value = 0.69 + 0.36 * frame.high + 0.26 * snare + 0.12 * frame.intensity;
    this.radius.value = REST_RADIUS + 0.017 * Math.sin(time * 1.34) + 0.047 * frame.sub - burst * 0.53;
    this.ring.value.set(1.04 - 2.08 * Math.min(1, pulse), RING_HEIGHT * (1 - ease(0.42, 1, pulse)) * (1 - burst * 0.7));
    this.strand.value.set(0.014 + 0.043 * (1 - ease(0.07, 0.43, dropAge)), Math.min(3, (dropAge - 0.21) * 3.8));
    this.phase.value.set(time * 0.58, 1.8 - time * 0.73, time * 0.82 + 0.4);
    this.sweep.value = 0.76 * Math.sin(time * 0.46);
    this.angles.set(0.31 + 0.22 * Math.sin(time * 0.35), time * 0.25 + 0.45 * burst, time * 0.11);
    this.spin.value.setFromMatrix4(this.rotation.makeRotationFromEuler(this.angles));
    this.angles.set(0.11 * Math.sin(time * 0.43), 0.28 * Math.sin(time * 0.29) + 0.11 * snare, 0.08 + 0.13 * Math.cos(time * 0.22));
    this.lights.value.setFromMatrix4(this.rotation.makeRotationFromEuler(this.angles));

    // The kick supplies pressure even in a quiet band. A sustained rise in section
    // energy raises the valleys between kicks and introduces a staggered tremor.
    const bass = ease(0.1, 0.68, frame.bass);
    const build = ease(0.7, 0.99, frame.intensity) * ease(0.1, 0.36, frame.bass) * (1 - burst);
    const pressure = Math.max(kick * (0.84 + 0.16 * frame.intensity), 0.66 * bass, 0.93 * build);
    const peaks = this.radius.value * SPIKE_HEIGHT * pressure;
    const fine = this.radius.value * FINE_HEIGHT * pressure;
    let longest = 0;
    for (let i = 0; i < CELLS; i++) {
      const band = frame.spectrum[(i * 37) % frame.spectrum.length];
      const tremor = 1 - 0.067 * build * (1 + Math.sin(time * 32 + i * 1.71));
      this.heights[i] = peaks * (0.79 + 0.21 * band) * tremor;
      longest = Math.max(longest, this.heights[i]);
    }
    for (let i = 0; i < GAPS; i++) {
      const high = frame.spectrum[80 + i * 2];
      this.fineHeights[i] = fine * ease(0.05, 0.57, high + frame.high * 0.48);
    }
    // The two supports barely touch. Include ripple, kick and the smooth union at the neck.
    this.bound.value = this.radius.value + longest + this.ring.value.y + 0.115;
    for (let i = 0; i < BEADS.length; i++) {
      const phase = i * 2.53 + time * 0.86;
      const angle = time * 0.31 + i * 2 * Math.PI / BEADS.length + 0.085 * Math.sin(phase) + burst * 0.42;
      const orbit = 0.28 * Math.sin(phase * 0.83) * (1 - burst) * (1 - recoil);
      this.beads[i].value.set(
        Math.cos(angle) * (1.22 + orbit + burst * 0.62 - 0.53 * recoil),
        Math.sin(angle) * (1.06 + orbit * 0.58 - burst * 0.1 - 0.42 * recoil),
        Math.cos(phase) * (0.34 + burst * 0.13) * (1 - recoil),
        BEADS[i] * (1 + burst * 0.84) + burst * 0.094,
      );
    }
  }

  cameraPose(_frame: VizFrame, time: number, out: CameraPose): void {
    const yaw = 0.39 * Math.sin(time * 0.23);
    const pitch = 0.085 * Math.cos(time * 0.31);
    const reach = CAMERA_DISTANCE * Math.cos(pitch);
    out.position.set(reach * Math.sin(yaw), CAMERA_DISTANCE * Math.sin(pitch), reach * Math.cos(yaw));
    out.target.set(0, 0, 0);
    out.roll = 0;
    out.fov = FOV;
  }
}
