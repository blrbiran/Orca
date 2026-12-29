import { constants, closeSync, fstatSync, lstatSync, openSync, readFileSync, type BigIntStats } from "node:fs";
import { join } from "node:path";
import { idSchema } from "./schema.js";

const MAX_REFERENCE_SPAN = 264; // The 200-character id plus the legacy 64-character suffix window.
const SEP = new Set([45, 46, 95]); // - . _
const alnum = (c: number) => (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122);
const TOKEN = /[A-Za-z0-9_.-]+/g;

type KeyLookup = { has(key: string): boolean };
/** Every substring of `token` that starts on a letter or digit and is bounded by the token's edges or a separator. */
export function boundedPieces(token: string, visit: (piece: string) => void): void {
  const starts: number[] = [];
  const ends = new Set<number>([token.length]);
  if (alnum(token.charCodeAt(0))) starts.push(0);
  for (let i = 0; i < token.length; i += 1) {
    if (!SEP.has(token.charCodeAt(i))) continue;
    ends.add(i); ends.add(i + 1);
    if (i + 1 < token.length && alnum(token.charCodeAt(i + 1))) starts.push(i + 1);
  }
  const sortedEnds = [...ends].sort((a, b) => a - b);
  for (const start of starts) {
    for (const end of sortedEnds) {
      if (end <= start) continue;
      if (end - start > MAX_REFERENCE_SPAN) break;
      visit(token.slice(start, end));
    }
  }
}

/** The index keys `text` names, in separator-bounded scanner order. */
export function keysIn(text: string, index: KeyLookup, out: Set<string>): void {
  for (const match of text.matchAll(TOKEN)) boundedPieces(match[0], (piece) => { if (index.has(piece)) out.add(piece); });
}

type Unreadable = { unreadable: string };
type ScanFailure = { missing: true } | Unreadable;
/** What one artifact's contents name, or why they could not be read. */
export type ContentScan = { keys: readonly string[] } | ScanFailure;

export function contentKeys(bytes: Buffer, index: KeyLookup): { keys: readonly string[] } {
  const keys = new Set<string>();
  keysIn(bytes.toString("latin1"), index, keys);
  return { keys: [...keys] };
}

type TrieNode = { next?: Map<number, TrieNode>; key?: string };

/** Follow only indexed prefixes at the same boundaries as boundedPieces; preserve start/end order. */
function contentMatcher() {
  const roots = new Map<number, TrieNode>();
  return {
    add(key: string): void {
      if (!alnum(key.charCodeAt(0)) || key.length > MAX_REFERENCE_SPAN) return;
      for (let i = 1; i < key.length; i++) {
        const c = key.charCodeAt(i);
        if (!alnum(c) && !SEP.has(c)) return;
      }
      let next = roots;
      for (let i = 0; i < key.length; i++) {
        const c = key.charCodeAt(i);
        let node = next.get(c);
        if (node === undefined) { node = {}; next.set(c, node); }
        if (i + 1 === key.length) node.key = key;
        else next = node.next ??= new Map();
      }
    },
    read(bytes: Buffer): { keys: readonly string[] } {
      const found = new Set<string>();
      let previous = NaN;
      for (let i = 0; i < bytes.length; i++) {
        const c = bytes[i]!;
        if (!alnum(previous) && alnum(c)) {
          let node = roots.get(c), end = i;
          while (node !== undefined) {
            const last = bytes[end]!, next = bytes[++end] ?? NaN;
            if (node.key !== undefined && (!alnum(next) || SEP.has(last))) found.add(node.key);
            node = node.next?.get(next);
          }
        }
        previous = c;
      }
      return { keys: [...found] };
    },
  };
}

type PathIdentity = { root: string | null; parent: string | null; leaf: string | null };
const directoryIdentity = ({ dev, ino, birthtimeNs }: BigIntStats) => `${dev}:${ino}:${birthtimeNs}`;
const fileIdentity = ({ dev, ino, birthtimeNs, size, mtimeNs, ctimeNs }: BigIntStats) => `${dev}:${ino}:${birthtimeNs}:${size}:${mtimeNs}:${ctimeNs}`;
const samePath = (a: PathIdentity, b: PathIdentity) => a.root === b.root && a.parent === b.parent && a.leaf === b.leaf;
const unreadable = (error: unknown): Unreadable => ({ unreadable: (error as NodeJS.ErrnoException).code ?? (error as Error).message });

function inspectPath(root: string, parent: string, leaf: string): PathIdentity | Unreadable {
  // Sibling creation changes a directory's timestamps without replacing the directory in this path.
  let rootId: string | null = null;
  let parentId: string | null = null;
  try {
    const rootStat = lstatSync(root, { bigint: true });
    if (!rootStat.isDirectory()) return { unreadable: rootStat.isSymbolicLink() ? "root-symlink" : "root-not-a-directory" };
    rootId = directoryIdentity(rootStat);
    const parentStat = lstatSync(parent, { bigint: true });
    if (!parentStat.isDirectory()) return { unreadable: parentStat.isSymbolicLink() ? "directory-symlink" : "not-a-directory" };
    parentId = directoryIdentity(parentStat);
    const leafStat = lstatSync(leaf, { bigint: true });
    if (!leafStat.isFile()) return { unreadable: leafStat.isSymbolicLink() ? "data-symlink" : "data-not-regular" };
    return { root: rootId, parent: parentId, leaf: fileIdentity(leafStat) };
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? { root: rootId, parent: parentId, leaf: null } : unreadable(error);
  }
}

