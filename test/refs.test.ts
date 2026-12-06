import assert from "node:assert/strict";
import { test } from "node:test";
import { DIFF_URI, PROBLEMS_URI, terminalUri, type Attachment } from "../src/protocol";
import { findTokens, insertAt, pickToken, sameReference, segments, tokenBeforeCaret, tokenNames, usedAttachments, userMessageParts } from "../src/refs";

const file = (path: string, folder = false): Attachment => ({ kind: "file", path, folder });
const selection = (uri: string, text = "code"): Attachment => ({ kind: "text", uri, text });
const image: Attachment = { kind: "image", name: "shot.png", mimeType: "image/png", data: "AAAA" };
const problems: Attachment = { kind: "text", uri: PROBLEMS_URI, text: "Problems in VS Code: 1 error in 1 file." };

test("a file has the name as the short token and the path under the root as the long token", () => {
  assert.deepEqual(tokenNames(file("/repo/auth.ts"), "/repo"), { short: "@auth.ts", long: "@auth.ts" });
  assert.deepEqual(tokenNames(file("/repo/src/auth.ts"), "/repo"), { short: "@auth.ts", long: "@src/auth.ts" });
  assert.deepEqual(tokenNames(file("/repo/src/deep/auth.ts"), "/repo/"), { short: "@auth.ts", long: "@src/deep/auth.ts" });
});

test("a folder adds a trailing slash to both tokens", () => {
  assert.deepEqual(tokenNames(file("/repo/src", true), "/repo"), { short: "@src/", long: "@src/" });
  assert.deepEqual(tokenNames(file("/repo/apps/web", true), "/repo"), { short: "@web/", long: "@apps/web/" });
  assert.deepEqual(tokenNames(file("/repo/apps/web/", true), "/repo"), { short: "@web/", long: "@apps/web/" });
});

test("a path outside the root, or no root, gives the absolute path as the long token", () => {
  assert.deepEqual(tokenNames(file("/other/x.ts"), "/repo"), { short: "@x.ts", long: "@/other/x.ts" });
  assert.deepEqual(tokenNames(file("/repo-old/x.ts"), "/repo"), { short: "@x.ts", long: "@/repo-old/x.ts" });
  assert.deepEqual(tokenNames(file("/repo"), "/repo"), { short: "@repo", long: "@/repo" });
  assert.deepEqual(tokenNames(file("/repo/src/x.ts"), undefined), { short: "@x.ts", long: "@/repo/src/x.ts" });
  assert.deepEqual(tokenNames(file("/other/dir", true), "/repo"), { short: "@dir/", long: "@/other/dir/" });
});

test("Windows paths use slashes in the tokens, and the drive letter case does not matter", () => {
  assert.deepEqual(tokenNames(file("C:\\repo\\a.ts"), "C:\\repo"), { short: "@a.ts", long: "@a.ts" });
  assert.deepEqual(tokenNames(file("C:\\repo\\src\\a.ts"), "C:\\repo\\"), { short: "@a.ts", long: "@src/a.ts" });
  assert.deepEqual(tokenNames(file("c:\\repo\\src", true), "C:\\repo"), { short: "@src/", long: "@src/" });
  assert.deepEqual(tokenNames(file("C:\\other\\x.ts"), "C:\\repo"), { short: "@x.ts", long: "@C:/other/x.ts" });
});

test("a selection adds the lines to the file's tokens", () => {
  assert.deepEqual(tokenNames(selection("file:///repo/src/auth.ts#L10-L12"), "/repo"), { short: "@auth.ts:10-12", long: "@src/auth.ts:10-12" });
  assert.deepEqual(tokenNames(selection("file:///repo/src/auth.ts#L5"), "/repo"), { short: "@auth.ts:5", long: "@src/auth.ts:5" });
  assert.deepEqual(tokenNames(selection("file:///repo/src/auth.ts#L5-L5"), "/repo"), { short: "@auth.ts:5", long: "@src/auth.ts:5" });
  assert.deepEqual(tokenNames(selection("file:///other/auth.ts#L1-L2"), "/repo"), { short: "@auth.ts:1-2", long: "@/other/auth.ts:1-2" });
  assert.deepEqual(tokenNames(selection("file:///repo/auth.ts#L1-L2"), undefined), { short: "@auth.ts:1-2", long: "@/repo/auth.ts:1-2" });
});

