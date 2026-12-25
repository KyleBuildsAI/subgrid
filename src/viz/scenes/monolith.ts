import * as THREE from 'three/webgpu';
import {
  abs, atan, attribute, cameraPosition, dot, exp, float, floor, Fn, fract, fwidth, length, max, min, mix, normalize,
  oneMinus, positionWorld, reflect, sin, smoothstep, uniform, uniformArray, varying, vec2, vec3, vec4,
} from 'three/tsl';
import { spectrumAt, type VizFrame } from '../frame';
import { smoothstep as ease, type CameraPose, type SceneColors, type VizScene } from '../scene-types';
import { Reaction } from './reaction';
import { evenGain, shadeAccent } from './tint';

// World units. About 60 columns span the picture at the centre of the field.
const CELL = 0.62;
const HALF = 0.268; // Half the width of a column. What is left of the cell is the gap.
const BEVEL = 0.022;
const COLUMNS = 80;
const ROWS = 72;
const CENTRE = new THREE.Vector2(0, -2.6); // Where the rings start and the staircase turns.
const FIELD_Z = -8.5; // Middle of the field, behind the centre because the far side shows more of it.
const FLOOR = -8; // The columns stand in light down here.
const VIEW = 33;
const RING_SPEED = 21; // Units per second. A ring leaves the picture in one bar.
const RING_WIDTH = 1.5;
const RING_FADE = 0.62; // Seconds to 1/e.
const RINGS = 3; // Kicks that still travel when the next one lands.
const BANDS = 24;
const STAIR_PITCH = 3.5; // Climb per turn.
const STAIR_WIDTH = 3.15; // From one flight to the next, outward.
const STAIR_STEPS = 20; // Steps per turn.
const STAIR_WELL = 1.9; // Radius of the open middle.
const KEY = new THREE.Vector3(-0.78, 0.36, -0.52).normalize(); // Low light from the far left, so that shadows run toward the eye.
const SHADOW_STEPS = 5;
const TAU = Math.PI * 2;

type Scalar = THREE.Node<'float'>;
type Point = THREE.Node<'vec2'>;

function square(x: Scalar): Scalar {
  return x.mul(x);
}

/** A stable random number per column. */
function chance(cell: Point): Scalar {
  const p = fract(cell.mul(vec2(0.1031, 0.1137)).add(0.37));
  const q = p.add(dot(p, p.yx.add(19.19)));
  return fract(q.x.add(q.y).mul(q.x.mul(7.31).add(3.7)));
}

/** The top and the four sides, each with its own flat normal. y runs from 0 at the floor to 1 at the top. */
function columnGeometry(): THREE.InstancedBufferGeometry {
  const position: number[] = [];
  const normal: number[] = [];
  const index: number[] = [];
  const face = (points: number[][], n: number[]) => {
    const base = position.length / 3;
    for (const p of points) {
      position.push(...p);
      normal.push(...n);
    }
    index.push(base, base + 1, base + 2, base, base + 2, base + 3);
  };
  face([[-1, 1, 1], [1, 1, 1], [1, 1, -1], [-1, 1, -1]], [0, 1, 0]);
  for (const [x, z] of [[1, 0], [0, 1], [-1, 0], [0, -1]]) {
    face([[x - z, 0, z + x], [x + z, 0, z - x], [x + z, 1, z - x], [x - z, 1, z + x]], [x, 0, z]);
  }
  const geometry = new THREE.InstancedBufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normal, 3));
  geometry.setIndex(index);
  const cells = new Float32Array(COLUMNS * ROWS * 2);
  for (let i = 0; i < COLUMNS * ROWS; i++) {
    cells[i * 2] = (i % COLUMNS - COLUMNS / 2 + 0.5) * CELL;
    // Front to back, so that the depth test saves the shading of hidden columns.
    cells[i * 2 + 1] = FIELD_Z + (ROWS / 2 - 0.5 - Math.floor(i / COLUMNS)) * CELL;
  }
  geometry.setAttribute('cell', new THREE.InstancedBufferAttribute(cells, 2));
  geometry.instanceCount = COLUMNS * ROWS;
  return geometry;
}

