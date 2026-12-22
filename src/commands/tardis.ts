/**
 * The TARDIS — DW Toolbox materialization + Cyberman status board.
 *
 * `dw tardis` materializes (ASCII police box fading in with a synthesized
 * wheeze-and-groan, no copyrighted audio, no external files) and then lands
 * a status board for the Cyberman setup: Command Center and the
 * CybermanMac agent on this Mac, the Moto G CybermanWatch phone API, and
 * the iPhone 7 CybermanServer. Checks are short-timeout and read-only; a
 * device that does not answer renders as "not answering", never a crash.
 * No tokens or authenticated calls are used — reachability only.
 *
 * `dw tardis back [NAME]` is the time-travel side: it lists Weeping Angel
 * snapshots and prints the dry-run restore instructions for the latest (or
 * named) one. It never extracts or overwrites anything itself.
 */
import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { angelList, type AngelManifest } from './angel.js';
import { formatBytes } from './dalek.js';

/** One row of the materialization status board. `ok: null` = not checked. */
export interface TardisCheckResult {
  name: string;
  target: string;
  ok: boolean | null;
  detail: string;
  hint?: string;
}

export interface TardisOptions {
  home?: string;
  snapshotDir?: string;
  env?: NodeJS.ProcessEnv;
  /** Force TTY behavior on/off (tests). Defaults to process.stdout.isTTY. */
  isTTY?: boolean;
  /** Inject check results instead of probing the network (tests). */
  checks?: () => Promise<TardisCheckResult[]>;
  /** Inject sound playback instead of spawning a player (tests). */
  playSound?: () => Promise<void>;
  /** Frame delay in ms (tests). Defaults to 550. */
  frameDelayMs?: number;
  write?: (text: string) => void;
}

const CHECK_TIMEOUT_MS = 1500;
const FRAME_DELAY_MS = 550;

/**
 * The police box, drawn once. The lamp line is swapped per frame so it
 * flashes while materializing. Kept plain-ASCII apart from box shading so
 * it renders in any terminal.
 */
const BOX_LINES = [
  '        _______________',
  '       |  POLICE  BOX  |',
  '       |_______________|',
  '       | [] [] | [] [] |',
  '       | [] [] | [] [] |',
  '       |_______|_______|',
  '       |  ___  |  ___  |',
  '       | |   | | |   | |',
  '       | |___| | |___| |',
  '       |  ___  |  ___  |',
  '       | |   | | |   | |',
  '       | |___| | |___| |',
  '       |_______|_______|',
  '      _|_______________|_',
] as const;

const LAMP_ON = '              ( * )';
const LAMP_OFF = '              (   )';
const LAMP_ROOF = '           ___|___|___';

/** Render one TARDIS frame. `opacity` 0..1 drives dim/faint/solid ANSI. */
export function renderTardisFrame(opacity: number, lampOn: boolean, color = true): string {
  const lines = [lampOn ? LAMP_ON : LAMP_OFF, LAMP_ROOF, ...BOX_LINES];
  if (!color) return lines.join('\n');
  // Blue police box; faint while phasing in, bright and bold once solid.
  const code =
    opacity >= 1
      ? '\x1b[1;34m'
      : opacity >= 0.6
        ? '\x1b[34m'
        : opacity >= 0.3
          ? '\x1b[2;34m'
          : '\x1b[2m';
  const lamp = lampOn ? '\x1b[1;33m' : '\x1b[2m';
  return lines.map((line, index) => `${index === 0 ? lamp : code}${line}\x1b[0m`).join('\n');
}

/**
 * Materialization frames: phase in and out a few times, lamp flashing,
 * ending solid. Pure function so tests can assert the sequence.
 */
export function tardisFrames(color = true): string[] {
  const opacities = [0.15, 0.45, 0.15, 0.7, 0.3, 0.85, 0.5, 1];
  return opacities.map((opacity, index) => renderTardisFrame(opacity, index % 2 === 0, color));
}