test("a selection's file path is decoded from the URI", () => {
  assert.deepEqual(tokenNames(selection("file:///repo/caf%C3%A9/menu%23new.ts#L3"), "/repo"), { short: "@menu#new.ts:3", long: "@café/menu#new.ts:3" });
  assert.deepEqual(tokenNames(selection("file:///repo/app/%5Bid%5D/page.tsx#L1-L4"), "/repo"), { short: "@page.tsx:1-4", long: "@app/[id]/page.tsx:1-4" });
  assert.deepEqual(tokenNames(selection("file:///C:/repo/src/a.ts#L7"), "C:\\repo"), { short: "@a.ts:7", long: "@src/a.ts:7" });
  assert.deepEqual(tokenNames(selection("file:///c%3A/repo/src/a.ts#L7-L9"), "C:\\repo"), { short: "@a.ts:7-9", long: "@src/a.ts:7-9" });
  assert.deepEqual(tokenNames(selection("file:///d%3A/other/a.ts#L7"), "C:\\repo"), { short: "@a.ts:7", long: "@d:/other/a.ts:7" });
});

test("images and text attachments without a file position have no tokens", () => {
  assert.equal(tokenNames(image, "/repo"), undefined);
  assert.equal(tokenNames(problems, "/repo"), undefined);
  assert.equal(tokenNames(selection(DIFF_URI), "/repo"), undefined);
  assert.equal(tokenNames(selection(terminalUri("pnpm test")), "/repo"), undefined);
  assert.equal(tokenNames(selection("file:///repo/a.ts"), "/repo"), undefined);
  assert.equal(tokenNames(selection("untitled:Untitled-1#L1-L2"), "/repo"), undefined);
  assert.equal(tokenNames(selection("not a uri"), "/repo"), undefined);
});

test("an attachment with a space in its path has no token", () => {
  assert.equal(tokenNames(file("/repo/my file.ts"), "/repo"), undefined);
  assert.equal(tokenNames(file("/repo/my dir/a.ts"), "/repo"), undefined);
  assert.equal(tokenNames(file("/repo/my dir", true), "/repo"), undefined);
  assert.equal(tokenNames(file("/other dir/a.ts"), "/repo"), undefined);
  assert.equal(tokenNames(selection("file:///repo/my%20file.ts#L1-L2"), "/repo"), undefined);
});

test("the same path, or the same selection, is the same reference", () => {
  assert.ok(sameReference(file("/repo/a.ts"), file("/repo/a.ts")));
  assert.ok(sameReference(file("C:\\repo\\a.ts"), file("c:/repo/a.ts")));
  assert.ok(sameReference(file("/repo/src", true), file("/repo/src/", true)));
  assert.ok(!sameReference(file("/repo/a.ts"), file("/repo/b.ts")));
  assert.ok(!sameReference(file("/repo/a", true), file("/repo/a")));
  assert.ok(sameReference(selection("file:///repo/a.ts#L1-L2", "one"), selection("file:///repo/a.ts#L1-L2", "")));
  assert.ok(sameReference(selection("file:///repo/a.ts#L5"), selection("file:///repo/a.ts#L5-L5")));
  assert.ok(!sameReference(selection("file:///repo/a.ts#L1-L2"), selection("file:///repo/a.ts#L1-L3")));
  assert.ok(!sameReference(selection("file:///repo/a.ts#L1-L2"), selection("file:///repo/b.ts#L1-L2")));
  assert.ok(!sameReference(file("/repo/a.ts"), selection("file:///repo/a.ts#L1")));
  assert.ok(sameReference(problems, selection(PROBLEMS_URI, "later")));
  assert.ok(!sameReference(problems, selection(DIFF_URI)));
  assert.ok(sameReference(image, image));
  assert.ok(!sameReference(image, { ...image }));
});

