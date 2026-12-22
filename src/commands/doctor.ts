/**
 * The Doctor — boss command. Everything goes through him.
 *
 * `dw doctor [PATH]` is the legacy prerequisite/integration check,
 * unchanged. `dw doctor` with no path runs that same check for the
 * default project (CV_PROJECT_DIR, then cwd) and then conducts the
 * whole roster as one checkup: Cyberman systems, Dalek junk summary,
 * latest Weeping Angel snapshot, Whisper sweep of the current repo,
 * and a verdict. All roster sections are read-only, short-timeout,
 * and never fatal — a section that fails reports itself unavailable
 * and becomes an attention item instead of crashing the checkup.
 * `dw doctor --all` adds a cross-repo summary of every git repo in
 * ~/Documents/Code (DW_SONIC_CODE_ROOT overrides, same convention as
 * sonic, whose repo-summary helpers it reuses): branch, dirty count,
 * behind/ahead upstream, no-remote/no-upstream/detached flags, and a
 * totals line. The verdict logic is unchanged by --all.
 *
 * Exit code stays 0 in both modes, exactly like the legacy doctor:
 * this is a diagnostic report, not a gate, so scripts that already
 * call `dw doctor` see no behavior change. The verdict line carries
 * the health signal.
 *
 * No portrait: the Doctor is the boss, not an enemy, and roster
 * portraits live in help only anyway. Execution runs without art.
 */
import { access } from 'node:fs/promises';
import { constants } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { doctorCommand } from './system.js';
import { cybermanChecks } from './cyberman.js';
import { formatBytes, scanDalek, type DalekReport } from './dalek.js';
import { angelList, type AngelManifest } from './angel.js';
import { whisperScanDetailed, type WhisperFinding, type WhisperScanResult } from './whisper.js';
import { repoSummaries, sonicCodeRoot, type RepoSummary } from './sonic.js';
import type { TardisCheckResult } from './tardis.js';

export interface DoctorOptions {
  env?: NodeJS.ProcessEnv;
  home?: string;
  cwd?: string;
  now?: Date;
  write?: (text: string) => void;
  /** Inject the legacy prerequisite check (tests). */
  legacyDoctor?: (project: string) => Promise<number>;
  /** Inject Cyberman system checks instead of probing (tests). */
  checks?: () => Promise<TardisCheckResult[]>;
  /** Inject the Dalek scan summary (tests). */
  dalekScan?: () => Promise<Pick<DalekReport, 'items' | 'reclaimableBytes'>>;
  /** Inject Angel snapshot listing (tests). */
  snapshots?: () => Promise<AngelManifest[]>;
  /** Inject the Whisper sweep (tests). A bare findings array means no suppressions. */
  whisper?: (target: string) => Promise<WhisperFinding[] | WhisperScanResult>;
  /** Inject cross-repo summaries for --all (tests). */
  repos?: () => Promise<RepoSummary[]>;
}

/** Snapshot older than this earns an attention item. */
const SNAPSHOT_STALE_MS = 7 * 24 * 60 * 60 * 1000;

function formatAge(ageMs: number): string {
  if (ageMs < 60 * 60 * 1000) return `${Math.max(1, Math.round(ageMs / 60000))}m old`;
  if (ageMs < 24 * 60 * 60 * 1000) return `${Math.round(ageMs / 3600000)}h old`;
  return `${Math.round(ageMs / 86400000)}d old`;
}

export interface DoctorVerdict {
  healthy: boolean;
  attention: string[];
}

/**
 * Verdict logic, kept simple and explicit: healthy means every
 * Cyberman system answering, an Angel snapshot no older than a week,
 * and a clean Whisper sweep (or no repo to sweep). Dalek junk is
 * reported but never makes the verdict unhealthy — junk is normal.
 */
export function doctorVerdict(input: {
  systems: TardisCheckResult[] | undefined;
  latestSnapshot: AngelManifest | undefined;
  snapshotAgeMs: number | undefined;
  whisperFindings: number | undefined;
  sectionErrors: string[];
}): DoctorVerdict {
  const attention: string[] = [...input.sectionErrors];
  if (input.systems) {
    for (const system of input.systems) {
      if (system.ok === false) attention.push(`${system.name} not answering`);
    }
  }
  if (!input.latestSnapshot) {
    attention.push("no Angel snapshots yet — don't blink (dw angel snapshot)");
  } else if (input.snapshotAgeMs !== undefined && input.snapshotAgeMs > SNAPSHOT_STALE_MS) {
    attention.push(
      `latest Angel snapshot is ${formatAge(input.snapshotAgeMs)} (dw angel snapshot)`,
    );
  }
  if (input.whisperFindings !== undefined && input.whisperFindings > 0) {
    attention.push(
      `${input.whisperFindings} possible leaked secret(s) whispered (dw whisper scan)`,
    );
  }
  return { healthy: attention.length === 0, attention };
}

