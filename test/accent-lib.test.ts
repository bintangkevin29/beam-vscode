import assert from "node:assert/strict";
import { test } from "node:test";
import { ACCENT_PRESETS, accentVars, hexToHs, hslToHex, onAccent, wheelColor } from "../src/webview/accent-lib";

test("the wheel maps angle to hue and distance to saturation", () => {
  assert.equal(wheelColor(0, -50, 50), "#ff0000");
  assert.equal(wheelColor(50, 0, 50), "#80ff00");
  assert.equal(wheelColor(0, 50, 50), "#00ffff");
  assert.equal(wheelColor(0, 0, 50), "#808080");
  assert.equal(wheelColor(0, -500, 50), "#ff0000");
  assert.equal(hslToHex(240, 100, 50), "#0000ff");
});

test("hexToHs finds where a color sits on the wheel and every preset is a valid accent", () => {
  assert.deepEqual(hexToHs("#00ff00"), [120, 100]);
  assert.deepEqual(hexToHs("#808080"), [0, 0]);
  assert.deepEqual(hexToHs("#0000ff"), [240, 100]);
  for (const color of ACCENT_PRESETS) assert.equal(Object.keys(accentVars(color)).length, 4);
});

test("text on an accent is dark on a light color and white on a dark one", () => {
  assert.equal(onAccent("#3ccdcf"), "#042a2b");
  assert.equal(onAccent("#ffff00"), "#042a2b");
  assert.equal(onAccent("#0b3d91"), "#ffffff");
  assert.equal(onAccent("#000000"), "#ffffff");
});

test("accentVars overrides the four tokens for a hex color and nothing else", () => {
  assert.deepEqual(accentVars("#ff8800"), { "--beam-accent": "#ff8800", "--beam-accent-text": "#ff8800", "--beam-accent-solid": "#ff8800", "--beam-on-accent": "#042a2b" });
  for (const bad of ["", "red", "#fff", "#ff88001", "url(x)"]) assert.deepEqual(accentVars(bad), {});
});
