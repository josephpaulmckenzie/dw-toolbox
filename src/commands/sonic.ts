/**
 * Sonic screwdriver — point-and-buzz. The Doctor diagnoses; sonic acts.
 *
 * `dw sonic scan [SCOPE]` is read-only: numbered findings across the five
 * toolbox categories (git, aws, system, backup, diagnostics), each with
 * severity, evidence, and the fix named. `dw sonic fix [N|SCOPE]` walks
 * findings with a per-item yes/no and delegates to existing safe actions
 * only (git sync, angel snapshot, dalek exterminate, cyberman upgrade).
 * `dw sonic <target>` diagnoses one thing — a repo, angel, dalek,
 * cyberman, tardis, whisper, doctor, lan — and offers its fixes on the spot.
 * The system category also carries one aggregated LAN finding (drift or
 * a pinned device not answering) when `dw lan check` is not clean; LAN
 * drift is never auto-fixed, sonic only points at the router/private-MAC
 * cause and prints the pin + export updates.
 *
 * A dirty-worktree finding offers a guided commit instead: changed
 * files listed, Whisper pre-check on the repo (effective findings,
 * allowlist respected; any finding aborts with locations), a typed
 * commit message (empty aborts), git add -A + commit, then a separate
 * yes/no push prompt (current branch to its upstream only; detached
 * HEAD / no upstream refuses the push). Non-TTY prints the exact
 * commands and changes nothing.
 *
 * Never auto-fixed: secrets (point only), AWS/cloud changes,
 * force-push, merge, permanent delete. Mutating fixes require a TTY
 * yes (the typed commit message is the guided-commit yes); non-TTY
 * refuses with a clear message.
 *
 * Exit codes: scan 0 = no findings, 1 = findings; fix 0; unknown
 * target/scope 2. Portrait shows in help only; runs are clean.
 */
import { execFile } from 'node:child_process';
import { access, constants, readdir, statfs } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { promisify } from 'node:util';
import { syncProject } from '../core/sync.js';
import { findExecutable } from '../core/executable.js';
import { commandOutput } from '../core/command.js';
import { angelList, angelSnapshot } from './angel.js';
import { helpWithPortrait } from './banners.js';
import { cybermanChecks, cybermanCommand } from './cyberman.js';
import { exterminateDalek, formatBytes, scanDalek, type DalekReport } from './dalek.js';
import { checkLan, lanExportSnippet, type LanReport } from './lan.js';
import { whisperScanDetailed, type WhisperFinding, type WhisperScanResult } from './whisper.js';
import type { TardisCheckResult } from './tardis.js';

const execFileAsync = promisify(execFile);

export type SonicCategory = 'git' | 'aws' | 'system' | 'backup' | 'diagnostics';
export type SonicSeverity = 'high' | 'medium' | 'low';
export type SonicFixKind =
  'git-sync' | 'angel-snapshot' | 'dalek-exterminate' | 'cyberman-upgrade' | 'guided-commit';

export interface SonicFinding {
  /** Stable identity, used to verify a numbered finding still matches. */
  key: string;
  category: SonicCategory;
  severity: SonicSeverity;
  title: string;
  evidence: string;
  /** Named fix, or why there is no safe automatic fix. */
  fixLabel: string;
  fixKind?: SonicFixKind;
  /** Repo path for git-sync / guided-commit fixes. */
  repoPath?: string;
}

export interface SonicOptions {
  env?: NodeJS.ProcessEnv;
  home?: string;
  cwd?: string;
  now?: Date;
  write?: (text: string) => void;
  /** Force TTY behavior (tests). Defaults to stdin+stdout TTY. */
  isTTY?: boolean;
  /** Inject the yes/no prompt (tests). */
  ask?: (question: string) => Promise<boolean>;
  /** Inject the free-text prompt, e.g. guided-commit message (tests). */
  askText?: (question: string) => Promise<string>;
  /** Inject system probes (tests). */
  checks?: () => Promise<TardisCheckResult[]>;
  /** Inject Dalek scan summary (tests). */
  dalekScan?: () => Promise<Pick<DalekReport, 'items' | 'reclaimableBytes'>>;
  /** Inject Angel snapshot listing (tests). */
  snapshots?: () => Promise<{ name: string; createdAt: string }[]>;
  /** Inject Whisper sweep (tests). A bare findings array means no suppressions. */
  whisper?: (target: string) => Promise<WhisperFinding[] | WhisperScanResult>;
  /** Inject AWS identity probe (tests): true valid, false invalid, undefined skip. */
  awsIdentity?: () => Promise<boolean | undefined>;
  /** Inject LAN check report (tests); defaults to the real dw lan check. */
  lanCheck?: () => Promise<LanReport>;
  /** Inject disk usage percent for home (tests); undefined skips. */
  diskPercent?: () => Promise<number | undefined>;
  /** Inject Time Machine latest-backup age in ms (tests); undefined skips. */
  timeMachineAgeMs?: () => Promise<number | undefined>;
  /** Inject fix actions (tests). Each resolves an exit code. */
  actions?: Partial<Record<SonicFixKind, (finding: SonicFinding) => Promise<number>>>;
}

