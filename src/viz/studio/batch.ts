import * as THREE from 'three/webgpu';
import { finish, shape, type Finish, type Shape } from './materials';

/** Each batch submits one geometry and one material. It owns only its transforms and
 * tints. Size to the choreography during the initial pose, then stream in place. */
export class Batch {
  private mesh: THREE.InstancedMesh;
  private matrices: Float32Array;
  private tints: Float32Array;
  private capacity = 32;
  private used = 0;

  constructor(private readonly parent: THREE.Group, private readonly form: Shape, private readonly coating: Finish) {
    this.mesh = this.allocate();
    this.matrices = this.mesh.instanceMatrix.array as Float32Array;
    this.tints = this.mesh.instanceColor!.array as Float32Array;
  }

  private allocate(): THREE.InstancedMesh {
    const mesh = new THREE.InstancedMesh(shape(this.form), finish(this.coating), this.capacity);
    mesh.frustumCulled = false;
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(this.capacity * 3), 3).setUsage(THREE.DynamicDrawUsage);
    mesh.matrixAutoUpdate = false;
    this.parent.add(mesh);
    return mesh;
  }

  private grow(): void {
    this.capacity *= 2;
    const previous = this.mesh;
    this.parent.remove(previous);
    this.mesh = this.allocate();
    const nextMatrices = this.mesh.instanceMatrix.array as Float32Array;
    const nextColors = this.mesh.instanceColor!.array as Float32Array;
    nextMatrices.set(this.matrices);
    nextColors.set(this.tints);
    this.matrices = nextMatrices;
    this.tints = nextColors;
    previous.dispose();
  }

  add(at: THREE.Matrix4, tint: THREE.Color, energy: number): void {
    if (energy < 0.0001) return;
    if (this.used === this.capacity) this.grow();
    const i = this.used++;
    at.toArray(this.matrices, i * 16);
    this.tints[i * 3] = tint.r * energy;
    this.tints[i * 3 + 1] = tint.g * energy;
    this.tints[i * 3 + 2] = tint.b * energy;
  }

  finish(): void {
    this.mesh.count = this.used;
    this.mesh.visible = this.used > 0;
    if (this.used) {
      this.mesh.instanceMatrix.needsUpdate = true;
      this.mesh.instanceColor!.needsUpdate = true;
    }
    this.used = 0;
  }
}

/** Rectangular parametric surface. Adjacent points share vertices. A silk surface
 * uses per-vertex light and a soft transverse profile instead of a hard edge. */
export class Surface {
  readonly mesh: THREE.Mesh;
  private readonly position: THREE.BufferAttribute;
  private readonly color: THREE.BufferAttribute;
  private readonly normals: THREE.BufferAttribute | null;

  constructor(parent: THREE.Group, readonly cols: number, readonly rows: number, coating: 'surface' | 'silk') {
    const geo = new THREE.BufferGeometry();
    const cells = cols * rows;
    this.position = new THREE.BufferAttribute(new Float32Array(cells * 3), 3).setUsage(THREE.DynamicDrawUsage);
    this.color = new THREE.BufferAttribute(new Float32Array(cells * 3), 3).setUsage(THREE.DynamicDrawUsage);
    const uv = new THREE.BufferAttribute(new Float32Array(cells * 2), 2);
    const triangles = [];
    for (let j = 0; j < rows; j++) {
      for (let i = 0; i < cols; i++) {
        const n = i + cols * j;
        uv.setXY(n, i / (cols - 1), j / (rows - 1));
        if (i > 0 && j > 0) triangles.push(n - cols - 1, n - cols, n, n - cols - 1, n, n - 1);
      }
    }
    geo.setIndex(triangles);
    geo.setAttribute('position', this.position);
    geo.setAttribute('color', this.color);
    geo.setAttribute('uv', uv);
    this.normals = coating === 'surface'
      ? new THREE.BufferAttribute(new Float32Array(cells * 3), 3).setUsage(THREE.DynamicDrawUsage) : null;
    if (this.normals) geo.setAttribute('normal', this.normals);
    this.mesh = new THREE.Mesh(geo, finish(coating));
    this.mesh.frustumCulled = false;
    parent.add(this.mesh);
  }

  point(i: number, j: number, x: number, y: number, z: number, tint: THREE.Color, energy: number): void {
    const n = i + this.cols * j;
    this.position.setXYZ(n, x, y, z);
    this.color.setXYZ(n, tint.r * energy, tint.g * energy, tint.b * energy);
  }

  finish(): void {
    this.position.needsUpdate = this.color.needsUpdate = true;
    if (!this.normals) return;
    // On a regular patch two centred differences give the tangents in one pass,
    // without traversing every triangle twice or giving a diagonal edge extra weight.
    const p = this.position.array;
    const out = this.normals.array;
    const stride = this.cols * 3;
    for (let y = 0, i = 0; y < this.rows; y++) {
      for (let x = 0; x < this.cols; x++, i += 3) {
        const a = x ? i - 3 : i, b = x < this.cols - 1 ? i + 3 : i;
        const c = y ? i - stride : i, d = y < this.rows - 1 ? i + stride : i;
        const u = p[b] - p[a], v = p[b + 1] - p[a + 1], w = p[b + 2] - p[a + 2];
        const l = p[d] - p[c], m = p[d + 1] - p[c + 1], n = p[d + 2] - p[c + 2];
        const nx = v * n - w * m, ny = w * l - u * n, nz = u * m - v * l;
        const q = nx * nx + ny * ny + nz * nz;
        const norm = q > 1e-16 ? 1 / Math.sqrt(q) : 0;
        out[i] = nx * norm;
        out[i + 1] = norm ? ny * norm : 1;
        out[i + 2] = nz * norm;
      }
    }
    this.normals.needsUpdate = true;
  }
}