/** A field of polished stone columns that stand in light and move like water. */
export class MonolithScene implements VizScene {
  readonly name = 'MONOLITH';
  readonly group = new THREE.Group();
  readonly fogNear = 14;
  readonly fogFar = 40;
  private readonly reaction = new Reaction();
  private readonly main = uniform(new THREE.Color());
  private readonly hot = uniform(new THREE.Color());
  private readonly side = uniform(new THREE.Color());
  private readonly deep = uniform(new THREE.Color());
  private readonly fade = uniform(1);
  private readonly phase = uniform(new THREE.Vector3());
  private readonly swell = uniform(0);
  private readonly rings = uniform(new THREE.Vector3());
  private readonly ringHeight = uniform(new THREE.Vector3());
  private readonly stair = uniform(0);
  private readonly turn = uniform(0);
  private readonly gap = uniform(1);
  private readonly keyLevel = uniform(1);
  private readonly pattern = uniform(new THREE.Vector4());
  private readonly strike = uniform(0);
  private readonly sheen = uniform(0);
  private readonly drift = uniform(new THREE.Vector3());
  private readonly levels = new Array<number>(BANDS).fill(0);
  private readonly bands = uniformArray<'float'>(this.levels, 'float');
  private readonly kickTimes = new Array<number>(RINGS).fill(-99);
  private kicks = 0;

  constructor() {
    const mesh = new THREE.Mesh(columnGeometry(), this.makeMaterial());
    mesh.frustumCulled = false;
    // The floor is the light itself. It shows where two rows of gaps line up with the eye.
    const material = new THREE.MeshBasicNodeMaterial({ fog: false });
    material.name = 'MONOLITH floor';
    const reach = length(positionWorld.xz.sub(vec2(CENTRE.x, CENTRE.y)));
    material.fragmentNode = vec4(this.main.mul(exp(reach.mul(-0.17))).mul(this.gap).mul(this.fade).mul(0.3), 1);
    const floorMesh = new THREE.Mesh(new THREE.PlaneGeometry(60, 60).rotateX(-Math.PI / 2), material);
    floorMesh.position.set(0, FLOOR + 0.5, FIELD_Z);
    this.group.add(mesh, floorMesh);
  }

  /** Height of the field at a point, smooth between the columns apart from the staircase, and the light it raises in the gaps. */
  private field(at: Point): { height: Scalar; light: Scalar } {
    const p = at.sub(vec2(CENTRE.x, CENTRE.y));
    const r = length(p).max(0.001);
    const wave = sin(p.x.mul(0.31).add(p.y.mul(0.19)).add(this.phase.x)).mul(0.95)
      .add(sin(p.x.mul(-0.21).add(p.y.mul(0.43)).sub(this.phase.y)).mul(0.7))
      .add(sin(p.x.mul(0.83).add(sin(p.y.mul(0.37)).mul(1.3)).add(this.phase.z)).mul(0.28));
    const place = abs(p.x).mul((BANDS - 1) / 21).min(BANDS - 1.001);
    const low = floor(place);
    const level = mix(this.bands.element(low.toInt()), this.bands.element(low.add(1).toInt()), smoothstep(0, 1, place.sub(low)));
    // The spectrum stands as a ridge behind the centre and dies away toward the eye.
    const ridge = p.y.add(4.6).mul(0.21);
    const spectrum = level.mul(exp(square(ridge).negate()).mul(0.9).add(0.1));
    const d = vec3(r).sub(this.rings).div(RING_WIDTH);
    const crest = dot(vec3(exp(square(d.x).negate()), exp(square(d.y).negate()), exp(square(d.z).negate())), this.ringHeight);
    // A wide bowl gives the field a middle to look into.
    const bowl = square(oneMinus(exp(r.mul(-0.13)))).mul(2.6);
    // In calm passages one soft light wanders under the stones and lifts them.
    const wander = exp(dot(p.sub(this.drift.xy), p.sub(this.drift.xy)).mul(-0.055)).mul(this.drift.z);
    const sea = bowl.add(wave.mul(this.swell)).add(spectrum).add(crest).add(wander.mul(0.9));
    // One endless ramp: the turn that ends at the seam of the angle goes on one flight further out.
    const angle = atan(p.y, p.x).div(TAU).add(0.5).add(this.turn);
    const flight = floor(r.div(STAIR_WIDTH).sub(angle));
    const steps = floor(flight.add(angle).mul(STAIR_STEPS)).div(STAIR_STEPS);
    const well = smoothstep(STAIR_WELL + 0.2, STAIR_WELL - 0.2, r).mul(5);
    const stair = steps.mul(STAIR_PITCH).sub(3.2).sub(well);
    const middle = exp(r.mul(-0.17));
    const calm = middle.mul(0.95).add(0.09).add(crest.mul(0.62)).add(spectrum.mul(0.24)).add(wander.mul(1.35));
    return { height: mix(sea, stair, this.stair), light: mix(calm, middle.mul(2.4).add(0.3), this.stair) };
  }

