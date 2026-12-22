/**
 * Cyberman — DW Toolbox device-control command. You will be upgraded.
 *
 * The Cybermen are the device-control side of the roster: CybermanWatch
 * (Apple Watch ↔ Moto G), Cyberman Command Center (Mac dashboard), the
 * CybermanMac agent, and CybermanServer (iPhone 7 home server) live in
 * their own apps; `dw cyberman` is this toolbox's window onto them.
 *
 * `dw cyberman [status]` shows a status board reusing the
 * TARDIS reachability checks (read-only, short timeouts, no tokens).
 * `dw cyberman open` opens the Command Center dashboard in the browser.
 * `dw cyberman upgrade` is the one mutating subcommand: it runs the
 * installed ~/bin/cc-update Command Center updater, if present.
 *
 * Hosts reuse the DW_TARDIS_* env vars (DW_CYBERMAN_* accepted as a
 * fallback) so there is one place to configure LAN addresses. Defaults
 * are example LAN addresses, never anyone's real ones.
 */
import { spawn } from 'node:child_process';
import { access, constants } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { renderStatusBoard, tardisChecks, type TardisCheckResult } from './tardis.js';
import { helpWithPortrait } from './banners.js';

export interface CybermanOptions {
  home?: string;
  env?: NodeJS.ProcessEnv;
  /** Force TTY behavior on/off (tests). Defaults to process.stdout.isTTY. */
  isTTY?: boolean;
  /** Inject check results instead of probing the network (tests). */
  checks?: () => Promise<TardisCheckResult[]>;
  /** Inject browser opening (tests). Resolves true if an opener ran. */
  openUrl?: (url: string) => Promise<boolean>;
  /** Inject the cc-update runner (tests). Never run for real in tests. */
  runUpgrade?: (ccUpdatePath: string) => Promise<number>;
  write?: (text: string) => void;
}

/**
 * Cyberman system checks: the TARDIS probes minus the lights line (that
 * is dashboard territory), with DW_CYBERMAN_* env vars as fallback for
 * the DW_TARDIS_* names so LAN addresses are configured in one place.
 */
export async function cybermanChecks(
  env: NodeJS.ProcessEnv = process.env,
): Promise<TardisCheckResult[]> {
  const merged: NodeJS.ProcessEnv = {
    ...env,
    DW_TARDIS_CC_HOST: env.DW_TARDIS_CC_HOST ?? env.DW_CYBERMAN_CC_HOST,
    DW_TARDIS_MAC_AGENT_HOST: env.DW_TARDIS_MAC_AGENT_HOST ?? env.DW_CYBERMAN_MAC_AGENT_HOST,
    DW_TARDIS_PHONE_HOST: env.DW_TARDIS_PHONE_HOST ?? env.DW_CYBERMAN_PHONE_HOST,
    DW_TARDIS_SERVER_HOST: env.DW_TARDIS_SERVER_HOST ?? env.DW_CYBERMAN_SERVER_HOST,
  };
  const results = await tardisChecks(merged);
  return results.filter((result) => result.name !== 'AiDot lights');
}

/** Command Center dashboard URL, honoring the same host env vars. */
export function commandCenterUrl(env: NodeJS.ProcessEnv = process.env): string {
  const host = env.DW_TARDIS_CC_HOST ?? env.DW_CYBERMAN_CC_HOST ?? '127.0.0.1';
  return `http://${host}:8771`;
}

/** Open a URL in the default browser; resolves false if no opener. Never throws. */
async function openInBrowser(url: string): Promise<boolean> {
  const opener = process.platform === 'darwin' ? 'open' : 'xdg-open';
  return new Promise((resolve) => {
    const child = spawn(opener, [url], { stdio: 'ignore', shell: false, detached: true });
    child.once('error', () => resolve(false));
    child.once('spawn', () => {
      child.unref();
      resolve(true);
    });
  });
}

/** Run cc-update with inherited stdio, streaming its output. */
async function runCcUpdate(ccUpdatePath: string): Promise<number> {
  return new Promise((resolve) => {
    const child = spawn(ccUpdatePath, [], { stdio: 'inherit', shell: false });
    child.once('error', () => resolve(1));
    child.once('close', (code) => resolve(code ?? 1));
  });
}

