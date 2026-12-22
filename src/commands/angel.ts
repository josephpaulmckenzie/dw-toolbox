/**
 * Weeping Angels — DW Toolbox backup snapshots. Don't blink: snapshot your
 * code before it moves. Snapshots are timestamped tar.gz archives with a
 * manifest (file count, bytes, sha256). Restore is dry-run only: it prints
 * the exact extract command and never overwrites anything itself.
 */
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runProcess } from '../core/process.js';
import { spawn } from 'node:child_process';
import { formatBytes } from './dalek.js';
import { helpWithPortrait } from './banners.js';
import { whisperScan, type WhisperFinding } from './whisper.js';
import { createInterface } from 'node:readline/promises';

export interface AngelManifest {
  name: string;
  createdAt: string;
  source: string;
  archive: string;
  fileCount: number;
  sourceBytes: number;
  archiveBytes: number;
  sha256: string;
}

export interface AngelOptions {
  home?: string;
  now?: Date;
  snapshotDir?: string;
  /**
   * Proceed even if the Whisper secret pre-scan finds possible secrets in
   * the snapshot source. For scripts: non-interactive snapshots with
   * findings abort unless this is set (--force-secrets on the CLI).
   */
  forceSecrets?: boolean;
  /** Force TTY behavior for the secret warning prompt (tests). */
  isTTY?: boolean;
  /** Inject the yes/no prompt for the secret warning (tests). */
  ask?: (question: string) => Promise<boolean>;
  /** Inject the Whisper pre-scan (tests). */
  whisper?: (target: string) => Promise<WhisperFinding[]>;
  write?: (text: string) => void;
}

const EXCLUDED_DIRS = new Set(['node_modules', 'dist', '.next', 'coverage', '.cache']);

function snapshotRoot(options: AngelOptions): string {
  const home = path.resolve(options.home ?? process.env.HOME ?? os.homedir());
  return options.snapshotDir ?? path.join(home, 'Documents', 'Archive', 'angel-snapshots');
}

async function countFiles(dir: string): Promise<{ count: number; bytes: number }> {
  let count = 0;
  let bytes = 0;
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return { count, bytes };
  }
  for (const name of names) {
    const full = path.join(dir, name);
    try {
      const info = await lstat(full);
      if (info.isDirectory()) {
        if (EXCLUDED_DIRS.has(name)) continue;
        const sub = await countFiles(full);
        count += sub.count;
        bytes += sub.bytes;
      } else if (info.isFile()) {
        count += 1;
        bytes += info.size;
      }
    } catch {}
  }
  return { count, bytes };
}

async function sha256File(file: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) {
    hash.update(chunk as Buffer);
  }
  return hash.digest('hex');
}

