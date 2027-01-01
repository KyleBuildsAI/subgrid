import * as THREE from 'three/webgpu';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';

const { sin, cos, pow, abs, PI, sign } = Math;
const TAU = 2 * PI;

type Section = (u: number, v: number, point: THREE.Vector3) => void;

/** A series of closed cross sections. Duplicate the UV seam but join its normals.
 * End caps use separate vertices, so their normals cannot round over the lip. */
function loft(around: number, along: number, section: Section, cap = true) {
  const p = new THREE.Vector3();
  const verts: number[] = [], uv: number[] = [], faces: number[] = [];
  const stride = around + 1;
  for (let j = 0; j <= along; j++) {
    for (let i = 0; i <= around; i++) {
      section(i === around ? 0 : TAU * i / around, j / along, p);
      verts.push(p.x, p.y, p.z);
      uv.push(i / around, j / along);
      const a = j * stride + i;
      if (i && j) faces.push(a - stride - 1, a - stride, a, a - stride - 1, a, a - 1);
    }
  }
  if (cap) for (const top of [false, true]) {
    const base = verts.length / 3;
    const offset = top ? along * stride : 0;
    for (let i = 0; i < around; i++) {
      p.fromArray(verts, (offset + i) * 3);
      verts.push(p.x, p.y, p.z);
      uv.push(0.5 + 0.5 * cos(TAU * i / around), 0.5 + 0.5 * sin(TAU * i / around));
      if (i > 1) faces.push(base, base + i - Number(top), base + i - Number(!top));
    }
  }
  const g = new THREE.BufferGeometry();
  g.setIndex(faces);
  g.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.computeVertexNormals();
  const normals = g.getAttribute('normal');
  for (let j = 0; j <= along; j++) {
    const a = j * stride, b = a + around;
    p.fromBufferAttribute(normals, a).add(new THREE.Vector3().fromBufferAttribute(normals, b)).normalize();
    normals.setXYZ(a, p.x, p.y, p.z);
    normals.setXYZ(b, p.x, p.y, p.z);
  }
  return g;
}

function turned(segments: number, profile: number[][]): THREE.LatheGeometry {
  const g = new THREE.LatheGeometry(profile.map(([x, y]) => new THREE.Vector2(x, y)), segments);
  // r184 copies the last segment's length into the rim normal. Without this
  // pass it biases the interpolation across the last band of a turned piece.
  g.normalizeNormals();
  return g;
}

const curve = (t: number, power: number) => sign(t) * pow(abs(t), power);
const gauss = (x: number) => Math.exp(-x * x);

/** Keep the cab and its glass on the same parameterization. The film follows
 * the original taper, including the rounded shoulders near the side pillars. */
function express(u: number, v: number, t: number, p: THREE.Vector3, clearance = 0) {
  const nose = Math.max(0, (t - 0.52) / 0.48);
  const drop = nose * nose * (0.84 + 0.08 * v);
  p.set(u * (0.5 * (1 - 0.075 * v) * (1 - 0.67 * drop) + clearance),
    v * (0.5 * (1 - 0.72 * drop) + clearance) - 0.196 * drop, t - 0.5);
}

function windscreen() {
  const point = new THREE.Vector3();
  const verts: number[] = [], uv: number[] = [], faces: number[] = [];
  for (let j = 0; j <= 24; j++) for (let i = 0; i <= 36; i++) {
    const x = i / 18 - 1, z = j / 24;
    const u = x * (0.91 - 0.12 * z ** 2);
    const v = pow(1 - pow(abs(u), 2 / 0.43), 0.27);
    express(u, v, 0.579 + 0.30 * z + 0.031 * x ** 2 * (1 - z * 1.9), point, 0.009);
    verts.push(point.x, point.y, point.z);
    uv.push(i / 36, z);
    const n = j * 37 + i;
    if (i && j) faces.push(n - 38, n - 1, n, n - 38, n, n - 37);
  }
  const g = new THREE.BufferGeometry();
  g.setIndex(faces);
  g.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.computeVertexNormals();
  return g;
}

// Mirrored assets have opposite winding. Negative scale on instances is unsupported.
function airfoil(direction: 1 | -1) {
  return loft(20, 14, (a, t, p) => {
    p.set(direction * (t - 0.5), sin(a) * (0.12 - 0.09 * t) + 0.23 * t ** 4,
      t ** 1.16 * 0.52 - direction * cos(a) * (0.48 - 0.4 * t));
  });
}

