// Disposable qualification of desired vs loaded release identity. No daemon or database is started.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, realpath, symlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

const [sourcePath, scratchPath] = process.argv.slice(2);
const source = await realpath(sourcePath);
const scratch = await realpath(scratchPath);
assert.match(scratch, /^\/(?:private\/)?tmp\/[a-zA-Z0-9_./-]+$/);
assert.match(process.execPath, /^\/[a-zA-Z0-9_./-]+$/);
const root = await mkdtemp(join(scratch, 'ccmem-loaded-'));
const label = 'com.ccmem.daemon';
const domain = `gui/${process.getuid()}`;
const main = 'scripts/daemon/main.mjs';
const files = [main, 'scripts/cli.mjs', 'bin/ccmem', 'hooks/hook.json', 'commands/save.md', '.claude-plugin/plugin.json', 'package.json', 'package-lock.json', 'config.default.json'];
process.env.HOME = root;
process.env.CCMEM_TEST_MODE = '1';
delete process.env.CCMEM_CONFIG_PATH;
const { cmdAdminReleaseBuild, cmdAdminReleaseUse, cmdAdminReleaseRollback } = await import(pathToFileURL(join(source, 'scripts/lib/admin/release.mjs')).href);

async function fixture(restart) {
  const data = await mkdtemp(join(root, 'arm-'));
  const plist = join(data, `${label}.plist`);
  const loaded = join(data, 'loaded.json');
  const fake = join(data, 'fake-launchctl.cjs');
  const plugin = join(data, 'plugin-link');
  const bin = join(data, 'bin-link');
  const state = join(data, 'release-state.json');
  Object.assign(process.env, { CCMEM_DATA_ROOT: data, CCMEM_LAUNCHAGENT_DIR: data,
    CCMEM_PLUGIN_LINK: plugin, CCMEM_BIN_LINK: bin, CCMEM_LAUNCHCTL_BIN: fake });

  const build = async (name, now) => {
    const repoRoot = join(data, `source-${name}`);
    for (const file of files) {
      const path = join(repoRoot, file);
      await mkdir(dirname(path), { recursive: true, mode: 0o700 });
      await writeFile(path, file.endsWith('.json') ? '{}' : `# synthetic ${name}\n`, { mode: file === 'bin/ccmem' ? 0o700 : 0o600 });
    }
    return cmdAdminReleaseBuild({ repoRoot, label: name, now });
  };
  const a = await build('a', 1900000000000);
  const b = await build('b', 1900000000001);
  const aMain = join(a.dir, main), bMain = join(b.dir, main);
  await symlink(b.dir, plugin);
  await symlink(join(b.dir, 'bin/ccmem'), bin);
  await writeFile(plist, `<plist><dict><key>Label</key><string>${label}</string><key>ProgramArguments</key><array><string>${process.execPath}</string><string>${bMain}</string></array></dict></plist>\n`, { mode: 0o600 });
  await writeFile(loaded, JSON.stringify(bMain), { mode: 0o600 });
  // This double has no child-process import and cannot forward an unrecognized command.
  await writeFile(fake, String.raw`#!${process.execPath}
const fs = require('node:fs');
const assert = require('node:assert/strict');
const [verb, domain, plist, ...extra] = process.argv.slice(2);
assert.equal(domain, ${JSON.stringify(domain)});
assert.equal(plist, ${JSON.stringify(plist)});
assert.equal(extra.length, 0);
const path = ${JSON.stringify(loaded)};
if (verb === 'bootout') {
  assert.notEqual(JSON.parse(fs.readFileSync(path, 'utf8')), null);
  fs.writeFileSync(path, 'null');
} else if (verb === 'bootstrap') {
  assert.equal(JSON.parse(fs.readFileSync(path, 'utf8')), null);
  const text = fs.readFileSync(plist, 'utf8');
  assert.ok(text.includes('<key>Label</key><string>${label}</string>'));
  const program = /<string>([^<>]*\/scripts\/daemon\/main\.mjs)<\/string>/.exec(text)?.[1];
  assert.ok([${JSON.stringify(aMain)}, ${JSON.stringify(bMain)}].includes(program));
  fs.writeFileSync(path, JSON.stringify(program));
} else throw new Error('unexpected fake supervisor verb');
`, { mode: 0o700 });

  await cmdAdminReleaseUse(a.id, { restart });
  assert.equal(JSON.parse(await readFile(state, 'utf8')).current, a.id);
  assert.ok((await readFile(plist, 'utf8')).includes(aMain));
  assert.equal(JSON.parse(await readFile(loaded, 'utf8')), restart ? aMain : bMain, 'loaded program after use');
  if (restart) {
    await cmdAdminReleaseRollback({ restart: true });
    assert.equal(existsSync(state), false);
    assert.ok((await readFile(plist, 'utf8')).includes(bMain));
    assert.equal(JSON.parse(await readFile(loaded, 'utf8')), bMain, 'loaded program after rollback');
  }
}
await fixture(false);
await fixture(true);
console.log(JSON.stringify({ desiredOnlyKeepsLoadedB: true, reloadUsesA: true, rollbackLoadsB: true, node: process.version }));
