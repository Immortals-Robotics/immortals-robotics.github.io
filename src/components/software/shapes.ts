// What the live match and the drawing of how it works have in common. Millimetres, with y down as on a screen.
import type { Draw } from './match';

/** By `RoleKind` in crates/soccer/src/role.rs. */
export const ROLES = ['Goalie', 'Defender', 'Attacker', 'Supporter', 'Marking', 'Wall', 'Wall', 'Kicker', 'Placing', 'Penalty', 'Waiting', 'Waiting', 'Runner'];

/** Of a robot that faces up, the first two of its dots at the front. */
export const DOTS = [[-54.8, -35], [54.8, -35], [-35, 54.8], [35, 54.8]];

export const SHAPES = {
  lid: 'M-71.2-55A90 90 0 1 0 71.2-55Z',
  lines:
    'M-6000-4500H6000V4500H-6000ZM0-4500V4500M-6000-1800H-4200V1800H-6000M6000-1800H4200V1800H6000' +
    'M500 0A500 500 0 1 0-500 0A500 500 0 1 0 500 0M-6000-900H-6180V900H-6000M6000-900H6180V900H6000',
};

/** The paths among what crates/nav drew, each from its robot on. */
export function ways(draws: Draw[], robots: { there: boolean; x: number; y: number }[]) {
  const found: number[][] = [];
  let round = false;
  for (const { shape, stroke, points } of draws) {
    if (shape !== 1) continue;
    // A way round comes first and in blue, and then the part of it that is driven now.
    const part = round && stroke[0] === 0;
    round = stroke[0] !== 0;
    if (part) continue;
    // Paths begin where the robot will be when the command reaches it.
    let start: number[] = [], least = 600;
    for (const { there, x, y } of robots) {
      const distance = Math.hypot(x - points[0], y - points[1]);
      if (there && distance < least) [start, least] = [[x, y], distance];
    }
    found.push([...start, ...points]);
  }
  return found;
}
