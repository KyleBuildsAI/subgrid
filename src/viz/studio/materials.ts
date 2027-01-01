import * as THREE from 'three/webgpu';
import { abs, dot, exp, float, max, mix, normalView, normalWorld, oneMinus, positionGeometry, positionViewDirection, positionWorld, pow, reflect, smoothstep, texture, uv, vec2, vec3 } from 'three/tsl';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';

import { createForm, type Form } from './forms';
import { relief } from './engraving';
import { cutGlass, foil, mirrors } from './optics';
import { field } from './worlds';
import { mantle, nacre, shoal, veins } from './organics';

export type Shape = Form | 'box' | 'panel' | 'sphere' | 'pearl' | 'rock' | 'facet' | 'tube' | 'pike' | 'drum' | 'coin' | 'ring' | 'tyre' | 'quad' | 'triangle' | 'dome';
export type Coating = 'alloy' | 'lit' | 'hull' | 'city' | 'board' | 'ice' | 'stone' | 'lens' | 'prism' | 'mirror' | 'copper' | 'ore' | 'silkMetal' | 'glass' | 'sky' | 'nacre' | 'leaf';
export type SurfaceFinish = 'surface' | 'silk' | 'water' | 'molten' | 'rockface' | 'alpine' | 'salt' | 'foil' | 'paper' | 'mantle' | 'petal' | 'shoal';
export type Finish = Coating | 'glow' | 'shaft' | 'star' | SurfaceFinish;
const sharedShapes = new Map<Shape, THREE.BufferGeometry>();
const sharedMaterials = new Map<Finish, THREE.MeshBasicNodeMaterial>();

/** Unit dimensions, except rings whose radius is one. +Y runs along a tube or spike. */
export function shape(kind: Shape): THREE.BufferGeometry {
  const found = sharedShapes.get(kind);
  if (found) return found;
  let geometry: THREE.BufferGeometry;
  switch (kind) {
    case 'box': geometry = new THREE.BoxGeometry(); break;
    case 'panel': geometry = new RoundedBoxGeometry(1, 1, 1, 1, 0.065); break;
    case 'sphere': geometry = new THREE.SphereGeometry(0.5, 52, 32); break;
    case 'pearl': geometry = new THREE.IcosahedronGeometry(0.5, 1); break;
    case 'rock': {
      geometry = new THREE.IcosahedronGeometry(0.5, 4);
      const p = geometry.getAttribute('position');
      for (let i = 0; i < p.count; i++) {
        const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
        const rim = Math.hypot(x + 0.16, y - 0.19, z - 0.43);
        const basin = -0.26 * Math.exp(-37 * rim * rim) + 0.071 * Math.exp(-360 * (rim - 0.21) ** 2);
        const fold = 0.088 * Math.sin(x * 14 + y * 11) * Math.cos(16 * z - x * 6);
        const ridge = 0.051 * Math.abs(Math.cos(x * 21 + z * 26) * Math.sin(y * 22 - x * 13));
        const d = 0.93 + fold + ridge + basin + 0.14 * Math.sin(y * 9 - z * 5);
        p.setXYZ(i, x * d, y * d, z * d);
      }
      geometry.computeVertexNormals();
      break;
    }
    case 'facet': geometry = new THREE.OctahedronGeometry(0.5); break;
    case 'tube': geometry = new THREE.CylinderGeometry(0.5, 0.5, 1, 6, 1, true); break;
    case 'pike': geometry = new THREE.ConeGeometry(0.5, 1, 6); break;
    case 'drum': geometry = new THREE.CylinderGeometry(0.5, 0.5, 1, 48); break;
    case 'coin': geometry = new THREE.CylinderGeometry(0.5, 0.5, 1, 96); break;
    case 'ring': geometry = new THREE.TorusGeometry(1, 0.009, 6, 96); break;
    case 'tyre': geometry = new THREE.TorusGeometry(1, 0.084, 12, 96); break;
    case 'quad': geometry = new THREE.PlaneGeometry(1, 1); break;
    case 'triangle': geometry = new THREE.TetrahedronGeometry(0.5); break;
    case 'dome': geometry = new THREE.SphereGeometry(0.5, 40, 24); break;
    default: geometry = createForm(kind);
  }
  sharedShapes.set(kind, geometry);
  return geometry;
}

