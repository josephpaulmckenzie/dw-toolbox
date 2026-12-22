/**
 * dw companion — first-run onboarding for a fresh public-repo clone.
 *
 * The companion walks a new traveller through setup: it checks the
 * prerequisites (Node >= 24, git present, the `dw test self` route
 * answering), explains the DW_TARDIS_* LAN host exports, and then — in a
 * terminal only, one explicit yes per item — offers to append missing
 * exports to ~/.zprofile, enable Master scheduler jobs (delegating to
 * `dw master enable`), and pin LAN devices (delegating to
 * `dw lan expect`).
 *
 * Safety: non-TTY runs and `--dry-run` print the plan and change
 * nothing. Existing export lines in ~/.zprofile are never overwritten
 * or duplicated. Nothing here commits, pushes, or enables a schedule
 * by itself — every mutation needs its own terminal yes, and Master /
 * LAN writes go through their own commands' logic. Exit code is 0 for
 * a completed walkthrough (failed checks are reported, not fatal);
 * unknown arguments exit 2. The TARDIS-door portrait shows in help
 * only; runs are clean.
 */
import { execFile } from 'node:child_process';
import { appendFile, mkdir, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import {
  isValidIpv4,
  lanCommand,
  readLanConfig,
  resolveLanDevices,
  type LanDevice,
  type LanOptions,
} from './lan.js';
import {
  MASTER_JOBS,
  masterCommand,
  readMasterConfig,
  type MasterConfig,
  type MasterJob,
  type MasterOptions,
} from './master.js';

const execFileAsync = promisify(execFile);

/** The three LAN host exports companion explains and can append. */
export const HOST_EXPORTS = [
  {
    envVar: 'DW_TARDIS_PHONE_HOST',
    device: 'moto',
    what: 'Moto G — CybermanWatch phone API (dw tardis / dw cyberman / dw lan moto)',
  },
  {
    envVar: 'DW_TARDIS_SERVER_HOST',
    device: 'iphone',
    what: 'iPhone 7 — CybermanServer (dw tardis / dw cyberman / dw lan iphone)',
  },
  {
    envVar: 'DW_TARDIS_MAC_AGENT_HOST',
    device: 'mac',
    what: 'this Mac — CybermanMac agent (dw tardis / dw lan mac)',
  },
] as const;

export interface CompanionOptions {
  env?: NodeJS.ProcessEnv;
  home?: string;
  write?: (text: string) => void;
  /** Force TTY behavior on/off (tests). Defaults to stdin+stdout TTY. */
  isTTY?: boolean;
  /** Inject the yes/no prompt (tests). */
  ask?: (question: string) => Promise<boolean>;
  /** Inject the value prompt (tests); empty answer means the default. */
  askValue?: (question: string, defaultValue: string) => Promise<string>;
  /** Inject the Node version string, e.g. "v24.1.0" (tests). */
  nodeVersion?: string;
  /** Inject the git check (tests): version text, or null when absent. */
  gitCheck?: () => Promise<string | null>;
  /** Inject the dw test self route check (tests). */
  selfTestCheck?: () => Promise<boolean>;
  /** Inject Master enabling (tests); default delegates to dw master. */
  enableMaster?: (job: MasterJob) => Promise<number>;
  /** Inject LAN pinning (tests); default delegates to dw lan expect. */
  pinLan?: (name: string, ip: string) => Promise<number>;
  /** Passed through to dw master / dw lan delegation (tests). */
  masterOptions?: MasterOptions;
  lanOptions?: LanOptions;
}

/** Parse a Node version string; ok when the major is >= 24. */
export function checkNodeVersion(version: string): { ok: boolean; major: number | null } {
  const match = /^v?(\d+)\./.exec(version.trim());
  const major = match ? Number(match[1]) : null;
  return { ok: major !== null && major >= 24, major };
}

/** A host value safe to write into an export line: IPv4 or hostname. */
export function isValidHostValue(value: string): boolean {
  if (isValidIpv4(value)) return true;
  if (/^[0-9.]+$/.test(value)) return false; // dotted-numeric must be a real IPv4
  return /^[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?)*$/.test(
    value,
  );
}

/**
 * Export lines already present in shell-profile text, as var -> raw
 * value. Matches `export VAR=...` (optionally indented); a commented
 * line does not count, so companion never duplicates a live export and
 * never treats a comment as one.
 */
export function existingExports(profileText: string): Map<string, string> {
  const found = new Map<string, string>();
  for (const line of profileText.split('\n')) {
    const match = /^\s*export\s+([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line);
    if (match && !found.has(match[1]!)) found.set(match[1]!, match[2]!.trim());
  }
  return found;
}

export interface ExportEntry {
  envVar: string;
  value: string;
}

/**
 * Append export lines to ~/.zprofile — append only, never overwrite,
 * never duplicate a var that already has an export line. Creates the
 * file (and home) when missing. Returns what was appended vs skipped.
 */
export async function appendZprofileExports(
  home: string,
  entries: readonly ExportEntry[],
): Promise<{ profilePath: string; appended: ExportEntry[]; skipped: ExportEntry[] }> {
  const profilePath = path.join(home, '.zprofile');
  let existingText = '';
  try {
    existingText = await readFile(profilePath, 'utf8');
  } catch (error) {
    if ((error as { code?: string }).code !== 'ENOENT') throw error;
  }
  const present = existingExports(existingText);
  const appended: ExportEntry[] = [];
  const skipped: ExportEntry[] = [];
  for (const entry of entries) {
    if (present.has(entry.envVar) || appended.some((done) => done.envVar === entry.envVar)) {
      skipped.push(entry);
    } else {
      appended.push(entry);
    }
  }
  if (appended.length > 0) {
    await mkdir(home, { recursive: true });
    const header = existingText.includes('# dw companion')
      ? ''
      : '# dw companion — TARDIS/Cyberman LAN hosts\n';
    const separator = existingText === '' || existingText.endsWith('\n') ? '' : '\n';
    const block =
      separator +
      header +
      appended.map((entry) => `export ${entry.envVar}=${entry.value}`).join('\n') +
      '\n';
    await appendFile(profilePath, block, 'utf8');
  }
  return { profilePath, appended, skipped };
}

async function gitCheckDefault(): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync('git', ['--version'], { timeout: 5000 });
    return stdout.trim() || 'git';
  } catch {
    return null;
  }
}

