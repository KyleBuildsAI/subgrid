import * as THREE from 'three/webgpu';
import {
  abs, attribute, cameraPosition, cos, Discard, dot, exp, float, Fn, fract, fwidth, If, length, max, min, mix, normalize,
  oneMinus, positionLocal, positionWorld, reflect, sin, smoothstep, sqrt, uniform, uv, varying, vec2, vec3, vec4,
} from 'three/tsl';
import type { VizFrame } from '../frame';
import { smoothstep as ease, type CameraPose, type SceneColors, type VizScene } from '../scene-types';
import { Reaction } from './reaction';
import { shadeAccent } from './tint';

// Metres. The fronts of the cabinets stand in the plane z = 0, the wall runs along x.
const EYE = new THREE.Vector3(-1.35, -0.35, 4.1);
const AIM = new THREE.Vector3(2.35, 0.12, 0);
const FOV = 45;
const SLIDE = 0.34; // Metres per second along the wall.
const GAP = 0.035; // Half of the dark joint between two cabinets.
const DEPTH = 0.7; // Half the depth of a cabinet.
const BEVEL = 0.055;
const REPEATS = 5; // Copies of the wall pattern. The far end lies beyond the haze.
const CONE_DEPTH = 0.43; // All driver shapes are in units of the driver's radius.
const CONE_EDGE = 0.75;
const CAP = 0.29;
const SEGMENTS = 72; // Round a sub. The smaller drivers get half as many.
const KEY = new THREE.Vector3(10.5, 3.4, 2.7); // The hard rim light, far down the wall and close to it.
const FILL = new THREE.Vector3(-5.5, -4.2, 3.4); // The accent light, low on the near side.
const KEY_LEVEL = 5.2;
const FILL_LEVEL = 2;
const HAZE = 0.062; // Extinction per metre.
const BAR_SECONDS = 0.42; // Time a snare's light bar needs for the whole visible wall.
const SLAM_HZ = 4.6; // The cones ring at this rate after a drop.
const RINGS = 3; // Pressure rings per sub and kick.
const DUST = 4500;
const DUST_SECONDS = 2.1;

type Scalar = THREE.Node<'float'>;
type Vector = THREE.Node<'vec3'>;

/** Kinds of driver, in the order of the excursion uniform. */
const SUB = 0;
const MID = 1;
const TWEETER = 2;

interface Cabinet {
  height: number;
  /** Drivers across and down. Zero for a plain perforated grille. */
  across: number;
  down: number;
  radius: number;
  kind: number;
}

const sub: Cabinet = { height: 2.6, across: 1, down: 1, radius: 1.17, kind: SUB };
const quad: Cabinet = { height: 2.6, across: 2, down: 2, radius: 0.57, kind: MID };
const pair: Cabinet = { height: 2.6, across: 1, down: 2, radius: 0.6, kind: MID };
const highs: Cabinet = { height: 1.3, across: 2, down: 2, radius: 0.27, kind: TWEETER };
const line: Cabinet = { height: 2.6, across: 1, down: 5, radius: 0.235, kind: TWEETER };
const grille: Cabinet = { height: 1.3, across: 0, down: 0, radius: 0, kind: MID };

/** One repeat of the wall: columns from left to right, cabinets from the bottom up. */
const WALL: { width: number; base: number; stack: Cabinet[] }[] = [
  { width: 2.6, base: -6.5, stack: [sub, sub, sub, sub, sub] },
  { width: 1.5, base: -5.2, stack: [pair, grille, highs, pair, grille, highs] },
  { width: 2.6, base: -5.2, stack: [quad, sub, sub, quad] },
  { width: 0.9, base: -6.1, stack: [line, line, line, line, line] },
];
const PERIOD = WALL.reduce((sum, column) => sum + column.width, 0);

function floatAt(name: string): Scalar {
  return attribute<'float'>(name, 'float') as unknown as Scalar;
}

function square(x: Scalar): Scalar {
  return x.mul(x);
}