export const SONIC_SCOPES: readonly SonicCategory[] = [
  'git',
  'aws',
  'system',
  'backup',
  'diagnostics',
];
export const SONIC_TARGETS = [
  'angel',
  'dalek',
  'cyberman',
  'tardis',
  'whisper',
  'doctor',
  'lan',
] as const;

const SNAPSHOT_STALE_MS = 7 * 24 * 60 * 60 * 1000;
const TIME_MACHINE_STALE_MS = 7 * 24 * 60 * 60 * 1000;

/** Repo root for cross-repo scans: DW_SONIC_CODE_ROOT, else ~/Documents/Code. */
export function sonicCodeRoot(options: Pick<SonicOptions, 'env' | 'home'> = {}): string {
  const env = options.env ?? process.env;
  const home = options.home ?? env.HOME ?? os.homedir();
  return env.DW_SONIC_CODE_ROOT ?? path.join(home, 'Documents', 'Code');
}

async function git(
  repo: string,
  args: string[],
  env?: NodeJS.ProcessEnv,
): Promise<{ code: number; stdout: string; stderr: string }> {
  try {
    const result = await execFileAsync('git', args, {
      cwd: repo,
      encoding: 'utf8',
      timeout: 30_000,
      maxBuffer: 1024 * 1024,
      ...(env ? { env: { ...process.env, ...env } } : {}),
    });
    return { code: 0, stdout: result.stdout, stderr: result.stderr };
  } catch (error) {
    const failure = error as { code?: number | string; stdout?: string; stderr?: string };
    return {
      code: typeof failure.code === 'number' ? failure.code : 1,
      stdout: failure.stdout ?? '',
      stderr: failure.stderr ?? '',
    };
  }
}

async function listRepos(root: string): Promise<string[]> {
  let names: string[];
  try {
    names = await readdir(root);
  } catch {
    return [];
  }
  const repos: string[] = [];
  for (const name of names.sort()) {
    const full = path.join(root, name);
    const isRepo = await access(path.join(full, '.git'), constants.F_OK)
      .then(() => true)
      .catch(() => false);
    if (isRepo) repos.push(full);
  }
  return repos;
}

/** One repo's cross-repo summary: branch, dirt, upstream distance, flags. */
export interface RepoSummary {
  name: string;
  path: string;
  /** Branch name; undefined when HEAD is detached. */
  branch: string | undefined;
  detached: boolean;
  dirtyCount: number;
  hasRemote: boolean;
  /** True only when a remote exists, HEAD is on a branch, and it tracks nothing. */
  noUpstream: boolean;
  /** Commits ahead/behind upstream; undefined when not comparable. */
  ahead: number | undefined;
  behind: number | undefined;
}

/**
 * Summarize one repo read-only (shared by sonic git findings and
 * `dw doctor --all`, so the two never drift). Upstream distance is
 * only comparable with a remote and a checked-out branch.
 */
export async function repoSummary(repo: string): Promise<RepoSummary> {
  const branchResult = await git(repo, ['symbolic-ref', '--quiet', '--short', 'HEAD']);
  const branch = branchResult.code === 0 ? branchResult.stdout.trim() : '';
  const detached = !branch;

  const status = await git(repo, ['status', '--porcelain=v1', '--untracked-files=all']);
  const dirtyCount =
    status.code === 0 ? status.stdout.split('\n').filter((line) => line.trim()).length : 0;

  const remotes = await git(repo, ['remote']);
  const hasRemote = remotes.code === 0 && remotes.stdout.trim().length > 0;

  let noUpstream = false;
  let ahead: number | undefined;
  let behind: number | undefined;
  if (hasRemote && !detached) {
    const upstream = await git(repo, ['rev-list', '--left-right', '--count', 'HEAD...@{upstream}']);
    if (upstream.code !== 0) {
      noUpstream = true;
    } else {
      const [aheadText, behindText] = upstream.stdout.trim().split(/\s+/);
      ahead = Number(aheadText ?? 0);
      behind = Number(behindText ?? 0);
    }
  }

  return {
    name: path.basename(repo),
    path: repo,
    branch: detached ? undefined : branch,
    detached,
    dirtyCount,
    hasRemote,
    noUpstream,
    ahead,
    behind,
  };
}

/** Summarize every git repo directly under root (missing root = none). */
export async function repoSummaries(root: string): Promise<RepoSummary[]> {
  const repos = await listRepos(root);
  return Promise.all(repos.map((repo) => repoSummary(repo)));
}

