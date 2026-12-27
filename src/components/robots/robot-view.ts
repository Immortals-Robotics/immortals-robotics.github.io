// The interactive robot on the Robots page: a small WebGL2 renderer, no dependencies.
// A model is a gzipped file: header length (u32), JSON header, then vertex planes, index planes and
// a 64 x 64 floor shade, all read by `load`. Occlusion is baked per vertex.
// Units are millimetres: x to the robot's right seen from behind, y up, z to its rear.

import letteringUrl from '../../assets/fonts/robot-lettering.woff2?url';

type Vec = [number, number, number];
type Unit = { name: string; first: number; count: number; base: number; at?: number[][]; radius?: number };
type Header = { units: Unit[]; vertices: number; indices: number; floor: number; ball: Vec };
type Model = Header & { vao: WebGLVertexArrayObject; shade: WebGLTexture };
export type ViewName = 'whole' | 'wheels' | 'dribbler' | 'kicker' | 'electronics';

const GROUPS = ['cover', 'top', 'power', 'chassis', 'drive', 'wheel', 'dribbler', 'roller', 'kicker', 'plunger'] as const;
type Group = (typeof GROUPS)[number];
const UNIT = 1 / 32; // mm per position step, as in the model files
const GEAR = 49 / 12; // motor turns per wheel turn
const BALL = 21.5;
const CHANGE = 0.6; // seconds from one view to the next, like the page's background

// Same order as `colours` in the model header: linear-light rgb and how metallic.
const PALETTE = [
  [0.56, 0.6, 0.62, 0.9], // alloy
  [0.055, 0.065, 0.07, 0.6], // dark
  [0.012, 0.013, 0.014, 0], // rubber
  [0.012, 0.13, 0.075, 0.1], // board
  [0.014, 0.016, 0.018, 0.15], // chip
  [0.02, 0.1, 0.3, 0.2], // cell
  [0.009, 0.01, 0.011, 0.05], // cover
  [0.62, 0.4, 0.13, 0.9], // brass
  [0.5, 0.19, 0.08, 0.8], // copper
  [1, 0.15, 0.013, 0], // roller, the ball's orange
  [0.5, 0.52, 0.5, 0], // print
  [0.01, 0.012, 0.014, 0.4], // lens
  [0.3, 0.7, 0.62, 2], // glow: shines by itself
].flat();

interface View {
  yaw: number;
  pitch: number;
  /** Half height of what should fit, mm. */
  size: number;
  /** Half width of what should fit, mm. About the same as `size` if left out. */
  side?: number;
  look: Vec;
  /** Groups that are lifted (mm) or see-through (0 to 1). */
  lift?: Partial<Record<Group, number>>;
  fade?: Partial<Record<Group, number>>;
  /** How far the wheels are pulled out, mm. */
  out?: number;
}

const GONE = { cover: 0 };
const VIEWS: Record<ViewName, View> = {
  whole: { yaw: 2.55, pitch: 0.42, size: 118, look: [0, 58, 0] },
  wheels: {
    yaw: 2.35, pitch: 0.62, size: 134, side: 180, look: [0, 26, 0], out: 26,
    lift: { cover: 120, top: 60, power: 40 }, fade: { ...GONE, top: 0, power: 0, dribbler: 0.12, roller: 0.12, kicker: 0.12, plunger: 0.12 },
  },
  dribbler: {
    yaw: 2.3, pitch: 0.3, size: 62, look: [0, 24, -72],
    lift: { cover: 120, top: 60, power: 30 }, fade: { ...GONE, top: 0, power: 0, kicker: 0.25, plunger: 0.25, drive: 0.12, wheel: 0.12, chassis: 0.3 },
  },
  kicker: {
    yaw: 1.98, pitch: 0.5, size: 84, look: [0, 10, -48],
    lift: { cover: 120, top: 60, power: 30 }, fade: { ...GONE, top: 0, power: 0, dribbler: 0.1, roller: 0.1, drive: 0, wheel: 0, chassis: 0.16 },
  },
  electronics: {
    yaw: 2.65, pitch: 0.5, size: 150, look: [0, 92, 0],
    lift: { cover: 150, top: 78, power: 30 }, fade: { ...GONE },
  },
};

// ---------- Shaders ----------

const VERTEX = `#version 300 es
layout(location=0) in vec3 position;
layout(location=1) in vec2 oct;
layout(location=2) in vec2 bake; // occlusion, colour index
uniform mat4 view, model;
uniform vec3 scale; // per axis size of a position step
uniform vec4 palette[13];
out vec3 at, normal;
out vec4 paint;
out float ao;
void main() {
  vec3 n = vec3(oct, 1. - abs(oct.x) - abs(oct.y));
  if (n.z < 0.) n.xy = (1. - abs(n.yx)) * vec2(n.x < 0. ? -1. : 1., n.y < 0. ? -1. : 1.);
  vec4 p = model * vec4(position * scale, 1.);
  at = p.xyz;
  normal = mat3(model) * n;
  ao = bake.x;
  paint = palette[int(bake.y * 255. + .5)];
  gl_Position = view * p;
}`;

