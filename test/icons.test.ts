import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Icon, Spinner, type IconName } from "../src/webview/icons";
import { Logo } from "../src/webview/logo";

const names: IconName[] = [
  "folder", "chevDown", "chevRight", "history", "plus", "more", "arrowUp", "arrowDown", "stop", "at", "image", "search", "terminal",
  "check", "x", "sparkle", "list", "message", "bulb", "undo", "copy", "cursor", "wrap", "retry", "sun", "moon", "branch", "files", "eye",
  "bug", "fork", "grid", "shield", "trash", "maximize", "hammer",
];

test("every icon renders an svg with at least one child", () => {
  for (const name of names) {
    const html = renderToStaticMarkup(createElement(Icon, { name }));
    assert.match(html, /^<svg [^>]*width="16"[^>]*aria-hidden="true">.+<\/svg>$/, name);
  }
});

test("the stop icon is filled, the size and class are applied", () => {
  const html = renderToStaticMarkup(createElement(Icon, { name: "stop", size: 12, className: "x" }));
  assert.match(html, /class="x"/);
  assert.match(html, /width="12" height="12"/);
  assert.match(html, /<rect [^>]*fill="currentColor" stroke="none"/);
});

test("the logo is one even-odd path, and bold defaults to sizes below 32", () => {
  const path = (props: { size: number; bold?: boolean; className?: string }) => renderToStaticMarkup(createElement(Logo, props)).match(/ d="([^"]+)"/)?.[1];
  const small = renderToStaticMarkup(createElement(Logo, { size: 24, className: "x" }));
  assert.match(small, /class="logo x"/);
  assert.match(small, /<path fill="currentColor" fill-rule="evenodd" d="[^"]+"><\/path>/);
  assert.equal(small.match(/<path /g)?.length, 1);
  assert.notEqual(path({ size: 24 }), path({ size: 48 }));
  assert.equal(path({ size: 24 }), path({ size: 48, bold: true }));
  assert.equal(path({ size: 48 }), path({ size: 24, bold: false }));
});

test("the spinner takes a size", () => {
  assert.match(renderToStaticMarkup(createElement(Spinner, { size: 20 })), /class="spin" style="width:20px;height:20px"/);
});