/** A driver of radius 1 facing +z. `finish` is albedo, roughness and mirror strength, `travel` how far a point follows the cone. */
function driverGeometry(detail: number): THREE.InstancedBufferGeometry {
  const steps = 14 * detail;
  const position: number[] = [];
  const normal: number[] = [];
  const finish: number[] = [];
  const travel: number[] = [];
  const index: number[] = [];
  // Each piece is a profile of its own, so that the creases between them stay hard.
  const revolve = (profile: [number, number][], look: number[], weight: (radius: number) => number, segments = SEGMENTS * detail, cx = 0, cy = 0) => {
    const base = position.length / 3;
    const columns = segments + 1;
    for (const [row, [radius, z]] of profile.entries()) {
      const [r0, z0] = profile[Math.max(0, row - 1)];
      const [r1, z1] = profile[Math.min(profile.length - 1, row + 1)];
      const size = Math.hypot(r1 - r0, z1 - z0);
      const nr = (z1 - z0) / size;
      const nz = (r0 - r1) / size;
      for (let i = 0; i < columns; i++) {
        const angle = (i % segments) / segments * Math.PI * 2;
        position.push(cx + Math.cos(angle) * radius, cy + Math.sin(angle) * radius, z);
        normal.push(Math.cos(angle) * nr, Math.sin(angle) * nr, nz);
        finish.push(...look);
        travel.push(weight(Math.hypot(cx, cy) + radius));
      }
      if (row === 0) continue;
      for (let i = 0; i < segments; i++) {
        const a = base + (row - 1) * columns + i;
        const b = a + columns;
        index.push(a, a + 1, b, b, a + 1, b + 1);
      }
    }
  };
  const still = () => 0;
  const metal = [0.05, 0.27, 0.62];
  revolve([[1, -0.02], [1, 0.03]], metal, still);
  revolve([[1, 0.03], [0.985, 0.045]], metal, still);
  revolve([[0.985, 0.045], [0.93, 0.048], [0.905, 0.045]], metal, still);
  revolve([[0.905, 0.045], [0.892, 0.028], [0.888, -0.02]], metal, still);
  const roll: [number, number][] = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    roll.push([0.89 + (CONE_EDGE - 0.89) * t, 0.072 * Math.sin(Math.PI * t) - 0.012]);
  }
  revolve(roll, [0.026, 0.4, 0.05], (radius) => ease(0.89, CONE_EDGE, radius) || (radius <= CONE_EDGE ? 1 : 0));
  const cone: [number, number][] = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    cone.push([CONE_EDGE + (CAP - CONE_EDGE) * t, -0.012 - (CONE_DEPTH - 0.012) * Math.pow(t, 0.86)]);
  }
  revolve(cone, [0.03, 0.46, 0.045], () => 1);
  const dome: [number, number][] = [];
  for (let i = 0; i <= 10 * detail; i++) {
    const t = i / (10 * detail) * Math.PI / 2;
    dome.push([(CAP + 0.012) * Math.cos(t), -CONE_DEPTH + 0.17 * Math.sin(t)]);
  }
  revolve(dome, [0.02, 0.24, 0.09], () => 1);
  for (let i = 0; i < 8; i++) {
    const angle = (i + 0.5) / 8 * Math.PI * 2;
    const x = Math.cos(angle) * 0.947;
    const y = Math.sin(angle) * 0.947;
    revolve([[0.021, 0.045], [0.019, 0.068], [0.004, 0.071]], [0.03, 0.3, 0.75], still, 6, x, y);
  }
  const geometry = new THREE.InstancedBufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normal, 3));
  geometry.setAttribute('finish', new THREE.Float32BufferAttribute(finish, 3));
  geometry.setAttribute('travel', new THREE.Float32BufferAttribute(travel, 1));
  geometry.setIndex(index);
  return geometry;
}

