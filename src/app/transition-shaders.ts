import type { TransitionStyle } from './visual';

/** Display-space response shared by the native post pass and the slam shader. */
export const DROP_LIGHT = {
  gain: 1.8, // Maximum exposure multiplier before the soft shoulder.
  shadows: 0.02, // Leave the darkest display values at their original exposure.
  highlights: 0.38, // Full exposure by the time the brightest channel reaches this level.
  floor: 0.1, // The centre can add at most this fraction of the hot colour to black.
  peak: 0.5, // Bright detail takes half the hot colour in its remaining headroom.
  falloff: Math.log(10) / 2, // At a corner both normalised axes are one, leaving a tenth.
};

/** Normalise the fourth-order shoulder so input white maps exactly to white. */
export const DROP_SHOULDER = DROP_LIGHT.gain ** 4 - 1;

/** Fractions of the sweep allowed for skew and turbulence. Together they must keep the front monotone. */
export const MELT_BEND = { tilt: 0.28, smoke: 0.26 };

/** One oversized triangle keeps the derivative of a pixel continuous across the canvas. */
export const vertexShader = `#version 300 es
void main() {
  vec2 corner = vec2(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0);
  gl_Position = vec4(corner, 0.0, 1.0);
}`;

const common = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;

uniform sampler2D pictureA;
uniform sampler2D pictureB;
uniform vec2 resolution;
uniform float progress;
uniform float eased;
uniform float slamAmount;
uniform float landed;
uniform float flash;
uniform float seconds;
uniform float seed;
uniform float direction;
uniform vec3 hot;
out vec4 fragColor;

// A distance of one is the short side, on a portrait screen too.
vec2 aspect() {
  return resolution / min(resolution.x, resolution.y);
}

// Integer keys keep the order of the bands identical across GPUs.
uint scramble(uint key) {
  key ^= key >> 16u;
  key *= 0x7feb352du;
  key ^= key >> 15u;
  key *= 0x846ca68bu;
  return key ^ (key >> 16u);
}

uint variant() {
  return uint(seed * 65535.0) * 32u;
}

float pick(uint key) {
  return float(scramble(variant() + key) >> 8u) / 16777216.0;
}

vec2 centre() {
  const float spread = 0.20; // Total travel as a fraction of each axis. Keep the subject in focus.
  return 0.5 + spread * (vec2(pick(1u), pick(2u)) - 0.5);
}

float turn() {
  return pick(3u) < 0.5 ? -1.0 : 1.0;
}

mat2 rotation(float angle) {
  float c = cos(angle);
  float s = sin(angle);
  return mat2(c, s, -s, c);
}

// Explicit LOD also works inside a branch taken on just one side of a moving edge.
vec3 readPicture(sampler2D picture, vec2 uv) {
  return textureLod(picture, uv, 0.0).rgb;
}

vec3 endpoint(sampler2D picture, vec2 uv) {
  if (all(equal(textureSize(picture, 0), ivec2(resolution)))) {
    return texelFetch(picture, ivec2(gl_FragCoord.xy), 0).rgb;
  }
  return readPicture(picture, uv);
}

