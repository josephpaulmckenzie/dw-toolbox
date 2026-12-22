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