/** A box whose bevel keeps its width at every size: the sign of a corner times the half size, plus the offset of the bevel. */
function cabinetGeometry(): THREE.InstancedBufferGeometry {
  const planes: number[][] = [];
  const position: number[] = [];
  const normal: number[] = [];
  const corner: number[] = [];
  const index: number[] = [];
  const face = (points: number[][], offsets: number[][], n: number[]) => {
    const base = position.length / 3;
    for (const [i, p] of points.entries()) {
      position.push(...offsets[i]);
      corner.push(...p);
      normal.push(...n);
    }
    index.push(base, base + 1, base + 2, base, base + 2, base + 3);
  };
  // Only the front, its four bevels and the four sides can ever be seen.
  planes.push([1, 0], [0, 1], [-1, 0], [0, -1]);
  const inset = (p: number[]) => [-p[0] * BEVEL, -p[1] * BEVEL, 0];
  const front = [[-1, -1, 1], [1, -1, 1], [1, 1, 1], [-1, 1, 1]];
  face(front, front.map(inset), [0, 0, 1]);
  for (const [x, y] of planes) {
    const a = [x - y, y + x, 1];
    const b = [x + y, y - x, 1];
    face([b, a, a, b], [[0, 0, -BEVEL], [0, 0, -BEVEL], inset(a), inset(b)], [x * Math.SQRT1_2, y * Math.SQRT1_2, Math.SQRT1_2]);
    const back = (p: number[]) => [p[0], p[1], -1];
    face([back(b), back(a), a, b], [[0, 0, 0], [0, 0, 0], [0, 0, -BEVEL], [0, 0, -BEVEL]], [x, y, 0]);
  }
  const geometry = new THREE.InstancedBufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normal, 3));
  geometry.setAttribute('corner', new THREE.Float32BufferAttribute(corner, 3));
  geometry.setIndex(index);
  return geometry;
}

/** A wall of loudspeakers seen from close by. The cones follow the bass, the mids and the highs. */
export class StacksScene implements VizScene {
  readonly name = 'STACKS';
  readonly group = new THREE.Group();
  readonly fogNear = 7;
  readonly fogFar = 22;
  private readonly reaction = new Reaction();
  private readonly main = uniform(new THREE.Color());
  private readonly hot = uniform(new THREE.Color());
  private readonly side = uniform(new THREE.Color());
  private readonly deep = uniform(new THREE.Color());
  private readonly fade = uniform(1);
  private readonly shift = uniform(0);
  private readonly dustShift = uniform(0);
  private dropStep = 0;
  private drops = 0;
  private readonly excursion = uniform(new THREE.Vector3());
  private readonly kickAge = uniform(99);
  private readonly dropAge = uniform(99);
  private readonly push = uniform(1);
  private readonly key = uniform(new THREE.Vector3());
  private readonly level = uniform(new THREE.Vector2());
  private readonly bar = uniform(new THREE.Vector2());

  constructor() {
    const cabinets: number[] = [];
    const grids: number[] = [];
    const drivers: number[] = [];
    const seeds: number[] = [];
    const subs: number[] = [];
    for (let repeat = -1; repeat < REPEATS - 1; repeat++) {
      let left = repeat * PERIOD;
      for (const { width, base, stack } of WALL) {
        let bottom = base;
        for (const { height, across, down, radius, kind } of stack) {
          const x = left + width / 2;
          const y = bottom + height / 2;
          cabinets.push(x, y, width / 2 - GAP, height / 2 - GAP);
          grids.push(across, down, radius, 0);
          for (let i = 0; i < across * down; i++) {
            const dx = (i % across + 0.5) / across - 0.5;
            const dy = (Math.floor(i / across) + 0.5) / down - 0.5;
            drivers.push(x + dx * (width - 0.12), y + dy * (height - 0.12), radius, kind);
            // The same for every repeat: the wall steps back by one period now and then, unseen.
            seeds.push((x - left) * 5.31 % 1 * 0.5 + (y + 9) * 3.77 % 1 * 0.5);
            if (kind === SUB) for (let ring = 0; ring < RINGS; ring++) subs.push(x, y, radius, ring);
          }
          bottom += height;
        }
        left += width;
      }
    }
    this.group.add(this.makeCabinets(cabinets, grids), ...this.makeDrivers(drivers, seeds), this.makeRings(subs), this.makeDust(subs));
    for (const object of this.group.children) object.frustumCulled = false;
  }