async function gitFindings(repo: string): Promise<SonicFinding[]> {
  const summary = await repoSummary(repo);
  const { name, detached, dirtyCount } = summary;
  const findings: SonicFinding[] = [];
  const add = (finding: Omit<SonicFinding, 'category'>): void => {
    findings.push({ category: 'git', ...finding });
  };

  if (detached) {
    add({
      key: `git:${name}:detached`,
      severity: 'high',
      title: `${name}: detached HEAD`,
      evidence: 'HEAD is not on a branch; new commits could be lost.',
      fixLabel: 'no safe automatic fix — check out a branch yourself (dw git recovery)',
    });
  }

  if (dirtyCount > 0) {
    add({
      key: `git:${name}:dirty`,
      severity: 'medium',
      title: `${name}: dirty worktree`,
      evidence: `${dirtyCount} changed/untracked path(s) on ${detached ? 'detached HEAD' : summary.branch}.`,
      fixLabel:
        'guided commit: dw sonic fix N lists changes, Whisper-checks the repo, ' +
        'asks for your commit message, commits, then asks separately about pushing',
      fixKind: 'guided-commit',
      repoPath: repo,
    });
  }

  if (!summary.hasRemote) {
    add({
      key: `git:${name}:no-remote`,
      severity: 'medium',
      title: `${name}: no remote`,
      evidence: 'No git remote configured; this repo exists only on this machine.',
      fixLabel: 'no safe automatic fix — add a remote yourself',
    });
  } else if (summary.noUpstream) {
    add({
      key: `git:${name}:no-upstream`,
      severity: 'low',
      title: `${name}: no upstream branch`,
      evidence: `Branch ${summary.branch} does not track a remote branch.`,
      fixLabel: 'no safe automatic fix — set upstream yourself (dw git check)',
    });
  } else if (summary.behind !== undefined && summary.ahead !== undefined) {
    const { ahead, behind } = summary;
    if (behind > 0) {
      const fixable = dirtyCount === 0;
      add({
        key: `git:${name}:behind`,
        severity: 'medium',
        title: `${name}: behind upstream`,
        evidence: `${behind} commit(s) behind upstream${ahead > 0 ? `, ${ahead} ahead` : ''}${fixable ? ', worktree clean' : ', worktree dirty'}.`,
        fixLabel: fixable
          ? `dw git sync ${repo} (fetch, rebase, cc-update, push)`
          : 'clean the worktree first, then dw git sync',
        ...(fixable ? { fixKind: 'git-sync' as const, repoPath: repo } : {}),
      });
    } else if (ahead > 0) {
      add({
        key: `git:${name}:ahead`,
        severity: 'low',
        title: `${name}: ahead of upstream`,
        evidence: `${ahead} commit(s) not pushed yet.`,
        fixLabel: `push when ready: dw git sync ${repo}`,
      });
    }
  }

  const whitespace: string[] = [];
  for (const args of [
    ['diff', '--check'],
    ['diff', '--cached', '--check'],
  ]) {
    const check = await git(repo, args);
    if (check.code !== 0) {
      whitespace.push(...check.stdout.split('\n').filter((line) => line.trim()));
    }
  }
  if (whitespace.length > 0) {
    add({
      key: `git:${name}:whitespace`,
      severity: 'low',
      title: `${name}: whitespace errors`,
      evidence: `${whitespace.length} line(s) flagged by git diff --check.`,
      fixLabel: 'no automatic fix — edit the flagged lines (dw git check)',
    });
  }
  return findings;
}

async function awsFindings(options: SonicOptions): Promise<SonicFinding[]> {
  const probe =
    options.awsIdentity ??
    (async (): Promise<boolean | undefined> => {
      if (!(await findExecutable('aws'))) return undefined; // skip gracefully
      try {
        await commandOutput('aws', ['sts', 'get-caller-identity', '--output', 'json'], {
          timeoutMs: 5_000,
        });
        return true;
      } catch {
        return false;
      }
    });
  const valid = await probe().catch(() => undefined);
  if (valid !== false) return [];
  return [
    {
      key: 'aws:identity',
      category: 'aws',
      severity: 'medium',
      title: 'AWS identity not valid',
      evidence: 'aws sts get-caller-identity failed (bounded 5s probe).',
      fixLabel: 'no automatic fix — sonic never changes cloud credentials (dw aws whoami)',
    },
  ];
}

/**
 * One aggregated LAN finding, only when the pinned-device board is not
 * clean (drift or not answering). Never auto-fixed: the fix label points
 * at the router reservation / private Wi-Fi MAC and prints the pin +
 * export updates to run by hand.
 */
async function lanFindings(options: SonicOptions): Promise<SonicFinding[]> {
  const env = options.env ?? process.env;
  const home = options.home ?? env.HOME ?? os.homedir();
  const report = await (options.lanCheck ? options.lanCheck() : checkLan({ env, home })).catch(
    () => undefined,
  );
  if (!report || report.ok) return [];

  const problems = report.devices.filter((device) => !device.answering || device.drifts.length > 0);
  const evidence = problems
    .map((device) =>
      device.drifts.length > 0
        ? `${device.name} DRIFT (${device.drifts.map((drift) => drift.evidence).join('; ')})`
        : `${device.name} not answering at ${device.expectedIp}`,
    )
    .join('; ');
  const updates: string[] = [];
  for (const device of problems) {
    const foundIp = device.drifts.find((drift) => drift.foundIp)?.foundIp;
    if (foundIp) {
      updates.push(`dw lan expect ${device.name} ${foundIp}`);
      const snippet = lanExportSnippet(device.name, foundIp);
      if (snippet) updates.push(snippet);
    } else if (device.drifts.some((drift) => drift.kind === 'env-mismatch')) {
      const snippet = lanExportSnippet(device.name, device.expectedIp);
      if (snippet) updates.push(snippet);
    }
  }
  return [
    {
      key: 'system:lan',
      category: 'system',
      severity: 'medium',
      title: 'LAN pinned device drift / not answering',
      evidence: `${report.answering}/${report.total} answering, ${report.driftDevices} drift — ${evidence}.`,
      fixLabel:
        'no automatic fix — check the router reservation / private Wi-Fi MAC (dw lan check)' +
        (updates.length > 0 ? `; if the new address is right: ${updates.join(' && ')}` : ''),
    },
  ];
}

