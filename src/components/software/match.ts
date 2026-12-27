// Runs our simulator and both teams' software, compiled to WebAssembly from tyr-rs (see tools/tyr-web), and
// remembers the last seconds. The same start and the same changes always give the same game, so going back
// means putting an older copy of the program's memory back and playing on from there.

/** Ticks of 10 ms: how long one is, how far back one can go, and how often the memory is copied. */
export const TICK = 0.01;
const KEPT = 2000, COPY_EVERY = 200;
/** Every second tick is kept to be drawn. */
export const STRIDE = 2;

export const ROBOTS = 22;
const ROBOT = 14;

interface Program {
  memory: WebAssembly.Memory;
  start(seed: number, robots: number): void;
  step(): void;
  out(): number;
  out_len(): number;
  sites(): number;
  sites_len(): number;
  put_ball(x: number, y: number, vx: number, vy: number): void;
  put_robot(team: number, id: number, x: number, y: number): void;
  remove_robot(team: number, id: number): void;
}

type Change = [name: 'put_ball' | 'put_robot' | 'remove_robot', ...args: number[]];

/** One kept tick: views into the floats that `Match::write` in tools/tyr-web/src/lib.rs put out. */
export interface Frame {
  score: [yellow: number, blue: number];
  phase: number;
  ball: Float32Array;
  /** Per robot, yellow first: there, x, y, angle, speed; the same as tracked; role and its number. */
  robots: Float32Array;
  /** x, y and height: where we think the ball is now, and every 0.1 s after that. */
  roll: Float32Array;
  /** Camera, what (0 is a ball), x, y, angle, id. */
  seen: Float32Array;
  draws: Draw[];
  all: Float32Array;
}

export interface Draw {
  team: number;
  site: number;
  fill: [rgb: number, alpha: number];
  stroke: [rgb: number, alpha: number, width: number];
  shape: number;
  points: Float32Array;
}

function read(all: Float32Array): Frame {
  let at = 7 + ROBOTS * ROBOT;
  const take = (n: number) => all.subarray(at, (at += n));
  const roll = take(3 * take(1)[0]);
  const seen = take(6 * take(1)[0]);
  const draws: Draw[] = [];
  while (at < all.length) {
    const [team, site, fill, fillAlpha, stroke, strokeAlpha, width, shape, n] = take(9);
    draws.push({ team, site, fill: [fill, fillAlpha], stroke: [stroke, strokeAlpha, width], shape, points: take(n) });
  }
  const score: [number, number] = [all[1], all[2]];
  return { score, phase: all[3], ball: all.subarray(4, 7), robots: all.subarray(7, 7 + ROBOTS * ROBOT), roll, seen, draws, all };
}

export const robotAt = (frame: Frame, i: number) => {
  const [there, x, y, a] = frame.robots.subarray(i * ROBOT, i * ROBOT + 4);
  const [kind, slot] = frame.robots.subarray(i * ROBOT + 12, i * ROBOT + 14);
  return { there: there > 0, x, y, a, kind, slot };
};

export class Match {
  /** The tick that the program has reached, and the first one that can still be drawn. */
  now = 0;
  first = 0;
  /** What happened the first time, after a return to an earlier moment. */
  before = new Map<number, Frame>();
  /** Whether it has gone differently since then. */
  differs = false;
  private frames = new Map<number, Frame>();
  private copies: [tick: number, memory: Uint8Array][] = [];
  private changes: [tick: number, Change][] = [];

  private constructor(private program: Program) {}

  static async load(url: string) {
    const bytes = await (await fetch(url)).arrayBuffer();
    const { instance } = await WebAssembly.instantiate(bytes, {});
    return new Match(instance.exports as unknown as Program);
  }

  /** A new game. Its first `skip` ticks, in which the robots line up, cannot be gone back to. */
  start(seed: number, skip = 0) {
    this.now = this.first = 0;
    this.differs = false;
    this.changes = [];
    this.copies = [];
    this.frames.clear();
    this.before.clear();
    this.program.start(seed, 11);
    for (let i = 0; i < skip; i++) this.program.step();
    this.first = this.now = skip;
    this.keep();
    this.copy();
  }

  frame(tick: number) {
    return this.frames.get(tick);
  }

  /** The last tick that can be drawn, also when it is one of the first time. */
  get last() {
    return Math.max(this.now, ...[...this.before.keys()].slice(-1));
  }

  change(...change: Change) {
    this.changes.push([this.now, change]);
    this.apply(change);
  }

  step() {
    this.program.step();
    this.now++;
    if (this.now % STRIDE) return;
    const frame = this.keep();
    const before = this.before.get(this.now);
    if (before && !this.differs) this.differs = !same(frame, before);
    this.before.delete(this.now - KEPT);
    if (this.now % COPY_EVERY === 0) this.copy();
    for (; this.first < this.now - KEPT; this.first += STRIDE) {
      this.frames.delete(this.first);
      this.before.delete(this.first);
    }
    // The copy before the first one is still needed to get to it.
    while (this.copies.length > 1 && this.copies[1][0] <= this.first) this.copies.shift();
  }

  /** Back to `tick`, to play on from there. */
  rewind(tick: number) {
    tick = Math.max(this.first, tick - (tick % STRIDE));
    if (tick >= this.now) return;
    const from = this.copies.findLastIndex(([at]) => at <= tick);
    const [at, copy] = this.copies[from];
    for (const [t, frame] of this.frames) if (t > tick) this.before.set(t, frame);
    // In order, since `last` looks at the end.
    this.before = new Map([...this.before].filter(([t]) => t > tick).sort(([a], [b]) => a - b));
    for (const t of this.before.keys()) this.frames.delete(t);
    this.differs = false;
    this.copies.length = from + 1;
    new Uint8Array(this.program.memory.buffer).set(copy);
    const again = this.changes.filter(([t]) => t >= at && t < tick);
    this.changes = this.changes.filter(([t]) => t < tick);
    for (let t = at; t < tick; t++) {
      for (const [when, change] of again) if (when === t) this.apply(change);
      this.program.step();
    }
    this.now = tick;
  }

  /** The line of code behind a drawing, as `file:line`. */
  site(number: number) {
    const { memory, sites, sites_len } = this.program;
    return new TextDecoder().decode(new Uint8Array(memory.buffer, sites(), sites_len())).split('\n')[number];
  }

  private apply([name, ...args]: Change) {
    (this.program[name] as (...args: number[]) => void)(...args);
  }

  private keep() {
    const { memory, out, out_len } = this.program;
    if (!out_len()) this.program.step(), this.now++;
    const frame = read(new Float32Array(memory.buffer, out(), out_len()).slice());
    this.frames.set(this.now, frame);
    return frame;
  }

  private copy() {
    this.copies.push([this.now, new Uint8Array(this.program.memory.buffer).slice()]);
  }
}

/** To the last bit. What the cameras and the AIs did is in here too. */
function same(a: Frame, b: Frame) {
  const bits = ({ all }: Frame) => new Uint32Array(all.buffer);
  const [x, y] = [bits(a), bits(b)];
  return x.length === y.length && x.every((v, i) => v === y[i]);
}