  // One lamp: a dark diffuse floor and a glossy lobe. The lamps stand close, so the light slides over the wall.
  private lamp(toLight: Vector, normal: Vector, view: Vector, finish: Vector): Scalar {
    const light = normalize(toLight);
    const facing = dot(normal, light).max(0);
    const half = normalize(light.add(view));
    const alpha = square(finish.y).toVar();
    const sharp = square(dot(normal, half).max(0)).mul(square(alpha).sub(1)).add(1);
    const lobe = square(alpha).div(square(sharp).mul(Math.PI).max(0.0001));
    const vh = dot(view, half).clamp(0, 1);
    const grazing = square(square(oneMinus(vh))).mul(oneMinus(vh));
    const mirror = finish.z.add(oneMinus(finish.z).mul(grazing));
    const gloss = lobe.mul(mirror).div(square(vh).mul(finish.y.add(0.5)).mul(4).max(0.12)).min(2.2);
    return facing.mul(finish.x.add(gloss));
  }

  // `shadow` is how much of the key and of the fill reaches the point, `open` how much of the haze it sees.
  private shade(normal: Vector, finish: Vector, shadow: THREE.Node<'vec2'>, open: Scalar): Vector {
    const point = positionWorld;
    const away = cameraPosition.sub(point);
    const distance = length(away);
    const view = away.div(distance);
    const key = this.lamp(this.key.sub(point), normal, view, finish).mul(shadow.x).mul(this.level.x);
    const fill = this.lamp(vec3(FILL.x, FILL.y, FILL.z).sub(point), normal, view, finish).mul(shadow.y).mul(this.level.y);
    // The bar is a vertical tube 0.8 m in front of the wall: the light comes from the height the mirror sees.
    const across = this.bar.x.sub(point.x);
    const reach = sqrt(square(across).add(0.64));
    const mirrored = reflect(view.negate(), normal);
    const tube = this.lamp(vec3(across, mirrored.y.clamp(-0.8, 0.8).mul(reach), 0.8), normal, view, finish)
      .mul(this.bar.y).div(square(reach).mul(0.7).add(0.35)).mul(mix(shadow.y, 1, 0.4));
    const tint = mix(this.main, this.hot, smoothstep(0.7, 3.2, key).mul(0.75));
    const lit = tint.mul(key).add(this.side.mul(fill)).add(this.hot.mul(tube.min(1.7)));
    const sky = this.deep.mul(normal.y.mul(0.3).add(0.62)).mul(open).mul(0.075);
    const haze = oneMinus(exp(max(0, distance.sub(4.2)).mul(-HAZE)));
    // The haze glows toward the lamp at the far end and leaves the near wall black.
    const glow = mix(this.deep.mul(0.16), this.main.mul(0.17), smoothstep(5, 21, point.x))
      .mul(exp(square(point.y.sub(0.6).div(distance)).mul(-9)));
    return mix(lit.add(sky), glow, haze).mul(this.fade);
  }

