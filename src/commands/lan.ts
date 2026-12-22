/**
 * LAN check — are the pinned devices still at their pinned addresses?
 *
 * Joseph's LAN pins its clients (the Windstream Actiontec T3280
 * auto-reserves every client it sees), but addresses have moved before:
 * the iPhone 7 rotated its private Wi-Fi MAC and landed on a new address
 * while every export still pointed at the old one. `dw lan check` is the
 * board that catches that: each known device at its expected IP, probed
 * for an answer (TCP where the device runs a known service, ARP + ping
 * for the bulb, ping/TCP 80 for the gateway), with drift flagged when
 * the evidence says a device moved — the ARP MAC at the expected IP no
 * longer matches the recorded MAC, the recorded MAC shows up at a
 * different IP in the ARP table, or a DW_TARDIS_* export disagrees with
 * an explicitly pinned config address.
 *
 * `dw lan` alone is `dw lan check`. `dw lan list` shows the effective
 * config; `dw lan expect <name> <ip> [mac]` updates the pin (atomic,
 * mode 0600). Expected addresses resolve config file first, then the
 * DW_TARDIS_* env hosts, then the built-in defaults — which are
 * Joseph's pinned map (Mac .79, Moto G .80, AiDot bulb .82, iPhone 7
 * .86, gateway .254 on 192.168.254.0/24), documented as his defaults
 * and editable via `dw lan expect`. Config lives at
 * ~/Library/Application Support/dw-toolbox/lan.json (DW_LAN_CONFIG
 * overrides, mainly for tests).
 *
 * Not a roster command: no portrait, runs clean. `dw network` stays the
 * mac network diagnostics alias — this is `dw lan`, a different thing.
 * Read-only except `expect`, which writes only the lan config. No
 * automatic fix for drift: the board points at the router reservation /
 * private Wi-Fi MAC and prints the pin + export updates to run by hand.
 *
 * Exit codes: check 0 = all answering and no drift, 1 otherwise;
 * usage/config errors 2.
 */
import { execFile } from 'node:child_process';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const PROBE_TIMEOUT_MS = 1500;

/** How a device is probed for an answer. */
export type LanProbeKind = 'tcp' | 'arp-ping' | 'ping-tcp' | 'ping';

/** One device as stored in lan.json. All fields optional but ip. */
export interface LanDeviceConfig {
  ip: string;
  /** Recorded MAC; enables ARP drift detection for this device. */
  mac?: string;
  label?: string;
  port?: number;
}

export interface LanConfig {
  version: 1;
  devices: Record<string, LanDeviceConfig>;
}

/** A device with its effective expected address resolved. */
export interface LanDevice {
  name: string;
  label: string;
  ip: string;
  port?: number;
  mac?: string;
  probe: LanProbeKind;
  /** DW_TARDIS_* export that should agree with this pin, if any. */
  envVar?: string;
  /** Where the expected IP came from. */
  source: 'config' | 'env' | 'default';
  /** Current value of envVar, when set. */
  envValue?: string;
}

export type LanDriftKind = 'mac-mismatch' | 'found-elsewhere' | 'env-mismatch';

export interface LanDrift {
  kind: LanDriftKind;
  evidence: string;
  foundIp?: string;
  expectedMac?: string;
  actualMac?: string;
  envVar?: string;
  envValue?: string;
}

export interface LanDeviceResult {
  name: string;
  label: string;
  expectedIp: string;
  port?: number;
  source: LanDevice['source'];
  answering: boolean;
  detail: string;
  hint?: string;
  /** MAC seen in ARP at the expected IP, when present. */
  arpMac?: string;
  drifts: LanDrift[];
}

export interface LanReport {
  ok: boolean;
  answering: number;
  total: number;
  /** Devices with at least one drift. */
  driftDevices: number;
  devices: LanDeviceResult[];
}

export interface ArpEntry {
  ip: string;
  mac: string;
}