test("pickToken takes the short token when it is free or already means the same reference", () => {
  assert.equal(pickToken(file("/repo/src/auth.ts"), "/repo", new Map()), "@auth.ts");
  assert.equal(pickToken(file("/repo/src/auth.ts"), "/repo", new Map([["@auth.ts", file("/repo/src/auth.ts")]])), "@auth.ts");
  assert.equal(pickToken(file("/repo/src/auth.ts"), "/repo", new Map([["@other.ts", file("/repo/other.ts")]])), "@auth.ts");
});

test("pickToken takes the long token when another reference has the short one", () => {
  const tokens = new Map([["@auth.ts", file("/repo/lib/auth.ts")]]);
  assert.equal(pickToken(file("/repo/src/auth.ts"), "/repo", tokens), "@src/auth.ts");
  assert.equal(pickToken(file("/other/auth.ts"), "/repo", tokens), "@/other/auth.ts");
  assert.equal(pickToken(file("/repo/src/auth.ts"), undefined, tokens), "@/repo/src/auth.ts");
});

test("pickToken gives no token when both tokens belong to other references, or when the attachment has none", () => {
  assert.equal(pickToken(file("/repo/auth.ts"), "/repo", new Map([["@auth.ts", file("/repo/lib/auth.ts")]])), undefined);
  assert.equal(pickToken(image, "/repo", new Map()), undefined);
  assert.equal(pickToken(problems, "/repo", new Map()), undefined);
  assert.equal(pickToken(file("/repo/a b.ts"), "/repo", new Map()), undefined);
});

test("two selections of the same file and range share one token", () => {
  const first = selection("file:///repo/src/auth.ts#L10-L12", "first");
  const again = selection("file:///repo/src/auth.ts#L10-L12", "second");
  const otherRange = selection("file:///repo/src/auth.ts#L20-L22");
  const tokens = new Map<string, Attachment>([["@auth.ts:10-12", first]]);
  assert.equal(pickToken(again, "/repo", tokens), "@auth.ts:10-12");
  assert.equal(pickToken(otherRange, "/repo", tokens), "@auth.ts:20-22");
  assert.equal(pickToken(selection("file:///repo/lib/auth.ts#L10-L12"), "/repo", tokens), "@lib/auth.ts:10-12");
});

const found = (text: string, tokens: string[]) => findTokens(text, tokens).map(({ start, end, token }) => `${start}-${end} ${token}`);

test("a token is found at the start, in the middle and at the end of the text", () => {
  assert.deepEqual(found("@auth.ts", ["@auth.ts"]), ["0-8 @auth.ts"]);
  assert.deepEqual(found("fix @auth.ts now", ["@auth.ts"]), ["4-12 @auth.ts"]);
  assert.deepEqual(found("fix @auth.ts", ["@auth.ts"]), ["4-12 @auth.ts"]);
  assert.deepEqual(found("a @x.ts b @x.ts", ["@x.ts"]), ["2-7 @x.ts", "10-15 @x.ts"]);
  assert.deepEqual(found("fix\n@auth.ts\t@b.ts\u00A0@c.ts", ["@auth.ts", "@b.ts", "@c.ts"]), ["4-12 @auth.ts", "13-18 @b.ts", "19-24 @c.ts"]);
});

test("a token needs the start of the text or whitespace before it", () => {
  assert.deepEqual(found("mail me@auth.ts", ["@auth.ts"]), []);
  assert.deepEqual(found("(@auth.ts)", ["@auth.ts"]), []);
  assert.deepEqual(found("x@auth.ts @auth.ts", ["@auth.ts"]), ["10-18 @auth.ts"]);
});

