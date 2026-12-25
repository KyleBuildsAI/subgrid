import * as THREE from 'three/webgpu';
import {
  abs, cos, dot, float, floor, fract, hash, instanceIndex, length, max, mix, modelViewMatrix, oneMinus,
  screenSize, sin, smoothstep, sqrt, uniform, uniformArray, uv, varying, vec3, vec4,
} from 'three/tsl';
import { spectrumAt, type VizFrame } from '../frame';
import { smoothstep as ease, type CameraPose, type SceneColors, type VizScene } from '../scene-types';
import { accent, Reaction } from './reaction';

// Particles per draw. The fallback uses wider grains to keep the same integrated light.
const PARTICLES = 200_000;
const WEBGL_PARTICLES = 96_000;
// World units. A 3-unit shell fills about 72% of the frame at this distance and vertical FOV.
const DISTANCE = 11;
const FOV = 46;
const SHELL_RADIUS = 2.95;
const KNOT_RADIUS = 2.02;
const HELIX_SPAN = 11;
const SHEET_SPAN = 11.5;
const DISC_RADIUS = 5.1;
// World diameter of a grain, about 3 px at 1080p. Widen very small splats and conserve their flux.
const DIAMETER = 0.026;
const MIN_PIXELS = 2.6;
const VIEW_SPAN = 2 * Math.tan(FOV * Math.PI / 360);
// Bars. Hold the silhouette for three bars, then wind into the next over the fourth.
const PHRASE = 4;
const BODIES = 5;
const FREE_BAR_SECONDS = 2;
// World units per second. From the left shoulder across the shell in just under one 174 BPM beat.
const WAVE_SPEED = 20;
const WAVE_WIDTH = 0.85;
// Seconds from the drop to full dispersal and to recapture.
const DISPERSE = 0.32;
const GATHER = 1.9;
// A single uniform buffer carries broad enough bands to read across the body.
const BANDS = 32;
const TAU = Math.PI * 2;

type Scalar = ReturnType<typeof hash>;

function shell(u: Scalar, v: Scalar, scatter: Scalar, t: Scalar) {
  // Uniform height gives even coverage at the poles. Drag the longitudes in opposite directions.
  const height = v.mul(2).sub(1);
  const latitude = sqrt(max(0, oneMinus(height.mul(height))));
  const twist = sin(height.mul(4).add(t.mul(0.49)));
  const a = u.mul(TAU).add(t.mul(0.28)).add(twist.mul(0.52));
  const r = sin(a.mul(4).add(height.mul(9)).sub(t)).mul(latitude).mul(0.18).add(SHELL_RADIUS).add(scatter.mul(0.14));
  return vec3(cos(a).mul(latitude), height, sin(a).mul(latitude)).mul(r);
}

function knot(u: Scalar, tube: Scalar, scatter: Scalar, t: Scalar) {
  // A (2,3) torus knot, seen along its axis so the crossings read front to back.
  const a = u.mul(2 * TAU).add(t.mul(0.17));
  const b = u.mul(3 * TAU).sub(t.mul(0.24));
  const thickness = scatter.mul(0.13).add(0.42);
  const r = cos(b).mul(0.86).add(KNOT_RADIUS).add(cos(tube).mul(thickness));
  return vec3(cos(a).mul(r), sin(a).mul(r), sin(b).mul(1.33).add(sin(tube).mul(thickness)));
}

function helix(u: Scalar, tube: Scalar, grain: Scalar, t: Scalar) {
  const x = u.sub(0.5).mul(HELIX_SPAN);
  const axis = sin(x.mul(0.74).sub(t.mul(0.39))).mul(0.62).add(x.mul(0.17));
  const winding = x.mul(1.32).add(t.mul(0.82)).add(floor(grain.mul(2)).mul(Math.PI));
  const thickness = fract(grain.mul(2)).mul(0.43).add(0.17);
  const radius = cos(tube).mul(thickness).add(1.54);
  return vec3(x.add(sin(tube).mul(thickness)), axis.add(cos(winding).mul(radius)), sin(winding).mul(radius));
}

function sheet(u: Scalar, v: Scalar, scatter: Scalar, t: Scalar) {
  const x = u.sub(0.5).mul(SHEET_SPAN);
  const z = v.sub(0.5).mul(6.5);
  const swell = sin(x.mul(0.84).add(z.mul(0.72)).sub(t.mul(0.86)));
  const crosswind = cos(z.mul(1.35).sub(x.mul(0.48)).add(t.mul(0.65)));
  const y = swell.mul(0.87).add(crosswind.mul(0.52)).sub(z.mul(0.36)).add(scatter.mul(0.075));
  return vec3(x, y, z);
}