  private makeMaterial(): THREE.MeshBasicNodeMaterial {
    const cell = attribute<'vec2'>('cell', 'vec2');
    const corner = attribute<'vec3'>('position', 'vec3');
    const facing = attribute<'vec3'>('normal', 'vec3');
    const seed = chance(cell);
    const offset = (at: Point) => chance(at).sub(0.5).mul(0.62).mul(oneMinus(this.stair));
    const here = this.field(cell);
    const top = here.height.add(offset(cell)).toVar();
    const material = new THREE.MeshBasicNodeMaterial({ fog: false });
    material.name = 'MONOLITH columns';
    material.positionNode = vec3(cell.x.add(corner.x.mul(HALF)), mix(FLOOR, top, corner.y), cell.y.add(corner.z.mul(HALF)));

    const beside = (x: number, z: number) => {
      const at = cell.add(vec2(x * CELL, z * CELL));
      return this.field(at).height.add(offset(at));
    };
    // How far each neighbour rises above this column.
    const around = varying(vec4(beside(1, 0), beside(0, 1), beside(-1, 0), beside(0, -1)).sub(top));
    const local = varying(corner.xz.mul(HALF));
    const normal = varying(facing);
    const roof = varying(top);
    const random = varying(seed);
    // Where a ring, the ridge and the middle meet, the light levels off instead of burning out.
    const raised = varying(here.light).mul(this.gap);
    const light = raised.div(raised.mul(1.5).add(0.8));
    const lamp = varying(this.lamps(cell, seed));

    material.fragmentNode = Fn(() => {
      const point = positionWorld;
      const away = cameraPosition.sub(point);
      const distance = length(away);
      const view = away.div(distance);
      const key = vec3(KEY.x, KEY.y, KEY.z);
      const isTop = smoothstep(0.5, 0.9, normal.y);

      // Soft shadow: walk the smooth field toward the light and keep the worst obstruction.
      const shadow = float(1).toVar();
      const slope = KEY.y / Math.hypot(KEY.x, KEY.z);
      const toward = vec2(KEY.x, KEY.z).normalize();
      for (let i = 1; i <= SHADOW_STEPS; i++) {
        const reach = CELL * (0.75 * i + 0.16 * i * i);
        const over = this.field(point.xz.add(toward.mul(reach))).height.sub(point.y).div(reach).sub(slope);
        shadow.assign(min(shadow, oneMinus(smoothstep(-0.35, 0.75, over))));
      }

      // Contact with higher neighbours: dark in the corner, and a little of their light on the stone.
      const edge = vec4(local.x.negate(), local.y.negate(), local.x, local.y).add(HALF).toVar();
      const close = vec4(HALF * 2).sub(edge).mul(-7).toVar();
      const near = vec4(exp(close.x), exp(close.y), exp(close.z), exp(close.w));
      const rise = around.clamp(0, 1.2);
      const buried = dot(near.mul(rise), vec4(0.75)).min(1);

      // Tops. Every stone is tilted a little, so that each one catches another part of the long lamp above.
      const tilt = vec2(random, fract(random.mul(37.7))).sub(0.5);
      const polished = normalize(vec3(tilt.x.mul(0.085), 1, tilt.y.mul(0.11)).add(vec3(normal.x, 0, normal.z).mul(4)));
      const mirror = reflect(view.negate(), polished);
      const facingEye = dot(view, polished).clamp(0, 1);
      const fresnel = square(square(oneMinus(facingEye))).mul(oneMinus(facingEye)).mul(0.9).add(0.055);
      const strip = mirror.y.mul(0.5).add(mirror.z.mul(0.86)).add(0.17);
      const bank = exp(square(strip.div(0.115)).negate()).mul(oneMinus(smoothstep(0.25, 0.85, abs(mirror.x.sub(this.sheen)))));
      const wash = smoothstep(-0.7, 0.9, mirror.x.negate()).mul(0.055);
      const gloss = fresnel.mul(bank.mul(3.4).add(wash.mul(7))).min(0.3);
      const diffuse = dot(polished, key).max(0).mul(shadow).mul(this.keyLevel);
      const stone = this.main.mul(diffuse.mul(0.25).add(gloss.mul(shadow.mul(0.6).add(0.4)))).add(this.deep.mul(0.018));

      // The ground edge of each stone is a thin bright line on the side of the light.
      const rim = HALF - 0.008;
      const pixel = max(fwidth(local.x), fwidth(local.y)).max(0.0005);
      const wide = pixel.mul(0.8).max(BEVEL * 0.6);
      const line = (d: Scalar) => oneMinus(smoothstep(0, wide, abs(d.sub(rim)))).mul(float(BEVEL * 0.6).div(wide));
      const lit = line(local.x.negate()).mul(0.9).add(line(local.y.negate()).mul(0.65)).add(line(local.y).mul(0.13)).add(line(local.x).mul(0.08));
      const ridge = mix(this.main, this.hot, 0.35).mul(lit).mul(shadow.mul(0.85).add(0.1)).mul(this.keyLevel).mul(0.42);

      // A lamp set into the stone, with a dark border.
      const border = max(abs(local.x), abs(local.y));
      const inset = oneMinus(smoothstep(HALF - 0.075, HALF - 0.05 + 0.01, border));
      const glow = mix(this.side, this.hot, 0.72).mul(lamp).mul(inset.mul(oneMinus(square(border.div(HALF)).mul(0.6))).add(0.05)).mul(this.strike);
      const bounce = this.main.mul(buried).mul(light).mul(0.26);
      const roofLight = stone.add(ridge).mul(oneMinus(buried.mul(0.72))).add(bounce).add(glow);

      // Sides. The light stands in the gap and climbs the wall above the neighbour's top.
      const which = vec4(normal.x, normal.z, normal.x.negate(), normal.z.negate()).max(0);
      const neighbour = roof.add(dot(around, which));
      const above = point.y.sub(neighbour);
      const climb = exp(above.max(0).mul(-2.1)).mul(0.62).add(exp(above.max(0).mul(-0.5)).mul(this.stair.mul(0.3).add(0.15)));
      // Deeper in the gap it gets brighter, down to the glowing floor.
      const deepness = oneMinus(exp(above.min(0).mul(0.9)));
      // In the staircase the gaps dim and the light in its well falls on the walls that face it.
      const slit = mix(1, 0.3, this.stair.mul(smoothstep(0.02, -0.02, above)));
      const toWell = vec3(CENTRE.x, -3.4, CENTRE.y).sub(point);
      const flood = dot(normal, normalize(toWell)).max(0).mul(exp(length(toWell).mul(-0.13))).mul(this.stair).mul(1.5);
      const well = climb.mul(2.1).add(deepness.mul(0.3)).mul(light).mul(slit).add(flood.mul(smoothstep(-0.02, 0.02, above)));
      const across = abs(local.x.mul(normal.z).add(local.y.mul(normal.x))).div(HALF);
      const column = oneMinus(square(across).mul(0.35));
      const hue = mix(this.side, this.main, smoothstep(0.1, 0.55, well));
      const wall = mix(hue, this.hot, smoothstep(0.45, 1.35, well).mul(0.7)).mul(well).mul(column).add(stone.mul(0.7));

      const color = mix(wall, roofLight, isTop);
      // The field sinks into the dark far away and toward its border.
      const depth = oneMinus(smoothstep(20, 41, distance)).mul(oneMinus(smoothstep(17, 24, length(point.xz.sub(vec2(0, FIELD_Z + 2))))));
      const mist = this.deep.mul(smoothstep(17, 34, distance)).mul(0.1);
      return vec4(color.mul(depth).add(mist).mul(this.fade), 1);
    })();
    return material;
  }

