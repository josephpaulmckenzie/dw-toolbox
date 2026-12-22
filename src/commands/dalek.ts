/**
 * Dalek — the DW Toolbox cleanup command. Daleks exterminate junk: scan reports
 * reclaimable space read-only, and exterminate moves selected junk to the
 * macOS Trash (never permanent delete), dry-run unless --yes is given.
 */
import { createHash } from 'node:crypto';
import { helpWithPortrait } from './banners.js';
import { createReadStream } from 'node:fs';
import { lstat, mkdir, readdir, rename } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

export type DalekCategory = 'screenshots' | 'downloads' | 'duplicates' | 'caches';

export interface DalekItem {
  path: string;
  size: number;
  category: DalekCategory;
  modifiedMs: number;
}

export interface DalekReport {
  home: string;
  items: DalekItem[];
  trashBytes: number;
  largeFiles: { path: string; size: number }[];
  reclaimableBytes: number;
}

export interface DalekOptions {
  home?: string;
  now?: number;
  trashDir?: string;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const DOWNLOAD_EXTENSIONS = ['.dmg', '.pkg', '.zip', '.apk', '.iso', '.tar.gz', '.tgz'];
const SCREENSHOT_PATTERN = /^(screenshot|screen shot)[ ._-]/i;
const MAX_DUPLICATE_FILES = 2000;
const LARGE_FILE_BYTES = 100 * 1024 * 1024;

/** Human-readable byte size, e.g. 1.5 MB. */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unit = 'B';
  for (const next of units) {
    value /= 1024;
    unit = next;
    if (value < 1024) break;
  }
  return `${value.toFixed(1)} ${unit}`;
}

/** Paths Dalek must never touch, whatever category they appear in. */
export function isProtectedPath(home: string, candidate: string): boolean {
  const resolved = path.resolve(candidate);
  const protectedRoots = [
    path.join(home, 'Documents', 'Code'),
    path.join(home, 'Documents', 'Archive'),
    path.join(home, 'Pictures'),
    path.join(home, '.Trash'),
  ];
  if (resolved === path.resolve(home)) return true;
  return protectedRoots.some((root) => resolved === root || resolved.startsWith(root + path.sep));
}

interface FileEntry {
  path: string;
  size: number;
  modifiedMs: number;
}

/** List regular files directly inside a directory; missing dirs yield []. */
async function listFiles(dir: string): Promise<FileEntry[]> {
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return [];
  }
  const entries: FileEntry[] = [];
  for (const name of names) {
    const full = path.join(dir, name);
    try {
      const info = await lstat(full);
      if (info.isFile()) {
        entries.push({ path: full, size: info.size, modifiedMs: info.mtimeMs });
      }
    } catch {}
  }
  return entries;
}

/** Recursive size of a directory, bounded and symlink-safe. */
async function directorySize(dir: string, depth = 0): Promise<number> {
  if (depth > 6) return 0;
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return 0;
  }
  let total = 0;
  for (const name of names) {
    const full = path.join(dir, name);
    try {
      const info = await lstat(full);
      if (info.isFile()) total += info.size;
      else if (info.isDirectory()) total += await directorySize(full, depth + 1);
    } catch {}
  }
  return total;
}

async function hashFile(file: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) {
    hash.update(chunk as Buffer);
  }
  return hash.digest('hex');
}

/**
 * Find duplicate files among the given entries (hash-based, bounded).
 * The newest copy of each duplicate set is kept; older copies are returned.
 */
export async function findDuplicates(entries: FileEntry[]): Promise<FileEntry[]> {
  const bySize = new Map<number, FileEntry[]>();
  for (const entry of entries.slice(0, MAX_DUPLICATE_FILES)) {
    if (entry.size < 1024) continue;
    const group = bySize.get(entry.size) ?? [];
    group.push(entry);
    bySize.set(entry.size, group);
  }
  const duplicates: FileEntry[] = [];
  for (const group of bySize.values()) {
    if (group.length < 2) continue;
    const byHash = new Map<string, FileEntry[]>();
    for (const entry of group) {
      try {
        const digest = await hashFile(entry.path);
        const same = byHash.get(digest) ?? [];
        same.push(entry);
        byHash.set(digest, same);
      } catch {}
    }
    for (const same of byHash.values()) {
      if (same.length < 2) continue;
      const sorted = [...same].sort((a, b) => b.modifiedMs - a.modifiedMs);
      duplicates.push(...sorted.slice(1)); // keep newest
    }
  }
  return duplicates;
}

