/**
 * dw update — self-update the dw-toolbox source checkout.
 *
 * The repo is located from the realpath of the running CLI (so the
 * ~/bin/dw symlink resolves into the checkout's dist/cli.js), and the
 * package.json beside it must say name "dw-toolbox" and the folder
 * must be the top level of a git worktree — a packaged install or any
 * other tree is a clear error, never a guess.
 *
 * `dw update` refuses a dirty worktree (count reported, exit 1; it
 * never stashes, forces, or commits for you), fetches, and when the
 * branch is behind its upstream runs, in order: git pull --rebase,
 * npm ci --ignore-scripts, npm run build, and dw test self (the new
 * build). Version and commit are printed before and after; when
 * nothing is behind it says already current and skips the rest.
 * `dw update --check` only fetches and reports behind/ahead — no
 * worktree, dependency, or build changes. Unknown arguments exit 2.
 * No portrait; runs clean.
 */
import { execFile, spawn } from 'node:child_process';
import { readFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export interface UpdateStepResult {
  code: number;
}

/** Injectable step runner (tests); default spawns with inherited output. */
export type UpdateStepRunner = (
  command: string,
  args: readonly string[],
  cwd: string,
) => Promise<UpdateStepResult>;

export interface UpdateOptions {
  /** Path of the running CLI (tests); defaults to process.argv[1]. */
  cliPath?: string;
  write?: (text: string) => void;
  writeError?: (text: string) => void;
  runStep?: UpdateStepRunner;
  env?: NodeJS.ProcessEnv;
}

export const UPDATE_HELP = [
  'Usage: dw update [--check]',
  '',
  'Update the dw-toolbox checkout this dw is running from. The repo is',
  'located via the realpath of the running CLI (the ~/bin/dw symlink',
  'resolves into the checkout), verified by package.json name',
  '"dw-toolbox" and a git worktree top level — a packaged install or',
  'any other tree is a clear error.',
  '',
  'dw update refuses a dirty worktree (change count reported, exit 1;',
  'it never stashes, forces, or commits for you). On a clean tree it',
  'fetches, and when the branch is behind its upstream runs in order:',
  'git pull --rebase, npm ci --ignore-scripts, npm run build, and',
  'dw test self on the new build, printing version and commit before',
  'and after. When nothing is behind it reports already current and',
  'skips the rest.',
  '',
  'dw update --check fetches and reports behind/ahead against the',
  'upstream only — no worktree, dependency, or build changes (a dirty',
  'tree is reported, since it would block a real update).',
  'Unknown arguments exit 2. No portrait; runs clean.',
].join('\n');

/** A user-facing update failure with its exit code. */
class UpdateError extends Error {
  readonly exitCode: number;
  constructor(message: string, exitCode = 1) {
    super(message);
    this.exitCode = exitCode;
  }
}

interface ToolboxRepo {
  root: string;
  version: string;
}

async function readPackageVersion(root: string): Promise<string> {
  try {
    const pkg = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8')) as {
      version?: string;
    };
    return pkg.version ?? 'unknown';
  } catch {
    return 'unknown';
  }
}

/**
 * Locate and verify the dw-toolbox checkout from the running CLI path.
 * Throws UpdateError with a clear message for a packaged install, a
 * wrong package, or a non-git tree.
 */
export async function locateToolboxRepo(
  cliPath: string,
  command: 'update' | 'release' = 'update',
): Promise<ToolboxRepo> {
  let realCli: string;
  try {
    realCli = await realpath(cliPath);
  } catch {
    throw new UpdateError(
      `dw ${command}: cannot resolve the running CLI at ${cliPath}. ` +
        `Run dw ${command} from a dw-toolbox source clone (~/bin/dw -> <clone>/dist/cli.js).`,
    );
  }
  const cliDir = path.dirname(realCli);
  const root = path.basename(cliDir) === 'dist' ? path.dirname(cliDir) : cliDir;

  let pkgName: string | undefined;
  let version = 'unknown';
  try {
    const pkg = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8')) as {
      name?: string;
      version?: string;
    };
    pkgName = pkg.name;
    version = pkg.version ?? 'unknown';
  } catch {
    // Fall through to the not-a-checkout error below.
  }
  if (pkgName !== 'dw-toolbox') {
    throw new UpdateError(
      `dw ${command}: ${root} is not a dw-toolbox source checkout ` +
        `(package.json name is ${pkgName ? `"${pkgName}"` : 'missing/unreadable'}, expected "dw-toolbox"). ` +
        `dw ${command} only works from a clone of https://github.com/josephpaulmckenzie/dw-toolbox.git ` +
        'with dw linked to its dist/cli.js; a packaged install cannot ' +
        (command === 'update' ? 'update' : 'release') +
        ' itself.',
    );
  }
  return { root, version };
}

