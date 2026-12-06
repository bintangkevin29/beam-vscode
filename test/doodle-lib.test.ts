import assert from "node:assert/strict";
import { test } from "node:test";
import { companionLabel, companionMode, eyeOffset, injuryLevel, nextPanicStep, nextWanderStep, pickQuip, QUIPS, WHIP_QUIPS, whipQuip } from "../src/webview/doodle-lib";

test("companionMode maps chat status and typing state", () => {
  assert.equal(companionMode("idle", false, 0), "idle");
  assert.equal(companionMode("idle", true, 0), "idle");
  assert.equal(companionMode("idle", false, 12), "idle");
  assert.equal(companionMode("idle", true, 5), "typing");
  assert.equal(companionMode("starting", true, 5), "thinking");
  assert.equal(companionMode("running", false, 0), "thinking");
  assert.equal(companionMode("loading", true, 10), "thinking");
});

test("eyeOffset centers on idle, looks up while thinking, and tracks cursor while typing", () => {
  assert.deepEqual(eyeOffset("idle", "hello", 5), { x: 0, y: 0 });
  assert.deepEqual(eyeOffset("thinking", "hello", 5), { x: 0, y: -1.1 });

  const start = eyeOffset("typing", "hello world", 0);
  const middle = eyeOffset("typing", "a".repeat(24), 24);
  const end = eyeOffset("typing", "a".repeat(48), 48);
  assert.ok(start.x < middle.x && middle.x < end.x);
  assert.equal(start.x, -2.4);
  assert.equal(middle.x, 0);
  assert.equal(end.x, 2.4);
});

test("eyeOffset wraps across newlines and long lines", () => {
  const line1 = eyeOffset("typing", "first line\nsecond", 10);
  const line2Start = eyeOffset("typing", "first line\nsecond", 11);
  assert.ok(line2Start.x < line1.x);
  assert.ok(line2Start.y > line1.y);

  const wrapped = eyeOffset("typing", "x".repeat(49), 49);
  assert.ok(wrapped.x < 0);
  assert.ok(wrapped.y > line1.y);
});

test("pickQuip avoids repeating the previous line", () => {
  for (const mode of ["idle", "typing", "thinking"] as const) {
    const first = QUIPS[mode][0]!;
    assert.notEqual(pickQuip(mode, first, () => 0), first);
    assert.ok(QUIPS[mode].includes(pickQuip(mode, "", () => 0.999)));
  }
});

test("companionLabel describes each mode", () => {
  assert.match(companionLabel("idle"), /click/);
  assert.match(companionLabel("typing"), /type/);
  assert.match(companionLabel("thinking"), /thinking/);
});

test("eyeOffset looks gently ahead while walking", () => {
  const idleWalk = eyeOffset("idle", "", 0, true);
  assert.ok(idleWalk.x > 0);
  const thinkWalk = eyeOffset("thinking", "", 0, true);
  assert.ok(thinkWalk.x > 0 && thinkWalk.y < 0);
});

test("nextWanderStep stays in [0, 1], moves by at least a stride, and flips at edges", () => {
  const fromLeft = nextWanderStep(0, "idle", () => 0);
  assert.ok(fromLeft.target >= 0.18 && fromLeft.target <= 1);
  assert.equal(fromLeft.facing, 1);

  const fromRight = nextWanderStep(1, "idle", () => 0.999);
  assert.ok(fromRight.target >= 0 && fromRight.target <= 0.82);
  assert.equal(fromRight.facing, -1);

  const midLeft = nextWanderStep(0.5, "idle", () => 0.1);
  assert.equal(midLeft.facing, -1);
  assert.ok(Math.abs(midLeft.target - 0.5) >= 0.18);

  const midRight = nextWanderStep(0.5, "idle", () => 0.9);
  assert.equal(midRight.facing, 1);
  assert.ok(Math.abs(midRight.target - 0.5) >= 0.18);

  const idleSame = nextWanderStep(0, "idle", () => 0.5);
  const thinkSame = nextWanderStep(0, "thinking", () => 0.5);
  assert.ok(thinkSame.walkMs > idleSame.walkMs);
  assert.ok(thinkSame.pauseMs < idleSame.pauseMs);

  const panicSame = nextPanicStep(0, () => 0.5);
  assert.ok(panicSame.target >= 0.22 && panicSame.target <= 1);
  assert.ok(panicSame.walkMs < idleSame.walkMs);
  assert.ok(panicSame.pauseMs < thinkSame.pauseMs);
});

test("injuryLevel clamps to 0..3 and whipQuip escalates per hit", () => {
  assert.equal(injuryLevel(0), 0);
  assert.equal(injuryLevel(1), 1);
  assert.equal(injuryLevel(2), 2);
  assert.equal(injuryLevel(3), 3);
  assert.equal(injuryLevel(7), 3);
  assert.equal(whipQuip(1), WHIP_QUIPS[0]);
  assert.equal(whipQuip(2), WHIP_QUIPS[1]);
  assert.equal(whipQuip(3), WHIP_QUIPS[2]);
});