  private makeCabinets(places: number[], grids: number[]): THREE.Mesh {
    const geometry = cabinetGeometry();
    geometry.setAttribute('place', new THREE.InstancedBufferAttribute(new Float32Array(places), 4));
    geometry.setAttribute('grid', new THREE.InstancedBufferAttribute(new Float32Array(grids), 4));
    const place = attribute<'vec4'>('place', 'vec4');
    const corner = attribute<'vec3'>('corner', 'vec3');
    const half = vec3(place.zw, DEPTH);
    const local = corner.mul(half).add(attribute<'vec3'>('position', 'vec3'));
    const material = new THREE.MeshBasicNodeMaterial({ fog: false });
    material.name = 'STACKS cabinets';
    material.positionNode = local.add(vec3(place.xy, -DEPTH)).sub(vec3(this.shift, 0, 0));
    const at = varying(local.xy);
    const size = varying(place.zw);
    const grid = varying(attribute<'vec4'>('grid', 'vec4'));
    const flat = varying(attribute<'vec3'>('normal', 'vec3'));
    material.fragmentNode = Fn(() => {
      const front = smoothstep(0.9, 0.99, flat.z);
      const count = max(grid.xy, 1);
      const cell = size.mul(2).add(GAP * 2 - 0.12).div(count);
      const spot = at.div(cell).add(count.mul(0.5));
      const offset = fract(spot).sub(0.5).mul(cell);
      const radius = length(offset);
      If(front.mul(grid.x).greaterThan(0.5).and(radius.lessThan(grid.z.mul(0.93))), () => { Discard(); });

      // Pebbled paint, faded out before a pebble is smaller than two pixels.
      const pixel = max(fwidth(at.x), fwidth(at.y));
      const grain = oneMinus(smoothstep(0.004, 0.013, pixel)).mul(0.13);
      const p = at.mul(vec2(211, 223));
      const pebble = vec2(cos(p.x.add(sin(p.y.mul(0.61)).mul(1.7))), cos(p.y.add(sin(p.x.mul(0.57)).mul(1.9))));

      // Perforated steel: hexagonal rows of holes with a lit lower lip.
      const perforated = oneMinus(smoothstep(0, 0.5, grid.x)).mul(front);
      const pitch = vec2(0.058, 0.1004);
      const near = abs(fract(at.div(pitch)).sub(0.5)).mul(pitch);
      const far = pitch.mul(0.5).sub(near);
      const hole = min(length(near), length(far));
      const holes = oneMinus(smoothstep(0.0185, float(0.0185).add(pixel.max(0.002)), hole));
      const open = mix(holes, 0.5, smoothstep(0.012, 0.034, pixel));
      const frame = min(size.x.sub(abs(at.x)), size.y.sub(abs(at.y)));
      const panel = smoothstep(0.105, 0.112, frame).mul(perforated);
      const groove = oneMinus(smoothstep(0.004, pixel.add(0.009), abs(frame.sub(0.108)))).mul(perforated);

      const normal = normalize(flat.add(vec3(pebble.mul(grain).mul(oneMinus(panel)), 0)));
      const paint = vec3(0.022, 0.43, 0.05);
      const steel = vec3(0.045, 0.34, 0.42);
      const finish = mix(paint, steel, panel);
      // The driver's ring darkens the paint next to it, and the joints swallow light.
      const contact = mix(1, smoothstep(0.97, 1.13, radius.div(max(grid.z, 0.01))).mul(0.75).add(0.25), grid.x.min(1).mul(front));
      const joint = mix(0.05, 1, front.max(smoothstep(-0.12, 0, positionWorld.z)));
      const cover = contact.mul(joint).mul(oneMinus(open.mul(panel).mul(0.93))).mul(oneMinus(groove.mul(0.8)));
      return vec4(this.shade(normal, finish, vec2(cover), cover), 1);
    })();
    const mesh = new THREE.Mesh(geometry, material);
    geometry.instanceCount = places.length / 4;
    return mesh;
  }

