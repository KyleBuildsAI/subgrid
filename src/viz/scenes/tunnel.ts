import * as THREE from 'three/webgpu';
import { abs, cos, float, floor, fract, fwidth, max, min, mix, oneMinus, sin, smoothstep, uniform, uv, vec3, vec4 } from 'three/tsl';
import type { VizFrame } from '../frame';
import { smoothstep as ease, type CameraPose, type SceneColors, type VizScene } from '../scene-types';
import { accent, Reaction } from './reaction';

// Metres. At 66 degrees the first complete ring is 6.5 m away, the last is 110 px across at 1080p.
const RADIUS = 4.2;
const LENGTH = 64;
const VIEW = 66;
const COLUMNS = 24; // 1.1 m wide slabs with one bevel on each side.
const PITCH = 2.65; // Metres between joints along the wall.
const GROOVE = 0.008; // Half-width in metres of the luminous filament between slabs.
const BEND = 0.17; // Maximum lateral displacement per metre of depth.
const TWIST = 0.034; // Radians per metre. A quarter turn before the wall disappears.
const CHAMFER = 0.105; // Metres cut off each corner of a recessed lamp.
const PANEL_LEVEL = 0.61; // Linear radiance at the centre of an active slab, below neutral compression.
const SEAM_LEVEL = 1.55; // Thin highlights alone can feed bloom at full strength.
const RING_SPEED = 67; // m/s. The ring covers 23 m in one beat at 174 BPM.
const BEAT_TRAVEL = 1.8; // Metres of extra travel per beat at full intensity.
const LIVE_DECAY = 7; // Per second. Live hits lose most of their thrust in 0.3 s.
const PUSH = 4; // Exponential decay per beat, down to 14% by the offbeat.
const STRETCH = 3.4; // Maximum warp length in normal panel lengths.
const TAU = 2 * Math.PI;

type Scalar = THREE.Node<'float'>;

// Broaden very thin strokes by one pixel, conserving their energy.
function stripe(distance: Scalar, halfWidth: number, pixel: Scalar): Scalar {
  const width = pixel.mul(0.72).max(0.0001);
  return oneMinus(smoothstep(float(halfWidth).sub(width), width.add(halfWidth), distance))
    .mul(min(1, float(halfWidth * 2).div(width)));
}

// A primitive of the periodic speed curve, in beats. It is continuous at the downbeat.
function pushedBeat(frame: VizFrame): number {
  return frame.beat + Math.expm1(-PUSH * frame.beatPhase) / Math.expm1(-PUSH);
}

/** A swept tunnel. Joints, reflected strips and inset lamps share the same unwrapped wall coordinates. */
export class TunnelScene implements VizScene {
  readonly name = 'TUNNEL';
  readonly group = new THREE.Group();
  readonly fogNear = 6;
  readonly fogFar = 24;

  private readonly reaction = new Reaction();
  private readonly main = uniform(new THREE.Color());
  private readonly hot = uniform(new THREE.Color());
  private readonly side = uniform(new THREE.Color());
  private readonly deep = uniform(new THREE.Color());
  private readonly opacity = uniform(0);
  private readonly travel = uniform(0);
  private readonly turn = uniform(0);
  private readonly phase = uniform(0);
  private readonly radius = uniform(RADIUS);
  private readonly ring = uniform(0);
  private readonly flash = uniform(new THREE.Vector3());
  private readonly warp = uniform(0);
  private readonly high = uniform(0);
  private readonly intensity = uniform(0);
  private lastTime = -Infinity;
  private lastBeat = 0;
  private lastIntensity = 0;
  private lastSnare = 0;