async function systemFindings(options: SonicOptions): Promise<SonicFinding[]> {
  const env = options.env ?? process.env;
  const home = options.home ?? env.HOME ?? os.homedir();
  const findings: SonicFinding[] = [];

  const systems = await (options.checks ? options.checks() : cybermanChecks(env)).catch(
    () => undefined,
  );
  if (systems) {
    for (const system of systems) {
      if (system.ok !== false) continue;
      const isCommandCenter = /command center/i.test(system.name);
      findings.push({
        key: `system:${system.name}`,
        category: 'system',
        severity: 'medium',
        title: `${system.name} not answering`,
        evidence: system.detail,
        fixLabel: isCommandCenter
          ? 'dw cyberman upgrade (runs ~/bin/cc-update)'
          : 'no safe automatic fix — check the device (dw cyberman)',
        ...(isCommandCenter ? { fixKind: 'cyberman-upgrade' as const } : {}),
      });
    }
  }

  const diskPercent =
    options.diskPercent ??
    (async (): Promise<number | undefined> => {
      try {
        const info = await statfs(home);
        if (info.blocks === 0) return undefined;
        return Math.round((1 - info.bavail / info.blocks) * 100);
      } catch {
        return undefined;
      }
    });
  const percent = await diskPercent().catch(() => undefined);
  if (percent !== undefined && percent >= 90) {
    findings.push({
      key: 'system:disk',
      category: 'system',
      severity: percent >= 95 ? 'high' : 'medium',
      title: 'Disk pressure',
      evidence: `Home filesystem is ${percent}% full.`,
      fixLabel: 'reclaim space with dw dalek scan, then dw dalek exterminate',
    });
  }

  const timeMachineAge =
    options.timeMachineAgeMs ??
    (async (): Promise<number | undefined> => {
      if (process.platform !== 'darwin') return undefined;
      try {
        const latest = await commandOutput('tmutil', ['latestbackup'], { timeoutMs: 5_000 });
        const match = /(\d{4}-\d{2}-\d{2})-(\d{6})/.exec(latest);
        if (!match) return undefined;
        const stamp = `${match[1]}T${match[2]!.slice(0, 2)}:${match[2]!.slice(2, 4)}:${match[2]!.slice(4, 6)}`;
        const when = Date.parse(stamp);
        return Number.isNaN(when) ? undefined : Date.now() - when;
      } catch {
        return undefined;
      }
    });
  findings.push(...(await lanFindings(options)));

  const tmAge = await timeMachineAge().catch(() => undefined);
  if (tmAge !== undefined && tmAge > TIME_MACHINE_STALE_MS) {
    findings.push({
      key: 'system:time-machine',
      category: 'system',
      severity: 'medium',
      title: 'Time Machine backup is stale',
      evidence: `Latest backup is ${Math.round(tmAge / 86400000)}d old.`,
      fixLabel: 'no automatic fix — connect the backup disk (dw mac backup)',
    });
  }
  return findings;
}

async function backupFindings(
  options: SonicOptions,
  only?: 'angel' | 'dalek',
): Promise<SonicFinding[]> {
  const env = options.env ?? process.env;
  const home = options.home ?? env.HOME ?? os.homedir();
  const now = options.now ?? new Date();
  const findings: SonicFinding[] = [];

  if (only !== 'dalek') {
    const snapshots = await (options.snapshots ? options.snapshots() : angelList({ home })).catch(
      () => undefined,
    );
    if (snapshots) {
      const latest = snapshots[0];
      if (!latest) {
        findings.push({
          key: 'backup:angel-none',
          category: 'backup',
          severity: 'high',
          title: 'No Angel snapshots yet',
          evidence: "Don't blink — nothing is captured if files disappear.",
          fixLabel: 'dw angel snapshot',
          fixKind: 'angel-snapshot',
        });
      } else {
        const created = Date.parse(latest.createdAt);
        const ageMs = Number.isNaN(created) ? undefined : now.getTime() - created;
        if (ageMs !== undefined && ageMs > SNAPSHOT_STALE_MS) {
          findings.push({
            key: 'backup:angel-stale',
            category: 'backup',
            severity: 'medium',
            title: 'Angel snapshot is stale',
            evidence: `Latest snapshot ${latest.name} is ${Math.round(ageMs / 86400000)}d old.`,
            fixLabel: 'dw angel snapshot',
            fixKind: 'angel-snapshot',
          });
        }
      }
    }
  }

  if (only !== 'angel') {
    const dalek = await (options.dalekScan ? options.dalekScan() : scanDalek({ home })).catch(
      () => undefined,
    );
    if (dalek && dalek.items.length > 0) {
      findings.push({
        key: 'backup:dalek-junk',
        category: 'backup',
        severity: 'low',
        title: 'Dalek found reclaimable junk',
        evidence: `${formatBytes(dalek.reclaimableBytes)} across ${dalek.items.length} item(s).`,
        fixLabel: 'dw dalek exterminate (dry-run preview, then Trash only)',
        fixKind: 'dalek-exterminate',
      });
    }
  }
  return findings;
}

