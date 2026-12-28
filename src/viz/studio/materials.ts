import * as THREE from 'three/webgpu';
import { abs, dot, exp, float, max, normalView, oneMinus, positionViewDirection, pow, reflect, smoothstep, uv, vec2, vec3 } from 'three/tsl';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';

export type Shape = 'box' | 'panel' | 'sphere' | 'pearl' | 'rock' | 'facet' | 'tube' | 'pike' | 'drum' | 'coin' | 'ring' | 'tyre' | 'quad' | 'triangle';
export type Finish = 'alloy' | 'lit' | 'glow' | 'shaft' | 'star' | 'surface' | 'silk';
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
      geometry = new THREE.IcosahedronGeometry(0.5, 2);
      const p = geometry.getAttribute('position');
      for (let i = 0; i < p.count; i++) {
        const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
        const d = 1 + 0.139 * Math.sin(x * 14 + y * 11) * Math.cos(16 * z - x * 6) + 0.17 * Math.sin(y * 9 - z * 5);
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
  const soft = float(0.042).add(key.mul(0.22)).add(sky.mul(0.21));
  return vec3(soft).add(fresnel.mul(0.67)).add(strip.mul(1.4))
    .add(vec3(0.42, 0.58, 1).mul(floor.mul(1.4))).add(vec3(1, 0.84, 0.55).mul(streak.mul(1.55)));
}

export function finish(kind: Finish): THREE.MeshBasicNodeMaterial {
  const found = sharedMaterials.get(kind);
  if (found) return found;
  const material = new THREE.MeshBasicNodeMaterial();
  material.name = 'Stage ' + kind;
  if (kind === 'alloy' || kind === 'surface') {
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