export interface LanOptions {
  env?: NodeJS.ProcessEnv;
  home?: string;
  /** Override config path (tests); default DW_LAN_CONFIG or Application Support. */
  configPath?: string;
  write?: (text: string) => void;
  /** Inject TCP probe (tests). Resolves true when the port answers. */
  tcpProbe?: (host: string, port: number) => Promise<boolean>;
  /** Inject ping probe (tests). Resolves true on a reply. */
  pingProbe?: (host: string) => Promise<boolean>;
  /** Inject ARP table (tests). */
  arpTable?: () => Promise<ArpEntry[]>;
  /** Inject single-IP ARP lookup, the `arp -n IP` parse (tests). */
  arpLookup?: (ip: string) => Promise<string | undefined>;
}

interface LanDefault {
  label: string;
  ip: string;
  port?: number;
  probe: LanProbeKind;
  envVar?: string;
  hint: string;
}

/**
 * Joseph's pinned LAN map, in board order. These are his defaults —
 * the router auto-reserves clients, so they are stable until a private
 * Wi-Fi MAC rotates or hardware changes. Edit with `dw lan expect`.
 */
export const LAN_DEFAULTS: Readonly<Record<string, LanDefault>> = {
  mac: {
    label: 'Mac — CybermanMac agent',
    ip: '192.168.254.79',
    port: 8765,
    probe: 'tcp',
    envVar: 'DW_TARDIS_MAC_AGENT_HOST',
    hint: 'agent may not be running on this Mac, or the Mac moved (dw lan expect mac <ip>)',
  },
  moto: {
    label: 'Moto G — CybermanWatch phone API',
    ip: '192.168.254.80',
    port: 8770,
    probe: 'tcp',
    envVar: 'DW_TARDIS_PHONE_HOST',
    hint: 'bridge off, phone asleep, or LAN address changed (dw lan expect moto <ip>)',
  },
  bulb: {
    label: 'AiDot bulb',
    ip: '192.168.254.82',
    probe: 'arp-ping',
    hint: 'bulb powered off, off Wi-Fi, or LAN address changed (dw lan expect bulb <ip>)',
  },
  iphone: {
    label: 'iPhone 7 — CybermanServer',
    ip: '192.168.254.86',
    port: 8000,
    probe: 'tcp',
    envVar: 'DW_TARDIS_SERVER_HOST',
    hint: 'server asleep/off Wi-Fi, private Wi-Fi MAC rotated, or address changed (dw lan expect iphone <ip>)',
  },
  gateway: {
    label: 'Gateway — Windstream Actiontec T3280',
    ip: '192.168.254.254',
    port: 80,
    probe: 'ping-tcp',
    hint: 'router unreachable — check the cable/Wi-Fi first, everything else depends on it',
  },
};

/** Friendly names accepted by `dw lan expect`, normalized to canonical. */
const LAN_NAME_ALIASES: Readonly<Record<string, string>> = {
  'mac-agent': 'mac',
  phone: 'moto',
  'moto-g': 'moto',
  aidot: 'bulb',
  'iphone-7': 'iphone',
  iphone7: 'iphone',
  server: 'iphone',
  router: 'gateway',
};

/** Strict dotted-quad IPv4 (no leading-zero octets). */
export function isValidIpv4(value: string): boolean {
  const parts = value.split('.');
  if (parts.length !== 4) return false;
  return parts.every((part) => {
    if (!/^\d{1,3}$/.test(part)) return false;
    if (part.length > 1 && part.startsWith('0')) return false;
    return Number(part) <= 255;
  });
}

/** Normalize a MAC to lowercase colon form, or undefined if invalid. */
export function normalizeMac(value: string): string | undefined {
  const groups = value.trim().toLowerCase().split(/[:-]/);
  if (groups.length !== 6) return undefined;
  if (!groups.every((group) => /^[0-9a-f]{1,2}$/.test(group))) return undefined;
  return groups.map((group) => group.padStart(2, '0')).join(':');
}

