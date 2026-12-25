import * as THREE from 'three/webgpu';
import {
  abs, atan, attribute, Break, cameraPosition, cos, cross, dot, exp, float, floor, Fn, fract, fwidth, hash, If, length,
  Loop, max, mix, normalize, normalWorldGeometry, oneMinus, positionWorld, reflect, screenSize, sin,
  smoothstep, uniform, varying, vec2, vec3, vec4,
} from 'three/tsl';
import type { VizFrame } from '../frame';
import { smoothstep as ease, type CameraPose, type SceneColors, type VizScene } from '../scene-types';
import { Reaction } from './reaction';
import { evenGain, shadeAccent } from './tint';

// Metres. The ring lies in the plane y = 0 and is wider than the picture.
const RING = 3.1; // Radius of the ring's centre line.
const PLASMA = 0.66; // Radius of the tube the filaments fill.
const BODY = 0.98; // Radius of the tube in which the glow of the gas is marched.
const COILS = 16;
const COIL_IN = 1.13; // Clear radius inside a coil.
const FILAMENTS = 46;
const SEGMENTS = 420; // Pieces of a filament round the ring.
const FILAMENT_WIDTH = 0.0105; // Half width. Thinner ones fade instead of breaking up.
const SPARKS = 700;
const ARCS = 7;
const ARC_SEGMENTS = 44;
const BODY_STEPS = 17;
const KNOT_SPEED = 7.4; // Radians per second: once round the ring in 0.85 s.
const KNOT_WIDTH = 0.34; // Radians.
const FOV = 47;
const PIXEL = 2 * Math.tan(FOV * Math.PI / 360); // Height of the picture at a distance of one.
const HELIX_TURNS = 9;
const HELIX_SECONDS = 2.1;
const TAU = Math.PI * 2;

type Scalar = THREE.Node<'float'>;
type Point = THREE.Node<'vec2'>;
type Vector = THREE.Node<'vec3'>;

function square(x: Scalar): Scalar {
  return x.mul(x);
}

/** Collects flat-shaded quads. `along` runs with the length of a part and carries its surface detail. */
class Parts {
  private readonly position: number[] = [];
  private readonly normal: number[] = [];
  private readonly along: number[] = [];
  private readonly index: number[] = [];

  quad(points: THREE.Vector3[], runs: [number, number][], ribs: number): void {
    const [a, b, , d] = points;
    const normal = new THREE.Vector3().subVectors(b, a).cross(new THREE.Vector3().subVectors(d, a)).normalize();
    const base = this.position.length / 3;
    for (const [i, p] of points.entries()) {
      this.position.push(p.x, p.y, p.z);
      this.normal.push(normal.x, normal.y, normal.z);
      this.along.push(runs[i][0], runs[i][1], ribs);
    }
    this.index.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }

  /** Sweeps a chamfered rectangle along a closed path. `out` points away from the inside of the loop, `side` along its axis. */
  sweep(path: THREE.Vector3[], out: THREE.Vector3[], side: THREE.Vector3[], depth: number, width: number, chamfer: number, ribs = 0): void {
    const x = depth / 2;
    const y = width / 2;
    const profile = [[-x, -y + chamfer], [-x + chamfer, -y], [x - chamfer, -y], [x, -y + chamfer], [x, y - chamfer], [x - chamfer, y], [-x + chamfer, y], [-x, y - chamfer]];
    const at = (i: number, k: number) => path[i % path.length].clone()
      .addScaledVector(out[i % path.length], profile[k % 8][0]).addScaledVector(side[i % path.length], profile[k % 8][1]);
    let run = 0;
    for (let i = 0; i < path.length; i++) {
      const next = run + path[i].distanceTo(path[(i + 1) % path.length]);
      for (let k = 0; k < 8; k++) {
        const wide = k % 2 === 0 ? 1 : 0;
        this.quad([at(i, k), at(i, k + 1), at(i + 1, k + 1), at(i + 1, k)], [[run, -wide], [run, wide], [next, wide], [next, -wide]], wide * ribs);
      }
      run = next;
    }
  }

