// Plays a recorded game from above on a 2D canvas. replay.json holds 25 frames a second in millimetres and
// degrees: where the simulator had the robots and the ball, and what our software put out for the blue team.
// Only the speeds in the tracking layer are worked out here, from the positions.
import { PATTERNS } from '../../data/patterns';

export type Layer = 'tracking' | 'roles' | 'zones' | 'paths';
type Role = [kind: string, opponent?: number] | null;

export interface Replay {
  fps: number;
  /** x, y and height per frame. */
  ball: number[][];
  /** x, y and heading of the 11 yellow robots, then the 11 blue ones. */
  robots: number[][];
  /** Where the attacker wants to play the ball. */
  aim: (number[] | null)[];
  /** From a frame on: the role of each blue robot. */
  roles: [number, Role[]][];
  /** From a frame on: -100 to 100 per zone, by column from the blue goal. */
  zones: [number, number[]][];
  /** Every second frame: points of the ball's predicted way, and of each blue robot's path. */
  roll: number[][];
  paths: number[][][];
}

const ROBOTS = 11;
const TAU = Math.PI * 2;
const NAMES: Record<string, string> = { CircleBall: 'Kicker', Mark: 'Marking', Waiter: 'Waiting' };

const LID = new Path2D('M-71.2-55A90 90 0 1 0 71.2-55Z');
const DOTS = [[-54.8, -35], [54.8, -35], [-35, 54.8], [35, 54.8]];
const LINES = new Path2D(
  'M-6000-4500H6000V4500H-6000ZM0-4500V4500M-6000-1800H-4200V1800H-6000M6000-1800H4200V1800H6000' +
    'M500 0A500 500 0 1 0-500 0A500 500 0 1 0 500 0M-6000-900H-6180V900H-6000M6000-900H6180V900H6000',
);

/** Loads the robots, which are stored as the difference to the frame before. */
export async function loadReplay(url: string): Promise<Replay> {
  const replay: Replay = await (await fetch(url)).json();
  replay.robots.reduce((before, now) => (now.forEach((_, i) => (now[i] += before[i])), now));
  return replay;
}

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const last = <T,>(changes: [number, T][], frame: number) => changes.findLast(([from]) => from <= frame)![1];