/**
 * Verify the `dw test self` route answers by asking this build for its
 * help (cheap; the full self-test runs suites and stays the user's to
 * run). False when the built CLI cannot be reached, e.g. from source.
 */
async function selfTestCheckDefault(): Promise<boolean> {
  const cliPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'cli.js');
  try {
    const { stdout } = await execFileAsync(process.execPath, [cliPath, 'help', 'test', 'self'], {
      timeout: 10_000,
    });
    return stdout.includes('Usage: dw test self');
  } catch {
    return false;
  }
}

function defaultAsk(): (question: string) => Promise<boolean> {
  return async (question: string): Promise<boolean> => {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    try {
      const answer = await rl.question(`${question} [y/N] `);
      return /^y(es)?$/i.test(answer.trim());
    } finally {
      rl.close();
    }
  };
}

function defaultAskValue(): (question: string, defaultValue: string) => Promise<string> {
  return async (question: string, defaultValue: string): Promise<string> => {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    try {
      const answer = await rl.question(`${question} [${defaultValue}] `);
      return answer.trim() === '' ? defaultValue : answer.trim();
    } finally {
      rl.close();
    }
  };
}

const COMPANION_DOOR = [
  '    _____________',
  '   |   POLICE    |',
  '   |     BOX     |',
  '   |  ┌───┬───┐  |',
  '   |  │   │   │  |',
  '   |  ├───┼───┤  |',
  '   |  │   │ ○ │  |',
  '   |  └───┴───┘  |',
  '   |_____________|',
].join('\n');

const COMPANION_HELP = [
  'Usage: dw companion [--dry-run]',
  '',
  'First-run onboarding for a fresh clone of the public dw-toolbox',
  'repo. The companion checks the prerequisites (Node >= 24, git',
  'present, the dw test self route answering), explains the',
  'DW_TARDIS_* LAN host exports, and offers the setup steps one at a',
  'time, each needing its own terminal yes:',
  '',
  '  1. Append missing DW_TARDIS_PHONE_HOST / DW_TARDIS_SERVER_HOST /',
  '     DW_TARDIS_MAC_AGENT_HOST exports to ~/.zprofile (values',
  '     prompted, defaults from your dw lan pins; existing export',
  '     lines are never overwritten or duplicated).',
  '  2. Enable Master scheduler jobs, chosen from the allowlist and',
  '     delegated to dw master enable — nothing is scheduled without',
  '     your yes per job.',
  '  3. Pin LAN devices, delegated to dw lan expect.',
  '',
  'Non-TTY runs and --dry-run print the plan only and change nothing.',
  'Companion never commits, pushes, or enables a schedule by itself.',
  'Exit 0 when the walkthrough completes (failed checks are reported,',
  'not fatal); unknown arguments exit 2. Door portrait in help only.',
].join('\n');