async function diagnosticsFindings(options: SonicOptions): Promise<SonicFinding[]> {
  const cwd = options.cwd ?? process.cwd();
  const isRepo = await access(path.join(cwd, '.git'), constants.F_OK)
    .then(() => true)
    .catch(() => false);
  if (!isRepo) return [];
  let swept: WhisperScanResult;
  try {
    // Effective (post-allowlist) findings: allowed false positives do
    // not raise a sonic finding; the suppressed count rides along.
    const result = options.whisper
      ? await options.whisper(cwd)
      : await whisperScanDetailed(cwd, {
          ...(options.env ? { env: options.env } : {}),
          ...(options.home ? { home: options.home } : {}),
        });
    swept = Array.isArray(result) ? { findings: result, suppressed: 0, stale: 0 } : result;
  } catch (error) {
    // A corrupt allowlist (or any sweep failure) is reported, never
    // silently treated as clean.
    return [
      {
        key: 'diagnostics:whisper',
        category: 'diagnostics',
        severity: 'high',
        title: 'Whisper sweep unavailable',
        evidence: error instanceof Error ? error.message : String(error),
        fixLabel: 'fix the Whisper allowlist/config, then dw whisper scan',
      },
    ];
  }
  if (swept.findings.length === 0) return [];
  const notes = [
    swept.suppressed > 0 ? `${swept.suppressed} suppressed by allowlist.` : '',
    swept.stale > 0
      ? `${swept.stale} stale allowlist entr${swept.stale === 1 ? 'y' : 'ies'} — line changed since allowed.`
      : '',
  ]
    .filter(Boolean)
    .join(' ');
  return [
    {
      key: 'diagnostics:whisper',
      category: 'diagnostics',
      severity: 'high',
      title: 'Whisper Men found possible leaked secrets',
      evidence:
        `${swept.findings.length} finding(s) in ${cwd} — values never shown.` +
        (notes ? ` ${notes}` : ''),
      fixLabel: 'no automatic fix — sonic only points at secrets (dw whisper scan)',
    },
  ];
}

/** What a scan covers: everything, one category, one repo, or one roster target. */
export type SonicSelection =
  | { kind: 'all' }
  | { kind: 'category'; category: SonicCategory }
  | { kind: 'repo'; repoPath: string }
  | { kind: 'target'; target: (typeof SONIC_TARGETS)[number] };

/** Collect findings for a selection. Read-only; sections fail soft. */
export async function sonicScan(
  selection: SonicSelection,
  options: SonicOptions = {},
): Promise<SonicFinding[]> {
  const collect = async (category: SonicCategory): Promise<SonicFinding[]> => {
    switch (category) {
      case 'git': {
        const repos = await listRepos(sonicCodeRoot(options));
        const perRepo = await Promise.all(repos.map((repo) => gitFindings(repo)));
        return perRepo.flat();
      }
      case 'aws':
        return awsFindings(options);
      case 'system':
        return systemFindings(options);
      case 'backup':
        return backupFindings(options);
      case 'diagnostics':
        return diagnosticsFindings(options);
    }
  };

  if (selection.kind === 'all') {
    const perCategory = await Promise.all(SONIC_SCOPES.map((category) => collect(category)));
    return perCategory.flat();
  }
  if (selection.kind === 'category') return collect(selection.category);
  if (selection.kind === 'repo') return gitFindings(selection.repoPath);
  switch (selection.target) {
    case 'angel':
      return backupFindings(options, 'angel');
    case 'dalek':
      return backupFindings(options, 'dalek');
    case 'cyberman':
    case 'tardis':
      return systemFindings(options);
    case 'whisper':
      return diagnosticsFindings(options);
    case 'lan':
      return lanFindings(options);
    case 'doctor':
      return sonicScan({ kind: 'all' }, options);
  }
}

/** Render numbered findings: severity, evidence, fix named. */
export function renderFindings(findings: SonicFinding[], heading: string): string {
  if (findings.length === 0) {
    return `${heading}\n\nNo findings — sonic hums contentedly. Nothing to fix.\n`;
  }
  const lines = [heading, ''];
  findings.forEach((finding, index) => {
    lines.push(
      `[${index + 1}] (${finding.severity}) ${finding.title}`,
      `    ${finding.evidence}`,
      `    Fix: ${finding.fixLabel}`,
    );
  });
  lines.push('', 'Point sonic at one: dw sonic fix N   (re-scans first, asks before acting)');
  return lines.join('\n') + '\n';
}