  private makeDrivers(places: number[], seeds: number[]): THREE.Mesh[] {
    const geometries = [1, 0.5].map((detail) => {
      const geometry = driverGeometry(detail);
      const chosen = seeds.map((_, i) => i).filter((i) => (places[i * 4 + 3] === SUB) === (detail === 1));
      const place = chosen.flatMap((i) => places.slice(i * 4, i * 4 + 4));
      geometry.setAttribute('place', new THREE.InstancedBufferAttribute(new Float32Array(place), 4));
      geometry.setAttribute('seed', new THREE.InstancedBufferAttribute(new Float32Array(chosen.map((i) => seeds[i])), 1));
      geometry.instanceCount = chosen.length;
      return geometry;
    });
    const place = attribute<'vec4'>('place', 'vec4');
    const seed = floatAt('seed');
    const kind = place.w;
    const isSub = oneMinus(kind.min(1));
    const isTweeter = kind.sub(1).max(0);
    const isMid = oneMinus(isSub).sub(isTweeter);
    // Every cone answers a few milliseconds after its neighbour, and a drop runs down the wall.
    const x = place.x.sub(this.shift);
    const hit = this.kickAge.sub(seed.mul(0.022)).max(0);
    const punch = exp(hit.div(-0.1)).mul(oneMinus(exp(hit.div(-0.011)))).mul(isSub.mul(0.21).add(isMid.mul(0.07))).mul(this.push);
    const slam = this.dropAge.sub(x.max(0).mul(0.011)).max(0);
    const ringing = sin(slam.mul(2 * Math.PI * SLAM_HZ)).mul(exp(slam.div(-0.42))).mul(isSub.mul(0.23).add(isMid.mul(0.2)).add(isTweeter.mul(0.1)));
    const excursion = dot(this.excursion, vec3(isSub, isMid, isTweeter)).mul(seed.mul(0.3).add(0.85)).add(punch).add(ringing);
    const local = attribute<'vec3'>('position', 'vec3').add(vec3(0, 0, excursion.mul(floatAt('travel'))));
    const material = new THREE.MeshBasicNodeMaterial({ fog: false });
    material.name = 'STACKS drivers';
    material.positionNode = local.mul(place.z).add(vec3(place.xy, 0)).sub(vec3(this.shift, 0, 0));
    const at = varying(local);
    const round = varying(attribute<'vec3'>('normal', 'vec3'));
    const look = varying(attribute<'vec3'>('finish', 'vec3'));
    const shine = varying(isTweeter);
    material.fragmentNode = Fn(() => {
      const radius = length(at.xy);
      const outward = at.xy.div(radius.max(0.001));
      const pixel = fwidth(radius);
      const onCone = smoothstep(CAP + 0.01, CAP + 0.03, radius).mul(oneMinus(smoothstep(CONE_EDGE - 0.03, CONE_EDGE - 0.01, radius)));
      const ribs = cos(radius.mul(92)).mul(0.2).mul(onCone).mul(oneMinus(smoothstep(0.008, 0.024, pixel)));
      const normal = normalize(round.add(vec3(outward.mul(ribs), 0)));
      // Tweeters have a bare metal dome.
      const dome = oneMinus(smoothstep(CONE_EDGE - 0.02, CONE_EDGE, radius)).mul(shine);
      const finish = mix(look, vec3(0.03, 0.27, 0.5), dome);
      // The front edge of the basket cuts the light. Follow it from the point to the plane of the ring.
      const depth = float(0.035).sub(at.z).max(0);
      const cut = (lamp: Vector, blur: number) => {
        const light = lamp.sub(positionWorld);
        const exit = at.xy.add(light.xy.div(light.z.max(0.3)).mul(depth));
        const soft = depth.mul(blur).add(pixel).add(0.012);
        return oneMinus(smoothstep(float(0.89).sub(soft), soft.add(0.89), length(exit)));
      };
      const inside = oneMinus(smoothstep(0.885, 0.9, radius));
      const shadow = mix(vec2(1), vec2(cut(this.key, 0.1), cut(vec3(FILL.x, FILL.y, FILL.z), 0.22)), inside);
      // The cap sits at the bottom of a cone, and both darken their meeting line.
      const crease = smoothstep(0, 0.09, abs(radius.sub(CAP))).mul(0.75).add(0.25);
      const open = oneMinus(depth.mul(1.35)).clamp(0.12, 1).mul(mix(1, crease, inside));
      return vec4(this.shade(normal, finish, shadow.mul(crease.mul(0.5).add(0.5)), open), 1);
    })();
    return geometries.map((geometry) => new THREE.Mesh(geometry, material));
  }

