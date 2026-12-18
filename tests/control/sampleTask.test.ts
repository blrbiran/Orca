import { expect, it } from "vitest";
import { driverHarness, git } from "./fixtures/driverHarness.js";

// The homepage sample uses the real Orca driver and Git, with the harness's synthetic ccloop port.
it("keeps a sample task on its own branch and prints the Git diff", async () => {
  const path = "hello.txt";
  const content = "Hello from Orca.\n";
  const task = await driverHarness([{ taskId: "hello", targetPaths: [path] }], {
    files: () => ({ [path]: content }),
  });
  try {
    const originalMain = git(task.repo, "rev-parse", "main");
    const runId = await task.claim();
    await task.until(task.driver(), () => task.body(runId).drive?.cleanedUp === true);

    const branch = "orca/g";
    const range = `main..${branch}`;
    expect(task.body(runId)).toMatchObject({
      state: "settled",
      drive: { landedCommit: git(task.repo, "rev-parse", branch) },
    });
    expect(git(task.repo, "rev-parse", "main")).toBe(originalMain);
    expect(git(task.repo, "diff", "--name-only", range)).toBe(path);
    expect(git(task.repo, "show", `${branch}:${path}`)).toBe(content.trimEnd());
    git(task.repo, "diff", "--check", range);
    const diff = git(task.repo, "diff", "--no-color", "--unified=0", range, "--", path);
    console.log(`Plan: add ${path}\nCheck: git diff --check ${range} (passed)\nKept branch: ${branch}\n${diff}`);
  } finally {
    await task.h.dispose();
  }
});