function disc(u: Scalar, v: Scalar, scatter: Scalar, t: Scalar) {
  const lane = u.mul(3);
  const r = sqrt(v).mul(v.mul(0.25).add(0.75)).mul(DISC_RADIUS);
  // Broad, loose edges link the three arms around a denser core.
  const spread = fract(lane).sub(0.5).mul(scatter.mul(scatter).mul(2.2).add(0.49));
  const a = floor(lane).mul(TAU / 3).add(spread).add(r.mul(1.37)).sub(t.mul(0.31));
  const plane = sin(a).mul(r);
  return vec3(cos(a).mul(r), plane.mul(0.47).add(scatter.mul(0.23)), plane.mul(0.78));
}

/** A single draw of camera-facing grains. Each vertex reconstructs its trajectory from the instance index. */
export class SwarmScene implements VizScene {
  readonly name = 'SWARM';
  readonly group = new THREE.Group();
  readonly fogNear = 15;
  readonly fogFar = 28;
  private readonly reaction = new Reaction();
  private readonly weights = uniform(new THREE.Vector4(1, 0, 0, 0));
  private readonly galaxy = uniform(0);
  private readonly curl = uniform(0);
  private readonly burst = uniform(0);
  private readonly waveRadius = uniform(0);
  private readonly twist = uniform(0);
  private readonly breath = uniform(1);
  private readonly energy = uniform(0);
  private readonly sparkle = uniform(0);
  private readonly clock = uniform(0);
  private readonly diameter = uniform(DIAMETER);
  private readonly opacity = uniform(1);
  private readonly main = uniform(new THREE.Color());
  private readonly hot = uniform(new THREE.Color());
  private readonly side = uniform(new THREE.Color());
  private readonly spectrum = new Array<number>(BANDS).fill(0);
  private anchorBar = 0;
  private anchorBody = 0;
  private departure = 0;

