import * as THREE from 'three/webgpu';
import { abs, attribute, float, length, oneMinus, pow, smoothstep, uniform, uv, vec2 } from 'three/tsl';

/** Minimal view of a TSL uniform node: the part scenes touch every frame. */
export interface Uniform<T> {
  value: T;
}

export interface GlowMaterial {
  material: THREE.MeshBasicNodeMaterial;
  color: Uniform<THREE.Color>;
  intensity: Uniform<number>;
  opacity: Uniform<number>;
}

/** Additive, soft-edged emissive material for glowing strokes. Colors above 1 feed the bloom. */
type FloatNode = ReturnType<typeof float>;

/** Float vertex attribute; @types/three types attributes as untyped nodes, so narrow it here. */
function floatAttribute(name: string): FloatNode {
  return attribute(name, 'float') as unknown as FloatNode;
}

export function createGlowMaterial(openEnds: boolean): GlowMaterial {
  const color = uniform(new THREE.Color(1, 1, 1));
  const intensity = uniform(1);
  const opacity = uniform(1);
  const edge = floatAttribute('aEdge');
  const soft = oneMinus(smoothstep(0.15, 1.0, abs(edge)));
  let alpha = opacity.mul(soft);
  if (openEnds) {
    const along = floatAttribute('aAlong');
    alpha = alpha.mul(smoothstep(0.0, 0.06, along)).mul(oneMinus(smoothstep(0.94, 1.0, along)));
  }
  const material = new THREE.MeshBasicNodeMaterial();
  material.colorNode = color.mul(intensity);
  material.opacityNode = alpha;
  material.transparent = true;
  material.depthWrite = false;
  material.blending = THREE.AdditiveBlending;
  material.side = THREE.DoubleSide;
  return {
    material,
    color: color as unknown as Uniform<THREE.Color>,
    intensity: intensity as unknown as Uniform<number>,
    opacity: opacity as unknown as Uniform<number>,
  };
}

/** Additive radial soft dot / halo for quads (particles, glows). */
export function createDotMaterial(falloff = 2.2): GlowMaterial {
  const color = uniform(new THREE.Color(1, 1, 1));
  const intensity = uniform(1);
  const opacity = uniform(1);
  const d = length(uv().sub(vec2(0.5, 0.5))).mul(2.0);
  const shape = pow(oneMinus(d.clamp(0.0, 1.0)), float(falloff));
  const material = new THREE.MeshBasicNodeMaterial();
  material.colorNode = color.mul(intensity);
  material.opacityNode = opacity.mul(shape);
  material.transparent = true;
  material.depthWrite = false;
  material.blending = THREE.AdditiveBlending;
  return {
    material,
    color: color as unknown as Uniform<THREE.Color>,
    intensity: intensity as unknown as Uniform<number>,
    opacity: opacity as unknown as Uniform<number>,
  };
}

/**
 * A screen-thick stroke built on the CPU each frame: points in, triangle strip
 * out, offset sideways (perpendicular to the tangent and a reference axis).
 */
export class Ribbon {
  readonly mesh: THREE.Mesh;
  readonly points: Float32Array;
  readonly glow: GlowMaterial;
  private readonly position: THREE.BufferAttribute;
  private readonly reference: THREE.Vector3;

  constructor(
    readonly count: number,
    readonly closed: boolean,
    reference = new THREE.Vector3(0, 0, 1),
    glow?: GlowMaterial,
  ) {
    this.reference = reference.clone().normalize();
    this.points = new Float32Array(count * 3);
    this.glow = glow ?? createGlowMaterial(!closed);
    const geometry = new THREE.BufferGeometry();
    this.position = new THREE.BufferAttribute(new Float32Array(count * 2 * 3), 3);
    this.position.setUsage(THREE.DynamicDrawUsage);
    const edge = new Float32Array(count * 2);
    const along = new Float32Array(count * 2);
    for (let i = 0; i < count; i++) {
      edge[i * 2] = -1;
      edge[i * 2 + 1] = 1;
      along[i * 2] = along[i * 2 + 1] = count > 1 ? i / (count - 1) : 0;
    }
    const segments = closed ? count : count - 1;
    const index: number[] = [];
    for (let i = 0; i < segments; i++) {
      const a = i * 2;
      const b = ((i + 1) % count) * 2;
      index.push(a, a + 1, b, a + 1, b + 1, b);
    }
    geometry.setAttribute('position', this.position);
    geometry.setAttribute('aEdge', new THREE.BufferAttribute(edge, 1));
    geometry.setAttribute('aAlong', new THREE.BufferAttribute(along, 1));
    geometry.setIndex(index);
    this.mesh = new THREE.Mesh(geometry, this.glow.material);
    this.mesh.frustumCulled = false;
  }

  /** Rebuilds the strip from `points` with a constant or per-point width. */
  commit(width: number | Float32Array): void {
    const n = this.count;
    const p = this.points;
    const out = this.position.array as Float32Array;
    const rx = this.reference.x;
    const ry = this.reference.y;
    const rz = this.reference.z;
    let nx = 0;
    let ny = 1;
    let nz = 0;
    for (let i = 0; i < n; i++) {
      const prev = this.closed ? (i - 1 + n) % n : Math.max(0, i - 1);
      const next = this.closed ? (i + 1) % n : Math.min(n - 1, i + 1);
      const tx = p[next * 3] - p[prev * 3];
      const ty = p[next * 3 + 1] - p[prev * 3 + 1];
      const tz = p[next * 3 + 2] - p[prev * 3 + 2];
      // side = tangent x reference
      const sx = ty * rz - tz * ry;
      const sy = tz * rx - tx * rz;
      const sz = tx * ry - ty * rx;
      const len = Math.hypot(sx, sy, sz);
      if (len > 1e-6) {
        nx = sx / len;
        ny = sy / len;
        nz = sz / len;
      }
      const half = (typeof width === 'number' ? width : width[i]) * 0.5;
      const x = p[i * 3];
      const y = p[i * 3 + 1];
      const z = p[i * 3 + 2];
      out[i * 6] = x - nx * half;
      out[i * 6 + 1] = y - ny * half;
      out[i * 6 + 2] = z - nz * half;
      out[i * 6 + 3] = x + nx * half;
      out[i * 6 + 4] = y + ny * half;
      out[i * 6 + 5] = z + nz * half;
    }
    this.position.needsUpdate = true;
  }
}

export function setColor(target: Uniform<THREE.Color>, color: THREE.Color, scale: number): void {
  target.value.copy(color).multiplyScalar(scale);
}
