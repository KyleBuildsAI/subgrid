import * as THREE from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import { createFrame } from '../src/viz/frame';
import { createScene } from '../src/viz/scene-list';
import { NATIVE_SCENES } from '../src/viz/scene-info';
import { relief } from '../src/viz/studio/engraving';
import { formNames } from '../src/viz/studio/forms';
import { shape } from '../src/viz/studio/materials';

function mounted(slug: string, name: string) {
  const scene = createScene(NATIVE_SCENES.findIndex(info => info.slug === slug));
  scene.update(createFrame(), 1.76, {
    main: new THREE.Color(0x9dff1e), hot: new THREE.Color(0xe8ff9a),
    deep: new THREE.Color(0x2c4d00), background: new THREE.Color(0x030402),
  }, 1);
  const part = scene.group.children.find(obj => obj instanceof THREE.InstancedMesh && obj.geometry.name === name);
  if (!(part instanceof THREE.InstancedMesh)) throw new Error('Missing mounted part ' + name);
  const matrix = new THREE.Matrix4();
  return Array.from({ length: part.count }, (_, i) => {
    part.getMatrixAt(i, matrix);
    return part.geometry.clone().applyMatrix4(matrix);
  });
}

describe('stage models', () => {
  it.each(formNames)('%s has finite, indexed surfaces, texture coordinates and unit normals', (kind) => {
    const geo = shape(kind);
    expect(shape(kind)).toBe(geo);
    const pos = geo.getAttribute('position');
    const normals = geo.getAttribute('normal');
    const uv = geo.getAttribute('uv');
    const indices = geo.index!;
    expect(indices.count).toBeGreaterThan(0);
    expect(indices.count % 3).toBe(0);
    expect(normals.count).toBe(pos.count);
    expect(uv.count).toBe(pos.count);
    expect(indices.array.every(i => i >= 0 && i < pos.count)).toBe(true);
    expect(uv.array.every(v => Number.isFinite(v) && v >= 0 && v <= 1)).toBe(true);
    expect(pos.array.every(Number.isFinite)).toBe(true);
    const normal = new THREE.Vector3();
    let error = 0;
    for (let i = 0; i < normals.count; i++)
      error = Math.max(error, Math.abs(1 - normal.fromBufferAttribute(normals, i).lengthSq()));
    expect(error).toBeLessThan(0.0001);
    const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
    let minimum = Infinity;
    for (let i = 0; i < indices.count; i += 3) {
      a.fromBufferAttribute(pos, indices.getX(i));
      b.fromBufferAttribute(pos, indices.getX(i + 1));
      c.fromBufferAttribute(pos, indices.getX(i + 2));
      minimum = Math.min(minimum, b.sub(a).cross(c.sub(a)).lengthSq());
    }
    expect(minimum).toBeGreaterThan(1e-18);
  });

  it('keeps the whole mounted windscreen just above the actual train shell', () => {
    const [cab] = mounted('night-train', 'cab');
    const [glass] = mounted('night-train', 'windscreen');
    // Independent check against the real triangles, including the glass edges.
    const mesh = new THREE.Mesh(cab, new THREE.MeshBasicMaterial());
    const points = glass.getAttribute('position');
    const ray = new THREE.Raycaster();
    ray.ray.direction.set(0, -1, 0);
    const hits: THREE.Intersection[] = [];
    let min = Infinity, max = -Infinity;
    for (let i = 0; i < points.count; i++) {
      const origin = ray.ray.origin.fromBufferAttribute(points, i);
      const y = origin.y;
      origin.y += 1;
      hits.length = 0;
      ray.intersectObject(mesh, false, hits);
      if (!hits.length) throw new Error('Glass extends past train shell');
      const clearance = y - hits[0].point.y;
      min = Math.min(min, clearance);
      max = Math.max(max, clearance);
    }
    expect(min).toBeGreaterThan(0.003);
    expect(max).toBeLessThan(0.12);
  });

  it('mounts the shuttle fins upright with equal height and opposite lean', () => {
    const fins = mounted('dry-dock', 'stabilizer');
    expect(fins).toHaveLength(2);
    const boxes = fins.map(g => { g.computeBoundingBox(); return g.boundingBox!; });
    expect(boxes[0].max.y - boxes[0].min.y).toBeGreaterThan(2);
    for (const axis of ['y', 'z'] as const) {
      expect(boxes[0].max[axis]).toBeCloseTo(boxes[1].max[axis]);
      expect(boxes[0].min[axis]).toBeCloseTo(boxes[1].min[axis]);
    }
    expect(boxes[0].max.x).toBeCloseTo(-boxes[1].min.x);
    expect(boxes[0].min.x).toBeCloseTo(-boxes[1].max.x);
    for (let i = 0; i < 2; i++) {
      const p = fins[i].getAttribute('position');
      const top = new THREE.Vector3(), bottom = new THREE.Vector3(), v = new THREE.Vector3();
      let nt = 0, nb = 0;
      for (let k = 0; k < p.count; k++) {
        v.fromBufferAttribute(p, k);
        if (v.y > boxes[i].max.y - 0.11) { top.add(v); nt++; }
        if (v.y < boxes[i].min.y + 0.11) { bottom.add(v); nb++; }
      }
      expect(Math.abs(top.x / nt)).toBeGreaterThan(Math.abs(bottom.x / nb) + 0.6);
    }
  });

  it.each(['hull', 'city', 'board'] as const)('keeps the %s map repeatable and filtered at distance', kind => {
    const map = relief(kind);
    expect(relief(kind)).toBe(map);
    expect(map.generateMipmaps).toBe(true);
    expect(map.minFilter).toBe(THREE.LinearMipmapLinearFilter);
    expect(map.wrapS).toBe(THREE.RepeatWrapping);
    expect(map.wrapT).toBe(THREE.RepeatWrapping);
    const { data, width, height } = map.image;
    if (!data) throw new Error('Missing map pixels');
    expect(data.length).toBe(width * height * 4);
    const tones = new Set<number>();
    for (let i = 0; i < data.length; i += 4) tones.add(data[i]);
    expect(tones.size).toBeGreaterThan(8);
  });
});