  constructor() {
    const material = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, fog: false });
    material.name = 'Tunnel panels';
    const depth = uv().y.mul(LENGTH);
    // Close the two sides with identical vertex positions. Keep the fragment UV continuous on each triangle.
    const angle = fract(uv().x).mul(TAU).add(this.turn).add(depth.mul(TWIST));
    const bend = depth.mul(BEND).mul(smoothstep(0, 30, depth));
    const x = cos(angle).mul(this.radius).add(sin(this.phase.add(depth.mul(0.06))).mul(bend));
    const y = sin(angle).mul(this.radius).add(cos(this.phase.mul(0.73).add(depth.mul(0.072))).mul(bend).mul(0.52));
    material.positionNode = vec3(x, y, depth.negate());

    const across = uv().x.mul(COLUMNS);
    const lane = floor(across);
    const along = depth.sub(6).div(this.warp.mul(STRETCH - 1).add(1)).add(6).add(this.travel).div(PITCH);
    const row = floor(along);
    const tile = fract(lane.mul(0.1031).add(row.mul(0.13787)));
    const seed = tile.mul(tile.add(33.33)).add(fract(lane.mul(0.73).sub(row.mul(0.23))));
    const random = fract(seed.mul(seed.add(7.13)));
    const offset = fract(random.mul(17.3));
    const axial = fract(along).sub(0.5);
    const lateral = fract(across).sub(0.5);
    const end = float(0.5).sub(abs(axial)).mul(PITCH);
    const rail = float(0.5).sub(abs(lateral)).mul(TAU * RADIUS / COLUMNS);
    const px = fwidth(across).mul(TAU * RADIUS / COLUMNS);
    const py = fwidth(along).mul(PITCH);
    const detail = oneMinus(smoothstep(0.12, 0.48, max(px, py)));
    const edge = min(min(rail, end), rail.add(end).sub(CHAMFER).mul(Math.SQRT1_2));
    const bevel = max(px, py).mul(0.55).add(0.009);
    const plate = smoothstep(float(0.037).sub(bevel), bevel.add(0.037), edge);
    const lip = stripe(abs(edge.sub(0.053)), 0.006, bevel);
    const filament = max(stripe(rail, GROOVE, px), stripe(end, GROOVE, py));

    // Long studio reflections break at each bevel. Integer angular harmonics meet across the wrap.
    const azimuth = uv().x.mul(TAU);
    const glint = sin(azimuth.mul(3).add(along.mul(0.41)).add(this.turn).add(random.mul(0.55)));
    const wash = smoothstep(0.34, 1, glint);
    const specular = smoothstep(0.89, 1, glint).mul(wash).mul(smoothstep(0.02, 0.3, edge).mul(0.46).add(0.54));
    const reflection = smoothstep(0.973, 0.995, glint).mul(smoothstep(0.06, 0.14, edge)).mul(offset.mul(0.18).add(0.065));
    const panelLight = smoothstep(0.79, 0.96, random).mul(this.intensity.mul(0.7).add(0.3));
    const narrow = smoothstep(0.45, 0.75, offset).mul(smoothstep(0.05, 0.21, abs(lateral)));
    const lamp = smoothstep(0.07, 0.17, rail).mul(smoothstep(0.09, 0.27, end)).mul(oneMinus(narrow));
    const selected = oneMinus(smoothstep(0.05, 0.5, abs(lane.sub(this.flash.x)).add(abs(row.sub(this.flash.y)))));
    const strike = selected.mul(this.flash.z);
    const colour = mix(this.main, this.side, smoothstep(0.68, 0.82, offset).mul(0.86));
    const face = mix(colour, this.hot, this.warp.mul(0.68));
    const shade = this.deep.mul(0.065).add(colour.mul(wash.mul(0.031).add(specular.mul(0.093))));
    const glow = face.mul(panelLight.mul(PANEL_LEVEL).add(strike).mul(lamp.mul(0.86).add(0.14)))
      .mul(axial.mul(-0.62).add(0.77));
    const inset = smoothstep(0.1, 0.17, edge).mul(0.5).add(0.5);
    const rim = stripe(abs(edge.sub(0.139)), 0.009, bevel).mul(0.13).mul(random);
    const marker = stripe(abs(end.sub(0.15)), 0.012, py).mul(oneMinus(smoothstep(0.1, 0.12, abs(lateral.sub(0.19)))))
      .mul(smoothstep(0.24, 0.47, offset)).mul(0.7);
    const highlights = lip.mul(specular.mul(0.48).add(0.08)).add(marker).add(reflection).add(rim);
    const lacquer = shade.add(glow).mul(plate).mul(inset).add(this.hot.mul(highlights));

    // Six recessed runners provide longer lines of perspective than the shifting patchwork.
    const runner = smoothstep(0.7, 0.95, cos(lane.mul(TAU / 4)));
    const pair = stripe(abs(lateral.add(0.29)), 0.026, px).add(stripe(abs(lateral.add(0.2)), 0.009, px).mul(0.4));
    const slot = pair.mul(smoothstep(0.08, 0.18, end)).mul(runner);
    const spark = smoothstep(0.9, 1, sin(along.mul(3.1).add(azimuth.mul(7)).add(this.phase.mul(9))));
    const power = this.high.mul(spark).mul(1.4).add(this.intensity.mul(0.23)).add(0.11);
    const wire = face.mul(filament.mul(power).add(slot.mul(this.intensity.mul(0.6).add(0.45)))).mul(SEAM_LEVEL);
    const distance = abs(depth.sub(this.ring));
    const kick = stripe(distance, 0.13, fwidth(depth)).mul(1.2)
      .add(oneMinus(smoothstep(0, 1.65, distance)).mul(0.26));
    const wave = mix(this.side, this.hot, 0.36).mul(kick).mul(this.intensity.mul(0.72).add(0.28));
    const wall = lacquer.add(wire).mul(detail).add(wave);
    const fade = oneMinus(smoothstep(12, LENGTH, depth));
    const haze = this.main.mul(smoothstep(8, 32, depth)).mul(0.032).mul(oneMinus(smoothstep(32, LENGTH, depth)));
    material.fragmentNode = vec4(wall.mul(fade).add(haze), this.opacity);
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1, COLUMNS * 3, 64), material);
    mesh.frustumCulled = false;
    mesh.renderOrder = -1;
    this.group.add(mesh);
  }

  update(frame: VizFrame, time: number, colors: SceneColors, fade: number): void {
    const hit = this.reaction;
    hit.update(frame, time);
    const elapsed = time - this.lastTime;
    const beat = pushedBeat(frame);
    const energy = frame.intensity;
    if (elapsed > 0 && elapsed <= frame.dt * 2 + 0.001) {
      const advance = beat - this.lastBeat;
      const pulse = frame.hasGrid && frame.playing && advance >= 0 && advance <= 1 ? advance : 0;
      const amount = (this.lastIntensity + energy) * 0.5;
      const drift = elapsed * (1.45 + amount * 1.8);
      const push = pulse * BEAT_TRAVEL * (0.22 + amount * 0.78);
      const live = frame.hasGrid ? 0 : Math.expm1(Math.min(elapsed, hit.kickAge) * LIVE_DECAY)
        * Math.exp(-LIVE_DECAY * hit.kickAge) * amount * BEAT_TRAVEL;
      this.travel.value += drift + push + live;
    }
    this.lastBeat = beat;
    this.lastTime = time;
    this.lastIntensity = energy;
    this.warp.value = ease(0, 0.13, hit.dropAge) * (1 - ease(0.68, 1.72, hit.dropAge));
    this.ring.value = 3.6 + hit.kickAge * RING_SPEED;
    if (this.lastSnare !== hit.snareCount) {
      this.lastSnare = hit.snareCount;
      this.flash.value.x = (hit.snareCount * 11) % COLUMNS;
      this.flash.value.y = Math.floor((this.travel.value + 8) / PITCH);
    }
    this.flash.value.z = Math.exp(-hit.snareAge / 0.12);
    this.radius.value = RADIUS * (1 + 0.075 * frame.bass);
    this.turn.value = time * 0.13;
    this.phase.value = time * 0.54;
    this.high.value = frame.high;
    this.intensity.value = energy;
    this.opacity.value = fade;
    this.main.value.copy(colors.main);
    this.hot.value.copy(colors.hot);
    this.deep.value.copy(colors.deep);
    accent(this.side.value, colors.main, -36);
  }

  cameraPose(_frame: VizFrame, time: number, out: CameraPose): void {
    out.position.set(0.29 * Math.sin(time * 0.61), 0.21 * Math.cos(time * 0.47), 0);
    out.target.set(0, 0, -11);
    out.fov = VIEW + 10 * this.warp.value;
    out.roll = 0.09 * Math.sin(time * 0.37);
  }
}