/** Normalize a typed device name, or undefined if it is not a valid name. */
export function normalizeLanName(value: string): string | undefined {
  const name = value.trim().toLowerCase();
  if (!/^[a-z][a-z0-9-]{0,31}$/.test(name)) return undefined;
  return LAN_NAME_ALIASES[name] ?? name;
}

function homeDir(options: LanOptions): string {
  const env = options.env ?? process.env;
  return path.resolve(options.home ?? env.HOME ?? os.homedir());
}

export function lanConfigPath(options: LanOptions = {}): string {
  const env = options.env ?? process.env;
  return (
    options.configPath ??
    env.DW_LAN_CONFIG ??
    path.join(homeDir(options), 'Library', 'Application Support', 'dw-toolbox', 'lan.json')
  );
}

/**
 * Read lan.json. A missing file means no explicit pins (defaults/env
 * rule). A present-but-invalid file throws — silently ignoring a pin
 * file Joseph wrote would hide exactly the drift this command catches.
 */
export async function readLanConfig(
  options: LanOptions = {},
): Promise<{ config: LanConfig; exists: boolean }> {
  const target = lanConfigPath(options);
  let text: string;
  try {
    text = await readFile(target, 'utf8');
  } catch (error) {
    if ((error as { code?: string }).code === 'ENOENT') {
      return { config: { version: 1, devices: {} }, exists: false };
    }
    throw error;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error(`LAN config is not valid JSON: ${target}`);
  }
  const devices = (parsed as { devices?: unknown })?.devices;
  if (!devices || typeof devices !== 'object' || Array.isArray(devices)) {
    throw new Error(`LAN config has no devices object: ${target}`);
  }
  const clean: Record<string, LanDeviceConfig> = {};
  for (const [rawName, raw] of Object.entries(devices as Record<string, unknown>)) {
    const name = normalizeLanName(rawName);
    const entry = raw as LanDeviceConfig;
    if (!name || !entry || typeof entry !== 'object' || !isValidIpv4(entry.ip ?? '')) {
      throw new Error(`LAN config entry "${rawName}" needs a valid name and IPv4 ip: ${target}`);
    }
    const device: LanDeviceConfig = { ip: entry.ip };
    if (entry.mac !== undefined) {
      const mac = normalizeMac(String(entry.mac));
      if (!mac) throw new Error(`LAN config entry "${rawName}" has an invalid mac: ${target}`);
      device.mac = mac;
    }
    if (entry.label !== undefined) device.label = String(entry.label);
    if (entry.port !== undefined) {
      if (!Number.isInteger(entry.port) || entry.port < 1 || entry.port > 65535) {
        throw new Error(`LAN config entry "${rawName}" has an invalid port: ${target}`);
      }
      device.port = entry.port;
    }
    clean[name] = device;
  }
  return { config: { version: 1, devices: clean }, exists: true };
}

/** Atomic 0600 config write (tmp file + rename in the same directory). */
export async function writeLanConfig(config: LanConfig, options: LanOptions = {}): Promise<string> {
  const target = lanConfigPath(options);
  await mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
  const tmp = `${target}.tmp-${process.pid}`;
  await writeFile(tmp, JSON.stringify(config, null, 2) + '\n', { mode: 0o600 });
  await rename(tmp, target);
  return target;
}

/**
 * Resolve the effective device board: config pin first, then the
 * DW_TARDIS_* env host (when it is an IPv4 address), then Joseph's
 * pinned defaults. Config-only names become extra ping-probed devices.
 */
