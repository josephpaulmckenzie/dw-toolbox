import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, stat, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import { beforeEach, describe, expect, it } from 'vitest';

import { updateCommand, type UpdateStepRunner } from '../../src/commands/update.js';

const execFileAsync = promisify(execFile);

const gitEnv: NodeJS.ProcessEnv = {
  ...process.env,
  GIT_AUTHOR_NAME: 'DW Test',
  GIT_AUTHOR_EMAIL: 'dw-test@example.invalid',
  GIT_COMMITTER_NAME: 'DW Test',
  GIT_COMMITTER_EMAIL: 'dw-test@example.invalid',
  GIT_CONFIG_NOSYSTEM: '1',
};

async function git(cwd: string, ...args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', args, { cwd, env: gitEnv, encoding: 'utf8' });
  return stdout.trim();
}

async function writePackage(root: string, version: string): Promise<void> {
  await writeFile(
    path.join(root, 'package.json'),
    JSON.stringify({ name: 'dw-toolbox', version }, null, 2) + '\n',
    'utf8',
  );
}

interface Fixture {
  base: string;
  seed: string;
  clone: string;
  cliLink: string;
}

let fixture: Fixture;
let output: string;
let errors: string;
let steps: string[];

/** Step runner: git runs for real against the fixture; npm/test-self stubbed. */
const stepRunner: UpdateStepRunner = async (command, args, cwd) => {
  const label = command === process.execPath ? 'dw test self' : [command, ...args].join(' ');
  steps.push(label);
  if (command === 'git') {
    await execFileAsync('git', [...args], { cwd, env: gitEnv, encoding: 'utf8' });
  }
  return { code: 0 };
};

function runUpdate(args: string[], cliPath: string = fixture.cliLink): Promise<number> {
  return updateCommand(args, {
    cliPath,
    env: gitEnv,
    runStep: stepRunner,
    write: (text) => {
      output += text;
    },
    writeError: (text) => {
      errors += text;
    },
  });
}

/** Push a new commit (version bump + new file) to the bare remote. */
async function advanceRemote(version: string): Promise<string> {
  await writePackage(fixture.seed, version);
  await writeFile(path.join(fixture.seed, 'new-file.txt'), 'from the update\n', 'utf8');
  await git(fixture.seed, 'add', '-A');
  await git(fixture.seed, 'commit', '-m', `release ${version}`);
  await git(fixture.seed, 'push', 'origin', 'main');
  return git(fixture.seed, 'rev-parse', '--short', 'HEAD');
}

beforeEach(async () => {
  output = '';
  errors = '';
  steps = [];
  const base = await mkdtemp(path.join(os.tmpdir(), 'dw-update-'));
  const remote = path.join(base, 'remote.git');
  const seed = path.join(base, 'seed');
  const clone = path.join(base, 'clone');
  await execFileAsync('git', ['init', '--bare', '-b', 'main', remote], { env: gitEnv });
  await execFileAsync('git', ['clone', remote, seed], { env: gitEnv });
  await git(seed, 'checkout', '-b', 'main');
  await writePackage(seed, '1.0.0');
  await mkdir(path.join(seed, 'dist'), { recursive: true });
  await writeFile(path.join(seed, 'dist', 'cli.js'), '// fixture cli\n', 'utf8');
  await writeFile(path.join(seed, 'file.txt'), 'original\n', 'utf8');
  await git(seed, 'add', '-A');
  await git(seed, 'commit', '-m', 'initial');
  await git(seed, 'push', '-u', 'origin', 'main');
  await execFileAsync('git', ['clone', remote, clone], { env: gitEnv });
  // dw on PATH is a symlink into the checkout, like ~/bin/dw.
  const bin = path.join(base, 'bin');
  await mkdir(bin, { recursive: true });
  const cliLink = path.join(bin, 'dw');
  await symlink(path.join(clone, 'dist', 'cli.js'), cliLink);
  fixture = { base, seed, clone, cliLink };
}, 60_000);

