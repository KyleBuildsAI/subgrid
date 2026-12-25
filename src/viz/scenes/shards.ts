import * as THREE from 'three/webgpu';
import {
  abs, attribute, Break, cameraPosition, cameraProjectionMatrix, cameraViewMatrix, cos, cross, dot, exp, float, Fn, fwidth, If, int, ivec2,
  length, Loop, max, min, mix, mod, normalGeometry, normalize, oneMinus, positionGeometry, reflect, sin, smoothstep, sqrt, step, textureLoad,
  uniform, uniformArray, varyingProperty, vec3, vec4,
} from 'three/tsl';
import type { VizFrame } from '../frame';
import { smoothstep as ease, type CameraPose, type SceneColors, type VizScene } from '../scene-types';
import { area, breakCrystal, crystalBody, crystalPlanes, random } from './crystal';
import { Reaction } from './reaction';
import { ceiling, companion, level, type Scalar, screenPlate, screenRay, type Vector, type Vector4 } from './screen';

const PIECES = 116;
const DISTANCE = 11.4; // World units from the camera to the crystal, which is 5.6 high.
const FOV = 33;
const INDEX = 1.62; // Refractive index in the middle of the spectrum.
const DISPERSION = 0.04; // Added for blue and taken away for red. Far more than real glass.
const BOUNCES = 5; // Sides of the glass that light meets on its way through.
const TURN = 0.21; // Radians per second.
const LEAN = 0.3; // Radians that the crystal leans to the side.
const CRACK = 0.105; // How far a full kick drives the pieces apart, as a fraction of their distance from the middle.
const BURST_SECONDS = 0.55; // Time to fly out after a drop.
const JOIN_BARS = 4; // The crystal is whole again after this many bars.
const FREE_BAR = 4 * 60 / 174; // Seconds per bar without a grid.
const FLASH_EVERY = 19; // In the air a snare lights up every nineteenth piece.
const STRIP = 1.7; // Linear radiance of the strip lights.
/** Strip lights: the axis they stand across, their place on it, the direction of their length, half width, colour. */
const STRIPS = [
  [[1, 0.12, 0.25], 0.42, [0, 1, 0], 0.03, 0], [[1, -0.2, 0.1], -0.55, [0, 1, 0.2], 0.022, 1], [[0.2, 1, 0.1], 0.62, [1, 0, 0.3], 0.04, 2],
  [[-0.3, 1, 0.4], -0.5, [1, 0.3, 0], 0.02, 0], [[0.7, 0.7, -0.2], 0.12, [-0.7, 0.7, 0], 0.017, 2], [[0.8, -0.6, 0.3], -0.16, [0.6, 0.8, 0], 0.026, 0],
  [[0.1, 0.3, 1], 0.72, [1, 0.2, 0], 0.03, 1], [[-0.5, 0.2, 0.9], -0.35, [0.2, 1, 0], 0.024, 0],
] as const;

/** Tubes that show in the room: the axis they stand across, their place on it, main (0) or second colour (1). */
const ROOM = [[[0.86, 0.5, 0], -0.21, 0], [[0.86, 0.5, 0], -0.235, 0], [[0.9, -0.43, 0.02], 0.25, 1], [[0.25, 0.97, 0], -0.2, 1]] as const;

type Planes = (index: THREE.Node<'int'>) => Vector4;

function square(x: Scalar): Scalar {
  return x.mul(x);
}

/** Turns a vector with a unit quaternion. */
function turn(q: Vector4, v: Vector): Vector {
  return v.add(cross(q.xyz, cross(q.xyz, v).add(v.mul(q.w))).mul(2));
}

function inverse(q: Vector4): Vector4 {
  return vec4(q.xyz.negate(), q.w);
}