export function resolveLanDevices(
  config: LanConfig,
  env: NodeJS.ProcessEnv = process.env,
): LanDevice[] {
  const devices: LanDevice[] = [];
  const names = [
    ...Object.keys(LAN_DEFAULTS),
    ...Object.keys(config.devices).filter((name) => !(name in LAN_DEFAULTS)),
  ];
  for (const name of names) {
    const fallback = LAN_DEFAULTS[name];
    const pinned = config.devices[name];
    const envValue = fallback?.envVar ? env[fallback.envVar] : undefined;
    let ip: string;
    let source: LanDevice['source'];
    if (pinned) {
      ip = pinned.ip;
      source = 'config';
    } else if (envValue && isValidIpv4(envValue)) {
      ip = envValue;
      source = 'env';
    } else if (fallback) {
      ip = fallback.ip;
      source = 'default';
    } else {
      continue; // unreachable: config-only names always have a pin
    }
    const port = pinned?.port ?? fallback?.port;
    devices.push({
      name,
      label: pinned?.label ?? fallback?.label ?? name,
      ip,
      ...(port !== undefined ? { port } : {}),
      ...(pinned?.mac ? { mac: pinned.mac } : {}),
      probe: fallback?.probe ?? (port !== undefined ? 'tcp' : 'ping'),
      ...(fallback?.envVar ? { envVar: fallback.envVar } : {}),
      source,
      ...(envValue ? { envValue } : {}),
    });
  }
  return devices;
}

/** Parse `arp -a -n` output (macOS/Linux). Incomplete entries are skipped. */
export function parseArpTable(text: string): ArpEntry[] {
  const entries: ArpEntry[] = [];
  for (const line of text.split('\n')) {
    const match =
      /\((\d+\.\d+\.\d+\.\d+)\)\s+at\s+([0-9a-fA-F]{1,2}(?::[0-9a-fA-F]{1,2}){5})\b/.exec(line);
    if (!match) continue;
    const mac = normalizeMac(match[2]!);
    if (mac && isValidIpv4(match[1]!)) entries.push({ ip: match[1]!, mac });
  }
  return entries;
}

/** Parse `arp -n <ip>` output; the MAC at that IP, or undefined. */
export function parseArpLookup(text: string, ip: string): string | undefined {
  return parseArpTable(text).find((entry) => entry.ip === ip)?.mac;
}

/** TCP reachability probe with a hard timeout. Resolves false, never rejects. */
function tcpProbeDefault(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    const done = (ok: boolean): void => {
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(PROBE_TIMEOUT_MS);
    socket.once('connect', () => done(true));
    socket.once('timeout', () => done(false));
    socket.once('error', () => done(false));
  });
}

/** One bounded ping. Resolves false on any failure, never rejects. */
async function pingProbeDefault(host: string): Promise<boolean> {
  // macOS ping -W is milliseconds; Linux ping -W is seconds.
  const args =
    process.platform === 'darwin' ? ['-c', '1', '-W', '1000', host] : ['-c', '1', '-W', '1', host];
  try {
    await execFileAsync('ping', args, { timeout: 2500, maxBuffer: 64 * 1024 });
    return true;
  } catch {
    return false;
  }
}

async function arpTableDefault(): Promise<ArpEntry[]> {
  try {
    const { stdout } = await execFileAsync('arp', ['-a', '-n'], {
      timeout: 2500,
      maxBuffer: 1024 * 1024,
    });
    return parseArpTable(stdout);
  } catch {
    return [];
  }
}

async function arpLookupDefault(ip: string): Promise<string | undefined> {
  try {
    const { stdout } = await execFileAsync('arp', ['-n', ip], {
      timeout: 2500,
      maxBuffer: 64 * 1024,
    });
    return parseArpLookup(stdout, ip);
  } catch {
    return undefined;
  }
}

interface ProbeOutcome {
  answering: boolean;
  detail: string;
  arpMac?: string;
}

