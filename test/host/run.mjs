import { execFileSync } from 'node:child_process';
import { constants, cpSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const plugin = fileURLToPath(new URL('../..', import.meta.url));
const host = resolve(plugin, '../cms');
const fixture = mkdtempSync(join(tmpdir(), 'dms-host-test-'));
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';

try {
  // Copy only build and test inputs. Leave the host's active config, secrets,
  // generated output and local database outside the fixture.
  for (const name of [
    'assets-source', 'dictionary', 'docs', 'migrations', 'src', 'test', 'tools',
    'cms.features.json', 'package.json', 'tsconfig.json', 'vitest.config.mts', 'wrangler.example.toml',
    'node_modules',
  ]) {
    cpSync(join(host, name), join(fixture, name), { recursive: true, verbatimSymlinks: true, mode: constants.COPYFILE_FICLONE });
  }

  const testDir = join(fixture, 'test');
  const pluginDir = join(testDir, 'dms-fixture');
  mkdirSync(pluginDir);
  cpSync(join(plugin, 'test/host/dms-attachments.test.ts'), join(testDir, 'dms-attachments.test.ts'));
  for (const name of ['index.ts', 'manifest.json']) {
    cpSync(join(plugin, 'src', name), join(pluginDir, name));
  }
  cpSync(join(plugin, 'views'), join(pluginDir, 'views'), { recursive: true });
  const sdk = 'node_modules/@lionrockjs/worker-cms-plugin';
  mkdirSync(join(pluginDir, 'node_modules/@lionrockjs'), { recursive: true });
  cpSync(join(plugin, sdk), join(pluginDir, sdk), { recursive: true });

  const options = { cwd: fixture, stdio: 'inherit' };
  execFileSync(npm, ['run', 'build'], options);
  execFileSync(npm, ['exec', '--', 'vitest', 'run', 'test/dms-attachments.test.ts'], options);
} finally {
  rmSync(fixture, { recursive: true, force: true });
}