/** A compact studio reflection rig. The key, ceiling strip and horizon move over the
 * actual surface normals. Instance colour is applied in linear light before bloom. */
function alloy() {
  const n = normalView;
  const eye = positionViewDirection;
  const ray = reflect(eye.negate(), n);
  const fresnel = pow(oneMinus(abs(dot(n, eye)).clamp(0, 1)), 3.0);
  const key = max(dot(n, vec3(-0.34, 0.82, 0.46)), 0);
  const sky = smoothstep(-0.13, 0.86, ray.y);
  const strip = exp(abs(ray.y.sub(0.58).add(ray.x.mul(0.13))).mul(-33));
  const floor = exp(abs(ray.y.add(0.38)).mul(-52));
  const streak = exp(abs(ray.x.sub(0.72).add(ray.y.mul(0.24))).mul(-37));
  const soft = float(0.092).add(key.mul(0.41)).add(sky.mul(0.24));
  const back = pow(max(dot(n, vec3(0.54, -0.24, -0.8)), 0), 2);
  const bounce = exp(abs(ray.x.add(0.44).sub(ray.z.mul(0.17))).mul(-7));
  const keyPanel = smoothstep(0.82, 0.98, ray.y.mul(0.76).sub(ray.x.mul(0.52)).add(ray.z.mul(0.36)));
  return vec3(0.83, 0.92, 1).mul(soft).add(fresnel.mul(0.74))
    .add(vec3(0.66, 0.85, 1).mul(strip.mul(1.1).add(back.mul(0.75))))
    .add(vec3(0.32, 0.56, 1).mul(floor.mul(1.24).add(bounce.mul(0.43))))
    .add(vec3(1, 0.89, 0.69).mul(streak.mul(1.35).add(keyPanel.mul(1.17))));
}

