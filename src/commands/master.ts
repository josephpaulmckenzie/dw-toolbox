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
 *
 * Notify (opt-in, default OFF): `dw master notify on|off|status|test`.
 * A scheduled run with findings / a non-clean result POSTs a JSON
 * summary {job, verdict, counts, exitCode, summary, timestamp} to the
 * explicitly configured endpoint — there is NO default or guessed
 * phone endpoint, because the CybermanWatch phone API (:8770,
 * fingerprint-pinned self-signed TLS) has no notify route yet; that
 * phone-side endpoint still has to be built before real watch
 * delivery can work. The token comes only from DW_NOTIFY_TOKEN in the
 * environment (never stored, logged, or printed) as a Bearer header.
 * TLS verification is on by default; DW_NOTIFY_INSECURE=1 is the
 * explicit opt-in that sets rejectUnauthorized:false for a pinned
 * self-signed endpoint. With no endpoint/token (or a failed POST)
 * the payload is appended to master-notify.jsonl in the log dir and
 * a line is logged — notify failure never fails the job.
 */
import { execFile } from 'node:child_process';
import { appendFile, chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { angelSnapshot } from './angel.js';
import { helpWithPortrait } from './banners.js';
import { formatBytes, scanDalek } from './dalek.js';
import { doctorBossCommand } from './doctor.js';
import { sonicScan } from './sonic.js';
import { whisperScanDetailed } from './whisper.js';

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

export interface MasterNotifyConfig {
  enabled: boolean;
  /** Explicit POST endpoint; unset by default, never guessed. */
  endpoint?: string;
}

export interface MasterConfig {
  version: 1;
  jobs: Partial<Record<MasterJob, MasterJobState>>;
  notify?: MasterNotifyConfig;
}

export interface MasterNotifyPayload {
  source: 'dw-master';
  job: string;
  verdict: 'findings' | 'clean' | 'test';
  counts: Record<string, number>;
  exitCode: number;
  summary: string;
  timestamp: string;
}

/** Injectable notify transport (tests mock it; never a real device). */
export type MasterNotifyFetch = (
  url: string,
  init: {
    method: 'POST';
    headers: Record<string, string>;
    body: string;
    timeoutMs: number;
    tls: { rejectUnauthorized: boolean };
  },
) => Promise<{ ok: boolean; status: number }>;

export const MASTER_NOTIFY_TIMEOUT_MS = 5_000;

export interface MasterJobResult {
  exitCode: number;
  summary: string;
  detail?: string;
  /** Machine counts for the notify payload (findings, items, ...). */
  counts?: Record<string, number>;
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
  /** Inject notify transport (tests mock fetch; default node:https). */
  notifyFetch?: MasterNotifyFetch;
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
      const config: MasterConfig = { version: 1, jobs: parsed.jobs };
      const notify = parsed.notify;
      if (notify && typeof notify === 'object') {
        config.notify = {
          enabled: notify.enabled === true,
          ...(typeof notify.endpoint === 'string' && notify.endpoint
            ? { endpoint: notify.endpoint }
            : {}),
        };
      }
      return config;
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
  await chmod(tmp, 0o600);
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
        counts: { files: manifest.fileCount, archiveBytes: manifest.archiveBytes },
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
        counts: { items: report.items.length, reclaimableBytes: report.reclaimableBytes },
      };
    }
    case 'whisper-scan': {
      const target = codeRoot(options);
      // Effective (post-allowlist) findings; suppressed count reported.
      const swept = await whisperScanDetailed(target, { env, home });
      const suppressedNote =
        swept.suppressed > 0 ? ` (${swept.suppressed} suppressed by allowlist)` : '';
      return {
        exitCode: swept.findings.length === 0 ? 0 : 1,
        summary:
          swept.findings.length === 0
            ? `clean — no leaked secrets in ${target}${suppressedNote}`
            : `${swept.findings.length} possible leaked secret(s) in ${target} — values never shown${suppressedNote}`,
        detail: swept.findings.map((f) => `  ${f.file}:${f.line}  ${f.type}\n`).join(''),
        counts: { findings: swept.findings.length, suppressed: swept.suppressed },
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
      const attention = lines
        .join('')
        .split('\n')
        .filter((line) => line.startsWith('  - ')).length;
      return {
        exitCode: code,
        summary: verdict?.trim() ?? 'checkup complete (no verdict line captured)',
        detail: lines.join(''),
        counts: { attention },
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
        counts: { findings: findings.length },
      };
    }
  }
}

