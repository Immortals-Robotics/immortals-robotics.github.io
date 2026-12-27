// Draws one moment of the match from above on a 2D canvas. Millimetres on the field, x along it, y up.
import { PATTERNS } from '../../data/patterns';
import { ROBOTS, robotAt, type Draw, type Frame } from './match';

export type Layer = 'tracking' | 'roles' | 'zones' | 'paths' | 'code';

export interface View {
  scale: number;
  cx: number;
  cy: number;
}

export interface Scene {
  frame: Frame;
  next: Frame;
  /** Between the two. */
  part: number;
  /** Older frames, newest first, for what the cameras reported. */
  recent: Frame[];
  before?: Frame;
  layer: Layer;
  site: (number: number) => string;
  /** The drawing under the pointer. */
  picked?: Draw;
  held?: { x: number; y: number };
}

const TAU = Math.PI * 2;
/** By `RoleKind` in crates/soccer/src/role.rs. */
const ROLES = ['Goalie', 'Defender', 'Attacker', 'Supporter', 'Marking', 'Wall', 'Wall', 'Kicker', 'Placing', 'Penalty', 'Waiting', 'Waiting', 'Runner'];
const MARK = 4;
const BLUE = 1;

const LID = new Path2D('M-71.2-55A90 90 0 1 0 71.2-55Z');
const DOTS = [[-54.8, -35], [54.8, -35], [-35, 54.8], [35, 54.8]];
const LINES = new Path2D(
  'M-6000-4500H6000V4500H-6000ZM0-4500V4500M-6000-1800H-4200V1800H-6000M6000-1800H4200V1800H6000' +
    'M500 0A500 500 0 1 0-500 0A500 500 0 1 0 500 0M-6000-900H-6180V900H-6000M6000-900H6180V900H6000',
);

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

/** Robots are drawn a bit larger than life, and more so where the field is small. */
export const enlarged = (scale: number) => Math.max(1.2, 0.105 / scale);

/** The whole length of the field when there is room, else a part of it around `x`, `y`. */
export function fit(width: number, height: number, x: number, y: number): View {
  const scale = Math.max(width / 12900, 0.058);
  const within = (v: number, half: number, view: number) => {
    const room = Math.max(0, half + 350 - view / scale / 2);
    return Math.max(-room, Math.min(room, v));
  };
  return { scale, cx: within(x, 6000, width), cy: within(y, 4500, height) };
}

