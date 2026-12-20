/**
 * #381 (session 3ba26002, human ruling 6, approved as an alias: 「同意」): groups, runs and estimate requests bound before
 * the binding hash (profiles.ts profileBindingHash) froze the whole-snapshot hash, often inside bodies whose own hash is
 * recorded (an estimate request -> requestHash, its contract -> contractHash, a confirmed group's execution snapshot ->
 * snapshotHash). Rewriting those would break their hash chains, so nothing is rewritten: at panel start each loaded
 * profile's legacy hash is recorded in `meta` as an alias of its binding hash, and resolution accepts either
 * (profiles.ts sameProfileHash). The same pass notes, once, a profile whose secret values changed since the last start
 * (ruling 4: they are out of the binding hash, so nothing else would say so).
 *
 * Writes (Rule 17, registered in the 2026-09-19 spec's #381 Correction): rows `profileHashAlias:<legacy hash>` and
 * `profileSecretsSeen:<profileId>` in the control database's `meta` table -- no schema change -- each preceded by one
 * store snapshot with reason `carry-over` beside the database (store-copies spec 2026-12-20 R1: verified, manifest, 0600,
 * restorable by `orca store restore`; it replaced the bare `control.sqlite.bak.<ms>` copy), kept by the one retention
 * rule of ownedStorage.ts after this start's writes commit. Idempotent: a start that has nothing new to record writes
 * nothing and copies nothing.
 */
import { controlMay, pruneStoreCopies } from "./ownedStorage.js";
import { snapshotStore } from "./storeSnapshot.js";
import { canonicalBytes } from "./canonicalJson.js";
import { legacyProfileHash, type FrozenProfile, type ProfileHashAliases } from "./profiles.js";
import type { ControlStore } from "./store.js";

const ALIAS = "profileHashAlias:";
const SECRETS = "profileSecretsSeen:";

export interface ProfileCarryOver {
  /** Every alias recorded on this store (this start's and earlier ones'), for the router. */
  aliases: ProfileHashAliases;
  /** The copy taken before this start's writes; null when nothing was written. */
  backup: string | null;
  /** One line per profile whose secret values changed since the last start that recorded them. */
  notes: string[];
}

type SecretEntry = { name: string; valueHash: string };

function changedNames(before: SecretEntry[], after: SecretEntry[]): string[] {
  const old = new Map(before.map((entry) => [entry.name, entry.valueHash]));
  const now = new Map(after.map((entry) => [entry.name, entry.valueHash]));
  return [...new Set([...old.keys(), ...now.keys()])].filter((name) => old.get(name) !== now.get(name)).sort();
}

export function carryProfileBindings(store: ControlStore, profiles: readonly FrozenProfile[], now: () => number = store.now): ProfileCarryOver {
  const read = (key: string): string | undefined => {
    const row = store.db.prepare("SELECT value FROM meta WHERE key=?").get(key);
    return row === undefined ? undefined : String(row.value);
  };
  const writes: Array<[string, string]> = [];
  const notes: string[] = [];
  for (const profile of profiles) {
    const legacy = ALIAS + legacyProfileHash(profile.snapshot);
    // A legacy hash is a function of the whole file, the binding hash of a part of it: one legacy hash has one binding.
    if (read(legacy) === undefined) writes.push([legacy, profile.profileHash]);
    const id = profile.snapshot.profile.profileId;
    const secrets = profile.snapshot.resolved.secretValueHashes;
    const recorded = canonicalBytes(secrets).toString("utf8");
    const seen = read(SECRETS + id);
    if (seen === recorded) continue;
    if (seen !== undefined) {
      notes.push(`orca-control: profile ${id}: secret values changed since the last start: ${changedNames(JSON.parse(seen) as SecretEntry[], secrets).join(", ")}`);
    }
    writes.push([SECRETS + id, recorded]);
  }
  let backup: string | null = null;
  if (writes.length > 0) {
    // R4: outside store.transaction -- this connection holds no transaction while the snapshot's capture runs.
    const at = now();
    backup = snapshotStore(store.stateDir, store.stateDir, { reason: "carry-over", now: () => new Date(at) }).path;
    store.transaction(() => {
      for (const [key, value] of writes) store.db.prepare("INSERT OR REPLACE INTO meta(key,value) VALUES (?,?)").run(key, value);
    });
    // Only after the writes the new copy protects have committed: a failed step keeps every copy.
    for (const failure of pruneStoreCopies(store.stateDir, { may: controlMay }).failed) {
      notes.push(`orca-control: could not remove an old control-database backup ${failure.path}: ${failure.error}`);
    }
  }
  const aliases = new Map<string, string>();
  for (const row of store.db.prepare("SELECT key, value FROM meta WHERE key LIKE ?").all(`${ALIAS}%`)) {
    aliases.set(String(row.key).slice(ALIAS.length), String(row.value));
  }
  return { aliases, backup, notes };
}