function timestampName(now: Date): string {
  const pad = (n: number): string => String(n).padStart(2, '0');
  return (
    `angel-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}` +
    `-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
  );
}

/** Create a timestamped snapshot archive + manifest. Returns the manifest. */
export async function angelSnapshot(
  sourceArg: string | undefined,
  options: AngelOptions = {},
): Promise<AngelManifest> {
  const home = path.resolve(options.home ?? process.env.HOME ?? os.homedir());
  const source = path.resolve(sourceArg ?? path.join(home, 'Documents', 'Code'));
  const sourceInfo = await stat(source).catch(() => undefined);
  if (!sourceInfo?.isDirectory()) {
    throw new Error(`Snapshot source is not a directory: ${source}`);
  }
  // Secret pre-scan: snapshots are unencrypted tarballs, so never silently
  // archive possible leaked secrets. Warn with the count (values never
  // shown) and require an explicit extra yes; non-interactive runs abort
  // unless --force-secrets was given.
  const write = options.write ?? ((text: string) => void process.stdout.write(text));
  const whispered = await (options.whisper ? options.whisper(source) : whisperScan(source)).catch(
    () => [] as WhisperFinding[],
  );
  if (whispered.length > 0 && !options.forceSecrets) {
    write(
      `WARNING: Whisper Men found ${whispered.length} possible leaked secret(s) in ${source}.\n` +
        'Angel snapshots are unencrypted — the archive would contain them. ' +
        'Values withheld; run dw whisper scan for locations.\n',
    );
    const isTTY = options.isTTY ?? Boolean(process.stdin.isTTY && process.stdout.isTTY);
    if (!isTTY) {
      throw new Error(
        'Snapshot aborted: possible secrets in source and no terminal to confirm. ' +
          'Re-run interactively, or pass --force-secrets to proceed anyway.',
      );
    }
    const ask =
      options.ask ??
      (async (question: string): Promise<boolean> => {
        const rl = createInterface({ input: process.stdin, output: process.stdout });
        try {
          const answer = await rl.question(`${question} [y/N] `);
          return /^y(es)?$/i.test(answer.trim());
        } finally {
          rl.close();
        }
      });
    const confirmed = await ask('Snapshot anyway, secrets and all?');
    if (!confirmed) {
      throw new Error('Snapshot aborted at the secret warning. Nothing was archived.');
    }
  }
  const root = snapshotRoot(options);
  await mkdir(root, { recursive: true });
  const name = timestampName(options.now ?? new Date());
  const archive = path.join(root, `${name}.tar.gz`);
  const excludes = [...EXCLUDED_DIRS].flatMap((dir) => ['--exclude', dir]);
  const result = await runProcess(
    'tar',
    ['-czf', archive, ...excludes, '-C', path.dirname(source), path.basename(source)],
    root,
  );
  if (result.code !== 0) throw new Error(`tar failed with exit code ${result.code}`);
  const { count, bytes } = await countFiles(source);
  const archiveBytes = (await stat(archive)).size;
  const manifest: AngelManifest = {
    name,
    createdAt: (options.now ?? new Date()).toISOString(),
    source,
    archive,
    fileCount: count,
    sourceBytes: bytes,
    archiveBytes,
    sha256: await sha256File(archive),
  };
  await writeFile(path.join(root, `${name}.manifest.json`), JSON.stringify(manifest, null, 2));
  process.stdout.write(
    `Don't blink. Snapshot ${name} captured.\n` +
      `  Source:  ${source} (${count} files, ${formatBytes(bytes)})\n` +
      `  Archive: ${archive} (${formatBytes(archiveBytes)})\n` +
      `  SHA-256: ${manifest.sha256}\n` +
      '  Excluded: node_modules, dist, .next, coverage, .cache. Git history kept.\n',
  );
  return manifest;
}