export function finish(kind: Finish): THREE.MeshBasicNodeMaterial {
  const found = sharedMaterials.get(kind);
  if (found) return found;
  const material = new THREE.MeshBasicNodeMaterial();
  material.name = 'Stage ' + kind;
  if (kind === 'hull' || kind === 'city' || kind === 'board') {
    // Fixed floor spacing prevents a 40-storey tower stretching the same
    // windows over several floors. Roofs get metal, never lit vertical blinds.
    const coords = kind === 'city' ? vec2(uv().x, positionWorld.y.mul(0.052).add(uv().y.mul(0.19))) : uv();
    const engraving = texture(relief(kind), coords);
    const key = alloy().mul(engraving.g.mul(0.83).add(0.35));
    const lamp = mix(vec3(0.47, 0.85, 1), vec3(1, 0.61, 0.24), engraving.a);
    const boost = kind === 'city' ? 5.6 : kind === 'board' ? 1.65 : 0.68;
    const skin = key.mul(engraving.r).add(lamp.mul(engraving.b.mul(boost)));
    material.colorNode = kind === 'city' ? mix(skin, alloy().mul(0.48), abs(normalWorld.y)) : skin;
  } else if (kind === 'nacre') {
    material.colorNode = nacre();
  } else if (kind === 'leaf') {
    material.colorNode = veins(true);
  } else if (kind === 'mantle' || kind === 'petal' || kind === 'shoal') {
    material.colorNode = kind === 'mantle' ? mantle() : kind === 'petal' ? veins(false) : shoal();
    material.vertexColors = true;
    material.side = THREE.DoubleSide;
  } else if (kind === 'alpine') {
    const relief = texture(field(), uv()).r;
    const cracks = texture(field(), uv().mul(6.32).add(relief.mul(0.26))).r;
    const detail = texture(field(), uv().mul(24).sub(cracks.mul(0.21))).r;
    const slope = normalWorld.y.mul(0.51).add(positionWorld.y.mul(0.056)).add(relief.mul(0.43)).add(detail.mul(0.18));
    const cover = smoothstep(0.89, 1.02, slope);
    const sun = max(dot(normalWorld, vec3(-0.64, 0.68, 0.35)), 0);
    const stone = vec3(0.46, 0.59, 0.81).mul(relief.mul(0.73).add(cracks.mul(0.46)));
    const snow = vec3(0.81, 0.94, 1).mul(cracks.mul(0.36).add(0.95));
    material.colorNode = mix(stone, snow, cover).mul(sun.mul(0.94).add(0.36)).add(detail.mul(0.057));
    material.vertexColors = true;
    material.side = THREE.DoubleSide;
  } else if (kind === 'salt') {
    // A film of salt water sits over the reflected geometry. Subtle texture
    // remains visible at grazing angles without hiding the inverted horizon.
    const salt = texture(field(), uv()).r;
    const grain = texture(field(), uv().mul(9.4).add(salt.mul(0.24))).r;
    const crust = exp(abs(salt.sub(0.44).add(grain.mul(0.16))).mul(-39));
    material.colorNode = vec3(0.7, 0.81, 1).mul(grain.add(0.18)).add(crust.mul(0.68));
    material.opacityNode = grain.mul(0.29).add(crust.mul(0.29)).add(0.15);
    material.depthWrite = false;
    material.vertexColors = true;
    material.transparent = true;
    material.forceSinglePass = true;
    material.side = THREE.DoubleSide;
  } else if (kind === 'ore') {
    // Stone grains and a luminous vein share local coordinates. They turn with
    // the rock, even on triangles that span the old spherical UV seam.
    const p = positionGeometry;
    const a = texture(field(), p.xy.add(p.z.mul(0.67))).r;
    const b = texture(field(), p.xz.mul(3.1).sub(p.y).add(a.mul(0.41))).r;
    const n = texture(field(), p.yz.mul(8.2).add(p.x.mul(4.26)).sub(b.mul(0.22))).r;
    const stratum = abs(p.y.add(p.x.mul(0.34)).add(a.sub(0.5).mul(0.47)).sub(b.mul(0.083)));
    const vein = exp(stratum.mul(-92)).mul(b.add(0.43));
    const rim = smoothstep(0.34, 0.96, normalView.x.negate().add(normalView.y.mul(0.42)));
    const stone = a.mul(0.41).add(b.mul(0.43)).add(n.mul(0.37));
    material.colorNode = vec3(0.46, 0.54, 0.74).mul(stone).mul(rim.add(0.37))
      .add(alloy().mul(n.mul(0.23))).add(vec3(1, 0.56, 0.13).mul(vein.mul(3.11)));
  } else if (kind === 'molten') {
    const coarse = texture(field(), uv()).r;
    const streaks = texture(field(), uv().mul(vec2(7, 1.7)).add(coarse.mul(0.39))).r;
    const pores = texture(field(), uv().mul(17).add(streaks.mul(0.21))).r;
    const heat = coarse.mul(0.44).add(streaks.mul(0.45)).add(pores.mul(0.23));
    const cracks = exp(abs(heat.sub(0.61)).mul(-38));
    const metal = alloy().mul(0.135);
    const glow = vec3(1, 0.86, 0.6).mul(pow(heat.mul(1.63), 3.4).add(cracks.mul(1.43)));
    material.colorNode = metal.add(glow);
    material.vertexColors = true;
    material.side = THREE.DoubleSide;
  } else if (kind === 'stone' || kind === 'ice' || kind === 'rockface') {
    const coarse = texture(field(), uv().mul(vec2(2.5, 1))).r;
    const grain = texture(field(), uv().mul(vec2(8, 5)).add(coarse.mul(0.36))).r;
    const frost = smoothstep(0.24, 0.94, normalView.y.add(grain.mul(0.65)));
    const split = exp(abs(grain.sub(0.55).add(coarse.mul(0.13))).mul(-64));
    const side = max(dot(normalView, vec3(-0.68, 0.58, 0.44)), 0);
    if (kind === 'ice') {
      const interior = vec3(0.12, 0.53, 0.88).mul(grain.add(split.mul(0.45)));
      const snow = vec3(0.53, 0.86, 1).mul(grain.mul(0.8).add(0.43));
      material.colorNode = mix(interior, snow, frost).mul(side.mul(0.66).add(0.44))
        .add(alloy().mul(coarse.mul(0.9).add(0.24))).add(split.mul(0.12));
    } else {
      if (kind === 'rockface') {
        material.vertexColors = true;
        material.side = THREE.DoubleSide;
      }
      const weather = coarse.mul(0.71).add(grain.mul(0.56));
      material.colorNode = vec3(0.72, 0.82, 1).mul(weather).mul(side.add(0.23))
        .add(alloy().mul(grain.mul(0.28))).mul(oneMinus(split.mul(0.51)));
    }
  } else if (kind === 'mirror') {
    material.colorNode = mirrors();
  } else if (kind === 'prism') {
    material.colorNode = cutGlass();
  } else if (kind === 'foil' || kind === 'paper') {
    material.colorNode = foil(kind === 'paper');
    material.vertexColors = true;
    material.side = THREE.DoubleSide;
  } else if (kind === 'lens') {
    // Convex optical coating with separate reflected panels on the front
    // element and the recessed glass behind it.
    const ray = reflect(positionViewDirection.negate(), normalView);
    const rim = oneMinus(abs(dot(normalView, positionViewDirection)).clamp(0, 1));
    const pane = smoothstep(0.91, 0.97, dot(ray, vec3(-0.48, 0.44, 0.76)));
    const reflection = exp(abs(ray.y.add(ray.x.mul(0.36)).add(0.62)).mul(-49));
    const ring = exp(abs(rim.sub(0.23)).mul(-101));
    material.colorNode = vec3(0.15, 0.38, 0.9).mul(rim.mul(1.34).add(0.13))
      .add(vec3(0.74, 0.92, 1).mul(pane.mul(0.75))).add(vec3(1, 0.46, 0.14).mul(reflection.add(ring)));
  } else if (kind === 'copper') {
    const brush = texture(field(), uv().mul(vec2(0.64, 9.2))).r;
    const tarnish = texture(field(), uv().mul(2)).r;
    const copper = mix(vec3(0.81, 0.34, 0.08), vec3(1, 0.72, 0.31), brush);
    const lip = pow(oneMinus(abs(dot(normalView, positionViewDirection)).clamp(0, 1)), 2.1);
    material.colorNode = copper.mul(alloy().mul(brush.mul(0.48).add(0.83)))
      .add(lip.mul(tarnish.mul(0.54).add(0.11)));
  } else if (kind === 'glass') {
    const aperture = abs(uv().sub(vec2(0.5))).mul(2);
    const border = smoothstep(0.91, 0.95, max(aperture.x, aperture.y));
    const divider = oneMinus(smoothstep(0.014, 0.019, aperture.x));
    const sky = reflect(positionViewDirection.negate(), normalView);
    const strip = exp(abs(sky.y.add(sky.x.mul(0.18)).sub(0.21)).mul(-48));
    const glass = vec3(0.04, 0.14, 0.26).mul(sky.y.add(1.15)).add(strip.mul(0.61));
    material.colorNode = mix(glass.add(alloy().mul(0.075)), alloy().mul(0.51), max(border, divider));
  } else if (kind === 'silkMetal') {
    const rim = pow(oneMinus(abs(dot(normalView, positionViewDirection)).clamp(0, 1)), 1.6);
    const patina = texture(field(), uv().mul(vec2(5, 1))).r;
    material.colorNode = alloy().mul(0.32).add(vec3(0.33, 0.75, 0.92).mul(patina))
      .add(vec3(0.97, 0.63, 0.34).mul(rim.mul(1.72)));
    material.side = THREE.DoubleSide;
  } else if (kind === 'sky') {
    // Render behind the geometry. World-space cloud layers stay put during a roll.
    const p = uv().mul(vec2(2, 1));
    const cloud = texture(field(), p).r;
    const dust = texture(field(), p.mul(4).add(cloud.mul(0.32))).r;
    const detail = texture(field(), p.mul(15).sub(dust.mul(0.08))).r;
    const mist = smoothstep(0.25, 0.89, cloud.mul(0.75).add(dust.mul(0.42)).add(detail.mul(0.14)));
    const horizon = exp(abs(uv().y.sub(0.52).add(cloud.sub(0.5).mul(0.19))).mul(-12));
    const radiance = horizon.add(0.14).mul(mist.mul(mist).add(0.048));
    material.colorNode = vec3(0.53, 0.76, 1).mul(radiance).add(mist.mul(detail).mul(0.059));
    material.fog = false;
    material.side = THREE.BackSide;
    material.depthWrite = false;
  } else if (kind === 'water') {
    // World-anchored fine ripples break up the reflections between wave crests.
    // The surface supplies coordinates before travel is applied to the vertices.
    const swell = texture(field(), uv()).r;
    const ripples = texture(field(), uv().mul(vec2(5, 13)).add(swell.mul(0.2))).r;
    const wave = ripples.sub(0.5).mul(0.19).add(swell.sub(0.5).mul(0.23));
    const n = normalView.add(vec3(wave, 0, ripples.sub(0.5).mul(0.15))).normalize();
    const r = reflect(positionViewDirection.negate(), n);
    const rim = pow(oneMinus(abs(dot(n, positionViewDirection)).clamp(0, 1)), 3);
    const highlight = exp(abs(r.y.sub(0.12)).mul(-21));
    const sparkle = pow(max(dot(r, vec3(0.32, 0.39, -0.86)), 0), 72);
    const sky = vec3(0.39, 0.74, 1).mul(swell.mul(0.43).add(rim.mul(0.61)).add(0.11));
    material.colorNode = sky.add(highlight.mul(rim.mul(1.14).add(0.26)))
      .add(vec3(1, 0.86, 0.59).mul(sparkle.mul(4.7))).add(alloy().mul(0.22));
    material.vertexColors = true;
    material.side = THREE.DoubleSide;
  } else if (kind === 'alloy' || kind === 'surface') {
    material.colorNode = alloy();
    if (kind === 'surface') {
      material.vertexColors = true;
      material.side = THREE.DoubleSide;
    }
  } else if (kind === 'glow' || kind === 'star' || kind === 'shaft' || kind === 'silk') {
    material.transparent = true;
    material.depthWrite = false;
    material.blending = THREE.AdditiveBlending;
    material.side = THREE.DoubleSide;
    material.forceSinglePass = true;
    const p = uv().sub(vec2(0.5)).mul(2);
    if (kind === 'shaft') {
      // A soft source at the narrow end, falling off towards the wide end.
      const width = uv().y.mul(0.9).add(0.07);
      const edge = abs(p.x).div(width);
      material.opacityNode = exp(edge.mul(edge).mul(-3.5)).mul(pow(oneMinus(uv().y), 1.55));
    } else if (kind === 'silk') {
      material.vertexColors = true;
      material.opacityNode = pow(oneMinus(abs(p.y)).clamp(0, 1), 1.4);
    } else {
      const r = dot(p, p);
      const falloff = oneMinus(smoothstep(0.0, 1.0, r));
      const halo = exp(r.mul(-5)).mul(0.35).add(exp(r.mul(-25)).mul(0.65));
      if (kind === 'star') {
        const flare = exp(abs(p.x).mul(-95)).add(exp(abs(p.y).mul(-95)));
        material.opacityNode = halo.mul(0.18).add(exp(r.mul(-640))).add(flare.mul(0.54)).mul(falloff);
      } else material.opacityNode = halo.mul(falloff);
    }
  }
  sharedMaterials.set(kind, material);
  return material;
}
