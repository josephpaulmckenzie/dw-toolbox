/**
 * Whisper Men — DW Toolbox secret scanner. They whisper your secrets back:
 * scan repos/files for leaked tokens, passwords, and API keys. Reports
 * file:line and secret type only — the secret value is never printed.
 * Exit code is nonzero when findings exist.
 */
import { lstat, readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { helpWithPortrait } from './banners.js';

export interface WhisperFinding {
  file: string;
  line: number;
  type: string;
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

/** Scan one file's text; returns findings without secret values. */
export function scanText(file: string, text: string): WhisperFinding[] {
  const findings: WhisperFinding[] = [];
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
      findings.push({ file, line: index + 1, type: pattern.type });
      break; // one finding per line, most specific pattern first
    }
  }
  return findings;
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

/** Scan a path (file or directory) for leaked secrets. Values never returned. */
export async function whisperScan(target: string): Promise<WhisperFinding[]> {
  const resolved = path.resolve(target);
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
  const findings: WhisperFinding[] = [];
  for (const file of files) {
    try {
      const text = await readFile(file, 'utf8');
      if (text.includes('\0')) continue; // binary
      findings.push(...scanText(file, text));
    } catch {}
  }
  return findings;
}

const WHISPER_HELP = [
  'Usage: dw whisper scan [PATH] [--quiet]',
  '',
  'Whisper Men — secret scanner. They whisper your secrets back.',
  '',
  'Scans PATH (default: current directory) for leaked Telegram bot',
  'tokens, AWS keys, GitHub/Slack/OpenAI-style tokens, private key',
  'headers, and generic token/password assignments.',
  '',
  'Reports file:line and secret type only — secret values are never',
  'printed. Skips node_modules, .git, dist, and basic .gitignore',
  '--quiet / --no-animation are accepted (the Whisper Man portrait',
  'shows in help only; scans run without art).',
  'entries. Exits nonzero when findings exist.',
].join('\n');

/** CLI entry: dw whisper scan [PATH]. Nonzero exit when findings exist. */
export async function whisperCommand(args: string[]): Promise<number> {
  const [subcommand, ...rest] = args;
  if (!subcommand || ['--help', '-h', 'help'].includes(subcommand)) {
    process.stdout.write(helpWithPortrait('whisper', WHISPER_HELP));
    return 0;
  }
  if (subcommand !== 'scan') {
    process.stderr.write(`Unknown whisper subcommand: ${subcommand}\n${WHISPER_HELP}\n`);
    return 2;
  }
  if (rest.includes('--help') || rest.includes('-h')) {
    process.stdout.write(helpWithPortrait('whisper', WHISPER_HELP));
    return 0;
  }
  const target = rest.find((arg) => arg !== '--quiet' && arg !== '--no-animation') ?? process.cwd();
  const findings = await whisperScan(target);
  if (findings.length === 0) {
    process.stdout.write(
      `Whisper scan clean: no leaked secrets found in ${path.resolve(target)}\n`,
    );
    return 0;
  }
  process.stdout.write(
    `Whisper Men found ${findings.length} possible leaked secret(s). Values withheld:\n`,
  );
  for (const finding of findings) {
    process.stdout.write(`  ${finding.file}:${finding.line}  ${finding.type}\n`);
  }
  process.stdout.write(
    'Rotate anything real, remove it from the file and Git history, and use environment variables or a secret store.\n',
  );
  return 1;
}