export function draw(canvas: HTMLCanvasElement, scene: Scene, view: View) {
  const { frame, next, part, layer } = scene;
  const width = canvas.clientWidth, height = canvas.clientHeight, dpr = Math.min(devicePixelRatio, 2);
  if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
  }
  const g = canvas.getContext('2d')!;
  const css = getComputedStyle(canvas);
  const colour = (name: string) => css.getPropertyValue(`--${name}`);
  const field = getComputedStyle(canvas.parentElement!).backgroundColor;
  const { scale } = view;
  const px = 1 / scale;
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.clearRect(0, 0, canvas.width, canvas.height);
  // y points up on the field and down on the canvas, so every y below is negated.
  g.setTransform(dpr * scale, 0, 0, dpr * scale, (width / 2 - view.cx * scale) * dpr, (height / 2 + view.cy * scale) * dpr);

  const line = (points: ArrayLike<number>, stroke: string, w: number, dash: number[] = []) => {
    g.beginPath();
    for (let i = 0; i < points.length; i += 2) g.lineTo(points[i], -points[i + 1]);
    g.strokeStyle = stroke;
    g.lineWidth = w * px;
    g.setLineDash(dash.map((d) => d * px));
    g.stroke();
    g.setLineDash([]);
  };
  const disc = (x: number, y: number, r: number, fill: string) => {
    g.beginPath();
    g.arc(x, -y, r, 0, TAU);
    g.fillStyle = fill;
    g.fill();
  };
  const robot = (i: number) => {
    const a = robotAt(frame, i), b = robotAt(next, i);
    const turn = Math.atan2(Math.sin(b.a - a.a), Math.cos(b.a - a.a));
    return { ...a, there: a.there && b.there, x: lerp(a.x, b.x, part), y: lerp(a.y, b.y, part), a: a.a + turn * part };
  };
  const [bx, by, bz] = [0, 1, 2].map((k) => lerp(frame.ball[k], next.ball[k], part));
  const blue = frame.draws.filter((d) => d.team === BLUE);
  const from = (file: string) => blue.filter((d) => scene.site(d.site).startsWith(`crates/${file}`));

  if (layer === 'zones') {
    for (const { fill, points: [x0, y0, x1, y1] } of from('soccer/src/know/zones.rs')) {
      g.globalAlpha = Math.min(1, fill[1] * 4);
      g.fillStyle = fill[0] === 0xef4444 ? colour('ball') : colour('black');
      g.fillRect(x0, -y1, x1 - x0, y1 - y0);
    }
    g.globalAlpha = 1;
  }

  g.lineJoin = g.lineCap = 'round';
  g.strokeStyle = 'rgb(255 255 255 / 0.6)';
  g.lineWidth = Math.max(10, 1.5 * px);
  g.stroke(LINES);

  if (layer === 'tracking') {
    const flat: number[] = [];
    for (let i = 0; i < frame.roll.length; i += 3) flat.push(frame.roll[i], frame.roll[i + 1]);
    if (flat.length) line([bx, by, ...flat.slice(2)], colour('ball'), 3);
    for (let i = 0; i < ROBOTS; i++) {
      const { there, x, y } = robot(i);
      const [, , , , vx, vy] = frame.robots.subarray(i * 14 + 6);
      // Where it would be in half a second at the speed we work out.
      if (there) line([x, y, x + vx / 2, y + vy / 2], '#fff', 2);
    }
  }
  if (layer === 'paths') {
    let round = false;
    for (const { shape, stroke, points } of from('nav/')) {
      if (shape !== 1) continue;
      // A way round comes first and in blue, and then the part of it that is driven now.
      const part = round && stroke[0] === 0;
      round = stroke[0] !== 0;
      if (part) continue;
      // Paths begin where the robot will be when the command reaches it.
      let start: number[] = [], least = 600;
      for (let i = ROBOTS / 2; i < ROBOTS; i++) {
        const { there, x, y } = robot(i), distance = Math.hypot(x - points[0], y - points[1]);
        if (there && distance < least) [start, least] = [[x, y], distance];
      }
      line([...start, ...points], '#fff', 2);
    }
    from('nav/').filter((d) => d.shape === 0).forEach(({ points: [x, y] }) => disc(x, y, 4 * px, '#fff'));
  }
  if (layer === 'roles') {
    for (let i = ROBOTS / 2; i < ROBOTS; i++) {
      const a = robot(i), b = robot(a.slot);
      if (a.there && a.kind === MARK && b.there) line([a.x, a.y, b.x, b.y], '#fff', 1.5, [2, 5]);
    }
    const aim = from('soccer/src/tactics/attacker.rs').find((d) => d.shape === 2);
    if (aim) line([bx, by, ...aim.points.slice(2)], colour('ball'), 2.5, [9, 7]);
  }

  const size = enlarged(scale);
  if (scene.before) {
    g.strokeStyle = 'rgb(255 255 255 / 0.75)';
    g.lineWidth = (1.5 * px) / size;
    for (let i = 0; i < ROBOTS; i++) {
      const { there, x, y, a } = robotAt(scene.before, i);
      if (!there) continue;
      g.save();
      g.translate(x, -y);
      g.rotate(Math.PI / 2 - a);
      g.scale(size, size);
      g.stroke(LID);
      g.restore();
    }
    const [x, y] = scene.before.ball;
    g.beginPath();
    g.arc(x, -y, 5 * px, 0, TAU);
    g.strokeStyle = colour('ball');
    g.lineWidth = 1.5 * px;
    g.stroke();
  }

  const lid = (i: number, k: number) => {
    const { there, x, y, a } = robot(i);
    if (!there) return;
    g.save();
    g.translate(x, -y);
    g.rotate(Math.PI / 2 - a);
    g.scale(k, k);
    g.fillStyle = colour('black');
    g.fill(LID);
    const dot = (dx: number, dy: number, r: number, name: string) => {
      g.beginPath();
      g.arc(dx, dy, r, 0, TAU);
      g.fillStyle = colour(`mark-${name}`);
      g.fill();
    };
    dot(0, 0, 25, i < ROBOTS / 2 ? 'yellow' : 'blue');
    DOTS.forEach(([dx, dy], n) => dot(dx, dy, 20, PATTERNS[i % (ROBOTS / 2)][n] === 'p' ? 'pink' : 'green'));
    g.restore();
  };
  for (let i = 0; i < ROBOTS; i++) lid(i, size);

  // A ball in the air is drawn larger, above its shadow.
  if (bz > 30) disc(bx, by, 4 * px, 'rgb(0 0 0 / 0.45)');
  disc(bx, by + bz * 0.35, (4 + bz / 350) * px, colour('ball'));

  if (scene.held) {
    g.beginPath();
    g.arc(scene.held.x, -scene.held.y, 26 * px, 0, TAU);
    g.strokeStyle = '#fff';
    g.lineWidth = 2 * px;
    g.stroke();
  }

  if (layer === 'roles') {
    g.font = `600 ${13 * px}px ${css.fontFamily}`;
    g.textAlign = 'center';
    g.strokeStyle = field;
    g.lineWidth = 4 * px;
    g.fillStyle = '#fff';
    for (let i = ROBOTS / 2; i < ROBOTS; i++) {
      const { there, x, y, kind } = robot(i);
      if (!there || kind < 0) continue;
      const below = -y + 90 * size + 15 * px;
      g.strokeText(ROLES[kind], x, below);
      g.fillText(ROLES[kind], x, below);
    }
  }

  if (layer === 'code') {
    const paint = (d: Draw, w: number, stroke?: string) => {
      g.beginPath();
      const p = d.points;
      if (d.shape === 0) {
        g.moveTo(p[0] - 5 * px, -p[1] - 5 * px), g.lineTo(p[0] + 5 * px, -p[1] + 5 * px);
        g.moveTo(p[0] + 5 * px, -p[1] - 5 * px), g.lineTo(p[0] - 5 * px, -p[1] + 5 * px);
      } else if (d.shape === 3) g.arc(p[0], -p[1], p[2], 0, TAU);
      else if (d.shape === 4) g.rect(p[0], -p[3], p[2] - p[0], p[3] - p[1]);
      else if (d.shape < 3) for (let i = 0; i < p.length; i += 2) g.lineTo(p[i], -p[i + 1]);
      if (d.shape === 2) {
        const a = Math.atan2(p[1] - p[3], p[2] - p[0]);
        for (const side of [2.6, -2.6]) g.moveTo(p[2], -p[3]), g.lineTo(p[2] + 9 * px * Math.cos(a + side), -p[3] + 9 * px * Math.sin(a + side));
      }
      g.fillStyle = `#${d.fill[0].toString(16).padStart(6, '0')}`;
      g.globalAlpha = d.fill[1];
      if (d.fill[1] && !stroke) g.fill();
      g.globalAlpha = 1;
      g.strokeStyle = stroke ?? `#${d.stroke[0].toString(16).padStart(6, '0')}`;
      g.lineWidth = Math.max(w * px, d.stroke[2]);
      if (d.stroke[1] || stroke) g.stroke();
    };
    blue.filter((d) => d.shape < 5).forEach((d) => paint(d, 1.5));
    g.font = `500 ${11 * px}px ${css.fontFamily}`;
    g.textAlign = 'center';
    for (const { shape, fill, points } of blue) {
      if (shape !== 5) continue;
      g.fillStyle = `#${fill[0].toString(16).padStart(6, '0')}`;
      String.fromCodePoint(...points.subarray(3)).split('\n').forEach((text, i) => g.fillText(text, points[0], -points[1] + i * 13 * px));
    }
    if (scene.picked) paint(scene.picked, 4, colour('ball'));
  }

  if (layer === 'tracking') lens();

  /** A closer look at the ball: what the cameras report, what we make of it, and where it is. */
  function lens() {
    const r = Math.min(120, width * 0.2), zoom = 0.42;
    const side = (bx - view.cx) * scale > 0 ? -1 : 1;
    const x = width / 2 + side * (width / 2 - r - 28), y = r + 20;
    g.save();
    g.setTransform(dpr, 0, 0, dpr, x * dpr, y * dpr);
    g.beginPath();
    g.arc(0, 0, r, 0, TAU);
    for (const layer of [field, 'rgb(0 0 0 / 0.25)']) g.fillStyle = layer, g.fill();
    g.save();
    g.clip();
    g.scale(zoom, zoom);
    g.translate(-bx, by + bz * 0.35);
    g.strokeStyle = 'rgb(255 255 255 / 0.6)';
    g.lineWidth = 10;
    g.stroke(LINES);
    for (let i = 0; i < ROBOTS; i++) lid(i, 1);
    disc(bx, by + bz * 0.35, 21.5 * (1 + bz / 1500), colour('ball'));
    scene.recent.forEach((old, age) => {
      g.globalAlpha = 1 - age / scene.recent.length;
      for (let i = 0; i < old.seen.length; i += 6) {
        const [camera, what, sx, sy] = old.seen.subarray(i);
        if (what) continue;
        g.strokeStyle = camera ? '#ffffff' : colour('mark-yellow');
        g.lineWidth = 6;
        g.beginPath();
        g.moveTo(sx - 16, -sy), g.lineTo(sx + 16, -sy), g.moveTo(sx, -sy - 16), g.lineTo(sx, -sy + 16);
        g.stroke();
      }
    });
    g.globalAlpha = 1;
    if (frame.roll.length) {
      const at = (k: number) => lerp(frame.roll[k], next.roll[k] ?? frame.roll[k], part);
      g.beginPath();
      g.arc(at(0), -at(1) - at(2) * 0.35, 38, 0, TAU);
      g.strokeStyle = '#fff';
      g.lineWidth = 6;
      g.stroke();
    }
    g.restore();
    g.beginPath();
    g.arc(0, 0, r, 0, TAU);
    g.strokeStyle = '#fff';
    g.lineWidth = 2;
    g.stroke();
    g.restore();
  }
}

