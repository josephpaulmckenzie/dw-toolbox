import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { syncProject, SyncError } from '../../src/core/sync.js';
import type { ProcessRunner } from '../../src/core/process.js';

const temporaryDirectories: string[] = [];
const originalPath = process.env.PATH;

async function fixture(): Promise<{ project: string; bin: string }> {
  const root = await mkdtemp(path.join(tmpdir(), 'cv-sync-test-'));
  temporaryDirectories.push(root);
  const project = path.join(root, 'project');
  const remote = path.join(root, 'remote.git');
  const bin = path.join(root, 'bin');
  await mkdir(project);
  await mkdir(bin);
  execFileSync('git', ['init', '--bare', remote]);
  execFileSync('git', ['init', '-b', 'main', project]);
  execFileSync('git', ['-C', project, 'config', 'user.name', 'DW Tests']);
  execFileSync('git', ['-C', project, 'config', 'user.email', 'dw-tests@example.invalid']);
  await writeFile(path.join(project, 'README.md'), 'fixture\\n');
  execFileSync('git', ['-C', project, 'add', 'README.md']);
  execFileSync('git', ['-C', project, 'commit', '-m', 'fixture']);
  execFileSync('git', ['-C', project, 'remote', 'add', 'origin', remote]);
  execFileSync('git', ['-C', project, 'push', '-u', 'origin', 'main']);
  await writeFile(path.join(bin, 'cc-update'), '#!/bin/sh\\nexit 0\\n', { mode: 0o755 });
  execFileSync('git', ['-C', project, 'update-ref', 'refs/remotes/origin/main', 'HEAD']);
  const gitExecutable = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();
  await symlink(gitExecutable, path.join(bin, 'git'));
  process.env.PATH = bin;
  return { project, bin };
}

afterEach(async () => {
  process.env.PATH = originalPath;
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

function successfulRunner(calls: string[][]): ProcessRunner {
  return async (command, args) => {
    calls.push([command, ...args]);
    return { code: 0 };
  };
}

// Each test builds a real git fixture (init/commit/push); give the
// subprocess work headroom on loaded machines.
describe('syncProject', { timeout: 30_000 }, () => {
  it('runs fetch, rebase, cc-update, and push in order', async () => {
    const { project } = await fixture();
    const calls: string[][] = [];
    await syncProject({ projectPath: project, runner: successfulRunner(calls) });
    expect(calls).toEqual([
      ['git', 'fetch', 'origin'],
      ['git', 'rebase', 'origin/main'],
      ['cc-update'],
      ['git', 'push'],
    ]);
  });

  it('stops immediately when fetch fails and preserves its exit code', async () => {
    const { project } = await fixture();
    const calls: string[][] = [];
    const runner: ProcessRunner = async (command, args) => {
      calls.push([command, ...args]);
      return { code: command === 'git' && args[0] === 'fetch' ? 23 : 0 };
    };
    await expect(syncProject({ projectPath: project, runner })).rejects.toMatchObject({
      exitCode: 23,
      message: 'git fetch origin failed; stopping.',
    });
    expect(calls).toEqual([['git', 'fetch', 'origin']]);
  });

  it('does not push after a rebase failure', async () => {
    const { project } = await fixture();
    const calls: string[][] = [];
    const runner: ProcessRunner = async (command, args) => {
      calls.push([command, ...args]);
      return { code: command === 'git' && args[0] === 'rebase' ? 1 : 0 };
    };
    await expect(syncProject({ projectPath: project, runner })).rejects.toBeInstanceOf(SyncError);
    expect(calls.map((call) => call[0])).toEqual(['git', 'git']);
  });

  it('does not push when cc-update fails', async () => {
    const { project } = await fixture();
    const calls: string[][] = [];
    const runner: ProcessRunner = async (command, args) => {
      calls.push([command, ...args]);
      return { code: command === 'cc-update' ? 9 : 0 };
    };
    await expect(syncProject({ projectPath: project, runner })).rejects.toMatchObject({
      exitCode: 9,
    });
    expect(calls.map((call) => call[0])).toEqual(['git', 'git', 'cc-update']);
  });

  it('rejects dirty working trees before running commands', async () => {
    const { project } = await fixture();
    await writeFile(path.join(project, 'untracked.txt'), 'do not touch');
    const runner = vi.fn<ProcessRunner>();
    await expect(syncProject({ projectPath: project, runner })).rejects.toMatchObject({
      exitCode: 2,
    });
    expect(runner).not.toHaveBeenCalled();
  });

  it('rejects a missing project path', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'cv-sync-missing-'));
    temporaryDirectories.push(root);
    const runner = vi.fn<ProcessRunner>();
    await expect(
      syncProject({ projectPath: path.join(root, 'missing'), runner }),
    ).rejects.toMatchObject({ exitCode: 2 });
    expect(runner).not.toHaveBeenCalled();
  });

  it('does not push after a push failure and preserves the exit code', async () => {
    const { project } = await fixture();
    const calls: string[][] = [];
    const runner: ProcessRunner = async (command, args) => {
      calls.push([command, ...args]);
      return { code: command === 'git' && args[0] === 'push' ? 17 : 0 };
    };
    await expect(syncProject({ projectPath: project, runner })).rejects.toMatchObject({
      exitCode: 17,
    });
    expect(calls.map((call) => call[0])).toEqual(['git', 'git', 'cc-update', 'git']);
  });

  it('rejects detached HEAD before running commands', async () => {
    const { project } = await fixture();
    execFileSync('git', ['-C', project, 'checkout', '--detach', 'HEAD']);
    const runner = vi.fn<ProcessRunner>();
    await expect(syncProject({ projectPath: project, runner })).rejects.toMatchObject({
      exitCode: 2,
      message: 'Detached HEAD detected; refusing to sync.',
    });
    expect(runner).not.toHaveBeenCalled();
  });

  it('rejects a repository without origin', async () => {
    const { project } = await fixture();
    execFileSync('git', ['-C', project, 'remote', 'remove', 'origin']);
    const runner = vi.fn<ProcessRunner>();
    await expect(syncProject({ projectPath: project, runner })).rejects.toMatchObject({
      exitCode: 2,
      message: "Git remote 'origin' is not configured.",
    });
    expect(runner).not.toHaveBeenCalled();
  });

  it('rejects an in-progress merge before running commands', async () => {
    const { project } = await fixture();
    await writeFile(path.join(project, '.git', 'MERGE_HEAD'), 'fixture\\n');
    const runner = vi.fn<ProcessRunner>();
    await expect(syncProject({ projectPath: project, runner })).rejects.toMatchObject({
      exitCode: 2,
      message: 'Git operation already in progress (MERGE_HEAD); resolve it manually first.',
    });
    expect(runner).not.toHaveBeenCalled();
  });
});