function notifyState(config: MasterConfig): MasterNotifyConfig {
  return config.notify ?? { enabled: false };
}

function notifyFallbackPath(options: MasterOptions): string {
  return path.join(logDir(options), 'master-notify.jsonl');
}

function notifyInsecure(options: MasterOptions): boolean {
  const env = options.env ?? process.env;
  return env.DW_NOTIFY_INSECURE === '1';
}

function notifyToken(options: MasterOptions): string | undefined {
  const env = options.env ?? process.env;
  const token = env.DW_NOTIFY_TOKEN;
  return token ? token : undefined;
}

/** Validate an explicit notify endpoint. Throws with a plain reason. */
export function validateNotifyEndpoint(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new Error(`Not a valid endpoint URL: ${raw}`);
  }
  if (url.username || url.password) {
    throw new Error(
      'Endpoint URL must not contain credentials — the token comes only from DW_NOTIFY_TOKEN.',
    );
  }
  if (url.hash) throw new Error('Endpoint URL must not contain a #fragment.');
  const loopback = ['localhost', '127.0.0.1', '::1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) {
    throw new Error(
      'Endpoint must be https:// (http:// is allowed only for localhost). ' +
        'There is no default/guessed phone endpoint — give the full URL.',
    );
  }
  return url.href;
}

/** Findings / non-clean: non-zero exit, or positive findings/items/attention. */
export function masterResultNeedsNotify(result: MasterJobResult): boolean {
  if (result.exitCode !== 0) return true;
  const counts = result.counts ?? {};
  return (counts.findings ?? 0) > 0 || (counts.items ?? 0) > 0 || (counts.attention ?? 0) > 0;
}

/**
 * Default notify transport: node:https (http only reaches here for a
 * loopback endpoint). Certificate verification is ON unless the caller
 * explicitly opted into DW_NOTIFY_INSECURE=1, which is the only path
 * that sets rejectUnauthorized:false — needed for the CybermanWatch
 * phone API's fingerprint-pinned self-signed certificate, which a
 * plain verified request will reject. Bounded by timeoutMs.
 */
const defaultNotifyFetch: MasterNotifyFetch = (url, init) =>
  new Promise((resolve, reject) => {
    const target = new URL(url);
    const transport = target.protocol === 'http:' ? http : https;
    const request = transport.request(
      target,
      {
        method: init.method,
        headers: { ...init.headers, 'content-length': Buffer.byteLength(init.body) },
        ...(target.protocol === 'https:'
          ? { rejectUnauthorized: init.tls.rejectUnauthorized }
          : {}),
      },
      (response) => {
        response.resume();
        response.on('end', () =>
          resolve({
            ok: (response.statusCode ?? 0) >= 200 && (response.statusCode ?? 0) < 300,
            status: response.statusCode ?? 0,
          }),
        );
      },
    );
    const timer = setTimeout(() => {
      request.destroy(new Error(`timed out after ${init.timeoutMs}ms`));
    }, init.timeoutMs);
    request.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    request.on('close', () => clearTimeout(timer));
    request.end(init.body);
  });

async function appendNotifyFallback(
  payload: MasterNotifyPayload,
  options: MasterOptions,
): Promise<string> {
  const target = notifyFallbackPath(options);
  await mkdir(logDir(options), { recursive: true, mode: 0o700 });
  await appendFile(target, JSON.stringify(payload) + '\n', { mode: 0o600 });
  await chmod(target, 0o600).catch(() => {});
  return target;
}

/**
 * Deliver one payload, or fall back to the notify file. Never throws
 * and never includes the token in the note: missing endpoint/token and
 * POST failures all land in master-notify.jsonl with a loggable note.
 */