test("a token ends at the end of the text, whitespace or sentence punctuation", () => {
  const tokens = ["@auth.ts"];
  for (const punctuation of [",", ";", ":", "!", "?", ")", "]", "}", "\"", "'"]) {
    assert.deepEqual(found(`see @auth.ts${punctuation} ok`, tokens), ["4-12 @auth.ts"], punctuation);
  }
  assert.deepEqual(found("see @auth.ts.", tokens), ["4-12 @auth.ts"]);
  assert.deepEqual(found("see @auth.ts. Next", tokens), ["4-12 @auth.ts"]);
  assert.deepEqual(found("see @auth.ts.\nNext", tokens), ["4-12 @auth.ts"]);
  assert.deepEqual(found("see @auth.ts:", tokens), ["4-12 @auth.ts"]);
  assert.deepEqual(found("see @auth.ts: why", tokens), ["4-12 @auth.ts"]);
});

test("a token does not match inside a longer name or path", () => {
  assert.deepEqual(found("@auth.tsx", ["@auth.ts"]), []);
  assert.deepEqual(found("@auth.ts.bak", ["@auth.ts"]), []);
  assert.deepEqual(found("@auth.ts-old", ["@auth.ts"]), []);
  assert.deepEqual(found("@auth.ts/x", ["@auth.ts"]), []);
  assert.deepEqual(found("@src/auth.ts", ["@src/"]), []);
  assert.deepEqual(found("@AUTH.ts @Auth.ts", ["@auth.ts"]), []);
});

test("a token does not match inside a selection token", () => {
  assert.deepEqual(found("@auth.ts:10-12", ["@auth.ts"]), []);
  assert.deepEqual(found("@auth.ts:10", ["@auth.ts"]), []);
  assert.deepEqual(found("@auth.ts:10-12", ["@auth.ts:10"]), []);
  assert.deepEqual(found("@auth.ts:10-12", ["@auth.ts:10-1"]), []);
  assert.deepEqual(found("@auth.ts:10-12", ["@auth.ts:10-12"]), ["0-14 @auth.ts:10-12"]);
});

test("the longest token wins where tokens share a prefix", () => {
  const tokens = ["@auth.ts", "@auth.ts:10-12", "@auth.ts:10"];
  assert.deepEqual(found("@auth.ts:10-12 @auth.ts @auth.ts:10", tokens), ["0-14 @auth.ts:10-12", "15-23 @auth.ts", "24-35 @auth.ts:10"]);
  assert.deepEqual(found("@auth.ts:10-13", tokens), []);
  assert.deepEqual(found("@auth.ts: 10-13", tokens), ["0-8 @auth.ts"]);
});

test("tokens that are one space apart are both found", () => {
  assert.deepEqual(found("@a.ts @b.ts", ["@a.ts", "@b.ts"]), ["0-5 @a.ts", "6-11 @b.ts"]);
  assert.deepEqual(found("@a.ts,@b.ts", ["@a.ts", "@b.ts"]), ["0-5 @a.ts"]);
  assert.deepEqual(found("@src/ @src/a.ts", ["@src/", "@src/a.ts"]), ["0-5 @src/", "6-15 @src/a.ts"]);
});

test("unknown text, an empty text and a lone @ give no tokens", () => {
  assert.deepEqual(found("", ["@a.ts"]), []);
  assert.deepEqual(found("hello @b.ts @", ["@a.ts"]), []);
  assert.deepEqual(found("hello @a.ts", []), []);
  assert.deepEqual(found("hello @ @a.ts", ["@", "a.ts", "@a.ts"]), ["8-13 @a.ts"]);
});

test("tokens come from any iterable, and repeated tokens count once", () => {
  assert.deepEqual(found("@a.ts", ["@a.ts", "@a.ts"]), ["0-5 @a.ts"]);
  assert.deepEqual(
    findTokens("@a.ts", new Map([["@a.ts", file("/repo/a.ts")]]).keys()).map(({ token }) => token),
    ["@a.ts"],
  );
});