  constructor() {
    const t = this.clock;
    const index = float(instanceIndex);
    const u = hash(index);
    const v = hash(index.add(PARTICLES));
    const grain = hash(index.add(2 * PARTICLES));
    const seed = hash(index.add(3 * PARTICLES));
    const scatter = grain.mul(2).sub(1);
    const tube = v.mul(TAU).add(u.mul(5 * TAU)).add(t.mul(0.61));
    const body = shell(u, v, scatter, t).mul(this.weights.x)
      .add(knot(u, tube, scatter, t).mul(this.weights.y))
      .add(helix(u, tube, grain, t).mul(this.weights.z))
      .add(sheet(u, v, scatter, t).mul(this.weights.w))
      .add(disc(u, v, scatter, t).mul(this.galaxy));

    // Coil the paths in ribbons. A drop loosens each ribbon into independently orbiting grains.
    const phase = u.mul(3 * TAU).add(t.mul(0.74)).add(v.mul(2)).add(this.burst.mul(seed).mul(TAU));
    const arc = vec3(cos(phase), sin(phase), sin(phase.add(tube)));
    const drift = arc.mul(this.curl.mul(1.22).add(this.burst.mul(grain).mul(1.7)));
    const front = length(body.sub(vec3(-3.25, -0.65, 0))).sub(this.waveRadius);
    const shock = oneMinus(smoothstep(0, WAVE_WIDTH, abs(front)));
    const expansion = this.breath.add(shock.mul(0.16)).add(this.burst.mul(seed.mul(0.38).add(0.12)));
    const p = body.mul(expansion).add(drift);
    const turn = this.twist.mul(p.x).add(this.curl.mul(scatter).mul(0.93));
    const position = vec3(p.x, p.y.mul(cos(turn)).sub(p.z.mul(sin(turn))), p.y.mul(sin(turn)).add(p.z.mul(cos(turn))));

    // The pixel floor and the near blur both spread the same light over a larger area.
    const depth = modelViewMatrix.mul(vec4(position, 1)).z.negate();
    const focus = smoothstep(DISTANCE - 3.6, DISTANCE - 1.25, depth);
    const size = this.diameter.mul(seed.mul(0.29).add(0.84));
    const footprint = max(size.mul(mix(1.43, 1, focus)), depth.mul(VIEW_SPAN * MIN_PIXELS).div(screenSize.y));
    const gain = size.div(footprint);
    const facing = oneMinus(smoothstep(DISTANCE - 2, DISTANCE + 3, depth));

    const bands = uniformArray<'float'>(this.spectrum, 'float');
    const bin = abs(u.mul(2).sub(1)).mul(BANDS - 1).toUint();
    const band = bands.element(bin);
    const filaments = cos(phase.mul(2).add(v.mul(17)).add(sin(tube).mul(1.3)));
    const crest = smoothstep(0.72, 1, filaments);
    const glint = smoothstep(0.977, 1, sin(seed.mul(173).add(t.mul(7.1)))).mul(this.sparkle);
    const tint = smoothstep(0.28, 0.94, sin(phase.add(v.mul(6)))).mul(0.9);
    const base = mix(this.main.rgb, this.side.rgb, tint);
    const light = mix(base, this.hot.rgb, crest.mul(0.18).add(shock.mul(0.27)).add(glint.mul(0.48)));
    const radiance = this.energy.mul(0.09).add(0.14).add(band.mul(0.28)).add(crest.mul(0.28))
      .add(glint.mul(1.35)).add(shock.mul(0.21)).add(this.burst.mul(0.22));
    const intensity = radiance.mul(facing.mul(0.76).add(0.24)).mul(grain.mul(0.95).add(0.4)).mul(gain).mul(gain);

    const material = new THREE.SpriteNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending });
    material.name = 'SWARM';
    material.positionNode = position;
    material.scaleNode = footprint;
    material.colorNode = varying(light.mul(intensity));
    const local = uv().mul(2).sub(1);
    const radial = max(0, oneMinus(dot(local, local)));
    material.opacityNode = radial.mul(radial).mul(this.opacity);
    const particles = new THREE.Sprite(material);
    particles.frustumCulled = false;
    particles.count = PARTICLES;
    particles.onBeforeRender = (renderer) => {
      // Object3D still types this callback as WebGLRenderer on both WebGPURenderer backends.
      const backend = (renderer as unknown as THREE.WebGPURenderer).backend as { isWebGLBackend?: boolean };
      const count = backend.isWebGLBackend ? WEBGL_PARTICLES : PARTICLES;
      if (particles.count === count) return;
      particles.count = count;
      this.diameter.value = DIAMETER * Math.sqrt(PARTICLES / count);
    };
    this.group.add(particles);
  }

  private progress(bar: number): number {
    const elapsed = bar - this.anchorBar;
    const phrase = Math.floor(elapsed / PHRASE);
    return this.anchorBody + phrase + ease(PHRASE - 1, PHRASE, elapsed - phrase * PHRASE);
  }

  update(frame: VizFrame, time: number, colors: SceneColors, fade: number): void {
    const previous = this.reaction.dropCount;
    this.reaction.update(frame, time);
    const age = this.reaction.dropAge;
    const bar = frame.hasGrid ? frame.bar + (frame.barBeat + frame.beatPhase) / 4 : time / FREE_BAR_SECONDS;
    if (this.reaction.dropCount !== previous) {
      // Restart the phrase at the drop, including the fraction before the frame that saw it.
      const start = bar - age * (frame.hasGrid ? frame.bpm / 240 : 1 / FREE_BAR_SECONDS);
      this.departure = this.progress(start);
      this.anchorBar = start;
      this.anchorBody = Math.round(this.departure) + 1;
    }
    const progress = age < GATHER
      ? this.departure + (this.anchorBody - this.departure) * ease(0.16, GATHER, age)
      : this.progress(bar);
    const current = ((Math.floor(progress) % BODIES) + BODIES) % BODIES;
    const next = (current + 1) % BODIES;
    const blend = progress - Math.floor(progress);
    this.weights.value.set(0, 0, 0, 0);
    if (current < 4) this.weights.value.setComponent(current, 1 - blend);
    if (next < 4) this.weights.value.setComponent(next, blend);
    this.galaxy.value = current === 4 ? 1 - blend : next === 4 ? blend : 0;
    this.curl.value = 4 * blend * (1 - blend);
    this.burst.value = ease(0, DISPERSE, age) * (1 - ease(0.46, GATHER, age));
    this.waveRadius.value = this.reaction.kickAge * WAVE_SPEED;
    this.twist.value = 0.085 * Math.exp(-this.reaction.snareAge / 0.17) * Math.sin(this.reaction.snareAge * 22);
    this.breath.value = 1 + 0.017 * Math.sin(time * 1.34) + 0.055 * frame.bass + 0.035 * frame.sub;
    this.clock.value = time;
    this.energy.value = frame.intensity;
    this.sparkle.value = frame.high;
    this.opacity.value = fade;
    this.main.value.copy(colors.main);
    this.hot.value.copy(colors.hot);
    accent(this.side.value, colors.main);
    for (let i = 0; i < BANDS; i++) this.spectrum[i] = spectrumAt(frame.spectrum, i / (BANDS - 1));
  }

  cameraPose(_frame: VizFrame, time: number, out: CameraPose): void {
    out.position.set(Math.sin(time * 0.21) * 0.85, Math.cos(time * 0.16) * 0.65, DISTANCE);
    out.target.set(0, 0, 0);
    out.fov = FOV;
    out.roll = Math.sin(time * 0.23) * 0.105;
  }
}