describe('dw update (fixture repos, local bare remote)', { timeout: 60_000 }, () => {
  it('pulls a new commit via the symlinked CLI, then installs, builds, self-tests', async () => {
    const before = await git(fixture.clone, 'rev-parse', '--short', 'HEAD');
    const after = await advanceRemote('1.0.1');

    expect(await runUpdate([])).toBe(0);

    expect(await git(fixture.clone, 'rev-parse', '--short', 'HEAD')).toBe(after);
    expect(await readFile(path.join(fixture.clone, 'new-file.txt'), 'utf8')).toContain(
      'from the update',
    );
    expect(output).toContain(`dw-toolbox 1.0.0 (${before})`);
    expect(output).toContain(`Updated dw-toolbox 1.0.0 (${before}) -> 1.0.1 (${after})`);
    expect(steps).toEqual([
      'git fetch',
      'git pull --rebase',
      'npm ci --ignore-scripts',
      'npm run build',
      'dw test self',
    ]);
    expect(errors).toBe('');
  });

  it('refuses a dirty worktree with the count, exit 1, and changes nothing', async () => {
    await advanceRemote('1.0.1');
    const before = await git(fixture.clone, 'rev-parse', 'HEAD');
    await writeFile(path.join(fixture.clone, 'file.txt'), 'local edit\n', 'utf8');
    await writeFile(path.join(fixture.clone, 'untracked.txt'), 'mine\n', 'utf8');

    expect(await runUpdate([])).toBe(1);

    expect(errors).toContain('refusing to update a dirty worktree — 2 changed/untracked');
    expect(errors).toContain('never stashes, forces, or commits');
    expect(await git(fixture.clone, 'rev-parse', 'HEAD')).toBe(before);
    expect(steps).toEqual([]);
    await expect(stat(path.join(fixture.clone, 'new-file.txt'))).rejects.toThrow();
  });

  it('--check fetches and reports behind/ahead without changing the tree', async () => {
    await advanceRemote('1.0.1');
    const before = await git(fixture.clone, 'rev-parse', 'HEAD');

    expect(await runUpdate(['--check'])).toBe(0);

    expect(output).toContain('Update available: 1 commit(s) behind origin/main');
    expect(output).toContain('Check only — nothing was changed.');
    expect(await git(fixture.clone, 'rev-parse', 'HEAD')).toBe(before);
    expect(steps).toEqual(['git fetch']);
    await expect(stat(path.join(fixture.clone, 'new-file.txt'))).rejects.toThrow();
  });

  it('reports already current and skips install/build/self-test', async () => {
    expect(await runUpdate([])).toBe(0);
    expect(output).toContain('Already current: dw-toolbox 1.0.0');
    expect(steps).toEqual(['git fetch']);

    output = '';
    steps = [];
    expect(await runUpdate(['--check'])).toBe(0);
    expect(output).toContain('Already current: main matches origin/main.');
    expect(steps).toEqual(['git fetch']);
  });

  it('errors clearly when the CLI is not in a git checkout', async () => {
    const packaged = path.join(fixture.base, 'packaged');
    await mkdir(path.join(packaged, 'dist'), { recursive: true });
    await writePackage(packaged, '1.0.0');
    await writeFile(path.join(packaged, 'dist', 'cli.js'), '// packaged\n', 'utf8');

    expect(await runUpdate([], path.join(packaged, 'dist', 'cli.js'))).toBe(1);
    expect(errors).toContain('is not a git checkout');
    expect(errors).toContain('packaged install cannot update itself');
    expect(steps).toEqual([]);
  });

  it('errors clearly when package.json is not dw-toolbox', async () => {
    const other = path.join(fixture.base, 'other');
    await mkdir(path.join(other, 'dist'), { recursive: true });
    await writeFile(
      path.join(other, 'package.json'),
      JSON.stringify({ name: 'someone-else', version: '9.9.9' }) + '\n',
      'utf8',
    );
    await writeFile(path.join(other, 'dist', 'cli.js'), '// other\n', 'utf8');

    expect(await runUpdate([], path.join(other, 'dist', 'cli.js'))).toBe(1);
    expect(errors).toContain('is not a dw-toolbox source checkout');
    expect(errors).toContain('"someone-else"');
  });

  it('help exits 0; unknown arguments exit 2', async () => {
    expect(await runUpdate(['--help'])).toBe(0);
    expect(output).toContain('Usage: dw update [--check]');
    expect(await runUpdate(['--force'])).toBe(2);
    expect(errors).toContain('Unknown update argument');
  });
});