async function settle<T>(promise: Promise<T>): Promise<{ value?: T; error?: string }> {
  try {
    return { value: await promise };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

function upstreamLabel(summary: RepoSummary): string {
  if (!summary.hasRemote) return 'no remote';
  if (summary.detached) return 'upstream not checked (detached)';
  if (summary.noUpstream || summary.ahead === undefined || summary.behind === undefined) {
    return 'no upstream';
  }
  if (summary.ahead === 0 && summary.behind === 0) return 'even with upstream';
  if (summary.behind > 0 && summary.ahead > 0) {
    return `${summary.behind} behind, ${summary.ahead} ahead of upstream`;
  }
  return summary.behind > 0
    ? `${summary.behind} behind upstream`
    : `${summary.ahead} ahead of upstream`;
}

/** Cross-repo section lines for --all: per-repo summary plus totals. */
export function renderRepoSummaries(summaries: RepoSummary[], root: string): string[] {
  const lines = ['', `Cross-repo checkup (${root}):`];
  if (summaries.length === 0) lines.push('  no git repos found');
  for (const summary of summaries) {
    lines.push(
      `  ${summary.name}: ${summary.detached ? 'detached HEAD' : summary.branch}, ` +
        `${summary.dirtyCount === 0 ? 'clean' : `${summary.dirtyCount} dirty path(s)`}, ` +
        upstreamLabel(summary),
    );
  }
  const dirtyRepos = summaries.filter((summary) => summary.dirtyCount > 0);
  const dirtyPaths = dirtyRepos.reduce((total, summary) => total + summary.dirtyCount, 0);
  const count = (flag: (summary: RepoSummary) => boolean): number => summaries.filter(flag).length;
  lines.push(
    `Totals: ${summaries.length} repo(s), ${dirtyRepos.length} dirty (${dirtyPaths} path(s)), ` +
      `${count((summary) => (summary.behind ?? 0) > 0)} behind, ` +
      `${count((summary) => (summary.ahead ?? 0) > 0)} ahead, ` +
      `${count((summary) => !summary.hasRemote)} no remote, ` +
      `${count((summary) => summary.noUpstream)} no upstream, ` +
      `${count((summary) => summary.detached)} detached HEAD`,
  );
  return lines;
}

/**
 * CLI entry: dw doctor [PATH] [--all] [--quiet] [--no-animation].
 * A path argument means legacy mode only, byte-for-byte the old
 * behavior. No path means the full roster checkup; --all (no path)
 * adds the cross-repo summary. Unknown flags exit 2.
 */
export async function doctorBossCommand(
  args: string[],
  options: DoctorOptions = {},
): Promise<number> {
  const write = options.write ?? ((text: string) => void process.stdout.write(text));
  const env = options.env ?? process.env;
  const cwd = options.cwd ?? process.cwd();
  const all = args.includes('--all');
  const positional = args.filter(
    (arg) => arg !== '--quiet' && arg !== '--no-animation' && arg !== '--all',
  );
  const unknownFlags = positional.filter((arg) => arg.startsWith('-'));
  if (unknownFlags.length > 0 || positional.length > 1 || (all && positional.length === 1)) {
    write('Usage: dw doctor [PROJECT_PATH] [--all] [--quiet] [--no-animation]\n');
    return 2;
  }

  const legacy = options.legacyDoctor ?? doctorCommand;
  if (positional.length === 1) {
    return legacy(positional[0]!);
  }

  const project = env.CV_PROJECT_DIR ?? cwd;
  await legacy(project);

  const home = options.home ?? env.HOME ?? os.homedir();
  const now = options.now ?? new Date();

  const codeRoot = sonicCodeRoot({ env, home });
  const [systemsResult, dalekResult, snapshotsResult, whisperResult, reposResult] =
    await Promise.all([
      settle(options.checks ? options.checks() : cybermanChecks(env)),
      settle(options.dalekScan ? options.dalekScan() : scanDalek({ home })),
      settle(options.snapshots ? options.snapshots() : angelList({ home })),
      settle(
        (async (): Promise<WhisperScanResult | undefined> => {
          const isRepo = await access(path.join(cwd, '.git'), constants.F_OK)
            .then(() => true)
            .catch(() => false);
          if (!isRepo) return undefined;
          // Effective (post-allowlist) findings, so an allowed false
          // positive stops making the verdict cry wolf.
          const swept = options.whisper
            ? await options.whisper(cwd)
            : await whisperScanDetailed(cwd, { env, home });
          return Array.isArray(swept) ? { findings: swept, suppressed: 0, stale: 0 } : swept;
        })(),
      ),
      all
        ? settle(options.repos ? options.repos() : repoSummaries(codeRoot))
        : Promise.resolve(undefined),
    ]);

  const sectionErrors: string[] = [];
  const lines: string[] = ['', 'The Doctor — roster checkup', ''];

  if (systemsResult.value) {
    const answering = systemsResult.value.filter((system) => system.ok === true).length;
    lines.push(
      `Cybermen: ${answering}/${systemsResult.value.length} systems answering (dw cyberman)`,
    );
    for (const system of systemsResult.value) {
      if (system.ok === false) lines.push(`  [MISS] ${system.name} — ${system.detail}`);
    }
  } else {
    sectionErrors.push(`Cyberman systems check unavailable: ${systemsResult.error}`);
    lines.push('Cybermen: check unavailable (dw cyberman)');
  }

  if (dalekResult.value) {
    const { items, reclaimableBytes } = dalekResult.value;
    lines.push(
      items.length === 0
        ? 'Dalek: no junk found — nothing to exterminate (dw dalek scan)'
        : `Dalek: ${formatBytes(reclaimableBytes)} reclaimable across ${items.length} item(s) (dw dalek scan)`,
    );
  } else {
    sectionErrors.push(`Dalek scan unavailable: ${dalekResult.error}`);
    lines.push('Dalek: scan unavailable (dw dalek scan)');
  }

  const latestSnapshot = snapshotsResult.value?.[0];
  let snapshotAgeMs: number | undefined;
  if (snapshotsResult.value) {
    if (latestSnapshot) {
      const created = Date.parse(latestSnapshot.createdAt);
      snapshotAgeMs = Number.isNaN(created) ? undefined : now.getTime() - created;
      lines.push(
        `Angels: latest snapshot ${latestSnapshot.name}${
          snapshotAgeMs === undefined ? '' : ` (${formatAge(snapshotAgeMs)})`
        } (dw angel list)`,
      );
    } else {
      lines.push("Angels: no snapshots yet — don't blink (dw angel snapshot)");
    }
  } else {
    sectionErrors.push(`Angel snapshot list unavailable: ${snapshotsResult.error}`);
    lines.push('Angels: snapshot list unavailable (dw angel list)');
  }

  let whisperFindings: number | undefined;
  if (whisperResult.error) {
    sectionErrors.push(`Whisper sweep unavailable: ${whisperResult.error}`);
    lines.push('Whisper Men: sweep unavailable (dw whisper scan)');
  } else if (whisperResult.value === undefined) {
    lines.push('Whisper Men: skipped — current directory is not a git repo (dw whisper scan)');
  } else {
    whisperFindings = whisperResult.value.findings.length;
    const suppressedNote =
      whisperResult.value.suppressed > 0
        ? ` (${whisperResult.value.suppressed} suppressed by allowlist)`
        : '';
    lines.push(
      whisperFindings === 0
        ? `Whisper Men: no leaked secrets found here${suppressedNote} (dw whisper scan)`
        : `Whisper Men: ${whisperFindings} possible leaked secret(s) here — values never shown${suppressedNote} (dw whisper scan)`,
    );
  }

  if (all && reposResult) {
    if (reposResult.value) {
      lines.push(...renderRepoSummaries(reposResult.value, codeRoot));
    } else {
      sectionErrors.push(`Cross-repo checkup unavailable: ${reposResult.error}`);
      lines.push('', `Cross-repo checkup (${codeRoot}): unavailable`);
    }
  }

  const verdict = doctorVerdict({
    systems: systemsResult.value,
    latestSnapshot,
    snapshotAgeMs,
    whisperFindings,
    sectionErrors,
  });
  lines.push('');
  if (verdict.healthy) {
    lines.push("🪛 Doctor's verdict: Allons-y — everything's healthy.");
  } else {
    lines.push("🪛 Doctor's verdict: needs attention —");
    for (const item of verdict.attention) lines.push(`  - ${item}`);
  }
  write(lines.join('\n') + '\n');
  return 0;
}
