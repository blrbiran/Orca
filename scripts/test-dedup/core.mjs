// Pure core of the test dedup tool (spec docs/superpowers/specs/2026-12-09-test-dedup-tool-design.md). No I/O here:
// range flattening and atoms (§3.2), the removal set (§3.3), verdicts and kill qualification (§4.1), mutation sites and
// operators (§4.2), and the Rule 9 shape check. Every decision the tool makes is code (Rule 5).
import { createHash } from "node:crypto";
import ts from "typescript";

export const K_MIN = 3;
export const M_MAX = 12;

// --- §3.2 coverage units ----------------------------------------------------------------------------------------------

export { flattenRanges, unionSegments } from "./ranges.mjs";

/**
 * Two passes (review C5): cut every script at the union of all files' segment boundaries; the pieces are the atoms.
 * files: Map<file, Map<scriptKey, segments>>. Returns { atoms: [{script, start, end}], cov: Map<file, Uint32Array> }.
 */
export function buildUniverse(files) {
  const boundsByScript = new Map();
  for (const scripts of files.values()) {
    for (const [key, segs] of scripts) {
      let set = boundsByScript.get(key);
      if (!set) boundsByScript.set(key, (set = new Set()));
      for (const [s, e] of segs) { set.add(s); set.add(e); }
    }
  }
  const atoms = [];
  const base = new Map(); // script -> { first atom id, bounds }
  for (const key of [...boundsByScript.keys()].sort()) {
    const bounds = [...boundsByScript.get(key)].sort((a, b) => a - b);
    base.set(key, { first: atoms.length, bounds });
    for (let i = 0; i + 1 < bounds.length; i++) atoms.push({ script: key, start: bounds[i], end: bounds[i + 1] });
  }
  const cov = new Map();
  for (const [file, scripts] of files) {
    const ids = [];
    for (const [key, segs] of scripts) {
      const { first, bounds } = base.get(key);
      for (const [s, e] of segs) for (let i = lowerBound(bounds, s); i < lowerBound(bounds, e); i++) ids.push(first + i);
    }
    // A segment ends at the next one's start, so gaps between segments are atoms no file claims: never emitted.
    cov.set(file, Uint32Array.from(new Set(ids)).sort());
  }
  return { atoms, cov, scripts: base };
}

/**
 * Code the transform generated, not the author: vite's per-export getters (`Object.defineProperty(__vite_ssr_exports__,
 * "X", { ... get(){ ... } })`). A test covers a getter by reading that export, so keeping them would make "reads a
 * different export" look like unique coverage. Returns the [start, end) ranges to drop from a transformed source.
 */