test("segments alternate plain text and tokens, and join back to the text", () => {
  const text = "look at @auth.ts:10-12, and @src/ plus @auth.ts";
  const parts = segments(text, ["@auth.ts", "@auth.ts:10-12", "@src/"]);
  assert.deepEqual(parts, [
    { token: false, text: "look at " },
    { token: true, text: "@auth.ts:10-12" },
    { token: false, text: ", and " },
    { token: true, text: "@src/" },
    { token: false, text: " plus " },
    { token: true, text: "@auth.ts" },
  ]);
  assert.equal(parts.map((part) => part.text).join(""), text);
});

test("segments of a text without tokens, an empty text and a text of only a token", () => {
  assert.deepEqual(segments("no tokens here @x", ["@a.ts"]), [{ token: false, text: "no tokens here @x" }]);
  assert.deepEqual(segments("", ["@a.ts"]), []);
  assert.deepEqual(segments("@a.ts", ["@a.ts"]), [{ token: true, text: "@a.ts" }]);
  assert.deepEqual(segments("@a.ts @b.ts", ["@a.ts", "@b.ts"]), [
    { token: true, text: "@a.ts" },
    { token: false, text: " " },
    { token: true, text: "@b.ts" },
  ]);
});

test("insertAt in the middle of a word puts a space on both sides", () => {
  assert.deepEqual(insertAt("hello world", 5, 5, "@a.ts"), { value: "hello @a.ts world", caret: 12 });
  assert.deepEqual(insertAt("helloworld", 5, 5, "@a.ts"), { value: "hello @a.ts world", caret: 12 });
});

test("insertAt at the end adds a space after the token, so the user can keep typing", () => {
  assert.deepEqual(insertAt("look at", 7, 7, "@a.ts"), { value: "look at @a.ts ", caret: 14 });
  assert.deepEqual(insertAt("look at ", 8, 8, "@a.ts"), { value: "look at @a.ts ", caret: 14 });
  assert.deepEqual(insertAt("", 0, 0, "@a.ts"), { value: "@a.ts ", caret: 6 });
});

test("insertAt adds no space where whitespace is already there", () => {
  assert.deepEqual(insertAt("look at  now", 8, 8, "@a.ts"), { value: "look at @a.ts now", caret: 14 });
  assert.deepEqual(insertAt("a b", 2, 2, "@a.ts"), { value: "a @a.ts b", caret: 8 });
  assert.deepEqual(insertAt("a\nb", 2, 2, "@a.ts"), { value: "a\n@a.ts b", caret: 8 });
  assert.deepEqual(insertAt("a \nb", 2, 2, "@a.ts"), { value: "a @a.ts\nb", caret: 7 });
});

test("insertAt at the start of the text puts no space before the token", () => {
  assert.deepEqual(insertAt("fix it", 0, 0, "@a.ts"), { value: "@a.ts fix it", caret: 6 });
  assert.deepEqual(insertAt(" fix", 0, 0, "@a.ts"), { value: "@a.ts fix", caret: 6 });
});

test("insertAt replaces the range, for example the @ and the query that the user typed", () => {
  assert.deepEqual(insertAt("look at @au now", 8, 11, "@auth.ts"), { value: "look at @auth.ts now", caret: 17 });
  assert.deepEqual(insertAt("look at @au", 8, 11, "@auth.ts"), { value: "look at @auth.ts ", caret: 17 });
  assert.deepEqual(insertAt("@au", 0, 3, "@auth.ts"), { value: "@auth.ts ", caret: 9 });
  assert.deepEqual(insertAt("ab cd ef", 3, 5, "@x"), { value: "ab @x ef", caret: 6 });
  assert.deepEqual(insertAt("abcdef", 2, 4, "@x"), { value: "ab @x ef", caret: 6 });
});

