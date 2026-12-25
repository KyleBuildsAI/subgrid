import * as THREE from 'three/webgpu';
import { abs, attribute, dot, exp2, float, fract, fwidth, max, min, mix, oneMinus, positionLocal, smoothstep, texture, uniform, uv, vec2, vec4 } from 'three/tsl';
import type { VizFrame } from '../frame';
import { smoothstep as ease, type CameraPose, type SceneColors, type VizScene } from '../scene-types';
import { accent, Reaction } from './reaction';

// At a 56 degree field of view the wings sit at 23% and 77% of the frame at 16:9.
const FIELD_OF_VIEW = 56;
const EYE_Z = 10;
const STAGE_Z = -9;
const WING_X = 9.6;
const WING_Y = -1.25;
const CENTRE_Y = -3.5;
const FLOOR_Y = -5.8;
const BEAMS = 14; // Per scanner. Leave space for the smoke between adjacent rays.
const REACH = 4.8; // World units from the optical axis at the near end of a shaft.
const NEAR = 0.75; // Metres in front of the eye, after the shaft has faded.
const SCATTER = 0.19; // Metres either side of the beam occupied by lit smoke.
const CORE = 0.014 / SCATTER; // Half power at 14 mm, about 1.5 pixels across at the rig in 1080p.
const GAIN = 1.7; // Linear light, so only the hot core and intersections feed the bloom.
const HAZE = 0.065; // Peak linear light behind the truss.
const DROP_SECONDS = 1.95; // Time from fully opening the fan to returning to the bar pattern.
const IDLE_BAR = 3.8; // Seconds per pattern without a grid.
const NOISE_SIZE = 256; // Texels. The finest octave still has four samples per cell.
const TAU = Math.PI * 2;

// Pre-filter the smoke once. Wrapping each lattice before interpolation avoids a seam as it drifts.
function smokeMap(): THREE.DataTexture {
  const size = NOISE_SIZE;
  const density = new Float32Array(size * size);
  let seed = 47;
  for (let cells = 4, amplitude = 0.54; cells <= size / 4; cells *= 2, amplitude *= 0.62) {
    const noise = new Float32Array(cells * cells);
    for (let i = 0; i < noise.length; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      noise[i] = (seed / 4294967296 - 0.5) * amplitude;
    }
    for (let y = 0; y < size; y++) {
      const v = y * cells / size;
      const row = Math.floor(v);
      const t = ease(0, 1, v - row);
      const a = row * cells;
      const b = ((row + 1) % cells) * cells;
      for (let x = 0; x < size; x++) {
        const u = x * cells / size;
        const left = Math.floor(u);
        const right = (left + 1) % cells;
        const s = ease(0, 1, u - left);
        const low = noise[a + left] * (1 - s) + noise[a + right] * s;
        const high = noise[b + left] * (1 - s) + noise[b + right] * s;
        density[y * size + x] += low * (1 - t) + high * t;
      }
    }
  }
  const data = Uint8ClampedArray.from(density, (d) => (d + 0.5) * 255);
  const map = new THREE.DataTexture(new Uint8Array(data.buffer), size, size, THREE.RedFormat);
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.generateMipmaps = true;
  map.magFilter = THREE.LinearFilter;
  map.minFilter = THREE.LinearMipmapLinearFilter;
  map.needsUpdate = true;
  return map;
}

type Scalar = THREE.Node<'float'>;
type Point = THREE.Node<'vec2'>;

function pool(point: Point): Scalar {
  return exp2(dot(point, point).negate());
}

// Two parallel chords connected with alternating diagonal braces.
function truss(along: Scalar, across: Scalar): Scalar {
  const chord = abs(abs(across).sub(0.34));
  const zigzag = abs(fract(along.mul(0.58)).sub(0.5)).mul(1.36).sub(0.34);
  const brace = abs(across.sub(zigzag)).mul(1.6);
  const pixel = max(fwidth(across), fwidth(along));
  return oneMinus(smoothstep(0.022, pixel.add(0.052), min(chord, brace)));
}

/** Three synchronised scanners throwing fans of light over a smoky stage. */
export class LasersScene implements VizScene {
  readonly name = 'LASERS';
  readonly group = new THREE.Group();
  readonly fogNear = 20;
  readonly fogFar = 31;
  private readonly hits = new Reaction();
  private readonly main = uniform(new THREE.Color());
  private readonly hot = uniform(new THREE.Color());
  private readonly deep = uniform(new THREE.Color());
  private readonly second = uniform(new THREE.Color());
  private readonly drift = uniform(new THREE.Vector2());
  private readonly level = uniform(0);
  private readonly opacity = uniform(0);
  private readonly field = smokeMap();
  private readonly patterns = new Float32Array(5);
  private readonly position = new THREE.BufferAttribute(new Float32Array(BEAMS * 3 * 4 * 3), 3).setUsage(THREE.DynamicDrawUsage);
  private readonly power = new THREE.BufferAttribute(new Float32Array(BEAMS * 3 * 4), 1).setUsage(THREE.DynamicDrawUsage);

  constructor() {
    this.group.add(this.makeStage(), this.makeBeams());
  }