/** A crystal of dark glass between strip lights. A drop breaks it, four bars later it is whole again. */
export class ShardsScene implements VizScene {
  readonly name = 'SHARDS';
  readonly group = new THREE.Group();
  readonly fogNear = 20;
  readonly fogFar = 60;
  private readonly reaction = new Reaction();
  private readonly main = uniform(new THREE.Color());
  private readonly hot = uniform(new THREE.Color());
  private readonly side = uniform(new THREE.Color());
  private readonly deep = uniform(new THREE.Color());
  private readonly fade = uniform(1);
  private readonly spin = uniform(new THREE.Vector4(0, 0, 0, 1));
  private readonly crack = uniform(0);
  /** How far the pieces have flown (1 is the full way), how far they have tumbled, and how much each is a body of its own. */
  private readonly apart = uniform(new THREE.Vector3());
  private readonly core = uniform(0);
  private readonly heart = uniform(new THREE.Vector3());
  private readonly spark = uniform(0);
  private readonly phase = uniform(0);
  /** Facet that a snare lights up, the first of the pieces it lights up in the air, and the light. */
  private readonly flash = uniform(new THREE.Vector3(-1, -1, 0));
  private readonly gain = uniform(1);
  private readonly facets = crystalPlanes();
  /** Facets that are large enough to carry a flash. The planes of the others hardly touch the crystal. */
  private readonly large = crystalBody(this.facets).filter((side) => area(side.corners) > 0.7).map((side) => side.plane);
  private readonly orientation = new THREE.Quaternion();
  private readonly tilt = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), LEAN);
  private readonly up = new THREE.Vector3(0, 1, 0);
  private readonly normal = new THREE.Vector3();
  private lastSnare = 0;
  private pull = 0;

  constructor() {
    this.group.add(screenPlate('SHARDS room', () => this.room(), 10), this.crystal());
  }

  /** Light that arrives from a direction in the room. */
  private lights(direction: Vector): Vector {
    const sum = vec3(0).toVar();
    for (const [i, [axis, place, along, width, colour]] of STRIPS.entries()) {
      const across = new THREE.Vector3(...axis).normalize();
      const length3 = new THREE.Vector3(...along).normalize();
      const away = abs(dot(direction, vec3(across.x, across.y, across.z)).sub(place)).toVar();
      const run = dot(direction, vec3(length3.x, length3.y, length3.z)).toVar();
      const tube = oneMinus(smoothstep(width, width + 0.02, away));
      const glow = exp(away.mul(-9)).mul(0.055);
      const ends = oneMinus(smoothstep(0.62, 0.9, abs(run)));
      // Highs send short bright sections along the tubes.
      const packet = smoothstep(0.55, 1, sin(run.mul(9).add(this.phase.mul(i % 2 ? 5 : -4)).add(i * 1.9))).mul(this.spark).add(1);
      const tint = colour === 0 ? this.main : colour === 1 ? this.side : mix(this.hot, vec3(1), 0.25);
      sum.addAssign(tint.mul(tube.mul(packet).mul(STRIP).add(glow)).mul(ends));
    }
    const fill = square(direction.y.mul(0.5).add(0.5)).mul(0.05).add(0.012);
    return sum.add(mix(this.deep, this.main, 0.3).mul(fill)).mul(this.gain);
  }

  /** The room behind the crystal: some of the lights as thin tubes, and a pool of haze. */
  private room() {
    const ray = screenRay();
    const direction = normalize(ray).toVar();
    const middle = max(0, dot(direction, normalize(cameraPosition).negate())).toVar();
    const haze = exp(oneMinus(middle).mul(-36)).toVar();
    const pixel = length(fwidth(ray)).toVar();
    const lamps = vec3(0).toVar();
    for (const [axis, place, dim] of ROOM) {
      const across = new THREE.Vector3(...axis).normalize();
      const away = abs(dot(direction, vec3(across.x, across.y, across.z)).sub(place)).toVar();
      const tube = oneMinus(smoothstep(pixel.mul(0.8), pixel.mul(2.2).add(0.0012), away));
      lamps.addAssign(mix(this.main, this.side, float(dim)).mul(tube.mul(0.3).add(exp(away.mul(-34)).mul(0.055))).mul(middle.pow(5)));
    }
    const glow = mix(this.deep, this.side, 0.22).mul(haze.mul(0.34).mul(this.core.mul(0.7).add(0.6)));
    return vec4(lamps.mul(this.gain).add(glow), this.fade);
  }

  /** Follows light through a convex body of glass, from a point on it or in it. Works in the space of the body. */
  private through(start: Vector, entering: Vector, planes: Planes, count: THREE.Node<'int'>, turned: Vector4, seam: Scalar): Vector {
    const place = vec3(start).toVar();
    const ray = vec3(entering).toVar();
    const light = vec3(0).toVar();
    const left = float(1).toVar();
    Loop({ start: int(0), end: int(BOUNCES), type: 'int' }, () => {
      const near = float(50).toVar();
      const second = float(50).toVar();
      const wall = vec3(0, 1, 0).toVar();
      Loop({ start: int(0), end: count, type: 'int' }, ({ i }) => {
        const side = planes(i).toVar();
        const towards = dot(side.xyz, ray).toVar();
        If(towards.greaterThan(0.0001), () => {
          const far = max(0, side.w.sub(dot(side.xyz, place))).div(towards).toVar();
          If(far.lessThan(near), () => {
            second.assign(near);
            near.assign(far);
            wall.assign(side.xyz);
          }).ElseIf(far.lessThan(second), () => { second.assign(far); });
        });
      });
      If(near.greaterThan(40), () => { Break(); });

      // Light from the heart of the crystal, gathered along this stretch.
      const toHeart = this.heart.sub(place).toVar();
      const along = dot(toHeart, ray).clamp(0, near);
      const miss = toHeart.sub(ray.mul(along)).toVar();
      const gathered = exp(dot(miss, miss).mul(-2.3)).mul(this.core).mul(left);
      light.addAssign(mix(this.main, this.hot, gathered.mul(0.3).min(1)).mul(gathered.mul(0.62)));

      place.addAssign(ray.mul(near));
      // Where two sides meet the picture jumps. A dark bevel as wide as a pixel or two hides the step.
      left.mulAssign(exp(near.mul(-0.17)).mul(smoothstep(0, seam, second.sub(near)).mul(0.9).add(0.1)));
      const inside = dot(ray, wall).toVar();
      const bent = (index: number): Vector => {
        const under = oneMinus(float(index * index).mul(oneMinus(square(inside))));
        const out = ray.mul(index).add(wall.mul(sqrt(max(0, under)).sub(inside.mul(index))));
        return normalize(out);
      };
      const passes = oneMinus(float(INDEX * INDEX).mul(oneMinus(square(inside)))).toVar();
      const open = smoothstep(0, 0.12, passes).mul(oneMinus(max(0, oneMinus(inside)).pow(5))).mul(0.94).toVar();
      If(open.greaterThan(0.004), () => {
        const red = this.lights(turn(turned, bent(INDEX - DISPERSION)));
        const green = this.lights(turn(turned, bent(INDEX)));
        const blue = this.lights(turn(turned, bent(INDEX + DISPERSION)));
        light.addAssign(vec3(red.x, green.y, blue.z).mul(open).mul(left));
      });
      left.mulAssign(oneMinus(open));
      If(left.lessThan(0.03), () => { Break(); });
      ray.assign(reflect(ray, wall));
      place.subAssign(wall.mul(0.0004));
    });
    return light;
  }

  private crystal(): THREE.Mesh {
    const pieces = breakCrystal(this.facets, PIECES);
    const most = Math.max(...pieces.map((piece) => piece.sides.length));
    const table = new Float32Array(most * pieces.length * 4);
    const buffers: Record<string, { size: number; data: number[] }> = {
      position: { size: 3, data: [] }, normal: { size: 3, data: [] }, centre: { size: 4, data: [] },
      drift: { size: 4, data: [] }, tumble: { size: 4, data: [] }, facet: { size: 3, data: [] },
    };
    for (const [id, { centre, sides }] of pieces.entries()) {
      const outer = sides.filter((side) => side.plane.facet >= 0).length;
      // Out from the middle, wider than high, so that the cloud fills a wide picture.
      const reach = 1 + 2.1 * random(id, 21) ** 1.4;
      const drift = [
        (centre[0] * 1.9 + 1.5 * (random(id, 22) - 0.5)) * reach, (centre[1] * 0.55 + 0.9 * (random(id, 23) - 0.5)) * reach,
        (centre[2] * 1.15 + 1.1 * (random(id, 24) - 0.5)) * reach, 0.4 + 1.2 * random(id, 25),
      ];
      const axis = new THREE.Vector3(random(id, 26) - 0.5, random(id, 27) - 0.5, random(id, 28) - 0.5).normalize();
      const spin = (random(id, 29) > 0.5 ? 1 : -1) * (0.6 + 1.3 * random(id, 30));
      for (const [index, { plane, corners }] of sides.entries()) {
        table.set([...plane.normal, plane.distance], (id * most + index) * 4);
        for (let i = 2; i < corners.length; i++) {
          for (const corner of [corners[0], corners[i - 1], corners[i]]) {
            buffers.position.data.push(...corner);
            buffers.normal.data.push(...plane.normal);
            buffers.centre.data.push(...centre, id);
            buffers.drift.data.push(...drift);
            buffers.tumble.data.push(axis.x, axis.y, axis.z, spin);
            buffers.facet.data.push(plane.facet, outer, sides.length);
          }
        }
      }
    }
    const geometry = new THREE.BufferGeometry();
    for (const [name, { size, data }] of Object.entries(buffers)) geometry.setAttribute(name, new THREE.Float32BufferAttribute(data, size));
    const texture = new THREE.DataTexture(table, most, pieces.length, THREE.RGBAFormat, THREE.FloatType);
    texture.needsUpdate = true;

    const material = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: true, fog: false, side: THREE.DoubleSide, forceSinglePass: true });
    material.name = 'SHARDS glass';
    const centre = attribute<'vec4'>('centre', 'vec4');
    const drift = attribute<'vec4'>('drift', 'vec4');
    const tumble = attribute<'vec4'>('tumble', 'vec4');
    const local = varyingProperty('vec3', 'shardLocal');
    const eye = varyingProperty('vec3', 'shardEye');
    const outward = varyingProperty('vec3', 'shardNormal');
    const pose = varyingProperty('vec4', 'shardPose');
    const look = varyingProperty('vec4', 'shardLook');
    material.vertexNode = Fn(() => {
      const angle = tumble.w.mul(this.apart.y).mul(0.5).toVar();
      const own = vec4(tumble.xyz.mul(sin(angle)), cos(angle)).toVar();
      const middle = centre.xyz.mul(this.crack.mul(drift.w).add(1)).add(drift.xyz.mul(this.apart.x)).toVar();
      const placed = turn(own, positionGeometry.sub(centre.xyz)).add(middle);
      const world = turn(this.spin, placed).toVar();
      // The eye as the piece sees it, so that every piece can be traced where it was cut.
      const seen = turn(inverse(this.spin), cameraPosition).sub(middle);
      eye.assign(turn(inverse(own), seen).add(centre.xyz));
      local.assign(positionGeometry);
      outward.assign(normalGeometry);
      pose.assign(vec4(own.xyz.mul(this.spin.w).add(this.spin.xyz.mul(own.w)).add(cross(this.spin.xyz, own.xyz)), own.w.mul(this.spin.w).sub(dot(this.spin.xyz, own.xyz))));
      look.assign(vec4(attribute<'vec3'>('facet', 'vec3'), centre.w));
      return cameraProjectionMatrix.mul(cameraViewMatrix).mul(vec4(world, 1));
    })();

    const whole = uniformArray<'vec4'>(this.facets.map(({ normal, distance }) => new THREE.Vector4(...normal, distance)), 'vec4');
    material.fragmentNode = Fn(() => {
      const turned = normalize(pose).toVar();
      const normal = normalize(outward).toVar();
      const toPoint = local.sub(eye).toVar();
      const distance = length(toPoint).toVar();
      const ray = toPoint.div(distance).toVar();
      const pixel = fwidth(local.x).max(fwidth(local.y)).max(fwidth(local.z)).toVar();
      const row = int(look.w.add(0.5)).toVar();
      const outer = int(look.y.add(0.5)).toVar();
      const total = int(look.z.add(0.5)).toVar();
      const cut = step(look.x, -0.5).toVar();
      const facing = min(1, abs(dot(normal, ray))).toVar();
      const fresnel = oneMinus(facing).pow(5).mul(0.9).add(0.06).toVar();

      // Distance to the nearest edge of this side: to one of the crystal, and to one of a crack.
      const edge = float(9).toVar();
      const seam = float(9).toVar();
      Loop({ start: int(0), end: total, type: 'int' }, ({ i }) => {
        const plane = textureLoad(texture, ivec2(i, row)).toVar();
        const other = abs(dot(plane.xyz, normal)).toVar();
        If(other.lessThan(0.9995), () => {
          const gap = plane.w.sub(dot(plane.xyz, local)).div(sqrt(oneMinus(square(other)))).toVar();
          If(i.lessThan(outer), () => { edge.assign(min(edge, gap)); }).Else(() => { seam.assign(min(seam, gap)); });
        });
      });

      const mirrored = this.lights(turn(turned, reflect(ray, normal))).mul(fresnel);
      const squeezed = oneMinus(oneMinus(square(facing)).div(INDEX * INDEX));
      const against = dot(normal, ray).toVar();
      const refracted = normalize(ray.div(INDEX).sub(normal.mul(against.div(INDEX).add(sqrt(max(0, squeezed)))))).toVar();
      // The sides of a crack are already inside the glass as long as the crystal holds together.
      const width = pixel.mul(2.2).add(0.012).toVar();
      const inner = vec3(0).toVar();
      If(this.apart.z.lessThan(0.999), () => {
        const direction = normalize(mix(refracted, ray, cut));
        inner.assign(this.through(local, direction, (index) => whole.element(index), int(this.facets.length), turned, width).mul(oneMinus(this.apart.z)));
      });
      If(this.apart.z.greaterThan(0.001), () => {
        inner.addAssign(this.through(local, refracted, (index) => textureLoad(texture, ivec2(index, row)), total, turned, width).mul(this.apart.z));
      });

      const line = (gap: Scalar, half: number): Scalar => oneMinus(smoothstep(half, pixel.mul(1.3).add(half), gap)).mul(min(1, float(half * 2).div(pixel).add(0.25)));
      const bevel = line(edge, 0.012).mul(0.3).add(line(seam, 0.01).mul(this.apart.z.mul(0.34)));
      const open = smoothstep(0.006, 0.06, this.crack).toVar();
      const crackLight = line(seam, 0.012).mul(1.1).add(exp(seam.mul(-13)).mul(0.2)).mul(open).mul(oneMinus(cut));
      const inCrack = cut.mul(oneMinus(this.apart.z)).mul(open.mul(1.15));
      const tint = mix(this.main, this.hot, 0.55).toVar();

      const facetHit = oneMinus(step(0.5, abs(look.x.sub(this.flash.x)))).mul(oneMinus(this.apart.z));
      const pieceHit = oneMinus(step(0.5, abs(mod(look.w.sub(this.flash.y).add(0.5), FLASH_EVERY).sub(0.5)))).mul(this.apart.z);
      const strike = facetHit.add(pieceHit).mul(this.flash.z).mul(exp(edge.min(seam.add(oneMinus(this.apart.z).mul(9))).mul(-2.4)).mul(0.55).add(0.4)).toVar();
      const sum = inner.mul(oneMinus(fresnel)).add(mirrored).add(tint.mul(bevel.mul(this.gain).add(crackLight).add(inCrack))).add(tint.mul(strike));
      return vec4(ceiling(sum, 0.5), this.fade);
    })();
    const mesh = new THREE.Mesh(geometry, material);
    mesh.frustumCulled = false;
    mesh.renderOrder = 11;
    return mesh;
  }

  /** The next of the facets that face the camera. */
  private chooseFacet(count: number): number {
    const visible: number[] = [];
    for (const { normal, facet } of this.large) {
      this.normal.set(...normal).applyQuaternion(this.orientation);
      if (this.normal.z > 0.45) visible.push(facet);
    }
    return visible.length ? visible[(count * 3) % visible.length] : -1;
  }

  update(frame: VizFrame, time: number, colors: SceneColors, fade: number): void {
    const hit = this.reaction;
    hit.update(frame, time);
    level(this.main.value.copy(colors.main), 0.5);
    level(this.hot.value.copy(colors.hot), 0.75);
    level(companion(this.side.value, colors.main), 0.45);
    this.deep.value.copy(colors.deep);
    this.fade.value = fade;

    this.orientation.setFromAxisAngle(this.up, time * TURN + 0.12 * Math.sin(time * 0.6)).premultiply(this.tilt);
    this.spin.value.copy(this.orientation as unknown as THREE.Vector4);

    const bar = frame.hasGrid && frame.bpm > 0 ? 240 / frame.bpm : FREE_BAR;
    const whole = JOIN_BARS * bar;
    const age = hit.dropAge;
    const out = 1 - Math.pow(1 - Math.min(1, age / BURST_SECONDS), 4);
    const home = 1 - ease(0.52, 0.985, age / whole);
    const floating = age < whole ? 0.72 + 0.28 * Math.min(1, age / (whole * 0.6)) : 0;
    const apart = out * home * floating;
    // Fast out of the blow, then slow motion. Back home every piece has turned back as well.
    this.apart.value.set(apart, apart * (1.1 + 1.35 * Math.min(age, whole)), ease(0.0, 0.05, apart));
    this.pull = apart;

    const beat = bar / 4;
    const pulse = hit.kickAge / beat;
    const kick = ease(0, 0.1, pulse) * (1 - ease(0.2, 0.95, pulse));
    this.crack.value = CRACK * kick * (0.35 + 0.65 * frame.intensity) * (1 - apart);
    this.core.value = 0.16 + 1.15 * frame.bass + 0.25 * kick + 0.8 * Math.exp(-age / 0.5);
    this.heart.value.set(0.25 * Math.sin(time * 0.9), 0.9 * Math.sin(time * 0.53), 0.25 * Math.cos(time * 0.7));
    this.spark.value = 1.9 * frame.high;
    this.phase.value = time;
    this.gain.value = 0.72 + 0.4 * frame.intensity;
    if (hit.snareCount !== this.lastSnare) {
      this.lastSnare = hit.snareCount;
      this.flash.value.x = this.chooseFacet(hit.snareCount);
      this.flash.value.y = (hit.snareCount * 7) % FLASH_EVERY;
    }
    this.flash.value.z = ease(0, 0.015, hit.snareAge) * Math.exp(-hit.snareAge / 0.13) * 1.5;
  }

  cameraPose(_frame: VizFrame, time: number, out: CameraPose): void {
    const yaw = 0.16 * Math.sin(time * 0.21);
    const pitch = 0.1 * Math.sin(time * 0.17 + 0.6);
    const distance = DISTANCE + 0.5 * Math.sin(time * 0.13) + 1.6 * this.pull;
    out.position.set(Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch)).multiplyScalar(distance);
    out.target.set(0, 0, 0);
    out.roll = 0.05 * Math.sin(time * 0.24);
    out.fov = FOV + 5 * this.pull;
  }
}
