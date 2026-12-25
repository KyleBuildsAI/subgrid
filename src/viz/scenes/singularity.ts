import * as THREE from 'three/webgpu';
import {
  abs, atan, Break, cameraPosition, cross, dot, exp, float, floor, fract, fwidth, If, length, Loop, max, min, mix,
  normalize, oneMinus, sign, smoothstep, sqrt, uniform, vec2, vec3, vec4,
} from 'three/tsl';
import type { VizFrame } from '../frame';
import { smoothstep as ease, type CameraPose, type SceneColors, type VizScene } from '../scene-types';
import { Reaction } from './reaction';
import { ceiling, companion, exp3, hash2, type Scalar, screenPlate, screenRay, type Vector, wrapNoise } from './screen';

// Lengths are in Schwarzschild radii: the horizon is at 1, the photon sphere at 1.5.
const INNER = 2.35; // Inner edge of the gas. A little inside the last stable orbit, for a larger subject.
const OUTER = 9.6; // The gas has faded out here.
const BOUND = 11; // Light is only bent inside this sphere. Outside, the bending is below a pixel or two.
const CRITICAL = 2.598; // Impact parameter of the light that circles the hole for ever.
const STEPS = 46; // Rays that pass the hole need about 30, only those that circle it need all.
const STRIDE = 0.17; // Step length as a fraction of the distance to the hole.
const DISTANCE = 17.5;
const CLOSER = 4.6; // How far a drop pulls the camera in.
const FOV = 41;
const LEAN = -0.3; // Radians. The disc crosses the picture on a diagonal.
const SPIN = 1.75; // Radians per second at the inner edge. Kepler's law slows the rest down.
const SHEAR_SECONDS = 9; // The gas is wound up for this long before a fresh layer has taken over.
const GAS_LIGHT = 1.02; // Linear radiance of the hottest gas at rest.
const HAZE_HEIGHT = 0.34; // Scale height of the glow above and below the disc.
const JET_SPEED = 34; // Radii per second.
const RINGS = 3; // Kick rings on their way inward at the same time.
const RING_SECONDS = 1.15; // From the rim to the inner edge.
const TAU = Math.PI * 2;

function square(x: Scalar): Scalar {
  return x.mul(x);
}

/** Integral of exp(-|y| / h) along a line whose height runs from a to b, per unit of length. */
function hazeAlong(a: Scalar, b: Scalar, height: Scalar): Scalar {
  const primitive = (y: Scalar) => sign(y).mul(oneMinus(exp(abs(y).div(height).negate())));
  const rise = b.sub(a).toVar();
  const safe = mix(sign(rise).mul(0.002).add(0.00001), rise, smoothstep(0.001, 0.002, abs(rise)));
  return abs(primitive(b).sub(primitive(a)).mul(height).div(safe)).min(1);
}

/** A black hole with a thin disc of gas. Every pixel follows its light back round the hole. */
export class SingularityScene implements VizScene {
  readonly name = 'SINGULARITY';
  readonly group = new THREE.Group();
  readonly fogNear = 20;
  readonly fogFar = 60;
  private readonly reaction = new Reaction();
  private readonly main = uniform(new THREE.Color());
  private readonly hot = uniform(new THREE.Color());
  private readonly side = uniform(new THREE.Color());
  private readonly deep = uniform(new THREE.Color());
  private readonly fade = uniform(1);
  /** Age and seed of the two gas layers, and the weight of the second. */
  private readonly layers = uniform(new THREE.Vector4());
  private readonly blend = uniform(0);
  private readonly heat = uniform(1);
  private readonly thickness = uniform(HAZE_HEIGHT);
  private readonly glitter = uniform(0);
  private readonly twinkle = uniform(0);
  /** Radii of the kick rings, and their light. */
  private readonly ringRadius = uniform(new THREE.Vector3());
  private readonly ringLight = uniform(new THREE.Vector3());
  private readonly ringAges = new Array<number>(RINGS).fill(99);
  /** Angle, reach and light of the snare flare. */
  private readonly flare = uniform(new THREE.Vector3());
  /** Reach and light of the jets, and the phase of the knots in them. */
  private readonly jet = uniform(new THREE.Vector3());
  private readonly starlight = uniform(1.5);
  private lastKick = 0;
  private lastTime = -Infinity;
  private pull = 0;