const FRAGMENT = `#version 300 es
precision highp float;
in vec3 at, normal;
in vec4 paint;
in float ao;
uniform vec3 eye;
uniform float alpha;
uniform float night; // 0 in the hall, 1 in the dark studio
uniform vec2 turn; // sine and cosine of the camera's bearing
out vec4 colour;
// A hall with a bright ceiling and lamps in rows, above a green carpet.
vec3 hall(vec3 d) {
  float up = d.y;
  vec3 c = mix(vec3(.012, .16, .14), vec3(.42, .47, .5), smoothstep(-.25, .5, up));
  float rows = smoothstep(.55, .8, up) * smoothstep(.35, .65, .5 + .5 * sin(5. * d.x / max(up, .2) + 1.));
  return c + 1.5 * rows;
}
// One lamp as a soft lobe about a direction; rough surfaces see it wider and weaker.
vec3 lamp(vec3 d, vec3 at, float sharp, vec3 c) { return c * exp(sharp * (dot(d, normalize(at)) - 1.)); }
// A dark studio that turns with the camera: x right, y up, z towards the viewer. Two strips behind the robot
// draw its edges, one lamp far behind grazes the roof, the rest lift wheels and dribbler.
vec3 studio(vec3 d, float s) {
  vec3 white = vec3(.86, 1., 1.);
  return lamp(d, vec3(-.78, .2, -.6), 15. * s, 8. * white) + lamp(d, vec3(.86, .28, -.46), 18. * s, 8. * white)
    + lamp(d, vec3(-.4, .5, -.8), 8. * s, 1.2 * white) + lamp(d, vec3(.85, .3, .42), 7. * s, .3 * white)
    + lamp(d, vec3(-.85, .2, .5), 7. * s, .24 * white) + lamp(d, vec3(.62, .75, .05), 16. * s, 2.2 * white)
    + vec3(.003, .03, .026) * smoothstep(.25, -.5, d.y);
}
void main() {
  vec3 n = normalize(normal), v = normalize(eye - at);
  float away = dot(n, v); // smoothed normals tip over the horizon a little at outlines; only a real back side is turned round
  if (away < 0.) n = away > -.3 ? normalize(n - v * away) : -n;
  vec3 sun = normalize(vec3(-.45, .8, -.6));
  float metal = paint.a, shade = ao * ao * (3. - 2. * ao);
  float key = max(dot(n, sun), 0.) * smoothstep(.15, .75, ao);
  vec3 sky = mix(vec3(.03, .3, .26), vec3(.85, .92, .95), .5 + .5 * n.y);
  vec3 light = sky * mix(shade, 1., .08) + 1.7 * key;
  float edge = pow(1. - max(dot(n, v), 0.), 5.);
  vec3 mirror = hall(reflect(-v, n)) * mix(shade, 1., .15);
  vec3 gloss = mix(vec3(.04), paint.rgb, metal);
  gloss += (1. - gloss) * edge * .55;
  float spot = pow(max(dot(n, normalize(sun + v)), 0.), mix(28., 60., metal)) * key;
  vec3 c = paint.rgb * light * mix(1., .38, metal) + gloss * (mirror * 1.15 + spot * 1.6);
  if (night > 0.) {
    mat3 rig = mat3(turn.y, 0., turn.x, 0., 1., 0., -turn.x, 0., turn.y);
    vec3 r = rig * reflect(-v, n), m = rig * n;
    float open = smoothstep(.1, .75, ao), f = pow(1. - max(dot(n, v), 0.), 5.);
    vec3 f0 = mix(vec3(.045), paint.rgb * .4, min(metal, 1.));
    vec3 dark = (f0 + (1. - f0) * f) * studio(r, 1.) * open;
    dark += paint.rgb * mix(.35, .02, min(metal, 1.)) * studio(m, .22) * open;
    dark *= mix(.45, 1., smoothstep(0., 75., at.y)); // the floor swallows the light
    if (metal > 1.) dark = paint.rgb;
    c = mix(c, dark, night);
  } else if (metal > 1.) c = paint.rgb;
  c = c * (1. + c * .12) / (1. + c * .55); // soft shoulder
  c = mix(12.92 * c, 1.055 * pow(max(c, vec3(1e-5)), vec3(1. / 2.4)) - .055, step(.0031308, c));
  colour = vec4(c * alpha, alpha);
}`;

const FLAT_VERTEX = `#version 300 es
layout(location=0) in vec2 corner;
uniform mat4 view, model;
out vec2 uv;
void main() { uv = corner * .5 + .5; gl_Position = view * model * vec4(corner, 0., 1.); }`;

