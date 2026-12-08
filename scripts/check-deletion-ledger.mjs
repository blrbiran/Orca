#!/usr/bin/env node
// Four-repository master design §9 and Appendix D (#660): a deletion is evidence, not an opinion.
//
//   node scripts/check-deletion-ledger.mjs [--file <ledger.json>] [--json]
//
// The ledger is a JSON array. Every entry names what it removed and which of the two rules it falls under:
//
//   rule: "retired-behaviour"   the product no longer does this. Requires `removed` (each entry is a path, or
//                               "path#Symbol" when the file stays and one export goes), `removed_with_implementation: true`,
//                               `caller_inventory` {command, log, commit}, `rollback` {command, log, commit} (the matrix
//                               that was exercised on the actual rollback build), and no removed path still present.
//   rule: "still-supported"     the behaviour stays; a duplicate test goes. Requires `removed`, `survivor` (non-empty),
//                               and `mutation` {file, change, removed_test_red: true, survivor_red: true} with `evidence`
//                               {command, log, commit}. The survivor files must exist and the mutation file must exist.
//                               An entry written by scripts/test-dedup also has `mutation.mutants` [{id, file, change,
//                               killed_by, log}], `evidence.logs` and `evidence.k_min`: then >= k_min logs that exist, a
//                               killer per mutant, and survivor = the union of killed_by (spec 2026-12-09 §5.4).
//
// A path under src/ or tests/ that still exists may only be removed with the "path#Symbol" form, and the symbol must be
// gone from that file by declaration: checking absence of the bare name would pass on a mention in a comment.
// Exit 0 when every entry is complete; 1 with one line per problem.
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const value = (name, fallback) => {
  const at = args.indexOf(name);
  return at === -1 ? fallback : args[at + 1];
};
const ledgerPath = resolve(repoRoot, value("--file", "docs/superpowers/deletion-ledger.json"));
const asJson = args.includes("--json");
const COMMIT = /^[0-9a-f]{7,40}$/;
const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// A declaration this gate can see: a function/const/class/type/interface/enum, or a method named at the start of a
// statement (`{ runRound() {` / a line beginning with the name). A mention in a comment, string or a `this.x(` call
// is not a declaration and must not keep an entry alive. Conservative: a bare call at line start also counts, which
// fails the entry rather than letting a still-present symbol pass.
const DECLARATION = (symbol) => new RegExp(
  `\\b(?:function|const|class|type|interface|enum)\\s+${escape(symbol)}\\b|(?:^|[;{}\\n])\\s*(?:async\\s+)?(?:static\\s+)?(?:get\\s+|set\\s+)?${escape(symbol)}\\s*[<(=]`,
  "m",
);

const problems = [];
const fail = (entry, message) => problems.push(`${entry.id ?? "(no id)"}: ${message}`);
const isText = (v) => typeof v === "string" && v.trim().length > 0;
const evidenceOf = (entry, field, requiredPaths) => {
  const evidence = entry[field];
  if (typeof evidence !== "object" || evidence === null) { fail(entry, `missing ${field}`); return null; }
  for (const path of requiredPaths) if (!isText(evidence[path])) fail(entry, `${field}.${path} is required`);
  if (isText(evidence.commit) && !COMMIT.test(evidence.commit)) fail(entry, `${field}.commit is not a commit id`);
  if (isText(evidence.log) && !existsSync(resolve(repoRoot, evidence.log))) fail(entry, `${field}.log does not exist: ${evidence.log}`);
  return evidence;
};

/** One `removed` element: the whole path is gone, or the path stays and the named declaration is gone. */
function checkRemoved(entry, spec) {
  if (!isText(spec)) { fail(entry, "removed entries must be non-empty strings"); return; }
  const [path, symbol] = spec.split("#");
  const absolute = resolve(repoRoot, path);
  if (symbol === undefined) {
    if (existsSync(absolute)) fail(entry, `still present: ${path} (use "path#Symbol" when only one export goes)`);
    return;
  }
  if (!existsSync(absolute)) return; // the file went too; the path check above is what matters
  const text = readFileSync(absolute, "utf8");
  if (DECLARATION(symbol).test(text)) fail(entry, `symbol still declared: ${symbol} in ${path}`);
}