function defaultAsk(write: (text: string) => void): (question: string) => Promise<boolean> {
  return async (question: string): Promise<boolean> => {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    try {
      const answer = await rl.question(`${question} [y/N] `);
      return /^y(es)?$/i.test(answer.trim());
    } finally {
      rl.close();
      void write;
    }
  };
}

async function runFixAction(
  finding: SonicFinding,
  options: SonicOptions,
  ask: (question: string) => Promise<boolean>,
  write: (text: string) => void,
): Promise<number> {
  const injected = finding.fixKind ? options.actions?.[finding.fixKind] : undefined;
  if (injected) return injected(finding);
  const env = options.env ?? process.env;
  const home = options.home ?? env.HOME ?? os.homedir();
  switch (finding.fixKind) {
    case 'git-sync':
      await syncProject(finding.repoPath ? { projectPath: finding.repoPath } : {});
      write('Sync completed successfully.\n');
      return 0;
    case 'angel-snapshot':
      // Angel's own secret pre-scan asks an extra explicit yes if the
      // snapshot source whispers; sonic never bypasses it.
      await angelSnapshot(undefined, { home, ask, isTTY: true });
      return 0;
    case 'dalek-exterminate': {
      const categories = ['screenshots', 'downloads', 'duplicates', 'caches'] as const;
      await exterminateDalek([...categories], false, { home });
      const confirmed = await ask('Exterminate the previewed junk to Trash?');
      if (!confirmed) {
        write('Skipped — nothing moved.\n');
        return 0;
      }
      await exterminateDalek([...categories], true, { home });
      return 0;
    }
    case 'cyberman-upgrade':
      return cybermanCommand(['upgrade'], { home, env, write });
    default:
      return 0;
  }
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

/** Exact guided-commit commands, printed when there is no terminal. */
export function guidedCommitCommands(repo: string): string[] {
  const at = `git -C ${shellQuote(repo)}`;
  return [
    `${at} status --short`,
    `dw whisper scan ${shellQuote(repo)}`,
    `${at} add -A`,
    `${at} commit -m '<your commit message>'`,
    `${at} push   # only if you want to push, current branch to its upstream`,
  ];
}

function defaultAskText(): (question: string) => Promise<string> {
  return async (question: string): Promise<string> => {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    try {
      return await rl.question(question);
    } finally {
      rl.close();
    }
  };
}

/**
 * Guided commit for a dirty-repo finding. Lists changed files, runs
 * the Whisper pre-check on the repo (effective findings; allowlist
 * respected; any finding aborts before anything is staged), prompts
 * for the commit message (empty aborts), git add -A + commit, then a
 * separate yes/no push prompt. Push is the current branch to its
 * upstream only (plain `git push`); detached HEAD or no upstream
 * refuses the push with a message. Non-TTY prints the exact commands
 * and changes nothing. Returns true when the finding is addressed
 * (committed; push declined/refused still counts — the dirt is gone).
 */
export async function guidedCommit(
  finding: SonicFinding,
  options: SonicOptions = {},
): Promise<boolean> {
  const write = options.write ?? ((text: string) => void process.stdout.write(text));
  const isTTY = options.isTTY ?? Boolean(process.stdin.isTTY && process.stdout.isTTY);
  const repo = finding.repoPath;
  if (!repo) {
    write(`${finding.title} — no repo path recorded; nothing changed.\n`);
    return false;
  }
  if (!isTTY) {
    write(
      `${finding.title} — guided commit needs a terminal (Whisper pre-check, ` +
        'your commit message, separate push yes). Nothing was changed. ' +
        'Exact commands to run yourself:\n' +
        guidedCommitCommands(repo)
          .map((command) => `  ${command}\n`)
          .join(''),
    );
    return false;
  }
  const ask = options.ask ?? defaultAsk(write);
  const askText = options.askText ?? defaultAskText();

  const status = await git(repo, ['status', '--porcelain=v1', '--untracked-files=all']);
  const changed = status.stdout.split('\n').filter((line) => line.trim());
  if (status.code !== 0 || changed.length === 0) {
    write(`${finding.title} — worktree is clean now; nothing to commit.\n`);
    return true;
  }
  write(`Changed files in ${repo}:\n${changed.map((line) => `  ${line}\n`).join('')}`);

  let swept: WhisperScanResult;
  try {
    const result = options.whisper
      ? await options.whisper(repo)
      : await whisperScanDetailed(repo, {
          ...(options.env ? { env: options.env } : {}),
          ...(options.home ? { home: options.home } : {}),
        });
    swept = Array.isArray(result) ? { findings: result, suppressed: 0, stale: 0 } : result;
  } catch (error) {
    write(
      'Whisper pre-check unavailable — guided commit aborted, nothing staged. ' +
        `${error instanceof Error ? error.message : String(error)}\n`,
    );
    return false;
  }
  if (swept.findings.length > 0) {
    write(
      `Whisper pre-check found ${swept.findings.length} possible secret(s) — ` +
        'guided commit aborted, nothing staged. Locations (values never shown):\n' +
        swept.findings.map((hit) => `  ${hit.file}:${hit.line} (${hit.type})\n`).join('') +
        'Fix or allowlist them (dw whisper scan / dw whisper allow), then re-run.\n',
    );
    return false;
  }
  write(
    'Whisper pre-check clean' +
      (swept.suppressed > 0 ? ` (${swept.suppressed} suppressed by allowlist)` : '') +
      '.\n',
  );

  const message = (await askText('Commit message (empty aborts): ')).trim();
  if (!message) {
    write('Empty commit message — aborted, nothing staged or committed.\n');
    return false;
  }
  const add = await git(repo, ['add', '-A'], options.env);
  if (add.code !== 0) {
    write(`git add -A failed — nothing committed.\n${add.stderr}`);
    return false;
  }
  const commit = await git(repo, ['commit', '-m', message], options.env);
  if (commit.code !== 0) {
    write(
      `git commit failed — changes are staged, nothing committed.\n${commit.stdout}${commit.stderr}`,
    );
    return false;
  }
  write(`Committed in ${repo}: ${message}\n${commit.stdout}`);

  const summary = await repoSummary(repo);
  if (summary.detached) {
    write('Push refused: detached HEAD — sonic only pushes a branch to its upstream.\n');
    return true;
  }
  if (!summary.hasRemote || summary.noUpstream) {
    write(
      `Push refused: branch ${summary.branch} has no upstream — ` +
        'set one yourself (git push -u origin ' +
        `${summary.branch}), sonic will not guess.\n`,
    );
    return true;
  }
  const push = await ask(`Push ${summary.branch} to its upstream now?`);
  if (!push) {
    write('Not pushed — commit stays local until you push.\n');
    return true;
  }
  const pushed = await git(repo, ['push'], options.env);
  if (pushed.code !== 0) {
    write(`git push failed — commit is local.\n${pushed.stdout}${pushed.stderr}`);
    return false;
  }
  write(`Pushed ${summary.branch} to its upstream.\n${pushed.stderr}`);
  return true;
}

/**
 * Walk findings with a per-item yes/no, delegating to safe actions.
 * Findings without a safe fix are reported, never acted on.
 * Returns how many findings remain unaddressed.
 */
export async function sonicFixFindings(
  findings: SonicFinding[],
  options: SonicOptions = {},
): Promise<number> {
  const write = options.write ?? ((text: string) => void process.stdout.write(text));
  const isTTY = options.isTTY ?? Boolean(process.stdin.isTTY && process.stdout.isTTY);
  const ask = options.ask ?? defaultAsk(write);
  let remaining = 0;
  for (const [index, finding] of findings.entries()) {
    if (finding.fixKind === 'guided-commit') {
      // The typed commit message is the yes; non-TTY prints commands.
      const injected = options.actions?.['guided-commit'];
      const addressed = injected
        ? isTTY && (await injected(finding)) === 0
        : await guidedCommit(finding, options);
      if (!addressed) remaining += 1;
      continue;
    }
    if (!finding.fixKind) {
      write(`[${index + 1}] ${finding.title} — ${finding.fixLabel}\n`);
      remaining += 1;
      continue;
    }
    if (!isTTY) {
      write(
        `[${index + 1}] ${finding.title} — fix available (${finding.fixLabel}), ` +
          'but sonic will not mutate without a terminal yes. Re-run in a terminal.\n',
      );
      remaining += 1;
      continue;
    }
    const yes = await ask(`[${index + 1}] ${finding.title}. Fix: ${finding.fixLabel}?`);
    if (!yes) {
      write('Skipped.\n');
      remaining += 1;
      continue;
    }
    const code = await runFixAction(finding, options, ask, write);
    if (code !== 0) {
      write(`Fix exited ${code} — leaving the finding in place.\n`);
      remaining += 1;
    }
  }
  return remaining;
}

const SONIC_HELP = [
  'Usage: dw sonic scan [SCOPE]',
  '       dw sonic fix [N|SCOPE]',
  '       dw sonic <target>',
  '',
  'Sonic screwdriver — point-and-buzz. The Doctor diagnoses; sonic acts.',
  '',
  'scan [SCOPE]   Read-only numbered findings across the toolbox: git',
  '               (every repo in ~/Documents/Code: dirty, behind/ahead,',
  '               no remote, detached HEAD, whitespace), aws identity,',
  '               system (Cyberman systems, LAN pinned-device drift,',
  '               disk, Time Machine), backup (Angel snapshot age,',
  '               Dalek junk), diagnostics',
  '               (Whisper count). SCOPE is git|aws|system|backup|',
  '               diagnostics or a repo name. Exit 0 clean, 1 findings.',
  'fix [N|SCOPE]  Re-scan, then walk findings with a per-item yes/no,',
  '               delegating to existing safe actions only: dw git',
  '               sync, dw angel snapshot, dw dalek exterminate',
  '               (dry-run preview first), dw cyberman upgrade.',
  '               A dirty-repo finding offers a guided commit:',
  '               changed files listed, Whisper pre-check on the',
  '               repo (effective findings, allowlist respected;',
  '               any finding aborts with locations), your typed',
  '               commit message (empty aborts), git add -A +',
  '               commit, then a separate yes/no push prompt',
  '               (current branch to its upstream only; detached',
  '               HEAD / no upstream refuses the push). Non-TTY',
  '               prints the exact commands and changes nothing.',
  '               fix N acts on numbered finding N from a fresh scan',
  '               and refuses if it no longer matches. Mutating fixes',
  '               need a terminal yes; non-TTY refuses.',
  '<target>       Point at one thing: a repo name, angel, dalek,',
  '               cyberman, tardis, whisper, doctor, or lan. Diagnoses',
  '               just that and offers its fixes on the spot. lan is',
  '               point-only: drift fixes are router/private-MAC work',
  '               plus dw lan expect and the printed export update.',
  '',
  'Never auto-fixed: secrets (sonic only points), AWS/cloud changes,',
  'force-push, merge, permanent delete. Sonic never commits without',
  'your typed message, and never pushes without its own yes.',
  'Angel snapshots taken by sonic still run the Whisper secret',
  'pre-scan and ask an extra explicit yes if the source whispers.',
  'Repo root defaults to ~/Documents/Code (DW_SONIC_CODE_ROOT).',
  'Portrait in help only; sonic runs clean. No sound, no animation.',
].join('\n');

export { SONIC_HELP };

async function resolveSelection(
  word: string | undefined,
  options: SonicOptions,
): Promise<SonicSelection | undefined> {
  if (!word) return { kind: 'all' };
  if ((SONIC_SCOPES as readonly string[]).includes(word)) {
    return { kind: 'category', category: word as SonicCategory };
  }
  if ((SONIC_TARGETS as readonly string[]).includes(word)) {
    return { kind: 'target', target: word as (typeof SONIC_TARGETS)[number] };
  }
  const repos = await listRepos(sonicCodeRoot(options));
  const repo = repos.find((candidate) => path.basename(candidate) === word);
  if (repo) return { kind: 'repo', repoPath: repo };
  return undefined;
}

function unknownWord(word: string, write: (text: string) => void): number {
  write(
    `Unknown sonic target/scope: ${word}\n` +
      `Scopes: ${SONIC_SCOPES.join(', ')} (or a repo name in ~/Documents/Code)\n` +
      `Targets: ${SONIC_TARGETS.join(', ')}\n${SONIC_HELP}\n`,
  );
  return 2;
}

/** CLI entry: dw sonic scan|fix|<target>. */
export async function sonicCommand(args: string[], options: SonicOptions = {}): Promise<number> {
  const write = options.write ?? ((text: string) => void process.stdout.write(text));
  const [first, second, ...extra] = args.filter(
    (arg) => arg !== '--quiet' && arg !== '--no-animation',
  );

  if (!first || first === 'scan') {
    if (first === 'scan' && (second === '--help' || second === '-h')) {
      write(helpWithPortrait('sonic', SONIC_HELP, options.isTTY));
      return 0;
    }
    if (extra.length > 0) return unknownWord(extra[0]!, write);
    const selection = await resolveSelection(first === 'scan' ? second : undefined, options);
    if (!selection) return unknownWord(second!, write);
    const findings = await sonicScan(selection, options);
    write(renderFindings(findings, 'SONIC SCAN — read-only, nothing changed.'));
    return findings.length === 0 ? 0 : 1;
  }

  if (first === '--help' || first === '-h' || first === 'help') {
    write(helpWithPortrait('sonic', SONIC_HELP, options.isTTY));
    return 0;
  }

  if (first === 'fix') {
    if (extra.length > 0) return unknownWord(extra[0]!, write);
    if (second !== undefined && /^\d+$/.test(second)) {
      // Numbered finding from a fresh scan; refuse if it no longer matches.
      const findings = await sonicScan({ kind: 'all' }, options);
      const index = Number(second) - 1;
      const finding = findings[index];
      if (!finding) {
        write(
          `Finding [${second}] no longer matches a fresh scan ` +
            `(${findings.length} finding(s) now). Nothing was changed — ` +
            'run dw sonic scan and point at a current number.\n',
        );
        return 0;
      }
      write(renderFindings([finding], `SONIC FIX [${second}] — fresh scan confirms:`));
      await sonicFixFindings([finding], options);
      return 0;
    }
    const selection = await resolveSelection(second, options);
    if (!selection) return unknownWord(second!, write);
    const findings = await sonicScan(selection, options);
    write(renderFindings(findings, 'SONIC FIX — fresh scan:'));
    await sonicFixFindings(findings, options);
    return 0;
  }

  // Point-and-buzz: dw sonic <target>
  if (second !== undefined) return unknownWord(second, write);
  const selection = await resolveSelection(first, options);
  if (!selection) return unknownWord(first, write);
  const findings = await sonicScan(selection, options);
  write(renderFindings(findings, `SONIC — pointed at ${first}:`));
  if (findings.length === 0) return 0;
  const remaining = await sonicFixFindings(findings, options);
  return remaining === 0 ? 0 : 1;
}