  constructor() {
    this.group.add(screenPlate('SINGULARITY', () => this.picture(), 10));
  }

  /** Streaks of one layer of gas. The angle is measured in turns, so the noise closes on itself. */
  private streaks(radius: Scalar, turn: Scalar, age: Scalar, seed: Scalar, detail: Scalar): Scalar {
    const wound = turn.sub(age.mul(SPIN / TAU).mul(radius.div(INNER).pow(-1.5))).toVar();
    const broad = wrapNoise(vec2(wound.mul(7), radius.mul(1.7).add(seed)), float(7));
    const streak = wrapNoise(vec2(wound.mul(17), radius.mul(5.3).add(seed)), float(17));
    const fine = wrapNoise(vec2(wound.mul(31), radius.mul(15).add(seed)), float(31));
    return broad.mul(0.5).add(streak.mul(0.32)).add(mix(0.5, fine, detail).mul(0.18));
  }

  /** Colour (rgb) and cover (a) of the disc where a ray that runs along `ray` meets it. */
  private gas(hit: Vector, ray: Vector, pixel: Scalar) {
    const radius = length(hit.xz).toVar();
    const turn = atan(hit.z, hit.x).div(TAU).add(0.5).toVar();
    const footprint = pixel.div(abs(ray.y).add(0.03)).toVar();
    const detail = oneMinus(smoothstep(0.02, 0.09, footprint));
    const first = this.streaks(radius, turn, this.layers.x, this.layers.y, detail);
    const second = this.streaks(radius, turn, this.layers.z, this.layers.w, detail);
    // Blending two noises flattens them. Stretch the contrast back by the lost variance.
    const lost = sqrt(square(this.blend).add(square(oneMinus(this.blend))));
    const noise = mix(first, second, this.blend).sub(0.5).div(lost).add(0.5).toVar();
    const inner = smoothstep(INNER, INNER + 0.42, radius);
    const outer = oneMinus(smoothstep(5.4, OUTER, radius));
    const bands = smoothstep(0.27, 0.76, noise).toVar();
    const cover = inner.mul(outer).mul(bands.mul(0.75).add(outer.mul(0.25))).toVar();
    const heat = float(INNER + 0.3).div(radius).pow(1.12).toVar();

    // Gas that comes towards the eye is brighter and hotter, gas that leaves is dim.
    const tangent = vec3(hit.z.negate(), 0, hit.x).div(radius);
    const speed = sqrt(float(0.5).div(radius.sub(1)));
    const towards = dot(tangent, ray).mul(speed);
    const beam = float(0.92).div(towards.add(1)).pow(2.6).clamp(0.17, 2.5).toVar();

    const ringOffsets = vec3(radius).sub(this.ringRadius).toVar();
    const rings = dot(exp3(ringOffsets.mul(ringOffsets).mul(-19)), this.ringLight).toVar();
    const apart = fract(turn.sub(this.flare.x).add(0.5)).sub(0.5);
    const arc = exp(square(apart).mul(-190)).mul(exp(square(radius.sub(this.flare.y)).mul(-0.55))).mul(this.flare.z).toVar();

    // Sparks sit in cells that ride with the gas of the first layer, and fade with it before it starts over.
    const ride = turn.sub(this.layers.x.mul(SPIN / TAU).mul(floor(radius.mul(4)).add(0.5).div(4 * INNER).pow(-1.5)));
    const place = vec2(ride.mul(110), radius.mul(4)).toVar();
    const lattice = floor(place);
    const spark = hash2(vec2(lattice.x.sub(floor(lattice.x.div(110)).mul(110)), lattice.y.add(this.layers.y)));
    const offset = fract(place).sub(0.5);
    const glint = exp(dot(offset, offset).mul(-26)).mul(smoothstep(0.9, 0.99, spark.x))
      .mul(smoothstep(0.35, 0.9, fract(spark.y.add(this.twinkle)))).mul(this.glitter).mul(oneMinus(this.blend)).mul(detail);

    const temperature = heat.mul(beam.mul(0.55).add(0.45)).mul(this.heat).toVar();
    const tint = mix(mix(this.side, this.main, smoothstep(0.16, 0.52, temperature)), this.hot, smoothstep(0.62, 1.7, temperature));
    const light = heat.mul(beam).mul(bands.mul(bands).mul(0.96).add(0.05)).mul(this.heat).mul(GAS_LIGHT);
    const extra = this.hot.mul(rings.mul(noise.mul(0.9).add(0.25)).add(arc.mul(noise.add(0.3))).add(glint.mul(2.4)))
      .mul(beam.mul(0.6).add(0.4));
    const sum = tint.mul(light).add(extra).toVar();
    // A soft ceiling, so that the approaching side keeps its streaks instead of burning out.
    return vec4(ceiling(sum, 0.62), cover);
  }

