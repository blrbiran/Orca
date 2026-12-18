import { createHash } from "node:crypto";

/**
 * A `--repo` project key is whatever the operator typed, and in this repository the convention is a
 * normalised remote URL: `github.com/biran/orca`. That is neither a path component nor an id --
 * joining it onto a root makes nested directories (and, for a key containing `..`, makes them
 * somewhere else entirely), and `repoId` is an `idSchema`.
 *
 * So the key is encoded once, here, for both uses. The readable part is for a person looking at a
 * directory listing; the hash is what keeps two different keys from landing in one store, which
 * sanitising alone would not: `a/b` and `a-b` sanitise to the same thing.
 */
export function controlRepoKey(projectKey: string): string {
  const readable = projectKey.replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/^[^a-zA-Z0-9]+/, "").slice(0, 60);
  const digest = createHash("sha256").update(projectKey).digest("hex").slice(0, 8);
  return readable.length > 0 ? `${readable}-${digest}` : `repo-${digest}`;
}
