import * as THREE from 'three/webgpu';
import {
  abs, attribute, cameraPosition, cameraProjectionMatrix, cameraViewMatrix, dot, exp, float, floor, Fn, fract, fwidth, int, length,
  max, min, mix, mod, normalGeometry, normalize, oneMinus, positionGeometry, sin, smoothstep, step, uniform, uniformArray,
  varyingProperty, vec2, vec3, vec4,
} from 'three/tsl';
import type { VizFrame } from '../frame';
import { smoothstep as ease, type CameraPose, type SceneColors, type VizScene } from '../scene-types';
import { Reaction } from './reaction';
import { ceiling, companion, hash2, level, planeNoise, type Scalar, screenPlate, screenRay, type Vector, type Vector2 } from './screen';

// One unit is about three metres. The street runs along -z and repeats after LENGTH.
const PITCH = 10.5; // From one block to the next.
const ROWS = 19;
const LENGTH = PITCH * ROWS;
const BEHIND = 16; // Towers leave the world this far behind the camera.
const STREET = 7.2; // Half the width between the facades.
const BANDS = 32;
const FLOOR = 0.56; // Height of a storey.
const BAY = 0.46; // Width of a window with its frame.
const CRUISE = 9.5; // Height of the flight.
const FOV = 64;
const SPEED = 13; // Units per second at rest, and what full intensity adds.
const SPEED_UP = 15;
const KICK_PUSH = 2.3; // Extra units of travel per kick at full intensity.
const KICK_DECAY = 6; // Per second.
const DROP_DISTANCE = 95; // Extra units flown during the dive.
const DROP_SECONDS = 2.4;
const CLIMB = 62; // Units per second of the line that a kick sends up the facades.
const CARS = 420;
const ONCOMING = 21; // Units per second over the ground.
const LEAVING = 9;
const SIGNS = 30;
const RAIN = 1500;
const RAIN_BOX = [26, 17, 34] as const; // Units round the camera, most of it in front.
const FALL = 24; // Units per second.
/** Lanes: distance from the middle, height, direction of travel (1 comes towards the camera). */
const LANES = [[-3.1, 0.3, 1], [-1.7, 0.3, 1], [1.7, 0.3, -1], [3.1, 0.3, -1], [-4.6, 15.5, 1], [4.4, 18.5, -1], [-3.4, 24, -1]] as const;

/** A fixed random number in 0..1, so that the city is the same in every window. */
function random(index: number, salt: number): number {
  const value = Math.sin(index * 127.1 + salt * 311.7) * 43758.5453;
  return value - Math.floor(value);
}

function square(x: Scalar): Scalar {
  return x.mul(x);
}

/** Quads or boxes that are placed by their attributes only. */
function instances(shape: THREE.BufferGeometry, count: number, attributes: Record<string, Float32Array>): THREE.InstancedBufferGeometry {
  const geometry = new THREE.InstancedBufferGeometry();
  geometry.index = shape.index;
  for (const name of ['position', 'normal']) geometry.setAttribute(name, shape.getAttribute(name));
  for (const [name, values] of Object.entries(attributes)) geometry.setAttribute(name, new THREE.InstancedBufferAttribute(values, 4));
  geometry.instanceCount = count;
  return geometry;
}

/** Night flight through a street of towers in the rain. The towers are the spectrum. */
export class CityScene implements VizScene {
  readonly name = 'CITY';
  readonly group = new THREE.Group();
  readonly fogNear = 40;
  readonly fogFar = 190;
  private readonly reaction = new Reaction();
  private readonly main = uniform(new THREE.Color());
  private readonly hot = uniform(new THREE.Color());
  private readonly side = uniform(new THREE.Color());
  private readonly deep = uniform(new THREE.Color());
  private readonly fade = uniform(1);
  private readonly time = uniform(0);
  private readonly travel = uniform(0);
  private readonly road = uniform(0);
  private readonly drift = uniform(0);
  private readonly bend = uniform(new THREE.Vector2());
  private readonly glow = uniform(1);
  private readonly power = uniform(0);
  private readonly high = uniform(0);
  /** Height and light of the two latest kick lines. */
  private readonly lines = uniform(new THREE.Vector4());
  /** Group and light of the signs that the latest snare switched on. */
  private readonly strike = uniform(new THREE.Vector2());
  private readonly streak = uniform(0);
  private readonly speed = uniform(SPEED);
  private readonly levels = new Array<number>(BANDS).fill(0);
  private readonly bands = uniformArray<'float'>(this.levels, 'float');
  /** The first row on both sides of the street: height, band, seed, depth. The wet road mirrors it. */
  private readonly front: THREE.Vector4[] = [];
  private distance = 0;
  private readonly lineAges = [99, 99];
  private lastTime = -Infinity;
  private lastKick = 0;
  private lastDrop = 0;
  private lastIntensity = 0;
  private dive = 99;