async function probeDevice(device: LanDevice, options: LanOptions): Promise<ProbeOutcome> {
  const tcp = options.tcpProbe ?? tcpProbeDefault;
  const ping = options.pingProbe ?? pingProbeDefault;
  switch (device.probe) {
    case 'tcp': {
      const port = device.port ?? 80;
      const ok = await tcp(device.ip, port).catch(() => false);
      return {
        answering: ok,
        detail: ok ? `answering on ${device.ip}:${port}` : `not answering on ${device.ip}:${port}`,
      };
    }
    case 'arp-ping': {
      // Ping first so the ARP cache is fresh, then read it back with
      // `arp -n IP`. Either signal counts; the detail says which.
      const pingOk = await ping(device.ip).catch(() => false);
      const arpMac = await (options.arpLookup ?? arpLookupDefault)(device.ip).catch(
        () => undefined,
      );
      const answering = pingOk || arpMac !== undefined;
      const detail = pingOk
        ? `answering (ping reply${arpMac ? `, ARP ${arpMac}` : ''})`
        : arpMac
          ? `answering (ARP entry ${arpMac}; no ping reply — entry may be cached)`
          : 'not answering (no ping reply, no ARP entry)';
      return { answering, detail, ...(arpMac ? { arpMac } : {}) };
    }
    case 'ping-tcp': {
      const port = device.port ?? 80;
      const [pingOk, tcpOk] = await Promise.all([
        ping(device.ip).catch(() => false),
        tcp(device.ip, port).catch(() => false),
      ]);
      const answering = pingOk || tcpOk;
      const detail = answering
        ? `answering (${[pingOk ? 'ping' : '', tcpOk ? `TCP ${port}` : ''].filter(Boolean).join(' + ')})`
        : `not answering (no ping reply, TCP ${port} closed)`;
      return { answering, detail };
    }
    case 'ping': {
      const ok = await ping(device.ip).catch(() => false);
      return {
        answering: ok,
        detail: ok ? `answering (ping reply from ${device.ip})` : `not answering (no ping reply)`,
      };
    }
  }
}

/**
 * Probe every pinned device and compare against ARP evidence.
 * Read-only; probes run in parallel with 1.5s timeouts, then the ARP
 * table is read once (the probes themselves refresh the cache).
 */
export async function checkLan(options: LanOptions = {}): Promise<LanReport> {
  const env = options.env ?? process.env;
  const { config } = await readLanConfig(options);
  const devices = resolveLanDevices(config, env);

  const outcomes = await Promise.all(devices.map((device) => probeDevice(device, options)));
  const arpEntries = await (options.arpTable ?? arpTableDefault)().catch(() => [] as ArpEntry[]);
  const macByIp = new Map(arpEntries.map((entry) => [entry.ip, entry.mac]));
  const ipByMac = new Map(arpEntries.map((entry) => [entry.mac, entry.ip]));

  const results: LanDeviceResult[] = devices.map((device, index) => {
    const outcome = outcomes[index]!;
    const arpMac = outcome.arpMac ?? macByIp.get(device.ip);
    const drifts: LanDrift[] = [];

    if (device.mac && arpMac && arpMac !== device.mac) {
      drifts.push({
        kind: 'mac-mismatch',
        evidence:
          `expected ${device.ip} to be ${device.mac}, but ARP says ${arpMac} — ` +
          'something else took the pinned address',
        expectedMac: device.mac,
        actualMac: arpMac,
      });
    }
    if (device.mac) {
      const foundIp = ipByMac.get(device.mac);
      if (foundIp && foundIp !== device.ip) {
        drifts.push({
          kind: 'found-elsewhere',
          evidence: `expected ${device.ip}, found at ${foundIp} (recorded MAC ${device.mac} in the ARP table)`,
          foundIp,
          expectedMac: device.mac,
        });
      }
    }
    if (
      device.source === 'config' &&
      device.envVar &&
      device.envValue &&
      isValidIpv4(device.envValue) &&
      device.envValue !== device.ip
    ) {
      drifts.push({
        kind: 'env-mismatch',
        evidence: `pinned at ${device.ip}, but ${device.envVar}=${device.envValue} — tardis/cyberman still probe the old address`,
        envVar: device.envVar,
        envValue: device.envValue,
      });
    }

    const hint = LAN_DEFAULTS[device.name]?.hint;
    return {
      name: device.name,
      label: device.label,
      expectedIp: device.ip,
      ...(device.port !== undefined ? { port: device.port } : {}),
      source: device.source,
      answering: outcome.answering,
      detail: outcome.detail,
      ...(!outcome.answering && hint ? { hint } : {}),
      ...(arpMac ? { arpMac } : {}),
      drifts,
    };
  });

  const answering = results.filter((result) => result.answering).length;
  const driftDevices = results.filter((result) => result.drifts.length > 0).length;
  return {
    ok: answering === results.length && driftDevices === 0,
    answering,
    total: results.length,
    driftDevices,
    devices: results,
  };
}