export { COMPANION_HELP, COMPANION_DOOR };

/** CLI entry: dw companion [--dry-run]. */
export async function companionCommand(
  args: string[],
  options: CompanionOptions = {},
): Promise<number> {
  const write = options.write ?? ((text: string): void => void process.stdout.write(text));
  const env = options.env ?? process.env;
  const home = path.resolve(options.home ?? env.HOME ?? os.homedir());
  const words = args.filter((arg) => arg !== '--quiet' && arg !== '--no-animation');

  if (words.includes('--help') || words.includes('-h') || words[0] === 'help') {
    write(`${COMPANION_DOOR}\n\n${COMPANION_HELP}\n`);
    return 0;
  }
  const unknown = words.filter((arg) => arg !== '--dry-run');
  if (unknown.length > 0) {
    write(`Unknown companion argument(s): ${unknown.join(' ')}\n${COMPANION_HELP}\n`);
    return 2;
  }

  const dryRun = words.includes('--dry-run');
  const isTTY = options.isTTY ?? Boolean(process.stdin.isTTY && process.stdout.isTTY);
  const interactive = isTTY && !dryRun;
  const ask = options.ask ?? defaultAsk();
  const askValue = options.askValue ?? defaultAskValue();

  const lines: string[] = [
    'DW COMPANION — first-run setup for your dw-toolbox clone.',
    interactive
      ? 'Each change below needs your own yes; Enter accepts a shown default.'
      : dryRun
        ? 'Dry run: plan only — nothing will be changed.'
        : 'Not a terminal: plan only — nothing will be changed. Re-run in a terminal to apply.',
    '',
    'Fresh clone, the short version:',
    '  git clone https://github.com/josephpaulmckenzie/dw-toolbox.git',
    '  cd dw-toolbox && npm ci --ignore-scripts && npm run build',
    '  ln -sf "$PWD/dist/cli.js" ~/bin/dw   (with ~/bin on PATH)',
    '  dw test self && dw doctor',
    '',
    'CHECKS',
  ];

  const nodeVersion = options.nodeVersion ?? process.version;
  const node = checkNodeVersion(nodeVersion);
  lines.push(
    node.ok
      ? `  ● Node ${nodeVersion} (>= 24 required)`
      : `  ✗ Node ${nodeVersion} — dw-toolbox needs Node >= 24; install a newer Node, then re-run.`,
  );
  const gitVersion = await (options.gitCheck ?? gitCheckDefault)().catch(() => null);
  lines.push(
    gitVersion
      ? `  ● git present (${gitVersion})`
      : '  ✗ git not found on PATH — install git (Xcode Command Line Tools on macOS), then re-run.',
  );
  const selfTestOk = await (options.selfTestCheck ?? selfTestCheckDefault)().catch(() => false);
  lines.push(
    selfTestOk
      ? '  ● dw test self route answers (run it for the full self-test)'
      : '  ✗ dw test self route did not answer — build first (npm run build), then run: dw test self',
  );

  // LAN pins drive the export/pin defaults; read-only here.
  const lanOptions: LanOptions = { env, home, write, ...options.lanOptions };
  let devices: LanDevice[] = [];
  let lanConfigExists = false;
  try {
    const { config, exists } = await readLanConfig(lanOptions);
    lanConfigExists = exists;
    devices = resolveLanDevices(config, env);
  } catch (error) {
    lines.push(
      `  ✗ LAN config unreadable: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const deviceByName = new Map(devices.map((device) => [device.name, device]));

  let profileText = '';
  try {
    profileText = await readFile(path.join(home, '.zprofile'), 'utf8');
  } catch {}
  const presentExports = existingExports(profileText);

  lines.push(
    '',
    'LAN HOST EXPORTS — where dw tardis / dw cyberman / dw lan look:',
    '  (defaults below are the current dw lan pins; adapt to your LAN)',
  );
  for (const host of HOST_EXPORTS) {
    const device = deviceByName.get(host.device);
    const fallback = device?.ip ?? '(no pin)';
    const current = env[host.envVar];
    const inProfile = presentExports.get(host.envVar);
    lines.push(
      `  ${host.envVar}=${fallback}  ${host.what}` +
        (current ? `  [env now: ${current}]` : '') +
        (inProfile !== undefined
          ? `  [already in ~/.zprofile: ${inProfile} — left untouched]`
          : '  [not in ~/.zprofile yet]'),
    );
  }
  write(lines.join('\n') + '\n');

  // 1. Exports to ~/.zprofile.
  const missing = HOST_EXPORTS.filter((host) => !presentExports.has(host.envVar));
  if (!interactive) {
    write(
      missing.length > 0
        ? `\nPlan: would offer to append ${missing.map((host) => host.envVar).join(', ')} ` +
            'to ~/.zprofile (prompted values, lan-pin defaults, never overwriting).\n'
        : '\nPlan: all three exports already in ~/.zprofile — nothing to append.\n',
    );
  } else if (missing.length === 0) {
    write('\nAll three exports already in ~/.zprofile — nothing to append.\n');
  } else {
    const accepted: ExportEntry[] = [];
    for (const host of missing) {
      const fallback = deviceByName.get(host.device)?.ip ?? '';
      const value = await askValue(`Value for ${host.envVar} (${host.what})?`, fallback);
      if (!isValidHostValue(value)) {
        write(`Skipped ${host.envVar}: "${value}" is not an IPv4 address or hostname.\n`);
        continue;
      }
      if (await ask(`Append "export ${host.envVar}=${value}" to ~/.zprofile?`)) {
        accepted.push({ envVar: host.envVar, value });
      } else {
        write(`Skipped ${host.envVar}.\n`);
      }
    }
    if (accepted.length > 0) {
      const result = await appendZprofileExports(home, accepted);
      for (const entry of result.appended) {
        write(`Appended export ${entry.envVar}=${entry.value} to ${result.profilePath}\n`);
      }
      for (const entry of result.skipped) {
        write(`Left ${entry.envVar} untouched — an export line already exists.\n`);
      }
      if (result.appended.length > 0) {
        write('Open a new terminal (or run: source ~/.zprofile) to pick them up.\n');
      }
    }
  }

  // 2. Master jobs.
  const masterOptions: MasterOptions = { env, home, write, ...options.masterOptions };
  const masterConfig: MasterConfig = await readMasterConfig(masterOptions).catch(() => ({
    version: 1 as const,
    jobs: {},
  }));
  write('\nMASTER SCHEDULER JOBS (allowlist; nothing enabled without your yes):\n');
  for (const job of MASTER_JOBS) {
    const enabled = masterConfig.jobs[job]?.enabled === true;
    write(`  ${job.padEnd(16)} ${enabled ? 'ENABLED' : 'disabled'}\n`);
  }
  if (!interactive) {
    write('Plan: would offer each disabled job for dw master enable, one yes per job.\n');
  } else {
    const enableMaster =
      options.enableMaster ??
      ((job: MasterJob): Promise<number> => masterCommand(['enable', job], masterOptions));
    for (const job of MASTER_JOBS) {
      if (masterConfig.jobs[job]?.enabled) continue;
      if (
        await ask(`Enable master job ${job} on its default schedule (dw master enable ${job})?`)
      ) {
        const code = await enableMaster(job);
        if (code !== 0) write(`dw master enable ${job} exited ${code} — left as-is.\n`);
      } else {
        write(`Skipped ${job} — stays disabled.\n`);
      }
    }
  }

  // 3. LAN pins.
  write(`\nLAN PINS${lanConfigExists ? '' : ' (no lan config yet — built-in defaults shown)'}:\n`);
  for (const device of devices) {
    write(
      `  ${device.name.padEnd(8)} ${device.ip.padEnd(16)} ${device.label} [${device.source}]\n`,
    );
  }
  if (!interactive) {
    write('Plan: would offer each device for dw lan expect <name> <ip>, one yes per device.\n');
  } else {
    const pinLan =
      options.pinLan ??
      ((name: string, ip: string): Promise<number> => lanCommand(['expect', name, ip], lanOptions));
    for (const device of devices) {
      const ip = await askValue(`Expected IP for ${device.name} (${device.label})?`, device.ip);
      if (!isValidIpv4(ip)) {
        write(`Skipped ${device.name}: "${ip}" is not a valid IPv4 address.\n`);
        continue;
      }
      if (device.source === 'config' && ip === device.ip) {
        write(`${device.name} already pinned to ${ip} — left untouched.\n`);
        continue;
      }
      if (await ask(`Pin it with: dw lan expect ${device.name} ${ip}?`)) {
        const code = await pinLan(device.name, ip);
        if (code !== 0) write(`dw lan expect ${device.name} exited ${code} — left as-is.\n`);
      } else {
        write(`Skipped ${device.name}.\n`);
      }
    }
  }

  write(
    '\nDone. Next: dw test self, dw doctor, dw lan check, dw master list.\n' +
      'Companion committed, pushed, and scheduled nothing by itself.\n',
  );
  return 0;
}