/**
 * Synthesize the wheeze-and-groan as a 16-bit mono PCM WAV in memory.
 * A low fundamental sweeps up and down under a slow pulsing envelope with
 * harmonics and a breath of filtered noise — evokes the materialization
 * groan without using any recorded audio. Pure function for tests.
 */
export function synthesizeWheezeWav(durationSeconds = 4.4, sampleRate = 22050): Buffer {
  const samples = Math.max(1, Math.floor(durationSeconds * sampleRate));
  const data = Buffer.alloc(44 + samples * 2);
  // RIFF/WAVE header, PCM16 mono.
  data.write('RIFF', 0);
  data.writeUInt32LE(36 + samples * 2, 4);
  data.write('WAVE', 8);
  data.write('fmt ', 12);
  data.writeUInt32LE(16, 16);
  data.writeUInt16LE(1, 20); // PCM
  data.writeUInt16LE(1, 22); // mono
  data.writeUInt32LE(sampleRate, 24);
  data.writeUInt32LE(sampleRate * 2, 28);
  data.writeUInt16LE(2, 32);
  data.writeUInt16LE(16, 34);
  data.write('data', 36);
  data.writeUInt32LE(samples * 2, 40);

  let phase = 0;
  let noiseState = 0;
  // Deterministic pseudo-noise so the WAV is reproducible in tests.
  let seed = 0x2f6e2b1;
  const noise = (): number => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x40000000 - 1;
  };

  for (let i = 0; i < samples; i++) {
    const t = i / sampleRate;
    const progress = i / samples;
    // Groan pitch: slow sweep between ~52 and ~96 Hz, settling lower.
    const sweep = 74 + 22 * Math.sin(2 * Math.PI * 0.55 * t) - 10 * progress;
    phase += (2 * Math.PI * sweep) / sampleRate;
    // Pulsing wheeze envelope (~1.1 Hz) inside an overall fade in/out.
    const pulse = 0.55 + 0.45 * Math.sin(2 * Math.PI * 1.1 * t - Math.PI / 2);
    const fade = Math.min(1, progress / 0.12) * Math.min(1, (1 - progress) / 0.18);
    const envelope = Math.max(0, pulse) * fade;
    // Filtered noise = the breathy wheeze on top of the groan.
    noiseState += 0.08 * (noise() - noiseState);
    const tone =
      Math.sin(phase) +
      0.55 * Math.sin(2 * phase) +
      0.28 * Math.sin(3 * phase) +
      0.12 * Math.sin(4.02 * phase);
    const sample = Math.max(-1, Math.min(1, (0.42 * tone + 0.5 * noiseState) * envelope));
    data.writeInt16LE(Math.round(sample * 32767 * 0.8), 44 + i * 2);
  }
  return data;
}

