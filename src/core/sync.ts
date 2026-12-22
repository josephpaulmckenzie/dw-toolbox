/**
 * Guarded Git synchronization workflow. Validates repository state before fetching, rebasing, updating, and pushing.
 */
import { access, lstat } from 'node:fs/promises';
import { constants } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import { runProcess, type ProcessRunner } from './process.js';

const execFileAsync = promisify(execFile);

/** Inputs for the guarded Git synchronization workflow. */
export interface SyncOptions {
  readonly projectPath?: string;
  readonly cwd?: string;
  readonly runner?: ProcessRunner;
}

/** Sync failure retaining a CLI-compatible exit code. */
export class SyncError extends Error {
  constructor(
    message: string,
    readonly exitCode: number,
  ) {
    super(message);
    this.name = 'SyncError';
  }
}

async function exists(filePath: string): Promise<boolean> {
  try {
    await lstat(filePath);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

async function requireExecutable(command: string): Promise<void> {
  const searchPath = process.env.PATH ?? '';
  for (const directory of searchPath.split(path.delimiter)) {
    if (!directory) continue;
    try {
      await access(path.join(directory, command), constants.X_OK);
      return;
    } catch {
      // Continue searching PATH.
    }
  }
  throw new SyncError(`Required executable not found on PATH: ${command}`, 127);
}

async function gitOutput(
  args: readonly string[],
  cwd: string,
): Promise<{ readonly code: number; readonly stdout: string }> {
  try {
    const result = await execFileAsync('git', [...args], {
      cwd,
      encoding: 'utf8',
      maxBuffer: 1024 * 1024,
      env: process.env,
    });
    return { code: 0, stdout: result.stdout };
  } catch (error) {
    const failure = error as { code?: number | string; stdout?: string };
    return {
      code: typeof failure.code === 'number' ? failure.code : 1,
      stdout: failure.stdout ?? '',
    };
  }
}

async function runChecked(
  runner: ProcessRunner,
  command: string,
  args: readonly string[],
  cwd: string,
  failureMessage: string,
): Promise<void> {
  try {
    const result = await runner(command, args, cwd);
    if (result.code !== 0) throw new SyncError(failureMessage, result.code);
  } catch (error) {
    if (error instanceof SyncError) throw error;
    throw new SyncError(error instanceof Error ? error.message : `Unable to start ${command}`, 127);
  }
}

/**
 * Runs the guarded fetch, rebase, update, and push sequence for a clean worktree.
 * A failed rebase is left intact for manual resolution; force-push is never used.
 */
export async function syncProject(options: SyncOptions = {}): Promise<void> {
  const projectPath = path.resolve(options.cwd ?? process.cwd(), options.projectPath ?? '.');
  const runner = options.runner ?? runProcess;

  if (!(await exists(projectPath))) {
    throw new SyncError(`Project directory does not exist: ${projectPath}`, 2);
  }
  if (!(await exists(path.join(projectPath, '.git')))) {
    throw new SyncError(`Not a Git repository: ${projectPath}`, 2);
  }

  await requireExecutable('git');
  await requireExecutable('cc-update');

  const insideWorkTree = await gitOutput(['rev-parse', '--is-inside-work-tree'], projectPath);
  if (insideWorkTree.code !== 0 || insideWorkTree.stdout.trim() !== 'true') {
    throw new SyncError('The selected directory is not inside a Git work tree.', 2);
  }

  const branch = await gitOutput(['symbolic-ref', '--quiet', '--short', 'HEAD'], projectPath);
  if (branch.code !== 0 || !branch.stdout.trim()) {
    throw new SyncError('Detached HEAD detected; refusing to sync.', 2);
  }

  const status = await gitOutput(
    ['status', '--porcelain=v1', '--untracked-files=all'],
    projectPath,
  );
  if (status.code !== 0) {
    throw new SyncError('Unable to inspect Git working-tree status.', status.code);
  }
  if (status.stdout.length > 0) {
    throw new SyncError('Working tree is not clean. Commit or stash changes before syncing.', 2);
  }

  const gitDirectory = await gitOutput(['rev-parse', '--git-dir'], projectPath);
  if (gitDirectory.code !== 0) {
    throw new SyncError('Unable to resolve the Git directory.', gitDirectory.code);
  }
  const gitDir = path.resolve(projectPath, gitDirectory.stdout.trim());
  for (const marker of [
    'rebase-merge',
    'rebase-apply',
    'MERGE_HEAD',
    'CHERRY_PICK_HEAD',
    'REVERT_HEAD',
  ]) {
    if (await exists(path.join(gitDir, marker))) {
      throw new SyncError(
        `Git operation already in progress (${marker}); resolve it manually first.`,
        2,
      );
    }
  }

  const remote = await gitOutput(['remote', 'get-url', 'origin'], projectPath);
  if (remote.code !== 0 || !remote.stdout.trim()) {
    throw new SyncError("Git remote 'origin' is not configured.", 2);
  }

  await runChecked(
    runner,
    'git',
    ['fetch', 'origin'],
    projectPath,
    'git fetch origin failed; stopping.',
  );

  const upstream = await gitOutput(['rev-parse', '--verify', 'origin/main^{commit}'], projectPath);
  if (upstream.code !== 0) {
    throw new SyncError(
      'origin/main is unavailable after fetch; refusing to rebase.',
      upstream.code,
    );
  }

  // Preserve a failed rebase so the operator can inspect and resolve it deliberately.
  await runChecked(
    runner,
    'git',
    ['rebase', 'origin/main'],
    projectPath,
    'git rebase origin/main failed. The rebase was left untouched for manual resolution.',
  );

  await runChecked(
    runner,
    'cc-update',
    [],
    projectPath,
    'cc-update failed; push was not attempted.',
  );
  await runChecked(
    runner,
    'git',
    ['push'],
    projectPath,
    'git push failed; no force-push was attempted.',
  );
}