/** Read-only scan. Never deletes or moves anything. */
export async function scanDalek(options: DalekOptions = {}): Promise<DalekReport> {
  const home = path.resolve(options.home ?? process.env.HOME ?? os.homedir());
  const now = options.now ?? Date.now();
  const desktop = path.join(home, 'Desktop');
  const downloads = path.join(home, 'Downloads');
  const items: DalekItem[] = [];
  const seen = new Set<string>();
  const add = (entry: FileEntry, category: DalekCategory): void => {
    if (seen.has(entry.path) || isProtectedPath(home, entry.path)) return;
    seen.add(entry.path);
    items.push({ ...entry, category });
  };

  const desktopFiles = await listFiles(desktop);
  const downloadFiles = await listFiles(downloads);

  for (const entry of desktopFiles) {
    if (SCREENSHOT_PATTERN.test(path.basename(entry.path))) add(entry, 'screenshots');
  }
  for (const entry of downloadFiles) {
    const lower = entry.path.toLowerCase();
    const isInstaller = DOWNLOAD_EXTENSIONS.some((ext) => lower.endsWith(ext));
    if (isInstaller && now - entry.modifiedMs > 7 * DAY_MS) add(entry, 'downloads');
  }
  for (const entry of await findDuplicates([...desktopFiles, ...downloadFiles])) {
    add(entry, 'duplicates');
  }

  const cacheRoots = [
    path.join(home, 'Library', 'Caches'),
    path.join(home, '.npm', '_cacache'),
    path.join(home, '.cache'),
  ];
  for (const root of cacheRoots) {
    if (isProtectedPath(home, root)) continue;
    let names: string[] = [];
    try {
      names = await readdir(root);
    } catch {
      continue;
    }
    for (const name of names) {
      const full = path.join(root, name);
      if (seen.has(full) || isProtectedPath(home, full)) continue;
      try {
        const info = await lstat(full);
        const size = info.isDirectory() ? await directorySize(full) : info.size;
        if (size > 0) {
          seen.add(full);
          items.push({ path: full, size, category: 'caches', modifiedMs: info.mtimeMs });
        }
      } catch {}
    }
  }

  const trashBytes = await directorySize(options.trashDir ?? path.join(home, '.Trash'));
  const largeFiles = [...desktopFiles, ...downloadFiles]
    .filter((entry) => entry.size >= LARGE_FILE_BYTES)
    .sort((a, b) => b.size - a.size)
    .slice(0, 20)
    .map(({ path: p, size }) => ({ path: p, size }));

  return {
    home,
    items,
    trashBytes,
    largeFiles,
    reclaimableBytes: items.reduce((sum, item) => sum + item.size, 0),
  };
}

const CATEGORY_LABELS: Record<DalekCategory, string> = {
  screenshots: 'Desktop screenshots',
  downloads: 'Old Downloads installers/archives (>7 days)',
  duplicates: 'Duplicate files (newest copy kept)',
  caches: 'Caches',
};

function printReport(report: DalekReport, heading: string): void {
  const lines = [heading, ''];
  for (const category of Object.keys(CATEGORY_LABELS) as DalekCategory[]) {
    const group = report.items
      .filter((item) => item.category === category)
      .sort((a, b) => b.size - a.size);
    const bytes = group.reduce((sum, item) => sum + item.size, 0);
    lines.push(`${CATEGORY_LABELS[category]}: ${group.length} item(s), ${formatBytes(bytes)}`);
    for (const item of group.slice(0, 20)) {
      lines.push(`  ${formatBytes(item.size).padStart(10)}  ${item.path}`);
    }
    if (group.length > 20) lines.push(`  … and ${group.length - 20} more`);
  }
  lines.push('');
  lines.push(`Trash (already in Trash, not counted): ${formatBytes(report.trashBytes)}`);
  if (report.largeFiles.length > 0) {
    lines.push('Large files on Desktop/Downloads (report only):');
    for (const file of report.largeFiles) {
      lines.push(`  ${formatBytes(file.size).padStart(10)}  ${file.path}`);
    }
  }
  lines.push('');
  lines.push(
    `Total reclaimable: ${formatBytes(report.reclaimableBytes)} across ${report.items.length} item(s).`,
  );
  process.stdout.write(lines.join('\n') + '\n');
}

/** Move one item into the Trash, renaming on collision. Returns destination. */
export async function moveToTrash(itemPath: string, trashDir: string): Promise<string> {
  await mkdir(trashDir, { recursive: true });
  const base = path.basename(itemPath);
  let destination = path.join(trashDir, base);
  for (let counter = 1; ; counter += 1) {
    try {
      await lstat(destination);
      const ext = path.extname(base);
      const stem = ext ? base.slice(0, -ext.length) : base;
      destination = path.join(trashDir, `${stem} ${counter}${ext}`);
    } catch {
      break;
    }
  }
  await rename(itemPath, destination);
  return destination;
}

export interface ExterminateResult {
  trashed: DalekItem[];
  bytes: number;
  dryRun: boolean;
}

/**
 * Exterminate selected categories. Dry-run by default: nothing moves unless
 * `confirmed` is true. Items go to the Trash, never permanent delete.
 */
