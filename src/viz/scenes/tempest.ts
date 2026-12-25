import * as THREE from 'three/webgpu';
import {
  abs, attribute, cameraPosition, cameraProjectionMatrix, cameraViewMatrix, cos, dot, exp, float, floor, Fn, fract, fwidth, length,
  max, mix, normalize, oneMinus, positionGeometry, reflect, sin, smoothstep, sqrt, uniform, varyingProperty, vec2, vec3, vec4,
} from 'three/tsl';
import type { VizFrame } from '../frame';
import { smoothstep as ease, type CameraPose, type SceneColors, type VizScene } from '../scene-types';
import { Reaction } from './reaction';
import { ceiling, companion, exp3, hash2, level, planeNoise, type Scalar, screenPlate, screenRay, type Vector, type Vector2 } from './screen';

// Metres and seconds. The eye floats low over the water and looks along -z, against the swell.
const EYE = 4.3; // Mean height of the camera.
const FOV = 46;
const GRAVITY = 9.81;
/** The swell: direction in radians from +z, wavelength and amplitude in metres. */
const WAVES = [
  [0.12, 74, 1.9], [-0.38, 47, 1.25], [0.52, 31, 0.86], [-0.16, 19, 0.52], [0.86, 12.7, 0.25], [-0.74, 8.3, 0.155], [0.3, 5.6, 0.1],
] as const;
const SHARPNESS = 0.86; // 1 is the point at which the highest crests would fold over.
const COLUMNS = 260;
const ROWS = 420;
const NEAR = 1.6; // Metres to the first row of the water.
const FAR = 196; // The camera of the visualizer ends at 200. The haze covers the edge.
const HALF_WIDTH = 1.12; // Half the width of the water per metre of distance, a little more than the picture.
const KICKS = 3; // Kick waves on the water at the same time.
const KICK_SECONDS = 1.05; // From the horizon side to the camera.
const KICK_START = 40; // Metres from the camera.
const KICK_HEIGHT = 1.9;
const KICK_WIDTH = 3;
const GIANT_HEIGHT = 18; // Metres from trough to crest on a drop.
const GIANT_SECONDS = 2.9;
const FLASH_GAP = 1 / 3; // Seconds. No more than three full flashes in one second.
const PATH = 38; // How narrow the path of the moon on the water is: a third of the picture.
const SOFT_SECONDS = 1.1; // After a drop the picture splits its colours. Thin lines would show three times.
const MOON = new THREE.Vector3(-0.3, 0.155, -1).normalize();
const moonwards = vec3(MOON.x, MOON.y, MOON.z);
const DROPS = 5200; // Sprites of spray.

interface Swell {
  x: number;
  z: number;
  wavenumber: number;
  frequency: number;
  height: number;
  /** Horizontal pull towards the crest, in metres. */
  pull: number;
}

const steepness = WAVES.reduce((sum, [, span, height]) => sum + (2 * Math.PI / span) * height, 0);
const SWELL: Swell[] = WAVES.map(([angle, span, height]) => {
  const wavenumber = 2 * Math.PI / span;
  return { x: Math.sin(angle), z: Math.cos(angle), wavenumber, frequency: Math.sqrt(GRAVITY * wavenumber), height, pull: height * SHARPNESS / Math.max(1, steepness) };
});

function square(x: Scalar): Scalar {
  return x.mul(x);
}