async function gitCapture(
  root: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv,
): Promise<string> {
  const { stdout } = await execFileAsync('git', ['-C', root, ...args], {
    encoding: 'utf8',
    timeout: 60_000,
    env: { ...env, GIT_TERMINAL_PROMPT: '0' },
  });
  return stdout.trim();
}

function defaultStepRunner(env: NodeJS.ProcessEnv): UpdateStepRunner {
  return (command, args, cwd) =>
    new Promise((resolve, reject) => {
      const child = spawn(command, [...args], {
        cwd,
        stdio: 'inherit',
        shell: false,
        env: { ...env, GIT_TERMINAL_PROMPT: '0' },
      });
      child.once('error', reject);
      child.once('close', (code, signal) => {
        if (code !== null) resolve({ code });
        else
          reject(
            new Error(
              signal
                ? `${command} terminated by signal ${signal}`
                : `${command} closed without an exit code`,
            ),
          );
      });
    });
}

interface RepoState {
  branch: string;
  upstream: string;
  commit: string;
  dirtyPaths: string[];
}

/** Branch, upstream, HEAD, and dirty paths; clear errors when unusable. */
async function repoState(root: string, env: NodeJS.ProcessEnv): Promise<RepoState> {
  let topLevel: string;
  try {
    topLevel = await gitCapture(root, ['rev-parse', '--show-toplevel'], env);
  } catch {
    throw new UpdateError(
      `dw update: ${root} is not a git checkout, so there is nothing to pull. ` +
        'Clone https://github.com/josephpaulmckenzie/dw-toolbox.git, build it ' +
        '(npm ci --ignore-scripts && npm run build), link ~/bin/dw to its dist/cli.js, ' +
        'then dw update can keep it current. A packaged install cannot update itself.',
    );
  }
  const [realRoot, realTop] = await Promise.all([
    realpath(root).catch(() => root),
    realpath(topLevel).catch(() => topLevel),
  ]);
  if (realRoot !== realTop) {
    throw new UpdateError(
      `dw update: ${root} sits inside the git worktree at ${topLevel}, not at its top level. ` +
        'Refusing to pull a repository dw does not own; run dw from the dw-toolbox clone itself.',
    );
  }

  const branch = await gitCapture(root, ['branch', '--show-current'], env);
  if (!branch) {
    throw new UpdateError(
      'dw update: HEAD is detached in the dw-toolbox checkout. ' +
        'Check out a branch with an upstream (for example: git checkout main), then re-run.',
    );
  }
  let upstream: string;
  try {
    upstream = await gitCapture(
      root,
      ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{upstream}'],
      env,
    );
  } catch {
    throw new UpdateError(
      `dw update: branch ${branch} has no upstream configured, so there is nothing to pull from. ` +
        `Set one first (for example: git branch --set-upstream-to=origin/${branch}), then re-run.`,
    );
  }
  const commit = await gitCapture(root, ['rev-parse', '--short', 'HEAD'], env);
  const porcelain = await gitCapture(root, ['status', '--porcelain'], env);
  const dirtyPaths = porcelain === '' ? [] : porcelain.split('\n').filter((line) => line !== '');
  return { branch, upstream, commit, dirtyPaths };
}

/** Behind/ahead counts against the upstream, after a fetch. */
async function behindAhead(
  root: string,
  env: NodeJS.ProcessEnv,
): Promise<{ behind: number; ahead: number }> {
  const counts = await gitCapture(
    root,
    ['rev-list', '--left-right', '--count', 'HEAD...@{upstream}'],
    env,
  );
  const [aheadText, behindText] = counts.split(/\s+/);
  return { ahead: Number(aheadText ?? 0), behind: Number(behindText ?? 0) };
}