  constructor() {
    const towers = this.towers();
    this.group.add(screenPlate('CITY sky', () => this.sky(), 10), towers, this.street(), this.signs(), this.traffic(), this.rain());
  }

  /** How far in front of the camera a place along the street is now. */
  private ahead(place: Scalar): Scalar {
    return mod(place.sub(this.travel), LENGTH).sub(BEHIND);
  }

  /** The street curves away in the distance. */
  private curve(point: Vector): Vector {
    const far = square(max(0, point.z.negate()));
    return vec3(point.x.add(far.mul(this.bend.x)), point.y.add(far.mul(this.bend.y)), point.z);
  }

  /** The coloured mist that everything sinks into, as a function of the direction only. */
  private mist(direction: Vector): Vector {
    const up = direction.y.sub(this.bend.y.mul(95)).toVar();
    const across = direction.x.sub(this.bend.x.mul(95)).toVar();
    const height = exp(max(0, up).mul(-5.2)).toVar();
    const middle = exp(square(across).mul(-6)).toVar();
    const colour = mix(this.main, this.side, smoothstep(0.02, 0.42, up).mul(0.75).add(oneMinus(middle).mul(0.25)));
    // Kept below the bloom, or the end of the street would be a flat disc of light.
    return ceiling(colour.mul(height.mul(middle.mul(0.95).add(0.24))).mul(this.glow), 2.1).add(this.deep.mul(0.05));
  }

  private cover(distance: Scalar): Scalar {
    return max(oneMinus(exp(square(distance.div(88)).negate())), smoothstep(140, 176, distance));
  }

  private sky() {
    const direction = normalize(screenRay()).toVar();
    const up = max(0.02, direction.y).toVar();
    const place = direction.xz.div(up.add(0.12)).mul(1.3).add(vec2(0, this.drift)).toVar();
    const cloud = planeNoise(place.add(50)).mul(0.6).add(planeNoise(place.mul(2.7).add(90)).mul(0.4)).toVar();
    const under = this.mist(direction).toVar();
    const lit = mix(this.side, this.main, 0.4).mul(square(cloud)).mul(exp(up.mul(-2.4))).mul(0.1).mul(this.glow);
    return vec4(under.mul(cloud.mul(0.55).add(0.72)).add(lit), this.fade);
  }

  /** Light of the kick lines on a wall at a height. */
  private climbing(height: Scalar, soft: Scalar): Scalar {
    const line = (place: Scalar, light: Scalar) => {
      const gap = height.sub(place).toVar();
      // A sharp front with a tail below it.
      const front = exp(square(gap.div(soft.add(0.16))).negate());
      const tail = exp(gap.min(0).mul(0.3)).mul(step(gap, 0)).mul(0.17);
      return front.add(tail).mul(light);
    };
    return line(this.lines.x, this.lines.y).add(line(this.lines.z, this.lines.w));
  }

