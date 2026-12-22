import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import { beforeEach, describe, expect, it } from 'vitest';

import { bumpVersion, releaseCommand } from '../../src/commands/release.js';
import type { UpdateStepRunner } from '../../src/commands/update.js';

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
  await writeFile(
    path.join(root, 'package-lock.json'),
    JSON.stringify(
      {
        name: 'dw-toolbox',
        version,
        lockfileVersion: 3,
        packages: { '': { name: 'dw-toolbox', version } },
      },
      null,
      2,
    ) + '\n',
    'utf8',
  );
}

interface Fixture {
  base: string;
  remote: string;
  seed: string;
  clone: string;
  cliLink: string;
}

let fixture: Fixture;
let output: string;
let errors: string;
let steps: string[];
let promptCalls: string[];
let failCheck: boolean;

/** Step runner: git runs for real against the fixture; npm check stubbed. */
const stepRunner: UpdateStepRunner = async (command, args, cwd) => {
  steps.push([command, ...args].join(' '));
  if (command === 'git') {
    await execFileAsync('git', [...args], { cwd, env: gitEnv, encoding: 'utf8' });
    return { code: 0 };
  }
  if (command === 'npm' && failCheck) return { code: 1 };
  return { code: 0 };
};

function runRelease(
  args: string[],
  overrides: { isTTY?: boolean; answer?: string; cliPath?: string } = {},
): Promise<number> {
  return releaseCommand(args, {
    cliPath: overrides.cliPath ?? fixture.cliLink,
    env: gitEnv,
    runStep: stepRunner,
    isTTY: overrides.isTTY ?? true,
    prompt: async (question) => {
      promptCalls.push(question);
      return overrides.answer ?? '';
    },
    write: (text) => {
      output += text;
    },
    writeError: (text) => {
      errors += text;
    },
  });
}

async function packageVersion(root: string): Promise<string> {
  const pkg = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8')) as {
    version: string;
  };
  return pkg.version;
}

/** Push a new commit to the bare remote so the clone falls behind. */
async function advanceRemote(): Promise<void> {
  await writeFile(path.join(fixture.seed, 'remote-file.txt'), 'from the remote\n', 'utf8');
  await git(fixture.seed, 'add', '-A');
  await git(fixture.seed, 'commit', '-m', 'remote work');
  await git(fixture.seed, 'push', 'origin', 'main');
}

beforeEach(async () => {
  output = '';
  errors = '';
  steps = [];
  promptCalls = [];
  failCheck = false;
  const base = await mkdtemp(path.join(os.tmpdir(), 'dw-release-'));
  const remote = path.join(base, 'remote.git');
  const seed = path.join(base, 'seed');
  const clone = path.join(base, 'clone');
  await execFileAsync('git', ['init', '--bare', '-b', 'main', remote], { env: gitEnv });
  await execFileAsync('git', ['clone', remote, seed], { env: gitEnv });
  await git(seed, 'checkout', '-b', 'main');
  await writePackage(seed, '1.2.3');
  await mkdir(path.join(seed, 'dist'), { recursive: true });
  await writeFile(path.join(seed, 'dist', 'cli.js'), '// fixture cli\n', 'utf8');
  await writeFile(path.join(seed, 'file.txt'), 'original\n', 'utf8');
  await git(seed, 'add', '-A');
  await git(seed, 'commit', '-m', 'initial');
  await git(seed, 'push', '-u', 'origin', 'main');
  await execFileAsync('git', ['clone', remote, clone], { env: gitEnv });
  const bin = path.join(base, 'bin');
  await mkdir(bin, { recursive: true });
  const cliLink = path.join(bin, 'dw');
  await symlink(path.join(clone, 'dist', 'cli.js'), cliLink);
  fixture = { base, remote, seed, clone, cliLink };
}, 60_000);

describe('dw release bump math', () => {
  it('patch/minor/major from a plain X.Y.Z; anything else throws', () => {
    expect(bumpVersion('1.2.3', 'patch')).toBe('1.2.4');
    expect(bumpVersion('1.2.3', 'minor')).toBe('1.3.0');
    expect(bumpVersion('1.2.3', 'major')).toBe('2.0.0');
    expect(bumpVersion('0.0.9', 'patch')).toBe('0.0.10');
    expect(() => bumpVersion('1.2', 'patch')).toThrow('not a plain X.Y.Z');
    expect(() => bumpVersion('1.2.3-beta.1', 'patch')).toThrow('not a plain X.Y.Z');
  });
});

