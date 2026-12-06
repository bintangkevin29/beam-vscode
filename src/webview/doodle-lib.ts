import type { ChatStatus } from "../protocol";
import { isBusy } from "./state";

export type CompanionMode = "idle" | "typing" | "thinking";

export interface EyeOffset {
  x: number;
  y: number;
}

export interface WanderStep {
  target: number;
  facing: -1 | 1;
  walkMs: number;
  pauseMs: number;
}

/** Approximate characters per visual line in the composer, used to sweep the eyes across wrapped lines. */
const LINE_SPAN = 48;
const MIN_STRIDE = 0.18;

export const QUIPS: Record<CompanionMode, readonly string[]> = {
  idle: ["boop!", "ready when you are", "let's ship it", "got a bug to squash?", "hi there!"],
  typing: ["ooh, good one", "keep going!", "I see where this goes", "typing fast!"],
  thinking: ["hmm, let me look…", "crunching the bits", "reading closely…", "almost there!"],
};

export const WHIP_QUIPS: readonly [string, string, string] = [
  "ack! going faster!!",
  "ow!! okay okay!!",
  "p-please no more!!",
];

export type InjuryLevel = 0 | 1 | 2 | 3;

export function injuryLevel(whipCount: number): InjuryLevel {
  if (whipCount <= 0) return 0;
  if (whipCount === 1) return 1;
  if (whipCount === 2) return 2;
  return 3;
}

export function whipQuip(whipCount: number): string {
  const level = injuryLevel(whipCount);
  return level === 0 ? WHIP_QUIPS[0] : WHIP_QUIPS[level - 1]!;
}

export function companionMode(status: ChatStatus, focused: boolean, textLength: number): CompanionMode {
  if (isBusy(status)) return "thinking";
  if (focused && textLength > 0) return "typing";
  return "idle";
}

export function eyeOffset(mode: CompanionMode, text: string, cursor: number, walking = false): EyeOffset {
  if (mode === "idle") return walking ? { x: 1.3, y: 0.2 } : { x: 0, y: 0 };
  if (mode === "thinking") return walking ? { x: 1.1, y: -0.9 } : { x: 0, y: -1.1 };
  const pos = Math.max(0, Math.min(cursor, text.length));
  const lineStart = text.lastIndexOf("\n", pos - 1) + 1;
  const rawCol = pos - lineStart;
  const wraps = rawCol > LINE_SPAN ? Math.floor((rawCol - 1) / LINE_SPAN) : 0;
  const col = rawCol === 0 ? 0 : ((rawCol - 1) % LINE_SPAN) + 1;
  let newlines = 0;
  for (let index = 0; index < pos; index++) if (text.charCodeAt(index) === 10) newlines++;
  const row = newlines + wraps;
  const progress = col / LINE_SPAN;
  return {
    x: Number((-2.4 + progress * 4.8).toFixed(2)),
    y: Number(Math.min(2.4, 1.3 + row * 0.35).toFixed(2)),
  };
}

export function nextWanderStep(current: number, mode: CompanionMode, random: () => number = Math.random): WanderStep {
  const clamped = Math.max(0, Math.min(1, current));
  const leftSpan = Math.max(0, clamped - MIN_STRIDE);
  const rightSpan = Math.max(0, 1 - clamped - MIN_STRIDE);
  const roll = Math.max(0, Math.min(0.999999, random())) * (leftSpan + rightSpan);
  const rawTarget = roll < leftSpan ? roll : clamped + MIN_STRIDE + (roll - leftSpan);
  const target = Number(Math.max(0, Math.min(1, rawTarget)).toFixed(3));
  const distance = Math.abs(target - clamped);
  const pauseRoll = Math.max(0, Math.min(1, random()));
  const thinking = mode === "thinking";
  return {
    target,
    facing: target >= clamped ? 1 : -1,
    walkMs: Math.round((thinking ? 1200 : 900) + distance * (thinking ? 5600 : 4600)),
    pauseMs: Math.round((thinking ? 900 : 1800) + pauseRoll * (thinking ? 1300 : 2600)),
  };
}

/** Fast, erratic dashes across the composer while the whip is out. */
export function nextPanicStep(current: number, random: () => number = Math.random): WanderStep {
  const clamped = Math.max(0, Math.min(1, current));
  const stride = 0.22;
  const leftSpan = Math.max(0, clamped - stride);
  const rightSpan = Math.max(0, 1 - clamped - stride);
  const roll = Math.max(0, Math.min(0.999999, random())) * (leftSpan + rightSpan);
  const rawTarget = roll < leftSpan ? roll : clamped + stride + (roll - leftSpan);
  const target = Number(Math.max(0, Math.min(1, rawTarget)).toFixed(3));
  const distance = Math.abs(target - clamped);
  const pauseRoll = Math.max(0, Math.min(1, random()));
  return {
    target,
    facing: target >= clamped ? 1 : -1,
    walkMs: Math.round(180 + distance * 360),
    pauseMs: Math.round(20 + pauseRoll * 90),
  };
}

export function pickQuip(mode: CompanionMode, previous: string, random: () => number = Math.random): string {
  const pool = QUIPS[mode];
  const choices = pool.length > 1 ? pool.filter((line) => line !== previous) : pool;
  const index = Math.min(choices.length - 1, Math.floor(Math.max(0, random()) * choices.length));
  return choices[index]!;
}

export function companionLabel(mode: CompanionMode): string {
  if (mode === "thinking") return "Doodle companion is thinking — click to interact";
  if (mode === "typing") return "Doodle companion is watching you type — click to interact";
  return "Doodle companion — click to interact";
}
