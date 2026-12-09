// R8-2 oracle 2: each moved range at the merge-base, compared with driverCore.ts (an added leading `export` ignored).
const { execFileSync } = require("child_process");
const fs = require("fs");
const [base, rangesPath] = process.argv.slice(2);
const core = fs.readFileSync("src/control/driverCore.ts", "utf8");
const strip = (t) => t.replace(/^export (?=interface |type |class |function |async function |const )/gm, "");
const coreStripped = strip(core);
let bad = 0;
for (const [f, a, b] of require(rangesPath)) {
  const old = execFileSync("/usr/bin/git", ["show", `${base}:${f}`], { encoding: "utf8" }).split("\n").slice(a - 1, b).join("\n");
  const exact = core.includes(old);
  const ok = exact || coreStripped.includes(strip(old));
  if (!ok) bad++;
  console.log(`${ok ? "same" : "DIFF"} ${f}:${a}-${b} ${Buffer.byteLength(old)} bytes${exact ? "" : " (added export)"}`);
}
console.log(bad === 0 ? "all moved ranges byte-identical" : `${bad} ranges differ`);
process.exit(bad === 0 ? 0 : 1);