/** A black sea in a storm, drawn as a fan of water in front of the camera, under a sky of low clouds. */
export class TempestScene implements VizScene {
  readonly name = 'TEMPEST';
  readonly group = new THREE.Group();
  readonly fogNear = 60;
  readonly fogFar = 400;
  private readonly reaction = new Reaction();
  private readonly main = uniform(new THREE.Color());
  private readonly hot = uniform(new THREE.Color());
  private readonly side = uniform(new THREE.Color());
  private readonly deep = uniform(new THREE.Color());
  private readonly fade = uniform(1);
  private readonly time = uniform(0);
  private readonly swell = uniform(1);
  private readonly phases = SWELL.map(() => uniform(0));
  /** Distance of each kick wave from the camera, and its height. */
  private readonly kickPlace = uniform(new THREE.Vector3());
  private readonly kickHeight = uniform(new THREE.Vector3());
  private readonly kickAges = new Array<number>(KICKS).fill(99);
  /** Distance and height of the giant wave, and the light in its crest. */
  private readonly giant = uniform(new THREE.Vector3(200, 0, 0));
  /** Where the lightning is, and how bright. */
  private readonly bolt = uniform(new THREE.Vector3(0, 0.3, -1));
  private readonly flash = uniform(0);
  /** Picks the shape of the bolt. */
  private readonly stroke = uniform(0);
  /** 1 while fine foam and spray are drawn broad and soft. */
  private readonly soft = uniform(0);
  private readonly glitter = uniform(0);
  private readonly moonlight = uniform(1);
  private flashAge = 99;
  private lastKick = 0;
  private lastStroke = 0;
  private lastTime = -Infinity;
  private lift = 0;

  constructor() {
    this.group.add(screenPlate('TEMPEST sky', () => this.sky(), 10), this.water(), this.spray());
  }

  /** Height of the added waves (x) and its slope along x and z, for a point at rest. */
  private ridges(rest: Vector2) {
    const offset = rest.sub(cameraPosition.xz).toVar();
    const distance = max(0.5, length(offset)).toVar();
    const gap = vec3(distance).sub(this.kickPlace).div(KICK_WIDTH).toVar();
    const bumps = exp3(gap.mul(gap).negate()).mul(this.kickHeight).toVar();
    const radial = dot(bumps, gap).mul(-2 / KICK_WIDTH);
    const kicks = dot(bumps, vec3(1));

    // The giant is steep on the side of the camera and has a long back.
    const ahead = offset.y.negate().add(square(offset.x).mul(0.0034)).sub(this.giant.x).toVar();
    const crest = sin(offset.x.mul(0.071).add(1)).mul(0.09).add(sin(offset.x.mul(0.19)).mul(0.035)).add(0.9);
    const span = mix(8.5, 25, smoothstep(-3, 3, ahead)).toVar();
    const flank = oneMinus(smoothstep(24, 120, abs(offset.x)).mul(0.72));
    const giant = exp(square(ahead.div(span)).negate()).mul(this.giant.y).mul(crest).mul(flank).toVar();
    const climb = giant.mul(ahead).mul(-2).div(square(span)).toVar();
    const slope = offset.div(distance).mul(radial).add(vec2(offset.x.mul(0.0068).mul(climb), climb.negate()));
    return { height: kicks.add(giant), kicks, giant, slope };
  }

  /** Where the water at a point at rest has gone. */
  private surface(rest: Vector2): Vector {
    const ridge = this.ridges(rest);
    const height = ridge.height.toVar();
    // The crest of the giant runs ahead of its foot.
    const shift = vec2(0, square(ridge.giant).mul(0.021)).toVar();
    for (const [i, wave] of SWELL.entries()) {
      const phase = dot(rest, vec2(wave.x, wave.z)).mul(wave.wavenumber).sub(this.phases[i]).toVar();
      height.addAssign(cos(phase).mul(this.swell).mul(wave.height));
      shift.subAssign(vec2(wave.x, wave.z).mul(sin(phase).mul(this.swell).mul(wave.pull)));
    }
    return vec3(rest.x.add(shift.x), height, rest.y.add(shift.y));
  }

  /** The light that hangs over the horizon. Sky and far water both end in it. */
  private horizon(direction: Vector): Vector {
    const moon = max(0, dot(normalize(vec3(direction.x, 0, direction.z)), normalize(vec3(MOON.x, 0, MOON.z))));
    const near = moon.pow(24).toVar();
    const strike = exp(square(direction.x.sub(this.bolt.x)).mul(-5)).mul(this.flash);
    return this.deep.mul(0.2).add(this.main.mul(near.mul(0.26).mul(this.moonlight))).add(mix(this.main, this.side, 0.4).mul(strike.mul(0.55)));
  }