// An entry written by scripts/test-dedup (spec 2026-12-09 §5.4) lists its sampled mutants. Then: at least k_min logs
// (default 3), each present; every mutant names a killer; and the survivors are exactly the union of the killers.
const DEFAULT_K_MIN = 3;
function checkMutants(entry, mutants, evidence) {
  const kMin = Number.isInteger(evidence?.k_min) && evidence.k_min > 0 ? evidence.k_min : DEFAULT_K_MIN;
  const logs = Array.isArray(evidence?.logs) ? evidence.logs : [];
  if (logs.length < kMin) fail(entry, `evidence.logs has ${logs.length} entries, fewer than k_min ${kMin}`);
  for (const log of logs) if (!isText(log) || !existsSync(resolve(repoRoot, log))) fail(entry, `evidence.logs entry does not exist: ${log}`);
  const killers = new Set();
  for (const mutant of mutants) {
    const by = Array.isArray(mutant?.killed_by) ? mutant.killed_by.filter(isText) : [];
    if (by.length === 0) fail(entry, `mutant ${mutant?.id ?? "(no id)"} names no killer`);
    for (const killer of by) killers.add(killer);
  }
  const survivors = new Set(Array.isArray(entry.survivor) ? entry.survivor : []);
  if (survivors.size !== killers.size || [...killers].some((k) => !survivors.has(k))) {
    fail(entry, `survivor must equal the union of killed_by (${[...killers].sort().join(", ")})`);
  }
}

function checkEntry(entry, index) {
  if (typeof entry !== "object" || entry === null) { problems.push(`entry ${index}: not an object`); return; }
  if (!isText(entry.id)) fail(entry, "missing id");
  if (!isText(entry.slice)) fail(entry, "missing slice (the issue number)");
  if (!Array.isArray(entry.removed) || entry.removed.length === 0) fail(entry, "removed must be a non-empty array");
  else for (const spec of entry.removed) checkRemoved(entry, spec);
  if (entry.rule === "retired-behaviour") {
    if (entry.removed_with_implementation !== true) fail(entry, "retired-behaviour requires removed_with_implementation: true");
    evidenceOf(entry, "caller_inventory", ["command", "commit", "log"]);
    evidenceOf(entry, "rollback", ["command", "commit", "log"]);
  } else if (entry.rule === "still-supported") {
    if (!Array.isArray(entry.survivor) || entry.survivor.length === 0) fail(entry, "still-supported requires a non-empty survivor list");
    else for (const path of entry.survivor) if (!existsSync(resolve(repoRoot, path))) fail(entry, `survivor does not exist: ${path}`);
    const mutation = entry.mutation;
    if (typeof mutation !== "object" || mutation === null) fail(entry, "still-supported requires a mutation");
    else {
      if (!isText(mutation.file) || !existsSync(resolve(repoRoot, mutation.file))) fail(entry, "mutation.file must exist");
      if (!isText(mutation.change)) fail(entry, "mutation.change is required");
      if (mutation.removed_test_red !== true) fail(entry, "mutation.removed_test_red must be true");
      if (mutation.survivor_red !== true) fail(entry, "mutation.survivor_red must be true");
    }
    const evidence = evidenceOf(entry, "evidence", ["command", "commit", "log"]);
    if (Array.isArray(mutation?.mutants)) checkMutants(entry, mutation.mutants, evidence);
  } else {
    fail(entry, `unknown rule: ${JSON.stringify(entry.rule)}`);
  }
}

if (!existsSync(ledgerPath)) {
  problems.push(`no ledger at ${ledgerPath}`);
} else {
  let ledger;
  try { ledger = JSON.parse(readFileSync(ledgerPath, "utf8")); }
  catch (error) { problems.push(`${ledgerPath}: ${error instanceof Error ? error.message : String(error)}`); }
  if (ledger !== undefined) {
    if (!Array.isArray(ledger)) problems.push(`${ledgerPath}: the ledger is a JSON array of entries`);
    else ledger.forEach(checkEntry);
  }
}

if (asJson) process.stdout.write(`${JSON.stringify({ ok: problems.length === 0, ledger: ledgerPath, problems }, null, 2)}\n`);
else {
  for (const problem of problems) process.stdout.write(`  ${problem}\n`);
  process.stdout.write(problems.length === 0 ? "ok: every deletion is proved by its rule\n" : `${problems.length} problem(s) in ${ledgerPath}\n`);
}
if (problems.length > 0) process.exitCode = 1;