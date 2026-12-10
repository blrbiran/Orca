from pathlib import Path
import sys

root = Path(sys.argv[1]).resolve()
assert (root / '.git').is_dir()
assert root.name == 'evidence-clone'
folder = root / 'src/control'

with (folder / 'evidenceQualification.ts').open('x') as f:
    f.write('''import { AsyncLocalStorage } from "node:async_hooks";
import { appendFileSync } from "node:fs";
import { canonicalBytes } from "./canonicalJson.js";

type Reading = { sameScope: boolean; stdoutBytes: number; ok: boolean };
const observing = new AsyncLocalStorage<{ input: unknown; manifestRef: unknown; reads: Reading[] }>();

export async function bracket(kind: string, input: unknown, manifestRef: unknown, refs: readonly unknown[], work: () => Promise<void>) {
  const reads: Reading[] = [];
  const started = performance.now();
  let completed = false;
  try {
    await observing.run({ input, manifestRef, reads }, work);
    completed = true;
  } finally {
    appendFileSync(process.env.ORCA_EVIDENCE_QUALIFICATION!, JSON.stringify({ kind, requested: refs.length,
      unique: new Set(refs.map((ref) => canonicalBytes(ref).toString('utf8'))).size, completed,
      reads, ms: performance.now() - started }) + "\\n", { mode: 0o600 });
  }
}

export function peerRead(method: string, payload: unknown, stdout: string, ok: boolean) {
  if (method !== "read-evidence" && method !== "read-task-result-evidence") return;
  const reading = observing.getStore();
  const request = payload as { input: unknown; manifestRef?: unknown };
  const row = { stdoutBytes: Buffer.byteLength(stdout), ok };
  if (reading === undefined) {
    appendFileSync(process.env.ORCA_EVIDENCE_QUALIFICATION!, JSON.stringify({ kind: "unbracketed", method, ...row }) + "\\n", { mode: 0o600 });
    return;
  }
  const sameScope = canonicalBytes(request.input).equals(canonicalBytes(reading.input)) &&
    canonicalBytes(request.manifestRef ?? null).equals(canonicalBytes(reading.manifestRef));
  reading.reads.push({ sameScope, ...row });
}
''')

def replace(source, before, after):
    assert source.count(before) == 1, before
    return source.replace(before, after, 1)

def instrument(file, imports, rewrites):
    path = folder / file
    source = path.read_text()
    for before, after in rewrites:
        source = replace(source, before, after)
    path.write_text(f'import {{ {imports} }} from "./evidenceQualification.js";\n' + source)

begin_loop = '  for (const ref of refs) {\n    const bytes = await port.readEvidence(ref);'
end_loop = '    await writeArtifact(store, ref.artifactId, bytes, archiveAdmission(deps));\n  }\n  for (const event of report.events)'
instrument('executionDriver.ts', 'bracket', [
    ('  const report = await port.collect(readStartEnvelope(store, run), run.highWater);',
     '  const qualificationInput = readStartEnvelope(store, run);\n  const report = await port.collect(qualificationInput, run.highWater);'),
    (begin_loop, '  await bracket("collectInto", qualificationInput, null, refs, async () => {\n' + begin_loop),
    (end_loop, end_loop.replace('\n  for', '\n  });\n  for')),
])
instrument('taskResultCollector.ts', 'bracket', [
    ('                    for (const ref of taskResultManifestRefs(manifest)) {',
     '                    const refs = taskResultManifestRefs(manifest);\n                    await bracket("manifest-members", owner.input, observation.ref, refs, async () => {\n                    for (const ref of refs) {'),
    ('                    observations.push({ manifestRef: observation.ref, manifest, ...verification });',
     '                    });\n                    observations.push({ manifestRef: observation.ref, manifest, ...verification });'),
])
line = 'const child=execFile(binary,["control",method,"--agents",table],{encoding:"utf8",maxBuffer:MAX_OUTPUT,timeout:timeoutMs,env},(error,stdout,stderr)=>{'
instrument('ccloopPort.ts', 'peerRead', [(line, line + '\n    peerRead(method,payload,stdout,error===null);')])