const FLAT_FRAGMENT = `#version 300 es
precision highp float;
in vec2 uv;
uniform sampler2D image;
uniform vec4 tint;
uniform int kind; // 0 floor shade, 1 disc, 2 lettering, 3 arrow, 4 soft spot, 5 pool of light, 6 a whole picture
out vec4 colour;
void main() {
  if (kind == 6) { colour = texture(image, uv) * tint.a; return; }
  float a;
  vec2 p = uv * 2. - 1.;
  if (kind == 0) a = 1. - texture(image, uv).r;
  else if (kind == 1) a = clamp((1. - length(p)) / fwidth(length(p)), 0., 1.);
  else if (kind == 2) a = texture(image, uv).a;
  else if (kind == 3) {
    float d = min(p.y > .3 ? (1. - p.y) * .75 - abs(p.x) : .2 - abs(p.x), p.y + 1.);
    a = clamp(d / fwidth(d) + .5, 0., 1.);
  } else if (kind == 5) a = pow(max(1. - dot(p, p), 0.), 2.);
  else a = pow(max(1. - length(p), 0.), 1.5);
  a *= tint.a;
  colour = vec4(tint.rgb * a, a);
}`;

// ---------- Matrices, column major ----------

type Mat = Float32Array;
/** Rigid placement from three axes and an origin. */
const place = (x: Vec, y: Vec, z: Vec, o: Vec): Mat => new Float32Array([...x, 0, ...y, 0, ...z, 0, ...o, 1]);
const WHOLE = place([1, 0, 0], [0, 1, 0], [0, 0, 1], [0, 0, 0]);
const cross = (a: Vec, b: Vec): Vec => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: Vec): Vec => {
  const l = Math.hypot(...a);
  return [a[0] / l, a[1] / l, a[2] / l];
};
function times(a: Mat, b: Mat): Mat {
  const m = new Float32Array(16);
  for (let c = 0; c < 4; c++)
    for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) m[4 * c + r] += a[4 * k + r] * b[4 * c + k];
  return m;
}
/** Turn by an angle about an axis through the origin, then move. */
function spin([x, y, z]: Vec, angle: number, o: Vec): Mat {
  const s = Math.sin(angle), c = Math.cos(angle), t = 1 - c;
  return place(
    [t * x * x + c, t * x * y + s * z, t * x * z - s * y],
    [t * x * y - s * z, t * y * y + c, t * y * z + s * x],
    [t * x * z + s * y, t * y * z - s * x, t * z * z + c],
    o,
  );
}

// ---------- Loading ----------

async function load(gl: WebGL2RenderingContext, url: string): Promise<Model> {
  const reply = await fetch(url);
  if (!reply.ok || !reply.body) throw new Error(`${url}: ${reply.status}`);
  const raw = new Uint8Array(await new Response(reply.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
  const size = new DataView(raw.buffer).getUint32(0, true);
  const head: Header = JSON.parse(new TextDecoder().decode(raw.subarray(4, 4 + size)));
  const n = head.vertices, m = head.indices;
  let from = 4 + size;

  // Vertex: 3 x i16 position, 2 x i8 normal, u8 occlusion, u8 colour. Planes of differences in the file.
  const bytes = new DataView(new ArrayBuffer(12 * n));
  for (let axis = 0; axis < 3; axis++, from += 2 * n)
    for (let i = 0, v = 0; i < n; i++) bytes.setInt16(12 * i + 2 * axis, (v = (v + raw[from + i] + (raw[from + n + i] << 8)) & 0xffff), true);
  for (let axis = 0; axis < 2; axis++, from += n)
    for (let i = 0, v = 0; i < n; i++) bytes.setInt8(12 * i + 8 + axis, (v = (v + raw[from + i]) & 0xff));
  for (let k = 0; k < 2; k++, from += n) for (let i = 0; i < n; i++) bytes.setUint8(12 * i + 10 + k, raw[from + i]);

  const index = new Uint32Array(m);
  for (const u of head.units)
    for (let i = u.first, v = 0; i < u.first + u.count; i++) {
      const d = raw[from + i] | (raw[from + m + i] << 8) | (raw[from + 2 * m + i] << 16);
      v += d & 1 ? -(d + 1) / 2 : d / 2;
      index[i] = v + u.base;
    }
  from += 3 * m;

  const vao = gl.createVertexArray()!;
  gl.bindVertexArray(vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, bytes, gl.STATIC_DRAW);
  gl.vertexAttribPointer(0, 3, gl.SHORT, false, 12, 0);
  gl.vertexAttribPointer(1, 2, gl.BYTE, true, 12, 8);
  gl.vertexAttribPointer(2, 2, gl.UNSIGNED_BYTE, true, 12, 10);
  for (let i = 0; i < 3; i++) gl.enableVertexAttribArray(i);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, index, gl.STATIC_DRAW);
  gl.bindVertexArray(null);

  const shade = gl.createTexture()!;
  gl.bindTexture(gl.TEXTURE_2D, shade);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, 64, 64, 0, gl.RED, gl.UNSIGNED_BYTE, raw.subarray(from, from + 4096));
  smooth(gl);
  return { ...head, vao, shade };
}

