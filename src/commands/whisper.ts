/**
 * Whisper Men — DW Toolbox secret scanner. They whisper your secrets back:
 * scan repos/files for leaked tokens, passwords, and API keys. Reports
 * file:line and secret type only — the secret value is never printed.
 * Exit code is nonzero when effective findings exist.
 *
 * Allowlist: known false positives (test fixtures, generic-secret false
 * alarms) can be allowed with `dw whisper allow <file:line|path>`.
 * A file:line allowance stores only the sha256 of that line's content —
 * never the line or any secret value — so if the line changes, the
 * finding alerts again and is reported as a stale allowance. A path-only
 * allowance covers the whole file (broader; warned about on entry).
 * Allowances live in ~/Library/Application Support/dw-toolbox/
 * whisper-allow.json (mode 0600, atomic writes;
 * DW_WHISPER_ALLOW_CONFIG overrides the path). Nothing is seeded
 * automatically, and a corrupt config is an error, never silently
 * ignored. Scans (and every consumer of whisperScan: doctor, sonic,
 * angel pre-scan, Master whisper-scan) use effective, post-allowlist
 * findings; suppressed findings are counted and reported.
 */
import { createHash, randomUUID } from 'node:crypto';
import { chmod, lstat, mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { helpWithPortrait } from './banners.js';

export interface WhisperFinding {
  file: string;
  line: number;
  type: string;
  /** True when an allowlist entry covers this file:line but the line
   * content changed since it was allowed, so it alerts again. */
  staleAllowlist?: boolean;
}

export interface WhisperAllowEntry {
  /** Absolute path of the allowed file. */
  path: string;
  /** 1-based line; absent means the whole file is allowed. */
  line?: number;
  /** sha256 hex of the allowed line's content. Hash only, never the line. */
  lineHash?: string;
  reason?: string;
  addedAt?: string;
}

export interface WhisperAllowConfig {
  version: 1;
  entries: WhisperAllowEntry[];
}

export interface WhisperOptions {
  env?: NodeJS.ProcessEnv;
  home?: string;
  /** Override allowlist config path (tests); default DW_WHISPER_ALLOW_CONFIG or Application Support. */
  configPath?: string;
  /** Base for relative allow/disallow/scan paths (tests). */
  cwd?: string;
  now?: Date;
  write?: (text: string) => void;
  writeError?: (text: string) => void;
}

export interface WhisperScanResult {
  /** Effective findings, after the allowlist is applied. */
  findings: WhisperFinding[];
  /** How many raw findings the allowlist suppressed. */
  suppressed: number;
  /** Effective findings whose allowlist entry went stale (line changed). */
  stale: number;
}

const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', '.next', 'coverage', '.cache']);
const MAX_FILE_BYTES = 1024 * 1024;
const MAX_FILES = 5000;

interface Pattern {
  type: string;
  regex: RegExp;
}

const PATTERNS: Pattern[] = [
  { type: 'Telegram bot token', regex: /\b\d{8,10}:[A-Za-z0-9_-]{35}\b/ },
  { type: 'AWS access key ID', regex: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/ },
  {
    type: 'AWS secret access key',
    regex: /aws_secret_access_key\s*[:=]\s*['"]?[A-Za-z0-9/+=]{40}/i,
  },
  { type: 'Private key header', regex: /-----BEGIN (?:RSA |EC |OPENSSH |PGP )?PRIVATE KEY-----/ },
  { type: 'GitHub token', regex: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{36,}\b/ },
  { type: 'GitHub fine-grained token', regex: /\bgithub_pat_[A-Za-z0-9_]{22,}\b/ },
  { type: 'Slack token', regex: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/ },
  { type: 'OpenAI-style API key', regex: /\bsk-[A-Za-z0-9_-]{20,}\b/ },
  {
    type: 'Generic secret assignment',
    regex:
      /\b(?:api[_-]?key|apikey|secret|token|password|passwd|auth[_-]?token|access[_-]?token)\b\s*[:=]\s*['"]([^'"]{8,})['"]/i,
  },
];

const PLACEHOLDER =
  /^(?:example|placeholder|changeme|your[-_ ]|xxx+|\*+|<[^>]+>|\$\{|process\.env|undefined|null|true|false)/i;

/** sha256 hex of one line's content (trailing CR ignored). Hash only. */
export function whisperLineHash(line: string): string {
  return createHash('sha256').update(line.replace(/\r$/, ''), 'utf8').digest('hex');
}

interface RawFinding extends WhisperFinding {
  lineHash: string;
}

function scanTextRaw(file: string, text: string): RawFinding[] {
  const findings: RawFinding[] = [];
  const lines = text.split('\n');
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? '';
    for (const pattern of PATTERNS) {
      const match = pattern.regex.exec(line);
      if (!match) continue;
      if (pattern.type === 'Generic secret assignment') {
        const value = match[1] ?? '';
        if (PLACEHOLDER.test(value)) continue;
      }
      findings.push({
        file,
        line: index + 1,
        type: pattern.type,
        lineHash: whisperLineHash(line),
      });
      break; // one finding per line, most specific pattern first
    }
  }
  return findings;
}

/** Scan one file's text; returns findings without secret values. */
export function scanText(file: string, text: string): WhisperFinding[] {
  return scanTextRaw(file, text).map(({ file: f, line, type }) => ({ file: f, line, type }));
}

/** Parse basic .gitignore entries (plain names/paths, no glob engine). */
async function gitignoreNames(root: string): Promise<Set<string>> {
  const names = new Set<string>();
  try {
    const text = await readFile(path.join(root, '.gitignore'), 'utf8');
    for (const raw of text.split('\n')) {
      const entry = raw.trim();
      if (!entry || entry.startsWith('#') || entry.startsWith('!')) continue;
      names.add(entry.replace(/^\//, '').replace(/\/$/, ''));
    }
  } catch {}
  return names;
}

async function collectFiles(
  root: string,
  ignored: Set<string>,
  budget: { remaining: number },
): Promise<string[]> {
  const files: string[] = [];
  let names: string[];
  try {
    names = await readdir(root);
  } catch {
    return files;
  }
  for (const name of names) {
    if (budget.remaining <= 0) break;
    if (SKIP_DIRS.has(name) || ignored.has(name)) continue;
    const full = path.join(root, name);
    try {
      const info = await lstat(full);
      if (info.isDirectory()) {
        files.push(...(await collectFiles(full, ignored, budget)));
      } else if (info.isFile() && info.size <= MAX_FILE_BYTES) {
        budget.remaining -= 1;
        files.push(full);
      }
    } catch {}
  }
  return files;
}

function homeDir(options: WhisperOptions): string {
  const env = options.env ?? process.env;
  return path.resolve(options.home ?? env.HOME ?? os.homedir());
}

/** Allowlist config path: override, DW_WHISPER_ALLOW_CONFIG, else Application Support. */
export function whisperAllowConfigPath(options: WhisperOptions = {}): string {
  const env = options.env ?? process.env;
  return (
    options.configPath ??
    env.DW_WHISPER_ALLOW_CONFIG ??
    path.join(
      homeDir(options),
      'Library',
      'Application Support',
      'dw-toolbox',
      'whisper-allow.json',
    )
  );
}

function corrupt(target: string, detail: string): Error {
  return new Error(
    `Whisper allowlist config is corrupt (${detail}): ${target}. ` +
      'Fix or remove the file — it is never silently ignored.',
  );
}

/**
 * Read whisper-allow.json. A missing file means an empty allowlist
 * (nothing is seeded automatically). A present-but-invalid file
 * throws — silently ignoring allowances Joseph recorded, or a broken
 * file hiding real findings, are both worse than a loud error.
 */
export async function readWhisperAllowConfig(
  options: WhisperOptions = {},
): Promise<{ config: WhisperAllowConfig; exists: boolean }> {
  const target = whisperAllowConfigPath(options);
  let text: string;
  try {
    text = await readFile(target, 'utf8');
  } catch (error) {
    if ((error as { code?: string }).code === 'ENOENT') {
      return { config: { version: 1, entries: [] }, exists: false };
    }
    throw error;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw corrupt(target, 'not valid JSON');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw corrupt(target, 'top level is not an object');
  }
  const raw = parsed as { version?: unknown; entries?: unknown };
  if (raw.version !== 1) throw corrupt(target, 'version must be 1');
  if (!Array.isArray(raw.entries)) throw corrupt(target, 'entries must be an array');
  const entries: WhisperAllowEntry[] = [];
  const seen = new Set<string>();
  for (const [index, item] of raw.entries.entries()) {
    const where = `entries[${index}]`;
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw corrupt(target, `${where} is not an object`);
    }
    const entry = item as Record<string, unknown>;
    if (typeof entry.path !== 'string' || !path.isAbsolute(entry.path)) {
      throw corrupt(target, `${where}.path must be an absolute path`);
    }
    const clean: WhisperAllowEntry = { path: path.resolve(entry.path) };
    if (entry.line !== undefined) {
      if (!Number.isInteger(entry.line) || (entry.line as number) < 1) {
        throw corrupt(target, `${where}.line must be a positive integer`);
      }
      if (typeof entry.lineHash !== 'string' || !/^[0-9a-f]{64}$/.test(entry.lineHash)) {
        throw corrupt(target, `${where}.lineHash must be a sha256 hex hash`);
      }
      clean.line = entry.line as number;
      clean.lineHash = entry.lineHash;
    } else if (entry.lineHash !== undefined) {
      throw corrupt(target, `${where} has lineHash without line`);
    }
    if (entry.reason !== undefined) {
      if (typeof entry.reason !== 'string') {
        throw corrupt(target, `${where}.reason must be a string`);
      }
      clean.reason = entry.reason;
    }
    if (entry.addedAt !== undefined) {
      if (typeof entry.addedAt !== 'string') {
        throw corrupt(target, `${where}.addedAt must be a string`);
      }
      clean.addedAt = entry.addedAt;
    }
    const key = `${clean.path}:${clean.line ?? ''}`;
    if (seen.has(key)) throw corrupt(target, `duplicate entry for ${key}`);
    seen.add(key);
    entries.push(clean);
  }
  return { config: { version: 1, entries }, exists: true };
}

/** Atomic 0600 config write (tmp file + rename in the same directory). */
export async function writeWhisperAllowConfig(
  config: WhisperAllowConfig,
  options: WhisperOptions = {},
): Promise<string> {
  const target = whisperAllowConfigPath(options);
  await mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
  const tmp = `${target}.tmp-${process.pid}-${randomUUID()}`;
  await writeFile(tmp, JSON.stringify(config, null, 2) + '\n', { mode: 0o600 });
  await chmod(tmp, 0o600);
  await rename(tmp, target);
  return target;
}

/**
 * Parse an allow/disallow target: `path/to/file.ts:482` (one line,
 * hash-bound) or `path/to/file.ts` (whole file). A trailing :digits is
 * always the line number.
 */
export function parseWhisperAllowTarget(
  spec: string,
  cwd: string,
): { path: string; line?: number } {
  const match = /^(.*):(\d+)$/.exec(spec);
  if (match && match[1]) {
    return { path: path.resolve(cwd, match[1]), line: Number.parseInt(match[2]!, 10) };
  }
  return { path: path.resolve(cwd, spec) };
}

function entryLabel(entry: Pick<WhisperAllowEntry, 'path' | 'line'>): string {
  return entry.line === undefined ? entry.path : `${entry.path}:${entry.line}`;
}

/**
 * Allow a known false positive. file:line stores the line's sha256
 * (never the line itself); path-only allows the whole file.
 * Re-allowing the same target refreshes the hash/reason (how a stale
 * entry is renewed after reviewing the changed line).
 */
export async function allowWhisper(
  spec: string,
  reason: string | undefined,
  options: WhisperOptions = {},
): Promise<{ entry: WhisperAllowEntry; updated: boolean; configPath: string }> {
  const cwd = options.cwd ?? process.cwd();
  const target = parseWhisperAllowTarget(spec, cwd);
  const info = await lstat(target.path).catch(() => undefined);
  if (!info) throw new Error(`Path not found: ${target.path}`);
  if (!info.isFile()) {
    throw new Error(
      `Not a file: ${target.path}. Allow a file:line (preferred) or a single file path — directories cannot be allowed.`,
    );
  }
  const entry: WhisperAllowEntry = {
    path: target.path,
    addedAt: (options.now ?? new Date()).toISOString(),
  };
  if (reason !== undefined && reason !== '') entry.reason = reason;
  if (target.line !== undefined) {
    const text = await readFile(target.path, 'utf8');
    const lines = text.split('\n');
    if (target.line < 1 || target.line > lines.length) {
      throw new Error(
        `Line ${target.line} is out of range: ${target.path} has ${lines.length} line(s).`,
      );
    }
    entry.line = target.line;
    entry.lineHash = whisperLineHash(lines[target.line - 1] ?? '');
  }
  const { config } = await readWhisperAllowConfig(options);
  const existing = config.entries.findIndex(
    (candidate) => candidate.path === entry.path && candidate.line === entry.line,
  );
  const updated = existing >= 0;
  if (updated) config.entries[existing] = entry;
  else config.entries.push(entry);
  const configPath = await writeWhisperAllowConfig(config, options);
  return { entry, updated, configPath };
}

/** Remove an allowance. Returns the removed entry, or undefined if none matched. */
export async function disallowWhisper(
  spec: string,
  options: WhisperOptions = {},
): Promise<{ removed: WhisperAllowEntry | undefined; configPath: string }> {
  const cwd = options.cwd ?? process.cwd();
  const target = parseWhisperAllowTarget(spec, cwd);
  const { config } = await readWhisperAllowConfig(options);
  const index = config.entries.findIndex(
    (candidate) => candidate.path === target.path && candidate.line === target.line,
  );
  if (index < 0) return { removed: undefined, configPath: whisperAllowConfigPath(options) };
  const [removed] = config.entries.splice(index, 1);
  const configPath = await writeWhisperAllowConfig(config, options);
  return { removed, configPath };
}

export type WhisperAllowStatus = 'active' | 'stale' | 'file-missing' | 'whole-file';

export interface WhisperAllowListing {
  entry: WhisperAllowEntry;
  status: WhisperAllowStatus;
}

/** List allowances with live status (stale = line changed since allowed). */
export async function listWhisperAllowances(
  options: WhisperOptions = {},
): Promise<WhisperAllowListing[]> {
  const { config } = await readWhisperAllowConfig(options);
  const listings: WhisperAllowListing[] = [];
  for (const entry of config.entries) {
    if (entry.line === undefined) {
      listings.push({ entry, status: 'whole-file' });
      continue;
    }
    let status: WhisperAllowStatus;
    try {
      const text = await readFile(entry.path, 'utf8');
      const line = text.split('\n')[entry.line - 1];
      status = line !== undefined && whisperLineHash(line) === entry.lineHash ? 'active' : 'stale';
    } catch {
      status = 'file-missing';
    }
    listings.push({ entry, status });
  }
  return listings;
}

function applyAllowlist(raw: RawFinding[], entries: WhisperAllowEntry[]): WhisperScanResult {
  const findings: WhisperFinding[] = [];
  let suppressed = 0;
  let stale = 0;
  for (const finding of raw) {
    const wholeFile = entries.some(
      (entry) => entry.path === finding.file && entry.line === undefined,
    );
    const lineEntry = entries.find(
      (entry) => entry.path === finding.file && entry.line === finding.line,
    );
    if (wholeFile || (lineEntry && lineEntry.lineHash === finding.lineHash)) {
      suppressed += 1;
      continue;
    }
    const effective: WhisperFinding = {
      file: finding.file,
      line: finding.line,
      type: finding.type,
    };
    if (lineEntry) {
      effective.staleAllowlist = true;
      stale += 1;
    }
    findings.push(effective);
  }
  return { findings, suppressed, stale };
}

/**
 * Scan a path (file or directory) for leaked secrets and apply the
 * allowlist. Values never returned. A corrupt allowlist config throws.
 */
export async function whisperScanDetailed(
  target: string,
  options: WhisperOptions = {},
): Promise<WhisperScanResult> {
  const { config } = await readWhisperAllowConfig(options);
  const resolved = path.resolve(options.cwd ?? process.cwd(), target);
  const info = await lstat(resolved).catch(() => undefined);
  if (!info) throw new Error(`Path not found: ${resolved}`);
  let files: string[];
  if (info.isFile()) {
    files = [resolved];
  } else {
    files = await collectFiles(resolved, await gitignoreNames(resolved), {
      remaining: MAX_FILES,
    });
  }
  const raw: RawFinding[] = [];
  for (const file of files) {
    try {
      const text = await readFile(file, 'utf8');
      if (text.includes('\0')) continue; // binary
      raw.push(...scanTextRaw(file, text));
    } catch {}
  }
  return applyAllowlist(raw, config.entries);
}

/**
 * Effective (post-allowlist) findings only. This is what doctor, sonic,
 * the Angel pre-scan, and the Master whisper-scan job consume, so an
 * allowed false positive stops crying wolf everywhere.
 */
export async function whisperScan(
  target: string,
  options: WhisperOptions = {},
): Promise<WhisperFinding[]> {
  return (await whisperScanDetailed(target, options)).findings;
}

const WHISPER_HELP = [
  'Usage: dw whisper scan [PATH] [--quiet]',
  '       dw whisper allow <file:line|path> [--reason TEXT]',
  '       dw whisper allowed',
  '       dw whisper disallow <file:line|path>',
  '',
  'Whisper Men — secret scanner. They whisper your secrets back.',
  '',
  'scan searches PATH (default: current directory) for leaked Telegram',
  'bot tokens, AWS keys, GitHub/Slack/OpenAI-style tokens, private key',
  'headers, and generic token/password assignments. Reports file:line',
  'and secret type only — secret values are never printed. Skips',
  'node_modules, .git, dist, and basic .gitignore entries. Exits',
  'nonzero when effective (post-allowlist) findings exist.',
  '',
  'allow records a known false positive so scans stop alerting on it.',
  'file:line stores only the sha256 of that line (never the line or any',
  'secret); if the line changes, the finding alerts again as a stale',
  'allowance — review it, then re-run allow to renew. A path with no',
  ':line allows the WHOLE file, present and future findings alike;',
  'that is broader, so file:line is preferred. Never put a real secret',
  'in --reason. allowed lists entries with their status; disallow',
  'removes one (the same file:line or path you allowed).',
  '',
  'Allowlist: ~/Library/Application Support/dw-toolbox/whisper-allow.json',
  '(mode 0600; DW_WHISPER_ALLOW_CONFIG overrides). Nothing is seeded',
  'automatically. A corrupt config is an error, never silently ignored.',
  'Doctor, sonic, the Angel pre-scan, and the Master whisper-scan job',
  'all use effective findings, with the suppressed count reported.',
  '--quiet / --no-animation are accepted (the Whisper Man portrait',
  'shows in help only; scans run without art).',
].join('\n');

function parseReason(
  rest: string[],
): { positional: string[]; reason: string | undefined } | undefined {
  const positional: string[] = [];
  let reason: string | undefined;
  for (let index = 0; index < rest.length; index += 1) {
    const arg = rest[index]!;
    if (arg === '--reason') {
      const value = rest[index + 1];
      if (value === undefined) return undefined;
      reason = value;
      index += 1;
    } else if (arg.startsWith('--reason=')) {
      reason = arg.slice('--reason='.length);
    } else if (arg.startsWith('-')) {
      return undefined;
    } else {
      positional.push(arg);
    }
  }
  return { positional, reason };
}

/** CLI entry: dw whisper scan|allow|allowed|disallow. */
export async function whisperCommand(
  args: string[],
  options: WhisperOptions = {},
): Promise<number> {
  const write = options.write ?? ((text: string) => void process.stdout.write(text));
  const writeError = options.writeError ?? ((text: string) => void process.stderr.write(text));
  const [subcommand, ...rest] = args;
  if (!subcommand || ['--help', '-h', 'help'].includes(subcommand)) {
    write(helpWithPortrait('whisper', WHISPER_HELP));
    return 0;
  }
  if (rest.includes('--help') || rest.includes('-h')) {
    write(helpWithPortrait('whisper', WHISPER_HELP));
    return 0;
  }

  try {
    if (subcommand === 'scan') {
      const positional = rest.filter((arg) => arg !== '--quiet' && arg !== '--no-animation');
      if (positional.length > 1 || positional.some((arg) => arg.startsWith('-'))) {
        writeError(`Unknown whisper scan argument(s): ${rest.join(' ')}\n${WHISPER_HELP}\n`);
        return 2;
      }
      const target = positional[0] ?? options.cwd ?? process.cwd();
      const result = await whisperScanDetailed(target, options);
      const suppressedNote =
        result.suppressed > 0 ? ` (${result.suppressed} suppressed by allowlist)` : '';
      if (result.findings.length === 0) {
        write(
          `Whisper scan clean: no leaked secrets found in ${path.resolve(options.cwd ?? process.cwd(), target)}${suppressedNote}\n`,
        );
        return 0;
      }
      write(
        `Whisper Men found ${result.findings.length} possible leaked secret(s)${suppressedNote}. Values withheld:\n`,
      );
      for (const finding of result.findings) {
        write(
          `  ${finding.file}:${finding.line}  ${finding.type}` +
            (finding.staleAllowlist
              ? '  [stale allowlist entry — line changed since it was allowed]'
              : '') +
            '\n',
        );
      }
      write(
        'Rotate anything real, remove it from the file and Git history, and use environment variables or a secret store. ' +
          'Known false positive? dw whisper allow <file:line> --reason "..."\n',
      );
      return 1;
    }

    if (subcommand === 'allow') {
      const parsed = parseReason(rest);
      if (!parsed || parsed.positional.length !== 1) {
        writeError(`Usage: dw whisper allow <file:line|path> [--reason TEXT]\n${WHISPER_HELP}\n`);
        return 2;
      }
      const { entry, updated } = await allowWhisper(parsed.positional[0]!, parsed.reason, options);
      if (entry.line === undefined) {
        write(
          `${updated ? 'Updated' : 'Allowed'} whole file: ${entry.path}\n` +
            'WARNING: a path-only allowance suppresses every finding in this file, ' +
            'present and future. Prefer file:line for a single false positive.\n',
        );
      } else {
        write(
          `${updated ? 'Updated allowance' : 'Allowed'}: ${entryLabel(entry)} ` +
            '(line-content hash recorded; if that line changes, Whisper alerts again)\n',
        );
      }
      if (entry.reason) write(`  Reason: ${entry.reason}\n`);
      return 0;
    }

    if (subcommand === 'allowed') {
      if (rest.length > 0) {
        writeError(`Usage: dw whisper allowed\n${WHISPER_HELP}\n`);
        return 2;
      }
      const listings = await listWhisperAllowances(options);
      if (listings.length === 0) {
        write(
          'Whisper allowlist is empty. Allow a known false positive with:\n' +
            '  dw whisper allow <file:line> --reason "why this is benign"\n',
        );
        return 0;
      }
      write(`Whisper allowlist (${listings.length} entr${listings.length === 1 ? 'y' : 'ies'}):\n`);
      for (const { entry, status } of listings) {
        const statusText =
          status === 'whole-file'
            ? 'whole file — broader allowance'
            : status === 'active'
              ? 'active'
              : status === 'stale'
                ? 'stale — line changed since allowed'
                : 'file missing';
        write(
          `  ${entryLabel(entry)}  [${statusText}]` +
            (entry.reason ? `  ${entry.reason}` : '') +
            '\n',
        );
      }
      write('Remove one with: dw whisper disallow <file:line|path>\n');
      return 0;
    }

    if (subcommand === 'disallow') {
      if (rest.length !== 1 || rest[0]!.startsWith('-')) {
        writeError(`Usage: dw whisper disallow <file:line|path>\n${WHISPER_HELP}\n`);
        return 2;
      }
      const { removed } = await disallowWhisper(rest[0]!, options);
      if (!removed) {
        writeError(
          `No Whisper allowance matches ${rest[0]}. Run dw whisper allowed to see entries ` +
            '(a whole-file allowance is removed by its path, a line allowance by file:line).\n',
        );
        return 1;
      }
      write(
        `Removed Whisper allowance: ${entryLabel(removed)}. Future scans will alert on it again.\n`,
      );
      return 0;
    }
  } catch (error) {
    writeError(`ERROR: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }

  writeError(`Unknown whisper subcommand: ${subcommand}\n${WHISPER_HELP}\n`);
  return 2;
}
