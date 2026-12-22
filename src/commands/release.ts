/**
 * dw release — cut a dw-toolbox release from this checkout.
 *
 * Dry-run is the DEFAULT: `dw release [patch|minor|major]` prints the
 * plan (current version -> next, tag vX.Y.Z, every step, and any
 * blockers) and changes nothing — no fetch, no bump, no commit, no
 * tag, no push.
 *
 * `dw release [patch|minor|major] --yes` does it for real, and only
 * then: it requires a terminal and a typed confirmation (the exact
 * next version, its v-prefixed tag, or RELEASE), refuses a dirty
 * worktree, a detached HEAD, a missing upstream, a branch behind or
 * diverged from its upstream (after a fresh fetch), and an existing
 * tag (local or on the remote). Steps, in order: bump package.json
 * (and the package-lock.json root version fields when present),
 * npm run check (the full check), commit "Release vX.Y.Z", annotated
 * tag vX.Y.Z, push branch + tag together. Never force, never stash.
 * A failure mid-way reports exactly what state the repo is in and the
 * exact recovery commands; nothing is rolled back automatically.
 *
 * The repo is located like dw update: realpath of the running CLI,
 * package.json name "dw-toolbox", git worktree top level. No
 * portrait; runs clean.
 */
import { execFile, spawn } from 'node:child_process';
import { readFile, realpath, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { promisify } from 'node:util';

import { locateToolboxRepo, type UpdateStepRunner } from './update.js';

const execFileAsync = promisify(execFile);

export type BumpKind = 'patch' | 'minor' | 'major';

export interface ReleaseOptions {
  /** Path of the running CLI (tests); defaults to process.argv[1]. */
  cliPath?: string;
  write?: (text: string) => void;
  writeError?: (text: string) => void;
  runStep?: UpdateStepRunner;
  env?: NodeJS.ProcessEnv;
  /** Force TTY behavior on/off (tests). Defaults to stdin+stdout TTY. */
  isTTY?: boolean;
  /** Inject the typed-confirmation prompt (tests). */
  prompt?: (question: string) => Promise<string>;
}

export const RELEASE_HELP = [
  'Usage: dw release [patch|minor|major] [--yes]',
  '',
  'Cut a dw-toolbox release from the checkout this dw is running from',
  '(located like dw update: realpath of the running CLI, package.json',
  'name "dw-toolbox", git worktree top level).',
  '',
  'Dry-run is the DEFAULT: dw release prints the plan — current',
  'version -> next (patch unless minor/major is named), tag vX.Y.Z,',
  'every step, and any blockers — and changes nothing. No fetch, no',
  'bump, no commit, no tag, no push.',
  '',
  'dw release --yes does it for real. It requires a terminal and a',
  'typed confirmation (type the exact next version, its v-prefixed',
  'tag, or RELEASE), and refuses a dirty worktree, a detached HEAD,',
  'a missing upstream, a branch behind or diverged from its upstream',
  '(checked after a fresh fetch), and an existing tag, local or on',
  'the remote. Steps in order: bump package.json (and the',
  'package-lock.json root version fields when present), npm run',
  'check (the full check), commit "Release vX.Y.Z", annotated tag',
  'vX.Y.Z, then push branch + tag together. Never force, never',
  'stash. If a step fails mid-way, dw release reports exactly what',
  'state the repo is in and the exact recovery commands; nothing is',
  'rolled back automatically. Unknown arguments exit 2.',
  'No portrait; runs clean.',
].join('\n');

/** Bump a strict X.Y.Z version; throws on anything else. */
export function bumpVersion(current: string, kind: BumpKind): string {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(current.trim());
  if (!match) {
    throw new Error(
      `dw release: package.json version "${current}" is not a plain X.Y.Z version, ` +
        'so there is no safe bump. Set a plain X.Y.Z version by hand first.',
    );
  }
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  if (kind === 'major') return `${major + 1}.0.0`;
  if (kind === 'minor') return `${major}.${minor + 1}.0`;
  return `${major}.${minor}.${patch + 1}`;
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
  upstream: string | null;
  commit: string;
  dirtyPaths: string[];
  behind: number;
  ahead: number;
  tagExists: boolean;
}

/** Branch/upstream/HEAD/dirty/behind-ahead/tag state; nulls, not throws. */
async function repoState(root: string, tag: string, env: NodeJS.ProcessEnv): Promise<RepoState> {
  const branch = await gitCapture(root, ['branch', '--show-current'], env);
  const upstream = await gitCapture(
    root,
    ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{upstream}'],
    env,
  ).catch(() => null);
  const commit = await gitCapture(root, ['rev-parse', '--short', 'HEAD'], env);
  const porcelain = await gitCapture(root, ['status', '--porcelain'], env);
  const dirtyPaths = porcelain === '' ? [] : porcelain.split('\n').filter((line) => line !== '');
  let behind = 0;
  let ahead = 0;
  if (upstream) {
    const counts = await gitCapture(
      root,
      ['rev-list', '--left-right', '--count', 'HEAD...@{upstream}'],
      env,
    ).catch(() => '0 0');
    const [aheadText, behindText] = counts.split(/\s+/);
    ahead = Number(aheadText ?? 0);
    behind = Number(behindText ?? 0);
  }
  const tagList = await gitCapture(root, ['tag', '--list', tag], env);
  return { branch, upstream, commit, dirtyPaths, behind, ahead, tagExists: tagList !== '' };
}

/** Blockers that stop a real (--yes) release, in plain words. */
function blockers(state: RepoState, tag: string): string[] {
  const found: string[] = [];
  if (!state.branch) {
    found.push('HEAD is detached — check out a branch first (for example: git checkout main)');
  }
  if (state.branch && !state.upstream) {
    found.push(
      `branch ${state.branch} has no upstream — set one first ` +
        `(for example: git branch --set-upstream-to=origin/${state.branch})`,
    );
  }
  if (state.dirtyPaths.length > 0) {
    found.push(
      `worktree is dirty — ${state.dirtyPaths.length} changed/untracked path(s); ` +
        'commit or set your changes aside yourself (dw release never stashes or commits for you)',
    );
  }
  if (state.behind > 0 && state.ahead > 0) {
    found.push(
      `branch has diverged from ${state.upstream} — ${state.behind} behind, ${state.ahead} ahead; ` +
        'reconcile by hand first (dw release never forces or rebases for you)',
    );
  } else if (state.behind > 0) {
    found.push(
      `branch is ${state.behind} commit(s) behind ${state.upstream} — update first (dw update)`,
    );
  }
  if (state.tagExists) {
    found.push(`tag ${tag} already exists — refusing to reuse or move it`);
  }
  return found;
}

/** Replace the first `count` `"version": "<old>"` fields, formatting intact. */
function replaceVersionFields(
  text: string,
  oldVersion: string,
  next: string,
  count: number,
): string {
  let replaced = 0;
  const pattern = new RegExp(
    `("version"\\s*:\\s*")${oldVersion.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(")`,
    'g',
  );
  return text.replace(pattern, (whole, prefix: string, suffix: string) => {
    if (replaced >= count) return whole;
    replaced += 1;
    return `${prefix}${next}${suffix}`;
  });
}

/**
 * Bump package.json (1 version field) and, when present,
 * package-lock.json (its 2 root version fields). Returns the bumped
 * file names. Textual replacement keeps formatting (and the format
 * check inside npm run check) intact.
 */
async function bumpVersionFiles(root: string, current: string, next: string): Promise<string[]> {
  const bumped: string[] = [];
  const pkgPath = path.join(root, 'package.json');
  const pkgText = await readFile(pkgPath, 'utf8');
  const pkgNext = replaceVersionFields(pkgText, current, next, 1);
  if (pkgNext === pkgText) {
    throw new Error(`dw release: could not find "version": "${current}" in package.json.`);
  }
  await writeFile(pkgPath, pkgNext, 'utf8');
  bumped.push('package.json');

  const lockPath = path.join(root, 'package-lock.json');
  const lockText = await readFile(lockPath, 'utf8').catch(() => null);
  if (lockText !== null) {
    const lockNext = replaceVersionFields(lockText, current, next, 2);
    if (lockNext !== lockText) {
      await writeFile(lockPath, lockNext, 'utf8');
      bumped.push('package-lock.json');
    }
  }
  return bumped;
}

async function defaultPrompt(question: string): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return await rl.question(question);
  } finally {
    rl.close();
  }
}