function smooth(gl: WebGL2RenderingContext) {
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
}

/** A golf ball: a sphere whose vertices are pushed in around evenly spread dimples. */
function golfBall(gl: WebGL2RenderingContext) {
  const DIMPLES = 260, ROWS = 120, COLS = 240;
  const centres = Array.from({ length: DIMPLES }, (_, i): Vec => {
    const y = 1 - (2 * i + 1) / DIMPLES, r = Math.sqrt(1 - y * y), a = i * 2.399963;
    return [r * Math.cos(a), y, r * Math.sin(a)];
  });
  const wide = 0.098, bytes = new DataView(new ArrayBuffer(12 * (ROWS + 1) * (COLS + 1)));
  const index: number[] = [];
  for (let i = 0; i <= ROWS; i++)
    for (let j = 0; j <= COLS; j++) {
      const t = (i * Math.PI) / ROWS, f = (j * 2 * Math.PI) / COLS;
      const p: Vec = [Math.sin(t) * Math.cos(f), Math.cos(t), Math.sin(t) * Math.sin(f)];
      let near = centres[0], best = -1;
      // Dimples are sorted by height, so only a band of them can be near.
      const mid = ((1 - p[1]) * DIMPLES) / 2;
      for (let k = Math.max(0, Math.floor(mid - 34)); k < Math.min(DIMPLES, mid + 34); k++) {
        const c = centres[k], d = p[0] * c[0] + p[1] * c[1] + p[2] * c[2];
        if (d > best) (best = d), (near = c);
      }
      const off = Math.acos(Math.min(best, 1)) / wide, inside = off < 1 ? 1 - off * off : 0;
      const tilt = off < 1 ? off * 0.42 : 0;
      // Inside a dimple the surface leans towards its middle.
      const pull: Vec = [near[0] - p[0] * best, near[1] - p[1] * best, near[2] - p[2] * best], l = Math.hypot(...pull) || 1;
      const n = unit([p[0] + (tilt * pull[0]) / l, p[1] + (tilt * pull[1]) / l, p[2] + (tilt * pull[2]) / l]);
      const s = Math.abs(n[0]) + Math.abs(n[1]) + Math.abs(n[2]), at = 12 * (i * (COLS + 1) + j);
      let x = n[0] / s, y = n[1] / s;
      if (n[2] < 0) [x, y] = [(1 - Math.abs(y)) * (x < 0 ? -1 : 1), (1 - Math.abs(x)) * (y < 0 ? -1 : 1)];
      p.forEach((v, k) => bytes.setInt16(at + 2 * k, Math.round((v * (BALL - 0.35 * inside)) / UNIT), true));
      bytes.setInt8(at + 8, Math.round(x * 127));
      bytes.setInt8(at + 9, Math.round(y * 127));
      bytes.setUint8(at + 10, 235 - 70 * inside);
      bytes.setUint8(at + 11, 9);
      if (i < ROWS && j < COLS) {
        const a = i * (COLS + 1) + j, b = a + COLS + 1;
        index.push(a, a + 1, b, b, a + 1, b + 1);
      }
    }
  const vao = gl.createVertexArray()!;
  gl.bindVertexArray(vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, bytes, gl.STATIC_DRAW);
  gl.vertexAttribPointer(0, 3, gl.SHORT, false, 12, 0);
  gl.vertexAttribPointer(1, 2, gl.BYTE, true, 12, 8);
  gl.vertexAttribPointer(2, 2, gl.UNSIGNED_BYTE, true, 12, 10);
  for (let i = 0; i < 3; i++) gl.enableVertexAttribArray(i);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint32Array(index), gl.STATIC_DRAW);
  gl.bindVertexArray(null);
  return { vao, count: index.length };
}

function program(gl: WebGL2RenderingContext, vertex: string, fragment: string) {
  const p = gl.createProgram()!;
  for (const [kind, text] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]] as const) {
    const s = gl.createShader(kind)!;
    gl.shaderSource(s, text);
    gl.compileShader(s);
    gl.attachShader(p, s);
  }
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS))
    throw new Error(gl.getProgramInfoLog(p) || gl.getAttachedShaders(p)!.map((s) => gl.getShaderInfoLog(s)).join());
  return { p, u: (name: string) => gl.getUniformLocation(p, name) };
}

// ---------- The viewer ----------

export interface Robot {
  url: string;
  /** Height of the marker dots, mm. */
  dots: number;
  /** z of the cover's flat front and height of the lettering on it, mm, where there is any. */
  front?: number;
  letters?: number;
  /** Shown in the dark, lit from behind. The page's background has to go dark with it. */
  night?: boolean;
}

export interface RobotView {
  show(robot: Robot, view: ViewName): Promise<void>;
}

