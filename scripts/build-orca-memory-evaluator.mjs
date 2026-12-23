import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { extname, isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const [output, ...extra] = process.argv.slice(2);
if (!output || extra.length || !isAbsolute(output) || extname(output) !== ".mjs") {
  console.error("usage: node scripts/build-orca-memory-evaluator.mjs <absolute-new-output.mjs>");
  process.exitCode = 1;
} else {
  const { outputFiles: [module] } = await build({
    absWorkingDir: fileURLToPath(new URL("../", import.meta.url)),
    entryPoints: ["src/memory/evalWorker.ts"],
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    write: false,
  });
  // A digest of the actual emitted code identifies it even with dirty sources or unavailable Git metadata.
  const revision = `sha256:${createHash("sha256").update(module.contents).digest("hex")}`;
  const identity = `const ORCA_MEMORY_EVALUATOR_REVISION = ${JSON.stringify(revision)};\n`;
  writeFileSync(output, Buffer.concat([Buffer.from(identity), module.contents]), { flag: "wx", mode: 0o600 });
}