  // Broad curls carry finer wisps across the beams. A second velocity keeps the shapes changing.
  private smoke(point: Point): Scalar {
    const cloud = texture(this.field, point.mul(vec2(0.042, 0.063)).add(this.drift)).r;
    const wisp = texture(this.field, point.yx.mul(vec2(0.22, -0.13)).sub(this.drift.yx.mul(1.6)).add(cloud.mul(0.23))).r;
    return smoothstep(0.21, 0.79, cloud.mul(0.64).add(wisp.mul(0.36)));
  }

  private makeStage(): THREE.Mesh {
    const point = positionLocal.xy;
    const x = abs(point.x);
    const y = point.y;
    const wing = vec2(x.sub(WING_X), y.sub(WING_Y));
    const centre = vec2(point.x, y.sub(CENTRE_Y));
    const smoke = this.smoke(point);
    const towers = truss(y, wing.x).mul(oneMinus(smoothstep(6.5, 6.55, y)));
    const bridge = truss(point.x, y.sub(6.2));
    const shadow = oneMinus(max(towers, bridge).mul(0.93));
    const backlight = pool(wing.mul(vec2(0.18, 0.15))).add(pool(centre.mul(vec2(0.16, 0.13))));
    const mist = backlight.mul(smoke.mul(smoke).mul(1.8).add(0.18)).mul(shadow);
    const wash = this.main.mul(HAZE).add(this.deep.mul(0.3)).mul(mist);

    // Short horizontal lens streaks tie the fans to their scanners even with only a few rays lit.
    const source = (p: Point) => pool(p.mul(vec2(0.57, 20))).mul(0.55)
      .add(pool(p.mul(1.8)).mul(0.34)).add(pool(p.mul(8)).mul(3));
    const lights = this.hot.mul(source(wing)).add(this.second.mul(source(centre)));

    // The rough floor stretches each reflection vertically and breaks it into fine ripples.
    const depth = max(float(FLOOR_Y).sub(y), 0);
    const ripple = texture(this.field, point.mul(vec2(0.11, 1.75))).r;
    const spread = depth.mul(0.21).add(0.56);
    const pools = this.main.mul(pool(vec2(wing.x.div(spread), depth.mul(0.46))))
      .add(this.second.mul(pool(vec2(point.x.div(spread), depth.mul(0.34)))));
    const reflection = pools.mul(ripple.mul(ripple).mul(0.29)).add(this.deep.mul(smoke.mul(0.07)));
    const color = mix(reflection, wash.add(lights), smoothstep(FLOOR_Y - 0.04, FLOOR_Y + 0.04, y));
    const material = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, fog: false });
    material.name = 'LASERS stage';
    material.fragmentNode = vec4(color.mul(this.level), this.opacity);
    const stage = new THREE.Mesh(new THREE.PlaneGeometry(90, 36), material);
    stage.position.z = STAGE_Z;
    stage.renderOrder = -1;
    return stage;
  }

  private makeBeams(): THREE.Mesh {
    const geometry = new THREE.BufferGeometry();
    const coordinates: number[] = [];
    const indices: number[] = [];
    const accents: number[] = [];
    for (let i = 0; i < BEAMS * 3; i++) {
      const first = i * 4;
      coordinates.push(-1, 0, 1, 0, -1, 1, 1, 1);
      indices.push(first, first + 1, first + 2, first + 2, first + 1, first + 3);
      const weight = i >= BEAMS && i < BEAMS * 2 ? 0.94 : 0;
      accents.push(weight, weight, weight, weight);
    }
    geometry.setIndex(indices);
    geometry.setAttribute('position', this.position);
    geometry.setAttribute('power', this.power);
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute(coordinates, 2));
    geometry.setAttribute('tintWeight', new THREE.Float32BufferAttribute(accents, 1));

    const edge = uv().x;
    const along = uv().y;
    const tint = attribute<'float'>('tintWeight', 'float');
    const power = attribute<'float'>('power', 'float');
    // The apparent core expands naturally in perspective. Conserve energy below a pixel.
    const width = max(CORE, fwidth(edge).mul(0.78));
    const d = edge.div(width);
    const core = exp2(d.mul(d).negate()).mul(CORE).div(width);
    const scatter = exp2(edge.mul(edge).mul(-6)).mul(0.085);
    const smoke = this.smoke(positionLocal.xy.add(positionLocal.z.mul(vec2(0.24, 0.32))));
    const brightness = core.add(scatter).mul(smoke.mul(smoke).mul(1.93).add(0.37));
    const extinction = oneMinus(along.mul(0.73)).mul(oneMinus(smoothstep(0.65, 1, along)));
    const color = mix(mix(this.main.rgb, this.second.rgb, tint), this.hot.rgb, exp2(along.mul(-10)).mul(0.65));
    const material = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, fog: false, blending: THREE.AdditiveBlending });
    material.name = 'LASERS shafts';
    material.fragmentNode = vec4(color.mul(brightness).mul(power).mul(extinction), this.opacity);
    const mesh = new THREE.Mesh(geometry, material);
    mesh.frustumCulled = false;
    mesh.renderOrder = 1;
    return mesh;
  }

  // Parallel ribbon edges make a constant physical width. Aim relative to the sightline to each head.
  private aim(beam: number, rig: number, angle: number, gain: number): void {
    const x = rig * WING_X;
    const y = rig === 0 ? CENTRE_Y : WING_Y;
    const dx = Math.sin(angle);
    const dy = Math.cos(angle);
    const endX = x * NEAR / (EYE_Z - STAGE_Z) + dx * REACH;
    const endY = y * NEAR / (EYE_Z - STAGE_Z) + dy * REACH;
    const w = dy * SCATTER;
    const h = dx * SCATTER;
    const i = beam * 4;
    this.position.setXYZ(i, x - w, y + h, STAGE_Z);
    this.position.setXYZ(i + 1, x + w, y - h, STAGE_Z);
    this.position.setXYZ(i + 2, endX - w, endY + h, EYE_Z - NEAR);
    this.position.setXYZ(i + 3, endX + w, endY - h, EYE_Z - NEAR);
    this.power.array.fill(gain, i, i + 4);
  }

  update(frame: VizFrame, time: number, colors: SceneColors, fade: number): void {
    this.hits.update(frame, time);
    const { kickAge, snareAge, snareCount, dropAge } = this.hits;
    const energy = ease(0.06, 0.92, frame.intensity);
    const burst = ease(0, 0.09, dropAge) * (1 - ease(0.46, DROP_SECONDS, dropAge));
    const kick = Math.exp(-kickAge / 0.15);
    const flick = (snareCount % 2 ? 1 : -1) * ease(0, 0.045, snareAge) * Math.exp(-snareAge / 0.17);
    this.main.value.copy(colors.main);
    this.hot.value.copy(colors.hot);
    this.deep.value.copy(colors.deep);
    accent(this.second.value, colors.main);
    this.opacity.value = fade;
    this.drift.value.set(time * 0.021, time * -0.015);
    this.level.value = 0.53 + 0.35 * energy + 0.25 * burst + 0.1 * kick;

    // Cross the scanner programs over the first third of a bar. Negative bars are the pickup.
    const bar = frame.playing && frame.hasGrid ? frame.bar + (frame.barBeat + frame.beatPhase) / 4 : time / IDLE_BAR;
    const n = Math.floor(bar);
    const phase = bar - n;
    const p = this.patterns;
    const index = ((n % p.length) + p.length) % p.length;
    p.fill(0);
    p[index] = ease(0, 0.33, phase);
    p[(index + p.length - 1) % p.length] = 1 - p[index];
    const sway = 0.12 * Math.sin(time * 0.53) + 0.11 * flick;
    const active = energy + (1 - energy) * burst;
    const open = 0.76 - 0.32 * Math.cos(TAU * phase);
    const eighth = phase * 8;
    const chase = Math.floor(eighth);
    const sweep = ease(0, 0.44, eighth - chase);
    for (let rig = -1; rig <= 1; rig++) {
      const tilt = rig * (-0.44 - 0.19 * frame.bass);
      for (let i = 0; i < BEAMS; i++) {
        const u = i * 2 / (BEAMS - 1) - 1;
        const rest = tilt + u * 0.76;
        const fan = tilt + u * open;
        const crossing = rig === 0 ? u * 0.52 : -rig * (1.22 + 0.11 * Math.sin(TAU * phase)) + u * 0.26;
        const wave = rest + 0.23 * Math.sin(4.6 * u + TAU * phase);
        const sheet = (rig || -Math.sign(u)) * (-1.19 + 0.15 * Math.sin(time * 0.78)) + u * 0.25;
        const program = p[0] * fan + p[1] * crossing + p[2] * wave + p[3] * rest + p[4] * sheet;
        const spread = rest + energy * (program - rest);
        const angle = sway + spread + burst * (tilt + u * 1.22 - spread);

        // Chase one quarter of each rig at a time. Kicks lift local contrast without a full flash.
        const group = (i - chase + 8) % 4;
        const runner = group === 0 ? sweep : group === 3 ? 1 - sweep : 0;
        const chaseGain = 1 + p[3] * energy * (1 - burst) * (runner * 1.22 - 0.58);
        const rank = (i * 5 + 2) % BEAMS;
        const lit = ease(rank - 1, rank, 2 + (BEAMS - 3) * active);
        const glint = i % 3 === 0 ? frame.high * 0.54 : 0;
        const power = GAIN * (0.74 + 0.2 * energy + 0.39 * kick + glint) * chaseGain * lit;
        this.aim((rig + 1) * BEAMS + i, rig, angle, power);
      }
    }
    this.position.needsUpdate = true;
    this.power.needsUpdate = true;
  }

  cameraPose(_frame: VizFrame, time: number, out: CameraPose): void {
    out.position.set(0.36 * Math.sin(time * 0.21), 0.13 * Math.cos(time * 0.35), EYE_Z);
    out.target.set(0, 0, STAGE_Z);
    out.fov = FIELD_OF_VIEW;
    out.roll = 0.012 * Math.sin(time * 0.33);
  }
}
