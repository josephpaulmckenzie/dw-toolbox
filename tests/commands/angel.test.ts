import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { angelCommand, angelList, angelSnapshot, angelVerify } from '../../src/commands/angel.js';

let home: string;
let source: string;
const now = new Date('2026-12-21T18:05:00');

beforeEach(async () => {
  home = await mkdtemp(path.join(tmpdir(), 'dw-angel-home-'));
  source = path.join(home, 'Documents', 'Code');
  await mkdir(path.join(source, 'project', 'node_modules', 'dep'), { recursive: true });
  await writeFile(path.join(source, 'project', 'index.ts'), 'export const x = 1;\n');
  await writeFile(path.join(source, 'project', 'node_modules', 'dep', 'big.js'), 'x'.repeat(5000));
  vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await rm(home, { recursive: true, force: true });
});

describe('weeping angel snapshots', () => {
  it('creates archive + manifest excluding node_modules, then lists and verifies', async () => {
    const manifest = await angelSnapshot(undefined, { home, now });
    expect(manifest.name).toBe('angel-20261221-180500');
    expect(manifest.fileCount).toBe(1); // node_modules excluded
    expect(manifest.sha256).toMatch(/^[0-9a-f]{64}$/);
    await access(manifest.archive);
    const onDisk = JSON.parse(
      await readFile(
        path.join(
          home,
          'Documents',
          'Archive',
          'angel-snapshots',
          `${manifest.name}.manifest.json`,
        ),
        'utf8',
      ),
    ) as { sha256: string };
    expect(onDisk.sha256).toBe(manifest.sha256);

    const listed = await angelList({ home });
    expect(listed.map((m) => m.name)).toEqual([manifest.name]);
    await expect(angelVerify(undefined, { home })).resolves.toBe(true);
  });

  it('verify fails when the archive is corrupted', async () => {
    const manifest = await angelSnapshot(undefined, { home, now });
    await writeFile(manifest.archive, 'not a tarball');
    await expect(angelVerify(undefined, { home })).resolves.toBe(false);
  });

  it('restore is dry-run only and prints the exact extract command', async () => {
    await angelSnapshot(undefined, { home, now });
    const writes: string[] = [];
    vi.mocked(process.stdout.write).mockImplementation((chunk: string | Uint8Array) => {
      writes.push(String(chunk));
      return true;
    });
    await expect(angelCommand(['restore'], { home })).resolves.toBe(0);
    const text = writes.join('');
    expect(text).toContain('dry-run only');
    expect(text).toContain('tar -xzf');
    expect(text).toContain('--strip-components=1');
    // Nothing extracted.
    await expect(
      access(path.join(home, 'Documents', 'Code-restored-angel-20261221-180500')),
    ).rejects.toThrow();
  });

  it('rejects unknown subcommands and missing sources', async () => {
    await expect(angelCommand(['blink'], { home })).resolves.toBe(2);
    await expect(angelSnapshot(path.join(home, 'nope'), { home, now })).rejects.toThrow(
      'not a directory',
    );
    await expect(angelCommand(['list'], { home })).resolves.toBe(0);
  });
});

describe('angel secret pre-scan warning', () => {
  const whispered = async () => [{ file: 'x/.env', line: 1, type: 'Generic secret assignment' }];

  it('aborts non-interactively when the source whispers', async () => {
    await expect(
      angelSnapshot(undefined, { home, now, whisper: whispered, isTTY: false }),
    ).rejects.toThrow('--force-secrets');
    await expect(angelList({ home })).resolves.toEqual([]);
  });

  it('proceeds with --force-secrets equivalent', async () => {
    const manifest = await angelSnapshot(undefined, {
      home,
      now,
      whisper: whispered,
      isTTY: false,
      forceSecrets: true,
    });
    expect(manifest.name).toBe('angel-20261221-180500');
  });

  it('asks an explicit extra yes on a TTY and aborts on no', async () => {
    await expect(
      angelSnapshot(undefined, {
        home,
        now,
        whisper: whispered,
        isTTY: true,
        ask: async () => false,
      }),
    ).rejects.toThrow('aborted at the secret warning');
    const manifest = await angelSnapshot(undefined, {
      home,
      now,
      whisper: whispered,
      isTTY: true,
      ask: async () => true,
    });
    expect(manifest.fileCount).toBe(1);
  });

  it('CLI --force-secrets flag proceeds; unknown snapshot flags exit 2', async () => {
    await expect(
      angelCommand(['snapshot', '--force-secrets'], { home, now, whisper: whispered }),
    ).resolves.toBe(0);
    await expect(angelCommand(['snapshot', '--bogus'], { home, now })).resolves.toBe(2);
  });
});

