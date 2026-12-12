#!/usr/bin/env node
// Executable reference for the dependency-free synthetic fixture on Node 22.23.4.
// The contract owner supplies the declaration and its raw SHA-256 before execution.
import { AssertionError } from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual as same, stripVTControlCharacters } from 'node:util';

const file = 'test/base-suite.test.mjs';
const nodeVersion = 'v22.23.4';
const args = ['--test', '--test-concurrency=1', '--test-reporter=tap', file];
const clean = { tests: 2, pass: 2, fail: 0, cancelled: 0, skipped: 0, todo: 0 };
const red = { ...clean, pass: 1, fail: 1 };
const prefix = 'ORCA_NAMED_BASELINE_V1 ';
const receiptLimit = 4096;
const sampleLimit = 64 * 1024;
const deadlineMs = 3000;
const decoder = new TextDecoder('utf-8', { fatal: true });
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');

class Rejection extends Error {}
function requireFact(condition, reason) {
  if (!condition) throw new Rejection(reason);
}
const nonempty = (value) => typeof value === 'string' && value.trim().length > 0;
const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const inside = (path, root) => path === root || path.startsWith(root + sep);

function approval(root) {
  const [declarationFlag, path, digestFlag, expected, ...extra] = process.argv.slice(2);
  requireFact(declarationFlag === '--declaration' && isAbsolute(path ?? '') && digestFlag === '--sha256'
    && /^[a-f0-9]{64}$/.test(expected ?? '') && extra.length === 0, 'approval-required');
  const approvedPath = realpathSync(path);
  requireFact(!inside(approvedPath, root) && !(statSync(dirname(approvedPath)).mode & 0o077), 'approval-location');
  const info = statSync(approvedPath);
  requireFact(info.isFile() && info.size <= 64 * 1024, 'invalid-declaration');
  const bytes = readFileSync(approvedPath);
  requireFact(digest(bytes) === expected, 'digest-mismatch');
  let d;
  try { d = JSON.parse(decoder.decode(bytes)); }
  catch { throw new Rejection('invalid-declaration'); }
  requireFact(object(d) && nonempty(d.id), 'invalid-declaration');
  requireFact(nonempty(d.provenanceId) && d.baseline?.provenanceId === d.provenanceId, 'invalid-provenance');
  requireFact(same(d.baseline.counts, clean) && same(d.cleanCounts, clean) && same(d.redCounts, red), 'invalid-declared-counts');
  const fingerprint = d.failure?.fingerprint;
  requireFact(d.failure?.file === file && Array.isArray(d.failure.testPath) && d.failure.testPath.length > 0
    && d.failure.testPath.every(nonempty) && object(fingerprint)
    && same(Object.keys(fingerprint).sort(), ['actual', 'code', 'expected', 'kind', 'name', 'operator'])
    && Object.values(fingerprint).every(nonempty), 'invalid-failure-declaration');
  return d;
}

function runnerSetup(d, root) {
  const command = { executable: realpathSync(process.execPath), args, cwd: '.' };
  requireFact(same(d.command, command), 'command-mismatch');
  const input = process.env.ORCA_BASELINE_STIMULUS;
  requireFact(isAbsolute(input ?? '') && !inside(realpathSync(input), root), 'stimulus-location');
  // Only these variables reach Node. The two private directories vary per
  // sample, so their roles identify them in the digest. The stimulus path
  // is bound, and the harness controls its content and counter independently.
  const env = { HOME: '$SCRATCH/home', TMPDIR: '$SCRATCH/tmp', LANG: 'C', LC_ALL: 'C', TZ: 'UTC', ORCA_BASELINE_STIMULUS: input };
  const setupDigest = digest(JSON.stringify({ command, nodeVersion: process.version, dependencies: [], env }));
  requireFact(process.version === nodeVersion && same(d.setup, { nodeVersion, setupDigest }), 'setup-mismatch');
  return env;
}