float peak(float t) {
  return 4.0 * t * (1.0 - t);
}
`;

const shutter = `
// Each pixel gets a different set of sub-intervals, stationary in time so the trails do not boil.
// Taper the shutter at both ends. Weight red and blue towards opposite ends to split the highlights.
vec3 trail(sampler2D picture, vec2 uv, vec2 travel, float split) {
  const int taps = 36; // Samples along one streak. At 960 wide a 7.5% pan spans two pixels per tap.
  const float goldenStep = 0.618033989; // Offset successive samples by an irrational fraction of a tap.
  float jitter = fract(52.982 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  vec3 total = vec3(0.0);
  vec3 weights = vec3(0.0);
  for (int i = 0; i < taps; i++) {
    float sampleTime = (float(i) + fract(jitter + float(i) * goldenStep)) / float(taps);
    float x = 2.0 * sampleTime - 1.0;
    vec3 weight = (1.0 - x * x) * (1.0 + x * vec3(split, 0.0, -split));
    total += weight * readPicture(picture, uv + travel * (sampleTime - 0.5));
    weights += weight;
  }
  return total / weights;
}
`;

const smoke = `
float cornerValue(ivec2 cell) {
  uint key = uint(cell.x) * 0x9e3779b9u + uint(cell.y) * 0x85ebca6bu;
  return pick(key);
}

// A quintic slope avoids ridges where two cells meet, even after the field is displaced.
float noiseField(vec2 position) {
  ivec2 cell = ivec2(floor(position));
  vec2 f = fract(position);
  f = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  float low = mix(cornerValue(cell), cornerValue(cell + ivec2(1, 0)), f.x);
  float high = mix(cornerValue(cell + ivec2(0, 1)), cornerValue(cell + ivec2(1, 1)), f.x);
  return mix(low, high, f.y);
}

vec2 fieldPosition(vec2 uv) {
  const float spin = 0.27; // Radians per second. Keep even a two-bar dissolve below a quarter turn.
  float angle = 6.2831853 * pick(4u) + spin * turn() * seconds * eased;
  return rotation(angle) * ((uv - centre()) * aspect());
}
`;

const styles: Record<TransitionStyle, string> = {
  cut: `
vec3 transition(vec2 uv) {
  return endpoint(pictureB, uv);
}`,

  slam: shutter + `
// Match the native drop after its tone mapping. The shoulder protects saturated channels.
vec3 lightOnDrop(vec3 picture, vec2 uv, vec2 origin) {
  if (flash <= 0.0) return picture;
  vec2 toEdge = mix(origin, 1.0 - origin, step(origin, uv));
  vec2 delta = (uv - origin) / toEdge;
  float radial = exp(-${DROP_LIGHT.falloff} * dot(delta, delta));
  float light = smoothstep(${DROP_LIGHT.shadows}, ${DROP_LIGHT.highlights}, max(picture.r, max(picture.g, picture.b)));
  vec3 squared = picture * picture;
  vec3 raised = ${DROP_LIGHT.gain} * picture / sqrt(sqrt(1.0 + ${DROP_SHOULDER} * squared * squared));
  vec3 exposed = mix(picture, raised, light);
  vec3 glow = hot * radial * mix(${DROP_LIGHT.floor}, ${DROP_LIGHT.peak}, light);
  return mix(picture, exposed + (1.0 - exposed) * glow, flash / ${DROP_LIGHT.peak});
}

vec3 transition(vec2 uv) {
  const float pullZoom = 1.35; // Magnification just before the beat.
  const float hitZoom = 1.30; // Magnification on the first frame of the new picture.
  const float shutterWidth = 0.16; // Fraction of the radius covered by the streak at maximum speed.
  const float darkest = 0.45; // Light left at the corners of the outgoing picture.
  vec2 origin = centre();
  float zoom = mix(1.0, mix(pullZoom, hitZoom, landed), slamAmount);
  vec2 ray = (uv - origin) / zoom;
  vec2 streak = ray * (shutterWidth * slamAmount);
  if (landed < 0.5) {
    float radius = length((uv - origin) * aspect());
    float iris = smoothstep(0.36 - 0.31 * slamAmount, 0.98 - 0.33 * slamAmount, radius);
    float shade = mix(1.0, darkest, slamAmount * mix(0.26, 1.0, iris));
    return shade * trail(pictureA, origin + ray, streak, 0.0);
  }
  vec3 incoming = trail(pictureB, origin + ray, streak, turn() * 0.92);
  return lightOnDrop(incoming, uv, origin);
}`,

  shock: `
vec3 refractRing(sampler2D picture, vec2 uv, vec2 separation) {
  return vec3(readPicture(picture, uv + separation).r,
              readPicture(picture, uv).g,
              readPicture(picture, uv - separation).b);
}

vec3 transition(vec2 uv) {
  const float bend = 0.022; // Lens displacement in short sides, about 12 pixels at 540p.
  const float dispersion = 0.0035; // Red to green separation in short sides at the crest.
  const float feather = 0.036; // Half-width of the handover in short sides.
  const float reserve = 0.16; // Headroom while B's bright centre and A's outer lights overlap.
  vec2 origin = centre();
  vec2 offset = (uv - origin) * aspect();
  float radius = length(offset);
  float reach = length(max(origin, 1.0 - origin) * aspect());
  // Travel beyond the farthest corner so the ring has cleared even an ultrawide picture.
  float front = mix(-feather, reach + feather, mix(progress, eased, 0.54));
  float gap = radius - front;
  float inside = 1.0 - smoothstep(-feather, feather, gap);
  float strength = smoothstep(0.0, 0.08, front + feather) * smoothstep(0.0, 0.08, reach + feather - front);
  float pulse = strength * exp(-abs(gap) * (gap < 0.0 ? 18.0 : 36.0));
  vec2 normal = offset / max(radius, 0.001) / aspect();
  vec2 bent = uv - normal * (bend * pulse);
  vec2 split = normal * (dispersion * pulse);
  vec3 picture = mix(refractRing(pictureA, bent, split), refractRing(pictureB, bent, split), inside);
  picture *= 1.0 - reserve * peak(clamp(front / reach, 0.0, 1.0));
  float lineWidth = max(0.0014, 0.85 / min(resolution.x, resolution.y));
  float core = 1.0 - smoothstep(0.0, lineWidth * 1.6, abs(gap));
  float rim = 0.36 * core + 0.09 * exp(-abs(gap) * 110.0);
  return mix(picture, hot, strength * rim);
}`,

  zoom: shutter + `
vec3 transition(vec2 uv) {
  const float outgoing = 2.6; // Final magnification of A.
  const float incoming = 0.4; // Initial magnification of B.
  const float shutterWidth = 0.18; // Fraction of the radius swept through the midpoint.
  const float reserve = 0.10; // Headroom for the extra area taken up by the magnified highlights.
  vec2 origin = centre();
  // Reciprocal curves keep the speeds close at the handover and limit the time spent cropped.
  float left = 1.0 - eased;
  vec2 a = (uv - origin) / mix(1.0, outgoing, eased * eased);
  vec2 b = (uv - origin) * mix(1.0, 1.0 / incoming, left * left);
  float width = shutterWidth * peak(eased);
  float handover = smoothstep(0.06, 0.94, eased);
  vec3 before = trail(pictureA, origin + a, a * width, 0.0);
  vec3 after = trail(pictureB, origin + b, b * width, 0.0);
  return mix(before * (1.0 - reserve * peak(eased)), after, handover);
}`,

  melt: smoke + shutter + `
vec3 transition(vec2 uv) {
  const float drag = 0.30; // Maximum travel in short sides.
  const float softness = 0.20; // Half-width of the front as a share of the sweep.
  const float scale = 2.6; // Large eddies per short side.
  float angle = 6.2831853 * pick(4u);
  vec2 wind = vec2(cos(angle), sin(angle));
  vec2 along = abs(wind.x) > abs(wind.y) ? vec2(sign(wind.x), 0.0) : vec2(0.0, sign(wind.y));
  vec2 across = vec2(-along.y, along.x);
  float tilt = dot(wind, across);
  float x = dot(uv - 0.5, along) + 0.5;
  float y = dot(uv - 0.5, across);

  // Advect a cross-section of the smoke. Each octave curls around the one before.
  float time = eased * (0.55 + 0.22 * seconds);
  float band = dot((uv - centre()) * aspect(), across) - (0.20 * tilt + 0.09 * turn()) * time;
  float roll = noiseField(vec2(scale * band, time + 0.3)) - 0.5;
  float curl = noiseField(vec2(6.1 * band + 1.4 * roll, 3.8 - time)) - 0.5;
  float wisp = noiseField(vec2(15.0 * band + 1.9 * curl, 6.2 + time)) - 0.5;
  float fine = noiseField(vec2(37.0 * band + 2.2 * wisp, 9.7 - time)) - 0.5;
  float smoke = 0.50 * roll + 0.29 * curl + 0.14 * wisp + 0.07 * fine;

  // Bend depends only on the transverse coordinate and stays below 0.25. Since
  // abs(peak'(x)) <= 4, the front crosses each row once and cannot open islands.
  float bend = ${MELT_BEND.tilt} * tilt * y + ${MELT_BEND.smoke} * smoke;
  float position = x + bend * peak(x);
  float front = mix(-softness, 1.0 + softness, eased);
  float revealed = smoothstep(-softness, softness, front - position);

  // The leading edge travels faster, stretching A downstream. Broaden its streaks
  // in the dissolving region only, keeping the revealed picture sharp.
  float veer = 0.12 * turn() * (eased - 0.5);
  vec2 flow = normalize(along + across * (0.58 * tilt + 0.52 * roll + 0.20 * curl + veer));
  vec2 drift = flow * (drag * eased * (0.60 + 0.32 * x + 0.16 * smoke)) / aspect();
  vec2 streak = drift * (0.10 + 0.35 * revealed);
  vec3 outgoing = trail(pictureA, uv - drift, streak, 0.0);
  return mix(outgoing, readPicture(pictureB, uv), revealed);
}`,

  luma: smoke + `
vec3 transition(vec2 uv) {
  const vec3 luma = vec3(0.2126, 0.7152, 0.0722); // Relative contribution of each display channel.
  const float softness = 0.13; // Eased time on each side of the burn.
  vec3 a = readPicture(pictureA, uv);
  vec3 b = readPicture(pictureB, uv);
  // Give dark details room in the ramp and break ties on a flat background.
  float light = sqrt(dot(b, luma));
  float ember = noiseField(fieldPosition(uv) * 5.0);
  float threshold = mix(1.0 - softness, softness, 0.76 * light + 0.24 * ember);
  float gap = eased - threshold;
  float burn = smoothstep(-softness, softness, gap);
  // As B's highlights ignite, retire the bright lines of A before their surrounding shadows.
  float retire = smoothstep(-softness, softness, gap + 0.42 * sqrt(dot(a, luma)) * (1.0 - light));
  float width = clamp(fwidth(gap), 0.002, 0.04);
  float rim = (1.0 - smoothstep(0.0, width, abs(gap))) * light * peak(eased);
  vec3 base = a * (1.0 - mix(eased, retire, 0.65)) + b * mix(eased, burn, 0.65);
  return mix(base, hot, 0.21 * rim);
}`,

  swirl: `
vec3 transition(vec2 uv) {
  const float twist = 2.25; // Radians at the centre. The outer picture stays legible.
  vec2 origin = centre();
  vec2 offset = (uv - origin) * aspect();
  float core = exp(-4.8 * dot(offset, offset));
  vec2 twisted = rotation(turn() * twist * core * peak(eased)) * offset;
  vec2 point = origin + twisted / aspect();
  float handover = smoothstep(0.12, 0.88, eased + 0.20 * (core - 0.5));
  return mix(readPicture(pictureA, point), readPicture(pictureB, point), handover);
}`,

  slice: `
vec3 bandColour(int band, int count, vec2 slide, vec2 uv) {
  const float duration = 0.125; // Every band takes one eighth of the transition to settle.
  const float travel = 0.11; // Slide in short sides. Keep neighbouring bands connected.
  uint key = scramble(variant() + uint(band));
  int rank = 0;
  // Rank distinct keys so every band gets a unique slot, including for non-prime counts.
  for (int i = 0; i < 16; i++) {
    if (i < count && scramble(variant() + uint(i)) < key) rank++;
  }
  float place = float(rank) / float(count - 1);
  float start = (1.0 - duration) * place * (1.0 - 0.28 * (1.0 - place));
  float t = clamp((progress - start) / duration, 0.0, 1.0);
  float left = (1.0 - t) * (1.0 - t) * (1.0 - t);
  vec2 stepSize = slide * travel * ((key & 1u) == 0u ? -1.0 : 1.0);
  vec3 before = readPicture(pictureA, uv + stepSize * (1.0 - left));
  vec3 after = readPicture(pictureB, uv - stepSize * left);
  return mix(before, after, smoothstep(0.0, 0.72, 1.0 - left));
}

vec3 transition(vec2 uv) {
  int count = 8 + int(9.0 * pick(21u));
  int orientation = int(3.0 * pick(22u));
  vec2 normal = orientation == 0 ? vec2(1.0, 0.0) : vec2(0.0, 1.0);
  if (orientation == 2) normal = normalize(vec2(turn() * (0.45 + pick(23u)), 1.0));
  vec2 slide = vec2(-normal.y, normal.x) / aspect();
  vec2 projected = normal * aspect();
  float axis = dot(uv - 0.5, projected) / (abs(projected.x) + abs(projected.y)) + 0.5;
  float strip = axis * float(count);
  float halfPixel = 0.5 * fwidth(strip);
  int band = clamp(int(floor(strip)), 0, count - 1);
  vec3 picture = bandColour(band, count, slide, uv);
  // Blend across one pixel of a diagonal cut to avoid a staircase.
  float edge = fract(strip);
  int neighbour = edge < 0.5 ? band - 1 : band + 1;
  float distanceToEdge = min(edge, 1.0 - edge);
  if (distanceToEdge < halfPixel && neighbour >= 0 && neighbour < count) {
    float coverage = smoothstep(-halfPixel, halfPixel, distanceToEdge);
    picture = mix(bandColour(neighbour, count, slide, uv), picture, coverage);
  }
  return picture;
}`,

  whip: shutter + `
vec3 transition(vec2 uv) {
  const float ramp = 0.075; // Fraction of the path over which the camera gathers speed.
  const float shutterWidth = 0.075; // Travel in screen widths at peak speed.
  float pan = eased * eased / (eased + ramp * (1.0 - eased));
  float arc = turn() * (0.014 + 0.021 * pick(4u));
  float slope = arc * 4.0 * (1.0 - 2.0 * pan);
  vec2 path = vec2(direction * pan, arc * peak(pan) / aspect().y);
  vec2 streak = vec2(direction, slope / aspect().y) * (shutterWidth * peak(pan) * (1.35 - pan));
  vec2 a = uv + path;
  vec2 b = a - vec2(direction, 0.0);
  float seam = direction * (a.x - 0.5) - 0.5 + arc * peak(pan) * (uv.y - 0.5) / aspect().x;
  float feather = max(0.0001, 0.075 * peak(pan));
  if (seam <= -feather) return trail(pictureA, a, streak, 0.0);
  if (seam >= feather) return trail(pictureB, b, streak, 0.0);
  return mix(trail(pictureA, a, streak, 0.0), trail(pictureB, b, streak, 0.0), smoothstep(-feather, feather, seam));
}`,
};

/** One program per style. Exact endpoints also cover the handover between a canvas and a held mix. */
export function transitionShader(style: TransitionStyle): string {
  return common + styles[style] + `
void main() {
  vec2 uv = gl_FragCoord.xy / resolution;
  vec3 colour;
  if (progress <= 0.0) colour = endpoint(pictureA, uv);
  else if (progress >= 1.0) colour = endpoint(pictureB, uv);
  else colour = transition(uv);
  fragColor = vec4(colour, 1.0);
}`;
}
