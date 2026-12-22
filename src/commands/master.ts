/**
 * The Master — DW Toolbox scheduler. Always watching, always scheming:
 * the drums are a heartbeat schedule, and the roster does its jobs on
 * time whether Joseph remembers or not.
 *
 * `dw master list` shows the allowlisted jobs, their schedules, enabled
 * state, and last run. `dw master enable <job> [schedule]` writes a
 * macOS LaunchAgent plist and bootstraps it; `disable` boots it out and
 * removes the plist. Nothing is enabled by default and the installer
 * enables nothing — every schedule exists only because Joseph asked for
 * it by name, and enable prints exactly what will run and when.
 *
 * Jobs are an allowlist, never arbitrary commands. The only scheduled
 * mutating job is angel-snapshot, and it keeps the Whisper secret
 * warning: a scheduled (non-TTY) snapshot aborts if the source whispers,
 * unless the job was enabled with --force-secrets explicitly, recorded
 * in config. Dalek scheduled is scan/report only, never exterminate.
 * No git sync/push is ever scheduled.
 *
 * State: ~/Library/Application Support/dw-toolbox/master.json (0600,
 * atomic writes) and ~/Library/Logs/dw-toolbox/master-<job>.log.
 * Portrait shows in help only; runs are clean.
 */
import { execFile } from 'node:child_process';
import { appendFile, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { angelSnapshot } from './angel.js';
import { helpWithPortrait } from './banners.js';
import { formatBytes, scanDalek } from './dalek.js';
import { doctorBossCommand } from './doctor.js';
import { sonicScan } from './sonic.js';
import { whisperScan } from './whisper.js';

const execFileAsync = promisify(execFile);

export const MASTER_JOBS = [
  'angel-snapshot',
  'dalek-scan',
  'whisper-scan',
  'doctor-checkup',
  'sonic-scan',
] as const;
export type MasterJob = (typeof MASTER_JOBS)[number];

export type MasterSchedule =
  | { kind: 'daily'; hour: number; minute: number }
  | { kind: 'weekly'; weekday: number; hour: number; minute: number }
  | { kind: 'interval'; hours: number };

export interface MasterJobState {
  enabled: boolean;
  schedule: MasterSchedule;
  /** angel-snapshot only: proceed despite Whisper findings when scheduled. */
  forceSecrets?: boolean;
  enabledAt?: string;
  lastRunAt?: string;
  lastExitCode?: number;
  lastResult?: string;
}

export interface MasterConfig {
  version: 1;
  jobs: Partial<Record<MasterJob, MasterJobState>>;
}

export interface MasterJobResult {
  exitCode: number;
  summary: string;
  detail?: string;
}

export interface MasterOptions {
  env?: NodeJS.ProcessEnv;
  home?: string;
  now?: Date;
  write?: (text: string) => void;
  platform?: NodeJS.Platform;
  /** Override config path (tests); default under Application Support. */
  configPath?: string;
  /** Override log directory (tests); default ~/Library/Logs/dw-toolbox. */
  logDir?: string;
  /** Override LaunchAgents directory (tests). */
  launchAgentsDir?: string;
  /** Override launchctl binary (tests stub it; also enables it off-macOS). */
  launchctlPath?: string;
  /** CLI entry the LaunchAgent invokes; default this build's cli.js. */
  cliPath?: string;
  nodePath?: string;
  uid?: number;
  /** Inject job runners (tests). */
  runners?: Partial<Record<MasterJob, () => Promise<MasterJobResult>>>;
}

const JOB_DESCRIPTIONS: Record<MasterJob, string> = {
  'angel-snapshot':
    'Weeping Angel snapshot of ~/Documents/Code (the only scheduled mutating job; secret pre-scan still applies)',
  'dalek-scan': 'Dalek junk scan, report only — never exterminates on schedule',
  'whisper-scan': 'Whisper Men secret sweep of ~/Documents/Code (locations only, never values)',
  'doctor-checkup': 'Doctor roster checkup with verdict, logged',
  'sonic-scan': 'Sonic read-only findings scan, count logged',
};

const DEFAULT_SCHEDULES: Record<MasterJob, MasterSchedule> = {
  'angel-snapshot': { kind: 'weekly', weekday: 0, hour: 3, minute: 0 },
  'dalek-scan': { kind: 'daily', hour: 9, minute: 0 },
  'whisper-scan': { kind: 'daily', hour: 9, minute: 5 },
  'doctor-checkup': { kind: 'daily', hour: 9, minute: 10 },
  'sonic-scan': { kind: 'daily', hour: 9, minute: 15 },
};

const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const;
const WEEKDAY_NAMES = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
] as const;

