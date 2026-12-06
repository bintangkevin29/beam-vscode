import assert from "node:assert/strict";
import { test } from "node:test";
import { MAX_FINDINGS, parseFindings, parseVerdicts, rank, reviewPrompt, reviewText, runReview, verifyPrompt } from "../src/code-review";
import type { ReviewFinding, ReviewStep } from "../src/protocol";

const fence = "`".repeat(3);
const block = (value: unknown) => `Some thinking first.\n\n${fence}json\n${JSON.stringify(value)}\n${fence}`;
const raw = (over: Record<string, unknown> = {}) => ({ file: "src/a.ts", start_line: 3, end_line: 5, severity: "high", kind: "defect", title: "Wrong check", detail: "It fails.", confidence: 0.9, ...over });
const finding = (over: Partial<ReviewFinding> = {}): ReviewFinding => ({ id: "F1", file: "src/a.ts", startLine: 3, endLine: 5, severity: "high", kind: "defect", title: "Wrong check", detail: "It fails.", confidence: 0.9, ...over });
const target = { subject: "the uncommitted changes" };

test("a findings block gets IDs, clamped numbers and defaults, and an entry with no file or title is dropped", () => {
  const findings = parseFindings(block({ findings: [raw(), raw({ file: "" }), raw({ title: 7 }), raw({ severity: "urgent", kind: "style", start_line: 0, end_line: 1, confidence: 4, detail: "" }), null] }));
  assert.deepEqual(findings.map((item) => item.id), ["F1", "F2"]);
  assert.deepEqual(findings[1], { id: "F2", file: "src/a.ts", startLine: 1, endLine: 1, severity: "medium", kind: "defect", title: "Wrong check", detail: "Wrong check", confidence: 1 });
});

test("the last json block wins, bare braces work, and a reply with no block throws", () => {
  assert.equal(parseFindings(`${block({ findings: [raw({ title: "old" })] })}\n\nOn second thought:\n${block({ findings: [raw({ title: "new" })] })}`)[0]?.title, "new");
  assert.equal(parseFindings(`done {"findings": [${JSON.stringify(raw())}]}`).length, 1);
  assert.deepEqual(parseFindings(block({ findings: [] })), []);
  assert.throws(() => parseFindings("I found nothing."), /no findings block/);
  assert.throws(() => parseFindings(block({ verdicts: [] })), /no findings block/);
});

test("verdicts are read by ID, and an unknown verdict counts as uncertain", () => {
  const verdicts = parseVerdicts(block({ verdicts: [{ id: "F1", verdict: "confirmed", reason: "Line 4 shows it.", duplicate_of: null }, { id: "F2", verdict: "maybe", reason: "", duplicate_of: "F1" }, { verdict: "confirmed" }] }));
  assert.deepEqual([...verdicts], [["F1", { verdict: "confirmed", reason: "Line 4 shows it." }], ["F2", { verdict: "uncertain", reason: "", duplicateOf: "F1" }]]);
  assert.throws(() => parseVerdicts("no block"), /no verdicts block/);
});

test("rank drops rejected findings and repeats, orders by severity, then confirmed, then confidence, and gives the advice", () => {
  const findings = [
    finding({ id: "F1", severity: "low", confidence: 0.9 }),
    finding({ id: "F2", severity: "medium", confidence: 0.4 }),
    finding({ id: "F3", severity: "medium", confidence: 0.8 }),
    finding({ id: "F4", severity: "high", confidence: 0.5 }),
    finding({ id: "F5", title: "Repeat" }),
    finding({ id: "F6", title: "Wrong claim" }),
    finding({ id: "F7", severity: "medium", confidence: 0.1 }),
  ];
  const verdicts = new Map([
    ["F2", { verdict: "confirmed" as const, reason: "Yes." }],
    ["F3", { verdict: "uncertain" as const, reason: "Maybe." }],
    ["F4", { verdict: "uncertain" as const, reason: "Maybe." }],
    ["F5", { verdict: "confirmed" as const, reason: "Same.", duplicateOf: "F4" }],
    ["F6", { verdict: "rejected" as const, reason: "The guard is on line 9." }],
    ["F9", { verdict: "rejected" as const, reason: "No such finding." }],
  ]);
  const result = rank(findings, verdicts, "x");
  // F7 has no verdict, so it stays, unchecked.
  assert.deepEqual(result.findings.map((item) => [item.id, item.verdict]), [["F4", "uncertain"], ["F2", "confirmed"], ["F3", "uncertain"], ["F7", undefined], ["F1", undefined]]);
  assert.deepEqual(result.dropped, [{ id: "F5", title: "Repeat", reason: "Same." }, { id: "F6", title: "Wrong claim", reason: "The guard is on line 9." }]);
  // The only high finding is uncertain, so the advice is "fix", not "block".
  assert.equal(result.advice, "fix");
  assert.equal(rank([finding()], new Map([["F1", { verdict: "confirmed" as const, reason: "" }]]), "x").advice, "block");
  assert.equal(rank([finding({ severity: "low" })], new Map(), "x").advice, "merge");
  assert.equal(rank([], new Map(), "x").advice, "merge");
});