/** The export line that keeps tardis/cyberman probing the right address. */
export function lanExportSnippet(name: string, ip: string): string | undefined {
  const envVar = LAN_DEFAULTS[name]?.envVar;
  return envVar ? `export ${envVar}=${ip}` : undefined;
}

/** Render the check board, with drift evidence and hand-run fixes. */
export function renderLanBoard(report: LanReport): string {
  const lines = ['LAN CHECK — pinned devices, expected vs answering:', ''];
  const nameWidth = Math.max(...report.devices.map((device) => device.name.length));
  const labelWidth = Math.max(...report.devices.map((device) => device.label.length));
  for (const device of report.devices) {
    const mark = device.drifts.length > 0 ? '⚠' : device.answering ? '●' : '✗';
    const target =
      device.port !== undefined ? `${device.expectedIp}:${device.port}` : device.expectedIp;
    lines.push(
      `  ${mark} ${device.name.padEnd(nameWidth)}  ${device.label.padEnd(labelWidth)}  ${target.padEnd(21)}  ${device.detail}`,
    );
    if (device.hint) lines.push(`      hint: ${device.hint}`);
  }

  const drifted = report.devices.filter((device) => device.drifts.length > 0);
  if (drifted.length > 0) {
    lines.push('', 'DRIFT — a pinned device is not where the pin says:');
    for (const device of drifted) {
      for (const drift of device.drifts) {
        lines.push(`  ⚠ DRIFT ${device.name}: ${drift.evidence}`);
      }
      const foundIp = device.drifts.find((drift) => drift.foundIp)?.foundIp;
      lines.push(
        '    No automatic fix. Check the router reservation for this device',
        '    (the Actiontec auto-reserves clients; a rotated private Wi-Fi MAC',
        '    lands on a new address — turn Private Wi-Fi Address off on the',
        '    device, or re-reserve it in the router).',
      );
      if (foundIp) {
        lines.push('    If the new address is right, update the pin and exports:');
        lines.push(`      dw lan expect ${device.name} ${foundIp}`);
        const snippet = lanExportSnippet(device.name, foundIp);
        if (snippet) lines.push(`      ${snippet}`);
      } else if (device.drifts.some((drift) => drift.kind === 'env-mismatch')) {
        const snippet = lanExportSnippet(device.name, device.expectedIp);
        lines.push(
          '    Update the export to match the pin (and wherever you set it, e.g. ~/.zprofile):',
        );
        if (snippet) lines.push(`      ${snippet}`);
      }
    }
  }

  lines.push(
    '',
    report.ok
      ? `${report.answering}/${report.total} answering, no drift. The LAN is where you left it.`
      : `${report.answering}/${report.total} answering, ${report.driftDevices} drift. ` +
          'Run dw lan list for the pins, dw lan expect <name> <ip> to move one.',
  );
  return lines.join('\n') + '\n';
}