export function generatedRanges(source) {
  const out = [];
  for (const m of source.matchAll(/Object\.defineProperty\(__vite_ssr_exports__, "[^"\n]*", \{[^\n]*\}\}\);/g)) out.push([m.index, m.index + m[0].length]);
  return out;
}

/** segments minus holes (both sorted, non-overlapping within themselves). */
export function subtractRanges(segments, holes) {
  const out = [];
  for (const [s0, e] of segments) {
    let s = s0;
    for (const [hs, he] of holes) {
      if (he <= s || hs >= e) continue;
      if (hs > s) out.push([s, hs]);
      s = Math.max(s, he);
      if (s >= e) break;
    }
    if (s < e) out.push([s, e]);
  }
  return out;
}

export function lowerBound(sorted, value) {
  let lo = 0, hi = sorted.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (sorted[mid] < value) lo = mid + 1; else hi = mid; }
  return lo;
}

/** The atom of `script` that contains `offset`, or -1. */
export function atomAt(universe, script, offset) {
  const entry = universe.scripts.get(script);
  if (!entry) return -1;
  const i = lowerBound(entry.bounds, offset + 1) - 1;
  return i >= 0 && i + 1 < entry.bounds.length ? entry.first + i : -1;
}

// --- §3.3 removal set ---------------------------------------------------------------------------------------------------

/**
 * cov: Map<file, Uint32Array>; eligible, capable: Set<file>; wallMs: Map<file, number>; atomCount.
 * c[u] counts survivor-capable files. Coverage-redundant eligible files are walked by score (wall × mean(1 − 1/c[u]))
 * descending, path ascending; a file is accepted only while every one of its atoms keeps c ≥ 2, then those c drop by one.
 */
export function removalSet({ cov, eligible, capable, wallMs, atomCount }) {
  const c = new Uint32Array(atomCount);
  const postings = new Map();
  for (const file of capable) for (const u of cov.get(file) ?? []) {
    c[u]++;
    let list = postings.get(u);
    if (!list) postings.set(u, (list = []));
    list.push(file);
  }
  const scored = [];
  for (const file of eligible) {
    const atoms = cov.get(file) ?? new Uint32Array();
    if (atoms.length === 0 || !capable.has(file)) continue;
    if (atoms.some((u) => c[u] < 2)) continue;
    let r = 0;
    for (const u of atoms) r += 1 - 1 / c[u];
    scored.push({ file, score: (wallMs.get(file) ?? 0) * (r / atoms.length), r: r / atoms.length, wallMs: wallMs.get(file) ?? 0 });
  }
  scored.sort((a, b) => b.score - a.score || (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
  const left = Uint32Array.from(c);
  const accepted = [];
  for (const entry of scored) {
    const atoms = cov.get(entry.file);
    if (atoms.some((u) => left[u] < 2)) continue;
    for (const u of atoms) left[u]--;
    accepted.push(entry);
  }
  const acceptedSet = new Set(accepted.map((a) => a.file));
  const R = [...capable].filter((f) => !acceptedSet.has(f)).sort();
  return { c, postings, coverageRedundant: scored.map((s) => s.file), accepted, R };
}

// --- §4.1 verdicts ------------------------------------------------------------------------------------------------------

/**
 * Two runs of the candidate on one mutant → "killed" | "flaky" | "survived" | "timeout" | "discarded".
 * run: { timedOut, collectError, failedCases: string[] }.
 */
export function candidateOutcome(first, second) {
  if (first.timedOut) return { outcome: "timeout", cases: [] };
  if (first.collectError) return { outcome: "discarded", cases: [] };
  if (first.failedCases.length === 0) return { outcome: "survived", cases: [] };
  if (!second || second.timedOut) return { outcome: second?.timedOut ? "timeout" : "flaky", cases: [] };
  const again = new Set(second.failedCases);
  const cases = first.failedCases.filter((id) => again.has(id));
  return cases.length > 0 ? { outcome: "killed", cases } : { outcome: "flaky", cases: [] };
}

/**
 * A survivor's failure counts as a kill only if it is an assertion failure (not a timeout, crash or collection error),
 * the same file passes on the unmutated tree right after, and the file is not a known load flake (review C4).
 */
export function survivorKillQualifies({ assertionFailure, timedOut, collectError, controlGreen, knownFlake }) {
  return assertionFailure === true && !timedOut && !collectError && controlGreen === true && !knownFlake;
}

/**
 * One survivor batch's result -> what the evidence loop does next (spec §15: survivors run in batches, fastest first,
 * because a whole-suite universe gives an atom ~250 covering files). A batch with no red that finished every file is
 * NOT the end while files remain: a mutant is unique only after every survivor ran (spec §4.1).
 * Returns "unfinished" | "control" | "next-batch" | "none-killed".
 */
/**
 * After a survivor's control run on the unmutated tree. A control that hit its wall cap proves nothing either way: the
 * candidate is inconclusive (P2 replay: a 60 s cap killed a slow survivor's control, its real kill was dropped, and the
 * search went on to a false unique). Returns "unfinished" | "killed" | "next".
 */
export function controlStep({ controlTimedOut, qualifies }) {
  if (controlTimedOut) return "unfinished";
  return qualifies ? "killed" : "next";
}

export function survivorStep({ red, unfinished, remainingAfterBatch }) {
  if (red) return "control";
  if (unfinished) return "unfinished";
  return remainingAfterBatch > 0 ? "next-batch" : "none-killed";
}

/**
 * One survivor batch's reporter states -> which files ran, whether some did not finish, and which red files can be a
 * kill (spec §16.2 item 2'). Every red file is judged here, once: only a failed case with an AssertionError in a file
 * that is not a known load flake can count (§4.1, review C4), so only those go to the control run; any other red file
 * (timeout, crash, collection error) is tried and never re-run under this mutant. modules: Map<file, reporter module>.
 */
export function judgeBatch({ batch, modules, flakes }) {
  const done = (f) => ["passed", "skipped", "failed"].includes(modules.get(f)?.state);
  const qualifying = batch.filter((f) => {
    const mod = modules.get(f);
    return mod?.state === "failed" && !flakes.has(f) && mod.cases.some((c) => c.state === "failed" && c.errors.some((e) => e.name === "AssertionError"));
  });
  return { tried: batch.filter(done), unfinished: !batch.every(done), qualifying };
}

/** The killer: the first qualifying file, in batch order, that is green in the control run on the restored tree. */
export function killerOf({ qualifying, controlGreen }) {
  return qualifying.find((f) => controlGreen.has(f)) ?? null;
}

/**
 * Survivor batches for one mutant (spec §16.2 item 2'(d)): files that killed earlier mutants of this candidate run
 * first, alone, as one batch; then the rest fastest first in batches of `size`. wallMs: file -> coverage wall.
 */
export function survivorBatches({ survivors, priorKillers, wallMs, size }) {
  const first = priorKillers.filter((f) => survivors.includes(f));
  const rest = survivors.filter((f) => !first.includes(f)).sort((a, b) => wallMs(a) - wallMs(b) || (a < b ? -1 : a > b ? 1 : 0));
  const batches = first.length > 0 ? [first] : [];
  for (let i = 0; i < rest.length; i += size) batches.push(rest.slice(i, i + size));
  return batches;
}

/**
 * Whether a candidate's killed mutants are searched in survivors at all (spec §16.2 item 5, review finding 3). A file
 * is deleted only as `redundant`, which needs >= k_min kills and every case killing (§4.1); both are known from the
 * candidate runs alone. When they cannot hold, survivor runs could only find a witness (`unique`), and `unique` and
 * `inconclusive` both keep the file: the search is skipped unless --witness asks for it. A load-dependent outcome
 * (timeout, flaky) already makes the file inconclusive.
 */
export function searchSurvivors({ caseIds, mutants, kMin = K_MIN, witness = false }) {
  if (mutants.some((m) => m.outcome === "timeout" || m.outcome === "flaky")) return false;
  const killed = mutants.filter((m) => m.outcome === "killed");
  if (killed.length === 0) return false;
  if (witness) return true;
  const hit = new Set(killed.flatMap((m) => m.cases));
  return killed.length >= kMin && caseIds.every((id) => hit.has(id));
}

// --- §16.2 item 4: reuse of finished candidate entries ------------------------------------------------------------------

/**
 * The cache key of one candidate's evidence: everything the verdict is computed from. The tree (src, tests, config and
 * known-load-flakes.md all come from it), the candidate and its cases, each mutant with its survivor list, R, the
 * evidence parameters, node and vitest, a hash of the tool's own files, a hash of the coverage files (walls, caps,
 * postings), and a hash of the files outside the tree a run reads (the clone's node_modules lockfile, the ccloop
 * binary). Hashes of files only, never of environment values (a low-entropy secret can be recovered from its hash).
 */
export function resultKey({ tree, file, cases, mutants, R, kMin, M, batchSize, runTimeoutMs, witness, node, vitest, toolHash, coverageHash, outsideHash }) {
  const value = { tree, file, cases, mutants: mutants.map((m) => [m.file, m.start, m.end, m.replacement, m.survivors ?? null]), R: [...R].sort(),
    kMin, M, batchSize, runTimeoutMs: runTimeoutMs ?? null, witness: witness === true, node, vitest, toolHash, coverageHash, outsideHash };
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

/** Outcomes that depend on the machine's load: a re-run may decide them, so an entry with one is never reused. */
const LOAD_DEPENDENT = new Set(["timeout", "flaky", "survivors-unfinished"]);
export function cacheable(entry) {
  if (!entry.verdict || entry.verdict === "not-reached") return false;
  return !(entry.verdict === "inconclusive" && entry.mutants.some((m) => LOAD_DEPENDENT.has(m.outcome)));
}

/**
 * mutants: [{ outcome, cases: [caseId], killedBy: file | null }]; caseIds: the candidate's cases that ran.
 * Returns { verdict, reason, witness (an index into `mutants`), survivors }.
 */
export function verdictOf({ caseIds, mutants, kMin = K_MIN }) {
  if (mutants.some((m) => m.outcome === "timeout")) return { verdict: "inconclusive", reason: "a candidate run hit the wall cap" };
  if (mutants.some((m) => m.outcome === "flaky")) return { verdict: "inconclusive", reason: "a candidate red did not repeat" };
  if (mutants.some((m) => m.outcome === "survivors-unfinished")) return { verdict: "inconclusive", reason: "a survivor run did not finish every file" };
  const killed = mutants.filter((m) => m.outcome === "killed");
  // A mutant whose survivor search was skipped (searchSurvivors) is no witness: nobody looked for its other killers.
  const witness = mutants.findIndex((m) => m.outcome === "killed" && !m.killedBy && m.survivorSearch !== "skipped");
  if (witness !== -1) return { verdict: "unique", reason: "a mutant only this file kills", witness };
  if (killed.length === 0) return { verdict: "no-kill", reason: "the file killed no mutant" };
  if (killed.length < kMin) return { verdict: "inconclusive", reason: `${killed.length} kills, fewer than k_min ${kMin}` };
  if (killed.some((m) => !m.killedBy)) return { verdict: "inconclusive", reason: "a killed mutant was not searched in survivors" };
  const hit = new Set(killed.flatMap((m) => m.cases));
  const silent = caseIds.filter((id) => !hit.has(id));
  if (silent.length > 0) return { verdict: "inconclusive", reason: `case(s) with no kill: ${silent.join(", ")}` };
  return { verdict: "redundant", reason: `${killed.length} kills, each also killed elsewhere`, survivors: [...new Set(killed.map((m) => m.killedBy))].sort() };
}

// --- §4.2 sites and operators -------------------------------------------------------------------------------------------

const parse = (text, name = "x.ts") => ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
const isStringish = (n) => ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n);
/** Depth-first; a visitor that returns false skips the node's children. */
function walk(node, visit) { if (visit(node) === false) return; ts.forEachChild(node, (child) => walk(child, visit)); }

/** From a test file: string literals (≥ 4 chars) and src-imported names used inside `expect(...)` statements. */
export function assertionTargets(testText) {
  const sf = parse(testText, "t.ts");
  const imported = new Map(); // local name -> imported name
  for (const st of sf.statements) {
    if (!ts.isImportDeclaration(st) || !/(^|\/)src\//.test(st.moduleSpecifier.text)) continue;
    const named = st.importClause?.namedBindings;
    if (named && ts.isNamedImports(named)) for (const el of named.elements) imported.set(el.name.text, (el.propertyName ?? el.name).text);
  }
  const modules = [];
  for (const st of sf.statements) if (ts.isImportDeclaration(st) && /(^|\/)src\//.test(st.moduleSpecifier.text)) modules.push(st.moduleSpecifier.text);
  const literals = new Set();
  const names = new Set();
  walk(sf, (node) => {
    if (!ts.isExpressionStatement(node) || !/^(await\s+)?expect\s*[(.]/.test(node.expression.getText(sf))) return;
    walk(node, (inner) => {
      if (isStringish(inner) && inner.text.length >= 4) literals.add(inner.text);
      if (ts.isIdentifier(inner) && imported.has(inner.text)) names.add(imported.get(inner.text));
    });
  });
  return { literals: [...literals], names: [...names], modules };
}

/** Text edit that removes one element of a comma list (array elements, object properties, call arguments). */
function removeFromList(list, index) {
  const el = list[index];
  if (index < list.length - 1) return { start: el.getStart(), end: list[index + 1].getStart() };
  if (index > 0) return { start: list[index - 1].getEnd(), end: el.getEnd() };
  return { start: el.getStart(), end: el.getEnd() };
}

/** Deleting `node` where it is an array element, an object property value, or a `+` term; null otherwise. */
function deletionOf(node, sf) {
  const parent = node.parent;
  if (ts.isArrayLiteralExpression(parent)) {
    const i = parent.elements.indexOf(node);
    return { ...removeFromList(parent.elements, i), replacement: "", operator: "delete-element" };
  }
  const prop = ts.isShorthandPropertyAssignment(parent) ? parent : ts.isPropertyAssignment(parent) && parent.initializer === node ? parent : null;
  if (prop && ts.isObjectLiteralExpression(prop.parent)) {
    const i = prop.parent.properties.indexOf(prop);
    return { ...removeFromList(prop.parent.properties, i), replacement: "", operator: "delete-property" };
  }
  if (ts.isBinaryExpression(parent) && parent.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const other = parent.left === node ? parent.right : parent.left;
    return { start: parent.getStart(), end: parent.getEnd(), replacement: other.getText(sf), operator: "delete-term" };
  }
  return null;
}

function literalMutant(node, sf) {
  if (isStringish(node)) return node.text.length > 0 ? { start: node.getStart(), end: node.getEnd(), replacement: '""', operator: "string-empty" } : null;
  if (node.kind === ts.SyntaxKind.TrueKeyword || node.kind === ts.SyntaxKind.FalseKeyword) {
    return { start: node.getStart(), end: node.getEnd(), replacement: node.kind === ts.SyntaxKind.TrueKeyword ? "false" : "true", operator: "boolean-flip" };
  }
  if (ts.isNumericLiteral(node)) return { start: node.getStart(), end: node.getEnd(), replacement: `(${node.getText(sf)} + 1)`, operator: "number-plus-one" };
  return null;
}

const BOUNDARY = new Map([[ts.SyntaxKind.LessThanToken, "<="], [ts.SyntaxKind.LessThanEqualsToken, "<"], [ts.SyntaxKind.GreaterThanToken, ">="], [ts.SyntaxKind.GreaterThanEqualsToken, ">"]]);
const LOGICAL = new Map([[ts.SyntaxKind.AmpersandAmpersandToken, "||"], [ts.SyntaxKind.BarBarToken, "&&"], [ts.SyntaxKind.QuestionQuestionToken, "||"]]);

/** Every operator (§4.2) applicable at `node` itself. */
function mutantsAtNode(node, sf) {
  const out = [];
  const lit = literalMutant(node, sf);
  if (lit) out.push(lit);
  if (ts.isBinaryExpression(node)) {
    const op = node.operatorToken;
    if (op.kind === ts.SyntaxKind.PlusToken) {
      out.push({ start: node.getStart(), end: node.getEnd(), replacement: node.left.getText(sf), operator: "delete-term" });
      out.push({ start: node.getStart(), end: node.getEnd(), replacement: node.right.getText(sf), operator: "delete-term" });
    }
    if (BOUNDARY.has(op.kind)) out.push({ start: op.getStart(), end: op.getEnd(), replacement: BOUNDARY.get(op.kind), operator: "boundary" });
    if (LOGICAL.has(op.kind)) out.push({ start: op.getStart(), end: op.getEnd(), replacement: LOGICAL.get(op.kind), operator: "logical" });
  }
  const cond = ts.isIfStatement(node) || ts.isWhileStatement(node) ? node.expression : ts.isConditionalExpression(node) ? node.condition : null;
  if (cond) out.push({ start: cond.getStart(), end: cond.getEnd(), replacement: `!(${cond.getText(sf)})`, operator: "negate-condition" });
  if (ts.isReturnStatement(node) && node.expression) out.push({ start: node.getStart(), end: node.getEnd(), replacement: "return undefined;", operator: "return-undefined" });
  if (ts.isExpressionStatement(node)) out.push({ start: node.getStart(), end: node.getEnd(), replacement: ";", operator: "delete-statement" });
  if (node.parent && (ts.isArrayLiteralExpression(node.parent) || ts.isPropertyAssignment(node.parent) || ts.isShorthandPropertyAssignment(node.parent))) {
    const del = deletionOf(node, sf);
    if (del) out.push(del);
  }
  return out;
}

/**
 * Assertion-guided sites in one src file (review C2), anywhere in it, top level included: literals equal to, containing or
 * contained in an asserted literal (≥ 8 chars), the declaration of each asserted src constant, and every array element,
 * object property or `+` term that references that constant.
 */
export function assertionSites(srcText, targets, { direct = true } = {}) {
  const sf = parse(srcText);
  const out = [];
  // P1 (spec §10): a short literal such as "rejected" matched a dozen unrelated files and spent the whole budget. In a
  // file the test does not import, only a long literal (>= 16 chars) is specific enough to be the asserted text.
  const min = direct ? 8 : 16;
  const matches = (t) => targets.literals.some((l) => (t.includes(l) && l.length >= min) || (l.includes(t) && t.length >= min));
  walk(sf, (node) => {
    if (ts.isImportDeclaration(node) || (ts.isExportDeclaration(node) && node.moduleSpecifier)) return false;
    if (isStringish(node) && matches(node.text)) out.push({ start: node.getStart(), end: node.getEnd(), replacement: '""', operator: "string-empty", rank: direct ? 1 : 2 });
    if (direct && ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && targets.names.includes(node.name.text) && node.initializer) {
      const lit = literalMutant(node.initializer, sf);
      if (lit) out.push({ ...lit, rank: 0 });
    }
    if (direct && ts.isIdentifier(node) && targets.names.includes(node.text) && !ts.isVariableDeclaration(node.parent) && !ts.isExportSpecifier(node.parent)) {
      const del = deletionOf(node, sf);
      if (del) out.push({ ...del, rank: 0 });
    }
  });
  return dedupe(out).map((m) => ({ ...m, site: "assertion" }));
}

/** Coverage-guided: the operators of the innermost statement containing `offset`, inner nodes first. */
export function sitesAt(srcText, offset) {
  const sf = parse(srcText);
  let statement = null;
  walk(sf, (node) => {
    if (node.getStart(sf) <= offset && offset < node.getEnd() && (ts.isStatement(node) || ts.isClassElement(node)) && node !== sf) statement = node;
  });
  // An import line is module wiring, not behaviour: its mutants fail to load or change nothing (P1, spec §10).
  if (!statement || ts.isImportDeclaration(statement) || (ts.isExportDeclaration(statement) && statement.moduleSpecifier)) return [];
  const out = [];
  // A nested function's body is other code: it is covered (or not) on its own atoms.
  walk(statement, (node) => { if (ts.isFunctionLike(node) && node !== statement) return false; out.push(...mutantsAtNode(node, sf)); });
  // Inner nodes first: smaller spans first.
  return dedupe(out).sort((a, b) => (a.end - a.start) - (b.end - b.start) || a.start - b.start).map((m) => ({ ...m, site: "coverage" }));
}

function dedupe(list) {
  const seen = new Set();
  return list.filter((m) => { const k = `${m.start}:${m.end}:${m.replacement}`; if (seen.has(k)) return false; seen.add(k); return true; });
}

export const applyMutant = (text, m) => text.slice(0, m.start) + m.replacement + text.slice(m.end);

// --- Rule 9 shape -------------------------------------------------------------------------------------------------------

/**
 * Rule 9: an assertion placed before the call under test, reading a value the test itself assigned from a literal, can
 * never go red. Returns the first such case name, or null.
 */
export function rule9Shape(testText) {
  const sf = parse(testText, "t.ts");
  const imported = new Set();
  for (const st of sf.statements) {
    if (!ts.isImportDeclaration(st) || !/(^|\/)src\//.test(st.moduleSpecifier.text)) continue;
    const named = st.importClause?.namedBindings;
    if (named && ts.isNamedImports(named)) for (const el of named.elements) imported.add(el.name.text);
  }
  let found = null;
  walk(sf, (node) => {
    if (found || !ts.isCallExpression(node) || !ts.isIdentifier(node.expression) || !["it", "test"].includes(node.expression.text)) return;
    const body = node.arguments[1];
    if (!body || !(ts.isArrowFunction(body) || ts.isFunctionExpression(body)) || !ts.isBlock(body.body)) return;
    const own = new Set();
    for (const st of body.body.statements) {
      if (ts.isVariableStatement(st)) for (const d of st.declarationList.declarations) {
        if (ts.isIdentifier(d.name) && d.initializer && (literalMutant(d.initializer, sf) || ts.isArrayLiteralExpression(d.initializer) || ts.isObjectLiteralExpression(d.initializer))) own.add(d.name.text);
      }
      let callsSrc = false;
      walk(st, (n) => { if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && imported.has(n.expression.text)) callsSrc = true; });
      if (callsSrc) return;
      const text = st.getText(sf);
      const m = /^(?:await\s+)?expect\(\s*([A-Za-z_$][\w$]*)\s*\)/.exec(text);
      if (m && own.has(m[1])) { found = isStringish(node.arguments[0]) ? node.arguments[0].text : "(unnamed case)"; return; }
    }
  });
  return found;
}
