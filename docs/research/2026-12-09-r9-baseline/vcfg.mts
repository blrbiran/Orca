import base from '/Users/biran/code/skills/orca/Orca/vitest.config.ts';
base.test.setupFiles = [...base.test.setupFiles.map(f => '/Users/biran/code/skills/orca/Orca/' + f), './docs/research/2026-12-09-r9-baseline/profSetup.mjs'];
base.test.root = '/Users/biran/code/skills/orca/Orca';
export default base;
