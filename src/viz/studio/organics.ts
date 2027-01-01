import { abs, cos, dot, exp, max, mix, normalView, normalWorld, oneMinus, positionViewDirection, pow,
  reflect, sin, smoothstep, texture, uv, vec2, vec3 } from 'three/tsl';
import { field } from './worlds';

const TAU = 2 * Math.PI;

function rim() {
  return oneMinus(abs(dot(normalView, positionViewDirection)).clamp(0, 1));
}

/** A waxy shell with broad transmitted light and a much narrower wet reflection. */
export function nacre() {
  const edge = pow(rim(), 1.78);
  const key = dot(normalView, vec3(-0.51, 0.75, 0.42)).mul(0.5).add(0.5);
  const r = reflect(positionViewDirection.negate(), normalView);
  const strip = exp(abs(r.y.add(r.x.mul(0.4)).sub(0.42)).mul(-13));
  const fibre = texture(field(), uv().mul(vec2(3, 1))).r;
  const amber = vec3(0.94, 0.66, 0.43).mul(key.mul(key).mul(0.73));
  return vec3(0.2, 0.36, 0.52).mul(fibre.add(0.27)).add(amber)
    .add(vec3(0.42, 0.92, 1).mul(edge.mul(1.27))).add(strip.mul(0.62));
}

/** Light crossing the rib of a leaf or petal. Side veins fork towards the
 * outer edge and narrow away from the midrib. Coordinates travel with the mesh. */
export function veins(leaf: boolean) {
  const s = leaf ? uv().y : uv().x;
  const across = abs(leaf ? cos(uv().x.mul(TAU)) : uv().y.mul(2).sub(1));
  const rib = exp(across.mul(-46));
  const phase = s.sub(across.mul(across).mul(0.074)).sub(across.mul(0.117));
  const veins = pow(abs(cos(phase.mul(51))), 26).mul(oneMinus(across));
  const filaments = pow(abs(sin(across.mul(42).add(s.mul(5)))), 8);
  const key = dot(normalView, vec3(-0.38, 0.82, 0.42)).mul(0.39).add(0.58);
  const light = pow(rim(), 2.1);
  const cell = texture(field(), uv().mul(vec2(5, 11))).r;
  const tip = smoothstep(0.68, 0.97, s);
  const base = mix(vec3(0.29, 0.56, 0.77), vec3(1, 0.77, 0.54), tip);
  return base.mul(key.add(cell.mul(0.34))).add(rib.mul(0.73)).add(veins.mul(0.36)).add(filaments.mul(0.092))
    .add(vec3(0.83, 0.96, 1).mul(light.mul(0.83))).add(pow(across, 14).mul(0.29));
}

/** A mottled dorsal field, paired shoulder flashes and a row of tiny
 * luminous pores. Parameter u spans the whole animal from tip to tip. */
export function mantle() {
  const a = abs(uv().x.mul(2).sub(1));
  const h = cos(uv().y.mul(TAU));
  const p = vec2(a, h);
  const freckles = texture(field(), p.mul(vec2(9, 3))).r;
  const dust = smoothstep(0.74, 0.91, freckles);
  const shoulders = exp(abs(a.sub(0.227).add(h.mul(0.11))).mul(-26))
    .mul(smoothstep(0.02, 0.53, h)).mul(oneMinus(smoothstep(0.51, 0.96, h)));
  const streak = pow(abs(sin(a.mul(31).add(h.mul(5)))), 9).mul(smoothstep(0.26, 0.77, a));
  const line = exp(abs(h.sub(0.57).add(a.mul(0.23))).mul(-22)).mul(pow(abs(sin(a.mul(79))), 6));
  const hem = smoothstep(0.84, 0.99, abs(h));
  const sky = reflect(positionViewDirection.negate(), normalView);
  const sheen = exp(abs(sky.y.add(sky.x.mul(0.47)).sub(0.61)).mul(-7));
  const blue = vec3(0.23, 0.64, 1).mul(streak.mul(0.18).add(freckles.mul(0.31)).add(0.11));
  return blue.add(vec3(0.71, 0.96, 1).mul(shoulders.mul(1.52).add(line.mul(3.31)).add(hem.mul(1.16))))
    .add(sheen.mul(0.34)).add(dust.mul(0.51)).add(pow(rim(), 2.9).mul(0.65));
}

/** Sunlight refracted at the water surface, projected onto travelling sand. */
export function shoal() {
  const light = texture(field(), uv()).r;
  const sand = texture(field(), uv().mul(vec2(6, 9)).sub(light.mul(0.37))).r;
  const fold = texture(field(), uv().mul(2.13).add(light.mul(0.44))).r;
  const caustic = exp(abs(light.sub(0.46).add(fold.mul(0.32).sub(0.18))).mul(-43));
  const caustic2 = exp(abs(fold.sub(0.46)).mul(-51));
  const key = max(dot(normalWorld, vec3(0.24, 0.47, 0.84)), 0);
  const rays = vec3(0.52, 0.87, 1).mul(caustic.mul(0.71).add(caustic2.mul(0.39)));
  return vec3(0.2, 0.37, 0.53).mul(sand.add(0.46)).add(rays).mul(key.mul(0.96).add(0.21));
}
