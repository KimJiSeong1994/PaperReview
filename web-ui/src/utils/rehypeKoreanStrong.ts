import type { Element, Root, Text } from 'hast';
import type { Plugin } from 'unified';

const PUNCTUATION = /[\p{P}\p{S}]/u;
const HANGUL = /\p{Script=Hangul}/u;
const VERBATIM_TAGS = new Set(['a', 'code', 'pre', 'math', 'script', 'style', 'textarea']);

/** Map rendered `**` runs to their source offsets, excluding escaped stars and
 * character references (including numeric references for U+002A). Matching by
 * star order tolerates decoded entities and stripped indentation in the text. */
function literalDelimiters(raw: string, value: string, sourceStart: number) {
  const offsets = new Map<number, number>();
  let next = 0;
  for (const { 0: token, 1: escaped, index } of raw.matchAll(/\\([!-/:-@[-`{-~])|\*+|&(?:ast|midast|#(?:0{0,5}42|[xX]0{0,4}2[aA]));/g)) {
    if (escaped && escaped !== '*') continue;
    const at = value.indexOf('*', next);
    const count = token.startsWith('*') ? token.length : 1;
    if (at === -1 || !value.startsWith('*'.repeat(count), at)) return undefined;
    if (token === '**') offsets.set(at, sourceStart + index);
    next = at + count;
  }
  return value.includes('*', next) ? undefined : offsets;
}

function splitText(node: Text, source: string): (Text | Element)[] | undefined {
  const { value, position } = node;
  // rehype-raw can merge a generated newline after a Markdown hard break
  // with source text, producing a position without a start point.
  const start = position?.start?.offset;
  const end = position?.end?.offset;
  if (start === undefined || end === undefined || !/\*\*\p{Script=Hangul}/u.test(value)) return;
  const delimiters = literalDelimiters(source.slice(start, end), value, start);
  if (!delimiters) return;

  const result: (Text | Element)[] = [];
  let open: number | undefined;
  let emitted = 0;
  for (const { 0: run, index } of value.matchAll(/\*+/g)) {
    const offset = delimiters.get(index);
    if (run !== '**' || offset === undefined) {
      open = undefined;
      continue;
    }

    const before = source[offset - 1] ?? '';
    const after = source[offset + 2] ?? '';
    if (open !== undefined && PUNCTUATION.test(before) && HANGUL.test(after)) {
      if (open > emitted) result.push({ type: 'text', value: value.slice(emitted, open) });
      const inner: Text = { type: 'text', value: value.slice(open + 2, index) };
      result.push({ type: 'element', tagName: 'strong', properties: {}, children: [inner] });
      emitted = index + 2;
      open = undefined;
      continue;
    }

    // Require a left-flanking opener, as CommonMark does.
    open = after && !/\s/.test(after) && (!PUNCTUATION.test(after) || !before || /\s/.test(before) || PUNCTUATION.test(before))
      ? index : undefined;
  }
  if (!result.length) return;
  if (emitted < value.length) result.push({ type: 'text', value: value.slice(emitted) });
  return result;
}

/** CommonMark leaves `**15.4–22.6%**를` literal because punctuation before
 * `**` and a letter after it cannot close emphasis. Repair only leftover
 * text spans; code, math, and links stay as parsed. Run after rehype-raw. */
const rehypeKoreanStrong: Plugin<[], Root> = () => (tree, file) => {
  const source = file.toString();
  function visit(parent: Root | Element) {
    if (parent.type === 'element' && VERBATIM_TAGS.has(parent.tagName)) return;
    for (let index = 0; index < parent.children.length; index += 1) {
      const child = parent.children[index];
      if (child.type === 'element') visit(child);
      if (child.type !== 'text') continue;
      const replacement = splitText(child, source);
      if (replacement) {
        parent.children.splice(index, 1, ...replacement);
        index += replacement.length - 1;
      }
    }
  }
  visit(tree);
};

export default rehypeKoreanStrong;
