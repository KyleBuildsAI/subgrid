import { abs, cameraPosition, cos, dot, exp, float, max, mix, normalFlat, normalView, normalWorld, oneMinus,
  positionViewDirection, positionWorld, pow, reflect, refract, sin, smoothstep, uv, vec3 } from 'three/tsl';

/** Analytic studio panels. The highlight and transmitted rays use the same
 * emitters so their motion stays coupled as a pendant swings. */
function panels(ray: ReturnType<typeof normalRay>) {
  const strip = exp(abs(ray.x.sub(0.29).add(ray.y.mul(0.36))).mul(-23));
  const lamp = smoothstep(0.71, 0.98, dot(ray, vec3(-0.48, 0.57, 0.66)));
  const rim = exp(abs(ray.y.add(0.37).sub(ray.z.mul(0.23))).mul(-38));
  const slots = pow(abs(sin(ray.y.mul(16).add(ray.x.mul(8)))), 17);
  return float(0.046).add(lamp.mul(1.19)).add(strip.mul(1.87)).add(rim.mul(1.46)).add(slots.mul(0.22));
}

function normalRay() {
  return reflect(positionViewDirection.negate(), normalFlat);
}

/** A faceted front surface with a rounder back. Approximate its second
 * reflection at three optical indices rather than tinting the entire object. */
export function cutGlass() {
  const incoming = positionViewDirection.negate();
  const face = normalFlat;
  const back = normalView.mul(1.43).sub(face.mul(0.43)).normalize();
  const sample = (eta: number) => {
    const inside = refract(incoming, face, float(eta));
    return panels(reflect(inside, back));
  };
  const dispersion = vec3(sample(0.664), sample(0.653), sample(0.636));
  const lobe = pow(oneMinus(abs(dot(incoming, face)).clamp(0, 1)), 3.2);
  const reflection = panels(normalRay());
  return dispersion.mul(vec3(0.76, 0.89, 1)).add(reflection.mul(lobe.add(0.14)))
    .add(vec3(0.84, 0.93, 1).mul(lobe.mul(0.61)));
}

/** World-space wall lights, ceiling panels and little pools of bounce.
 * A moving flat tile reflects just one direction, never a painted-on glint. */
export function mirrors() {
  const ray = reflect(positionWorld.sub(cameraPosition).normalize(), normalWorld);
  const wall = pow(abs(sin(ray.x.mul(21).add(ray.z.mul(28)))), 11);
  const horizon = exp(abs(ray.y.add(0.15)).mul(-11));
  const sky = pow(max(dot(ray, vec3(-0.29, 0.78, 0.55)), 0), 32);
  const bank = exp(abs(ray.y.sub(0.5).add(ray.z.mul(0.13))).mul(-29));
  const line = exp(abs(ray.y.add(0.68)).mul(-42));
  const border = max(abs(uv().x.sub(0.5)), abs(uv().y.sub(0.5)));
  const edge = smoothstep(0.425, 0.488, border);
  return vec3(0.034, 0.058, 0.093)
    .add(vec3(0.46, 0.86, 1).mul(wall.mul(horizon.mul(1.68).add(0.17))))
    .add(vec3(1, 0.86, 0.61).mul(bank.mul(1.73).add(line.mul(1.05))))
    .add(sky.mul(4.27)).add(edge.mul(0.21));
}

/** Film colour follows grazing angle, with a cool and a warm reflected strip.
 * Symmetric thickness across the web keeps a twisting strip continuous. */
export function foil(creases: boolean) {
  const n = creases ? normalFlat : normalView;
  const eye = positionViewDirection;
  const f = oneMinus(abs(dot(n, eye)).clamp(0, 1));
  const thickness = f.mul(8.6).add(abs(uv().y.sub(0.5)).mul(2.04));
  const spectral = vec3(cos(thickness), cos(thickness.add(1.82)), cos(thickness.add(3.48))).mul(0.37).add(0.62);
  const ray = reflect(eye.negate(), n);
  const panels = exp(abs(ray.x.add(ray.y.mul(0.43)).sub(0.27)).mul(-14));
  const key = smoothstep(-0.42, 0.94, ray.y);
  const rim = exp(abs(ray.z.add(0.31)).mul(-27));
  return mix(spectral, vec3(0.88, 0.94, 1), key.mul(0.53))
    .mul(key.mul(0.61).add(0.24).add(f.mul(0.62)))
    .add(panels.mul(1.61)).add(rim.mul(0.93));
}