/** The drawing closest to a point of the field, if one is within `reach` mm. */
export function pick(frame: Frame, x: number, y: number, reach: number): Draw | undefined {
  const toLine = (ax: number, ay: number, bx: number, by: number) => {
    const [dx, dy] = [bx - ax, by - ay];
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)));
    return Math.hypot(ax + t * dx - x, ay + t * dy - y);
  };
  let best: Draw | undefined, least = reach;
  for (const d of frame.draws) {
    if (d.team !== BLUE) continue;
    const p = d.points;
    let distance = Infinity;
    if (d.shape === 0) distance = Math.hypot(p[0] - x, p[1] - y);
    else if (d.shape === 3) distance = Math.abs(Math.hypot(p[0] - x, p[1] - y) - p[2]);
    // A filled one counts only where there is nothing else.
    else if (d.shape === 4) distance = d.fill[1] ? (x > p[0] && x < p[2] && y > p[1] && y < p[3] ? reach * 0.99 : Infinity) : Math.min(toLine(p[0], p[1], p[2], p[1]), toLine(p[2], p[1], p[2], p[3]), toLine(p[2], p[3], p[0], p[3]), toLine(p[0], p[3], p[0], p[1]));
    else if (d.shape < 3) for (let i = 2; i < p.length; i += 2) distance = Math.min(distance, toLine(p[i - 2], p[i - 1], p[i], p[i + 1]));
    if (distance < least) [best, least] = [d, distance];
  }
  return best;
}
