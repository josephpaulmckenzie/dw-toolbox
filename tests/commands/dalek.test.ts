import { access, mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  dalekCommand,
  exterminateDalek,
  formatBytes,
  isProtectedPath,
  scanDalek,
} from '../../src/commands/dalek.js';

const DAY = 24 * 60 * 60 * 1000;
let home: string;
let now: number;

async function seed(relative: string, contents: string | Buffer, ageDays = 0): Promise<string> {
  const full = path.join(home, relative);
  await mkdir(path.dirname(full), { recursive: true });
  await writeFile(full, contents);
  const when = new Date(now - ageDays * DAY);
  await utimes(full, when, when);
  return full;
}

async function exists(p: string): Promise<boolean> {
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
}

beforeEach(async () => {
  home = await mkdtemp(path.join(tmpdir(), 'dw-dalek-home-'));
  now = Date.now();
  vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await rm(home, { recursive: true, force: true });
});

describe('dalek scan categorization', () => {
  it('categorizes screenshots, old downloads, duplicates, and caches read-only', async () => {
    const shot = await seed('Desktop/Screenshot 2026-12-01 at 1.00.00 PM.png', Buffer.alloc(2048));
    await seed('Desktop/notes.txt', 'keep me');
    const oldDmg = await seed('Downloads/App.dmg', Buffer.alloc(4096), 30);
    await seed('Downloads/Fresh.zip', Buffer.alloc(4096), 1); // too new, skipped
    await seed('Library/Caches/com.example/blob.bin', Buffer.alloc(8192));
    await seed('.Trash/already-trashed.bin', Buffer.alloc(1024));

    const report = await scanDalek({ home, now });
    const byCategory = (c: string) =>
      report.items.filter((i) => i.category === c).map((i) => i.path);
    expect(byCategory('screenshots')).toEqual([shot]);
    expect(byCategory('downloads')).toEqual([oldDmg]);
    expect(byCategory('caches')).toHaveLength(1);
    expect(report.trashBytes).toBe(1024);
    expect(report.reclaimableBytes).toBeGreaterThan(0);
    // Read-only: everything still in place.
    expect(await exists(shot)).toBe(true);
    expect(await exists(oldDmg)).toBe(true);
  });

  it('keeps the newest duplicate and flags older copies', async () => {
    const older = await seed('Desktop/report-copy.pdf', Buffer.alloc(5000, 7), 10);
    const newer = await seed('Downloads/report.pdf', Buffer.alloc(5000, 7), 1);
    const report = await scanDalek({ home, now });
    const duplicates = report.items.filter((i) => i.category === 'duplicates');
    expect(duplicates.map((i) => i.path)).toEqual([older]);
    expect(duplicates.map((i) => i.path)).not.toContain(newer);
  });

  it('never flags protected paths', async () => {
    await seed('Documents/Code/project/Screenshot 2026-01-01.png', Buffer.alloc(2048));
    await seed('Documents/Archive/Screenshot 2026-01-01.png', Buffer.alloc(2048));
    await seed('Pictures/Screenshot 2026-01-01.png', Buffer.alloc(2048));
    const report = await scanDalek({ home, now });
    expect(report.items).toHaveLength(0);
    expect(isProtectedPath(home, path.join(home, 'Documents', 'Code', 'x'))).toBe(true);
    expect(isProtectedPath(home, path.join(home, 'Desktop', 'x'))).toBe(false);
  });
});

describe('dalek exterminate safety', () => {
  it('dry-runs by default and moves nothing without --yes', async () => {
    const shot = await seed('Desktop/Screenshot 2026-12-01.png', Buffer.alloc(2048));
    const result = await exterminateDalek(['screenshots'], false, { home, now });
    expect(result.dryRun).toBe(true);
    expect(result.trashed).toHaveLength(0);
    expect(await exists(shot)).toBe(true);
    await expect(dalekCommand(['exterminate', '--screenshots'], { home, now })).resolves.toBe(0);
    expect(await exists(shot)).toBe(true);
  });

  it('trashes only with --yes, only selected categories, recoverably', async () => {
    const shot = await seed('Desktop/Screenshot 2026-12-01.png', Buffer.alloc(2048));
    const dmg = await seed('Downloads/App.dmg', Buffer.alloc(4096), 30);
    const result = await exterminateDalek(['screenshots'], true, { home, now });
    expect(result.trashed.map((i) => i.path)).toEqual([shot]);
    expect(await exists(shot)).toBe(false);
    expect(await exists(path.join(home, '.Trash', 'Screenshot 2026-12-01.png'))).toBe(true);
    expect(await exists(dmg)).toBe(true); // unselected category untouched
  });

  it('rejects unknown subcommands and flags', async () => {
    await expect(dalekCommand(['obliterate'], { home, now })).resolves.toBe(2);
    await expect(dalekCommand(['exterminate', '--everything'], { home, now })).resolves.toBe(2);
    await expect(dalekCommand(['scan', '--help'], { home, now })).resolves.toBe(0);
  });
});

describe('dalek formatting', () => {
  it('formats byte sizes', () => {
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(1536)).toBe('1.5 KB');
    expect(formatBytes(5 * 1024 * 1024)).toBe('5.0 MB');
  });
});