  /** Four figures of lit tops, chosen by the weights in `pattern`: rings, a cross weave, diagonals and a scatter. */
  private lamps(cell: Point, seed: Scalar): Scalar {
    const p = cell.sub(vec2(CENTRE.x, CENTRE.y));
    const grid = floor(cell.div(CELL).add(0.25));
    const parts = (n: Scalar, period: number) => fract(n.div(period).add(0.5 / period));
    const first = oneMinus(smoothstep(0.24, 0.26, parts(floor(length(p).div(CELL)), 4)));
    const weave = (n: Scalar) => oneMinus(smoothstep(0.19, 0.21, parts(n, 5)));
    const second = weave(grid.x).mul(weave(grid.y));
    const third = weave(grid.x.add(grid.y.mul(2)));
    const fourth = smoothstep(0.87, 0.875, seed);
    return dot(vec4(first, second, third, fourth), this.pattern).mul(exp(length(p).mul(-0.055)));
  }

  update(frame: VizFrame, time: number, colors: SceneColors, fade: number): void {
    const hit = this.reaction;
    hit.update(frame, time);
    const energy = frame.intensity;
    if (hit.kickCount !== this.kicks) {
      this.kicks = hit.kickCount;
      this.kickTimes[this.kicks % RINGS] = time - hit.kickAge;
    }
    const age = (i: number) => (hit.kickAge > 90 ? 99 : Math.max(0, time - this.kickTimes[i]));
    const crest = (i: number) => (0.8 + 1.7 * energy) * Math.exp(-age(i) / RING_FADE) * ease(0, 0.07, age(i));
    this.rings.value.set(age(0), age(1), age(2)).multiplyScalar(RING_SPEED);
    this.ringHeight.value.set(crest(0), crest(1), crest(2));
    const open = ease(0, 0.34, hit.dropAge) * (1 - ease(1.45, 2.35, hit.dropAge));
    const kick = Math.exp(-hit.kickAge / 0.16);
    this.stair.value = open;
    this.turn.value = -(time * 0.045) % 1;
    this.fade.value = fade;
    this.main.value.copy(colors.main);
    this.hot.value.copy(colors.hot);
    this.deep.value.copy(colors.deep);
    shadeAccent(this.side.value, colors.main, 34);
    const gain = evenGain(colors.main);
    this.main.value.multiplyScalar(gain);
    this.side.value.multiplyScalar(evenGain(this.side.value));
    this.hot.value.multiplyScalar(0.4 + 0.6 * gain);
    const calm = 1 - ease(0.12, 0.6, energy);
    this.drift.value.set(5.2 * Math.sin(time * 0.17 + 0.35), 3.6 * Math.sin(time * 0.11 + 0.1), calm * (0.85 + 0.15 * Math.sin(time * 0.6)));
    this.phase.value.set(time * 0.52, time * 0.41, time * 0.67);
    this.swell.value = 0.55 + 1.05 * frame.bass;
    this.gap.value = (0.86 + 0.32 * energy + 0.3 * kick * energy) * (1 - 0.25 * open) * (1 - 0.6 * Math.exp(-hit.dropAge / 0.35));
    // The picture as a whole flashes on a drop. The stone holds back, so that its shape stays.
    this.keyLevel.value = (0.85 + 0.35 * frame.high + 0.25 * energy) * (1 - 0.45 * Math.exp(-hit.dropAge / 0.35));
    this.sheen.value = 0.34 * Math.sin(time * 0.21);
    const figure = hit.snareCount % 4;
    this.pattern.value.set(+(figure === 0), +(figure === 1), +(figure === 2), +(figure === 3));
    this.strike.value = 1.5 * ease(0, 0.02, hit.snareAge) * Math.exp(-hit.snareAge / 0.19) * (0.4 + 0.6 * energy);
    for (let i = 0; i < BANDS; i++) this.levels[i] = 4.6 * spectrumAt(frame.spectrum, 0.06 + 0.86 * i / (BANDS - 1));
  }

  cameraPose(_frame: VizFrame, time: number, out: CameraPose): void {
    // The camera climbs over the staircase and comes back down when it closes.
    const lift = this.stair.value;
    const yaw = 0.42 + 0.2 * Math.sin(time * 0.11);
    const reach = 17.5 - 4.6 * lift + 0.7 * Math.sin(time * 0.17);
    out.position.set(Math.sin(yaw) * reach, 10.2 + 7.6 * lift + 0.6 * Math.sin(time * 0.23), CENTRE.y + Math.cos(yaw) * reach);
    out.target.set(0.4 * Math.sin(time * 0.13), 0, CENTRE.y - 0.6 + 0.6 * lift);
    out.fov = VIEW;
    out.roll = 0.03 * Math.sin(time * 0.19);
  }
}