  private towers(): THREE.Mesh {
    const places: number[] = [];
    const sizes: number[] = [];
    const add = (x: number, z: number, width: number, depth: number, base: number, height: number, seed: number, band: number) => {
      places.push(x, z, width, depth);
      sizes.push(height, base, seed, band);
    };
    for (const hand of [-1, 1]) {
      for (let row = 0; row < ROWS; row++) {
        for (let column = 0; column < 4; column++) {
          const id = row * 8 + column * 2 + (hand > 0 ? 1 : 0);
          const width = 6.6 + 3.2 * random(id, 1);
          const depth = PITCH - 1.2 - 2.4 * random(id, 2);
          const tall = random(id, 3);
          const height = column === 0 ? 15 + 27 * tall * tall : 24 + 20 * column * (0.35 + 0.65 * tall);
          const x = hand * (STREET + column * 11.2 + width / 2);
          const z = row * PITCH + PITCH / 2;
          const seed = random(id, 4);
          const band = Math.round((row / (ROWS - 1)) * (BANDS - 1));
          add(x, z, width, depth, 0, height, seed, band);
          // A setback and a mast break the row of flat roofs.
          if (random(id, 5) > 0.35) add(x + hand * 0.8, z, width * 0.62, depth * 0.62, height, 3 + 9 * random(id, 6), seed, band);
          if (random(id, 7) > 0.5) add(x, z, 0.16, 0.16, height, 14 + 8 * random(id, 8), -1, band);
          if (column === 0) this.front.push(new THREE.Vector4(height, band, seed, depth));
        }
      }
    }
    const material = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: true, fog: false });
    material.name = 'CITY towers';
    const place = attribute<'vec4'>('place', 'vec4');
    const size = attribute<'vec4'>('size', 'vec4');
    const local = varyingProperty('vec3', 'cityLocal');
    const world = varyingProperty('vec3', 'cityWorld');
    const face = varyingProperty('vec3', 'cityFace');
    const tower = varyingProperty('vec4', 'cityTower');
    const loud = varyingProperty('float', 'cityLoud');
    material.vertexNode = Fn(() => {
      const box = positionGeometry.mul(vec3(place.z, size.x, place.w)).toVar();
      const centre = vec3(place.x, size.y.add(size.x.mul(0.5)), this.ahead(place.y).negate());
      const point = this.curve(centre.add(box)).toVar();
      local.assign(vec3(box.x, box.y.add(size.x.mul(0.5)).add(size.y), box.z));
      world.assign(point);
      face.assign(normalGeometry);
      tower.assign(size);
      loud.assign(this.bands.element(int(size.w.add(0.5))));
      return cameraProjectionMatrix.mul(cameraViewMatrix).mul(vec4(point, 1));
    })();
    material.fragmentNode = Fn(() => {
      const seed = max(0, tower.z).toVar();
      const mast = step(tower.z, -0.5);
      const flank = abs(face.x);
      const roof = smoothstep(0.5, 0.9, abs(face.y));
      const along = mix(local.x, local.z, flank).add(seed.mul(97)).toVar();
      const height = local.y.toVar();
      const top = tower.x.add(tower.y).toVar();
      const offset = world.sub(cameraPosition).toVar();
      const distance = length(offset).toVar();
      const direction = offset.div(distance).toVar();
      const wall = this.wall(along, height, top, loud, seed, vec2(fwidth(along), fwidth(height)));

      // Black glass: it only shows by what it mirrors, most of it at a glancing angle.
      const grazing = oneMinus(abs(dot(direction, face))).toVar();
      const sheen = this.mist(vec3(direction.x.negate(), abs(direction.y).mul(0.6).add(0.04), direction.z))
        .mul(square(grazing).mul(grazing).mul(0.6).add(0.05)).toVar();
      const street = this.main.mul(exp(height.mul(-0.2))).mul(0.09).mul(this.glow);
      const crown = oneMinus(smoothstep(0.1, 0.55, abs(top.sub(height).sub(0.3)))).mul(step(0.62, seed)).mul(0.5);
      const kick = this.climbing(height, fwidth(height));
      const lights = wall.add(this.side.mul(crown)).add(mix(this.main, this.hot, 0.55).mul(kick.mul(1.25)));
      const beacon = this.hot.mul(smoothstep(0.92, 1, height.sub(tower.y).div(tower.x)))
        .mul(sin(this.time.mul(3).add(tower.x.mul(9))).mul(0.5).add(0.5)).mul(1.2);
      const body = mix(mix(lights.add(sheen).add(street), sheen, roof), this.deep.mul(0.05).add(beacon), mast);
      return vec4(mix(ceiling(body, 0.42), this.mist(direction), this.cover(distance)), this.fade);
    })();
    const mesh = new THREE.Mesh(instances(new THREE.BoxGeometry(1, 1, 1), places.length / 4, {
      place: new Float32Array(places), size: new Float32Array(sizes),
    }), material);
    mesh.frustumCulled = false;
    mesh.renderOrder = 11;
    return mesh;
  }

  /** Lit windows of a facade. `along` and `height` in units, `pixel` the size of a pixel in both. */
  private wall(along: Scalar, height: Scalar, top: Scalar, loud: Scalar, varied: Scalar, pixel: Vector2): Vector {
    // The seed arrives interpolated. The last bits differ from pixel to pixel, which a hash would turn into grain.
    const id = floor(varied.mul(256).add(0.5)).toVar();
    const seed = id.div(256).toVar();
    const kind = fract(seed.mul(7.31)).toVar();
    const hue = fract(seed.mul(17.7)).toVar();
    // Three kinds of facade: single windows, long ribbons of glass, tall slots between fins.
    const slots = step(0.7, kind).toVar();
    const ribbon = step(0.42, kind).sub(slots).toVar();
    const bay = mix(mix(BAY, BAY * 5.5, ribbon), BAY * 0.8, slots).toVar();
    const storey = mix(FLOOR, FLOOR * 4, slots).toVar();
    const grid = vec2(along.div(bay), height.div(storey)).toVar();
    const cell = floor(grid).toVar();
    const f = abs(fract(grid).sub(0.5)).toVar();
    const spread = pixel.div(vec2(bay, storey)).toVar();
    const blur = spread.mul(0.75).add(0.015).toVar();
    const half = vec2(mix(mix(0.3, 0.47, ribbon), 0.2, slots), mix(mix(0.27, 0.22, ribbon), 0.46, slots)).toVar();
    const pane = oneMinus(smoothstep(half.x.sub(blur.x), half.x.add(blur.x), f.x)).mul(oneMinus(smoothstep(half.y.sub(blur.y), half.y.add(blur.y), f.y))).toVar();
    const chance = hash2(cell.add(vec2(id.mul(13), id.mul(5)))).toVar();

    // The storeys up to the level of the band are switched on, the highest of them brightest.
    const reach = top.mul(min(1, loud.mul(1.05).add(0.17))).toVar();
    const middle = cell.y.add(0.5).mul(storey).toVar();
    const on = oneMinus(smoothstep(storey.mul(-0.6), storey.mul(0.6), middle.sub(reach))).toVar();
    const peak = exp(square(middle.sub(reach).add(storey.mul(0.5)).div(storey.mul(1.1))).negate()).toVar();
    const lamp = on.mul(smoothstep(0.24, 0.5, chance.x)).mul(chance.y.mul(0.7).add(0.3))
      .add(smoothstep(0.86, 0.95, chance.x).mul(0.42)).toVar();
    const mean = on.mul(0.42).add(0.03);
    const seen = oneMinus(smoothstep(0.3, 0.95, max(spread.x, spread.y))).toVar();
    const light = mix(mean.mul(half.x).mul(half.y).mul(4), lamp.mul(pane), seen).toVar();
    const colour = mix(mix(this.main, this.side, step(0.61, hue)), this.hot, step(0.89, hue).mul(0.6)).toVar();
    const crest = mix(half.x.mul(1.6), pane, seen).mul(peak).mul(loud.mul(0.9).add(0.1));
    return colour.mul(light.mul(this.power.mul(0.55).add(0.8))).add(mix(colour, this.hot, 0.65).mul(crest.mul(0.85)));
  }

  private street(): THREE.Mesh {
    const material = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: true, fog: false, side: THREE.DoubleSide, forceSinglePass: true });
    material.name = 'CITY street';
    const flat = varyingProperty('vec3', 'cityFlat');
    const world = varyingProperty('vec3', 'cityRoad');
    const row = uniformArray<'vec4'>(this.front, 'vec4');
    material.vertexNode = Fn(() => {
      const depth = square(positionGeometry.y.add(0.5)).mul(194).sub(4);
      const point = vec3(positionGeometry.x.mul(100), 0, depth.negate()).toVar();
      flat.assign(point);
      const bent = this.curve(point).toVar();
      world.assign(bent);
      return cameraProjectionMatrix.mul(cameraViewMatrix).mul(vec4(bent, 1));
    })();
    material.fragmentNode = Fn(() => {
      const offset = world.sub(cameraPosition).toVar();
      const distance = length(offset).toVar();
      const direction = offset.div(distance).toVar();
      const forward = this.road.sub(flat.z).toVar();
      const pixel = length(fwidth(flat.xz)).toVar();
      const calm = oneMinus(smoothstep(0.1, 0.9, pixel)).toVar();
      // Puddles lie still, wet asphalt breaks the light up. Rain drops stir both.
      const puddle = smoothstep(0.42, 0.62, planeNoise(vec2(flat.x.mul(0.33).add(40), forward.mul(0.13)))).toVar();
      const grain = vec2(planeNoise(vec2(flat.x.mul(3.1).add(300), forward.mul(1.4).add(this.time.mul(2)))),
        planeNoise(vec2(flat.x.mul(2.3).sub(this.time.mul(1.7)).add(900), forward.mul(1.9)))).sub(0.5).mul(calm).toVar();
      const normal = normalize(vec3(grain.x.mul(mix(0.11, 0.03, puddle)), 1, grain.y.mul(mix(0.17, 0.04, puddle)))).toVar();
      const ray = normalize(flat.sub(cameraPosition)).toVar();
      const mirrored = ray.sub(normal.mul(dot(ray, normal).mul(2))).toVar();

      // Follow the mirrored ray to the first row of facades. They all stand in one plane on each side.
      const hand = step(0, mirrored.x).mul(2).sub(1).toVar();
      const reach = max(0, hand.mul(STREET).sub(flat.x).div(hand.mul(max(0.012, abs(mirrored.x))))).toVar();
      const height = mirrored.y.mul(reach).toVar();
      const depth = flat.z.add(mirrored.z.mul(reach)).negate().toVar();
      const place = mod(depth.add(this.travel).add(BEHIND), LENGTH).div(PITCH).toVar();
      const block = min(floor(place), ROWS - 1);
      const tower = row.element(int(block.add(step(0, hand).mul(ROWS)).add(0.5))).toVar();
      const loud = this.bands.element(int(tower.y.add(0.5)));
      const inside = abs(fract(place).sub(0.5)).mul(PITCH).sub(tower.w.mul(0.5)).toVar();
      const soft = reach.mul(mix(0.15, 0.06, puddle)).add(0.14).toVar();
      const hit = oneMinus(smoothstep(soft.negate(), soft, inside)).mul(oneMinus(smoothstep(-1, 1, height.sub(tower.x))))
        .mul(oneMinus(smoothstep(100, 150, depth))).toVar();
      const along = fract(place).sub(0.5).mul(-PITCH).add(tower.z.mul(97));
      const wall = this.wall(along, height, tower.x, loud, tower.z, vec2(soft.mul(0.75).add(pixel), soft.mul(2.4).add(pixel)));
      const kick = mix(this.main, this.hot, 0.55).mul(this.climbing(height, soft.mul(1.4)).mul(1.1));
      const image = mix(this.mist(vec3(mirrored.x, max(0, mirrored.y), mirrored.z)).mul(0.9), wall.mul(2.3).add(kick.mul(1.3)), hit);
      const grazing = oneMinus(max(0, ray.y.negate())).toVar();
      const gloss = grazing.pow(3).mul(0.75).add(0.4).mul(mix(0.42, 1, puddle));

      // Light that the traffic throws on the wet road, and painted lines that show the speed.
      const lanes = vec3(0).toVar();
      for (const [x, y, way] of LANES) {
        if (y > 1) continue;
        const gap = abs(flat.x.sub(x));
        const pulse = planeNoise(vec2(forward.add(this.time.mul(way > 0 ? ONCOMING : -LEAVING)).mul(0.11).add(2000), x * 7 + 60));
        lanes.addAssign(mix(this.side, this.hot, way > 0 ? 0.55 : 0.1).mul(exp(gap.mul(-2.3)).mul(smoothstep(0.3, 0.85, pulse)).mul(0.36)));
      }
      const dash = smoothstep(0.16, 0.3, abs(fract(forward.div(5)).sub(0.5))).mul(oneMinus(smoothstep(0.05, pixel.add(0.07), abs(flat.x))));
      const curb = oneMinus(smoothstep(0.03, pixel.add(0.06), abs(abs(flat.x).sub(5.6))));
      const paint = this.main.mul(dash.mul(0.5).add(curb.mul(0.3)).mul(oneMinus(smoothstep(0.12, 0.6, pixel))));
      // The lowest storeys and the kick line light the kerb.
      const near = exp(abs(flat.x).sub(STREET).mul(0.55)).min(1);
      const shine = this.lines.y.mul(exp(this.lines.x.mul(-0.09))).add(this.lines.w.mul(exp(this.lines.z.mul(-0.09))));
      const spill = mix(this.main, this.side, step(0.61, fract(tower.z.mul(17.7)))).mul(near)
        .mul(shine.mul(0.8).add(this.power.mul(0.2)).add(0.06)).mul(puddle.mul(0.6).add(0.4)).mul(grain.x.add(0.6));
      const body = image.mul(gloss).add(spill).add(lanes.mul(this.power.mul(0.7).add(0.4))).add(paint);
      return vec4(mix(ceiling(body, 0.55), this.mist(direction), this.cover(distance)), this.fade);
    })();
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1, 1, 90), material);
    mesh.frustumCulled = false;
    mesh.renderOrder = 11;
    return mesh;
  }

  /** Neon shapes on arms above the street. A snare switches a third of them on. */
  private signs(): THREE.Mesh {
    const places = new Float32Array(SIGNS * 4);
    const looks = new Float32Array(SIGNS * 4);
    for (let i = 0; i < SIGNS; i++) {
      const hand = i % 2 ? 1 : -1;
      const size = 1.7 + 1.9 * random(i, 21);
      places.set([hand * (STREET - 0.35 - size / 2), (i * LENGTH) / SIGNS + 2 * random(i, 22), 6 + 11 * random(i, 23), size], i * 4);
      looks.set([i % 5, i % 3, random(i, 24), hand], i * 4);
    }
    const material = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, fog: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, forceSinglePass: true });
    material.name = 'CITY signs';
    const place = attribute<'vec4'>('place', 'vec4');
    const look = attribute<'vec4'>('look', 'vec4');
    const corner = varyingProperty('vec2', 'citySign');
    const shape = varyingProperty('vec4', 'citySignLook');
    const far = varyingProperty('float', 'citySignFar');
    material.vertexNode = Fn(() => {
      const point = this.curve(vec3(place.x.add(positionGeometry.x.mul(place.w).mul(1.7)), place.z.add(positionGeometry.y.mul(place.w).mul(1.7)), this.ahead(place.y).negate())).toVar();
      corner.assign(positionGeometry.xy.mul(3.4));
      shape.assign(look);
      far.assign(length(point.sub(cameraPosition)));
      return cameraProjectionMatrix.mul(cameraViewMatrix).mul(vec4(point, 1));
    })();
    material.fragmentNode = Fn(() => {
      const p = corner.toVar();
      const q = abs(p).toVar();
      const kind = floor(shape.x.add(0.5)).toVar();
      // Signed distances: ring with a dot, triangle, stack of bars, hexagon, diamond in a frame.
      const slope = max(q.x.mul(0.866).add(p.y.mul(0.5)), p.y.negate()).toVar();
      const ring = min(abs(length(p).sub(0.8)), max(0, length(p).sub(0.16)));
      const triangle = min(abs(slope.sub(0.46)), abs(slope.sub(0.17)));
      const bars = max(abs(abs(q.y.sub(0.45)).sub(0.27)), max(0, q.x.sub(0.72)));
      const hexagon = min(abs(max(q.x.mul(0.866).add(q.y.mul(0.5)), q.y).sub(0.78)), max(q.x, max(0, q.y.sub(0.36))));
      const diamond = min(abs(q.x.add(q.y).sub(0.62)), abs(max(q.x, q.y).sub(0.86)));
      const gap = mix(mix(mix(mix(ring, triangle, step(0.5, kind)), bars, step(1.5, kind)), hexagon, step(2.5, kind)), diamond, step(3.5, kind)).toVar();
      const pixel = fwidth(p.x).add(fwidth(p.y)).toVar();
      const tube = oneMinus(smoothstep(0.03, pixel.mul(0.6).add(0.05), gap)).mul(min(1, float(0.09).div(pixel))).toVar();
      const edge = oneMinus(smoothstep(1, 1.7, max(q.x, q.y)));
      const halo = exp(gap.mul(-5.5)).mul(edge).mul(0.2);
      const chosen = oneMinus(step(0.5, abs(shape.y.sub(this.strike.x))));
      const flicker = sin(this.time.mul(31).add(shape.z.mul(40))).mul(0.12).add(0.88);
      const light = chosen.mul(this.strike.y).mul(1.7).add(this.power.mul(0.16).add(0.1).mul(flicker));
      const colour = mix(mix(this.side, this.main, step(0.55, shape.z)), this.hot, tube.mul(0.45));
      const seen = oneMinus(this.cover(far)).mul(smoothstep(1.5, 6, far));
      return vec4(colour.mul(tube.mul(1.25).add(halo)).mul(light).mul(seen), this.fade);
    })();
    const mesh = new THREE.Mesh(instances(new THREE.PlaneGeometry(1, 1), SIGNS, { place: places, look: looks }), material);
    mesh.frustumCulled = false;
    mesh.renderOrder = 12;
    return mesh;
  }

  private traffic(): THREE.Mesh {
    const cars = new Float32Array(CARS * 4);
    for (let i = 0; i < CARS; i++) {
      const lane = LANES[i % LANES.length];
      cars.set([lane[0] + 0.3 * (random(i, 31) - 0.5), lane[1] + 0.25 * random(i, 32), random(i, 33) * LENGTH, lane[2] * (0.75 + 0.5 * random(i, 34))], i * 4);
    }
    const material = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, fog: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, forceSinglePass: true });
    material.name = 'CITY traffic';
    const car = attribute<'vec4'>('car', 'vec4');
    const corner = varyingProperty('vec2', 'cityCar');
    const look = varyingProperty('vec2', 'cityCarLook');
    material.vertexNode = Fn(() => {
      // Oncoming cars show their white lamps, the others their tail lights.
      const drive = this.time.mul(car.w).mul(mix(LEAVING, ONCOMING, step(0, car.w)));
      const middle = this.ahead(car.z.sub(drive)).negate().toVar();
      const long = mix(1.6, 15, this.streak).add(abs(car.w)).toVar();
      const end = middle.add(positionGeometry.y.mul(long)).toVar();
      const point = this.curve(vec3(car.x, car.y, end)).toVar();
      const view = cameraViewMatrix.mul(vec4(point, 1)).toVar();
      const depth = max(0.4, view.z.negate()).toVar();
      const width = max(0.075, depth.mul(0.0016)).toVar();
      // The ribbon lies flat along the lane but always turns its width to the eye.
      const ahead = cameraViewMatrix.mul(vec4(0, 0, 1, 0)).toVar();
      const line = ahead.xy.mul(depth).add(view.xy.mul(ahead.z)).toVar();
      const across = vec2(line.y.negate(), line.x).div(max(0.001, length(line)));
      corner.assign(positionGeometry.xy.mul(2));
      look.assign(vec2(step(0, car.w), oneMinus(this.cover(depth)).mul(min(1, float(0.105).div(width))).mul(smoothstep(0.8, 4, depth))));
      return cameraProjectionMatrix.mul(vec4(view.xy.add(across.mul(positionGeometry.x).mul(width).mul(2.6)), view.z, 1));
    })();
    material.fragmentNode = Fn(() => {
      const head = corner.y.mul(look.x.mul(2).sub(1)).mul(0.5).add(0.5).toVar();
      const profile = square(max(0, oneMinus(abs(corner.x)))).mul(square(head)).mul(oneMinus(smoothstep(0.93, 1, head)));
      const colour = mix(this.side, this.hot, look.x.mul(0.8));
      return vec4(colour.mul(profile.mul(look.y)).mul(this.power.mul(1.5).add(0.9)), this.fade);
    })();
    const mesh = new THREE.Mesh(instances(new THREE.PlaneGeometry(1, 1), CARS, { car: cars }), material);
    mesh.frustumCulled = false;
    mesh.renderOrder = 13;
    return mesh;
  }

  private rain(): THREE.Mesh {
    const drops = new Float32Array(RAIN * 4);
    for (let i = 0; i < drops.length; i++) drops[i] = random(i, 41);
    const material = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, depthTest: false, fog: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, forceSinglePass: true });
    material.name = 'CITY rain';
    const drop = attribute<'vec4'>('drop', 'vec4');
    const corner = varyingProperty('vec2', 'cityDrop');
    const light = varyingProperty('float', 'cityDropLight');
    material.vertexNode = Fn(() => {
      const box = vec3(...RAIN_BOX);
      const moved = vec3(drop.x.mul(box.x).add(this.time.mul(2.2)), drop.y.mul(box.y).sub(this.time.mul(FALL).mul(drop.w.mul(0.3).add(0.85))),
        drop.z.mul(box.z).add(this.road)).toVar();
      const place = mod(moved, box).sub(box.mul(vec3(0.5, 0.5, 0.94))).add(cameraPosition).toVar();
      // A streak is the way the drop makes past the camera while the shutter is open.
      const way = vec3(0.09, -1, this.speed.div(FALL)).mul(mix(0.55, 1.5, this.streak).mul(drop.w.mul(0.6).add(0.7)));
      const head = cameraViewMatrix.mul(vec4(place, 1)).xyz.toVar();
      const tail = cameraViewMatrix.mul(vec4(place.sub(way), 1)).xyz.toVar();
      const depth = max(0.3, head.z.negate()).toVar();
      const line = head.xy.div(depth).sub(tail.xy.div(max(0.3, tail.z.negate()))).toVar();
      const across = vec2(line.y.negate(), line.x).div(max(0.0001, length(line)));
      const point = mix(tail, head, positionGeometry.y.add(0.5)).toVar();
      corner.assign(vec2(positionGeometry.x.mul(2), positionGeometry.y.add(0.5)));
      light.assign(smoothstep(1.5, 5, depth).mul(smoothstep(1.5, 5, tail.z.negate())).mul(oneMinus(smoothstep(16, 31, depth))));
      return cameraProjectionMatrix.mul(vec4(point.xy.add(across.mul(positionGeometry.x).mul(max(0.016, point.z.negate().mul(0.0017)))), point.z, 1));
    })();
    const profile = oneMinus(abs(corner.x)).mul(corner.y);
    material.fragmentNode = vec4(mix(this.main, this.hot, 0.5).mul(profile.mul(light)).mul(this.high.mul(0.5).add(0.13)), this.fade);
    const mesh = new THREE.Mesh(instances(new THREE.PlaneGeometry(1, 1), RAIN, { drop: drops }), material);
    mesh.frustumCulled = false;
    mesh.renderOrder = 14;
    return mesh;
  }

  /** Units flown since the last frame. Every part is an exact integral, so the frame rate does not matter. */
  private advance(elapsed: number, energy: number, kickBefore: number, dropBefore: number): number {
    const hit = this.reaction;
    const push = (from: number, to: number) => (Math.exp(-KICK_DECAY * from) - Math.exp(-KICK_DECAY * to)) * KICK_PUSH;
    const dive = (age: number) => DROP_DISTANCE * ease(0, DROP_SECONDS, age);
    const kick = hit.kickCount === this.lastKick
      ? push(kickBefore, hit.kickAge)
      : push(kickBefore, kickBefore + elapsed - hit.kickAge) + push(0, hit.kickAge);
    const drop = hit.dropCount === this.lastDrop
      ? dive(hit.dropAge) - dive(dropBefore)
      : dive(dropBefore + elapsed - hit.dropAge) - dive(dropBefore) + dive(hit.dropAge);
    return elapsed * (SPEED + SPEED_UP * (energy + this.lastIntensity) / 2) + kick * (0.25 + 0.75 * energy) + drop;
  }

  update(frame: VizFrame, time: number, colors: SceneColors, fade: number): void {
    const hit = this.reaction;
    const kickBefore = hit.kickAge;
    const dropBefore = hit.dropAge;
    hit.update(frame, time);
    const elapsed = time - this.lastTime;
    const away = elapsed < 0 || elapsed > 0.105;
    const energy = frame.intensity;
    if (!away) this.distance += this.advance(elapsed, energy, kickBefore, dropBefore);
    this.travel.value = this.distance % LENGTH;
    // The rain repeats exactly at this distance, the noise of the road does not: it jumps once in a quarter
    // of an hour. A longer way would cost the shader the precision for the fine grain.
    this.road.value = this.distance % (RAIN_BOX[2] * 500);
    this.drift.value = this.distance * -0.012;
    this.lastTime = time;
    this.lastIntensity = energy;
    this.lastDrop = hit.dropCount;

    level(this.main.value.copy(colors.main), 0.42);
    level(this.hot.value.copy(colors.hot), 0.72);
    this.deep.value.copy(colors.deep);
    level(companion(this.side.value, colors.main), 0.36);
    this.fade.value = fade;
    this.time.value = time;
    this.high.value = frame.high;
    this.power.value = energy;
    this.glow.value = 0.42 + 0.3 * energy + 0.5 * frame.bass + 0.05 * frame.bass * Math.sin(time * 41);
    this.bend.value.set(0.0011 * Math.sin(time * 0.16), 0.00025 * Math.sin(time * 0.11 + 1));

    for (let i = 0; i < 2; i++) this.lineAges[i] = away ? 99 : Math.min(99, this.lineAges[i] + elapsed);
    if (hit.kickCount !== this.lastKick) {
      this.lastKick = hit.kickCount;
      this.lineAges[hit.kickCount % 2] = hit.kickAge;
    }
    const lines = this.lines.value;
    for (let i = 0; i < 2; i++) {
      const age = this.lineAges[i];
      lines.setComponent(i * 2, age * CLIMB);
      lines.setComponent(i * 2 + 1, (0.45 + 0.75 * energy) * (1 - ease(0.45, 0.95, age)));
    }
    this.strike.value.set(hit.snareCount % 3, ease(0, 0.02, hit.snareAge) * Math.exp(-hit.snareAge / 0.28));
    this.dive = hit.dropAge;
    this.streak.value = ease(0, 0.2, this.dive) * (1 - ease(1.3, DROP_SECONDS, this.dive));
    this.speed.value = SPEED + SPEED_UP * energy + 40 * this.streak.value;
    const width = frame.spectrum.length / BANDS;
    for (let i = 0; i < BANDS; i++) {
      let sum = 0;
      for (let k = 0; k < width; k++) sum += frame.spectrum[i * width + k];
      this.levels[i] = Math.min(1, sum / width);
    }
  }

  cameraPose(_frame: VizFrame, time: number, out: CameraPose): void {
    // Down between the towers, along the wet road, and up again.
    const down = ease(0.05, 0.75, this.dive) * (1 - ease(1.25, 2.7, this.dive));
    const bank = ease(0, 0.42, this.dive) * (1 - ease(0.8, 2.1, this.dive));
    const x = 1.9 * Math.sin(time * 0.31) * (1 - down) - 2.1 * bank;
    const height = CRUISE + 1.8 * Math.sin(time * 0.23) - (CRUISE - 3.1) * down;
    out.position.set(x, height, 0);
    out.target.set(x * 0.4 + 5 * Math.sin(time * 0.16), height + 1.1 + Math.sin(time * 0.19) - 5.5 * bank * (1 - down) + 1.5 * down, -30);
    out.roll = -0.1 * Math.cos(time * 0.31) + 0.62 * bank;
    out.fov = FOV + 13 * this.streak.value;
  }
}