describe('angel whisper allowlist', () => {
  it('corrupt allowlist aborts the snapshot loudly, archiving nothing', async () => {
    const configDir = path.join(home, 'Library', 'Application Support', 'dw-toolbox');
    await mkdir(configDir, { recursive: true });
    await writeFile(path.join(configDir, 'whisper-allow.json'), 'not json {');
    await expect(angelSnapshot(undefined, { home, now })).rejects.toThrow('corrupt');
    await expect(angelList({ home })).resolves.toEqual([]);
  });
});

describe('angel prune', () => {
  let trashDir: string;
  let writes: string[];

  const snapshotRoot = (): string => path.join(home, 'Documents', 'Archive', 'angel-snapshots');

  async function writeSnapshot(day: number, root = snapshotRoot()): Promise<string> {
    const name = `angel-2026120${day}-120000`;
    await mkdir(root, { recursive: true });
    const archive = path.join(root, `${name}.tar.gz`);
    await writeFile(archive, 'x'.repeat(day * 100));
    await writeFile(
      path.join(root, `${name}.manifest.json`),
      JSON.stringify({
        name,
        createdAt: `2026-12-0${day}T12:00:00.000Z`,
        source: path.join(home, 'Documents', 'Code'),
        archive,
        fileCount: day,
        sourceBytes: day * 100,
        archiveBytes: day * 100,
        sha256: '0'.repeat(64),
      }),
    );
    return name;
  }

  beforeEach(() => {
    trashDir = path.join(home, 'Trash-fixture');
    writes = [];
    vi.mocked(process.stdout.write).mockImplementation((chunk: string | Uint8Array) => {
      writes.push(String(chunk));
      return true;
    });
  });

  it('dry-run by default lists oldest beyond keep 4 with name/date/size, moves nothing', async () => {
    for (const day of [1, 2, 3, 4, 5, 6]) await writeSnapshot(day);
    await expect(angelCommand(['prune'], { home, trashDir })).resolves.toBe(0);
    const text = writes.join('');
    expect(text).toContain('dry run');
    expect(text).toContain('angel-20261201-120000  2026-12-01T12:00:00.000Z  100 B');
    expect(text).toContain('angel-20261202-120000  2026-12-02T12:00:00.000Z  200 B');
    expect(text).not.toContain('angel-20261203-120000');
    expect(text).toContain('2 snapshot(s), 300 B would move to Trash');
    expect(text).toContain('--yes');
    await expect(angelList({ home })).resolves.toHaveLength(6);
    await expect(access(trashDir)).rejects.toThrow();
  });

  it('--yes --keep 2 trashes older archive+manifest pairs, keeps newest', async () => {
    for (const day of [1, 2, 3, 4]) await writeSnapshot(day);
    await expect(angelCommand(['prune', '--keep', '2', '--yes'], { home, trashDir })).resolves.toBe(
      0,
    );
    const text = writes.join('');
    expect(text).toContain('PRUNED  angel-20261201-120000');
    expect(text).toContain('PRUNED  angel-20261202-120000');
    expect(text).toContain('Nothing was permanently deleted');
    for (const day of [1, 2]) {
      await access(path.join(trashDir, `angel-2026120${day}-120000.tar.gz`));
      await access(path.join(trashDir, `angel-2026120${day}-120000.manifest.json`));
      await expect(
        access(path.join(snapshotRoot(), `angel-2026120${day}-120000.tar.gz`)),
      ).rejects.toThrow();
    }
    const remaining = await angelList({ home });
    expect(remaining.map((m) => m.name)).toEqual([
      'angel-20261204-120000',
      'angel-20261203-120000',
    ]);
  });

  it('--keep 1 --yes never prunes the newest snapshot', async () => {
    for (const day of [1, 2, 3]) await writeSnapshot(day);
    await expect(angelCommand(['prune', '--keep=1', '--yes'], { home, trashDir })).resolves.toBe(0);
    const remaining = await angelList({ home });
    expect(remaining.map((m) => m.name)).toEqual(['angel-20261203-120000']);
    await access(path.join(snapshotRoot(), 'angel-20261203-120000.tar.gz'));
  });

  it('keep boundary: exactly keep, or keep above count, prunes nothing', async () => {
    for (const day of [1, 2, 3, 4]) await writeSnapshot(day);
    await expect(angelCommand(['prune', '--yes'], { home, trashDir })).resolves.toBe(0);
    expect(writes.join('')).toContain('Nothing to prune');
    writes = [];
    await expect(
      angelCommand(['prune', '--keep', '10', '--yes'], { home, trashDir }),
    ).resolves.toBe(0);
    expect(writes.join('')).toContain('Nothing to prune');
    await expect(angelList({ home })).resolves.toHaveLength(4);
    await expect(access(trashDir)).rejects.toThrow();
  });

  it('empty and single-snapshot directories prune nothing', async () => {
    await expect(angelCommand(['prune', '--yes'], { home, trashDir })).resolves.toBe(0);
    expect(writes.join('')).toContain('No angel snapshots yet');
    await writeSnapshot(1);
    writes = [];
    await expect(angelCommand(['prune', '--keep', '1', '--yes'], { home, trashDir })).resolves.toBe(
      0,
    );
    expect(writes.join('')).toContain('Nothing to prune');
    await expect(angelList({ home })).resolves.toHaveLength(1);
  });

  it('bad --keep values and unknown flags exit 2 and move nothing', async () => {
    for (const day of [1, 2]) await writeSnapshot(day);
    for (const args of [
      ['prune', '--keep', '0', '--yes'],
      ['prune', '--keep', '-1', '--yes'],
      ['prune', '--keep', 'abc'],
      ['prune', '--keep', '1.5'],
      ['prune', '--keep'],
      ['prune', '--bogus'],
      ['prune', 'extra'],
    ]) {
      await expect(angelCommand(args, { home, trashDir })).resolves.toBe(2);
    }
    await expect(angelList({ home })).resolves.toHaveLength(2);
    await expect(access(trashDir)).rejects.toThrow();
  });

  it('resolves the snapshot directory from DW_ANGEL_DIR like list', async () => {
    const alt = path.join(home, 'alt-snapshots');
    for (const day of [1, 2, 3]) await writeSnapshot(day, alt);
    process.env.DW_ANGEL_DIR = alt;
    try {
      await expect(angelList({ home })).resolves.toHaveLength(3);
      await expect(angelCommand(['prune', '--keep', '1'], { home, trashDir })).resolves.toBe(0);
      const text = writes.join('');
      expect(text).toContain('angel-20261201-120000');
      expect(text).toContain('angel-20261202-120000');
      expect(text).not.toContain('angel-20261203-120000  ');
    } finally {
      delete process.env.DW_ANGEL_DIR;
    }
  });

  it('help documents prune', async () => {
    await expect(angelCommand(['--help'], { home })).resolves.toBe(0);
    const text = writes.join('');
    expect(text).toContain('dw angel prune [--keep N] [--yes]');
    expect(text).toContain('never pruned');
  });
});