describe('dw release (fixture repos, local bare remote)', { timeout: 60_000 }, () => {
  it('dry-run is the default: prints the plan and changes nothing', async () => {
    const before = await git(fixture.clone, 'rev-parse', 'HEAD');

    expect(await runRelease([])).toBe(0);

    expect(output).toContain('dw release plan (patch): dw-toolbox 1.2.3 -> 1.2.4, tag v1.2.4');
    expect(output).toContain('npm run check');
    expect(output).toContain('git commit -m "Release v1.2.4"');
    expect(output).toContain('git tag -a v1.2.4');
    expect(output).toContain('git push origin main v1.2.4');
    expect(output).toContain('blockers: none found');
    expect(output).toContain('Dry run — nothing was changed.');
    expect(steps).toEqual([]);
    expect(promptCalls).toEqual([]);
    expect(await git(fixture.clone, 'rev-parse', 'HEAD')).toBe(before);
    expect(await git(fixture.clone, 'status', '--porcelain')).toBe('');
    expect(await git(fixture.clone, 'tag', '--list')).toBe('');
    expect(await packageVersion(fixture.clone)).toBe('1.2.3');
    expect(errors).toBe('');
  });

  it('dry-run minor/major plans; a dirty tree is a listed blocker, still exit 0', async () => {
    expect(await runRelease(['minor'])).toBe(0);
    expect(output).toContain('1.2.3 -> 1.3.0, tag v1.3.0');
    output = '';
    expect(await runRelease(['major', '--dry-run'])).toBe(0);
    expect(output).toContain('1.2.3 -> 2.0.0, tag v2.0.0');

    await writeFile(path.join(fixture.clone, 'file.txt'), 'local edit\n', 'utf8');
    output = '';
    expect(await runRelease([])).toBe(0);
    expect(output).toContain('blockers (a real --yes release would refuse)');
    expect(output).toContain('worktree is dirty');
    expect(steps).toEqual([]);
    expect(await packageVersion(fixture.clone)).toBe('1.2.3');
  });

  it('--yes without a terminal refuses before anything runs', async () => {
    expect(await runRelease(['--yes'], { isTTY: false, answer: '1.2.4' })).toBe(1);
    expect(errors).toContain('--yes needs a terminal');
    expect(steps).toEqual([]);
    expect(promptCalls).toEqual([]);
    expect(await packageVersion(fixture.clone)).toBe('1.2.3');
  });

  it('--yes refuses a dirty worktree, a detached HEAD, and an existing tag', async () => {
    await writeFile(path.join(fixture.clone, 'untracked.txt'), 'mine\n', 'utf8');
    expect(await runRelease(['--yes'], { answer: '1.2.4' })).toBe(1);
    expect(errors).toContain('worktree is dirty');
    expect(promptCalls).toEqual([]);
    expect(steps).toEqual([]);

    await git(fixture.clone, 'checkout', '--detach', 'HEAD');
    errors = '';
    expect(await runRelease(['--yes'], { answer: '1.2.4' })).toBe(1);
    expect(errors).toContain('HEAD is detached');
    await git(fixture.clone, 'checkout', 'main');
    await git(fixture.clone, 'clean', '-fd');

    await git(fixture.clone, 'tag', 'v1.2.4');
    errors = '';
    expect(await runRelease(['--yes'], { answer: '1.2.4' })).toBe(1);
    expect(errors).toContain('tag v1.2.4 already exists');
    expect(promptCalls).toEqual([]);
    expect(await packageVersion(fixture.clone)).toBe('1.2.3');
  });

  it('--yes refuses behind and diverged upstreams after fetching', async () => {
    await advanceRemote();
    expect(await runRelease(['--yes'], { answer: '1.2.4' })).toBe(1);
    expect(errors).toContain('behind origin/main');
    expect(steps).toEqual(['git fetch']);
    expect(promptCalls).toEqual([]);

    await writeFile(path.join(fixture.clone, 'local.txt'), 'local work\n', 'utf8');
    await git(fixture.clone, 'add', '-A');
    await git(fixture.clone, 'commit', '-m', 'local work');
    errors = '';
    steps = [];
    expect(await runRelease(['--yes'], { answer: '1.2.4' })).toBe(1);
    expect(errors).toContain('diverged from origin/main');
    expect(await packageVersion(fixture.clone)).toBe('1.2.3');
    expect(await git(fixture.clone, 'tag', '--list')).toBe('');
  });

  it('a wrong typed confirmation aborts with nothing changed', async () => {
    expect(await runRelease(['--yes'], { answer: 'yes' })).toBe(1);
    expect(errors).toContain('confirmation did not match');
    expect(promptCalls).toHaveLength(1);
    expect(promptCalls[0]).toContain('Type 1.2.4');
    expect(await packageVersion(fixture.clone)).toBe('1.2.3');
    expect(await git(fixture.clone, 'status', '--porcelain')).toBe('');
    expect(await git(fixture.clone, 'tag', '--list')).toBe('');
  });

  it('full release: bump, check, commit, annotated tag, push branch + tag', async () => {
    expect(await runRelease(['--yes'], { answer: '1.2.4' })).toBe(0);

    expect(steps).toEqual([
      'git fetch',
      'npm run check',
      'git add package.json package-lock.json',
      'git commit -m Release v1.2.4',
      'git tag -a v1.2.4 -m Release v1.2.4',
      'git push origin main v1.2.4',
    ]);
    expect(output).toContain('Released dw-toolbox 1.2.3 -> 1.2.4');
    expect(errors).toBe('');

    // Local: versions bumped everywhere, clean tree, annotated tag.
    expect(await packageVersion(fixture.clone)).toBe('1.2.4');
    const lock = JSON.parse(
      await readFile(path.join(fixture.clone, 'package-lock.json'), 'utf8'),
    ) as { version: string; packages: Record<string, { version: string }> };
    expect(lock.version).toBe('1.2.4');
    expect(lock.packages['']!.version).toBe('1.2.4');
    expect(await git(fixture.clone, 'status', '--porcelain')).toBe('');
    expect(await git(fixture.clone, 'log', '-1', '--format=%s')).toBe('Release v1.2.4');
    expect(await git(fixture.clone, 'cat-file', '-t', 'refs/tags/v1.2.4')).toBe('tag');

    // Remote: branch and tag both landed on the release commit.
    const head = await git(fixture.clone, 'rev-parse', 'HEAD');
    expect(await git(fixture.remote, 'rev-parse', 'refs/heads/main')).toBe(head);
    expect(await git(fixture.remote, 'rev-parse', 'refs/tags/v1.2.4^{commit}')).toBe(head);
  });

  it('check failure mid-way reports state and exact recovery, no commit/tag/push', async () => {
    failCheck = true;
    const before = await git(fixture.clone, 'rev-parse', 'HEAD');

    expect(await runRelease(['minor', '--yes'], { answer: 'RELEASE' })).toBe(1);

    expect(errors).toContain('npm run check failed');
    expect(errors).toContain('version bumped to 1.3.0');
    expect(errors).toContain('git add package.json package-lock.json');
    expect(errors).toContain('git commit -m "Release v1.3.0"');
    expect(errors).toContain('git tag -a v1.3.0 -m Release v1.3.0');
    expect(errors).toContain('git push origin main v1.3.0');
    expect(errors).toContain('git checkout -- package.json package-lock.json');
    expect(errors).toContain('never forces');
    expect(await git(fixture.clone, 'rev-parse', 'HEAD')).toBe(before);
    expect(await git(fixture.clone, 'tag', '--list')).toBe('');
    expect(await packageVersion(fixture.clone)).toBe('1.3.0');
    expect(await git(fixture.remote, 'rev-parse', 'refs/heads/main')).toBe(before);
  });

  it('help exits 0; unknown/conflicting arguments exit 2', async () => {
    expect(await runRelease(['--help'])).toBe(0);
    expect(output).toContain('Usage: dw release [patch|minor|major] [--yes]');
    expect(output).toContain('Dry-run is the DEFAULT');
    expect(await runRelease(['huge'])).toBe(2);
    expect(await runRelease(['patch', 'minor'])).toBe(2);
    expect(await runRelease(['--yes', '--dry-run'])).toBe(2);
    expect(errors).toContain('Unknown release argument');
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

    expect(await runRelease([], { cliPath: path.join(other, 'dist', 'cli.js') })).toBe(1);
    expect(errors).toContain('dw release:');
    expect(errors).toContain('is not a dw-toolbox source checkout');
    expect(errors).not.toContain('dw release: dw release:');
  });
});