function git(cwd, env, ...argv) {
  return execFileSync('/usr/bin/git', ['-c', 'core.hooksPath=/dev/null', ...argv], {
    cwd, env, encoding: 'utf8', timeout: deadlineMs, maxBuffer: sampleLimit, stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function checkout(root, scratch, d, env) {
  const cwd = join(scratch, 'checkout');
  const gitEnv = { HOME: env.HOME, TMPDIR: env.TMPDIR, LANG: 'C', LC_ALL: 'C', PATH: '/usr/bin:/bin', GIT_CONFIG_NOSYSTEM: '1' };
  requireFact(git(root, gitEnv, 'rev-parse', '--show-toplevel') === root, 'worktree-root');
  requireFact(git(root, gitEnv, 'rev-parse', 'HEAD') === d.baseCommit, 'base-mismatch');
  requireFact(git(root, gitEnv, 'rev-parse', 'HEAD^{tree}') === d.tree, 'tree-mismatch');
  const common = git(root, gitEnv, 'rev-parse', '--path-format=absolute', '--git-common-dir');
  git(scratch, gitEnv, 'clone', '--local', '--no-hardlinks', '--no-checkout', '--template=', '--', common, cwd);
  git(cwd, gitEnv, 'checkout', '--detach', d.baseCommit);
  requireFact(git(cwd, gitEnv, 'rev-parse', 'HEAD') === d.baseCommit
    && git(cwd, gitEnv, 'rev-parse', 'HEAD^{tree}') === d.tree
    && git(cwd, gitEnv, 'rev-parse', '--abbrev-ref', 'HEAD') === 'HEAD'
    && git(cwd, gitEnv, 'status', '--porcelain', '--untracked-files=all') === '', 'scratch-scope');
  requireFact(lstatSync(join(cwd, file)).isFile() && realpathSync(join(cwd, file)) === join(cwd, file), 'scratch-fixture');
  return cwd;
}

// The process group includes Node's file runner. A deadline or a full buffer
// terminates the group before scratch is released.
function sample(command, cwd, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(command.executable, command.args, { cwd, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const stdout = [];
    let length = 0;
    let hasStderr = false;
    let failure;
    function stop(reason) {
      if (failure) return;
      failure = reason;
      if (child.pid !== undefined) {
        try { process.kill(-child.pid, 'SIGKILL'); }
        catch (error) { if (error.code !== 'ESRCH') failure = 'sample-termination'; }
      }
    }
    const timer = setTimeout(() => stop('sample-deadline'), deadlineMs);
    function account(chunk) {
      length += chunk.length;
      if (length > sampleLimit) stop('sample-output-cap');
    }
    child.stdout.on('data', (chunk) => {
      account(chunk);
      if (!failure) stdout.push(chunk);
    });
    child.stderr.on('data', (chunk) => {
      account(chunk);
      hasStderr = true;
    });
    child.once('error', () => stop('spawn-error'));
    child.once('close', (exit, signal) => {
      clearTimeout(timer);
      const reason = failure || (signal && 'sample-signal') || (hasStderr && 'sample-stderr');
      if (reason) reject(new Rejection(reason));
      else resolve({ exit, bytes: Buffer.concat(stdout) });
    });
  });
}

// Parse the complete, indented Node TAP 13 stream. Every record has a matching
// header, result, diagnostic and local plan. Unknown syntax fails closed.
function parseTap(bytes) {
  let text;
  try { text = decoder.decode(bytes); }
  catch { throw new Rejection('tap-structure'); }
  const lines = text.split('\n');
  requireFact(lines[0] === 'TAP version 13' && lines.pop() === '', 'tap-structure');
  let cursor = 1;
  const indent = (depth) => ' '.repeat(4 * depth);

  function diagnostic(space) {
    requireFact(lines[cursor++] === `${space}---`, 'tap-structure');
    const fields = Object.create(null);
    while (lines[cursor] !== `${space}...`) {
      const line = lines[cursor++];
      requireFact(line?.startsWith(space), 'tap-structure');
      const field = /^([a-zA-Z_]+): (.+)$/.exec(line.slice(space.length));
      requireFact(field && !(field[1] in fields), 'tap-diagnostic');
      const [, key, value] = field;
      if (value === '|-') {
        requireFact(key === 'error' || key === 'stack', 'tap-diagnostic');
        const block = [];
        const margin = `${space}  `;
        while (lines[cursor]?.startsWith(margin)) block.push(lines[cursor++].slice(margin.length));
        requireFact(block.length > 0 && block[0] !== '', 'tap-diagnostic');
        fields[key] = { block };
      } else {
        fields[key] = value;
      }
    }
    cursor++;
    return fields;
  }

  function records(depth) {
    requireFact(depth <= 4, 'tap-structure');
    const space = indent(depth);
    const header = `${space}# Subtest: `;
    const entries = [];
    while (lines[cursor]?.startsWith(header)) {
      const name = lines[cursor++].slice(header.length);
      requireFact(/^[a-zA-Z0-9 ./_-]+$/.test(name) && !entries.some((entry) => entry.name === name), 'tap-structure');
      const children = lines[cursor]?.startsWith(`${indent(depth + 1)}# Subtest: `) ? records(depth + 1) : [];
      const resultLine = lines[cursor++];
      requireFact(resultLine?.startsWith(space), 'tap-structure');
      const result = /^(ok|not ok) ([1-9]\d*) - (.+)$/.exec(resultLine.slice(space.length));
      requireFact(result && result[3] === name, 'tap-structure');
      requireFact(Number(result[2]) === entries.length + 1, 'tap-accounting');
      const fields = diagnostic(`${space}  `);
      entries.push({ name, children, failed: result[1] === 'not ok', fields });
    }
    const plan = lines[cursor++];
    requireFact(plan?.startsWith(`${space}1..`), 'tap-structure');
    requireFact(entries.length > 0 && plan === `${space}1..${entries.length}`, 'tap-accounting');
    return entries;
  }

  const entries = records(0);
  const counts = {};
  for (const key of ['tests', 'suites', 'pass', 'fail', 'cancelled', 'skipped', 'todo']) {
    const match = new RegExp(`^# ${key} (0|[1-9]\\d*)$`).exec(lines[cursor++] ?? '');
    requireFact(match && Number.isSafeInteger(Number(match[1])), 'tap-summary');
    counts[key] = Number(match[1]);
  }
  requireFact(/^# duration_ms \d+(?:\.\d+)?$/.test(lines[cursor++] ?? '') && cursor === lines.length, 'tap-summary');
  const { suites, ...vector } = counts;
  return { entries, suites, vector };
}

const stringScalar = (value) => typeof value === 'string' && /^'[^'\r\n]*'$/.test(value);
function diagnosticKeys(fields, required, optional = []) {
  requireFact(required.every((key) => key in fields)
    && Object.keys(fields).every((key) => required.includes(key) || optional.includes(key)), 'tap-diagnostic');
}

// The pinned reporter presents strict equality both as scalars and as a
// rendered error. Require agreement and only the fixture's known call paths.
function checkAssertionBlocks(fields, location, actual, expected) {
  const orderAssertion = typeof actual === 'string';
  const error = new AssertionError({ actual, expected, operator: 'strictEqual' });
  const rendered = stripVTControlCharacters(error.message).split('\n');
  if (orderAssertion) rendered[0] = 'baseline-order';
  requireFact(same(fields.error, { block: rendered }), 'tap-diagnostic');

  const testRunner = 'node:internal/test_runner/test';
  const stack = [
    `TestContext.<anonymous> (${pathToFileURL(location).href}:`,
    'Test.runInAsyncScope (node:async_hooks:',
    `Test.run (${testRunner}:`,
    ...(orderAssertion ? [
      `Suite.processPendingSubtests (${testRunner}:`, `Test.postRun (${testRunner}:`, `Test.run (${testRunner}:`,
      'async Promise.all (index 0)', `async Suite.run (${testRunner}:`,
      'async Promise.all (index 0)', `async Suite.run (${testRunner}:`,
    ] : [
      `Test.start (${testRunner}:`, `${testRunner}:`, 'node:internal/per_context/primordials:',
      'new Promise (<anonymous>)', 'new SafePromise (node:internal/per_context/primordials:',
      'node:internal/per_context/primordials:', 'Array.map (<anonymous>)',
    ]),
  ];
  const observed = fields.stack?.block;
  requireFact(observed?.length === stack.length && stack.every((frame, i) => {
    if (!frame.endsWith(':')) return observed[i] === frame;
    const position = frame.includes('(') ? /^[1-9]\d*:[1-9]\d*\)$/ : /^[1-9]\d*:[1-9]\d*$/;
    return observed[i].startsWith(frame) && position.test(observed[i].slice(frame.length));
  }), 'tap-diagnostic');
}

function observe(entries, cwd, testPath = []) {
  const leaves = [];
  let suites = 0;
  for (const { name, children, failed, fields } of entries) {
    const path = [...testPath, name];
    const enclosing = children.length > 0;
    const type = enclosing ? "'suite'" : "'test'";
    const common = ['duration_ms', 'type'];
    requireFact(/^\d+(?:\.\d+)?$/.test(fields.duration_ms) && fields.type === type, 'tap-diagnostic');
    const nested = enclosing ? observe(children, cwd, path) : undefined;
    if (nested) {
      leaves.push(...nested.leaves);
      suites += nested.suites + 1;
    }
    if (!failed) {
      diagnosticKeys(fields, common);
      requireFact(!children.some((entry) => entry.failed), 'tap-accounting');
      if (!enclosing) leaves.push({ failed: false });
      continue;
    }
    const failedKeys = [...common, 'location', 'failureType', 'error', 'code'];
    const location = stringScalar(fields.location) && /^(.*):[1-9]\d*:[1-9]\d*$/.exec(fields.location.slice(1, -1));
    requireFact(location && isAbsolute(location[1]) && relative(cwd, location[1]) === file, 'tap-location');
    requireFact(stringScalar(fields.failureType) && stringScalar(fields.code), 'tap-diagnostic');
    if (enclosing) {
      diagnosticKeys(fields, failedKeys, ['stack']);
      const failedChildren = children.filter((entry) => entry.failed).length;
      requireFact(failedChildren > 0 && fields.failureType === "'subtestsFailed'" && fields.code === "'ERR_TEST_FAILURE'"
        && fields.error === `'${failedChildren} subtest${failedChildren === 1 ? '' : 's'} failed'`, 'independent-parent');
      // An inner describe's cascade has only the runner's Promise frame; the
      // top-level cascade has none. A hook stack is independent evidence.
      const cascadeStack = testPath.length === 0 ? undefined : { block: ['async Promise.all (index 0)'] };
      requireFact(same(fields.stack, cascadeStack), 'independent-parent');
      continue;
    }
    const assertion = ['name', 'expected', 'actual', 'operator'];
    diagnosticKeys(fields, [...failedKeys, ...assertion, 'stack']);
    const kind = 'testCodeFailure', code = 'ERR_ASSERTION', errorName = 'AssertionError', operator = 'strictEqual';
    requireFact(fields.failureType === `'${kind}'` && fields.code === `'${code}'`
      && fields.name === `'${errorName}'` && fields.operator === `'${operator}'`, 'tap-diagnostic');
    const operands = [fields.actual, fields.expected];
    const orderAssertion = operands.every((value) => typeof value === 'string' && /^'[a-z]+,[a-z]+'$/.test(value));
    requireFact(orderAssertion || operands.every((value) => value === 'true' || value === 'false'), 'tap-diagnostic');
    const [actual, expected] = operands.map((value) => orderAssertion ? value.slice(1, -1) : value === 'true');
    checkAssertionBlocks(fields, location[1], actual, expected);
    leaves.push({ failed: true, identity: { file: relative(cwd, location[1]), testPath: path }, fingerprint: {
      kind, code, name: errorName, operator, expected, actual,
    } });
  }
  return { leaves, suites };
}

function assess(report, exit, cwd, d) {
  const { leaves, suites } = observe(report.entries, cwd);
  const failures = leaves.filter((leaf) => leaf.failed);
  requireFact(failures.length <= 1, 'independent-leaf');
  const allowedRed = same(report.vector, d.redCounts);
  requireFact(allowedRed || same(report.vector, d.cleanCounts), 'count-vector');
  requireFact(report.suites === suites && report.vector.tests === leaves.length && report.vector.fail === failures.length
    && report.vector.pass === leaves.length - failures.length, 'tap-accounting');
  requireFact(exit === (allowedRed ? 1 : 0), 'exit-count-mismatch');
  if (!allowedRed) return null;
  const { identity, fingerprint } = failures[0];
  requireFact(same(identity, { file: d.failure.file, testPath: d.failure.testPath }), 'failure-identity');
  requireFact(same(fingerprint, d.failure.fingerprint), 'failure-fingerprint');
  return { ...identity, fingerprint };
}

async function run(receipt) {
  const root = process.cwd();
  const d = approval(root);
  const env = runnerSetup(d, root);
  const tmp = realpathSync(tmpdir());
  requireFact(!inside(tmp, root), 'scratch-location');
  Object.assign(receipt, {
    declarationId: d.id, provenanceId: d.provenanceId, command: d.command, baseCommit: d.baseCommit, tree: d.tree,
    setup: d.setup, samples: [], baselinePassDeltas: [], failure: null,
  });
  for (let slot = 0; slot < 2; slot++) {
    const scratch = mkdtempSync(join(tmp, 'named-baseline-'));
    try {
      const sampleEnv = { ...env, HOME: join(scratch, 'home'), TMPDIR: join(scratch, 'tmp') };
      for (const path of [sampleEnv.HOME, sampleEnv.TMPDIR]) mkdirSync(path, { mode: 0o700 });
      const cwd = checkout(root, scratch, d, sampleEnv);
      const { exit, bytes } = await sample(d.command, cwd, sampleEnv);
      const report = parseTap(bytes);
      receipt.samples.push({ exit, counts: report.vector });
      receipt.baselinePassDeltas.push(report.vector.pass - d.baseline.counts.pass);
      const failure = assess(report, exit, cwd, d);
      if (failure) receipt.failure = failure;
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  }
  const [first, second] = receipt.samples;
  receipt.passDelta = second.counts.pass - first.counts.pass;
  requireFact(first.exit === 0 || second.exit === 0, 'persistent-red');
  receipt.reason = receipt.failure ? 'named-variation' : 'two-clean';
}

const receipt = {};
let result = 1;
try {
  await run(receipt);
  result = 0;
} catch (error) {
  receipt.reason = error instanceof Rejection ? error.message : 'setup-or-cleanup-error';
}

let line;
try {
  line = Buffer.from(`${prefix}${JSON.stringify(receipt)}\n`);
  if (line.length > receiptLimit) throw new Rejection('receipt-too-large');
} catch (error) {
  result = 1;
  const reason = error instanceof Rejection ? error.message : 'receipt-serialization-failed';
  line = Buffer.from(`${prefix}${JSON.stringify({ reason })}\n`);
}
try {
  if (writeSync(1, line) !== line.length) throw new Error('partial receipt write');
} catch {
  result = 1;
  process.stderr.write('receipt-write-failed\n');
}
process.exitCode = result;