function isMasterJob(word: string): word is MasterJob {
  return (MASTER_JOBS as readonly string[]).includes(word);
}

function homeDir(options: MasterOptions): string {
  const env = options.env ?? process.env;
  return path.resolve(options.home ?? env.HOME ?? os.homedir());
}

function configPath(options: MasterOptions): string {
  const env = options.env ?? process.env;
  return (
    options.configPath ??
    env.DW_MASTER_CONFIG ??
    path.join(homeDir(options), 'Library', 'Application Support', 'dw-toolbox', 'master.json')
  );
}

function logDir(options: MasterOptions): string {
  const env = options.env ?? process.env;
  return (
    options.logDir ??
    env.DW_MASTER_LOG_DIR ??
    path.join(homeDir(options), 'Library', 'Logs', 'dw-toolbox')
  );
}

function launchAgentsDir(options: MasterOptions): string {
  const env = options.env ?? process.env;
  return (
    options.launchAgentsDir ??
    env.DW_MASTER_LAUNCH_AGENTS_DIR ??
    path.join(homeDir(options), 'Library', 'LaunchAgents')
  );
}

export function masterLabel(job: MasterJob): string {
  return `com.joseph.dw-master.${job}`;
}

function plistPath(job: MasterJob, options: MasterOptions): string {
  return path.join(launchAgentsDir(options), `${masterLabel(job)}.plist`);
}

function jobLogPath(job: MasterJob, options: MasterOptions): string {
  return path.join(logDir(options), `master-${job}.log`);
}