  build(): THREE.BufferGeometry {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(this.position, 3));
    geometry.setAttribute('normal', new THREE.Float32BufferAttribute(this.normal, 3));
    geometry.setAttribute('along', new THREE.Float32BufferAttribute(this.along, 3));
    geometry.setIndex(this.index);
    return geometry;
  }
}

/** The coils round the tube, the clamps on them and the rings that tie them together. */
function machineGeometry(): THREE.BufferGeometry {
  const parts = new Parts();
  const up = new THREE.Vector3(0, 1, 0);
  for (let c = 0; c < COILS; c++) {
    const angle = (c + 0.5) / COILS * TAU;
    const outward = new THREE.Vector3(Math.cos(angle), 0, Math.sin(angle));
    const axis = new THREE.Vector3(-Math.sin(angle), 0, Math.cos(angle));
    const loop = (radius: number, depth: number, width: number, chamfer: number, ribs: number, from = 0, count = 56) => {
      const path: THREE.Vector3[] = [];
      const out: THREE.Vector3[] = [];
      for (let i = 0; i < count; i++) {
        // A rounded square leaves more room for the plasma at the corners than a circle.
        const t = (from + i / 56) * TAU;
        const x = Math.cos(t);
        const y = Math.sin(t);
        const r = radius / Math.pow(x ** 4 + y ** 4, 0.17);
        path.push(outward.clone().multiplyScalar(RING + x * r).addScaledVector(up, y * r));
        out.push(outward.clone().multiplyScalar(x).addScaledVector(up, y).normalize());
      }
      return { path, out, side: path.map(() => axis), depth, width, chamfer, ribs };
    };
    for (const part of [loop(COIL_IN + 0.06, 0.09, 0.32, 0.025, 0), loop(COIL_IN + 0.23, 0.25, 0.19, 0.035, 1)]) {
      parts.sweep(part.path, part.out, part.side, part.depth, part.width, part.chamfer, part.ribs);
    }
    // Eight clamps hold the winding.
    for (let k = 0; k < 8; k++) {
      const t = (k + 0.5) / 8 * TAU;
      const x = Math.cos(t);
      const y = Math.sin(t);
      const r = (COIL_IN + 0.24) / Math.pow(x ** 4 + y ** 4, 0.17);
      const middle = outward.clone().multiplyScalar(RING + x * r).addScaledVector(up, y * r);
      const o = outward.clone().multiplyScalar(x).addScaledVector(up, y);
      const along = new THREE.Vector3().crossVectors(o, axis).normalize();
      const box = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => middle.clone().addScaledVector(o, a * 0.15).addScaledVector(axis, b * 0.12));
      const outs = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => o.clone().multiplyScalar(a).addScaledVector(axis, b).normalize());
      parts.sweep(box, outs, box.map(() => along), 0.05, 0.17, 0.012);
    }
  }
  // Tie rings outside, inside, above and below the coils.
  const ring = (radius: number, y: number, depth: number, width: number, chamfer: number) => {
    const count = 168;
    const angles = Array.from({ length: count }, (_, i) => -i / count * TAU);
    const out = angles.map((a) => new THREE.Vector3(Math.cos(a), 0, Math.sin(a)));
    parts.sweep(out.map((o) => o.clone().multiplyScalar(radius).setY(y)), out, out.map(() => up), depth, width, chamfer);
  };
  ring(RING + 1.58, -0.86, 0.12, 0.16, 0.03);
  ring(RING - 1.5, 0.5, 0.12, 0.16, 0.03);
  ring(RING - 1.5, -0.5, 0.12, 0.16, 0.03);
  ring(RING + 0.55, -1.56, 0.17, 0.09, 0.02);
  ring(RING - 0.5, -1.56, 0.17, 0.09, 0.02);
  return parts.build();
}