/** Play the synthesized wheeze with the platform player; never throws. */
async function playWheeze(): Promise<void> {
  const players = process.platform === 'darwin' ? ['afplay'] : ['aplay', 'paplay', 'ffplay'];
  let dir: string | undefined;
  try {
    dir = await mkdtemp(path.join(os.tmpdir(), 'dw-tardis-'));
    const file = path.join(dir, 'materialize.wav');
    await writeFile(file, synthesizeWheezeWav());
    for (const player of players) {
      const played = await new Promise<boolean>((resolve) => {
        const args =
          player === 'ffplay' ? ['-nodisp', '-autoexit', '-loglevel', 'quiet', file] : [file];
        const child = spawn(player, args, { stdio: 'ignore', shell: false });
        const timer = setTimeout(() => {
          child.kill();
          resolve(true);
        }, 8000);
        child.once('error', () => {
          clearTimeout(timer);
          resolve(false);
        });
        child.once('close', () => {
          clearTimeout(timer);
          resolve(true);
        });
      });
      if (played) break;
    }
  } catch {
    // No player / no tmp: materialize silently.
  } finally {
    if (dir) await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

/** TCP reachability probe with a hard timeout. Resolves false, never rejects. */
function tcpCheck(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    const done = (ok: boolean): void => {
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(CHECK_TIMEOUT_MS);
    socket.once('connect', () => done(true));
    socket.once('timeout', () => done(false));
    socket.once('error', () => done(false));
  });
}

/**
 * Extract the Command Center version from its dashboard body. The page
 * carries other version-like numbers (assets, update notices) that can
 * appear earlier, so prefer the labeled "Command Center vX.Y.Z" string
 * the dashboard itself serves; fall back to the first generic match.
 */
export function extractCommandCenterVersion(body: string): string | undefined {
  return body.match(/Command Center v(\d+\.\d+\.\d+)/)?.[1] ?? body.match(/v?(\d+\.\d+\.\d+)/)?.[1];
}

/**
 * Command Center probe: any HTTP response (including 403) means it is
 * alive. Reads a bounded slice of the body only to look for a version
 * string it already serves; no auth, no invented endpoints.
 */
function commandCenterCheck(host: string, port: number): Promise<{ ok: boolean; detail: string }> {
  return new Promise((resolve) => {
    const request = http.get({ host, port, path: '/', timeout: CHECK_TIMEOUT_MS }, (response) => {
      let body = '';
      response.on('data', (chunk: Buffer) => {
        if (body.length < 262144) body += chunk.toString('utf8');
      });
      response.on('end', () => {
        const version = extractCommandCenterVersion(body);
        resolve({
          ok: true,
          detail:
            `answering on http://${host}:${port}` +
            (version ? ` (v${version})` : '') +
            (response.statusCode === 403 ? ' — sign-in gate up' : ''),
        });
      });
      response.on('error', () =>
        resolve({ ok: true, detail: `answering on http://${host}:${port}` }),
      );
    });
    request.once('timeout', () => {
      request.destroy();
      resolve({ ok: false, detail: 'not answering' });
    });
    request.once('error', () => resolve({ ok: false, detail: 'not answering' }));
  });
}

/**
 * Probe the Cyberman setup in parallel. Hosts are env-configurable
 * because LAN addresses change; defaults are example LAN addresses.
 */
export async function tardisChecks(
  env: NodeJS.ProcessEnv = process.env,
): Promise<TardisCheckResult[]> {
  const ccHost = env.DW_TARDIS_CC_HOST ?? '127.0.0.1';
  const macAgentHost = env.DW_TARDIS_MAC_AGENT_HOST ?? '127.0.0.1';
  const phoneHost = env.DW_TARDIS_PHONE_HOST ?? '192.168.1.80';
  const serverHost = env.DW_TARDIS_SERVER_HOST ?? '192.168.1.82';

  const [cc, macAgent, phone, server] = await Promise.all([
    commandCenterCheck(ccHost, 8771),
    tcpCheck(macAgentHost, 8765),
    tcpCheck(phoneHost, 8770),
    tcpCheck(serverHost, 8000),
  ]);

  return [
    {
      name: 'Command Center (this Mac)',
      target: `${ccHost}:8771`,
      ok: cc.ok,
      detail: cc.detail,
      ...(cc.ok ? {} : { hint: 'is the Command Center app running on this Mac?' }),
    },
    {
      name: 'CybermanMac agent (this Mac)',
      target: `${macAgentHost}:8765`,
      ok: macAgent,
      detail: macAgent ? 'answering' : 'not answering',
      ...(macAgent ? {} : { hint: 'agent may not be running on this Mac' }),
    },
    {
      name: 'Moto G — CybermanWatch phone API',
      target: `${phoneHost}:8770`,
      ok: phone,
      detail: phone ? 'answering' : 'not answering',
      ...(phone
        ? {}
        : {
            hint: 'bridge off, phone asleep, or LAN address changed (DW_TARDIS_PHONE_HOST)',
          }),
    },
    {
      name: 'iPhone 7 — CybermanServer',
      target: `${serverHost}:8000`,
      ok: server,
      detail: server ? 'answering' : 'not answering',
      ...(server
        ? {}
        : {
            hint: 'server asleep/off Wi-Fi, or LAN address changed (DW_TARDIS_SERVER_HOST)',
          }),
    },
    {
      name: 'AiDot lights',
      target: 'via Command Center',
      ok: null,
      detail: 'check state in the Command Center dashboard',
    },
  ];
}

/** Render a status board. Pure function for tests; header/footer overridable. */
export function renderStatusBoard(
  results: TardisCheckResult[],
  header = 'The TARDIS has materialized. Cyberman setup status:',
  footer: (answering: number, checked: number) => string = (answering, checked) =>
    `${answering}/${checked} systems answering. Allons-y!`,
): string {
  const lines = [header, ''];
  const nameWidth = Math.max(...results.map((r) => r.name.length));
  for (const result of results) {
    const mark = result.ok === null ? '○' : result.ok ? '●' : '✗';
    lines.push(`  ${mark} ${result.name.padEnd(nameWidth)}  ${result.detail}  [${result.target}]`);
    if (result.hint) lines.push(`      hint: ${result.hint}`);
  }
  const answering = results.filter((r) => r.ok === true).length;
  const checked = results.filter((r) => r.ok !== null).length;
  lines.push('', footer(answering, checked));
  return lines.join('\n');
}

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Animate equal-height frames on a TTY; cursor always restored, even on
 * Ctrl-C. Shared by the TARDIS and Cyberman entrances. Throws on interrupt
 * after printing `abortMessage`.
 */
export async function animateFrames(
  write: (text: string) => void,
  frames: string[],
  frameDelayMs: number,
  abortMessage: string,
): Promise<void> {
  const height = frames[0]!.split('\n').length;
  let interrupted = false;
  const onSigint = (): void => {
    interrupted = true;
  };
  process.once('SIGINT', onSigint);
  write('\x1b[?25l'); // hide cursor
  try {
    for (let index = 0; index < frames.length; index++) {
      if (interrupted) break;
      if (index > 0) write(`\x1b[${height}A`);
      write(frames[index]! + '\n');
      if (index < frames.length - 1) await delay(frameDelayMs);
    }
  } finally {
    write('\x1b[?25h'); // show cursor, always
    process.removeListener('SIGINT', onSigint);
  }
  if (interrupted) {
    write(`\n${abortMessage}\n`);
    process.exitCode = 130;
    throw new Error('interrupted');
  }
}

/** Animate materialization on a TTY; cursor always restored, even on Ctrl-C. */
async function animate(write: (text: string) => void, frameDelayMs: number): Promise<void> {
  await animateFrames(
    write,
    tardisFrames(true),
    frameDelayMs,
    'Materialization aborted. She hates it when you do that.',
  );
}

const TARDIS_HELP = [
  'Usage: dw tardis [--no-sound] [--no-animation] [--quiet]',
  '       dw tardis back [NAME]',
  '',
  'The TARDIS — materialize the whole Cyberman setup.',
  '',
  'dw tardis          Materialize: police box fades in with a synthesized',
  '                   wheeze-and-groan, then a status board checks Command',
  '                   Center + CybermanMac agent (this Mac), the Moto G',
  '                   CybermanWatch phone API, and the iPhone 7',
  '                   CybermanServer. Read-only reachability checks with',
  '                   short timeouts; devices that do not answer are',
  '                   reported, never fatal.',
  '  --no-sound       Skip the materialization sound.',
  '  --no-animation   Skip the animation; print the box once.',
  '  --quiet          Both of the above. (Non-TTY output is always quiet.)',
  '',
  'dw tardis back     Time travel: list Weeping Angel snapshots and print',
  '  [NAME]           dry-run restore instructions for the latest (or',
  '                   named) snapshot. Never extracts or overwrites.',
  '',
  'Hosts default to example LAN addresses; set your real ones via env vars:',
  '  DW_TARDIS_PHONE_HOST   Moto G address (default 192.168.1.80)',
  '  DW_TARDIS_SERVER_HOST  iPhone 7 address (default 192.168.1.82)',
  '  DW_TARDIS_CC_HOST      Command Center host (default 127.0.0.1)',
  '  DW_TARDIS_MAC_AGENT_HOST  CybermanMac agent host (default 127.0.0.1)',
].join('\n');

export { TARDIS_HELP };

/** `dw tardis back [NAME]` — Angel snapshot time travel, dry-run only. */
async function tardisBack(
  name: string | undefined,
  options: TardisOptions,
  write: (text: string) => void,
): Promise<number> {
  const manifests: AngelManifest[] = await angelList(options);
  if (manifests.length === 0) {
    write('No Angel snapshots to travel back to yet.\n' + 'Capture one first: dw angel snapshot\n');
    return 1;
  }
  const manifest = name ? manifests.find((m) => m.name === name) : manifests[0];
  if (!manifest) {
    write(
      `No snapshot named ${name}. Available snapshots (newest first):\n` +
        manifests.map((m) => `  ${m.name}  ${m.createdAt}`).join('\n') +
        '\n',
    );
    return 1;
  }
  const destination = path.join(
    path.dirname(manifest.source),
    `${path.basename(manifest.source)}-restored-${manifest.name}`,
  );
  write(
    'Time travel is dry-run only. Nothing was extracted.\n' +
      'Snapshots on the timeline (newest first):\n' +
      manifests
        .map(
          (m) =>
            `  ${m.name === manifest.name ? '→' : ' '} ${m.name}  ${m.createdAt}  ` +
            `${m.fileCount} files  ${formatBytes(m.archiveBytes)}`,
        )
        .join('\n') +
      '\n\n' +
      `To land at ${manifest.name} in a new folder (never overwriting the original), run:\n\n` +
      `  mkdir -p '${destination}' && tar -xzf '${manifest.archive}' -C '${destination}' --strip-components=1\n\n` +
      `Snapshot: ${manifest.name}, ${manifest.fileCount} files, source ${manifest.source}\n`,
  );
  return 0;
}

/** CLI entry: dw tardis [--no-sound] [--no-animation] [--quiet] | back [NAME]. */
export async function tardisCommand(args: string[], options: TardisOptions = {}): Promise<number> {
  const write = options.write ?? ((text: string): void => void process.stdout.write(text));
  const [first, ...rest] = args;
  if (first === '--help' || first === '-h' || first === 'help') {
    write(TARDIS_HELP + '\n');
    return 0;
  }
  if (first === 'back') {
    if (rest.includes('--help') || rest.includes('-h')) {
      write(TARDIS_HELP + '\n');
      return 0;
    }
    if (rest.length > 1) {
      process.stderr.write(
        `Unknown tardis back argument(s): ${rest.slice(1).join(' ')}\n${TARDIS_HELP}\n`,
      );
      return 2;
    }
    return tardisBack(rest[0], options, write);
  }

  const known = new Set(['--no-sound', '--no-animation', '--quiet']);
  const unknown = args.filter((arg) => !known.has(arg));
  if (unknown.length > 0) {
    process.stderr.write(`Unknown tardis argument(s): ${unknown.join(' ')}\n${TARDIS_HELP}\n`);
    return 2;
  }

  const isTTY = options.isTTY ?? Boolean(process.stdout.isTTY);
  const quiet = args.includes('--quiet') || !isTTY;
  const noSound = quiet || args.includes('--no-sound');
  const noAnimation = quiet || args.includes('--no-animation');

  // Start checks immediately so the board is ready when she lands.
  const checksPromise = (options.checks ?? (() => tardisChecks(options.env)))();

  const soundPromise = noSound
    ? Promise.resolve()
    : (options.playSound ?? playWheeze)().catch(() => undefined);

  try {
    if (noAnimation) {
      write(renderTardisFrame(1, true, isTTY) + '\n');
    } else {
      await animate(write, options.frameDelayMs ?? FRAME_DELAY_MS);
    }
  } catch {
    // Ctrl-C during materialization: cursor already restored by animate().
    return 130;
  }
  await soundPromise;

  const results = await checksPromise;
  write('\n' + renderStatusBoard(results) + '\n');
  return 0;
}