/** CLI entry: dw update [--check]. */
export async function updateCommand(args: string[], options: UpdateOptions = {}): Promise<number> {
  const write = options.write ?? ((text: string): void => void process.stdout.write(text));
  const writeError =
    options.writeError ?? ((text: string): void => void process.stderr.write(text));
  const env = options.env ?? process.env;
  const runStep = options.runStep ?? defaultStepRunner(env);
  const words = args.filter((arg) => arg !== '--quiet' && arg !== '--no-animation');

  if (words.includes('--help') || words.includes('-h') || words[0] === 'help') {
    write(`${UPDATE_HELP}\n`);
    return 0;
  }
  const unknown = words.filter((arg) => arg !== '--check');
  if (unknown.length > 0 || words.filter((arg) => arg === '--check').length > 1) {
    writeError(
      `Unknown update argument(s): ${unknown.join(' ') || '--check (twice)'}\n${UPDATE_HELP}\n`,
    );
    return 2;
  }
  const checkOnly = words.includes('--check');

  try {
    const cliPath = options.cliPath ?? process.argv[1] ?? '';
    const { root, version: versionBefore } = await locateToolboxRepo(cliPath);
    const state = await repoState(root, env);

    write(
      `dw-toolbox ${versionBefore} (${state.commit}) on ${state.branch} ` +
        `tracking ${state.upstream}\n  repo: ${root}\n`,
    );

    if (!checkOnly && state.dirtyPaths.length > 0) {
      const shown = state.dirtyPaths.slice(0, 10).map((line) => `  ${line}`);
      const more =
        state.dirtyPaths.length > 10 ? [`  … and ${state.dirtyPaths.length - 10} more`] : [];
      writeError(
        `dw update: refusing to update a dirty worktree — ${state.dirtyPaths.length} ` +
          `changed/untracked path(s) in ${root}:\n${[...shown, ...more].join('\n')}\n` +
          'Commit or set your changes aside yourself, then re-run dw update. ' +
          'dw update never stashes, forces, or commits for you. ' +
          '(dw update --check still reports what is available.)\n',
      );
      return 1;
    }

    write('Fetching…\n');
    const fetched = await runStep('git', ['fetch'], root);
    if (fetched.code !== 0) {
      writeError(`dw update: git fetch failed (exit ${fetched.code}); nothing was changed.\n`);
      return fetched.code || 1;
    }
    const { behind, ahead } = await behindAhead(root, env);

    if (checkOnly) {
      const dirtyNote =
        state.dirtyPaths.length > 0
          ? ` Worktree is dirty (${state.dirtyPaths.length} path(s)) — that would block a real update.`
          : '';
      if (behind === 0 && ahead === 0) {
        write(`Already current: ${state.branch} matches ${state.upstream}.${dirtyNote}\n`);
      } else if (behind > 0 && ahead === 0) {
        write(
          `Update available: ${behind} commit(s) behind ${state.upstream}. ` +
            `Run dw update to pull, rebuild, and self-test.${dirtyNote}\n`,
        );
      } else if (ahead > 0 && behind === 0) {
        write(
          `Already current with ${state.upstream}, and ${ahead} local commit(s) ahead ` +
            `(unpushed). Nothing to pull.${dirtyNote}\n`,
        );
      } else {
        write(
          `Diverged: ${behind} commit(s) behind and ${ahead} ahead of ${state.upstream}. ` +
            `dw update would git pull --rebase your local commits onto ${state.upstream}.${dirtyNote}\n`,
        );
      }
      write('Check only — nothing was changed.\n');
      return 0;
    }

    if (behind === 0) {
      write(
        `Already current: dw-toolbox ${versionBefore} (${state.commit})` +
          (ahead > 0 ? `, ${ahead} local commit(s) ahead of ${state.upstream}` : '') +
          '. Nothing to pull; skipping install, build, and self-test.\n',
      );
      return 0;
    }

    write(`Updating: ${behind} commit(s) behind ${state.upstream}.\n`);
    const steps: { label: string; command: string; args: string[] }[] = [
      { label: 'git pull --rebase', command: 'git', args: ['pull', '--rebase'] },
      { label: 'npm ci --ignore-scripts', command: 'npm', args: ['ci', '--ignore-scripts'] },
      { label: 'npm run build', command: 'npm', args: ['run', 'build'] },
      {
        label: 'dw test self',
        command: process.execPath,
        args: [path.join(root, 'dist', 'cli.js'), 'test', 'self'],
      },
    ];
    for (const step of steps) {
      write(`\n$ ${step.label}\n`);
      const result = await runStep(step.command, step.args, root);
      if (result.code !== 0) {
        const versionNow = await readPackageVersion(root);
        const commitNow = await gitCapture(root, ['rev-parse', '--short', 'HEAD'], env).catch(
          () => state.commit,
        );
        writeError(
          `\ndw update: "${step.label}" failed (exit ${result.code}). ` +
            `Checkout is now dw-toolbox ${versionNow} (${commitNow}); ` +
            `it was ${versionBefore} (${state.commit}) before.\n` +
            (step.command === 'git'
              ? 'If a rebase is in progress, resolve it by hand (git status shows the state; ' +
                'git rebase --abort backs out). dw update never forces or stashes.\n'
              : 'Fix the failure above, then re-run dw update.\n'),
        );
        return result.code || 1;
      }
    }

    const versionAfter = await readPackageVersion(root);
    const commitAfter = await gitCapture(root, ['rev-parse', '--short', 'HEAD'], env);
    write(
      `\nUpdated dw-toolbox ${versionBefore} (${state.commit}) -> ` +
        `${versionAfter} (${commitAfter}): pulled ${behind} commit(s), ` +
        'dependencies installed, build and dw test self passed.\n',
    );
    return 0;
  } catch (error) {
    if (error instanceof UpdateError) {
      writeError(`${error.message}\n`);
      return error.exitCode;
    }
    writeError(`dw update: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}