  // Compressed air: thin rings that leave each sub toward the eye, wider and fainter with every centimetre.
  private makeRings(places: number[]): THREE.Mesh {
    const geometry = new THREE.InstancedBufferGeometry();
    const plane = new THREE.PlaneGeometry(2, 2);
    geometry.setIndex(plane.getIndex());
    geometry.setAttribute('position', plane.getAttribute('position'));
    geometry.setAttribute('uv', plane.getAttribute('uv'));
    geometry.setAttribute('place', new THREE.InstancedBufferAttribute(new Float32Array(places), 4));
    const place = attribute<'vec4'>('place', 'vec4');
    const age = this.kickAge.sub(place.w.mul(0.036)).max(0);
    const life = age.div(0.36).min(1);
    const size = place.z.mul(oneMinus(square(oneMinus(life))).mul(1.05).add(0.72));
    const material = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, fog: false, blending: THREE.AdditiveBlending });
    material.name = 'STACKS pressure';
    material.positionNode = vec3(positionLocal.xy.mul(size).mul(1.25).add(place.xy).sub(vec2(this.shift, 0)), life.mul(2.1).add(0.06));
    const gain = varying(square(oneMinus(life)).mul(smoothstep(0, 0.05, life)).mul(this.push).mul(oneMinus(place.w.mul(0.27))));
    const radius = length(uv().sub(0.5)).mul(2.5);
    const width = max(0.02, fwidth(radius)).min(0.09);
    const d = radius.sub(1).div(width);
    // A sharp front with a soft wake behind it, like a shock in a schlieren photograph.
    const front = exp(square(d).negate()).mul(float(0.02).div(width));
    const wake = smoothstep(0.55, 1, radius).mul(oneMinus(smoothstep(1, 1.03, radius))).mul(0.16);
    material.fragmentNode = vec4(mix(this.main, this.hot, 0.35).mul(front.add(wake)).mul(gain).mul(0.46), this.fade);
    const mesh = new THREE.Mesh(geometry, material);
    geometry.instanceCount = places.length / 4;
    mesh.renderOrder = 2;
    return mesh;
  }

  // Dust that lay on the cones. A drop throws it off, air drag stops it and it sinks.
  private makeDust(places: number[]): THREE.Mesh {
    const start = new Float32Array(DUST * 4);
    const speed = new Float32Array(DUST * 4);
    let seed = 90217;
    const random = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    const count = places.length / 4 / RINGS;
    for (let i = 0; i < DUST; i++) {
      const from = Math.floor(random() * count) * 4 * RINGS;
      const angle = random() * Math.PI * 2;
      const radius = Math.sqrt(random()) * places[from + 2] * 0.85;
      start.set([places[from] + Math.cos(angle) * radius, places[from + 1] + Math.sin(angle) * radius, 0.05, random()], i * 4);
      const push = 1.6 + random() * random() * 7;
      speed.set([Math.cos(angle) * push * 0.34 + random() - 0.5, Math.sin(angle) * push * 0.34 + random() * 1.4, push, 0.009 + 0.022 * random() ** 3], i * 4);
    }
    const geometry = new THREE.InstancedBufferGeometry();
    const plane = new THREE.PlaneGeometry(2, 2);
    geometry.setIndex(plane.getIndex());
    geometry.setAttribute('position', plane.getAttribute('position'));
    geometry.setAttribute('uv', plane.getAttribute('uv'));
    geometry.setAttribute('start', new THREE.InstancedBufferAttribute(start, 4));
    geometry.setAttribute('speed', new THREE.InstancedBufferAttribute(speed, 4));
    const from = attribute<'vec4'>('start', 'vec4');
    const velocity = attribute<'vec4'>('speed', 'vec4');
    const x = from.x.sub(this.dustShift);
    const age = this.dropAge.sub(x.max(0).mul(0.011)).max(0);
    const drag = oneMinus(exp(age.mul(-2.6))).div(2.6);
    const centre = vec3(x, from.y, from.z).add(velocity.xyz.mul(drag)).sub(vec3(0, square(age).mul(0.32), 0)).toVar();
    const away = cameraPosition.sub(centre);
    const distance = length(away);
    const forward = away.div(distance);
    const right = normalize(vec3(forward.z, 0, forward.x.negate()));
    const up = vec3(forward.y.mul(right.z).negate(), forward.z.mul(right.x).sub(forward.x.mul(right.z)), forward.y.mul(right.x));
    // Never smaller than about a pixel at 1080p. The light stays the same.
    const size = max(velocity.w, distance.mul(0.0011));
    const material = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, fog: false, blending: THREE.AdditiveBlending });
    material.name = 'STACKS dust';
    material.positionNode = centre.add(right.mul(positionLocal.x).add(up.mul(positionLocal.y)).mul(size));
    const flicker = from.w.mul(0.75).add(0.25);
    const life = smoothstep(0, 0.03, age).mul(oneMinus(smoothstep(0.5, DUST_SECONDS, age.add(from.w.mul(0.5)))));
    const gain = varying(life.mul(flicker).mul(square(velocity.w.div(size))).mul(smoothstep(0.7, 1.6, distance)).mul(exp(distance.mul(-0.07))));
    const spot = square(oneMinus(length(uv().sub(0.5)).mul(2)).max(0));
    material.fragmentNode = vec4(mix(this.main, this.hot, 0.45).mul(spot).mul(gain).mul(6), this.fade);
    const mesh = new THREE.Mesh(geometry, material);
    geometry.instanceCount = DUST;
    mesh.renderOrder = 3;
    return mesh;
  }

  update(frame: VizFrame, time: number, colors: SceneColors, fade: number): void {
    const hit = this.reaction;
    hit.update(frame, time);
    const energy = frame.intensity;
    const burst = ease(0, 0.05, hit.dropAge) * (1 - ease(0.5, 2, hit.dropAge));
    const kick = Math.exp(-hit.kickAge / 0.14);
    this.fade.value = fade;
    this.main.value.copy(colors.main);
    this.hot.value.copy(colors.hot);
    this.deep.value.copy(colors.deep);
    shadeAccent(this.side.value, colors.main, 26);
    this.shift.value = time * SLIDE % PERIOD;
    // Thrown dust must not jump when the wall steps back by a period: it keeps the step of its drop.
    if (hit.dropCount !== this.drops) {
      this.drops = hit.dropCount;
      this.dropStep = Math.floor(time * SLIDE / PERIOD) * PERIOD;
    }
    this.dustShift.value = time * SLIDE - this.dropStep;
    this.kickAge.value = hit.kickAge;
    this.dropAge.value = hit.dropAge;
    this.push.value = 0.45 + 0.55 * energy;
    // Even in silence the subs breathe. A fast ripple rides on a loud band.
    const breath = 0.018 * Math.sin(time * 1.7);
    this.excursion.value.set(
      -0.05 + breath + 0.2 * frame.sub + 0.012 * frame.sub * Math.sin(time * 71),
      -0.03 - breath + 0.17 * frame.mid + 0.008 * frame.mid * Math.sin(time * 97),
      0.07 * frame.high,
    );
    this.key.value.set(KEY.x + 1.6 * Math.sin(time * 0.31), KEY.y + 0.9 * Math.sin(time * 0.43), KEY.z + 0.5 * Math.sin(time * 0.37));
    this.level.value.set(
      KEY_LEVEL * (0.56 + 0.3 * energy + 0.24 * kick * energy * (1 - burst) - 0.1 * burst),
      FILL_LEVEL * (0.6 + 0.35 * frame.bass + 0.3 * frame.high + 0.3 * burst),
    );
    const sweep = hit.snareAge / BAR_SECONDS;
    this.bar.value.set(-2.4 + 15 * Math.pow(sweep, 1.25), 1.9 * (0.35 + 0.65 * energy) * (1 - ease(0.35, 1, sweep)));
  }

  cameraPose(_frame: VizFrame, time: number, out: CameraPose): void {
    const kickback = 0.28 * Math.exp(-this.dropAge.value / 0.5) * ease(0, 0.09, this.dropAge.value);
    out.position.copy(EYE);
    out.position.x += 0.35 * Math.sin(time * 0.23);
    out.position.y += 0.3 * Math.sin(time * 0.19);
    out.position.z += 0.3 * Math.sin(time * 0.29 + 1) + kickback;
    out.target.copy(AIM);
    out.target.x += 0.3 * Math.sin(time * 0.17);
    out.fov = FOV;
    out.roll = -0.045 + 0.02 * Math.sin(time * 0.27);
  }
}