  /** The bolt itself: a jagged line from the cloud down to the horizon, with one branch. */
  private channel(direction: Vector): Scalar {
    const flat = direction.xy.div(max(0.2, direction.z.negate())).toVar();
    const from = this.bolt.xy.div(this.bolt.z.negate()).toVar();
    const down = from.y.sub(flat.y).toVar();
    const jag = (place: Scalar, row: number): Scalar => {
      const cell = floor(place).toVar();
      const seed = this.stroke.add(row);
      return mix(hash2(vec2(cell.add(50), seed)).x, hash2(vec2(cell.add(51), seed)).x, fract(place)).sub(0.5);
    };
    const across = flat.x.sub(from.x).sub(jag(down.mul(19), 3).mul(0.085)).sub(jag(down.mul(63), 7).mul(0.022)).toVar();
    const lean = this.stroke.mod(2).mul(2).sub(1);
    const fork = down.sub(0.07).toVar();
    const branch = abs(across.sub(fork.mul(lean).mul(0.75)).sub(jag(fork.mul(41), 11).mul(0.05))).toVar();
    const trunk = abs(across).toVar();
    const line = (gap: Scalar, width: number): Scalar => oneMinus(smoothstep(width * 0.35, width, gap)).add(exp(gap.mul(-75)).mul(0.16));
    const shown = smoothstep(-0.03, 0.03, down);
    const forked = smoothstep(0, 0.012, fork).mul(oneMinus(smoothstep(0.06, 0.17, fork)));
    return line(trunk, 0.0042).mul(shown).add(line(branch, 0.003).mul(forked).mul(0.6));
  }

  private sky() {
    const direction = normalize(screenRay()).toVar();
    const up = max(direction.y, 0).toVar();
    // The ceiling is a plane. Bend it down towards the horizon, so that the last clouds do not turn into lines.
    const place = direction.xz.div(up.add(0.105)).mul(1.15).add(vec2(this.time.mul(0.021), this.time.mul(0.052))).toVar();
    const bend = vec2(planeNoise(place.mul(0.9).add(40)), planeNoise(place.mul(0.9).add(83))).sub(0.5).toVar();
    const warped = place.add(bend.mul(0.55)).toVar();
    // Folded noise makes round undersides with dark creases between them.
    const billow = (point: Vector2) => abs(planeNoise(point).mul(2).sub(1));
    const large = planeNoise(warped.mul(0.85).add(200)).toVar();
    const b1 = billow(warped.mul(1.7).add(120)).toVar();
    const b2 = billow(warped.mul(3.6).add(this.time.mul(0.03)).add(310));
    const b3 = billow(warped.mul(7.7).sub(this.time.mul(0.04)).add(430));
    const b4 = billow(warped.mul(16).add(570));
    const detail = smoothstep(0.02, 0.2, up).toVar();
    const lumps = b1.mul(0.5).add(b2.mul(0.27)).add(b3.mul(0.15).add(b4.mul(0.08)).mul(detail)).toVar();
    const density = smoothstep(0.14, 0.78, large.mul(0.75).add(lumps.mul(0.62)).sub(0.08)).toVar();
    const thin = oneMinus(density).toVar();

    const toMoon = direction.sub(moonwards);
    const moonGap = dot(toMoon, toMoon).toVar();
    const disc = oneMinus(smoothstep(0.034, 0.0375, sqrt(moonGap)));
    const veil = thin.mul(0.85).add(0.15).toVar();
    const corona = exp(moonGap.mul(-34)).mul(0.95).add(exp(moonGap.mul(-3)).mul(0.36));
    const rim = square(thin).mul(1.6).add(lumps.mul(0.42)).toVar();
    const moon = mix(this.main, this.hot, exp(moonGap.mul(-60))).mul(corona).mul(rim);
    const face = mix(this.hot, vec3(1), 0.35).mul(disc.mul(smoothstep(0.25, 0.9, veil)).mul(this.moonlight));

    // Lightning stands behind the lumps: thin cloud glows, thick cloud stays dark in front of it.
    const toBolt = direction.sub(this.bolt).mul(vec3(1, 1.5, 1)).toVar();
    const boltGap = dot(toBolt, toBolt).toVar();
    const inside = exp(boltGap.mul(-16)).mul(3.4).add(exp(boltGap.mul(-2.6)).mul(1.15));
    const relief = smoothstep(0.12, 0.72, lumps).mul(0.9).add(square(thin).mul(0.8)).add(0.05);
    const storm = mix(this.main, this.hot, exp(boltGap.mul(-26)).mul(0.9)).mul(inside).mul(relief).mul(this.flash);

    const ambient = mix(this.deep, this.main, 0.14).mul(lumps.mul(1.25).add(0.05)).mul(oneMinus(density.mul(0.6)));
    const clouds = ambient.add(moon.mul(this.moonlight)).add(storm);
    const haze = exp(up.mul(-19));
    const channel = mix(this.hot, vec3(1), 0.45).mul(this.channel(direction)).mul(this.flash.mul(1.7));
    return vec4(mix(ceiling(clouds, 1.45).add(face), this.horizon(direction), haze).add(channel), this.fade);
  }