/** Render `dw lan list`: effective pins and where each came from. */
export function renderLanList(
  devices: LanDevice[],
  configPath: string,
  configExists: boolean,
): string {
  const lines = [
    'LAN PINS — expected addresses (config > DW_TARDIS_* env > built-in defaults):',
    '',
  ];
  const nameWidth = Math.max(...devices.map((device) => device.name.length));
  for (const device of devices) {
    const target = device.port !== undefined ? `${device.ip}:${device.port}` : device.ip;
    const mac = device.mac ? `  MAC ${device.mac}` : '';
    lines.push(
      `  ${device.name.padEnd(nameWidth)}  ${target.padEnd(21)}  ${device.label}  [${device.source}]${mac}`,
    );
  }
  lines.push(
    '',
    configExists
      ? `Config: ${configPath}`
      : `No config file yet (${configPath}) — built-in defaults are Joseph's pinned map ` +
          '(Mac .79, Moto G .80, bulb .82, iPhone 7 .86, gateway .254), with DW_TARDIS_* ' +
          'env hosts overriding them. Pin an address with: dw lan expect <name> <ip> [mac]',
    'Record a MAC (dw lan expect <name> <ip> <mac>) to enable ARP drift detection.',
  );
  return lines.join('\n') + '\n';
}

const LAN_HELP = [
  'Usage: dw lan [check] [--json]',
  '       dw lan list [--json]',
  '       dw lan expect <name> <ip> [mac]',
  '',
  'LAN check — are the pinned devices still at their pinned addresses?',
  'Not a roster command (no portrait); dw network is the separate mac',
  'network diagnostics alias.',
  '',
  'dw lan [check]   Board of known devices at their expected IPs:',
  '                 Mac agent (TCP 8765), Moto G phone API (TCP 8770),',
  '                 AiDot bulb (ARP + ping), iPhone 7 server (TCP 8000),',
  '                 gateway (ping / TCP 80). Drift is flagged when the',
  '                 ARP MAC at the expected IP mismatches the recorded',
  '                 MAC, the recorded MAC is found at a different IP in',
  '                 the ARP table, or a DW_TARDIS_* export disagrees',
  '                 with a pinned config address. Exit 0 when all are',
  '                 answering with no drift, 1 otherwise. --json for',
  '                 machine output. Read-only, 1.5s probe timeouts.',
  'dw lan list      Show the effective pins and where each came from.',
  'dw lan expect    Pin <name> to <ip> (optional recorded [mac] enables',
  '  <name> <ip>    ARP drift detection). Names: mac, moto, bulb, iphone,',
  '  [mac]          gateway (aliases phone, server, router, …), or a new',
  '                 lowercase name for an extra ping-probed device.',
  '                 Writes the config atomically (0600); bad name/IP/MAC',
  '                 exits 2. Prints the export line to keep tardis/',
  '                 cyberman probing the same address.',
  '',
  'Expected addresses resolve: config file, then DW_TARDIS_PHONE_HOST /',
  'DW_TARDIS_SERVER_HOST / DW_TARDIS_MAC_AGENT_HOST, then the built-in',
  "defaults — Joseph's pinned map (192.168.254.79 Mac, .80 Moto G,",
  '.82 bulb, .86 iPhone 7, .254 gateway), editable via dw lan expect.',
  'Config: ~/Library/Application Support/dw-toolbox/lan.json',
  '(DW_LAN_CONFIG overrides). No automatic drift fix: check the router',
  'reservation / private Wi-Fi MAC, then update the pin and exports.',
].join('\n');

export { LAN_HELP };