const CYBERMAN_HELP = [
  'Usage: dw cyberman [status] [--no-animation] [--quiet]',
  '       dw cyberman open',
  '       dw cyberman upgrade',
  '',
  'Cyberman — device control. You will be upgraded.',
  '',
  'dw cyberman        Status board for the Cyberman systems: Command',
  '  [status]         Center and CybermanMac agent (this Mac), the Moto G',
  '                   CybermanWatch phone API, and the iPhone 7',
  '                   CybermanServer. Read-only reachability checks with',
  '                   short timeouts; systems that do not answer are',
  '                   reported, never fatal. No sound — Cybermen do not',
  '                   sing. Alias: dw cybermen.',
  '  --no-animation   Accepted for compatibility; status runs without',
  '  --quiet          art (the Cyberman portrait shows in help only).',
  '',
  'dw cyberman open   Open the Command Center dashboard in your default',
  '                   browser and print its URL. If no opener is found,',
  '                   just prints the URL.',
  '',
  'dw cyberman        MUTATING: runs ~/bin/cc-update, the Command Center',
  '  upgrade          updater, streaming its output and propagating its',
  '                   exit code. This rebuilds/reinstalls Command Center.',
  '                   If cc-update is not installed, says so and does',
  '                   nothing.',
  '',
  'Hosts reuse the TARDIS env vars (DW_CYBERMAN_* works as a fallback):',
  '  DW_TARDIS_PHONE_HOST   Moto G address (default 192.168.1.80)',
  '  DW_TARDIS_SERVER_HOST  iPhone 7 address (default 192.168.1.82)',
  '  DW_TARDIS_CC_HOST      Command Center host (default 127.0.0.1)',
  '  DW_TARDIS_MAC_AGENT_HOST  CybermanMac agent host (default 127.0.0.1)',
].join('\n');

export { CYBERMAN_HELP };

/** CLI entry: dw cyberman [status|open|upgrade] [--no-animation] [--quiet]. */
export async function cybermanCommand(
  args: string[],
  options: CybermanOptions = {},
): Promise<number> {
  const write = options.write ?? ((text: string): void => void process.stdout.write(text));
  const env = options.env ?? process.env;
  const [first, ...rest] = args;

  if (first === '--help' || first === '-h' || first === 'help') {
    write(helpWithPortrait('cyberman', CYBERMAN_HELP, options.isTTY));
    return 0;
  }

  if (first === 'open') {
    if (rest.length > 0) {
      process.stderr.write(
        `Unknown cyberman open argument(s): ${rest.join(' ')}\n${CYBERMAN_HELP}\n`,
      );
      return 2;
    }
    const url = commandCenterUrl(env);
    const opened = await (options.openUrl ?? openInBrowser)(url).catch(() => false);
    write(
      opened
        ? `Opening Command Center: ${url}\n`
        : `Command Center dashboard: ${url}\n(no browser opener found — open it yourself)\n`,
    );
    return 0;
  }

  if (first === 'upgrade') {
    if (rest.length > 0) {
      process.stderr.write(
        `Unknown cyberman upgrade argument(s): ${rest.join(' ')}\n${CYBERMAN_HELP}\n`,
      );
      return 2;
    }
    const home = options.home ?? os.homedir();
    const ccUpdatePath = path.join(home, 'bin', 'cc-update');
    try {
      await access(ccUpdatePath, constants.X_OK);
    } catch {
      write(
        `cc-update not found at ${ccUpdatePath} — nothing upgraded.\n` +
          'Install the Command Center updater there first, then re-run: dw cyberman upgrade\n',
      );
      return 1;
    }
    write(`Upgrading Command Center via ${ccUpdatePath} ...\n`);
    return (options.runUpgrade ?? runCcUpdate)(ccUpdatePath);
  }

  const statusArgs = first === 'status' ? rest : args;
  const known = new Set(['--no-animation', '--quiet']);
  const unknown = statusArgs.filter((arg) => !known.has(arg));
  if (unknown.length > 0) {
    process.stderr.write(`Unknown cyberman argument(s): ${unknown.join(' ')}\n${CYBERMAN_HELP}\n`);
    return 2;
  }

  const results = await (options.checks ?? (() => cybermanChecks(env)))();
  write(
    'DELETE. DELETE.\n\n' +
      renderStatusBoard(
        results,
        'Cyberman systems status:',
        (answering, checked) => `${answering}/${checked} systems answering. You will be upgraded.`,
      ) +
      '\n',
  );
  return 0;
}