  /** Point lights on a lattice round the eye, their images stretched by the bent light. */
  private stars(direction: Vector, spread: Scalar, scale: number, threshold: number): Scalar {
    const point = direction.mul(scale);
    const cell = floor(point).toVar();
    const random = hash2(cell.xy.add(cell.z.mul(vec2(37, 17)))).toVar();
    const jitter = hash2(cell.yz.add(cell.x.mul(vec2(13, 29))).add(71));
    const star = cell.add(vec3(jitter, random.y).mul(0.5).add(0.25));
    const offset = normalize(star).sub(direction);
    const size = max(spread.mul(0.8), 0.0011).toVar();
    const flux = min(1, square(float(0.0011).div(size)).mul(2.2));
    return exp(dot(offset, offset).div(square(size)).negate()).mul(smoothstep(threshold, 1, random.x)).mul(flux);
  }

  private picture() {
    const across = screenRay();
    const ray = normalize(across).toVar();
    const pixel = length(fwidth(across)).mul(0.7).toVar();
    const middle = dot(cameraPosition, ray).negate().toVar();
    const closest = cameraPosition.add(ray.mul(middle)).toVar();
    const impact = length(closest).toVar();
    const place = vec3(cameraPosition).toVar();
    const velocity = vec3(ray).toVar();
    const light = vec3(0).toVar();
    const clear = float(1).toVar();
    const swallowed = float(0).toVar();
    const images = float(0).toVar();

    If(impact.lessThan(BOUND), () => {
      place.assign(closest.sub(ray.mul(sqrt(max(0, float(BOUND * BOUND).sub(square(impact)))))));
      const spin = cross(place, velocity).toVar();
      const bend = dot(spin, spin).mul(-1.5).toVar();
      const reach = max(0.001, dot(place, place)).toVar();
      Loop(STEPS, () => {
        const radius = sqrt(reach).toVar();
        const step = radius.mul(STRIDE).toVar();
        // Kick, drift, kick keeps the orbit round the photon sphere stable at this step length.
        const pull = bend.div(reach.mul(reach).mul(radius));
        const half = velocity.add(place.mul(pull.mul(step).mul(0.5))).toVar();
        const next = place.add(half.mul(step)).toVar();
        const after = max(0.05, dot(next, next)).toVar();
        const nextPull = bend.div(after.mul(after).mul(sqrt(after)));
        velocity.assign(half.add(next.mul(nextPull.mul(step).mul(0.5))));

        const level = min(radius, sqrt(after));
        const body = smoothstep(INNER - 0.5, INNER + 0.6, level).mul(oneMinus(smoothstep(3.2, 8.6, level)));
        const glow = hazeAlong(place.y, next.y, this.thickness).mul(step).mul(body).mul(float(INNER).div(level).pow(2));
        light.addAssign(mix(this.main, this.side, 0.35).mul(glow.mul(0.16).mul(this.heat)).mul(clear));

        // The first two images of the disc. All later ones are thinner than a pixel and
        // are drawn as one ring below.
        If(place.y.mul(next.y).lessThan(0).and(images.lessThan(2)), () => {
          images.addAssign(1);
          const hit = mix(place, next, place.y.div(place.y.sub(next.y))).toVar();
          const flat = dot(hit.xz, hit.xz);
          If(flat.greaterThan(INNER * INNER).and(flat.lessThan(OUTER * OUTER)), () => {
            const gas = this.gas(hit, normalize(half), pixel.mul(DISTANCE)).toVar();
            light.addAssign(gas.rgb.mul(gas.a).mul(clear));
            clear.mulAssign(oneMinus(gas.a.mul(0.86)));
          });
        });
        place.assign(next);
        reach.assign(after);
        If(after.lessThan(1), () => {
          swallowed.assign(1);
          Break();
        });
        If(after.greaterThan(BOUND * BOUND).and(dot(next, velocity).greaterThan(0)), () => { Break(); });
      });
    });

    // The thin ring of light that went round the hole. Drawn from the impact parameter, it stays
    // a clean line at every size, where single rays would sparkle.
    const width = pixel.mul(DISTANCE).mul(0.9).max(0.022);
    const photon = exp(square(impact.sub(CRITICAL + 0.045).div(width)).negate()).mul(float(0.022).div(width).min(1).mul(0.5).add(0.5));
    const sideways = dot(normalize(cross(vec3(0, 1, 0), cameraPosition)), closest).div(CRITICAL);
    light.addAssign(mix(this.main, this.hot, 0.75).mul(photon).mul(sideways.mul(-0.42).add(0.62)).mul(clear).mul(this.heat));

    const away = normalize(velocity).toVar();
    const spread = length(fwidth(away)).toVar();
    const sky = oneMinus(swallowed).mul(smoothstep(CRITICAL, CRITICAL + 0.35, impact)).mul(clear).toVar();
    const points = this.stars(away, spread, 34, 0.86).add(this.stars(away, spread, 71, 0.9).mul(0.55));
    const drift = away.mul(2.1).toVar();
    const cloud = wrapNoise(drift.xy.add(drift.z.mul(1.3)).add(20), float(512))
      .mul(wrapNoise(drift.zy.mul(2.3).add(drift.x).add(50), float(512))).toVar();
    const nebula = mix(this.deep, this.side, 0.25).mul(square(cloud).mul(0.32));
    light.addAssign(mix(this.hot, vec3(1), 0.4).mul(points.mul(this.starlight)).add(nebula).mul(sky));

    // Both jets, from the nearest approach of the straight ray to the axis of the hole.
    const flat = max(0.0001, oneMinus(square(ray.y)));
    const near = ray.y.mul(cameraPosition.y).sub(dot(cameraPosition, ray)).div(flat);
    const height = cameraPosition.y.add(ray.y.mul(near)).toVar();
    const rise = abs(height).toVar();
    const miss = length(cameraPosition.xz.add(ray.xz.mul(near)));
    const beam = rise.mul(0.03).add(0.045).toVar();
    const knots = wrapNoise(vec2(rise.mul(2.2).sub(this.jet.z), sign(height).mul(9)), float(4096)).toVar();
    const core = exp(square(miss.div(beam)).negate()).mul(knots.mul(0.75).add(0.5));
    const sheath = exp(miss.div(beam.mul(4)).negate()).mul(0.16);
    const reach = smoothstep(0.95, 4.2, rise).mul(oneMinus(smoothstep(this.jet.x.mul(0.72), this.jet.x, rise)))
      .mul(exp(rise.mul(-0.085)));
    // The lower jet starts behind the near half of the disc.
    const front = mix(clear, 1, smoothstep(-0.2, 0.2, height.mul(sign(cameraPosition.y))));
    light.addAssign(mix(this.main, this.hot, core.min(1)).mul(core.add(sheath)).mul(reach).mul(this.jet.y).mul(front));
    return vec4(light, this.fade);
  }

