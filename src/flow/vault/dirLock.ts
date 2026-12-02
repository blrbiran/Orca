/**
 * Flow engine spec §5.4 (review finding I3): copy-back into a person's folder is serialised per folder, across runs. Two
 * runs on one folder (they share its vault) must never write it at the same time: each copy-back reads the folder's bytes
 * to decide add / modify / three-way merge / delete, and an interleaved write would make that read stale.
 *
 * In-process only: one panel drives every flow run (§8.2); the key is the folder's real path, NFC.
 *
 * Not re-entrant (tester #594): a take of a key from inside its own held section would wait on itself forever. The keys
 * the current async context holds are tracked, and such a take throws `dir-lock-reentered:<key>` instead of hanging. A
 * hold ends with its section: work the section started that takes the key after the section returned waits as usual.
 * A take started inside the section while it still holds the key is refused even when the section does not await it
 * (the lock cannot tell the two apart); a caller meant to queue behind the section starts outside its async context.
 */
import { AsyncLocalStorage } from "node:async_hooks";

/** Thrown when a section takes a key it already holds: the lock would wait on itself. */
export class DirLockReenteredError extends Error {
  readonly code = "dir-lock-reentered";
  constructor(public readonly key: string) {
    super(`dir-lock-reentered:${key}`);
    this.name = "DirLockReenteredError";
  }
}

/** The holds of the current async context; `live` turns false when the section that took it returns. */
const heldHere = new AsyncLocalStorage<readonly { readonly key: string; live: boolean }[]>();
const tails = new Map<string, Promise<void>>();
const holders = new Map<string, number>();

/** One lock event, for the criteria's ordered-event assertions (D8, D15). */
export interface DirLockEvent { readonly phase: "enter" | "exit"; readonly key: string; readonly held: number; readonly active: number }
/** Tests only: observes every enter and exit; unset in production, so recording costs nothing. */
export const dirLockProbe: { observe?: (event: DirLockEvent) => void } = {};

/** Tests only: how many callers hold `realDir` right now (0 when free). */
export const dirLockHeld = (realDir: string): number => holders.get(realDir.normalize("NFC")) ?? 0;

export async function withDirLock<T>(realDir: string, act: () => Promise<T>): Promise<T> {
  const key = realDir.normalize("NFC");
  const outer = heldHere.getStore() ?? [];
  if (outer.some((hold) => hold.live && hold.key === key)) throw new DirLockReenteredError(key);
  const before = tails.get(key) ?? Promise.resolve();
  let release!: () => void;
  const mine = new Promise<void>((resolve) => { release = resolve; });
  const tail = before.then(() => mine);
  tails.set(key, tail);
  await before;
  const held = (holders.get(key) ?? 0) + 1;
  holders.set(key, held);
  const active = [...holders.values()].reduce((a, b) => a + b, 0);
  dirLockProbe.observe?.({ phase: "enter", key, held, active });
  const hold = { key, live: true };
  try { return await heldHere.run([...outer, hold], act); }
  finally {
    hold.live = false;
    const left = held - 1;
    if (left === 0) holders.delete(key); else holders.set(key, left);
    dirLockProbe.observe?.({ phase: "exit", key, held: left, active: [...holders.values()].reduce((a, b) => a + b, 0) });
    release();
    if (tails.get(key) === tail) tails.delete(key);
  }
}
