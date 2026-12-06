import assert from "node:assert/strict";
import { test } from "node:test";
import type { IconThemeData } from "../src/protocol";
import { pickIcon } from "../src/webview/file-icon-lib";

const theme: IconThemeData = {
  fonts: [],
  currentColor: false,
  icons: { file: { uri: "file" }, folder: { uri: "folder" }, src: { uri: "src" }, ts: { uri: "ts" }, dts: { uri: "dts" }, pkg: { uri: "pkg" } },
  file: "file",
  folder: "folder",
  fileNames: { "package.json": "pkg" },
  fileExtensions: { ts: "ts", "d.ts": "dts" },
  folderNames: { src: "src" },
};

test("pickIcon: name, longest extension, default", () => {
  assert.equal(pickIcon(theme, "package.json", false)?.uri, "pkg");
  assert.equal(pickIcon(theme, "App.TS", false)?.uri, "ts");
  assert.equal(pickIcon(theme, "types.d.ts", false)?.uri, "dts");
  assert.equal(pickIcon(theme, "a.test.ts", false)?.uri, "ts");
  assert.equal(pickIcon(theme, "README", false)?.uri, "file");
});

test("pickIcon: folders", () => {
  assert.equal(pickIcon(theme, "src", true)?.uri, "src");
  assert.equal(pickIcon(theme, "lib", true)?.uri, "folder");
  assert.equal(pickIcon({ ...theme, folder: undefined }, "lib", true), undefined);
});