  update(frame: VizFrame, time: number, colors: SceneColors, fade: number): void {
    const hit = this.reaction;
    hit.update(frame, time);
    this.main.value.copy(colors.main);
    this.hot.value.copy(colors.hot);
    this.deep.value.copy(colors.deep);
    companion(this.side.value, colors.main);
    this.fade.value = fade;

    // Two layers take turns: each is wound up by the rotation only while the other one shows.
    const cycle = time / SHEAR_SECONDS;
    const phase = cycle - Math.floor(cycle);
    const other = (phase + 0.5) % 1;
    this.layers.value.set(
      (phase - 0.5) * SHEAR_SECONDS, (Math.floor(cycle) % 61) * 23,
      (other - 0.5) * SHEAR_SECONDS, (Math.floor(cycle + 0.5) % 61) * 23 + 11,
    );
    this.blend.value = ease(0.15, 0.85, Math.abs(phase * 2 - 1));

    const drop = Math.exp(-hit.dropAge / 0.7);
    this.heat.value = 0.62 + 0.42 * frame.bass + 0.22 * frame.intensity + 0.16 * drop;
    this.thickness.value = HAZE_HEIGHT * (0.55 + 1.5 * frame.bass + 0.8 * drop);
    this.glitter.value = frame.high * (0.4 + 0.9 * frame.intensity);
    this.twinkle.value = time * 1.9;

    const elapsed = time - this.lastTime;
    const away = elapsed < 0 || elapsed > 0.105;
    for (let i = 0; i < RINGS; i++) this.ringAges[i] = away ? 99 : Math.min(99, this.ringAges[i] + elapsed);
    this.lastTime = time;
    if (hit.kickCount !== this.lastKick) {
      this.lastKick = hit.kickCount;
      this.ringAges[hit.kickCount % RINGS] = hit.kickAge;
    }
    const radii = this.ringRadius.value;
    const lights = this.ringLight.value;
    for (let i = 0; i < RINGS; i++) {
      const travel = this.ringAges[i] / RING_SECONDS;
      radii.setComponent(i, 8.4 - (8.4 - INNER) * Math.pow(Math.min(1, travel), 0.8));
      lights.setComponent(i, ease(0, 0.04, travel) * (1 - ease(0.8, 1, travel)) * (0.3 + 0.62 * frame.intensity));
    }

    const strike = hit.snareAge;
    this.flare.value.set(
      ((hit.snareCount * 0.382) % 1) + strike * 0.09,
      3.6 + (hit.snareCount % 3) * 0.7 + strike * 3,
      ease(0, 0.02, strike) * Math.exp(-strike / 0.17) * 1.9,
    );
    const jet = hit.dropAge;
    this.jet.value.set(Math.min(60, 1 + jet * JET_SPEED), ease(0, 0.05, jet) * (1 - ease(1.3, 2.5, jet)) * 1.25, (time * 21) % 4096);
    // The colour shift of a drop pulls sharp points apart into red, green and blue. Dim them for it.
    this.starlight.value = 1.5 - 1.1 * frame.drop;
    this.pull = ease(0, 0.55, jet) * (1 - ease(1.5, 3.1, jet));
  }

  cameraPose(_frame: VizFrame, time: number, out: CameraPose): void {
    const yaw = time * 0.055 + 0.6;
    const pitch = 0.185 + 0.07 * Math.sin(time * 0.17) + 0.05 * this.pull;
    const distance = DISTANCE + 0.7 * Math.sin(time * 0.23) - CLOSER * this.pull;
    out.position.set(Math.cos(yaw) * Math.cos(pitch), Math.sin(pitch), Math.sin(yaw) * Math.cos(pitch)).multiplyScalar(distance);
    out.target.set(0, 0, 0);
    out.roll = LEAN + 0.06 * Math.sin(time * 0.13);
    out.fov = FOV;
  }
}
