import assert from "node:assert/strict";
import { test } from "node:test";
import { createWhipSim, stepWhip, WHIP_ARM_GRACE_MS, WHIP_CRACK_COOLDOWN_MS, WHIP_NODES, whipSegmentPath } from "../src/webview/whip-lib";

test("createWhipSim pins node 0 at cursor with whip extending upward", () => {
  const sim = createWhipSim(300, 400, 0);
  assert.equal(sim.nodes.length, WHIP_NODES);
  assert.equal(sim.nodes[0]!.x, 300);
  assert.equal(sim.nodes[0]!.y, 400);
  assert.ok(sim.nodes[WHIP_NODES - 1]!.y < 400);
});

test("grace window and normal drags do not crack; hard snap cracks and respects cooldown", () => {
  const sim = createWhipSim(500, 400, 1000);

  // Fast drag during initial arm grace window must not false-trigger.
  assert.equal(stepWhip(sim, 360, 400, 16, 1016, true).cracked, false);

  // Moderate drag after grace window also does not crack.
  let now = 1000 + WHIP_ARM_GRACE_MS + 20;
  let x = 360;
  for (let step = 0; step < 5; step++) {
    x += 22;
    now += 16;
    assert.equal(stepWhip(sim, x, 400, 16, now, true).cracked, false);
  }

  // Fast swing right followed by sharp reversal left triggers a crack.
  now += 16;
  stepWhip(sim, x + 40, 400, 16, now, true);
  now += 16;
  const snap = stepWhip(sim, x - 35, 385, 16, now, true);
  assert.equal(snap.cracked, true);
  assert.equal(sim.nodes[0]!.x, x - 35);
  assert.equal(sim.nodes[0]!.y, 385);

  // Follow-up flick inside cooldown must not double-crack.
  assert.equal(stepWhip(sim, x + 90, 385, 16, now + 16, true).cracked, false);

  // Retracting (`canCrack = false`) never cracks even after cooldown.
  assert.equal(stepWhip(sim, 100, 385, 16, now + WHIP_CRACK_COOLDOWN_MS + 20, false).cracked, false);
});

test("whipSegmentPath builds a smooth SVG path", () => {
  const sim = createWhipSim(100, 200, 0);
  const d = whipSegmentPath(sim.nodes, 0, 4);
  assert.ok(d.startsWith("M 100.0 200.0"));
  assert.ok(d.includes(" Q "));
  assert.ok(d.includes(" L "));
});