test("a repeat of itself or of an unknown finding stays, and findings over the cap move to dropped", () => {
  const verdicts = new Map([["F1", { verdict: "confirmed" as const, reason: "", duplicateOf: "F1" }], ["F2", { verdict: "confirmed" as const, reason: "", duplicateOf: "F8" }]]);
  assert.equal(rank([finding(), finding({ id: "F2" })], verdicts, "x").findings.length, 2);
  const many = Array.from({ length: MAX_FINDINGS + 2 }, (_, index) => finding({ id: `F${index + 1}`, confidence: 1 - index / 100 }));
  const result = rank(many, new Map(), "x");
  assert.equal(result.findings.length, MAX_FINDINGS);
  assert.deepEqual(result.dropped.map((item) => item.id), [`F${MAX_FINDINGS + 1}`, `F${MAX_FINDINGS + 2}`]);
});

test("the prompts carry the change, the findings and their output format", () => {
  const prompt = reviewPrompt({ subject: "merge request !7 (Fix login)", intent: "Fixes the login redirect." });
  assert.match(prompt, /What to review: merge request !7 \(Fix login\)\./);
  assert.match(prompt, /<description>\nFixes the login redirect\.\n<\/description>/);
  assert.match(prompt, /"findings": \[/);
  assert.doesNotMatch(reviewPrompt(target), /<description>/);
  const check = verifyPrompt(target, [finding()]);
  assert.match(check, /<findings>\n\[\n {2}\{\n {4}"id": "F1",\n {4}"file": "src\/a\.ts",\n {4}"start_line": 3/);
  assert.match(check, /"verdicts": \[/);
  assert.doesNotMatch(check, /"confidence"/);
});

test("runReview asks twice in separate prompts, reports the steps, and skips the verify step when nothing was found", async () => {
  const prompts: string[] = [];
  const steps: ReviewStep[] = [];
  const answers = [block({ findings: [raw(), raw({ severity: "low", title: "Nit" })] }), block({ verdicts: [{ id: "F1", verdict: "confirmed", reason: "Yes.", duplicate_of: null }, { id: "F2", verdict: "rejected", reason: "Style.", duplicate_of: null }] })];
  const result = await runReview(async (prompt) => (prompts.push(prompt), answers.shift()!), target, (step) => steps.push(step));
  assert.deepEqual(steps, ["review", "verify"]);
  assert.equal(prompts.length, 2);
  assert.match(prompts[1]!, /"title": "Nit"/);
  assert.equal(result.advice, "block");
  assert.deepEqual(result.dropped.map((item) => item.id), ["F2"]);

  steps.length = 0;
  const clean = await runReview(async () => block({ findings: [] }), target, (step) => steps.push(step));
  assert.deepEqual(steps, ["review"]);
  assert.deepEqual(clean, { advice: "merge", findings: [], dropped: [], subject: target.subject });
  await assert.rejects(runReview(async () => "no block", target, () => {}), /no findings block/);
});

test("the review as text for the chat names each finding's place, kind and verdict", () => {
  const text = reviewText(rank([finding(), finding({ id: "F2", severity: "low", startLine: 9, endLine: 9, title: "Nit", detail: "Small." })], new Map([["F1", { verdict: "confirmed" as const, reason: "" }]]), "the uncommitted changes"));
  assert.equal(text, "Code review: the uncommitted changes. Do not merge as it is.\n- [high] src/a.ts:3-5 (defect, confirmed) Wrong check\n  It fails.\n- [low] src/a.ts:9 (defect) Nit\n  Small.");
  assert.match(reviewText(rank([], new Map(), "x")), /\nNo findings\.$/);
});
