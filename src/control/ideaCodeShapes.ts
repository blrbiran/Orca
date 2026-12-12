import { z } from "zod";
import { canonicalTimestampSchema, safeInteger } from "./schema.js";

const identifier = "[A-Za-z_$][\\w$]*";
const name = `${identifier}(?:\\s*\\.\\s*${identifier})*`;
const plain = new RegExp(`^${identifier}$`);
const reserved = new Set(["if", "for", "while", "switch", "catch", "return", "typeof", "function", "new", "true", "false", "null", "undefined", "NaN", "Infinity"]);
const languages = new Set(["js", "ts", "javascript", "typescript", "jsx", "tsx", "mjs", "cjs"]);
const cap = 32;

export const ideaShapeFindingSchema = z.object({
  kind: z.enum(["changed", "mixed", "unstated", "not-mentioned", "statement-only", "limit"]),
  key: z.string(), expected: z.array(z.string()),
  found: z.array(z.object({ location: z.string(), signature: z.string() }).strict()),
  skipped: z.number().int().positive().optional(),
  /**
   * #640 disposition (2026-12-12): the idea explicitly exports this name (a quoted declaration, or a quoted source
   * path followed by `exports`), so `unstated` blocks acceptance rather than warning.
   */
  affirmedExport: z.literal(true).optional(),
}).strict();
export const acceptedIdeaShapesSchema = z.object({
  draftNo: safeInteger.positive(), acceptedAt: canonicalTimestampSchema, acceptedBy: z.string().min(1),
  entries: z.array(ideaShapeFindingSchema).min(1),
}).strict();

export type IdeaShapeFinding = z.infer<typeof ideaShapeFindingSchema>;

/** Keep fence contents separate so backticks inside an unsupported fence cannot start an inline span. */
type CodeQuote = { code: string; supported: boolean; fence: boolean; start: number; end: number };
function* codeQuotes(text: string): Generator<CodeQuote, void> {
  const tokens = /^[ \t]{0,3}((?:>[ \t]*)*)(`{3,}|~{3,})[ \t]*([^\n]*)\n|(?<!`)`{1,2}(?!`)/gm;
  for (let token = tokens.exec(text); token !== null; token = tokens.exec(text)) {
    if (token[2] !== undefined) {
      const fence = token[2];
      const quoted = token[1] !== "";
      const end = new RegExp(`^[ \\t]{0,3}${quoted ? "(?:>[ \\t]*)+" : ""}${fence[0]}{${fence.length},}[ \\t]*$`, "gm");
      end.lastIndex = tokens.lastIndex;
      const close = end.exec(text);
      yield { code: text.slice(tokens.lastIndex, close?.index), fence: true, supported: !quoted && languages.has(token[3]!.trim().toLowerCase()), start: token.index, end: close === null ? text.length : end.lastIndex };
      tokens.lastIndex = close === null ? text.length : end.lastIndex;
    } else {
      const end = new RegExp(`(?<!\`)${token[0]}(?!\`)`, "g");
      end.lastIndex = tokens.lastIndex;
      const close = end.exec(text);
      if (close === null) continue;
      yield { code: text.slice(tokens.lastIndex, close.index), fence: false, supported: true, start: token.index, end: end.lastIndex };
      tokens.lastIndex = end.lastIndex;
    }
  }
}

const closer: Readonly<Record<string, string>> = { "(": ")", "{": "}", "[": "]", "<": ">" };

/** Scan one balanced group and split on its own commas. Quotes and nested groups do not delimit parameters. */
function group(text: string, start: number): { end: number; parts: string[] } | undefined {
  const stack = [closer[text[start]!]!];
  const parts: string[] = [];
  let from = start + 1, quote = "";
  for (let i = from; i < text.length; i++) {
    const char = text[i]!;
    if (quote !== "") {
      if (char === "\\") i++;
      else if (char === quote) quote = "";
    } else if (char === "'" || char === '"' || char === "`") quote = char;
    else if (closer[char] !== undefined) stack.push(closer[char]!);
    else if (char === stack.at(-1) && !(char === ">" && text[i - 1] === "=")) {
      stack.pop();
      if (stack.length === 0) {
        const last = text.slice(from, i).trim();
        if (last !== "") parts.push(last);
        return { end: i + 1, parts };
      }
    } else if (char === "," && stack.length === 1) {
      parts.push(text.slice(from, i).trim());
      from = i + 1;
    }
  }
  return undefined;
}