/** Read all snapshot manifests, newest first. */
export async function angelList(options: AngelOptions = {}): Promise<AngelManifest[]> {
  const root = snapshotRoot(options);
  let names: string[];
  try {
    names = await readdir(root);
  } catch {
    return [];
  }
  const manifests: AngelManifest[] = [];
  for (const name of names.filter((n) => n.endsWith('.manifest.json'))) {
    try {
      manifests.push(JSON.parse(await readFile(path.join(root, name), 'utf8')) as AngelManifest);
    } catch {}
  }
  return manifests.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/** Verify the latest (or named) snapshot checksum and archive readability. */
export async function angelVerify(
  name: string | undefined,
  options: AngelOptions = {},
): Promise<boolean> {
  const manifests = await angelList(options);
  const manifest = name ? manifests.find((m) => m.name === name) : manifests[0];
  if (!manifest) {
    process.stdout.write('No angel snapshots found. Run: dw angel snapshot\n');
    return false;
  }
  const actual = await sha256File(manifest.archive).catch(() => '');
  const checksumOk = actual === manifest.sha256;
  const tarCode = await new Promise<number>((resolve) => {
    const child = spawn('tar', ['-tzf', manifest.archive], { stdio: 'ignore', shell: false });
    child.once('error', () => resolve(1));
    child.once('close', (code) => resolve(code ?? 1));
  });
  const tarResult = { code: tarCode };
  const ok = checksumOk && tarResult.code === 0;
  process.stdout.write(
    `${ok ? 'OK' : 'FAIL'}  ${manifest.name}  checksum ${checksumOk ? 'match' : 'MISMATCH'}, ` +
      `archive ${tarResult.code === 0 ? 'readable' : 'unreadable'}, ` +
      `${manifest.fileCount} files, ${formatBytes(manifest.archiveBytes)}\n`,
  );
  return ok;
}

const ANGEL_HELP = [
  'Usage: dw angel snapshot [PATH] [--force-secrets] [--quiet]',
  '       dw angel list [--quiet]',
  '       dw angel verify [NAME]',
  '       dw angel restore [NAME]',
  '',
  "Weeping Angels — backup snapshots. Don't blink.",
  '',
  'snapshot [PATH]  Whisper secret pre-scan first: if possible secrets',
  '                 are found in the source, warns with the count and',
  '                 requires an explicit yes (snapshots are',
  '                 unencrypted); non-interactive runs abort unless',
  '                 --force-secrets is given. Then a timestamped tar.gz',
  '                 snapshot of PATH (default',
  '                 ~/Documents/Code) into',
  '                 ~/Documents/Archive/angel-snapshots/, with a manifest',
  '                 (file count, bytes, sha256). Excludes node_modules,',
  '                 dist, .next, coverage, .cache; keeps Git history.',
  'list             Show snapshots, newest first.',
  'verify [NAME]    Check latest (or named) snapshot checksum + readability.',
  '--quiet / --no-animation are accepted (the Angel portrait shows',
  'in help only; snapshots run without art).',
  'restore [NAME]   Dry-run only: prints the exact extract command into a',
  '                 new folder. Never overwrites anything itself.',
].join('\n');

/** CLI entry: dw angel snapshot|list|verify|restore. */
export async function angelCommand(args: string[], options: AngelOptions = {}): Promise<number> {
  const [subcommand, ...rest] = args;
  if (!subcommand || ['--help', '-h', 'help'].includes(subcommand)) {
    process.stdout.write(helpWithPortrait('angel', ANGEL_HELP));
    return 0;
  }
  if (rest.includes('--help') || rest.includes('-h')) {
    process.stdout.write(helpWithPortrait('angel', ANGEL_HELP));
    return 0;
  }
  if (subcommand === 'snapshot') {
    const positional = rest.filter(
      (arg) => arg !== '--quiet' && arg !== '--no-animation' && arg !== '--force-secrets',
    );
    const unknown = positional.filter((arg) => arg.startsWith('-'));
    if (unknown.length > 0 || positional.length > 1) {
      process.stderr.write(
        `Unknown angel snapshot argument(s): ${rest.join(' ')}\n${ANGEL_HELP}\n`,
      );
      return 2;
    }
    await angelSnapshot(positional[0], {
      ...options,
      forceSecrets: options.forceSecrets ?? rest.includes('--force-secrets'),
    });
    return 0;
  }
  if (subcommand === 'list') {
    const manifests = await angelList(options);
    if (manifests.length === 0) {
      process.stdout.write('No angel snapshots yet. Run: dw angel snapshot\n');
      return 0;
    }
    for (const m of manifests) {
      process.stdout.write(
        `${m.name}  ${m.createdAt}  ${m.fileCount} files  ${formatBytes(m.archiveBytes)}  ${m.source}\n`,
      );
    }
    return 0;
  }
  if (subcommand === 'verify') {
    return (await angelVerify(rest[0], options)) ? 0 : 1;
  }
  if (subcommand === 'restore') {
    const manifests = await angelList(options);
    const manifest = rest[0] ? manifests.find((m) => m.name === rest[0]) : manifests[0];
    if (!manifest) {
      process.stdout.write('No angel snapshots found. Run: dw angel snapshot\n');
      return 1;
    }
    const destination = path.join(
      path.dirname(manifest.source),
      `${path.basename(manifest.source)}-restored-${manifest.name}`,
    );
    process.stdout.write(
      "Don't blink — restore is dry-run only. Nothing was extracted.\n" +
        'To restore into a new folder (never overwriting the original), run:\n\n' +
        `  mkdir -p '${destination}' && tar -xzf '${manifest.archive}' -C '${destination}' --strip-components=1\n\n` +
        `Snapshot: ${manifest.name}, ${manifest.fileCount} files, source ${manifest.source}\n`,
    );
    return 0;
  }
  process.stderr.write(`Unknown angel subcommand: ${subcommand}\n${ANGEL_HELP}\n`);
  return 2;
}