export async function exterminateDalek(
  categories: DalekCategory[],
  confirmed: boolean,
  options: DalekOptions = {},
): Promise<ExterminateResult> {
  const report = await scanDalek(options);
  const selected = report.items.filter((item) => categories.includes(item.category));
  const trashDir = options.trashDir ?? path.join(report.home, '.Trash');
  if (!confirmed) {
    process.stdout.write('EXTERMINATE — dry run. Nothing will be moved.\n\n');
    for (const item of selected) {
      process.stdout.write(`  [${item.category}] ${formatBytes(item.size)}  ${item.path}\n`);
    }
    const bytes = selected.reduce((sum, item) => sum + item.size, 0);
    process.stdout.write(
      `\n${selected.length} item(s), ${formatBytes(bytes)} would move to Trash.\n` +
        'Re-run with --yes to exterminate for real (still only to Trash, recoverable).\n',
    );
    return { trashed: [], bytes, dryRun: true };
  }
  const trashed: DalekItem[] = [];
  for (const item of selected) {
    if (isProtectedPath(report.home, item.path)) continue;
    try {
      await moveToTrash(item.path, trashDir);
      trashed.push(item);
      process.stdout.write(`EXTERMINATED  ${formatBytes(item.size)}  ${item.path}\n`);
    } catch (error) {
      process.stdout.write(
        `Skipped ${item.path}: ${error instanceof Error ? error.message : String(error)}\n`,
      );
    }
  }
  const bytes = trashed.reduce((sum, item) => sum + item.size, 0);
  process.stdout.write(
    `\nEXTERMINATE! ${trashed.length} item(s), ${formatBytes(bytes)} moved to Trash.\n` +
      'Nothing was permanently deleted; empty the Trash yourself when ready.\n',
  );
  return { trashed, bytes, dryRun: false };
}

const DALEK_HELP = [
  'Usage: dw dalek scan [--quiet]',
  '       dw dalek exterminate [--screenshots] [--downloads] [--duplicates] [--caches] [--yes] [--quiet]',
  '',
  'Dalek is the DW Toolbox cleanup command. Daleks exterminate junk.',
  '',
  'scan          Read-only report: Desktop screenshots, old Downloads',
  '              installers/archives, duplicates, caches, Trash size,',
  '              large files, and total reclaimable space. Deletes nothing.',
  'exterminate   Move selected junk to the macOS Trash (never permanent',
  '              delete). Dry-run by default; --yes actually trashes.',
  '              With no category flags, all categories are selected.',
  '',
  '--quiet / --no-animation are accepted (the Dalek portrait shows',
  'in help only; scan/exterminate run without art).',
  '',
  'Safety: never touches ~/Documents/Code, ~/Documents/Archive, or the',
  'photo library. Duplicates keep the newest copy. Downloads younger',
  'than 7 days are skipped. Every path is printed before trashing.',
].join('\n');

/** CLI entry: dw dalek scan | exterminate [flags]. */
export async function dalekCommand(args: string[], options: DalekOptions = {}): Promise<number> {
  const [subcommand, ...flags] = args;
  if (!subcommand || subcommand === '--help' || subcommand === '-h' || subcommand === 'help') {
    process.stdout.write(helpWithPortrait('dalek', DALEK_HELP));
    return 0;
  }
  if (subcommand === 'scan') {
    if (flags.includes('--help') || flags.includes('-h')) {
      process.stdout.write(helpWithPortrait('dalek', DALEK_HELP));
      return 0;
    }
    const unknownScan = flags.filter((f) => f !== '--quiet' && f !== '--no-animation');
    if (unknownScan.length > 0) {
      process.stderr.write(`Unknown dalek flag(s): ${unknownScan.join(' ')}\n${DALEK_HELP}\n`);
      return 2;
    }
    const report = await scanDalek(options);
    printReport(report, 'DALEK SCAN — read-only, nothing deleted.');
    process.stdout.write('\nRun: dw dalek exterminate   (dry-run preview)\n');
    return 0;
  }
  if (subcommand === 'exterminate') {
    if (flags.includes('--help') || flags.includes('-h')) {
      process.stdout.write(helpWithPortrait('dalek', DALEK_HELP));
      return 0;
    }
    const all = Object.keys(CATEGORY_LABELS) as DalekCategory[];
    const selected = all.filter((category) => flags.includes(`--${category}`));
    const unknown = flags.filter(
      (flag) =>
        flag !== '--yes' &&
        flag !== '--quiet' &&
        flag !== '--no-animation' &&
        !all.some((category) => flag === `--${category}`),
    );
    if (unknown.length > 0) {
      process.stderr.write(`Unknown dalek flag(s): ${unknown.join(' ')}\n${DALEK_HELP}\n`);
      return 2;
    }
    await exterminateDalek(selected.length > 0 ? selected : all, flags.includes('--yes'), options);
    return 0;
  }
  process.stderr.write(`Unknown dalek subcommand: ${subcommand}\n${DALEK_HELP}\n`);
  return 2;
}