  /** What a wave sees of the sky. Coarser than the sky itself: the water breaks it up anyway. */
  private mirror(direction: Vector, rough: Scalar): Vector {
    const up = abs(direction.y).toVar();
    const place = direction.xz.div(up.add(0.2)).mul(1.3).add(vec2(this.time.mul(0.03), this.time.mul(0.06)));
    const cloud = planeNoise(place).toVar();
    const toMoon = direction.sub(moonwards);
    const moonGap = dot(toMoon, toMoon).toVar();
    const lobe = exp(moonGap.div(rough).negate()).mul(float(0.03).div(rough));
    const toBolt = direction.sub(this.bolt).toVar();
    const strike = exp(dot(toBolt, toBolt).mul(-4.5)).mul(this.flash).mul(cloud.mul(1.2).add(0.2));
    return this.deep.mul(0.42).mul(cloud).add(this.main.mul(exp(moonGap.mul(-2.6)).mul(0.44).mul(this.moonlight)))
      .add(mix(this.main, this.hot, 0.75).mul(lobe.mul(1.75).mul(this.moonlight)))
      .add(mix(this.main, this.hot, 0.35).mul(strike.mul(3.2)));
  }

  private water(): THREE.Mesh {
    const material = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: true, fog: false, side: THREE.DoubleSide, forceSinglePass: true });
    material.name = 'TEMPEST water';
    // Rows lie closer together near the camera, columns spread with the distance: about even on the screen.
    const distance = positionGeometry.y.mul(Math.log(FAR / NEAR)).exp().mul(NEAR);
    const place = varyingProperty('vec2', 'tempestRest');
    const position = varyingProperty('vec3', 'tempestWorld');
    material.vertexNode = Fn(() => {
      const rest = cameraPosition.xz.add(vec2(positionGeometry.x.mul(distance.add(4)).mul(HALF_WIDTH), distance.negate())).toVar();
      const world = this.surface(rest).toVar();
      place.assign(rest);
      position.assign(world);
      return cameraProjectionMatrix.mul(cameraViewMatrix).mul(vec4(world, 1));
    })();
    material.fragmentNode = Fn(() => this.waterColor(place, position))();
    const geometry = new THREE.PlaneGeometry(2, 1, COLUMNS, ROWS);
    geometry.translate(0, 0.5, 0);
    const mesh = new THREE.Mesh(geometry, material);
    mesh.frustumCulled = false;
    mesh.renderOrder = 11;
    return mesh;
  }

  private waterColor(rest: Vector2, position: Vector) {
    const offset = position.sub(cameraPosition).toVar();
    const distance = length(offset).toVar();
    const ray = offset.div(distance).toVar();
    const footprint = length(fwidth(rest)).max(0.0005).toVar();
    const ridge = this.ridges(rest);
    const slope = ridge.slope.negate().toVar();
    const height = ridge.height.toVar();
    const stretch = float(1).toVar();
    for (const [i, wave] of SWELL.entries()) {
      const phase = dot(rest, vec2(wave.x, wave.z)).mul(wave.wavenumber).sub(this.phases[i]).toVar();
      const seen = oneMinus(smoothstep(0.12, 0.5, footprint.mul(wave.wavenumber / (2 * Math.PI)))).toVar();
      slope.addAssign(vec2(wave.x, wave.z).mul(sin(phase).mul(this.swell).mul(seen).mul(wave.height * wave.wavenumber)));
      stretch.subAssign(cos(phase).mul(this.swell).mul(seen).mul(wave.pull * wave.wavenumber));
      height.addAssign(cos(phase).mul(this.swell).mul(wave.height));
    }
    // Wind chop, from the slope of three noises that drift across each other.
    const chop = vec2(0).toVar();
    const lost = float(0).toVar();
    for (const [size, amount, drift] of [[0.62, 0.34, 1.1], [1.55, 0.21, -1.7], [3.9, 0.15, 2.6]] as const) {
      const point = rest.mul(vec2(size, size * 1.5)).add(vec2(this.time.mul(drift * 0.35), this.time.mul(drift).negate())).toVar();
      const seen = oneMinus(smoothstep(0.18, 0.75, footprint.mul(size))).toVar();
      const middle = planeNoise(point.add(900)).toVar();
      chop.addAssign(vec2(planeNoise(point.add(vec2(900.22, 900))), planeNoise(point.add(vec2(900, 900.22)))).sub(middle).mul(amount / 0.22).mul(seen));
      lost.addAssign(oneMinus(seen).mul(amount * amount * 0.24));
    }
    const jacobian = max(0.16, stretch).toVar();
    const normal = normalize(vec3(slope.x.div(jacobian).add(chop.x), 1, slope.y.div(jacobian).add(chop.y))).toVar();
    // Water that seems to face away from the eye is only seen at a glancing angle.
    const facing = dot(normal, ray).negate().clamp(0.03, 1).toVar();
    const fresnel = oneMinus(facing).pow(5).mul(0.96).add(0.03).toVar();
    const bounced = reflect(ray, normal).toVar();
    const outgoing = normalize(vec3(bounced.x, abs(bounced.y).add(0.015), bounced.z)).toVar();
    const rough = lost.mul(0.8).add(0.0085).toVar();
    const reflected = this.mirror(outgoing, rough).mul(fresnel.mul(0.85).add(0.08));

    // The path of the moon: every facet that leans the right way sends some of it to the eye.
    const sideways = max(0, dot(normalize(ray.xz), normalize(vec2(MOON.x, MOON.z)))).pow(PATH).toVar();
    const toward = outgoing.sub(moonwards).toVar();
    const leaning = dot(toward, toward).toVar();
    const path = sideways.mul(exp(leaning.mul(-7)).mul(0.62).add(exp(leaning.mul(-30)).mul(0.75))).mul(this.moonlight);

    // Glitter: single small facets that catch the moon or the lightning for a moment.
    const facet = rest.mul(vec2(3.4, 2.1)).toVar();
    const cell = floor(facet);
    const chance = hash2(cell.add(511)).toVar();
    const point = fract(facet).sub(0.5);
    const moment = smoothstep(0.55, 1, sin(this.time.mul(chance.y.mul(5).add(3)).add(chance.x.mul(40))));
    const near = oneMinus(smoothstep(0.1, 0.42, footprint));
    const towards = max(0, dot(outgoing, moonwards)).pow(22).mul(this.moonlight).add(max(0, dot(outgoing, this.bolt)).pow(14).mul(this.flash));
    const spark = exp(dot(point.mul(point), vec2(150, 60)).negate()).mul(smoothstep(0.62, 0.95, chance.x)).mul(moment).mul(near).mul(towards).mul(this.glitter);

    // Light that enters behind a crest leaves it on this side: thin water glows, the trough stays black.
    const tall = smoothstep(0.1, 3.4, height).toVar();
    const relief = smoothstep(-3.4, 3.4, height).toVar();
    const towardsMoon = max(0, dot(ray, moonwards)).pow(3).toVar();
    const thin = tall.mul(smoothstep(0.05, 0.75, oneMinus(facing))).mul(smoothstep(0.86, 0.42, stretch));
    const glow = this.main.mul(thin.mul(towardsMoon.mul(0.8).add(0.3)).mul(this.moonlight).add(thin.mul(this.flash).mul(1.1)));

    const rise = ridge.giant.div(GIANT_HEIGHT).toVar();
    const crest = rise.pow(2.1).toVar();
    const veins = planeNoise(vec2(rest.x.mul(0.55), rest.y.mul(0.16).add(this.time.mul(0.9))).add(60))
      .mul(0.5).add(planeNoise(vec2(rest.x.mul(1.7), rest.y.mul(0.42).add(this.time.mul(2.2))).add(160)).mul(0.3))
      .add(mix(planeNoise(vec2(rest.x.mul(5.1), rest.y.mul(0.9).add(this.time.mul(3.4))).add(260)), float(0.5), max(this.soft, smoothstep(0.05, 0.16, footprint))).mul(0.2)).toVar();
    const lens = mix(this.main, this.hot, smoothstep(0.72, 1.02, rise)).mul(crest).mul(smoothstep(0.2, 0.8, veins).mul(1.25).add(0.2)).mul(this.giant.z).toVar();

    // Foam where the water is squeezed together, torn into streaks by the wind.
    const lace = (point: Vector2) => square(oneMinus(abs(planeNoise(point).mul(2).sub(1))));
    const web = planeNoise(rest.mul(vec2(1.9, 0.75)).add(vec2(this.time.mul(0.4), 0))).toVar();
    const curl = rest.add(vec2(web, planeNoise(rest.mul(1.4).add(77))).mul(1.1)).toVar();
    // Each size of foam gives way to its mean before it is finer than the picture can show.
    const coarse = mix(lace(curl.mul(vec2(2.1, 1.1)).add(330)), web.mul(0.7), max(this.soft.mul(0.6), smoothstep(0.14, 0.42, footprint)));
    const fine = mix(lace(curl.mul(vec2(6.7, 3.6)).add(530)), float(0.33), max(this.soft, smoothstep(0.04, 0.14, footprint)));
    const threads = coarse.mul(0.6).add(fine.mul(0.55)).toVar();
    const squeezed = smoothstep(0.62, 0.3, stretch).mul(smoothstep(0.4, 2.6, height)).add(smoothstep(0.75, 1, rise).mul(0.6))
      .add(ridge.kicks.div(KICK_HEIGHT).pow(3).mul(0.6)).add(relief.mul(relief).mul(0.3)).add(0.22).toVar();
    const foam = square(threads).mul(smoothstep(oneMinus(squeezed.min(1)), oneMinus(squeezed.min(1)).add(0.55), web.mul(0.6).add(threads.mul(0.4))))
      .mul(oneMinus(smoothstep(0.4, 1.6, footprint)).mul(0.75).add(0.25)).mul(1.15).mul(oneMinus(this.soft.mul(0.5))).toVar();
    const lit = this.moonlight.mul(towardsMoon.mul(0.7).add(0.42)).add(this.flash.mul(0.7)).add(this.giant.z.mul(rise).mul(0.25));
    // The crest of a kick wave is a band of light that runs at the camera.
    const push = ridge.kicks.div(KICK_HEIGHT).toVar();
    const kicked = push.pow(3).mul(threads.mul(1.5).add(0.3)).add(push.pow(9).mul(1.3)).mul(oneMinus(this.soft.mul(0.6)));

    // Light that comes back out of the water keeps the near swell readable.
    const upwelling = mix(this.deep, this.main, 0.45).mul(relief.mul(relief).mul(0.27).add(0.19)).mul(web.mul(0.7).add(0.5)).mul(this.flash.mul(1.5).add(1));
    const body = upwelling.add(reflected).add(mix(this.main, this.hot, 0.5).mul(path)).add(ceiling(glow, 1.1)).add(ceiling(lens.mul(1.7), 2.1)).add(mix(this.main, this.hot, 0.6).mul(foam.mul(lit)))
      .add(mix(this.main, this.hot, 0.45).mul(kicked)).add(this.hot.mul(spark.mul(4)));
    const haze = oneMinus(exp(distance.mul(-0.0062))).mul(oneMinus(rise.mul(0.75)));
    return vec4(mix(ceiling(body, 1.05), this.horizon(ray), haze), this.fade);
  }

  /** Drops torn off the crests. Each flies its own short arc and starts again somewhere else. */
  private spray(): THREE.Mesh {
    const geometry = new THREE.InstancedBufferGeometry();
    const quad = new THREE.PlaneGeometry(1, 1);
    geometry.index = quad.index;
    geometry.setAttribute('position', quad.getAttribute('position'));
    geometry.instanceCount = DROPS;
    const seeds = new Float32Array(DROPS * 4);
    for (let i = 0; i < DROPS; i++) {
      // Additive recurrences with irrational steps fill the area evenly, without a random generator.
      for (const [k, step] of [0.8191725134, 0.6710436067, 0.5497004779, 0.4503].entries()) seeds[i * 4 + k] = (0.5 + i * step) % 1;
    }
    geometry.setAttribute('seed', new THREE.InstancedBufferAttribute(seeds, 4));
    const material = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, fog: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, forceSinglePass: true });
    material.name = 'TEMPEST spray';
    const strengthOut = varyingProperty('float', 'tempestSpray');
    const local = varyingProperty('vec2', 'tempestCorner');
    material.vertexNode = Fn(() => {
      const seed = attribute<'vec4'>('seed', 'vec4');
      const clock = this.time.mul(seed.w.mul(0.35).add(0.75)).add(seed.z.mul(17)).toVar();
      const age = fract(clock).toVar();
      const spot = hash2(vec2(floor(clock).add(seed.x.mul(97)), seed.y.mul(389))).toVar();
      const distance = spot.y.mul(spot.y).mul(80).add(11).toVar();
      const rest = cameraPosition.xz.add(vec2(spot.x.mul(2).sub(1).mul(distance.add(4)).mul(0.95), distance.negate())).toVar();
      const base = this.surface(rest).toVar();
      const ridge = this.ridges(rest);
      const strength = smoothstep(1.9, 3.8, base.y.sub(ridge.giant)).mul(0.55).add(smoothstep(0.55, 0.95, ridge.giant.div(GIANT_HEIGHT)).mul(1.5))
        .add(ridge.kicks.div(KICK_HEIGHT).mul(0.45)).toVar();
      const jump = seed.x.mul(seed.x).mul(2.4).add(0.35);
      const flight = base.add(vec3(age.mul(seed.y.mul(3).add(1.8)), jump.mul(age).sub(square(age).mul(1.7)).mul(1.35).add(0.05), age.mul(3))).toVar();
      const view = cameraViewMatrix.mul(vec4(flight, 1)).toVar();
      const size = seed.z.mul(seed.z).mul(0.05).add(0.012).max(view.z.negate().mul(this.soft.mul(0.0016).add(0.0011)));
      // Stretched along the wind.
      const corner = positionGeometry.xy.mul(vec2(size.mul(2.3), size));
      const turned = vec2(corner.x.mul(0.94).sub(corner.y.mul(0.34)), corner.x.mul(0.34).add(corner.y.mul(0.94)));
      strengthOut.assign(strength.mul(sin(age.mul(Math.PI))).mul(smoothstep(4, 9, view.z.negate())).mul(exp(view.z.mul(0.017))));
      local.assign(positionGeometry.xy.mul(2));
      return cameraProjectionMatrix.mul(vec4(view.xy.add(turned), view.z, 1));
    })();
    const light = this.moonlight.mul(0.34).add(this.flash.mul(0.8)).add(this.giant.z.mul(0.8));
    const shape = max(0, oneMinus(dot(local, local)));
    material.fragmentNode = vec4(mix(this.main, this.hot, 0.7).mul(square(shape)).mul(strengthOut).mul(light), this.fade);
    const mesh = new THREE.Mesh(geometry, material);
    mesh.frustumCulled = false;
    mesh.renderOrder = 12;
    return mesh;
  }

  update(frame: VizFrame, time: number, colors: SceneColors, fade: number): void {
    const hit = this.reaction;
    hit.update(frame, time);
    const elapsed = time - this.lastTime;
    const away = elapsed < 0 || elapsed > 0.105;
    this.lastTime = time;
    level(this.main.value.copy(colors.main), 0.4);
    level(this.hot.value.copy(colors.hot), 0.68);
    this.deep.value.copy(colors.deep);
    level(companion(this.side.value, colors.main), 0.4);
    this.fade.value = fade;
    this.time.value = time;
    this.swell.value = 0.82 + 0.2 * frame.intensity + 0.22 * frame.bass;
    for (const [i, wave] of SWELL.entries()) this.phases[i].value = (time * wave.frequency) % (2 * Math.PI);
    this.glitter.value = (0.35 + 2.2 * frame.high) * (1 - 0.8 * frame.drop);

    for (let i = 0; i < KICKS; i++) this.kickAges[i] = away ? 99 : Math.min(99, this.kickAges[i] + elapsed);
    if (hit.kickCount !== this.lastKick) {
      this.lastKick = hit.kickCount;
      this.kickAges[hit.kickCount % KICKS] = hit.kickAge;
    }
    for (let i = 0; i < KICKS; i++) {
      const way = Math.min(1, this.kickAges[i] / KICK_SECONDS);
      this.kickPlace.value.setComponent(i, KICK_START * Math.pow(1 - way, 1.2) + 3);
      this.kickHeight.value.setComponent(i, KICK_HEIGHT * ease(0, 0.07, way) * (1 - ease(0.72, 1, way)) * (0.55 + 0.45 * frame.intensity));
    }

    this.flashAge = away ? 99 : Math.min(99, this.flashAge + elapsed);
    const strokes = hit.snareCount + hit.dropCount;
    if (strokes !== this.lastStroke) {
      this.lastStroke = strokes;
      if (this.flashAge >= FLASH_GAP) {
        this.flashAge = Math.min(hit.snareAge, hit.dropAge);
        this.stroke.value = strokes % 64;
        const place = (strokes * 0.618) % 1;
        this.bolt.value.set(-0.52 + 1.04 * place, 0.17 + 0.17 * ((strokes * 0.3719) % 1), -1).normalize();
      }
    }
    // One stroke that dies away with a weak after-glow, not a second flash.
    const flash = this.flashAge;
    const stroke = ease(0, 0.018, flash) * (0.8 * Math.exp(-flash / 0.085) + 0.32 * Math.exp(-flash / 0.33));
    this.flash.value = stroke * (0.75 + 0.5 * frame.intensity);

    const drop = hit.dropAge;
    this.soft.value = 1 - ease(SOFT_SECONDS * 0.6, SOFT_SECONDS, drop);
    const way = Math.min(1, drop / GIANT_SECONDS);
    const height = ease(0, 0.16, way) * (1 - ease(0.62, 0.98, way));
    this.giant.value.set(24 + 36 * Math.pow(1 - way, 1.6), GIANT_HEIGHT * height, 0.95 * ease(0, 0.09, way) * (1 - ease(0.6, 0.95, way)));
    this.moonlight.value = 1.4 + 0.2 * frame.intensity + 0.2 * frame.sub;

    // The eye rides the long swell, but not the chop.
    let ride = 0;
    for (const [i, wave] of SWELL.entries()) if (i < 3) ride += Math.cos(-this.phases[i].value) * wave.height;
    this.lift = ride * this.swell.value * 0.62 + 1.4 * height;
  }

  cameraPose(_frame: VizFrame, time: number, out: CameraPose): void {
    const drift = 1.4 * Math.sin(time * 0.19);
    // The camera stays over the origin, so that the phases above are those of the water below it.
    out.position.set(drift, EYE + this.lift, 0);
    const giant = this.giant.value.y / GIANT_HEIGHT;
    out.target.set(drift + 1.7 * Math.sin(time * 0.13), EYE + this.lift * 0.75 + 0.55 + 2.6 * giant, -30);
    out.roll = 0.035 * Math.sin(time * 0.41) + 0.02 * Math.sin(time * 0.77);
    out.fov = FOV + 6 * giant;
  }
}
