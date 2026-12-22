/**
 * Project, Git, configuration, and release-readiness diagnostics. These commands inspect the selected worktree and report findings.
 */
import { access, readdir, stat, readFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import { runProcess } from '../core/process.js';
import { commandOutput as output } from '../core/command.js';
const scripts = ['typecheck', 'check', 'test', 'build', 'check:lambda-web'] as const;
/** Resolve an absolute project path using the explicit input, CV_PROJECT_DIR, then cwd. */
export function projectPath(input?: string): string {
  return path.resolve(input || process.env.CV_PROJECT_DIR || process.cwd());
}
async function exists(file: string): Promise<boolean> {
  try {
    await access(file, constants.F_OK);
    return true;
  } catch {
    return false;
  }
}
async function requireProject(input?: string): Promise<string> {
  const repo = projectPath(input);
  if (!(await exists(repo)) || !(await stat(repo)).isDirectory())
    throw new Error(`Project directory does not exist: ${repo}`);
  return repo;
}
async function git(repo: string, args: readonly string[]): Promise<string> {
  return output('git', args, repo);
}
/** Print Git state, recent history, runtime versions, and package scripts for a project. */
export async function statusCommand(input?: string): Promise<number> {
  const repo = await requireProject(input);
  process.stdout.write(
    `==> Project: ${repo}\nBranch: ${await git(repo, ['branch', '--show-current'])}\nCommit: ${await git(repo, ['log', '-1', '--format=%h %s'])}\n\nGit status:\n${await git(repo, ['status', '--short', '--branch'])}\n\nRecent commits:\n${await git(repo, ['--no-pager', 'log', '-5', '--oneline', '--decorate'])}\n`,
  );
  if (await exists(path.join(repo, 'package.json'))) {
    const pkg = JSON.parse(await readFile(path.join(repo, 'package.json'), 'utf8')) as {
      scripts?: Record<string, string>;
    };
    for (const [label, tool] of [
      ['Node', 'node'],
      ['npm', 'npm'],
    ] as const) {
      try {
        const version = await output(tool, ['--version'], repo);
        process.stdout.write(label === 'npm' ? `\nnpm:  ${version}` : `\nNode: ${version}`);
      } catch {
        process.stdout.write(label === 'npm' ? '\nnpm:  not installed' : '\nNode: not installed');
      }
    }
    process.stdout.write('\nPackage scripts:\n');
    for (const [name, command] of Object.entries(pkg.scripts ?? {}))
      process.stdout.write(`  ${name}: ${command}\n`);
  }
  return 0;
}
/** Check project prerequisites, required scripts, Git validity, whitespace, and worktree warnings. */
export async function preflightCommand(input?: string): Promise<number> {
  const repo = await requireProject(input);
  let failed = false;
  process.stdout.write(`Preflight: ${repo}\n`);
  for (const f of ['package.json', 'package-lock.json']) {
    const ok = await exists(path.join(repo, f));
    process.stdout.write(`[${ok ? 'OK' : 'FAIL'}] ${f}\n`);
    failed ||= !ok;
  }
  if (await exists(path.join(repo, 'package.json'))) {
    const p = JSON.parse(await readFile(path.join(repo, 'package.json'), 'utf8')) as {
      scripts?: Record<string, string>;
    };
    for (const s of ['check', 'test']) failed ||= !p.scripts?.[s];
  }
  try {
    await git(repo, ['rev-parse', '--is-inside-work-tree']);
  } catch {
    failed = true;
  }
  try {
    await git(repo, ['diff', '--check']);
  } catch {
    failed = true;
  }
  try {
    const s = await git(repo, ['status', '--porcelain']);
    process.stdout.write(
      s ? '[WARN] working tree has changes; review before release\n' : '[OK] working tree clean\n',
    );
  } catch {
    failed = true;
  }
  if (await exists(path.join(repo, '.nvmrc')))
    process.stdout.write(
      `Pinned Node version: ${(await readFile(path.join(repo, '.nvmrc'), 'utf8')).trim()}\n`,
    );
  process.stdout.write(
    failed ? 'Preflight failed.\n' : 'Preflight checks completed. Warnings require human review.\n',
  );
  return failed ? 1 : 0;
}
/** Run supported verification scripts in sequence; missing dependencies are installed from the lockfile only. */
export async function testCommand(input?: string): Promise<number> {
  const repo = await requireProject(input);
  if (!(await exists(path.join(repo, 'package.json'))))
    throw new Error(`No package.json in ${repo}`);
  if (!(await exists(path.join(repo, 'node_modules')))) {
    if (!(await exists(path.join(repo, 'package-lock.json'))))
      throw new Error(
        'node_modules is missing and package-lock.json is unavailable; refusing an unlocked install.',
      );
    process.stdout.write('node_modules missing; installing locked dependencies with npm ci.\n');
    const r = await runProcess('npm', ['ci', '--ignore-scripts'], repo);
    if (r.code !== 0) return r.code;
  }
  const p = JSON.parse(await readFile(path.join(repo, 'package.json'), 'utf8')) as {
    scripts?: Record<string, string>;
  };
  for (const s of scripts) {
    if (!p.scripts?.[s]) {
      process.stdout.write(`[SKIP] npm run ${s} (script not defined)\n`);
      continue;
    }
    process.stdout.write(`\n> npm run ${s}\n`);
    const r = await runProcess('npm', ['run', s], repo);
    if (r.code !== 0) return r.code;
  }
  process.stdout.write('\nAvailable scripts were run in sequence. Review any [SKIP] entries.\n');
  return 0;
}
/** Review release readiness; fetches origin when configured but never pushes or deploys. */
export async function releaseCheckCommand(input?: string): Promise<number> {
  const repo = await requireProject(input);
  process.stdout.write(
    `Release readiness review\n${await git(repo, ['status', '--short', '--branch'])}\n`,
  );
  const branch = await git(repo, ['branch', '--show-current']);
  if (!branch) {
    process.stderr.write('Detached HEAD; stop and inspect.\n');
    return 2;
  }
  process.stdout.write(`\nCurrent branch: ${branch}\n`);
  const unstagedCheck = await runProcess('git', ['diff', '--check'], repo);
  if (unstagedCheck.code !== 0) return unstagedCheck.code;
  const stagedCheck = await runProcess('git', ['diff', '--cached', '--check'], repo);
  if (stagedCheck.code !== 0) return stagedCheck.code;
  if (await git(repo, ['status', '--porcelain']))
    process.stdout.write('WARNING: working tree is not clean.\n');
  let hasOrigin = true;
  try {
    await git(repo, ['remote', 'get-url', 'origin']);
  } catch {
    hasOrigin = false;
  }
  if (!hasOrigin) {
    process.stdout.write('WARNING: no origin remote configured.\n');
  } else {
    const fetched = await runProcess('git', ['fetch', '--quiet', 'origin'], repo);
    if (fetched.code !== 0) return fetched.code;
    try {
      process.stdout.write(
        `\nBranch comparison with origin/main:\n${await git(repo, ['rev-list', '--left-right', '--count', 'HEAD...origin/main'])}\n`,
      );
    } catch {
      process.stdout.write('WARNING: origin/main is unavailable after fetch.\n');
    }
  }
  process.stdout.write(
    `\nRecent commits:\n${await git(repo, ['--no-pager', 'log', '-8', '--oneline', '--decorate'])}\n\nNo push, merge, tag, or deployment was performed.\n`,
  );
  return 0;
}
/** Inspect Git status, staged/unstaged whitespace, change summaries, and untracked paths. */
export async function gitCheckCommand(input?: string): Promise<number> {
  const repo = await requireProject(input);
  process.stdout.write(
    `==> Git review: ${repo}\n${await git(repo, ['status', '--short', '--branch'])}\n\nWhitespace errors in tracked diff:\n`,
  );
  const unstagedCheck = await runProcess('git', ['diff', '--check'], repo);
  if (unstagedCheck.code !== 0) return unstagedCheck.code;
  const stagedCheck = await runProcess('git', ['diff', '--cached', '--check'], repo);
  if (stagedCheck.code !== 0) return stagedCheck.code;
  process.stdout.write(
    `\nChange summary:\n${await git(repo, ['diff', '--stat'])}\n${await git(repo, ['diff', '--cached', '--stat'])}\n\nUntracked files:\n${await git(repo, ['ls-files', '--others', '--exclude-standard'])}\n`,
  );
  return 0;
}
/** Display branches, stashes, reflog entries, and unreachable objects without changing Git state. */
export async function gitRecoveryCommand(input?: string): Promise<number> {
  const repo = await requireProject(input);
  process.stdout.write('==> Git recovery inspection — no changes will be made\n');
  for (const [label, args] of [
    ['Branches', ['branch', '-vv']],
    ['Stashes', ['stash', 'list']],
    ['Recent reflog entries', ['--no-pager', 'reflog', '-20', '--date=local']],
    ['Dangling/unreachable objects (if any)', ['fsck', '--full', '--no-reflogs', '--unreachable']],
  ] as const) {
    process.stdout.write(`${label}:\n`);
    try {
      const v = await git(repo, args);
      process.stdout.write(`${v.split('\n').slice(0, 80).join('\n')}\n`);
    } catch (e) {
      process.stdout.write(`${e instanceof Error ? e.message : String(e)}\n`);
    }
    process.stdout.write('\n');
  }
  process.stdout.write('This tool only inspects. It does not reset, checkout, prune, or delete.\n');
  return 0;
}
/** Inventory common project configuration and parse JSON outside dependency/build trees. */
export async function configCheckCommand(input?: string): Promise<number> {
  const repo = await requireProject(input);
  process.stdout.write(`Configuration inventory: ${repo}\n`);
  for (const f of [
    'package.json',
    'tsconfig.json',
    'playwright.config.ts',
    'playwright.config.js',
    'vitest.config.ts',
    'jest.config.ts',
  ])
    if (await exists(path.join(repo, f))) process.stdout.write(`[FOUND] ${f}\n`);
  let failed = false;
  const jsonFiles: string[] = [];
  const scan = async (directory: string, relative = ''): Promise<void> => {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (entry.isDirectory() && ['.git', 'node_modules', 'dist'].includes(entry.name)) continue;
      const childRelative = relative ? path.join(relative, entry.name) : entry.name;
      const childPath = path.join(directory, entry.name);
      if (entry.isDirectory()) await scan(childPath, childRelative);
      else if (entry.isFile() && entry.name.endsWith('.json')) jsonFiles.push(childRelative);
    }
  };
  await scan(repo);
  process.stdout.write('\nValidate tracked JSON files (excluding dependencies/build output):\n');
  for (const file of jsonFiles) {
    try {
      JSON.parse(await readFile(path.join(repo, file), 'utf8'));
      process.stdout.write(`[OK] ./${file}\n`);
    } catch {
      process.stdout.write(`[INVALID] ./${file}\n`);
      failed = true;
    }
  }
  return failed ? 1 : 0;
}
/** Inspect Vault prerequisites and local data-path metadata without opening records or secret values. */
export async function vaultIntegrityCommand(input?: string): Promise<number> {
  const repo = await requireProject(input);
  process.stdout.write(`Collector's Vault local integrity review: ${repo}\n`);
  for (const f of ['package.json', 'package-lock.json', 'tsconfig.json'])
    process.stdout.write(
      (await exists(path.join(repo, f))) ? `[OK] ${f}\n` : `[WARN] missing ${f}\n`,
    );
  for (const d of ['src', 'tests', 'infrastructure'])
    process.stdout.write(
      (await exists(path.join(repo, d)))
        ? `[OK] directory ${d}\n`
        : `[WARN] directory ${d} not found\n`,
    );
  if (await exists(path.join(repo, 'package.json'))) {
    const pkg = JSON.parse(await readFile(path.join(repo, 'package.json'), 'utf8')) as {
      scripts?: Record<string, string>;
    };
    for (const script of ['build', 'typecheck', 'test'])
      process.stdout.write(`[${pkg.scripts?.[script] ? 'OK' : 'WARN'}] npm script ${script}\n`);
  }
  process.stdout.write('\nPotential local catalog/data paths (names and sizes only):\n');
  for (const d of ['data', 'uploads', 'catalog', '.data']) {
    const f = path.join(repo, d);
    if (await exists(f))
      try {
        process.stdout.write((await output('du', ['-sh', d], repo)) + '\n');
      } catch {}
  }
  process.stdout.write(
    '\nTracked secret-like filenames (names only; contents are never printed):\n',
  );
  try {
    const trackedFiles = await git(repo, ['ls-files']);
    for (const file of trackedFiles.split('\n').filter(Boolean))
      if (/(^|\/)(\.env($|\.)|.*secret.*|.*credential.*|.*private.?key.*)/i.test(file))
        process.stdout.write(file + '\n');
  } catch {}
  process.stdout.write(
    '\nNo database records, uploads, or secret values were opened or changed.\n',
  );
  return 0;
}
