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
type CodeQuote = { code: string; supported: boolean; start: number; end: number };
function codeQuotes(text: string): CodeQuote[] {
  const quotes: CodeQuote[] = [];
  const tokens = /^[ \t]{0,3}((?:>[ \t]*)*)(`{3,}|~{3,})[ \t]*([^\n]*)\n|(?<!`)`{1,2}(?!`)/gm;
  for (let token = tokens.exec(text); token !== null; token = tokens.exec(text)) {
    if (token[2] !== undefined) {
      const fence = token[2];
      const quoted = token[1] !== "";
      const end = new RegExp(`^[ \\t]{0,3}${quoted ? "(?:>[ \\t]*)+" : ""}${fence[0]}{${fence.length},}[ \\t]*$`, "gm");
      end.lastIndex = tokens.lastIndex;
      const close = end.exec(text);
      quotes.push({ code: text.slice(tokens.lastIndex, close?.index), supported: !quoted && languages.has(token[3]!.trim().toLowerCase()), start: token.index, end: close === null ? text.length : end.lastIndex });
      tokens.lastIndex = close === null ? text.length : end.lastIndex;
    } else {
      const end = new RegExp(`(?<!\`)${token[0]}(?!\`)`, "g");
      end.lastIndex = tokens.lastIndex;
      const close = end.exec(text);
      if (close === null) continue;
      quotes.push({ code: text.slice(tokens.lastIndex, close.index), supported: true, start: token.index, end: end.lastIndex });
      tokens.lastIndex = end.lastIndex;
    }
  }
  return quotes;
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

type Signature = { key: string; signature: string; shape: string; parameters: string[]; declared: boolean };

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
const bulletExportAt = /(?:^|\n)[ \t]*(?:[-*+][ \t]+|\d+\.[ \t]+)?`([^`\n]+)`[ \t]+exports[ \t]+$/i;
const bulletLead = /^[ \t]*(?:[-*+][ \t]+|\d+\.[ \t]+)?/;
const pathLike = (text: string): boolean => /^[\w.@/-]+$/.test(text) && (text.includes("/") || /\.[A-Za-z0-9]+$/.test(text));
const exportedAt = (prefix: string, suffix: string): boolean => {
  const match = bulletExportAt.exec(prefix);
  return match !== null && pathLike(match[1]!) && /^[ \t]*[.。;]?[ \t]*(?:\r?\n|$)/.test(suffix);
};
/** An explicit declaration context: the quote is introduced by Export/Declare/Signature (or a bullet) and stands alone. */
const declarationAt = (prefix: string, suffix: string): boolean =>
  declarationLead.test(prefix.replace(bulletLead, "").trim()) && /^[.。;\s]*$/.test(suffix);

function signatures(text: string, inCode: boolean, affirmative = false, exported = false): Signature[] {
  const heads = new RegExp(`${inCode ? `(?:${skippedCode})|` : ""}(?<![\\w$.])(${name})\\s*(?=[<(])`, "g");
  const found: Signature[] = [];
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
    const lead = text.slice(0, head.index);
    const tail = text.slice(args.end);
    found.push({ key, signature: text.slice(head.index, args.end).replace(/\s+/g, " "), shape: parameters.join(","), parameters,
      declared: (affirmative && declarationHead.test(lead) && /^\s*(?:$|[:;{])/.test(tail))
        || (exported && lead.trim() === "" && tail.trim() === "") });
  }
  return found;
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
  for (const quote of codeQuotes(idea)) {
    if (!quote.supported) continue;
    const prefix = idea.slice(0, quote.start);
    const suffix = idea.slice(quote.end);
    for (const signature of signatures(quote.code, true, declarationAt(prefix, suffix), exportedAt(prefix, suffix))) {
      if (signature.parameters.length < 2 && !signature.parameters[0]?.startsWith("{")) continue;
      const identity = `${signature.key}(${signature.shape})`;
      const previous = seen.get(identity);
      if (previous !== undefined) {
        if (signature.declared) previous.declared = true;
        continue;
      }
      seen.set(identity, signature);
      if (++total > cap) continue;
      const list = byKey.get(signature.key) ?? [];
      list.push(signature);
      byKey.set(signature.key, list);
    }
  }
  if (byKey.size === 0) return { findings: [], forms: [] };
  const fields = [{ location: "statement", text: agreed.statement }, ...agreed.acceptanceCriteria.map(({ id, text }) => ({ location: id, text }))];
  const hits = fields.flatMap(({ location, text }) => {
    let before = 0;
    const found: Signature[] = [];
    for (const quote of codeQuotes(text)) {
      found.push(...signatures(text.slice(before, quote.start), false));
      if (quote.supported) {
        const prefix = text.slice(0, quote.start);
        const suffix = text.slice(quote.end);
        found.push(...signatures(quote.code, true, declarationAt(prefix, suffix), exportedAt(prefix, suffix)));
      }
      before = quote.end;
    }
    found.push(...signatures(text.slice(before), false));
    return found.map((hit) => ({ ...hit, location }));
  });
  const findings: IdeaShapeFinding[] = [];
  const forms: ShapeForms[] = [];
  for (const [key, expected] of byKey) {
    const expectedShapes = new Set(expected.map((entry) => entry.shape));
    const current = hits.filter((hit) => hit.key === key);
    const equal = current.filter((hit) => expectedShapes.has(hit.shape));
    const different = current.filter((hit) => !expectedShapes.has(hit.shape));
    const namesIn = (text: string): boolean => [...text.matchAll(new RegExp(`(?<![\\w$.])${name}`, "g"))].some((match) => keyOf(match[0]) === key);
    const mentioned = fields.some(({ text }) => key.includes(".") || /[a-z][A-Z]/.test(key) ? namesIn(text) : codeQuotes(text).some(({ code }) => namesIn(code)));
    const kind = different.length > 0 && equal.length > 0 ? "mixed"
      : different.some((hit) => hit.declared) ? "changed"
      : equal.length === 0 ? mentioned ? "unstated" : "not-mentioned"
      : equal.every((hit) => hit.location === "statement") ? "statement-only" : null;
    // #640 disposition: only an explicitly exported idea shape makes the omission itself block.
    const affirmedExport = kind === "unstated" && expected.some((entry) => entry.declared);
    const pair = { key, expected: expected.map(({ signature }) => signature), found: current.map(({ signature, location }) => ({ signature, location })) };
    forms.push(pair);
    if (kind !== null) findings.push({ ...pair, kind, ...(affirmedExport ? { affirmedExport: true as const } : {}) });
  }
  if (total > cap) findings.push({ kind: "limit", key: "", expected: [], found: [], skipped: total - cap });
  return { findings, forms };
}

export function ideaShapeLine(finding: IdeaShapeFinding): string {
  if (finding.kind === "limit") return `${finding.skipped} more idea signature shapes were left unchecked.`;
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
