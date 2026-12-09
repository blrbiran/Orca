import { Session } from 'node:inspector/promises';
import fs from 'node:fs';
import { beforeAll, afterAll } from 'vitest';
const s = new Session(); s.connect();
await s.post('Profiler.enable'); await s.post('Profiler.setSamplingInterval', { interval: 500 }); await s.post('Profiler.start');
afterAll(async () => { const { profile } = await s.post('Profiler.stop'); fs.writeFileSync(`${process.env.PROF_DIR}/w-${process.pid}-${Date.now()}.cpuprofile`, JSON.stringify(profile)); });