test("insertAt keeps the positions in the value", () => {
  assert.deepEqual(insertAt("ab", 9, 9, "@x"), { value: "ab @x ", caret: 6 });
  assert.deepEqual(insertAt("ab", -3, -1, "@x"), { value: "@x ab", caret: 3 });
  assert.deepEqual(insertAt("abcd", 3, 1, "@x"), { value: "abc @x d", caret: 7 });
});

test("Backspace after a token deletes the token, and after a token and one space deletes both", () => {
  const tokens = ["@auth.ts", "@a.ts"];
  assert.deepEqual(tokenBeforeCaret("look @auth.ts", 13, tokens), { start: 5, end: 13 });
  assert.deepEqual(tokenBeforeCaret("look @auth.ts ", 14, tokens), { start: 5, end: 14 });
  assert.deepEqual(tokenBeforeCaret("look @auth.ts more", 14, tokens), { start: 5, end: 14 });
  assert.deepEqual(tokenBeforeCaret("look @auth.ts more", 13, tokens), { start: 5, end: 13 });
  assert.deepEqual(tokenBeforeCaret("@a.ts @auth.ts", 5, tokens), { start: 0, end: 5 });
  assert.deepEqual(tokenBeforeCaret("@a.ts @auth.ts", 6, tokens), { start: 0, end: 6 });
});

test("Backspace does nothing special in a token, after two spaces, or after unknown text", () => {
  const tokens = ["@auth.ts"];
  assert.equal(tokenBeforeCaret("look @auth.ts", 10, tokens), undefined);
  assert.equal(tokenBeforeCaret("look @auth.ts", 6, tokens), undefined);
  assert.equal(tokenBeforeCaret("look @auth.ts", 5, tokens), undefined);
  assert.equal(tokenBeforeCaret("look @auth.ts  ", 15, tokens), undefined);
  assert.equal(tokenBeforeCaret("look @auth.ts\n", 14, tokens), undefined);
  assert.equal(tokenBeforeCaret("look @other.ts", 14, tokens), undefined);
  assert.equal(tokenBeforeCaret("look @auth.tsx", 13, tokens), undefined);
  assert.equal(tokenBeforeCaret("look @auth.ts", 0, tokens), undefined);
  assert.equal(tokenBeforeCaret("", 0, tokens), undefined);
  assert.equal(tokenBeforeCaret("me@auth.ts", 10, tokens), undefined);
});

test("only the first attachment of a token is used, in the order of the text", () => {
  const auth = file("/repo/src/auth.ts");
  const dir = file("/repo/src", true);
  const lines = selection("file:///repo/src/auth.ts#L1-L2");
  const tokens = new Map<string, Attachment>([
    ["@auth.ts", auth],
    ["@src/", dir],
    ["@auth.ts:1-2", lines],
    ["@gone.ts", file("/repo/gone.ts")],
  ]);
  assert.deepEqual(usedAttachments("a @src/ b @auth.ts c @auth.ts:1-2 d @src/ e @auth.ts", tokens), [dir, auth, lines]);
  assert.deepEqual(usedAttachments("nothing here", tokens), []);
  assert.deepEqual(usedAttachments("", tokens), []);
});

test("two tokens of the same reference give one attachment", () => {
  const auth = file("/repo/src/auth.ts");
  const tokens = new Map<string, Attachment>([
    ["@auth.ts", auth],
    ["@src/auth.ts", file("/repo/src/auth.ts")],
  ]);
  assert.deepEqual(usedAttachments("@src/auth.ts and @auth.ts", tokens), [file("/repo/src/auth.ts")]);
});

test("a live message turns files, folders and selections into tokens, and keeps images and problems as chips", () => {
  const auth = file("/repo/src/auth.ts");
  const dir = file("/repo/apps/web", true);
  const lines = selection("file:///repo/src/auth.ts#L10-L12");
  const result = userMessageParts("compare @auth.ts:10-12 with @web/, then @auth.ts.", [auth, dir, lines, image, problems], "/repo");
  assert.deepEqual(result.segments, [
    { token: false, text: "compare " },
    { token: true, text: "@auth.ts:10-12", attachment: lines },
    { token: false, text: " with " },
    { token: true, text: "@web/", attachment: dir },
    { token: false, text: ", then " },
    { token: true, text: "@auth.ts", attachment: auth },
    { token: false, text: "." },
  ]);
  assert.deepEqual(result.chips, [image, problems]);
});