/** A ribbon grid: x runs along the strand from 0 to 1, y is -1 or 1 across, z is the number of the strand. */
function strands(count: number, segments: number): THREE.BufferGeometry {
  const position = new Float32Array(count * (segments + 1) * 2 * 3);
  const index: number[] = [];
  let i = 0;
  for (let strand = 0; strand < count; strand++) {
    const base = strand * (segments + 1) * 2;
    for (let s = 0; s <= segments; s++) {
      for (const edge of [-1, 1]) {
        position.set([s / segments, edge, strand], i);
        i += 3;
      }
      const a = base + s * 2;
      if (s < segments) index.push(a, a + 1, a + 2, a + 2, a + 1, a + 3);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(position, 3));
  geometry.setIndex(index);
  return geometry;
}

/** A point of the ring from its angle and the offset in its cross-section (outward, up). */
function onRing(angle: Scalar, offset: Point): Vector {
  const r = offset.x.add(RING);
  return vec3(cos(angle).mul(r), offset.y, sin(angle).mul(r));
}

/** Gaussian of an angle round the ring, without a seam. */
function bump(angle: Scalar, centre: Scalar, width: number): Scalar {
  return exp(cos(angle.sub(centre)).sub(1).div(width * width));
}

/** Hot plasma in a ring, held by a dark machine that has no other light. */
export class ReactorScene implements VizScene {
  readonly name = 'REACTOR';
  readonly group = new THREE.Group();
  readonly fogNear = 9;
  readonly fogFar = 24;
  private readonly reaction = new Reaction();
  private readonly main = uniform(new THREE.Color());
  private readonly hot = uniform(new THREE.Color());
  private readonly side = uniform(new THREE.Color());
  private readonly deep = uniform(new THREE.Color());
  private readonly fade = uniform(1);
  private readonly clock = uniform(0);
  private readonly swell = uniform(1);
  private readonly level = uniform(1);
  private readonly knot = uniform(new THREE.Vector2());
  private readonly helix = uniform(0);
  private readonly gas = uniform(1);
  private readonly overload = uniform(0);
  private readonly spark = uniform(0);
  private readonly arcAge = uniform(99);
  private readonly arcSeed = uniform(0);
  private readonly arcLevel = uniform(0);

  constructor() {
    this.group.add(this.makeMachine(), this.makeBody(), this.makeFilaments(), this.makeSparks(), this.makeArcs());
    for (const object of this.group.children) object.frustumCulled = false;
  }

  /** Brightness of the plasma at an angle: slow clouds and the knot of the last kick. */
  private power(angle: Scalar): Scalar {
    const clouds = sin(angle.mul(2).sub(this.clock.mul(0.9))).mul(0.16).add(sin(angle.mul(5).add(this.clock.mul(1.3))).mul(0.1)).add(0.8);
    return clouds.mul(this.level).add(bump(angle, this.knot.x, KNOT_WIDTH).mul(this.knot.y));
  }

  private makeMachine(): THREE.Mesh {
    const material = new THREE.MeshBasicNodeMaterial({ fog: false });
    material.name = 'REACTOR machine';
    material.fragmentNode = Fn(() => {
      const detail = varying(attribute<'vec3'>('along', 'vec3'));
      const point = positionWorld;
      const away = cameraPosition.sub(point);
      const distance = length(away);
      const view = away.div(distance);
      const flat = normalize(normalWorldGeometry);
      // Copper bars, wound flat: grooves along the coil, wide enough to hold at a distance.
      const groove = abs(fract(detail.y.mul(2.5)).sub(0.5)).mul(2);
      const fine = oneMinus(smoothstep(0.15, 0.5, fwidth(detail.y.mul(2.5))));
      const cut = oneMinus(smoothstep(0.05, 0.3, groove)).mul(detail.z).mul(fine);

      // The nearest part of the ring does most of the lighting, the rest of it fills in from the middle.
      const angle = atan(point.z, point.x);
      const centre = vec3(cos(angle), 0, sin(angle)).mul(RING);
      const toLight = centre.sub(point);
      const reach = length(toLight).max(0.05);
      const light = toLight.div(reach);
      const facing = dot(flat, light).mul(0.72).add(0.28).max(0);
      const falloff = float(1).div(square(reach).mul(0.72).add(0.12));
      // The mirror image of a fat glowing tube: how near the reflected ray passes to its centre line.
      const mirror = reflect(view.negate(), flat);
      const along = dot(toLight, mirror).max(0);
      const miss = length(toLight.sub(mirror.mul(along)));
      const image = exp(square(miss.div(0.52)).negate()).mul(smoothstep(0, 0.4, along));
      const edge = oneMinus(dot(flat, view).clamp(0, 1));
      const fresnel = square(square(edge)).mul(0.75).add(0.17);
      const power = this.power(angle);
      const far = dot(flat, normalize(vec3(0, 0.2, 0).sub(point))).max(0).mul(0.5);
      const diffuse = this.main.mul(facing.mul(falloff).mul(0.85).mul(power).add(far.mul(this.level)));
      const gloss = mix(this.main, this.hot, smoothstep(0.5, 2, power).mul(0.55).add(0.18)).mul(image).mul(fresnel).mul(power).mul(4);
      // Edges seen at a flat angle carry a thin line of the ring's light.
      const rim = this.main.mul(edge.mul(edge).mul(edge)).mul(falloff).mul(facing.mul(0.7).add(0.3)).mul(power).mul(0.8);
      // The arcs of a snare light the coils they strike.
      const arc = this.side.mul(facing.mul(falloff)).mul(this.arcLevel).mul(0.6);
      const lit = diffuse.add(gloss).add(rim).add(arc).mul(oneMinus(cut.mul(0.75)));
      const haze = oneMinus(exp(max(0, distance.sub(3.5)).mul(-0.13)));
      // Dark metal: even next to the ring it stays below the light that falls on it.
      const peak = max(lit.x, max(lit.y, lit.z));
      return vec4(mix(lit.div(peak.mul(1.1).add(1)), this.deep.mul(0.05), haze).mul(this.fade), 1);
    })();
    return new THREE.Mesh(machineGeometry(), material);
  }

  // The gas between the filaments, marched inside a tube that never touches the machine.
  private makeBody(): THREE.Mesh {
    const material = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, fog: false, blending: THREE.AdditiveBlending });
    material.name = 'REACTOR gas';
    material.fragmentNode = Fn(() => {
      const ray = normalize(positionWorld.sub(cameraPosition));
      const point = positionWorld.toVar();
      const stride = 0.115;
      const core = float(0).toVar();
      const shell = float(0).toVar();
      Loop(BODY_STEPS, () => {
        point.addAssign(ray.mul(stride));
        const angle = atan(point.z, point.x);
        const local = vec2(length(point.xz).sub(RING), point.y).div(this.swell).toVar();
        const r = length(local);
        If(r.greaterThan(BODY * 1.02), () => { Break(); });
        const around = atan(local.y, local.x);
        const t = this.clock;
        // Whole numbers of turns, so that neither angle shows a seam.
        const warp = sin(angle.mul(9).add(around.mul(2)).sub(t.mul(2.1))).mul(0.7).add(sin(angle.mul(17).sub(around.mul(3)).add(t.mul(1.7)).add(r.mul(9))).mul(0.45));
        const sheet = sin(around.mul(3).add(angle.mul(11)).sub(t.mul(2.6)).add(warp).sub(r.mul(7))).mul(0.5).add(0.5);
        const wisps = square(square(sheet)).mul(exp(square(r.sub(0.47).div(0.17)).negate()));
        // The overload pulls the core apart into two strands that wind round each other.
        const turn = angle.mul(HELIX_TURNS).sub(t.mul(5));
        const strand = vec2(cos(turn), sin(turn)).mul(this.helix.mul(0.47));
        const a = local.sub(strand);
        const b = local.add(strand);
        const tight = mix(15, 34, this.helix);
        const heart = exp(dot(a, a).mul(tight).negate()).add(exp(dot(b, b).mul(tight).negate())).mul(0.5);
        const power = this.power(angle);
        const rim = oneMinus(smoothstep(0.6, 1, r.div(BODY)));
        core.addAssign(heart.mul(power).mul(mix(1, 1.9, this.helix)));
        shell.addAssign(wisps.mul(0.7).add(exp(square(r).mul(-4.6)).mul(0.16)).mul(power).mul(rim).mul(oneMinus(this.helix.mul(0.6))));
      });
      const heat = core.mul(stride);
      const glow = shell.mul(stride);
      const white = smoothstep(0.12, 0.7, heat.mul(this.overload.mul(1.4).add(0.8)));
      const color = mix(this.main, this.hot, white).mul(heat.mul(0.95)).add(mix(this.side, this.main, smoothstep(0.03, 0.3, glow)).mul(glow.mul(1.05)));
      // Level off before the ring becomes one white band.
      const peak = max(color.x, max(color.y, color.z));
      return vec4(color.div(peak.mul(0.6).add(1)).mul(this.gas), this.fade);
    })();
    const mesh = new THREE.Mesh(new THREE.TorusGeometry(RING, BODY, 28, 160).rotateX(Math.PI / 2), material);
    mesh.renderOrder = 2;
    return mesh;
  }

  /** Centre line of a filament. Windings are whole numbers, so every filament closes on itself. */
  private filament(angle: Scalar, id: Scalar): Vector {
    const t = this.clock;
    const pair = floor(id.div(2));
    const twin = id.mod(2).mul(2).sub(1);
    const seed = hash(pair.add(11));
    const other = hash(pair.add(57));
    const winding = floor(other.mul(4)).add(3);
    const wander = sin(angle.mul(floor(seed.mul(4)).add(2)).add(t.mul(seed.add(0.6))).add(other.mul(TAU)));
    // Twins run together, split and meet again.
    const split = square(sin(angle.mul(floor(other.mul(3)).add(2)).mul(0.5).add(t.mul(0.37)).add(seed.mul(TAU)))).mul(0.62).mul(twin);
    const around = angle.mul(winding).sub(t.mul(other.mul(0.9).add(0.9))).add(pair.mul(2.399)).add(wander.mul(0.75)).add(split);
    const depth = seed.mul(0.62).add(0.36).add(wander.mul(0.13)).add(sin(angle.mul(13).add(t.mul(3)).add(id)).mul(0.035)).mul(PLASMA);
    const loose = vec2(cos(around), sin(around)).mul(depth);
    const turn = angle.mul(HELIX_TURNS).sub(t.mul(5)).add(id.mod(2).mul(Math.PI));
    const wound = vec2(cos(turn), sin(turn)).mul(0.47).add(loose.mul(0.3));
    return onRing(angle, mix(loose, wound, this.helix).mul(this.swell));
  }

  /** Turns a point on a centre line into the edge of a ribbon that faces the eye. Returns the light kept per pixel, too. */
  private ribbon(centre: Vector, ahead: Vector, edge: Scalar, width: Scalar): { position: Vector; gain: Scalar } {
    const away = cameraPosition.sub(centre);
    const distance = length(away);
    const across = normalize(cross(ahead.sub(centre), away).add(vec3(0.00001, 0, 0)));
    // The visible core takes a third of the ribbon and is never thinner than a pixel.
    const wide = max(width, distance.mul(PIXEL * 0.75).div(screenSize.y));
    return { position: centre.add(across.mul(edge).mul(wide).mul(3)), gain: width.div(wide) };
  }

  private makeFilaments(): THREE.Mesh {
    const at = attribute<'vec3'>('position', 'vec3');
    const angle = at.x.mul(TAU);
    const seed = hash(at.z.add(131));
    const centre = this.filament(angle, at.z).toVar();
    const ahead = this.filament(angle.add(0.004), at.z);
    const { position, gain } = this.ribbon(centre, ahead, at.y, seed.mul(seed).mul(FILAMENT_WIDTH * 1.3).add(FILAMENT_WIDTH * 0.45));
    const flow = sin(angle.mul(floor(seed.mul(4)).add(2)).sub(this.clock.mul(seed.mul(3).add(2.5))).add(seed.mul(40))).mul(0.5).add(0.5);
    const light = varying(square(flow).mul(0.95).add(0.22).mul(this.power(angle)).mul(gain));
    const tone = varying(seed);
    const edge = varying(at.y);
    const material = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, fog: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending });
    material.name = 'REACTOR filaments';
    material.positionNode = position;
    const core = exp(square(edge).mul(-11)).sub(0.00002);
    const tint = mix(mix(this.side, this.main, smoothstep(0.15, 0.5, tone)), this.hot, smoothstep(0.35, 1.5, light).mul(0.85));
    material.fragmentNode = vec4(tint.mul(core).mul(light).mul(1.15), this.fade);
    const mesh = new THREE.Mesh(strands(FILAMENTS, SEGMENTS), material);
    mesh.renderOrder = 3;
    return mesh;
  }

  // Sparks leave the ring along its turn, slow down and fall. Each one starts again somewhere else.
  private makeSparks(): THREE.Mesh {
    const at = attribute<'vec3'>('position', 'vec3');
    const seed = hash(at.z.add(311));
    const cycle = this.clock.div(seed.mul(0.7).add(0.55)).add(hash(at.z.add(977)));
    const turn = floor(cycle);
    const age = fract(cycle);
    const key = at.z.mul(7).add(turn.mod(512).mul(13));
    const from = hash(key).mul(TAU);
    const side = hash(key.add(3)).mul(TAU);
    const speed = square(hash(key.add(5))).mul(3).add(1);
    const start = onRing(from, vec2(cos(side), sin(side)).mul(this.swell.mul(0.6)));
    const outward = vec3(cos(from).mul(cos(side)), sin(side).add(0.25), sin(from).mul(cos(side)));
    const tangent = vec3(sin(from).negate(), 0, cos(from));
    const velocity = outward.mul(speed).add(tangent.mul(hash(key.add(9)).mul(2.2).add(0.6)));
    const where = (time: Scalar) => start.add(velocity.mul(oneMinus(exp(time.mul(-2.4))).mul(0.42))).sub(vec3(0, square(time).mul(0.75), 0));
    // The trail is what the spark did in the last few hundredths of a second.
    const { position, gain } = this.ribbon(where(age.sub(at.x.mul(0.07)).max(0)), where(age.sub(at.x.mul(0.07)).max(0).add(0.01)), at.y, float(0.0068));
    const chosen = smoothstep(0, 0.12, this.spark.sub(hash(at.z.add(53))));
    const light = varying(chosen.mul(square(oneMinus(age))).mul(smoothstep(0, 0.05, age)).mul(oneMinus(at.x)).mul(gain));
    const edge = varying(at.y);
    const material = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, fog: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending });
    material.name = 'REACTOR sparks';
    material.positionNode = position;
    material.fragmentNode = vec4(mix(this.main, this.hot, 0.6).mul(exp(square(edge).mul(-9))).mul(light).mul(3.4), this.fade);
    const mesh = new THREE.Mesh(strands(SPARKS, 2), material);
    mesh.renderOrder = 4;
    return mesh;
  }

  private makeArcs(): THREE.Mesh {
    const at = attribute<'vec3'>('position', 'vec3');
    const key = at.z.mul(19).add(this.arcSeed.mul(101));
    const coil = floor(hash(key).mul(COILS)).add(0.5).div(COILS).mul(TAU);
    const side = hash(key.add(1)).mul(TAU);
    const drift = hash(key.add(2)).sub(0.5).mul(0.9);
    // Twenty-five times a second the arc finds a new way.
    const shape = floor(this.arcAge.mul(25)).mul(37).add(key);
    const jag = (s: Scalar, cells: number, salt: number) => {
      const x = s.mul(cells);
      const i = floor(x);
      const value = (n: Scalar) => vec3(hash(n.add(shape).add(salt)), hash(n.add(shape).add(salt + 400)), hash(n.add(shape).add(salt + 800))).sub(0.5);
      return mix(value(i), value(i.add(1)), fract(x));
    };
    const path = (s: Scalar) => {
      const around = side.add(s.mul(drift));
      const radius = mix(0.42, COIL_IN + 0.02, s);
      const base = onRing(coil.add(oneMinus(s).mul(drift).mul(0.55)), vec2(cos(around), sin(around)).mul(radius));
      const loose = sin(s.mul(Math.PI)).max(0);
      return base.add(jag(s, 6, 0).mul(0.42).add(jag(s, 17, 1700).mul(0.17)).add(jag(s, 44, 3100).mul(0.06)).mul(loose));
    };
    const { position, gain } = this.ribbon(path(at.x), path(at.x.add(0.01)), at.y, float(0.0115));
    const light = varying(this.arcLevel.mul(gain).mul(hash(shape.add(77)).mul(0.6).add(0.4)));
    const edge = varying(at.y);
    const material = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, fog: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending });
    material.name = 'REACTOR arcs';
    material.positionNode = position;
    const core = exp(square(edge).mul(-16)).mul(2.4);
    const sheath = square(oneMinus(square(edge))).mul(0.3);
    material.fragmentNode = vec4(this.hot.mul(core).add(this.side.mul(sheath)).mul(light), this.fade);
    const mesh = new THREE.Mesh(strands(ARCS, ARC_SEGMENTS), material);
    mesh.renderOrder = 5;
    return mesh;
  }

  update(frame: VizFrame, time: number, colors: SceneColors, fade: number): void {
    const hit = this.reaction;
    hit.update(frame, time);
    const energy = frame.intensity;
    const burst = ease(0, 0.12, hit.dropAge) * (1 - ease(1.45, HELIX_SECONDS, hit.dropAge));
    this.fade.value = fade;
    this.main.value.copy(colors.main);
    this.hot.value.copy(colors.hot);
    this.deep.value.copy(colors.deep);
    shadeAccent(this.side.value, colors.main, 34);
    const gain = evenGain(colors.main);
    this.main.value.multiplyScalar(gain);
    this.side.value.multiplyScalar(evenGain(this.side.value));
    this.hot.value.multiplyScalar(0.4 + 0.6 * gain);
    this.clock.value = time;
    // The gas follows the bass. After an overload the magnets squeeze it hard before they let go.
    const caught = ease(HELIX_SECONDS - 0.5, HELIX_SECONDS, hit.dropAge) * (1 - ease(HELIX_SECONDS, HELIX_SECONDS + 0.7, hit.dropAge));
    this.swell.value = 0.84 + 0.025 * Math.sin(time * 1.3) + 0.2 * frame.bass + 0.08 * burst - 0.24 * caught;
    // Thin gas under that flash turns into grey haze, so it stays out until the flash is over.
    this.gas.value = 1 - 0.85 * Math.exp(-Math.pow(hit.dropAge / 0.3, 2));
    // The whole picture flashes on a drop. The ring heats up behind that flash instead of adding to it.
    const hold = 1 - 0.65 * Math.exp(-hit.dropAge / 0.28);
    this.level.value = (0.5 + 0.36 * energy + 0.2 * frame.bass + 0.2 * burst) * hold;
    this.knot.value.set(0.9 - hit.kickAge * KNOT_SPEED, 1.25 * (0.35 + 0.65 * energy) * Math.exp(-hit.kickAge / 0.42) * (1 - 0.7 * burst) * hold);
    this.helix.value = ease(0.06, 0.42, hit.dropAge) * (1 - ease(1.5, HELIX_SECONDS, hit.dropAge));
    this.overload.value = burst;
    this.spark.value = Math.min(1, 0.06 + 0.75 * frame.high + 0.8 * burst);
    this.arcAge.value = Math.min(hit.snareAge, 5);
    this.arcSeed.value = hit.snareCount % 97;
    this.arcLevel.value = Math.exp(-hit.snareAge / 0.13) * (0.45 + 0.55 * energy);
  }

  cameraPose(_frame: VizFrame, time: number, out: CameraPose): void {
    // Just outside the cage, looking along the ring: it leaves the picture on the left, and one coil stands in front.
    const yaw = 0.3 + 0.13 * Math.sin(time * 0.13);
    const reach = 5.55 + 0.2 * Math.sin(time * 0.21) + 0.3 * this.helix.value;
    out.position.set(Math.sin(yaw) * reach, 1.75 + 0.3 * Math.sin(time * 0.17), Math.cos(yaw) * reach);
    out.target.set(Math.sin(yaw + 0.42) * RING, -0.1, Math.cos(yaw + 0.42) * RING);
    out.fov = FOV;
    out.roll = -0.14 + 0.05 * Math.sin(time * 0.19);
  }
}
