import { describe, it, expect, vi } from "vitest";
import { readdirSync } from "node:fs";
import { mkdir, rename, symlink, unlink, utimes, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import type { FileHandle } from "node:fs/promises";
import { openTestStore } from "./fixtures/store.js";

/**
 * #644 R9-4 (spec docs/superpowers/specs/2026-12-09-archive-publish-cost-design.md, §3 as amended by §6). Publishing an
 * archive's files cost ~156 ms per new file and ~110 ms per already-published one, mostly directory fsyncs, root-to-leaf
 * walks, a read-back of bytes just hashed, a transaction per file and a re-digest of every file. Each criterion below names
 * the mutation it was seen red under (in a `git clone --local` copy, session R9-4 2026-12-09).
 */

// Every open() archive.ts makes, by path: the read-back and re-digest criteria measure reads directly.
const opened = vi.hoisted(() => ({ paths: [] as string[] }));
vi.mock("node:fs/promises", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:fs/promises")>();
  return { ...real, open: async (...args: Parameters<typeof real.open>) => { opened.paths.push(String(args[0])); return real.open(...args); } };
});
const { archiveFile, captureTree } = await import("../../src/control/archive.js");

/** The durability steps of a publication, in order: file fsyncs, directory fsyncs (relative to stateDir), registrations. */
function recorder(stateDir: string) {
  const steps: string[] = [];
  return {
    steps,
    normalized: () => steps.map((step) => step.replace(/^dir:staging\/[0-9a-f-]{36}$/, "dir:staging/<uuid>")),
    deps: {
      syncFile: async (_file: FileHandle) => { steps.push("file"); },
      syncDirectory: async (path: string) => { steps.push(`dir:${relative(stateDir, path)}`); },
      assertHeld: () => { steps.push("register"); },
    },
  };
}