/** CLI entry: dw release [patch|minor|major] [--yes]. */
export async function releaseCommand(
  args: string[],
  options: ReleaseOptions = {},
): Promise<number> {
  const write = options.write ?? ((text: string): void => void process.stdout.write(text));
  const writeError =
    options.writeError ?? ((text: string): void => void process.stderr.write(text));
  const env = options.env ?? process.env;
  const runStep = options.runStep ?? defaultStepRunner(env);
  const words = args.filter((arg) => arg !== '--quiet' && arg !== '--no-animation');

  if (words.includes('--help') || words.includes('-h') || words[0] === 'help') {
    write(`${RELEASE_HELP}\n`);
    return 0;
  }
  const kinds = words.filter((arg): arg is BumpKind => ['patch', 'minor', 'major'].includes(arg));
  const yesCount = words.filter((arg) => arg === '--yes').length;
  const dryRunCount = words.filter((arg) => arg === '--dry-run').length;
  const unknown = words.filter(
    (arg) => !['patch', 'minor', 'major', '--yes', '--dry-run'].includes(arg),
  );
  if (unknown.length > 0 || kinds.length > 1 || yesCount > 1 || dryRunCount > 1) {
    writeError(
      `Unknown release argument(s): ${unknown.join(' ') || words.join(' ')}\n${RELEASE_HELP}\n`,
    );
    return 2;
  }
  if (yesCount > 0 && dryRunCount > 0) {
    writeError(`dw release: --yes and --dry-run contradict each other.\n${RELEASE_HELP}\n`);
    return 2;
  }
  const kind: BumpKind = kinds[0] ?? 'patch';
  const real = yesCount > 0;

  try {
    const cliPath = options.cliPath ?? process.argv[1] ?? '';
    const { root, version: current } = await locateToolboxRepo(cliPath, 'release');

    let topLevel: string;
    try {
      topLevel = await gitCapture(root, ['rev-parse', '--show-toplevel'], env);
    } catch {
      writeError(
        `dw release: ${root} is not a git checkout, so there is nothing to release. ` +
          'dw release only works from a clone of https://github.com/josephpaulmckenzie/dw-toolbox.git ' +
          'with dw linked to its dist/cli.js; a packaged install cannot release itself.\n',
      );
      return 1;
    }
    const [realRoot, realTop] = await Promise.all([
      realpath(root).catch(() => root),
      realpath(topLevel).catch(() => topLevel),
    ]);
    if (realRoot !== realTop) {
      writeError(
        `dw release: ${root} sits inside the git worktree at ${topLevel}, not at its top level. ` +
          'Refusing to release a repository dw does not own.\n',
      );
      return 1;
    }

    const next = bumpVersion(current, kind);
    const tag = `v${next}`;
    let state = await repoState(root, tag, env);
    const remote = state.upstream?.split('/')[0] ?? 'origin';

    const plan = [
      `dw release plan (${kind}): dw-toolbox ${current} -> ${next}, tag ${tag}`,
      `  repo: ${root}`,
      `  branch: ${state.branch || '(detached HEAD)'} (${state.commit})` +
        (state.upstream ? ` tracking ${state.upstream}` : ' (no upstream)'),
      '  steps:',
      `    1. bump package.json ${current} -> ${next} (+ package-lock.json root version fields if present)`,
      '    2. npm run check (format, typecheck, tests, build, dw test self)',
      `    3. git commit -m "Release ${tag}"`,
      `    4. git tag -a ${tag} -m "Release ${tag}" (annotated)`,
      `    5. git push ${remote} ${state.branch || '<branch>'} ${tag} (branch + tag, never force)`,
    ];

    if (!real) {
      write(`${plan.join('\n')}\n`);
      const found = blockers(state, tag);
      if (found.length > 0) {
        write('  blockers (a real --yes release would refuse):\n');
        for (const blocker of found) write(`    - ${blocker}\n`);
      } else {
        write(
          '  blockers: none found (behind/ahead per the last fetch; --yes re-fetches and rechecks)\n',
        );
      }
      write(
        'Dry run — nothing was changed. ' +
          `Run dw release ${kind} --yes in a terminal to do it for real.\n`,
      );
      return 0;
    }

    const isTTY = options.isTTY ?? Boolean(process.stdin.isTTY && process.stdout.isTTY);
    if (!isTTY) {
      writeError(
        'dw release: --yes needs a terminal for the typed confirmation; ' +
          'refusing to release non-interactively. Nothing was changed. ' +
          `Run dw release ${kind} --yes in a terminal (bare dw release prints the dry-run plan).\n`,
      );
      return 1;
    }

    let found = blockers(state, tag);
    if (found.length > 0) {
      writeError(
        `dw release: refusing to release:\n${found.map((b) => `  - ${b}`).join('\n')}\n` +
          'Nothing was changed.\n',
      );
      return 1;
    }

    write('Fetching…\n');
    const fetched = await runStep('git', ['fetch'], root);
    if (fetched.code !== 0) {
      writeError(`dw release: git fetch failed (exit ${fetched.code}); nothing was changed.\n`);
      return fetched.code || 1;
    }
    state = await repoState(root, tag, env);
    found = blockers(state, tag);
    if (found.length > 0) {
      writeError(
        `dw release: refusing to release (after fetch):\n${found.map((b) => `  - ${b}`).join('\n')}\n` +
          'Nothing was changed.\n',
      );
      return 1;
    }
    const remoteTag = await gitCapture(
      root,
      ['ls-remote', '--tags', remote, `refs/tags/${tag}`],
      env,
    ).catch(() => '');
    if (remoteTag !== '') {
      writeError(
        `dw release: refusing to release: tag ${tag} already exists on ${remote}. ` +
          'Nothing was changed.\n',
      );
      return 1;
    }

    write(`${plan.join('\n')}\n`);
    const prompt = options.prompt ?? defaultPrompt;
    const answer = (
      await prompt(`Type ${next} (or ${tag}, or RELEASE) to release, anything else aborts: `)
    ).trim();
    if (answer !== next && answer !== tag && answer !== 'RELEASE') {
      writeError('dw release: confirmation did not match — aborted. Nothing was changed.\n');
      return 1;
    }

    // The tree may have changed while the confirmation was typed.
    const rechecked = await repoState(root, tag, env);
    if (rechecked.commit !== state.commit || rechecked.dirtyPaths.length > 0) {
      writeError(
        'dw release: the worktree changed while confirming — aborted. Nothing was changed.\n',
      );
      return 1;
    }
    state = rechecked;

    const bumped = await bumpVersionFiles(root, current, next);
    write(`Bumped ${bumped.join(' + ')}: ${current} -> ${next}\n`);

    const failMidway = (stage: string, code: number, recovery: string[]): number => {
      writeError(
        `\ndw release: ${stage} failed (exit ${code}). State: ${recovery[0]}\n` +
          'Recovery (exact commands, run in the repo):\n' +
          recovery
            .slice(1)
            .map((line) => `  ${line}`)
            .join('\n') +
          '\ndw release never forces; nothing was rolled back automatically.\n',
      );
      return code || 1;
    };
    const addArgs = ['add', ...bumped];
    const commitArgs = ['commit', '-m', `Release ${tag}`];
    const tagArgs = ['tag', '-a', tag, '-m', `Release ${tag}`];
    const pushArgs = ['push', remote, state.branch, tag];
    const undoBump = `git checkout -- ${bumped.join(' ')}  (undo the bump instead)`;

    write('\n$ npm run check\n');
    const checked = await runStep('npm', ['run', 'check'], root);
    if (checked.code !== 0) {
      return failMidway('npm run check', checked.code, [
        `version bumped to ${next} in ${bumped.join(' + ')}, uncommitted; no commit, tag, or push.`,
        'fix the check failure above, then finish by hand:',
        `git ${addArgs.join(' ')}`,
        `git commit -m "Release ${tag}"`,
        `git ${tagArgs.join(' ')}`,
        `git ${pushArgs.join(' ')}`,
        undoBump,
      ]);
    }

    write(`\n$ git ${addArgs.join(' ')} && git commit -m "Release ${tag}"\n`);
    const added = await runStep('git', addArgs, root);
    if (added.code !== 0) {
      return failMidway('git add', added.code, [
        `version bumped to ${next} in ${bumped.join(' + ')}, uncommitted; no commit, tag, or push.`,
        `git ${addArgs.join(' ')}`,
        `git commit -m "Release ${tag}"`,
        `git ${tagArgs.join(' ')}`,
        `git ${pushArgs.join(' ')}`,
        undoBump,
      ]);
    }
    const committed = await runStep('git', commitArgs, root);
    if (committed.code !== 0) {
      return failMidway('git commit', committed.code, [
        `version bumped to ${next} and staged (${bumped.join(' + ')}); no commit, tag, or push.`,
        `git commit -m "Release ${tag}"`,
        `git ${tagArgs.join(' ')}`,
        `git ${pushArgs.join(' ')}`,
        `git reset HEAD -- ${bumped.join(' ')} && ${undoBump}`,
      ]);
    }
    const releaseCommit = await gitCapture(root, ['rev-parse', '--short', 'HEAD'], env).catch(
      () => 'unknown',
    );

    write(`\n$ git ${tagArgs.join(' ')}\n`);
    const tagged = await runStep('git', tagArgs, root);
    if (tagged.code !== 0) {
      return failMidway('git tag', tagged.code, [
        `release commit ${releaseCommit} ("Release ${tag}") exists locally; no tag, nothing pushed.`,
        `git ${tagArgs.join(' ')}`,
        `git ${pushArgs.join(' ')}`,
      ]);
    }

    write(`\n$ git ${pushArgs.join(' ')}\n`);
    const pushed = await runStep('git', pushArgs, root);
    if (pushed.code !== 0) {
      return failMidway('git push', pushed.code, [
        `release commit ${releaseCommit} and annotated tag ${tag} exist locally; ` +
          'the push did not complete (branch/tag may not be on the remote).',
        `git ${pushArgs.join(' ')}  (retry the exact push; never --force)`,
        `git ls-remote ${remote} refs/heads/${state.branch} refs/tags/${tag}  (see what landed)`,
      ]);
    }

    write(
      `\nReleased dw-toolbox ${current} -> ${next}: commit ${releaseCommit} ` +
        `("Release ${tag}"), annotated tag ${tag}, pushed ${state.branch} + ${tag} to ${remote}. ` +
        'npm run check passed before the commit.\n',
    );
    return 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    writeError(message.startsWith('dw release:') ? `${message}\n` : `dw release: ${message}\n`);
    return 1;
  }
}
