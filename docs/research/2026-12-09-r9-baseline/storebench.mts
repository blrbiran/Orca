import { mkdtempSync } from "node:fs"; import { tmpdir } from "node:os"; import { join } from "node:path";
import { openControlStore } from "/Users/biran/code/skills/orca/Orca/src/control/store.ts";
import * as lock from "/Users/biran/code/skills/orca/Orca/src/service/serviceLock.ts";
const root = mkdtempSync(join(process.env.TMPDIR!, "sb-"));
const t = performance.now(); for (let i = 0; i < 10; i++) lock.machineIdentity(); const ident = (performance.now() - t) / 10;
const times: number[] = [];
for (let i = 0; i < 15; i++) { const a = performance.now(); const s = await openControlStore({ stateDir: join(root, "s" + i) }); times.push(performance.now() - a); (s as any).close?.(); }
times.sort((a, b) => a - b);
console.log(`machineIdentity ${ident.toFixed(1)} ms; fresh store open p50 ${times[7].toFixed(1)} ms min ${times[0].toFixed(1)} max ${times[14].toFixed(1)}`);