/** Cut a spur gear with real openings and a rounded bevel. The two tooth
 * flanks follow an involute above the base circle. At the pitch radius their
 * width is half a tooth pitch, less a little running clearance. */
function pinion(teeth: number) {
  const r = teeth / 12;
  const base = r * cos(PI / 9), root = r - 0.21, tip = r + 0.154;
  const involute = (radius: number) => {
    const a = Math.acos(Math.min(1, base / radius));
    return Math.tan(a) - a;
  };
  const width = (radius: number) => PI / (2 * teeth) + involute(r) - involute(radius) - 0.014 / r;
  const shape = new THREE.Shape();
  const point = (angle: number, radius: number, first = false) => {
    const x = radius * cos(angle), y = radius * sin(angle);
    if (first) shape.moveTo(x, y);
    else shape.lineTo(x, y);
  };
  for (let i = 0; i < teeth; i++) {
    const a = i * TAU / teeth;
    point(a - PI / teeth, root, i === 0);
    point(a - width(base) - 0.022 / r, root + 0.017);
    for (let j = 0; j < 5; j++) {
      const radius = base + (tip - base) * j / 4;
      point(a - width(radius), radius);
    }
    for (let j = 4; j >= 0; j--) {
      const radius = base + (tip - base) * j / 4;
      point(a + width(radius), radius);
    }
    point(a + width(base) + 0.022 / r, root + 0.017);
  }
  shape.closePath();
  const drill = (x: number, y: number, radius: number) => {
    const hole = new THREE.Path();
    hole.absarc(x, y, radius, 0, TAU, true);
    shape.holes.push(hole);
  };
  drill(0, 0, 0.21 * r);
  for (let i = 0; i < teeth; i += 4) {
    const a = i * TAU / teeth;
    drill(0.615 * r * cos(a), 0.615 * r * sin(a), r * 0.128);
  }
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: 0.45, bevelThickness: 0.029, bevelSize: 0.011, bevelSegments: 2, curveSegments: 11,
  }).translate(0, 0, -0.225);
  const pos = geo.getAttribute('position'), uv = geo.getAttribute('uv');
  for (let i = 0; i < pos.count; i++) {
    uv.setXY(i, 0.5 + 0.47 * pos.getX(i) / (r + 0.19), 0.5 + 0.47 * pos.getY(i) / (r + 0.19));
  }
  // Preserve hard face normals, sharing vertices within each facet.
  const wheel = mergeVertices(geo, 1e-6);
  geo.dispose();
  return wheel;
}

/** Shared, indexed meshes. Longitudinal dimensions are one unit, with mounting
 * points at either end. Each asset is built lazily and reused across instances. */
/** Airfoil sections perpendicular to the span. A notched trailing edge
 * resolves into the primaries at the tips. Orientation is positive on both wings. */
function flightFeathers(d: number) {
  return loft(8, 16, (a, t, p) => {
    const width = 0.017 + 0.195 * (1 - t ** 2) + 0.043 * sin(PI * t);
    const trailing = 0.5 - 0.5 * d * sin(a);
    const sweep = 0.086 + 0.21 * t - 0.63 * t ** 2;
    const notch = t > 0.45 ? 0.038 * cos(16 * PI * t) * trailing : 0;
    p.set(d * t, (0.026 + 0.098 * width) * cos(a) + 0.11 * sin(PI * t) - 0.091 * t ** 3,
      sweep + width * d * sin(a) + notch);
  });
}