async function deliverNotify(
  payload: MasterNotifyPayload,
  config: MasterConfig,
  options: MasterOptions,
): Promise<{ delivered: boolean; note: string }> {
  const { endpoint } = notifyState(config);
  const token = notifyToken(options);
  const fallback = async (reason: string): Promise<{ delivered: boolean; note: string }> => {
    try {
      const file = await appendNotifyFallback(payload, options);
      return { delivered: false, note: `not sent (${reason}); payload written to ${file}` };
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      return { delivered: false, note: `not sent (${reason}); fallback file failed: ${detail}` };
    }
  };
  if (!endpoint) return fallback('endpoint unset');
  if (!token) return fallback('DW_NOTIFY_TOKEN not set');
  try {
    const fetchFn = options.notifyFetch ?? defaultNotifyFetch;
    const response = await fetchFn(endpoint, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${token}`,
        'user-agent': 'dw-toolbox master-notify',
      },
      body: JSON.stringify(payload),
      timeoutMs: MASTER_NOTIFY_TIMEOUT_MS,
      tls: { rejectUnauthorized: !notifyInsecure(options) },
    });
    if (!response.ok) return fallback(`POST ${endpoint} returned HTTP ${response.status}`);
    return { delivered: true, note: `sent to ${endpoint} (HTTP ${response.status})` };
  } catch (error) {
    const detail = (error instanceof Error ? error.message : String(error)).replaceAll(
      token,
      '[redacted]',
    );
    return fallback(`POST ${endpoint} failed: ${detail}`);
  }
}

function notifyStatusLines(config: MasterConfig, options: MasterOptions): string[] {
  const notify = notifyState(config);
  return [
    `Master notify: ${notify.enabled ? 'ON' : 'OFF'} (default OFF)`,
    notify.endpoint
      ? `  Endpoint: ${notify.endpoint}`
      : '  Endpoint: unset — no default/guessed phone endpoint; set one: dw master notify on --endpoint URL',
    notifyToken(options)
      ? '  Token: DW_NOTIFY_TOKEN is set (value never shown, stored, or logged)'
      : '  Token: DW_NOTIFY_TOKEN not set — payloads fall back to the notify file until it is exported',
    notifyInsecure(options)
      ? '  TLS: WARNING DW_NOTIFY_INSECURE=1 — certificate verification OFF (rejectUnauthorized: false). Only for the pinned self-signed phone endpoint, on your LAN.'
      : '  TLS: certificate verification on (default). A pinned self-signed endpoint will be rejected unless DW_NOTIFY_INSECURE=1 is set explicitly.',
    '  Sends: scheduled runs only, findings/non-clean results only — POST JSON {job, verdict, counts, exitCode, summary, timestamp}, 5s timeout; failure is logged and never fails the job.',
    `  Fallback: ${notifyFallbackPath(options)} (endpoint/token missing or POST failed)`,
    '  Note: the CybermanWatch phone API has no notify endpoint yet — a phone-side endpoint is still needed for real watch delivery.',
  ];
}

async function notifyCommand(
  args: string[],
  options: MasterOptions,
  write: (text: string) => void,
): Promise<number> {
  const [action, ...rest] = args;
  if (action === '--help' || action === '-h' || action === 'help') {
    write(MASTER_HELP + '\n');
    return 0;
  }
  const verb = action ?? 'status';
  if (!['on', 'off', 'status', 'test'].includes(verb)) {
    write(`Unknown master notify argument: ${verb}\n${MASTER_HELP}\n`);
    return 2;
  }
  if (verb === 'status' || verb === 'test') {
    if (rest.length > 0) {
      write(`Unknown master notify ${verb} argument: ${rest[0]}\n${MASTER_HELP}\n`);
      return 2;
    }
    const config = await readMasterConfig(options);
    if (verb === 'status') {
      write(notifyStatusLines(config, options).join('\n') + '\n');
      return 0;
    }
    // Explicit test send — the only manual path that POSTs. It runs
    // whether notify is on or off so Joseph can prove an endpoint
    // before enabling; missing endpoint/token falls back to the file.
    const payload: MasterNotifyPayload = {
      source: 'dw-master',
      job: 'master-notify-test',
      verdict: 'test',
      counts: {},
      exitCode: 0,
      summary: 'dw master notify test payload',
      timestamp: (options.now ?? new Date()).toISOString(),
    };
    const result = await deliverNotify(payload, config, options);
    write(`Master notify test: ${result.note}\n`);
    return result.delivered ? 0 : 1;
  }
  // on | off [--endpoint URL] [--clear-endpoint]
  let endpoint: string | undefined;
  let clearEndpoint = false;
  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i]!;
    if (arg === '--endpoint') {
      const value = rest[++i];
      if (!value) {
        write('dw master notify --endpoint needs a URL.\n');
        return 2;
      }
      try {
        endpoint = validateNotifyEndpoint(value);
      } catch (error) {
        write(`${error instanceof Error ? error.message : String(error)}\n`);
        return 2;
      }
    } else if (arg === '--clear-endpoint') {
      clearEndpoint = true;
    } else {
      write(`Unknown master notify ${verb} argument: ${arg}\n${MASTER_HELP}\n`);
      return 2;
    }
  }
  if (endpoint && clearEndpoint) {
    write('Give only one of --endpoint and --clear-endpoint.\n');
    return 2;
  }
  const config = await readMasterConfig(options);
  const previous = notifyState(config);
  config.notify = {
    enabled: verb === 'on',
    ...(clearEndpoint
      ? {}
      : endpoint
        ? { endpoint }
        : previous.endpoint
          ? { endpoint: previous.endpoint }
          : {}),
  };
  await writeMasterConfig(config, options);
  write(notifyStatusLines(config, options).join('\n') + '\n');
  if (verb === 'on' && !config.notify.endpoint) {
    write(
      'Notify is ON but no endpoint is set: scheduled findings will be written to the fallback file, not sent.\n',
    );
  }
  return 0;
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
  // Notify: scheduled runs only, findings/non-clean only, opt-in.
  // Delivery (or its fallback) is logged; it never changes the exit
  // code and never crashes the job.
  if (scheduled && notifyState(config).enabled && masterResultNeedsNotify(result)) {
    const payload: MasterNotifyPayload = {
      source: 'dw-master',
      job,
      verdict: 'findings',
      counts: result.counts ?? {},
      exitCode: result.exitCode,
      summary: result.summary,
      timestamp: startedAt,
    };
    try {
      const delivered = await deliverNotify(payload, config, options);
      await appendFile(
        jobLogPath(job, options),
        `[${startedAt}] ${job} notify: ${delivered.note}\n`,
        {
          mode: 0o600,
        },
      );
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      await appendFile(
        jobLogPath(job, options),
        `[${startedAt}] ${job} notify: failed unexpectedly (${detail}); job result unchanged\n`,
        { mode: 0o600 },
      ).catch(() => {});
    }
  }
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
  lines.push('', ...notifyStatusLines(config, options));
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
  '       dw master notify on|off|status [--endpoint URL]',
  '       dw master notify test',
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
  'notify is opt-in and OFF by default: dw master notify on',
  '--endpoint URL stores the endpoint in the master config (0600,',
  'atomic; --clear-endpoint removes it). Scheduled runs with',
  'findings / a non-clean result POST a JSON summary {job, verdict,',
  'counts, exitCode, summary, timestamp} to that endpoint; clean and',
  'manual runs send nothing. There is no default or guessed phone',
  'endpoint — the CybermanWatch phone API (:8770) has no notify route',
  'yet, so a phone-side endpoint is still needed for real watch',
  'delivery. The token comes only from DW_NOTIFY_TOKEN (Bearer',
  'header; never stored, logged, or printed). TLS verification is on',
  'by default, so the phone API pinned self-signed certificate will',
  'be rejected unless DW_NOTIFY_INSECURE=1 is set explicitly',
  '(rejectUnauthorized: false, warned in notify status). 5s timeout;',
  'missing endpoint/token or a failed POST appends the payload to',
  '~/Library/Logs/dw-toolbox/master-notify.jsonl and logs a line —',
  'notify failure never fails the job. dw master notify test sends a',
  'test payload, only when run explicitly.',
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

/** CLI entry: dw master list|enable|disable|run|log|notify. */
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
  if (subcommand === 'notify') {
    return notifyCommand(jobWord === undefined ? rest : [jobWord, ...rest], options, write);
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