test("a live message matches the long token too", () => {
  const first = file("/repo/src/auth.ts");
  const second = file("/repo/lib/auth.ts");
  const result = userMessageParts("@auth.ts and @lib/auth.ts", [first, second], "/repo");
  assert.deepEqual(
    result.segments.filter((part) => part.token).map((part) => [part.text, part.attachment]),
    [
      ["@auth.ts", first],
      ["@lib/auth.ts", second],
    ],
  );
  assert.deepEqual(result.chips, []);
});

test("when two files share a short token, the one whose long token is in the text is not given the short one", () => {
  const first = file("/repo/src/auth.ts");
  const second = file("/repo/lib/auth.ts");
  for (const attachments of [[first, second], [second, first]]) {
    const result = userMessageParts("@lib/auth.ts and @auth.ts", attachments, "/repo");
    assert.deepEqual(
      result.segments.filter((part) => part.token).map((part) => [part.text, part.attachment]),
      [
        ["@lib/auth.ts", second],
        ["@auth.ts", first],
      ],
    );
    assert.deepEqual(result.chips, []);
  }
});

test("a replayed message finds a file attachment with an absolute path, and a selection without text", () => {
  const auth = file("/repo/src/auth.ts");
  const lines = selection("file:///repo/src/auth.ts#L10-L12", "");
  const result = userMessageParts("explain @auth.ts:10-12 and @src/auth.ts", [auth, lines], "/repo");
  assert.deepEqual(result.segments, [
    { token: false, text: "explain " },
    { token: true, text: "@auth.ts:10-12", attachment: lines },
    { token: false, text: " and " },
    { token: true, text: "@src/auth.ts", attachment: auth },
  ]);
  assert.deepEqual(result.chips, []);
});

test("without a root, a message finds the short and the absolute token", () => {
  const auth = file("/repo/src/auth.ts");
  const other = file("/elsewhere/x.ts");
  assert.deepEqual(
    userMessageParts("@auth.ts @/elsewhere/x.ts", [auth, other], undefined).segments.filter((part) => part.token).map((part) => part.attachment),
    [auth, other],
  );
});

test("an image stays a chip, even when its name is in the text", () => {
  const result = userMessageParts("see @shot.png", [image], "/repo");
  assert.deepEqual(result.segments, [{ token: false, text: "see @shot.png" }]);
  assert.deepEqual(result.chips, [image]);
});

test("an attachment whose token is not in the text stays a chip, and an unknown token stays text", () => {
  const auth = file("/repo/src/auth.ts");
  const other = file("/repo/src/other.ts");
  const spaced = file("/repo/my file.ts");
  const result = userMessageParts("read @auth.ts and @unknown.ts and @my file.ts", [auth, other, spaced], "/repo");
  assert.deepEqual(result.segments, [
    { token: false, text: "read " },
    { token: true, text: "@auth.ts", attachment: auth },
    { token: false, text: " and @unknown.ts and @my file.ts" },
  ]);
  assert.deepEqual(result.chips, [other, spaced]);
});

test("the same attachment twice makes no chip when its token is in the text", () => {
  const result = userMessageParts("@auth.ts", [file("/repo/src/auth.ts"), file("/repo/src/auth.ts")], "/repo");
  assert.deepEqual(result.chips, []);
  assert.equal(result.segments.length, 1);
});

test("a message without text or attachments has no parts", () => {
  assert.deepEqual(userMessageParts("", [], "/repo"), { segments: [], chips: [] });
  assert.deepEqual(userMessageParts("hello", [], "/repo"), { segments: [{ token: false, text: "hello" }], chips: [] });
});