const forms = {
  gear20: () => pinion(20),
  gear28: () => pinion(28),
  gear36: () => pinion(36),
  // Blade sections lose pitch from the hub to the tip. Sweep, camber and thickness
  // vary independently so reflections run along a twisted edge as it turns.
  impeller: () => loft(16, 14, (a, t, p) => {
    const pitch = 1.04 - 0.88 * t;
    const chord = cos(a) * (0.24 + 0.29 * t);
    const thickness = sin(a) * (0.079 - 0.054 * t) + 0.12 * sin(a) ** 2;
    p.set(t - 0.5, chord * cos(pitch) - thickness * sin(pitch) - 0.43 * t * t,
      chord * sin(pitch) + thickness * cos(pitch) - 0.21 * t);
  }),
  // Ring profiles include a recess for the seal and a second polished shoulder.
  bearing: () => turned(64, [[0.29,-0.48],[0.36,-0.5],[0.38,-0.48],[0.39,-0.32],[0.45,-0.32],
    [0.46,-0.5],[0.48,-0.5],[0.5,-0.4],[0.5,-0.1],[0.48,-0.06],[0.48,0.06],[0.5,0.1],
    [0.5,0.4],[0.48,0.5],[0.46,0.5],[0.45,0.32],[0.39,0.32],[0.38,0.48],[0.36,0.5],
    [0.29,0.48],[0.28,0.39],[0.28,-0.39],[0.29,-0.48]]),
  // A stepped bobbin with two independently turned shoulders.
  spool: () => turned(36, [[0.05,-0.5],[0.47,-0.5],[0.5,-0.47],[0.49,-0.42],[0.42,-0.4],[0.37,-0.39],
    [0.37,0.39],[0.42,0.4],[0.49,0.42],[0.5,0.47],[0.47,0.5],[0.05,0.5],[0.05,-0.5]]),
  drill: () => loft(54, 156, (a, t, p) => {
    const flute = pow(0.5 + 0.5 * cos(3 * a), 0.48);
    const tip = 0.027 + 0.973 * Math.min(1, 9.41 * t);
    const shoulder = Math.max(0, 14 * t - 13);
    const r = tip * (0.274 + 0.222 * flute + 0.078 * shoulder);
    const angle = a + 20.16 * t;
    p.set(r * cos(angle), t - 0.5, -r * sin(angle));
  }),
  // Broad curved blades meet at a tangent, with a shallow step at the moving lip.
  iris: () => loft(18, 26, (a, t, p) => {
    const r = 0.026 + 0.44 * sin(PI * t) ** 0.42;
    const sweep = 0.4 * t * t;
    p.set(r * curve(cos(a), 0.49) + sweep, t - 0.5, -0.46 * sin(a) - 0.22 * t);
  }),
  armillary: () => turned(112, [[0.464,-0.5],[0.483,-0.5],[0.49,-0.37],[0.495,-0.37],[0.5,-0.29],
    [0.5,0.29],[0.495,0.37],[0.49,0.37],[0.483,0.5],[0.464,0.5],[0.459,0.42],[0.459,-0.42],[0.464,-0.5]]),
  piston: () => turned(40, [[0.01,-0.5],[0.46,-0.5],[0.485,-0.45],[0.485,0.06],[0.46,0.08],
    [0.46,0.11],[0.5,0.12],[0.5,0.19],[0.46,0.20],[0.46,0.23],[0.5,0.24],[0.5,0.31],
    [0.46,0.32],[0.46,0.35],[0.5,0.36],[0.5,0.44],[0.46,0.48],[0.36,0.5],[0.01,0.5]]),
  nozzle: () => turned(40, [[0.38,-0.5],[0.49,-0.5],[0.5,-0.45],[0.48,-0.42],[0.42,-0.42],
    [0.39,-0.31],[0.38,-0.29],[0.39,-0.21],[0.43,-0.2],[0.43,-0.12],[0.37,-0.11],
    [0.35,0.16],[0.43,0.4],[0.5,0.46],[0.5,0.5],[0.42,0.5],[0.31,0.1],[0.32,-0.12],[0.38,-0.5]]),
  bolt: () => turned(6, [[0.001,-0.48],[0.49,-0.48],[0.5,0.28],[0.42,0.5],[0.24,0.5],[0.21,0.25],[0.001,0.25]]),
  capsule: () => turned(56, [[0.001,-0.5],[0.39,-0.5],[0.47,-0.46],[0.5,-0.39],[0.5,-0.36],
    [0.47,-0.34],[0.47,-0.29],[0.49,-0.28],[0.49,-0.24],[0.465,-0.22],[0.46,-0.19],[0.292,0.34],
    [0.26,0.39],[0.18,0.43],[0.165,0.45],[0.165,0.49],[0.14,0.5],[0.001,0.5]]),
  crucible: () => turned(56, [[0.001,-0.5],[0.32,-0.5],[0.36,-0.463],[0.39,-0.35],[0.43,-0.345],
    [0.43,-0.31],[0.395,-0.302],[0.43,-0.12],[0.46,-0.1],[0.46,0.04],[0.44,0.055],[0.48,0.41],
    [0.5,0.43],[0.5,0.49],[0.486,0.5],[0.441,0.5],[0.42,0.45],[0.341,-0.25],[0.24,-0.34],[0.001,-0.34]]),
  bumper: () => turned(48, [[0.01,-0.5],[0.46,-0.5],[0.5,-0.45],[0.49,-0.32],[0.39,-0.31],
    [0.36,-0.26],[0.32,-0.15],[0.33,0.18],[0.38,0.26],[0.49,0.27],[0.5,0.37],
    [0.47,0.42],[0.39,0.46],[0.14,0.5],[0.001,0.5]]),
  // A swept train shell. The windscreen and flanks have a different taper from the roof.
  cab: () => loft(48, 36, (a, t, p) => {
    express(curve(cos(a), 0.43), curve(sin(a), 0.54), t, p);
  }),
  windscreen,
  hull: () => loft(24, 24, (a, t, p) => {
    const waist = (0.16 + 0.78 * sin((0.41 + t * 0.55) * PI)) * (1 - 0.85 * t ** 17);
    const canopy = gauss((t - 0.64) * 6);
    p.set(0.5 * waist * curve(cos(a), 0.74), 0.4 * waist * curve(sin(a), 0.66) + canopy * 0.24 * Math.max(sin(a), 0), t - 0.5);
  }),
  stabilizer: () => loft(16, 12, (a, t, p) => {
    const chord = 0.51 - 0.38 * t;
    p.set(cos(a) * (0.47 - 0.34 * t), t - 0.5, -sin(a) * chord + 0.45 * t);
  }),
  wingPort: () => airfoil(-1),
  wingStarboard: () => airfoil(1),
  // A fused, single-piece passenger cell with a raked screen and rear haunches.
  coupe: () => loft(24, 20, (a, t, p) => {
    const roof = gauss((t - 0.45) * 4.7);
    const hip = 0.463 + gauss((t - 0.22) * 14) * 0.043 + gauss((t - 0.81) * 13) * 0.033;
    const v = curve(sin(a), 0.54);
    const taper = 1 - 0.12 * t ** 8 - 0.23 * Math.max(0, v) * roof;
    p.set(hip * curve(cos(a), 0.43) * taper, 0.265 * v + 0.39 * Math.max(0, v) * roof - 0.133 * t ** 4, t - 0.5);
  }),
  floe: () => loft(13, 5, (a, t, p) => {
    const edge = 0.45 + 0.052 * sin(3 * a) + 0.047 * cos(7 * a + 1);
    const r = edge * (1 - 0.16 * pow(t, 5) + 0.043 * sin(9 * t + a));
    p.set(r * cos(a), t - 0.5 + 0.094 * sin(5 * a + t), -r * sin(a));
  }),
  glacier: () => loft(27, 16, (a, t, p) => {
    const striation = 0.05 * cos(9 * a + t) + 0.034 * sin(6 * a - t * 3) + 0.043 * sin(11 * a + 12 * t);
    const waist = (0.48 + 0.06 * sin(a * 3) + striation) * (1 - 0.31 * t - 0.48 * t ** 9);
    p.set(waist * cos(a) + 0.11 * t, t - 0.5 + (0.112 * cos(4 * a) + 0.07 * sin(5 * a)) * t ** 2, -waist * sin(a));
  }),
  basalt: () => loft(9, 7, (a, t, p) => {
    const radius = (0.49 - 0.09 * t) * (1 + 0.08 * sin(4 * a + 0.16 * t) + 0.06 * cos(17 * t));
    p.set(radius * cos(a), t - 0.5 + t * (0.03 * sin(4 * a) + 0.07 * sin(a)), -radius * sin(a));
  }),
  // An open polyp with a scalloped mouth and a recessed throat. Its base
  // sits on the tip of an antler, exactly half a local unit below the centre.
  polyp: () => loft(18, 9, (a, t, p) => {
    const j = Math.round(t * 9);
    const v = [0, 0.17, 0.51, 0.64, 0.87, 0.95, 0.95, 0.81, 0.65, 0.56][j];
    const r = [0.13, 0.18, 0.23, 0.26, 0.41, 0.47, 0.39, 0.29, 0.19, 0.013][j];
    const ripple = j >= 4 && j <= 7 ? 0.058 * cos(a * 9) : 0;
    p.set((r + ripple) * cos(a), v + ripple - 0.5, -(r + ripple) * sin(a));
  }),
  // A short throat blending into a streamlined breast and a forked tail.
  swift: () => loft(10, 13, (a, t, p) => {
    const body = gauss((t - 0.61) * 3.4), crown = gauss((t - 0.813) * 12);
    const tail = gauss(t * 7), r = 0.011 + 0.099 * body + 0.028 * crown;
    p.set((r + 0.144 * tail) * cos(a), r * sin(a) + 0.043 * crown + 0.064 * tail,
      t - 0.52 + tail * 0.114 * sin(a) ** 2);
  }),
  swiftLeft: () => flightFeathers(-1),
  swiftRight: () => flightFeathers(1),
  // Cephalic fins roll at the outer edge and narrow away from the mouth.
  fin: () => loft(16, 18, (a, t, p) => {
    const folded = 0.18 * sin(PI * t);
    const r = 0.42 - 0.32 * t + 0.046 * sin(PI * t);
    p.set(r * cos(a), 0.42 * r * sin(a) + folded * cos(a) ** 2 + 0.14 * t ** 2, t - 0.5);
  }),
  dorsal: () => loft(12, 12, (a, t, p) => {
    const w = 0.02 + 0.47 * (1 - t) ** 1.24;
    p.set(0.24 * w * cos(a), t - 0.5, -w * sin(a) - 0.51 * t);
  }),
  // A six-lobed bud with an off-centre, spiralling tip.
  bud: () => loft(18, 15, (a, t, p) => {
    const r = 0.024 + 0.44 * sin(PI * t ** 0.91) ** 0.69 * (1 + 0.102 * cos(6 * a + 4 * t));
    p.set(r * cos(a) + 0.087 * t ** 2, t - 0.5, -r * sin(a));
  }),
  branch: () => loft(8, 6, (a, t, p) => {
    const radius = (0.46 - 0.24 * t + 0.08 * cos(6.28 * t)) * (1 + 0.074 * sin(4 * a + t));
    p.set(radius * cos(a) + 0.22 * sin(t * PI), t - 0.5, -radius * sin(a));
  }),
  blade: () => loft(10, 14, (a, t, p) => {
    const curl = Math.sin(t * PI);
    const r = 0.03 + 0.42 * curl ** 0.65;
    const x = r * cos(a), z = r * (0.092 * -sin(a) + 0.32 * abs(cos(a)));
    p.set(x * cos(t) + z * sin(t), t - 0.5, z * cos(t) - x * sin(t) + 0.21 * t ** 2);
  }),
  quill: () => loft(10, 6, (a, t, p) => {
    const r = 0.48 * (1 - t) ** 0.74 + 0.012;
    p.set(r * cos(a) - t * t * 0.42, t - 0.5, -r * sin(a) * 0.68);
  }),
  // Alternating girdle and pavilion angles throw a second set of highlights
  // as a cut drop turns. Separate table and culet keep the ends closed.
  pendant: () => loft(16, 7, (a, t, p) => {
    const row = Math.round(t * 7);
    const r = [0.024, 0.23, 0.41, 0.49, 0.49, 0.42, 0.19, 0.081][row];
    const heights = [-0.5, -0.31, -0.16, 0.08, 0.13, 0.21, 0.37, 0.5];
    const phase = a + (row % 2 ? 0.132 : 0);
    p.set(r * cos(phase), heights[row], -r * sin(phase));
  }),
  // A serrated, double-terminated mineral with an uneven crown.
  crystal: () => loft(7, 6, (a, t, p) => {
    const k = Math.round(6 * t);
    const scale = [0.06, 0.37, 0.44, 0.48, 0.47, 0.41, 0.027][k] * (1 + 0.13 * cos(a * 3));
    p.set(scale * cos(a) + 0.095 * t, t - 0.5 + 0.055 * sin(a * 3) * sin(t * PI), -scale * sin(a));
  }),
};

export type Form = keyof typeof forms;
export const formNames = Object.keys(forms) as Form[];
export function createForm(name: Form): THREE.BufferGeometry {
  const geometry = forms[name]();
  geometry.name = name;
  return geometry;
}
