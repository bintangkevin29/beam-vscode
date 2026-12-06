const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const LIST_ITEM = /^ {0,3}(?:[-*+]|\d{1,9}[.)])(?:[ \t]|$)/;
const DEFINITION = /^ {0,3}\[[^\]\n]+\]:/m;

/**
 * Splits a reply at the blank lines between its top-level blocks, so that a block whose text did not change need not be parsed and rendered again while the reply streams in. The blocks join to `text`: each keeps the blank lines after it.
 * It splits only where the parts cannot change each other: not inside a fenced block, not before an indented line (a continuation of a list item), not between two list items, and not at all when the text has a link definition, which can belong to a link in another block.
 */
export function splitBlocks(text: string): string[] {
  if (!text.includes("\n\n") || DEFINITION.test(text)) return [text];
  const blocks: string[] = [];
  let start = 0;
  let fence: { char: string; length: number } | undefined;
  let firstLine = "";
  let offset = 0;
  while (offset < text.length) {
    const end = text.indexOf("\n", offset);
    const lineEnd = end === -1 ? text.length : end;
    const line = text.slice(offset, lineEnd);
    const next = lineEnd + 1;
    if (fence) {
      const closing = FENCE.exec(line);
      if (closing && closing[1]![0] === fence.char && closing[1]!.length >= fence.length && line.trim() === closing[1]) fence = undefined;
    } else if (line.trim() === "") {
      let after = next;
      while (after < text.length && isBlank(text, after)) after = text.indexOf("\n", after) + 1 || text.length;
      if (after >= text.length) break;
      const following = text.slice(after, lineOf(text, after));
      const split = start < after && !/^(?: {2,}|\t)/.test(following) && !(LIST_ITEM.test(following) && LIST_ITEM.test(firstLine));
      if (split) {
        blocks.push(text.slice(start, after));
        start = after;
        firstLine = "";
      }
      offset = after;
      continue;
    } else {
      const opening = FENCE.exec(line);
      if (opening) fence = { char: opening[1]![0]!, length: opening[1]!.length };
    }
    if (!firstLine && line.trim() !== "") firstLine = line;
    offset = next;
  }
  blocks.push(text.slice(start));
  return blocks;
}

/** A path with a file extension, such as `src/chat.ts` or `chat.ts:12-18`. The extension is short and starts with a letter, so `beam.agentRoot` and `composer-2.5` do not count. */
const FILE_PATH = /^(?:[A-Za-z]:)?[\\/]?(?:[\w@.~-]+[\\/])*[\w@.-]+\.[A-Za-z][A-Za-z0-9]{0,4}(?::\d+(?:-\d+)?)?$/;

export function isFilePath(text: string): boolean {
  return FILE_PATH.test(text);
}

function lineOf(text: string, from: number): number {
  const end = text.indexOf("\n", from);
  return end === -1 ? text.length : end;
}

function isBlank(text: string, from: number): boolean {
  return text.slice(from, lineOf(text, from)).trim() === "";
}
