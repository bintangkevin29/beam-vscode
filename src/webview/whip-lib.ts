export const WHIP_NODES = 15;
export const WHIP_SEG_LEN = 11;
export const WHIP_HANDLE_END = 2;
export const WHIP_RETRACT_MS = 220;
export const WHIP_CRACK_COOLDOWN_MS = 520;
export const WHIP_ARM_GRACE_MS = 180;

export type WhipThreat = "idle" | "hover" | "armed";

export interface WhipNode {
  x: number;
  y: number;
  px: number;
  py: number;
}

export interface WhipSim {
  nodes: WhipNode[];
  prevCursorX: number;
  prevCursorY: number;
  prevVx: number;
  prevVy: number;
  handleTilt: number;
  lastCrackMs: number;
}

export interface WhipStepResult {
  cracked: boolean;
  tipX: number;
  tipY: number;
}

/** Creates a Verlet whip with node 0 (bottom of the handle) pinned at `(x, y)` and the lash rising up-left. */
export function createWhipSim(x: number, y: number, nowMs = 0): WhipSim {
  const nodes: WhipNode[] = [];
  for (let index = 0; index < WHIP_NODES; index++) {
    const nx = x - index * 2.4;
    const ny = y - index * (WHIP_SEG_LEN * 0.96);
    nodes.push({ x: nx, y: ny, px: nx, py: ny });
  }
  return {
    nodes,
    prevCursorX: x,
    prevCursorY: y,
    prevVx: 0,
    prevVy: 0,
    handleTilt: -0.22,
    // Short grace window keeps the initial drag off the dock from firing a false crack.
    lastCrackMs: nowMs - WHIP_CRACK_COOLDOWN_MS + WHIP_ARM_GRACE_MS,
  };
}

/** Advances the whip physics by one frame with node 0 anchored at `(cursorX, cursorY)`. */
export function stepWhip(sim: WhipSim, cursorX: number, cursorY: number, dtMs: number, nowMs: number, canCrack = true): WhipStepResult {
  const dt = Math.max(4, Math.min(32, dtMs)) / 16.67;
  const vx = (cursorX - sim.prevCursorX) / dt;
  const vy = (cursorY - sim.prevCursorY) / dt;
  const handleSpeed = Math.hypot(vx, vy);
  const prevSpeed = Math.hypot(sim.prevVx, sim.prevVy);
  const deltaV = Math.hypot(vx - sim.prevVx, vy - sim.prevVy);
  const reversed = vx * sim.prevVx + vy * sim.prevVy < 0;

  // Tilt the rigid handle smoothly toward wrist swing while keeping the cursor at its bottom end.
  const targetTilt = Math.max(-1.05, Math.min(1.05, -0.22 + vx * 0.025));
  sim.handleTilt += (targetTilt - sim.handleTilt) * Math.min(1, 0.25 * dt);

  const sin = Math.sin(sim.handleTilt);
  const cos = Math.cos(sim.handleTilt);
  for (let index = 0; index <= WHIP_HANDLE_END; index++) {
    const node = sim.nodes[index]!;
    node.px = node.x;
    node.py = node.y;
    node.x = cursorX + sin * WHIP_SEG_LEN * index;
    node.y = cursorY - cos * WHIP_SEG_LEN * index;
  }

  const gravity = 0.56 * dt * dt;
  for (let index = WHIP_HANDLE_END + 1; index < sim.nodes.length; index++) {
    const node = sim.nodes[index]!;
    const ratio = (index - WHIP_HANDLE_END) / (sim.nodes.length - 1 - WHIP_HANDLE_END);
    // Higher retention near the cracker tip concentrates wave energy like a tapered whip.
    const damping = 0.91 + ratio * 0.055;
    const nextX = node.x + (node.x - node.px) * damping;
    const nextY = node.y + (node.y - node.py) * damping + gravity;
    node.px = node.x;
    node.py = node.y;
    node.x = nextX;
    node.y = nextY;
  }

  // Distance constraints propagate handle acceleration as a traveling wave down the lash.
  for (let pass = 0; pass < 6; pass++) {
    for (let index = WHIP_HANDLE_END; index < sim.nodes.length - 1; index++) {
      const a = sim.nodes[index]!;
      const b = sim.nodes[index + 1]!;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const dist = Math.hypot(dx, dy) || 0.0001;
      const diff = (dist - WHIP_SEG_LEN) / dist;
      if (index === WHIP_HANDLE_END) {
        b.x -= dx * diff;
        b.y -= dy * diff;
      } else {
        a.x += dx * diff * 0.42;
        a.y += dy * diff * 0.42;
        b.x -= dx * diff * 0.58;
        b.y -= dy * diff * 0.58;
      }
    }
  }

  const tip = sim.nodes[sim.nodes.length - 1]!;
  const tipVx = (tip.x - tip.px) / dt;
  const tipVy = (tip.y - tip.py) / dt;
  const tipSpeed = Math.hypot(tipVx, tipVy);

  const snapped = reversed && prevSpeed >= 24 && handleSpeed >= 24 && deltaV >= 68;
  const fastFlick = snapped || (tipSpeed >= 74 && handleSpeed >= 24) || tipSpeed >= 98;
  const cracked = canCrack && fastFlick && nowMs - sim.lastCrackMs >= WHIP_CRACK_COOLDOWN_MS;
  if (cracked) {
    sim.lastCrackMs = nowMs;
    const mag = tipSpeed || 1;
    tip.px -= (tipVx / mag) * 14;
    tip.py -= (tipVy / mag) * 14;
  }

  sim.prevCursorX = cursorX;
  sim.prevCursorY = cursorY;
  sim.prevVx = vx;
  sim.prevVy = vy;

  return { cracked, tipX: tip.x, tipY: tip.y };
}

/** Smooth SVG path through a range of whip nodes using quadratic midpoints. */
export function whipSegmentPath(nodes: readonly WhipNode[], from: number, to: number): string {
  const start = nodes[from];
  if (!start || to <= from) return "";
  let path = `M ${start.x.toFixed(1)} ${start.y.toFixed(1)}`;
  for (let index = from + 1; index < to; index++) {
    const current = nodes[index]!;
    const next = nodes[index + 1]!;
    const mx = (current.x + next.x) / 2;
    const my = (current.y + next.y) / 2;
    path += ` Q ${current.x.toFixed(1)} ${current.y.toFixed(1)} ${mx.toFixed(1)} ${my.toFixed(1)}`;
  }
  const end = nodes[to]!;
  path += ` L ${end.x.toFixed(1)} ${end.y.toFixed(1)}`;
  return path;
}