const rgb = (hex: string): Vec => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as Vec;

export function robotView(canvas: HTMLCanvasElement): RobotView {
  const gl = canvas.getContext('webgl2', { antialias: false, depth: false, alpha: true, premultipliedAlpha: true });
  if (!gl) throw new Error('No WebGL2');
  const solid = program(gl, VERTEX, FRAGMENT), flat = program(gl, FLAT_VERTEX, FLAT_FRAGMENT);
  const su = Object.fromEntries(['view', 'model', 'scale', 'eye', 'alpha', 'night', 'turn'].map((n) => [n, solid.u(n)]));
  const fu = Object.fromEntries(['view', 'model', 'tint', 'kind'].map((n) => [n, flat.u(n)]));
  gl.useProgram(solid.p);
  gl.uniform4fv(solid.u('palette'), PALETTE);
  gl.uniform3f(su.scale, UNIT, UNIT, UNIT);

  const quad = gl.createVertexArray()!;
  gl.bindVertexArray(quad);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  gl.enableVertexAttribArray(0);
  gl.bindVertexArray(null);
  const ball = golfBall(gl);

  const style = getComputedStyle(canvas);
  const token = (name: string) => rgb(style.getPropertyValue(name).trim());
  const marks = { p: token('--mark-pink'), g: token('--mark-green'), team: token('--mark-blue') };
  // Robot 5, as in the photo at the top of the home page: front left, front right, back left, back right.
  const DOTS: [number, number, number, Vec][] = [
    [0, 0, 25, marks.team], [-54.8, -35, 20, marks.g], [54.8, -35, 20, marks.p], [-35, 54.8, 20, marks.p], [35, 54.8, 20, marks.g],
  ];

  // Pictures are drawn into `drawn`, 4 samples a pixel, resolved into `copied` and mixed on the canvas.
  const drawn = gl.createFramebuffer()!, copy = gl.createFramebuffer()!, copied = gl.createTexture()!;
  const [paint, depth] = [gl.createRenderbuffer()!, gl.createRenderbuffer()!];
  const resize = (w: number, h: number) => {
    [canvas.width, canvas.height] = [w, h];
    const samples = Math.min(4, gl.getParameter(gl.MAX_SAMPLES));
    gl.bindFramebuffer(gl.FRAMEBUFFER, drawn);
    for (const [buffer, format, at] of [[paint, gl.RGBA8, gl.COLOR_ATTACHMENT0], [depth, gl.DEPTH_COMPONENT24, gl.DEPTH_ATTACHMENT]] as const) {
      gl.bindRenderbuffer(gl.RENDERBUFFER, buffer);
      gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, format, w, h);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, at, gl.RENDERBUFFER, buffer);
    }
    gl.bindTexture(gl.TEXTURE_2D, copied);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.bindFramebuffer(gl.FRAMEBUFFER, copy);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, copied, 0);
  };

  const letters = gl.createTexture()!;
  // The nine letters on the real shells, which don't use the site's font.
  const lettering = new FontFace('Robot lettering', `url(${letteringUrl})`, { weight: '500 800' });
  document.fonts.add(lettering);
  lettering.load().catch(() => {}).then(() => {
    const c = Object.assign(document.createElement('canvas'), { width: 1024, height: 160 }), g = c.getContext('2d')!;
    g.font = '600 124px "Robot lettering", sans-serif';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillStyle = '#fff';
    g.fillText('IMMORTALS', 512, 86, 1000);
    gl.bindTexture(gl.TEXTURE_2D, letters);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, c);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    smooth(gl);
    wake();
  });

  // Everything that eases is one number in `now`, moving towards `goal`.
  // A change of view takes them from `from` in CHANGE seconds; `phase` runs from 0 to 1. Turning by hand comes after that.
  const now: Record<string, number> = {}, goal: Record<string, number> = {};
  let from: Record<string, number> = {}, phase = 1;
  // What is shown: normally one picture. A change draws the old and the new one, with the same camera, and mixes them,
  // so that every pixel goes evenly from one to the other. Fading single parts can't do that: whichever is in front,
  // see-through or not, hides or shows the ones behind it at once.
  type Picture = { model: Model; robot: Robot; name: ViewName; since: number; share: number; from: number; to: number };
  let pictures: Picture[] = [];
  let model: Model | undefined, robot: Robot | undefined, name: ViewName = 'whole';
  const loaded = new Map<string, Promise<Model>>();
  const still = matchMedia('(prefers-reduced-motion: reduce)');
  let clock = 0, last = 0, frame = 0, visible = true, touched = false, framed = false;
  const angle = { wheel: [0, 0, 0, 0], roller: 0, ball: 0 };

  // On wide screens the text takes the left and the list of parts, which is narrower, the right,
  // so the picture's middle moves right by this share of half the width.
  const shift = () => (canvas.clientWidth >= 980 ? 0.16 : 0);

  function aim(view: View) {
    from = { ...now };
    phase = 0;
    let next = pictures.find((p) => p.model === model && p.name === name);
    if (!next) pictures.push((next = { model: model!, robot: robot!, name, since: clock, share: pictures.length ? 0 : 1, from: 0, to: 1 }));
    for (const p of pictures) [p.from, p.to] = [p.share, p === next ? 1 : 0];
    // Turn the short way round.
    goal.yaw = view.yaw + 2 * Math.PI * Math.round(((now.yaw ?? view.yaw) - view.yaw) / (2 * Math.PI));
    goal.pitch = view.pitch;
    goal.size = view.size;
    goal.side = view.side ?? view.size * 1.09;
    view.look.forEach((v, i) => (goal['look' + i] = v));
    goal.out = view.out ?? 0;
    goal.night = robot?.night ? 1 : 0;
    goal.arrow = name === 'wheels' ? 1 : 0;
    for (const g of GROUPS) goal['lift' + g] = view.lift?.[g] ?? 0;
  }

  function wake() {
    if (!frame && visible && model) frame = requestAnimationFrame(draw);
  }

  function draw(time: number) {
    frame = 0;
    if (!model || !robot || !gl) return;
    const step = Math.min((time - last) / 1000, 0.05);
    last = time;
    const moving = !still.matches;
    if (moving) clock += step;
    let settled = true;
    phase = still.matches ? 1 : Math.min(1, phase + step / CHANGE);
    const ease = still.matches ? 1 : 1 - Math.exp(-step * 6), along = phase * phase * (3 - 2 * phase);
    if (name === 'whole' && moving && !touched) goal.yaw += step * 0.22;
    for (const k in goal) {
      now[k] ??= goal[k];
      if (phase < 1) now[k] = (from[k] ?? goal[k]) + (goal[k] - (from[k] ?? goal[k])) * along;
      else now[k] += (goal[k] - now[k]) * ease;
      if (phase < 1 || Math.abs(goal[k] - now[k]) > 1e-3) settled = false;
      else now[k] = goal[k];
    }
    for (const p of pictures) p.share = p.from + (p.to - p.from) * phase;
    pictures = pictures.filter((p) => p.share > 0 || p.to);

    // The robot is asked to drive in a slowly turning direction; each wheel takes its share of it.
    const heading = (p: Picture) => (clock - p.since) * 0.55 + Math.PI, drive = heading(pictures[pictures.length - 1]);
    const wheels = model.units.find((u) => u.name === 'wheel')!.at!, speed = now.arrow * 330;
    if (moving) {
      wheels.forEach(([, , , ax, , az], i) => {
        const rolling = Math.cos(drive) * ax - Math.sin(drive) * az; // the share along the wheel's own rolling direction
        angle.wheel[i] += (step * speed * rolling) / 30.2;
      });
      if (name === 'dribbler') {
        // The bar turns one way, so the ball turns the other: towards the robot.
        angle.roller += step * 26;
        angle.ball += (step * 26 * 7) / BALL;
      }
    }

    // Camera
    const ratio = Math.min(devicePixelRatio, 2), w = Math.round(canvas.clientWidth * ratio), h = Math.round(canvas.clientHeight * ratio);
    if (!w || !h) return;
    if (canvas.width !== w || canvas.height !== h || !framed) resize(w, h), (framed = true);
    const wide = w / h, aside = shift();
    const fov = 0.42, fit = Math.max(now.size, now.side / (wide * (1 - 1.9 * aside))); // the list takes its share on the right too
    const far = fit / Math.tan(fov / 2), cp = Math.cos(now.pitch);
    const back: Vec = [Math.sin(now.yaw) * cp, Math.sin(now.pitch), Math.cos(now.yaw) * cp];
    const look: Vec = [now.look0, now.look1, now.look2];
    const eye: Vec = [look[0] + back[0] * far, look[1] + back[1] * far, look[2] + back[2] * far];
    const right = unit(cross([0, 1, 0], back)), up = cross(back, right);
    const dot = (a: Vec, b: Vec) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    const turn = new Float32Array([right[0], up[0], back[0], 0, right[1], up[1], back[1], 0, right[2], up[2], back[2], 0, -dot(right, eye), -dot(up, eye), -dot(back, eye), 1]);
    const near = far * 0.3, end = far * 3, f = 1 / Math.tan(fov / 2);
    const view = times(new Float32Array([f / wide, 0, 0, 0, 0, f, 0, 0, -aside, 0, (end + near) / (near - end), -1, 0, 0, (2 * end * near) / (near - end), 0]), turn);

    gl.viewport(0, 0, w, h);
    gl.clearColor(0, 0, 0, 0);
    gl.enable(gl.BLEND);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.clear(gl.COLOR_BUFFER_BIT);

    const sheet = (kind: number, m: Mat, tint: Vec, a: number, image?: WebGLTexture, view_ = view) => {
      if (a <= 0.004) return;
      gl.useProgram(flat.p);
      gl.bindVertexArray(quad);
      gl.uniformMatrix4fv(fu.view, false, view_);
      gl.uniformMatrix4fv(fu.model, false, m);
      gl.uniform4f(fu.tint, ...tint, a);
      gl.uniform1i(fu.kind, kind);
      if (image) gl.bindTexture(gl.TEXTURE_2D, image);
      gl.depthMask(false);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      gl.depthMask(true);
    };
    const picture = (p: Picture, withBall: boolean, hit: number, roll: number) => {
      const { model, robot, name } = p;
      const floor = model.floor, lie = (x: number, z: number, r: number, turned = 0): Mat => {
        const s = Math.sin(turned) * r, c = Math.cos(turned) * r;
        return place([c, 0, s], [s, 0, -c], [0, 1, 0], [x, floor, z]);
      };
      // Floor first. In the dark it is a pool of light around the robot, a little behind it.
      const pool = lie(-Math.sin(now.yaw) * 130, -Math.cos(now.yaw) * 130, 300);
      sheet(5, pool, [0.1, 0.34, 0.31], 0.9 * now.night);
      // The baked shade has z down its rows, so its quad is laid the other way up.
      sheet(0, place([150, 0, 0], [0, 0, 150], [0, 1, 0], [0, floor, 0]), [0, 0.03, 0.03], 0.85, model.shade);
      // Straight ahead is -z; `drive` counts from +z.
      const drive = heading(p);
      sheet(3, place([-26 * Math.cos(drive), 0, 26 * Math.sin(drive)], [40 * Math.sin(drive), 0, 40 * Math.cos(drive)], [0, 1, 0],
        [142 * Math.sin(drive), floor, 142 * Math.cos(drive)]), [1, 1, 1], name === 'wheels' ? now.arrow : 0);
      const bz = model.ball[2] - roll;
      if (withBall) sheet(4, lie(0, bz, 34), [0, 0.03, 0.03], 0.75);

      // Parts: solid ones first, then the see-through ones, laid down in depth before colour, so that only their front shows.
      const parts: { m: Mat; first: number; count: number; a: number; vao: WebGLVertexArrayObject }[] = [];
      for (const u of model.units) {
        const g = (u.name === 'pinion' ? 'drive' : u.name.startsWith('gear') ? 'roller' : u.name) as Group;
        const lift = now['lift' + g], a = VIEWS[name].fade?.[g] ?? 1;
        if (!a) continue;
        const add = (m: Mat) => parts.push({ m, first: u.first, count: u.count, a, vao: model.vao });
        if (u.name === 'wheel') {
          const [, , , ax0, , az0] = u.at![0];
          u.at!.forEach(([x, y, z, ax, , az], i) => {
            const about = Math.atan2(ax, az) - Math.atan2(ax0, az0);
            add(times(spin([ax, 0, az], angle.wheel[i], [x + ax * now.out, y, z + az * now.out]), spin([0, 1, 0], about, [0, 0, 0])));
          });
        } else if (u.name === 'pinion') {
          const [, , , ax0, , az0] = u.at![0];
          u.at!.forEach(([x, y, z, ax, , az], i) => {
            const about = Math.atan2(ax, az) - Math.atan2(ax0, az0);
            add(times(spin([ax, 0, az], angle.wheel[i] * GEAR, [x, y, z]), spin([0, 1, 0], about, [0, 0, 0])));
          });
        } else if (u.at) {
          const [x, y, z] = u.at[0];
          // Neighbouring gears turn against each other; the last one sits on the roller.
          const gears = model.units.filter((v) => v.radius), own = gears.indexOf(u), end_ = gears.length - 1;
          const ratio = own < 0 ? 1 : ((end_ - own) % 2 ? -1 : 1) * (gears[end_].radius! / u.radius!);
          add(spin([1, 0, 0], -angle.roller * ratio, [x, y + lift, z]));
        } else add(place([1, 0, 0], [0, 1, 0], [0, 0, 1], [0, lift, u.name === 'plunger' ? -hit * 24 : 0]));
      }
      if (withBall)
        parts.push({ m: spin([1, 0, 0], angle.ball - roll / BALL, [0, model.ball[1], bz]), first: 0, count: ball.count, a: 1, vao: ball.vao });
      gl.useProgram(solid.p);
      gl.uniformMatrix4fv(su.view, false, view);
      gl.uniform3f(su.eye, ...eye);
      gl.uniform1f(su.night, now.night);
      gl.uniform2f(su.turn, Math.sin(now.yaw), Math.cos(now.yaw));
      const put = (part: (typeof parts)[number]) => {
        gl.bindVertexArray(part.vao);
        gl.uniformMatrix4fv(su.model, false, part.m);
        gl.uniform1f(su.alpha, part.a);
        gl.drawElements(gl.TRIANGLES, part.count, gl.UNSIGNED_INT, 4 * part.first);
      };
      const clear = parts.filter((part) => part.a < 1);
      parts.filter((part) => part.a === 1).forEach(put);
      gl.depthFunc(gl.LEQUAL);
      gl.colorMask(false, false, false, false);
      clear.forEach(put);
      gl.colorMask(true, true, true, true);
      clear.forEach(put);
      gl.depthFunc(gl.LESS);

      // Marker dots and name on the cover
      if (VIEWS[name].fade?.cover === 0) return;
      const top = robot.dots + now.liftcover;
      const dim = 1 - 0.38 * now.night;
      for (const [x, z, r, c] of DOTS)
        sheet(1, place([r, 0, 0], [0, 0, -r], [0, 1, 0], [x, top, z]), c.map((v) => v * dim) as Vec, 1);
      if (robot.letters && robot.front)
        sheet(2, place([-46, 0, 0], [0, 7.2, 0], [0, 0, -1], [0, robot.letters + now.liftcover, robot.front]), [0.9, 0.93, 0.93], 1, letters);
    };

    for (const p of pictures) {
      // Kick, let the ball roll away, bring the next one: 2.8 s. The ball comes and goes as the pictures do, mixed in.
      const time = clock - p.since, kicks = p.name === 'kicker', beat = kicks && moving ? time % 2.8 : 0;
      const hit = beat > 1 && beat < 1.6 ? Math.min((beat - 1) / 0.05, 1) * (1 - Math.max(0, Math.min((beat - 1.12) / 0.4, 1))) : 0;
      const away = beat > 1.045 ? beat - 1.045 : 0, roll = 420 * (1 - Math.exp(-away * 2.6));
      const seen = away ? Math.max(0, 1 - away / 1.1) : time > 2.8 && beat < 0.35 ? beat / 0.35 : 1;
      const part = kicks || p.name === 'dribbler' ? seen : 0;
      for (const [withBall, share] of [[false, p.share * (1 - part)], [true, p.share * part]] as const) {
        if (share < 0.002) continue;
        gl.bindFramebuffer(gl.FRAMEBUFFER, drawn);
        gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
        gl.enable(gl.DEPTH_TEST);
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        picture(p, withBall, hit, roll);
        gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, copy);
        gl.blitFramebuffer(0, 0, w, h, 0, 0, w, h, gl.COLOR_BUFFER_BIT, gl.NEAREST);
        gl.invalidateFramebuffer(gl.READ_FRAMEBUFFER, [gl.COLOR_ATTACHMENT0, gl.DEPTH_ATTACHMENT]);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.disable(gl.DEPTH_TEST);
        gl.blendFunc(gl.ONE, gl.ONE);
        sheet(6, WHOLE, [0, 0, 0], share, copied, WHOLE);
      }
    }

    if (!settled || (moving && (name !== 'electronics') && !(name === 'whole' && touched))) wake();
  }

  // ---------- Turning it by hand ----------
  let px = 0, py = 0;
  canvas.addEventListener('pointerdown', (e) => {
    canvas.setPointerCapture(e.pointerId);
    [px, py, touched] = [e.clientX, e.clientY, true];
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!canvas.hasPointerCapture(e.pointerId)) return;
    goal.yaw -= (e.clientX - px) * 0.008;
    goal.pitch = Math.max(0.03, Math.min(1.5, goal.pitch + (e.clientY - py) * 0.006));
    [px, py] = [e.clientX, e.clientY];
    wake();
  });
  // A finger on the robot turns it both ways; beside it, and on phones, where the robot fills the width, swiping up or
  // down still scrolls the page.
  canvas.addEventListener('touchstart', (e) => {
    const box = canvas.getBoundingClientRect(), t = e.touches[0];
    const x = t.clientX - box.left - (box.width / 2) * (1 + shift()), y = t.clientY - box.top - box.height / 2;
    if (box.width >= 700 && e.touches.length === 1 && Math.hypot(x, y) < box.height * 0.45) e.preventDefault();
  }, { passive: false });
  canvas.addEventListener('keydown', (e) => {
    const [yaw, pitch] = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] }[e.key] ?? [0, 0];
    if (!yaw && !pitch) return;
    e.preventDefault();
    touched = true;
    goal.yaw += yaw * 0.25;
    goal.pitch = Math.max(0.03, Math.min(1.5, goal.pitch + pitch * 0.15));
    wake();
  });
  new ResizeObserver(wake).observe(canvas);
  new IntersectionObserver(([e]) => {
    visible = e.isIntersecting;
    last = performance.now();
    wake();
  }).observe(canvas);

  return {
    async show(next, view) {
      if (!loaded.has(next.url)) loaded.set(next.url, load(gl, next.url));
      const ready = await loaded.get(next.url)!;
      if (name !== view || !model) touched = false;
      [model, robot, name] = [ready, next, view];
      aim(VIEWS[view]);
      wake();
    },
  };
}