export function drawReplay(canvas: HTMLCanvasElement, replay: Replay, time: number, layer: Layer) {
  const { ball, robots } = replay;
  const width = canvas.clientWidth, height = canvas.clientHeight, dpr = Math.min(devicePixelRatio, 2);
  if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
  }
  const g = canvas.getContext('2d')!;
  const css = getComputedStyle(canvas);
  const colour = (name: string) => css.getPropertyValue(`--${name}`);

  const at = Math.min(time * replay.fps, ball.length - 1);
  const frame = Math.floor(at), next = Math.min(frame + 1, ball.length - 1), part = at - frame;
  const [bx, by, bz] = ball[frame].map((v, i) => lerp(v, ball[next][i], part));
  const robot = (i: number) => {
    const [x, y, a] = [0, 1, 2].map((k) => lerp(robots[frame][i * 3 + k], robots[next][i * 3 + k], part));
    return { x, y, a };
  };

  // The whole length of the field when there is room, else a part of it that follows the ball. The average
  // over two seconds keeps the view calm.
  const scale = Math.max(width / 12900, 0.058);
  const seen = ball.slice(Math.max(0, frame - 25), frame + 26);
  const centre = (axis: 0 | 1, half: number, view: number) => {
    const room = Math.max(0, half + 350 - view / scale / 2);
    const mean = seen.reduce((sum, p) => sum + p[axis], 0) / seen.length;
    return Math.max(-room, Math.min(room, mean));
  };
  // y points up on the field and down on the canvas, so every y below is negated.
  const cx = centre(0, 6000, width), cy = -centre(1, 4500, height);
  g.setTransform(dpr * scale, 0, 0, dpr * scale, (width / 2 - cx * scale) * dpr, (height / 2 - cy * scale) * dpr);
  g.clearRect(cx - width / scale, cy - height / scale, (2 * width) / scale, (2 * height) / scale);
  const px = 1 / scale;

  const line = (points: number[], stroke: string, w: number, dash: number[] = []) => {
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

  if (layer === 'zones') {
    last(replay.zones, frame).forEach((score, i) => {
      g.globalAlpha = Math.abs(score) / 130;
      g.fillStyle = score > 0 ? colour('ball') : colour('black');
      g.fillRect(-6000 + 2000 * Math.floor(i / 4), 4500 - 2250 * ((i % 4) + 1), 2000, 2250);
    });
    g.globalAlpha = 1;
  }

  g.lineJoin = g.lineCap = 'round';
  g.strokeStyle = 'rgb(255 255 255 / 0.6)';
  g.lineWidth = Math.max(10, 1.5 * px);
  g.stroke(LINES);

  const roles = last(replay.roles, frame);
  if (layer === 'tracking') {
    line([bx, by, ...replay.roll[frame >> 1].slice(2)], colour('ball'), 3);
    for (let i = 0; i < 2 * ROBOTS; i++) {
      const { x, y } = robot(i);
      const from = Math.max(0, frame - 2), to = Math.min(ball.length - 1, frame + 2);
      // Where it would be in half a second at this speed.
      const ahead = (0.5 * replay.fps) / (to - from);
      const vx = robots[to][i * 3] - robots[from][i * 3], vy = robots[to][i * 3 + 1] - robots[from][i * 3 + 1];
      line([x, y, x + vx * ahead, y + vy * ahead], '#fff', 2);
    }
  }
  if (layer === 'paths') {
    replay.paths[frame >> 1].forEach((path, i) => {
      if (path.length < 4) return;
      const { x, y } = robot(ROBOTS + i);
      const [tx, ty] = path.slice(-2);
      if (Math.hypot(tx - x, ty - y) < 120) return;
      line([x, y, ...path.slice(2)], '#fff', 2);
      disc(tx, ty, 4 * px, '#fff');
    });
  }
  if (layer === 'roles') {
    roles.forEach((role, i) => {
      if (role?.[0] !== 'Mark') return;
      const a = robot(ROBOTS + i), b = robot(role[1]!);
      line([a.x, a.y, b.x, b.y], '#fff', 1.5, [2, 5]);
    });
    const aim = replay.aim[frame];
    if (aim) line([bx, by, ...aim], colour('ball'), 2.5, [9, 7]);
  }

  for (let i = 0; i < 2 * ROBOTS; i++) {
    const { x, y, a } = robot(i);
    const id = i % ROBOTS;
    g.save();
    g.translate(x, -y);
    g.rotate(((90 - a) * Math.PI) / 180);
    // A bit larger than life, and more so where the field is small.
    const size = Math.max(1.2, 0.105 / scale);
    g.scale(size, size);
    g.fillStyle = colour('black');
    g.fill(LID);
    const dot = (dx: number, dy: number, r: number, name: string) => {
      g.beginPath();
      g.arc(dx, dy, r, 0, TAU);
      g.fillStyle = colour(`mark-${name}`);
      g.fill();
    };
    dot(0, 0, 25, i < ROBOTS ? 'yellow' : 'blue');
    DOTS.forEach(([dx, dy], k) => dot(dx, dy, 20, PATTERNS[id][k] === 'p' ? 'pink' : 'green'));
    g.restore();
  }

  // A ball in the air is drawn larger, above its shadow.
  if (bz > 30) disc(bx, by, 4 * px, 'rgb(0 0 0 / 0.45)');
  disc(bx, by + bz * 0.35, (4 + bz / 350) * px, colour('ball'));

  if (layer === 'roles') {
    g.font = `600 ${13 * px}px ${css.fontFamily}`;
    g.textAlign = 'center';
    g.strokeStyle = colour('field');
    g.lineWidth = 4 * px;
    g.fillStyle = '#fff';
    roles.forEach((role, i) => {
      if (!role) return;
      const { x, y } = robot(ROBOTS + i);
      const name = NAMES[role[0]] ?? role[0];
      g.strokeText(name, x, -y + 100 + 17 * px);
      g.fillText(name, x, -y + 100 + 17 * px);
    });
  }
}