async function expectDevice(
  nameWord: string | undefined,
  ipWord: string | undefined,
  macWord: string | undefined,
  options: LanOptions,
  write: (text: string) => void,
): Promise<number> {
  const name = nameWord ? normalizeLanName(nameWord) : undefined;
  if (!name) {
    write(
      `Invalid device name: ${nameWord ?? '(missing)'}\n` +
        'Names are lowercase letters, digits, and hyphens (mac, moto, bulb, iphone, gateway, or your own).\n' +
        `${LAN_HELP}\n`,
    );
    return 2;
  }
  if (!ipWord || !isValidIpv4(ipWord)) {
    write(
      `Invalid IPv4 address: ${ipWord ?? '(missing)'}\n` +
        `Usage: dw lan expect ${name} <ip> [mac]   e.g. dw lan expect ${name} 192.168.254.86\n`,
    );
    return 2;
  }
  let mac: string | undefined;
  if (macWord !== undefined) {
    mac = normalizeMac(macWord);
    if (!mac) {
      write(`Invalid MAC address: ${macWord}\nExpected six hex groups, e.g. aa:bb:cc:dd:ee:ff\n`);
      return 2;
    }
  }

  const { config } = await readLanConfig(options);
  const previous = config.devices[name];
  config.devices[name] = {
    ...previous,
    ip: ipWord,
    ...(mac ? { mac } : {}),
  };
  const target = await writeLanConfig(config, options);

  const lines = [
    `Pinned ${name} to ${ipWord}${mac ? ` (MAC ${mac} recorded for drift detection)` : ''}.`,
    `Config: ${target}`,
  ];
  const snippet = lanExportSnippet(name, ipWord);
  if (snippet) {
    lines.push(
      'Keep dw tardis / dw cyberman probing the same address — update the export',
      'wherever you set it (e.g. ~/.zprofile), then open a new terminal:',
      `  ${snippet}`,
    );
  }
  lines.push('Verify: dw lan check');
  write(lines.join('\n') + '\n');
  return 0;
}

/** CLI entry: dw lan [check [--json] | list [--json] | expect <name> <ip> [mac]]. */
export async function lanCommand(args: string[], options: LanOptions = {}): Promise<number> {
  const write = options.write ?? ((text: string): void => void process.stdout.write(text));
  const env = options.env ?? process.env;
  const words = args.filter((arg) => arg !== '--quiet' && arg !== '--no-animation');
  const [first, ...rest] = words;

  try {
    if (first === '--help' || first === '-h' || first === 'help') {
      write(LAN_HELP + '\n');
      return 0;
    }

    if (first === undefined || first === 'check' || first === '--json') {
      const flags = first === 'check' ? rest : words;
      const unknown = flags.filter((flag) => flag !== '--json');
      if (unknown.length > 0) {
        write(`Unknown lan check argument(s): ${unknown.join(' ')}\n${LAN_HELP}\n`);
        return 2;
      }
      const report = await checkLan(options);
      if (flags.includes('--json')) {
        write(JSON.stringify(report, null, 2) + '\n');
      } else {
        write(renderLanBoard(report));
      }
      return report.ok ? 0 : 1;
    }

    if (first === 'list') {
      const unknown = rest.filter((flag) => flag !== '--json');
      if (unknown.length > 0) {
        write(`Unknown lan list argument(s): ${unknown.join(' ')}\n${LAN_HELP}\n`);
        return 2;
      }
      const { config, exists } = await readLanConfig(options);
      const devices = resolveLanDevices(config, env);
      if (rest.includes('--json')) {
        write(
          JSON.stringify(
            { configPath: lanConfigPath(options), configExists: exists, devices },
            null,
            2,
          ) + '\n',
        );
      } else {
        write(renderLanList(devices, lanConfigPath(options), exists));
      }
      return 0;
    }

    if (first === 'expect') {
      if (rest.length > 3) {
        write(`Unknown lan expect argument(s): ${rest.slice(3).join(' ')}\n${LAN_HELP}\n`);
        return 2;
      }
      return expectDevice(rest[0], rest[1], rest[2], options, write);
    }

    write(`Unknown lan subcommand: ${first}\n${LAN_HELP}\n`);
    return 2;
  } catch (error) {
    write(`ERROR: ${error instanceof Error ? error.message : String(error)}\n`);
    return 2;
  }
}
