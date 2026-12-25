/** The body of SHARDS: a convex crystal and the pieces it breaks into. Plain numbers, no rendering. */

export type Point = readonly [number, number, number];

/** A flat side. Points inside satisfy dot(normal, point) <= distance. */
export interface Plane {
  normal: Point;
  distance: number;
  /** Index of the facet of the whole crystal, or -1 for a side that only exists inside a crack. */
  facet: number;
}

interface Side {
  plane: Plane;
  corners: Point[];
}

export interface Piece {
  centre: Point;
  /** Facets of the crystal first, then the sides inside the cracks. */
  sides: Side[];
}

const EPSILON = 1e-7;

export function dot(a: Point, b: Point): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function subtract(a: Point, b: Point): Point {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function cross(a: Point, b: Point): Point {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

function normalized(a: Point): Point {
  const length = Math.hypot(...a) || 1;
  return [a[0] / length, a[1] / length, a[2] / length];
}

/** A fixed random number in 0..1, so that every window shows the same crystal. */
export function random(index: number, salt: number): number {
  const value = Math.sin(index * 91.7 + salt * 47.3) * 43758.5453;
  return value - Math.floor(value);
}

/** The facets: an irregular column of seven sides, a tall point, a blunt foot and two broken corners. */
export function crystalPlanes(): Plane[] {
  const planes: Plane[] = [];
  const add = (x: number, y: number, z: number, distance: number) => {
    planes.push({ normal: normalized([x, y, z]), distance, facet: planes.length });
  };
  const angle = (i: number, count: number, salt: number) => ((i + 0.42 * (random(i, salt) - 0.5)) / count) * Math.PI * 2;
  for (let i = 0; i < 7; i++) {
    const a = angle(i, 7, 1);
    add(Math.cos(a), 0.05 * (random(i, 2) - 0.5), Math.sin(a), 1.22 + 0.26 * random(i, 3));
  }
  for (let i = 0; i < 6; i++) {
    const a = angle(i + 0.5, 6, 4);
    add(Math.cos(a), 0.62 + 0.3 * random(i, 5), Math.sin(a), 1.68 + 0.2 * random(i, 6));
  }
  for (let i = 0; i < 5; i++) {
    const a = angle(i + 0.2, 5, 7);
    add(Math.cos(a), -0.8 - 0.35 * random(i, 8), Math.sin(a), 1.7 + 0.18 * random(i, 9));
  }
  add(0.75, 0.3, 0.6, 1.42);
  add(-0.7, -0.35, 0.65, 1.44);
  return planes;
}

/** The part of a convex polygon on the inner side of a plane. */
function clipPolygon(corners: Point[], plane: Plane, cut: Point[]): Point[] {
  const kept: Point[] = [];
  for (let i = 0; i < corners.length; i++) {
    const a = corners[i];
    const b = corners[(i + 1) % corners.length];
    const da = dot(plane.normal, a) - plane.distance;
    const db = dot(plane.normal, b) - plane.distance;
    if (da <= EPSILON) kept.push(a);
    if ((da > EPSILON && db < -EPSILON) || (da < -EPSILON && db > EPSILON)) {
      const t = da / (da - db);
      const point: Point = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
      kept.push(point);
      cut.push(point);
    } else if (Math.abs(da) <= EPSILON) cut.push(a);
  }
  return kept;
}

/** Cuts a convex body with a plane and closes the cut. */
function clipBody(sides: Side[], plane: Plane): Side[] {
  const cut: Point[] = [];
  const kept: Side[] = [];
  let removed = false;
  for (const side of sides) {
    const corners = clipPolygon(side.corners, plane, cut);
    if (corners.length !== side.corners.length || corners.some((corner, i) => corner !== side.corners[i])) removed = true;
    if (corners.length >= 3) kept.push({ plane: side.plane, corners });
  }
  if (!removed || cut.length < 3) return kept;
  // Order the cut points round their middle, seen along the normal.
  const middle: Point = [0, 1, 2].map((k) => cut.reduce((sum, p) => sum + p[k], 0) / cut.length) as unknown as Point;
  const right = normalized(cross(Math.abs(plane.normal[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0], plane.normal));
  const up = cross(plane.normal, right);
  const ordered = cut
    .map((point) => ({ point, angle: Math.atan2(dot(subtract(point, middle), up), dot(subtract(point, middle), right)) }))
    .sort((a, b) => a.angle - b.angle)
    .map(({ point }) => point)
    .filter((point, i, all) => Math.hypot(...subtract(point, all[(i + 1) % all.length])) > 1e-5);
  if (ordered.length >= 3) kept.push({ plane, corners: ordered });
  return kept;
}

/** The whole crystal as one body. */
export function crystalBody(planes: Plane[]): Side[] {
  const size = 9;
  let body: Side[] = [];
  for (let axis = 0; axis < 3; axis++) {
    for (const hand of [-1, 1]) {
      const normal = [0, 0, 0];
      normal[axis] = hand;
      const corner = (u: number, v: number): Point => {
        const point = [0, 0, 0];
        point[axis] = hand * size;
        point[(axis + 1) % 3] = u * size * hand;
        point[(axis + 2) % 3] = v * size;
        return point as unknown as Point;
      };
      body.push({
        plane: { normal: normal as unknown as Point, distance: size, facet: -1 },
        corners: [corner(-1, -1), corner(1, -1), corner(1, 1), corner(-1, 1)],
      });
    }
  }
  for (const plane of planes) body = clipBody(body, plane);
  return body;
}

/** Breaks the crystal into the cells of `count` points spread through it. */
export function breakCrystal(planes: Plane[], count: number): Piece[] {
  const body = crystalBody(planes);
  const seeds: Point[] = [];
  for (let i = 0; seeds.length < count; i++) {
    // More pieces near the upper half, where the crystal was struck: small splinters there, blocks below.
    const y = -2.9 + 6 * Math.pow(random(i, 11), 0.8);
    const point: Point = [3.4 * (random(i, 12) - 0.5), y, 3.4 * (random(i, 13) - 0.5)];
    if (planes.every((plane) => dot(plane.normal, point) < plane.distance - 0.03)) seeds.push(point);
  }
  const pieces: Piece[] = [];
  for (const seed of seeds) {
    let sides = body;
    const others = seeds.filter((other) => other !== seed)
      .map((other) => ({ other, gap: Math.hypot(...subtract(other, seed)) }))
      .sort((a, b) => a.gap - b.gap);
    let reach = Math.max(...sides.flatMap((side) => side.corners.map((corner) => Math.hypot(...subtract(corner, seed)))));
    for (const { other, gap } of others) {
      // A bisector farther away than the farthest corner cannot cut any more, nor can the ones after it.
      if (gap / 2 > reach) break;
      const normal = normalized(subtract(other, seed));
      const middle: Point = [(other[0] + seed[0]) / 2, (other[1] + seed[1]) / 2, (other[2] + seed[2]) / 2];
      sides = clipBody(sides, { normal, distance: dot(normal, middle), facet: -1 });
      reach = Math.max(...sides.flatMap((side) => side.corners.map((corner) => Math.hypot(...subtract(corner, seed)))));
    }
    const ordered = [...sides.filter((side) => side.plane.facet >= 0), ...sides.filter((side) => side.plane.facet < 0)];
    pieces.push({ centre: seed, sides: ordered });
  }
  return pieces;
}

/** Area of a convex polygon. */
export function area(corners: Point[]): number {
  let sum = 0;
  for (let i = 2; i < corners.length; i++) sum += Math.hypot(...cross(subtract(corners[i - 1], corners[0]), subtract(corners[i], corners[0]))) / 2;
  return sum;
}

/** Volume of a convex body round a point inside it. */
export function volume(piece: Piece): number {
  let sum = 0;
  for (const { plane, corners } of piece.sides) {
    sum += (area(corners) * (plane.distance - dot(plane.normal, piece.centre))) / 3;
  }
  return sum;
}
