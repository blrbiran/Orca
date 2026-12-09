// Child probe of the test dedup tool (spec 2026-12-09 §13-§14). Loaded into every node process started in a spawned
// tree through NODE_OPTIONS=--import=<this file>?d=<call dir>; the parent's wrapper created the call dir. Writes one
// record per node process and nothing to stdout or stderr. Any failure throws, so that node process fails to start: a
// broken channel is never a silent "no node" (review I3). Plain JavaScript, builtins only: children have no TS loader.
import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

const dir = new URL(import.meta.url).searchParams.get("d");
if (!dir) throw new Error("test-dedup child probe: no call dir in the --import URL");
const cut = (list) => list.slice(0, 8).map((a) => String(a).slice(0, 200));
writeFileSync(join(dir, `${process.pid}-${randomBytes(4).toString("hex")}.json`),
  JSON.stringify({ pid: process.pid, ppid: process.ppid, argv: cut(process.argv), execArgv: cut(process.execArgv), cwd: process.cwd() }),
  { flag: "wx", mode: 0o600 });