function scanStableContent(root: string, parent: string, leaf: string, identity: PathIdentity, match: ReturnType<typeof contentMatcher>["read"]): { keys: readonly string[] } | Unreadable {
  let bytes: Buffer;
  try {
    // Nonblocking also keeps a leaf replaced with a FIFO between lstat and open from hanging the planner.
    const fd = openSync(leaf, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const before = fstatSync(fd, { bigint: true });
      if (!before.isFile()) return { unreadable: "data-not-regular" };
      if (fileIdentity(before) !== identity.leaf) return { unreadable: "data-changed" };
      bytes = readFileSync(fd);
      if (fileIdentity(fstatSync(fd, { bigint: true })) !== identity.leaf) return { unreadable: "data-changed" };
      const after = inspectPath(root, parent, leaf);
      if (!("leaf" in after) || !samePath(identity, after)) return { unreadable: "data-changed" };
    } finally { closeSync(fd); }
  } catch (error) { return unreadable(error); }
  return match(bytes);
}

type KeyIndex = KeyLookup & { keys(): Iterable<string> };
type ArtifactRows = ReadonlyMap<string, { hash: string }>;
type Observation = { hash: string; identity: PathIdentity; version: number; keys: readonly string[] };
type RoundObservation = { content: ContentScan; identity?: PathIdentity };

export interface OrphanContentRound {
  contentOf(id: string): ContentScan;
  /** Refuses a changed or unsafe path anywhere in the reference graph used by this round. */
  invalidObservation(): string | null;
  readonly scans: number;
}

export type OrphanContentObserver = ReturnType<typeof createOrphanContentObserver>;

/** Owns observations only within one plan. Current indexes still decide which holders each match names. */
export function createOrphanContentObserver(stateDir: string) {
  const root = join(stateDir, "artifacts");
  const observations = new Map<string, Observation>();
  // A key remembers the first coverage version that included it. An entry predating unrelated growth can still answer
  // a compatible round, with no copy of the index per entry and no need to revisit inactive artifacts on growth.
  const coverage = new Map<string, number>(), matcher = contentMatcher();
  let version = 0;

  return {
    round(artifacts: ArtifactRows, artifactKeys: KeyIndex, groupKeys: KeyIndex): OrphanContentRound {
      let requiredVersion = 0;
      const nextVersion = version + 1;
      for (const index of [artifactKeys, groupKeys]) for (const key of index.keys()) {
        const introduced = coverage.get(key) ?? nextVersion;
        if (introduced === nextVersion) {
          coverage.set(key, introduced);
          matcher.add(key);
        }
        requiredVersion = Math.max(requiredVersion, introduced);
      }
      version = Math.max(version, requiredVersion);
      const scans = new Map<string, RoundObservation>();
      let count = 0;

      function observe(id: string): RoundObservation {
        const row = artifacts.get(id);
        if (row === undefined) return { content: { missing: true } };
        if (!idSchema.safeParse(id).success) return { content: { unreadable: "id-invalid" } };
        const parent = join(root, id);
        const leaf = join(parent, "data");
        const identity = inspectPath(root, parent, leaf);
        const previous = observations.get(id);
        if ("unreadable" in identity) {
          observations.delete(id);
          return { content: identity };
        }
        if (identity.leaf === null) {
          observations.delete(id);
          return { content: { missing: true }, identity };
        }
        let keys: readonly string[];
        if (previous !== undefined && previous.hash === row.hash && previous.version >= requiredVersion && samePath(previous.identity, identity)) {
          keys = previous.keys;
        } else {
          count += 1;
          const scan = scanStableContent(root, parent, leaf, identity, matcher.read);
          if (!("keys" in scan)) {
            observations.delete(id);
            return { content: scan };
          }
          // The trie's result is already canonical key strings; it does not retain file bytes.
          keys = scan.keys;
          observations.set(id, { hash: row.hash, identity, version, keys });
        }
        return { content: { keys: keys.filter(key => artifactKeys.has(key) || groupKeys.has(key)) }, identity };
      }

      return {
        contentOf(id) {
          let scan = scans.get(id);
          if (scan === undefined) {
            scan = observe(id);
            scans.set(id, scan);
          }
          return scan.content;
        },
        invalidObservation() {
          for (const [id, { content, identity }] of scans) {
            if ("unreadable" in content) return `${id} (${content.unreadable})`;
            if (identity === undefined) continue;
            const parent = join(root, id);
            const current = inspectPath(root, parent, join(parent, "data"));
            if ("unreadable" in current) return `${id} (${current.unreadable})`;
            if (!samePath(identity, current)) return `${id} (data-changed)`;
          }
          return null;
        },
        get scans() { return count; },
      };
    },
  };
}
