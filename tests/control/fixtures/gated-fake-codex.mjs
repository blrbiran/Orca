import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { setTimeout } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const [fake, wanted, gate, ...args] = process.argv.slice(2);
const schemaOption = args.indexOf('--output-schema');
if (schemaOption !== -1) {
  const wire = JSON.parse(readFileSync(args[schemaOption + 1], 'utf8'));
  const schema = wire.properties?.result ?? wire;
  const phase = schema.properties?.commandOutputs ? 'execute' : schema.properties?.approved ? 'verify' : 'plan';
  if (phase === wanted) {
    writeFileSync(`${gate}.ready`, phase, { mode: 0o600, flag: 'wx' });
    const deadline = Date.now() + 90_000;
    while (!existsSync(`${gate}.release`)) {
      if (Date.now() >= deadline) throw new Error(`paired fake ${phase} was not released`);
      await setTimeout(20);
    }
  }
}
process.argv.splice(1, process.argv.length - 1, fake, ...args);
await import(pathToFileURL(fake).href);