function parameter(text: string): string | undefined {
  if (text.startsWith("{") || text.startsWith("[")) {
    const binding = group(text, 0);
    if (binding === undefined || !/^(?:\s*[:=][\s\S]+)?$/.test(text.slice(binding.end))) return undefined;
    if (text.startsWith("[")) return binding.parts.every((part) => plain.test(part) && !reserved.has(part)) ? `[${binding.parts.length}]` : undefined;
    const keys = binding.parts.map((part) => {
      if (new RegExp(`^\\.\\.\\.${identifier}$`).test(part)) return "...";
      const entry = new RegExp(`^(${identifier})(?:\\s*:\\s*(${identifier}))?(?:\\s*=[\\s\\S]+)?$`).exec(part);
      return entry === null || reserved.has(entry[2] ?? "") ? undefined : entry[1];
    });
    return keys.includes(undefined) ? undefined : `{${keys.sort().join(",")}}`;
  }
  const slot = new RegExp(`^(\\.\\.\\.)?(${identifier})\\??(?:\\s*(?::|=(?![=>]))[\\s\\S]+)?$`).exec(text);
  if (slot === null || reserved.has(slot[2]!)) return undefined;
  return slot[1] === undefined ? "_" : "...";
}

type Signature = { key: string; signature: string; shape: string; parameters: string[]; declared: boolean; example: boolean };

