import assert from "node:assert/strict";
import { test } from "node:test";
import { canApply, isClosedFence, isMermaid, isSvg, svgDataUrl, svgSize } from "../src/webview/mermaid-lib";

test("isMermaid takes the fence name in any case", () => {
  assert.equal(isMermaid("mermaid"), true);
  assert.equal(isMermaid("Mermaid"), true);
  assert.equal(isMermaid("mermaidjs"), false);
  assert.equal(isMermaid(""), false);
});

test("canApply is false for diagrams and plain text, true for code and for a block without a language", () => {
  assert.equal(canApply("mermaid"), false);
  assert.equal(canApply("TEXT"), false);
  assert.equal(canApply("txt"), false);
  assert.equal(canApply("ts"), true);
  assert.equal(canApply(""), true);
});

test("isClosedFence needs a closing fence of the same kind and at least the same length", () => {
  assert.equal(isClosedFence("```mermaid\nflowchart LR\n  A --> B\n```"), true);
  assert.equal(isClosedFence("```mermaid\nflowchart LR\n  A --> B\n```\n"), true);
  assert.equal(isClosedFence("```mermaid\nflowchart LR\n  A --> B"), false);
  assert.equal(isClosedFence("```mermaid\nflowchart LR\n``"), false);
  assert.equal(isClosedFence("```mermaid"), false);
  assert.equal(isClosedFence("````md\n```js\nx\n```\n````"), true);
  assert.equal(isClosedFence("````md\n```js\nx\n```"), false);
  assert.equal(isClosedFence("~~~mermaid\nA --> B\n~~~"), true);
  assert.equal(isClosedFence("~~~mermaid\nA --> B\n```"), false);
  assert.equal(isClosedFence("> ```mermaid\n> A --> B\n> ```"), true);
  assert.equal(isClosedFence("    indented code"), false);
});

test("svgSize reads the viewBox", () => {
  assert.deepEqual(svgSize('<svg id="m" width="100%" viewBox="0 0 412.5 96" style="max-width: 412.5px;"><g/></svg>'), { width: 412.5, height: 96 });
  assert.equal(svgSize('<svg width="100"><g viewBox="0 0 1 1"/></svg>'), null);
  assert.equal(svgSize('<svg viewBox="0 0 0 0"></svg>'), null);
});

test("svgSize prefers the width and height in pixels", () => {
  assert.deepEqual(svgSize('<svg width="200" height="100px" viewBox="0 0 20 10"></svg>'), { width: 200, height: 100 });
  assert.deepEqual(svgSize('<svg width="10em" height="5em" viewBox="0 0 20 10"></svg>'), { width: 20, height: 10 });
  assert.deepEqual(svgSize('<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"><path d="M0 0"/></svg>'), { width: 24, height: 24 });
});

test("isSvg takes an svg fence, and an xml, html or unnamed fence that holds only an <svg> element", () => {
  assert.equal(isSvg("<circle r='4'/>", "SVG"), true);
  assert.equal(isSvg('<?xml version="1.0"?>\n<svg viewBox="0 0 1 1"><g/></svg>\n', "xml"), true);
  assert.equal(isSvg("<svg><g/></svg>", ""), true);
  assert.equal(isSvg("<div><svg><g/></svg></div>", "html"), false);
  assert.equal(isSvg("<svg><g/>", "xml"), false);
  assert.equal(isSvg("<svg><g/></svg>", "ts"), false);
});

test("svgDataUrl escapes the markup", () => {
  const url = svgDataUrl('<svg a="#"><text>&</text></svg>');
  assert.ok(url.startsWith("data:image/svg+xml;charset=utf-8,"));
  assert.ok(!/[<>"#]/.test(url.slice("data:image/svg+xml;charset=utf-8,".length)));
});