/** Human schedule, e.g. "weekly Sunday 03:00", "daily 09:00", "every 6h". */
export function describeSchedule(schedule: MasterSchedule): string {
  const time = (hour: number, minute: number): string =>
    `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
  switch (schedule.kind) {
    case 'daily':
      return `daily ${time(schedule.hour, schedule.minute)}`;
    case 'weekly':
      return `weekly ${WEEKDAY_NAMES[schedule.weekday]} ${time(schedule.hour, schedule.minute)}`;
    case 'interval':
      return `every ${schedule.hours}h`;
  }
}

/** Parse --daily HH:MM | --weekly DAY HH:MM | --every Nh. Throws on bad input. */
export function parseScheduleArgs(args: string[]): MasterSchedule | undefined {
  let schedule: MasterSchedule | undefined;
  const setOnce = (next: MasterSchedule): void => {
    if (schedule) throw new Error('Give only one of --daily, --weekly, --every.');
    schedule = next;
  };
  const parseTime = (word: string | undefined): { hour: number; minute: number } => {
    const match = /^(\d{1,2}):(\d{2})$/.exec(word ?? '');
    if (!match) throw new Error(`Expected HH:MM, got: ${word ?? '(missing)'}`);
    const hour = Number(match[1]);
    const minute = Number(match[2]);
    if (hour > 23 || minute > 59) throw new Error(`Not a valid time of day: ${word}`);
    return { hour, minute };
  };
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!;
    if (arg === '--daily') {
      setOnce({ kind: 'daily', ...parseTime(args[++i]) });
    } else if (arg === '--weekly') {
      const day = (args[++i] ?? '').toLowerCase();
      const weekday = WEEKDAYS.findIndex(
        (short, index) => day === short || day === WEEKDAY_NAMES[index]!.toLowerCase(),
      );
      if (weekday < 0) {
        throw new Error(`Expected a weekday (sun..sat), got: ${args[i] ?? '(missing)'}`);
      }
      setOnce({ kind: 'weekly', weekday, ...parseTime(args[++i]) });
    } else if (arg === '--every') {
      const match = /^(\d+)h$/.exec(args[++i] ?? '');
      if (!match) throw new Error(`Expected --every Nh (e.g. --every 6h), got: ${args[i]}`);
      const hours = Number(match[1]);
      if (hours < 1 || hours > 720) throw new Error('--every hours must be 1..720.');
      setOnce({ kind: 'interval', hours });
    } else if (arg === '--force-secrets' || arg === '--quiet' || arg === '--no-animation') {
      // Handled by the caller.
    } else {
      throw new Error(`Unknown master enable argument: ${arg}`);
    }
  }
  return schedule;
}

function xmlEscape(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

/** LaunchAgent plist for one job. Pure function for tests. */
export function renderPlist(
  job: MasterJob,
  schedule: MasterSchedule,
  programArguments: string[],
  logPath: string,
): string {
  const scheduleXml =
    schedule.kind === 'interval'
      ? ['  <key>StartInterval</key>', `  <integer>${schedule.hours * 3600}</integer>`].join('\n')
      : [
          '  <key>StartCalendarInterval</key>',
          '  <dict>',
          ...(schedule.kind === 'weekly'
            ? ['    <key>Weekday</key>', `    <integer>${schedule.weekday}</integer>`]
            : []),
          '    <key>Hour</key>',
          `    <integer>${schedule.hour}</integer>`,
          '    <key>Minute</key>',
          `    <integer>${schedule.minute}</integer>`,
          '  </dict>',
        ].join('\n');
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    '<dict>',
    '  <key>Label</key>',
    `  <string>${xmlEscape(masterLabel(job))}</string>`,
    '  <key>ProgramArguments</key>',
    '  <array>',
    ...programArguments.map((arg) => `    <string>${xmlEscape(arg)}</string>`),
    '  </array>',
    scheduleXml,
    '  <key>RunAtLoad</key>',
    '  <false/>',
    '  <key>StandardOutPath</key>',
    `  <string>${xmlEscape(logPath)}</string>`,
    '  <key>StandardErrorPath</key>',
    `  <string>${xmlEscape(logPath)}</string>`,
    '</dict>',
    '</plist>',
    '',
  ].join('\n');
}

/** Read master config; a missing file means nothing enabled, ever. */
export async function readMasterConfig(options: MasterOptions = {}): Promise<MasterConfig> {
  try {
    const parsed = JSON.parse(await readFile(configPath(options), 'utf8')) as MasterConfig;
    if (parsed && typeof parsed === 'object' && parsed.jobs) {
      return { version: 1, jobs: parsed.jobs };
    }
  } catch {}
  return { version: 1, jobs: {} };
}

/** Atomic 0600 config write (tmp file + rename in the same directory). */
export async function writeMasterConfig(
  config: MasterConfig,
  options: MasterOptions = {},
): Promise<void> {
  const target = configPath(options);
  await mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
  const tmp = `${target}.tmp-${process.pid}`;
  await writeFile(tmp, JSON.stringify(config, null, 2) + '\n', { mode: 0o600 });
  await rename(tmp, target);
}

function jobState(config: MasterConfig, job: MasterJob): MasterJobState {
  return config.jobs[job] ?? { enabled: false, schedule: DEFAULT_SCHEDULES[job] };
}

async function launchctl(
  args: string[],
  options: MasterOptions,
): Promise<{ ran: boolean; code: number; detail: string }> {
  const env = options.env ?? process.env;
  const binary = options.launchctlPath ?? env.DW_MASTER_LAUNCHCTL;
  const platform = options.platform ?? process.platform;
  if (!binary && platform !== 'darwin') {
    return { ran: false, code: 0, detail: 'not macOS — plist written only, nothing loaded' };
  }
  try {
    await execFileAsync(binary ?? 'launchctl', args, { timeout: 15_000 });
    return { ran: true, code: 0, detail: '' };
  } catch (error) {
    const failure = error as { code?: number | string; stderr?: string };
    return {
      ran: true,
      code: typeof failure.code === 'number' ? failure.code : 1,
      detail: (failure.stderr ?? '').trim(),
    };
  }
}

function uidOf(options: MasterOptions): number {
  const env = options.env ?? process.env;
  return options.uid ?? process.getuid?.() ?? Number(env.UID ?? 501);
}

function programArguments(job: MasterJob, options: MasterOptions): string[] {
  const cli =
    options.cliPath ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'cli.js');
  return [options.nodePath ?? process.execPath, cli, 'master', 'run', job, '--scheduled'];
}

async function enableJob(
  job: MasterJob,
  scheduleArg: MasterSchedule | undefined,
  forceSecrets: boolean,
  options: MasterOptions,
  write: (text: string) => void,
): Promise<number> {
  const config = await readMasterConfig(options);
  const previous = jobState(config, job);
  const schedule = scheduleArg ?? previous.schedule;
  const state: MasterJobState = {
    ...previous,
    enabled: true,
    schedule,
    enabledAt: (options.now ?? new Date()).toISOString(),
  };
  if (job === 'angel-snapshot') state.forceSecrets = forceSecrets;
  config.jobs[job] = state;

  const argv = programArguments(job, options);
  const log = jobLogPath(job, options);
  await mkdir(launchAgentsDir(options), { recursive: true });
  await mkdir(logDir(options), { recursive: true, mode: 0o700 });
  const plist = plistPath(job, options);
  await writeFile(plist, renderPlist(job, schedule, argv, log), { mode: 0o644 });
  await writeMasterConfig(config, options);

  // Reload cleanly if it was already loaded; bootout failure just means
  // it was not loaded, which is fine.
  await launchctl(['bootout', `gui/${uidOf(options)}/${masterLabel(job)}`], options);
  const boot = await launchctl(['bootstrap', `gui/${uidOf(options)}`, plist], options);

  write(
    `The Master is watching: ${job} enabled, ${describeSchedule(schedule)}.\n` +
      `  Runs:    ${argv.join(' ')}\n` +
      `  Job:     ${JOB_DESCRIPTIONS[job]}\n` +
      `  Plist:   ${plist}\n` +
      `  Log:     ${log}\n`,
  );
  if (job === 'angel-snapshot') {
    write(
      forceSecrets
        ? '  Secrets: --force-secrets recorded — scheduled snapshots proceed even if Whisper finds possible secrets.\n'
        : '  Secrets: scheduled snapshot aborts if Whisper finds possible secrets (enable with --force-secrets to override).\n',
    );
  }
  if (!boot.ran) {
    write(`  Note: ${boot.detail}. On the Mac, re-run this enable to load it.\n`);
  } else if (boot.code !== 0) {
    write(
      `  Warning: launchctl bootstrap exited ${boot.code}${boot.detail ? ` (${boot.detail})` : ''}. ` +
        'The plist is written; it will load at next login, or re-run enable.\n',
    );
  }
  write(`Disable anytime: dw master disable ${job}\n`);
  return 0;
}

async function disableJob(
  job: MasterJob,
  options: MasterOptions,
  write: (text: string) => void,
): Promise<number> {
  const config = await readMasterConfig(options);
  const previous = jobState(config, job);
  config.jobs[job] = { ...previous, enabled: false };
  const boot = await launchctl(['bootout', `gui/${uidOf(options)}/${masterLabel(job)}`], options);
  await rm(plistPath(job, options), { force: true });
  await writeMasterConfig(config, options);
  write(
    `${job} disabled — LaunchAgent removed${boot.ran ? ' and booted out' : ''}. ` +
      'The drums fall silent for this one.\n',
  );
  return 0;
}

function codeRoot(options: MasterOptions): string {
  const env = options.env ?? process.env;
  return env.DW_SONIC_CODE_ROOT ?? path.join(homeDir(options), 'Documents', 'Code');
}

async function defaultRunner(
  job: MasterJob,
  state: MasterJobState,
  options: MasterOptions,
): Promise<MasterJobResult> {
  const env = options.env ?? process.env;
  const home = homeDir(options);
  switch (job) {
    case 'angel-snapshot': {
      // Non-TTY by construction: if the source whispers and the job was
      // not enabled with --force-secrets, angelSnapshot throws and the
      // scheduled run aborts having archived nothing.
      const lines: string[] = [];
      const manifest = await angelSnapshot(undefined, {
        home,
        forceSecrets: state.forceSecrets === true,
        isTTY: false,
        write: (text) => lines.push(text),
      });
      return {
        exitCode: 0,
        summary: `snapshot ${manifest.name} captured (${manifest.fileCount} files, ${formatBytes(manifest.archiveBytes)})`,
        detail: lines.join(''),
      };
    }
    case 'dalek-scan': {
      const report = await scanDalek({ home });
      return {
        exitCode: 0,
        summary:
          report.items.length === 0
            ? 'no junk found — nothing to exterminate'
            : `${formatBytes(report.reclaimableBytes)} reclaimable across ${report.items.length} item(s) (report only; dw dalek exterminate when ready)`,
      };
    }
    case 'whisper-scan': {
      const target = codeRoot(options);
      const findings = await whisperScan(target);
      return {
        exitCode: findings.length === 0 ? 0 : 1,
        summary:
          findings.length === 0
            ? `clean — no leaked secrets in ${target}`
            : `${findings.length} possible leaked secret(s) in ${target} — values never shown`,
        detail: findings.map((f) => `  ${f.file}:${f.line}  ${f.type}\n`).join(''),
      };
    }
    case 'doctor-checkup': {
      const lines: string[] = [];
      const code = await doctorBossCommand([], {
        home,
        env,
        cwd: codeRoot(options),
        write: (text) => lines.push(text),
      });
      const verdict = lines
        .join('')
        .split('\n')
        .find((line) => line.includes("Doctor's verdict"));
      return {
        exitCode: code,
        summary: verdict?.trim() ?? 'checkup complete (no verdict line captured)',
        detail: lines.join(''),
      };
    }
    case 'sonic-scan': {
      const findings = await sonicScan({ kind: 'all' }, { home, env, cwd: codeRoot(options) });
      return {
        exitCode: findings.length === 0 ? 0 : 1,
        summary:
          findings.length === 0
            ? 'no findings — sonic hums contentedly'
            : `${findings.length} finding(s) (dw sonic scan for detail)`,
        detail: findings.map((f, i) => `  [${i + 1}] (${f.severity}) ${f.title}\n`).join(''),
      };
    }
  }
}

/** Run one job now (foreground or --scheduled), log it, record last run. */
export async function runMasterJob(
  job: MasterJob,
  scheduled: boolean,
  options: MasterOptions = {},
): Promise<number> {
  const write = options.write ?? ((text: string) => void process.stdout.write(text));
  const config = await readMasterConfig(options);
  const state = jobState(config, job);
  const startedAt = (options.now ?? new Date()).toISOString();
  let result: MasterJobResult;
  try {
    const runner = options.runners?.[job];
    result = runner ? await runner() : await defaultRunner(job, state, options);
  } catch (error) {
    result = {
      exitCode: 1,
      summary: error instanceof Error ? error.message : String(error),
    };
  }
  const entry =
    `[${startedAt}] ${job} ${scheduled ? '(scheduled)' : '(manual)'} ` +
    `exit ${result.exitCode}: ${result.summary}\n` +
    (result.detail ?? '');
  await mkdir(logDir(options), { recursive: true, mode: 0o700 });
  await appendFile(jobLogPath(job, options), entry, { mode: 0o600 });
  config.jobs[job] = {
    ...state,
    lastRunAt: startedAt,
    lastExitCode: result.exitCode,
    lastResult: result.summary,
  };
  await writeMasterConfig(config, options);
  if (!scheduled) write(entry);
  return result.exitCode;
}

async function listJobs(options: MasterOptions, write: (text: string) => void): Promise<number> {
  const config = await readMasterConfig(options);
  const lines = ['THE MASTER — always watching (dw master enable <job> to schedule)', ''];
  for (const job of MASTER_JOBS) {
    const state = jobState(config, job);
    lines.push(
      `  ${job.padEnd(16)} ${state.enabled ? 'ENABLED ' : 'disabled'}  ${describeSchedule(state.schedule)}` +
        (job === 'angel-snapshot' && state.forceSecrets ? '  [--force-secrets]' : ''),
      `  ${''.padEnd(16)} ${JOB_DESCRIPTIONS[job]}`,
      `  ${''.padEnd(16)} last run: ${
        state.lastRunAt
          ? `${state.lastRunAt} exit ${state.lastExitCode ?? '?'} — ${state.lastResult ?? ''}`
          : 'never'
      }`,
    );
  }
  lines.push(
    '',
    'Nothing runs on a schedule until you enable it by name.',
    'Enable:  dw master enable angel-snapshot [--weekly sun 03:00] [--force-secrets]',
    'Disable: dw master disable <job>    Run now: dw master run <job>    Log: dw master log [job]',
    '',
  );
  write(lines.join('\n'));
  return 0;
}

async function showLog(
  job: MasterJob | undefined,
  options: MasterOptions,
  write: (text: string) => void,
): Promise<number> {
  const jobs = job ? [job] : [...MASTER_JOBS];
  let any = false;
  for (const name of jobs) {
    let text = '';
    try {
      text = await readFile(jobLogPath(name, options), 'utf8');
    } catch {}
    if (!text) continue;
    any = true;
    const tail = text.trimEnd().split('\n').slice(-50).join('\n');
    write(`== master-${name}.log ==\n${tail}\n`);
  }
  if (!any) {
    write(
      job
        ? `No log yet for ${job}. Run it: dw master run ${job}\n`
        : 'No master logs yet. Run a job: dw master run <job>\n',
    );
  }
  return 0;
}

const MASTER_HELP = [
  'Usage: dw master list',
  '       dw master enable <job> [--daily HH:MM|--weekly DAY HH:MM|--every Nh] [--force-secrets]',
  '       dw master disable <job>',
  '       dw master run <job> [--scheduled]',
  '       dw master log [job]',
  '',
  'The Master — scheduler. Always watching, always scheming; the drums',
  'are a heartbeat schedule. The Doctor diagnoses, sonic fixes, the',
  'Master makes the roster do its jobs on time.',
  '',
  'Jobs (allowlist only — no arbitrary commands, no scheduled git',
  'sync/push ever):',
  ...MASTER_JOBS.map(
    (job) =>
      `  ${job.padEnd(16)} ${JOB_DESCRIPTIONS[job]} (default ${describeSchedule(DEFAULT_SCHEDULES[job])})`,
  ),
  '',
  'enable writes ~/Library/LaunchAgents/com.joseph.dw-master.<job>.plist',
  'and launchctl-bootstraps it, printing exactly what will run and when.',
  'Nothing is enabled by default or by the installer. disable boots the',
  'agent out and removes the plist. run executes a job now in the',
  'foreground (the LaunchAgent invokes the same path with --scheduled).',
  'list shows schedule, enabled state, and last run/result; log tails',
  'run history.',
  '',
  'angel-snapshot is the only scheduled mutating job. Its Whisper secret',
  'pre-scan still applies: a scheduled snapshot aborts if the source',
  'whispers, unless the job was enabled with --force-secrets explicitly',
  '(recorded in config). dalek-scan is report-only on schedule.',
  '',
  'State: ~/Library/Application Support/dw-toolbox/master.json (0600);',
  'logs ~/Library/Logs/dw-toolbox/master-<job>.log. Off macOS, enable',
  'writes the plist only and says so. Portrait in help only; runs clean.',
].join('\n');

export { MASTER_HELP };

function unknownJob(word: string, write: (text: string) => void): number {
  write(`Unknown master job: ${word}\nJobs: ${MASTER_JOBS.join(', ')}\n${MASTER_HELP}\n`);
  return 2;
}

/** CLI entry: dw master list|enable|disable|run|log. */
export async function masterCommand(args: string[], options: MasterOptions = {}): Promise<number> {
  const write = options.write ?? ((text: string) => void process.stdout.write(text));
  const [subcommand, jobWord, ...rest] = args.filter(
    (arg) => arg !== '--quiet' && arg !== '--no-animation',
  );

  if (!subcommand || subcommand === 'list') {
    if (jobWord !== undefined) {
      write(`Unknown master argument: ${jobWord}\n${MASTER_HELP}\n`);
      return 2;
    }
    return listJobs(options, write);
  }
  if (['--help', '-h', 'help'].includes(subcommand)) {
    write(helpWithPortrait('master', MASTER_HELP));
    return 0;
  }
  if (subcommand === 'log') {
    if (jobWord === undefined) return showLog(undefined, options, write);
    if (!isMasterJob(jobWord)) return unknownJob(jobWord, write);
    if (rest.length > 0) {
      write(`Unknown master log argument: ${rest[0]}\n${MASTER_HELP}\n`);
      return 2;
    }
    return showLog(jobWord, options, write);
  }
  if (!['enable', 'disable', 'run'].includes(subcommand)) {
    write(`Unknown master subcommand: ${subcommand}\n${MASTER_HELP}\n`);
    return 2;
  }
  if (!jobWord) {
    write(`dw master ${subcommand} needs a job.\nJobs: ${MASTER_JOBS.join(', ')}\n`);
    return 2;
  }
  if (!isMasterJob(jobWord)) return unknownJob(jobWord, write);

  if (subcommand === 'enable') {
    let schedule: MasterSchedule | undefined;
    try {
      schedule = parseScheduleArgs(rest);
    } catch (error) {
      write(`${error instanceof Error ? error.message : String(error)}\n${MASTER_HELP}\n`);
      return 2;
    }
    const forceSecrets = rest.includes('--force-secrets');
    if (forceSecrets && jobWord !== 'angel-snapshot') {
      write('--force-secrets only applies to angel-snapshot.\n');
      return 2;
    }
    return enableJob(jobWord, schedule, forceSecrets, options, write);
  }
  if (subcommand === 'disable') {
    if (rest.length > 0) {
      write(`Unknown master disable argument: ${rest[0]}\n${MASTER_HELP}\n`);
      return 2;
    }
    return disableJob(jobWord, options, write);
  }
  // run
  const scheduled = rest.includes('--scheduled');
  const unknown = rest.filter((arg) => arg !== '--scheduled');
  if (unknown.length > 0) {
    write(`Unknown master run argument: ${unknown[0]}\n${MASTER_HELP}\n`);
    return 2;
  }
  return runMasterJob(jobWord, scheduled, options);
}