const skippedCode = /\/\/[^\r\n]*|\/\*[\s\S]*?(?:\*\/|$)|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|`(?:\\[\s\S]|[^`\\])*`/.source;
const keyOf = (name: string): string => name.replace(/\s+/g, "");

// A binding declaration at the head of a deliberately quoted signature is stronger evidence than a call.
const declarationHead = /^(?:\s*)(?:export\s+(?:default\s+)?)?(?:declare\s+)?(?:async\s+)?function\s*\*?\s+$/;
const declarationLead = /^(?:export|declare|signature:)?$/i;

/**
 * #640 disposition: the tester's reported bullet -- a quoted source path, `exports`, then the inline signature -- is an
 * explicit export. A bullet marker may lead the line; anything between the path and `exports` (negation, an example
 * lead-in) keeps the old advisory reading.
 */
const bulletExportAt = /^(`{1,2})([^`\r\n]+)\1[ \t]+exports[ \t]+$/i;
const bulletLead = /^[ \t]*(?:[-*+]|\d+[.)])[ \t]+/;
const pathLike = (text: string): boolean => /^[\w.@/-]+$/.test(text) && (text.includes("/") || /\.[A-Za-z0-9]+$/.test(text));
const advisoryProse = /\b(?:not|never|rejects?|without|examples?|legacy|for reference|tests?|assert(?:s|ions?)?)\b/i;
const testCall = /\b(?:assert|expect|test|it)(?:\s*\.\s*\w+)*\s*\(/;
const lineEnd = /^[ \t]*[.。;]?[ \t]*\r?$/;
type QuoteContext = { declaration?: boolean; exported?: boolean; example?: boolean };

const quoteMarkers = /^[ \t]{0,3}(?:>[ \t]*)+/;
const sentenceEnd = /[.!?。！？](?=\s|$)/g;
const heading = /^[ \t]{0,3}#{1,6}(?:[ \t]|$)/;
const exampleLead = /\b(?:examples?|legacy|for\s+reference)\b/i;
type LocalQuote = CodeQuote & { local: QuoteContext };
type Block = { start: number; end: number; quotes: LocalQuote[]; example: boolean };
type Item = { contentIndent: number; example: boolean };

/** Assign an example/negation context to each paragraph, list item or fence in source order. */
function* shapeBlocks(text: string): Generator<Block, void> {
  const stream = codeQuotes(text);
  let next = stream.next().value;
  let block: (Block & { prose: string[] }) | undefined;
  let nextListExample = false, nextFenceExample = false, listExample = false;
  let previousItem: Item | undefined, quoteDepth = 0;
  let items: Item[] = [];
  const outerLists: Array<{ depth: number; items: Item[]; example: boolean }> = [];
  const finish = (): Block | undefined => {
    if (block === undefined) return undefined;
    const prose = block.prose.join(" ").trim();
    const isHeading = heading.test(prose);
    const lastSentence = prose.split(sentenceEnd).map((part) => part.trim()).filter(Boolean).at(-1) ?? "";
    nextListExample = isHeading ? exampleLead.test(prose) : /:$/.test(lastSentence) && advisoryProse.test(lastSentence);
    nextFenceExample = nextListExample || (!isHeading && exampleLead.test(lastSentence));
    previousItem = items.at(-1);
    if (previousItem !== undefined) previousItem.example ||= nextListExample;
    const complete = block;
    block = undefined;
    return complete;
  };
  const endOfLine = (start: number): number => {
    const end = text.indexOf("\n", start);
    return end < 0 ? text.length : end;
  };
  let afterBlank = false;
  for (let start = 0; start < text.length;) {
    let end = endOfLine(start);
    const line = text.slice(start, end);
    const bullet = bulletLead.exec(line);
    const indent = /^[ \t]*/.exec(line)![0].length;
    const blank = line.trim() === "", headed = heading.test(line);
    const depth = quoteMarkers.exec(line)?.[0].match(/>/g)?.length ?? (blank ? quoteDepth : 0);
    const fence = next?.fence === true && next.start === start ? next : undefined;
    if (depth !== quoteDepth || bullet !== null || blank || headed || fence !== undefined) {
      const complete = finish();
      if (complete !== undefined) yield complete;
    }
    if (depth !== quoteDepth) {
      if (depth > quoteDepth) {
        // Only the list items containing this quote can resume when the quote closes.
        while (items.length > 0 && indent < items.at(-1)!.contentIndent) items.pop();
        outerLists.push({ depth: quoteDepth, items, example: listExample });
      } else {
        while (outerLists.length > 0 && outerLists.at(-1)!.depth > depth) outerLists.pop();
      }
      const outer = outerLists.at(-1)?.depth === depth ? outerLists.pop() : undefined;
      items = outer?.items ?? [];
      listExample = outer?.example ?? false;
      nextListExample = nextFenceExample = false;
      quoteDepth = depth;
    }
    if (blank) { afterBlank = true; start = end + 1; continue; }
    if (headed) items.length = 0;
    if (bullet !== null) {
      if (items.length === 0) listExample = nextListExample;
      while (items.length > 0 && indent < items.at(-1)!.contentIndent) items.pop();
      items.push({ contentIndent: bullet[0].length, example: items.at(-1)?.example === true || listExample });
    } else if (afterBlank || fence !== undefined) {
      while (items.length > 0 && indent < items.at(-1)!.contentIndent) items.pop();
    }
    const inherited = items.at(-1)?.example === true;
    afterBlank = false;
    if (fence !== undefined) {
      const example = inherited || (previousItem === items.at(-1) && nextFenceExample);
      yield { start, end: fence.end, example, quotes: [{ ...fence, local: { declaration: true } }] };
      next = stream.next().value;
      start = endOfLine(fence.end) + 1;
      nextListExample = nextFenceExample = false;
      continue;
    }
    block ??= { start, end, quotes: [], example: inherited, prose: [] };
    // Remove quote contents from the prose context; only the first quote (or a second after a source path)
    // can be a local declaration. Skip multiline spans without interpreting their contents as Markdown.
    let before = start, position = 0;
    while (next !== undefined && next.start < end) {
      const quote = next;
      block.prose.push(text.slice(before, quote.start));
      if (quote.end > end) end = endOfLine(quote.end);
      const local: QuoteContext = {};
      if (!headed && position < 2 && lineEnd.test(text.slice(quote.end, end))) {
        const lead = text.slice(start + (bullet?.[0].length ?? 0), quote.start).trimStart();
        const path = position === 1 ? bulletExportAt.exec(lead)?.[2] : undefined;
        local.declaration = position === 0 && declarationLead.test(lead.trim());
        local.exported = path !== undefined && pathLike(path);
      }
      position++;
      block.quotes.push({ ...quote, local });
      before = quote.end;
      next = stream.next().value;
    }
    block.prose.push(text.slice(before, end));
    block.end = end;
    if (headed) yield finish()!;
    start = end + 1;
  }
  const complete = finish();
  if (complete !== undefined) yield complete;
}

/** Split only visible prose, never punctuation inside quote contents. Soft wraps stay in the same sentence. */
function* sentences(text: string, block: Block): Generator<Block, void> {
  if (block.example || block.quotes[0]?.fence) { yield block; return; }
  let start = block.start, cursor = start, quotes: LocalQuote[] = [], prose: string[] = [];
  function* takeProse(end: number): Generator<Block, void> {
    const offset = cursor;
    for (const match of text.slice(offset, end).matchAll(sentenceEnd)) {
      const stop = offset + match.index + 1;
      if (stop !== block.end && !/\s/.test(text[stop] ?? "")) continue;
      prose.push(text.slice(cursor, stop));
      cursor = stop;
      yield { start, end: stop, quotes, example: advisoryProse.test(prose.join(" ")) };
      start = stop;
      quotes = [];
      prose = [];
    }
    prose.push(text.slice(cursor, end));
    cursor = end;
  }
  for (const quote of block.quotes) {
    yield* takeProse(quote.start);
    quotes.push(quote);
    cursor = quote.end;
  }
  yield* takeProse(block.end);
  if (start < block.end) yield { start, end: block.end, quotes, example: advisoryProse.test(prose.join(" ")) };
}

function* shapeSentences(text: string): Generator<Block, void> {
  for (const block of shapeBlocks(text)) yield* sentences(text, block);
}

function* signatures(text: string, inCode: boolean, context: QuoteContext = {}, exampleAt?: (offset: number) => boolean): Generator<Signature, void> {
  const heads = new RegExp(`${inCode ? `(?:${skippedCode})|` : ""}(?<![\\w$.])(${name})\\s*(?=[<(])`, "g");
  for (const head of text.matchAll(heads)) {
    if (head[1] === undefined) continue;
    const key = keyOf(head[1]);
    if (reserved.has(key)) continue;
    let start = head.index + head[0].length;
    if (text[start] === "<") {
      const generics = group(text, start);
      if (generics === undefined) continue;
      start = generics.end;
      while (/\s/.test(text[start] ?? "")) start++;
    }
    if (text[start] !== "(") continue;
    const args = group(text, start);
    if (args === undefined || args.parts.length === 0) continue;
    const kinds = args.parts.map(parameter);
    if (kinds.some((kind) => kind === undefined)) continue;
    const parameters = kinds as string[];
    const lead = inCode && (context.declaration || context.exported || !context.example) ? text.slice(0, head.index) : "";
    const tail = context.declaration || context.exported ? text.slice(args.end) : "";
    const example = context.example === true || exampleAt?.(head.index) === true;
    yield { key, signature: text.slice(head.index, args.end).replace(/\s+/g, " "), shape: parameters.join(","), parameters,
      example: example || (inCode && testCall.test(lead)),
      declared: !example && ((context.declaration === true && declarationHead.test(lead) && /^\s*(?:$|[:;{])/.test(tail))
        || (context.exported === true && lead.trim() === "" && tail.trim() === "")) };
  }
}

/** Compare only repeatable evidence in the idea and the agreed text. A mention by itself is advisory. */
type AgreedShapes = { statement: string; acceptanceCriteria: readonly { id: string; text: string }[] };

export function compareIdeaCodeShapes(idea: string, agreed: AgreedShapes): IdeaShapeFinding[] {
  return compareShapes(idea, agreed).findings;
}

type ShapeForms = Pick<IdeaShapeFinding, "key" | "expected" | "found">;

export function reviewIdeaCodeShapes(idea: string, agreed: AgreedShapes): ShapeForms[] {
  return compareShapes(idea, agreed).forms;
}

function compareShapes(idea: string, agreed: AgreedShapes): { findings: IdeaShapeFinding[]; forms: ShapeForms[] } {
  const byKey = new Map<string, Signature[]>();
  let total = 0;
  const seen = new Map<string, Signature>();
  collect: for (const block of shapeSentences(idea)) for (const quote of block.quotes) {
    if (!quote.supported) continue;
    for (const signature of signatures(quote.code, true, { ...quote.local, example: block.example })) {
      if (signature.parameters.length < 2 && !signature.parameters[0]?.startsWith("{")) continue;
      const identity = `${signature.key}(${signature.shape})`;
      const previous = seen.get(identity);
      if (previous !== undefined) {
        if (signature.declared) previous.declared = true;
        continue;
      }
      if (++total > cap) break collect;
      seen.set(identity, signature);
      const list = byKey.get(signature.key) ?? [];
      list.push(signature);
      byKey.set(signature.key, list);
    }
  }
  if (byKey.size === 0) return { findings: [], forms: [] };
  const fields = [{ location: "statement", text: agreed.statement }, ...agreed.acceptanceCriteria.map(({ id, text }) => ({ location: id, text }))];
  const mentions = new Set<string>();
  const keysIn = (text: string, quoted: boolean): void => {
    for (const match of text.matchAll(new RegExp(`(?<![\\w$.])${name}`, "g"))) {
      const key = keyOf(match[0]);
      if (byKey.has(key) && (quoted || key.includes(".") || /[a-z][A-Z]/.test(key))) mentions.add(key);
    }
  };
  const hits = fields.flatMap(({ location, text }) => {
    keysIn(text, false);
    const found: Signature[] = [];
    const collect = (scanned: Iterable<Signature>): void => {
      for (const hit of scanned) if (byKey.has(hit.key)) found.push(hit);
    };
    for (const block of shapeBlocks(text)) {
      const contexts = sentences(text, block);
      let sentence = contexts.next().value;
      const exampleAt = (position: number): boolean => {
        while (sentence !== undefined && position >= sentence.end) sentence = contexts.next().value;
        return sentence?.example === true;
      };
      let before = block.start;
      const collectProse = (end: number): void => {
        // Sentence boundaries classify a hit, but do not cut its arguments or quoted defaults.
        collect(signatures(text.slice(before, end), false, {}, (offset) => exampleAt(before + offset)));
      };
      for (const quote of block.quotes) {
        keysIn(quote.code, true);
        collectProse(quote.start);
        if (quote.supported) collect(signatures(quote.code, true, { ...quote.local, example: exampleAt(quote.start) }));
        before = quote.end;
      }
      collectProse(block.end);
    }
    return found.map((hit) => ({ ...hit, location }));
  });
  const findings: IdeaShapeFinding[] = [];
  const forms: ShapeForms[] = [];
  for (const [key, expected] of byKey) {
    const expectedShapes = new Set(expected.map((entry) => entry.shape));
    const current = hits.filter((hit) => hit.key === key);
    const rewritten = current.some((hit) => hit.declared && !expectedShapes.has(hit.shape));
    // Low-confidence hits still inform the advisory comparison when there is no affirmative rewrite.
    const comparable = rewritten ? current.filter((hit) => !hit.example) : current;
    const equal = comparable.filter((hit) => expectedShapes.has(hit.shape));
    const different = comparable.filter((hit) => !expectedShapes.has(hit.shape));
    const kind = rewritten ? "changed"
      : different.length > 0 && equal.length > 0 ? "mixed"
      : equal.length === 0 ? mentions.has(key) ? "unstated" : "not-mentioned"
      : equal.every((hit) => hit.location === "statement") ? "statement-only" : null;
    // #640 disposition: only an explicitly exported idea shape makes the omission itself block.
    const affirmedExport = kind === "unstated" && expected.some((entry) => entry.declared);
    const pair = { key, expected: expected.map(({ signature }) => signature), found: current.map(({ signature, location }) => ({ signature, location })) };
    forms.push(pair);
    if (kind !== null) findings.push({ ...pair, kind,
      ...(rewritten ? { found: comparable.map(({ signature, location }) => ({ signature, location })) } : {}),
      ...(affirmedExport ? { affirmedExport: true as const } : {}) });
  }
  // Stop at the first extra distinct idea shape. The overflow count is a lower bound; later repetitions
  // cannot add evidence of an explicit export to a retained shape.
  if (total > cap) findings.push({ kind: "limit", key: "", expected: [], found: [], skipped: total - cap });
  return { findings, forms };
}

export function ideaShapeLine(finding: IdeaShapeFinding): string {
  if (finding.kind === "limit") return `At least ${finding.skipped} more idea signature shape(s) were left unchecked.`;
  const expected = finding.expected.map((signature) => JSON.stringify(signature)).join(" or ");
  const seen = finding.found.map(({ location, signature }) => `${location} has ${JSON.stringify(signature)}`).join(", ");
  switch (finding.kind) {
    case "changed": return `Idea signature changed for ${finding.key}. The idea has ${expected}. ${seen}.`;
    case "mixed": return `The requirement includes matching and different signatures for ${finding.key}. The idea has ${expected}. ${seen}.`;
    case "unstated": return seen === ""
      ? finding.affirmedExport === true
        ? `The agreed requirement does not restate the exported signature for ${finding.key}. The idea has ${expected}. No alternate signature is established.`
        : `The requirement mentions ${finding.key} without a comparable signature. The idea has ${expected}.`
      : `Possible signature change for ${finding.key}. The idea has ${expected}. ${seen}.`;
    case "not-mentioned": return `The requirement does not mention ${finding.key}. The idea has ${expected}.`;
    case "statement-only": return `The statement keeps ${expected}. No acceptance criterion quotes that shape.`;
  }
}