describe("archive publication cost (#644 R9-4)", () => {
  // C1, criterion 1. Mutation M1a (skip the fast path in publishOnce) -> the duplicate syncs, stages and registers: red.
  it("archiving content already published performs no fsync, no transaction and stages no directory", async () => {
    const h = await openTestStore(); try {
      const source = join(h.root, "a.log"); await writeFile(source, "already published\n");
      const first = await archiveFile(h.store, source);
      const r = recorder(h.store.stateDir), transaction = vi.spyOn(h.store, "transaction");
      let stagedDirectories = -1;
      const ref = await archiveFile(h.store, source, { ...r.deps, beforePublish: () => {
        stagedDirectories = readdirSync(join(h.store.stateDir, "staging"), { withFileTypes: true }).filter((entry) => entry.isDirectory()).length;
      } });
      expect(ref).toEqual(first);
      expect({ steps: r.steps, transactions: transaction.mock.calls.length, stagedDirectories }).toEqual({ steps: [], transactions: 0, stagedDirectories: 0 });
      expect(readdirSync(join(h.store.stateDir, "staging"))).toEqual([]);
    } finally { await h.dispose(); }
  });

  // C2 + C4. Mutation M2 (fsync artifacts/<id> instead of artifacts after the rename) -> the sequence names the wrong
  // directory: red. Mutation M4a (read the artifact back after a new publication) -> one read of artifacts/<id>/data: red.
  it("a new publication fsyncs the file, its staged directory and artifacts, then registers, and never reads its bytes back", async () => {
    const h = await openTestStore(); try {
      const source = join(h.root, "b.log"); await writeFile(source, "new content\n");
      const r = recorder(h.store.stateDir);
      opened.paths.length = 0;
      const ref = await archiveFile(h.store, source, r.deps);
      expect(r.normalized()).toEqual(["file", "dir:staging/<uuid>", "dir:artifacts", "register"]);
      expect(opened.paths.filter((path) => path.endsWith(`/artifacts/${ref.artifactId}/data`))).toEqual([]);
      expect(h.store.db.prepare("SELECT hash FROM artifacts WHERE id=?").get(ref.artifactId)).toEqual({ hash: ref.hash });
    } finally { await h.dispose(); }
  });

  // C3, criterion 5. Mutation M3 (trust the remembered staging/artifacts path without the leaf lstat) -> both symlinked
  // directories are written through: red.
  it("refuses a staging or artifacts directory swapped for a symlink after the first publication, and accepts a new real one", async () => {
    const h = await openTestStore(); try {
      const file = async (name: string) => { const path = join(h.root, name); await writeFile(path, `${name}\n`); return path; };
      await archiveFile(h.store, await file("first.log"));
      for (const name of ["staging", "artifacts"]) {
        const dir = join(h.store.stateDir, name), moved = `${dir}-moved`;
        await rename(dir, moved); await symlink(moved, dir);
        await expect(archiveFile(h.store, await file(`through-${name}.log`))).rejects.toThrow("control-path-symlink");
        await unlink(dir); await rename(moved, dir);
      }
      for (const name of ["staging", "artifacts"]) {
        const dir = join(h.store.stateDir, name);
        await rename(dir, `${dir}-old`); await mkdir(dir, { mode: 0o700 });
        await expect(archiveFile(h.store, await file(`replaced-${name}.log`))).resolves.toMatchObject({ artifactId: expect.stringMatching(/^sha256-/) });
      }
    } finally { await h.dispose(); }
  });

  // C5. Mutation M5 (captureTree passes no pending list, so each file registers alone) -> three fsyncs of artifacts and
  // three registrations: red. R10-B (2026-12-10): a tree capture also fsyncs every staged directory AFTER every file is
  // staged and BEFORE any directory is renamed into artifacts/ -- the safe batch. Mutation: fsync a staged dir before
  // its own data file is written, or rename before the batch fsync -> the grouped order is red.
  it("a tree capture stages every file, then fsyncs the staged directories, then registers in one transaction", async () => {
    const h = await openTestStore(); try {
      const root = join(h.root, "tree"); await mkdir(root);
      for (const name of ["one", "two", "three"]) await writeFile(join(root, name), `${name}\n`);
      const r = recorder(h.store.stateDir), missing: string[] = [];
      const entries = await captureTree(h.store, root, "", missing, r.deps);
      expect(missing).toEqual([]);
      // Group consecutive steps: all file fsyncs first, then all staged-dir fsyncs, then the artifacts root, then register.
      const grouped: string[] = [];
      for (const step of r.normalized()) if (grouped.at(-1) !== step) grouped.push(step);
      expect(grouped).toEqual(["file", "dir:staging/<uuid>", "dir:artifacts", "register"]);
      expect(r.normalized().filter((step) => step === "file")).toHaveLength(3);
      expect(r.normalized().filter((step) => step === "dir:staging/<uuid>")).toHaveLength(3);
      for (const entry of entries) expect(h.store.db.prepare("SELECT hash FROM artifacts WHERE id=?").get(entry.ref!.artifactId)).toEqual({ hash: entry.ref!.hash });
    } finally { await h.dispose(); }
  });

  // Tester #657: identical files in one tree are one publication -- one staged file, one staged-directory fsync, no
  // re-hash of the first as a duplicate. Mutation M657.5 (drop the batch's `queued` skip) -> two of each and a duplicate
  // read: red.
  it("identical files in one tree are published once and share the ref", async () => {
    const h = await openTestStore(); try {
      const root = join(h.root, "same"); await mkdir(root);
      for (const name of ["a", "b"]) await writeFile(join(root, name), "same bytes\n");
      const r = recorder(h.store.stateDir), missing: string[] = [];
      let duplicateReads = 0;
      const entries = await captureTree(h.store, root, "", missing, { ...r.deps, beforeDuplicateRead: async () => { duplicateReads++; } });
      expect(missing).toEqual([]);
      expect({ files: r.normalized().filter((step) => step === "file").length, staged: r.normalized().filter((step) => step === "dir:staging/<uuid>").length, duplicateReads })
        .toEqual({ files: 1, staged: 1, duplicateReads: 0 });
      expect(entries[0]!.ref).toEqual(entries[1]!.ref);
      expect(h.store.db.prepare("SELECT hash FROM artifacts WHERE id=?").get(entries[0]!.ref!.artifactId)).toEqual({ hash: entries[0]!.ref!.hash });
      expect(readdirSync(join(h.store.stateDir, "staging"))).toEqual([]);
    } finally { await h.dispose(); }
  });

  // C4. Mutation M4b (drop the LFS check from captureTree) -> no lfs-pointer entry: red.
  it("names an LFS pointer under 1 KiB from the copied bytes", async () => {
    const h = await openTestStore(); try {
      const root = join(h.root, "lfs"); await mkdir(root);
      await writeFile(join(root, "pointer.bin"), `version https://git-lfs.github.com/spec/v1\noid sha256:${"0".repeat(64)}\nsize 12\n`);
      await writeFile(join(root, "plain.txt"), "not a pointer\n");
      const missing: string[] = [];
      await captureTree(h.store, root, "repo/", missing);
      expect(missing).toEqual(["lfs-pointer:repo/pointer.bin"]);
    } finally { await h.dispose(); }
  });

  // C6. Mutation M6a (drop the identity comparison from the change pass) -> a same-size rewrite with its mtime restored
  // goes unreported: red. Mutation M6b (re-digest each file in the change pass) -> the source is opened twice: red.
  it("the change pass reports a rewrite by its identity, without reading the file again", async () => {
    const h = await openTestStore(); try {
      const root = join(h.root, "changing"), path = join(root, "log.txt"); await mkdir(root);
      await writeFile(path, "before\n"); await utimes(path, 1_000, 1_000);
      const missing: string[] = [];
      opened.paths.length = 0;
      await captureTree(h.store, root, "", missing, { afterCopy: async () => { await writeFile(path, "after!\n"); await utimes(path, 1_000, 1_000); } });
      expect(missing).toEqual(["changed:log.txt"]);
      expect(opened.paths.filter((opened) => opened === path)).toEqual([path]);
    } finally { await h.dispose(); }
  });
});
