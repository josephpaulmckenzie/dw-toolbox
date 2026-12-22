import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { doctorBossCommand, doctorVerdict } from '../../src/commands/doctor.js';
import type { AngelManifest } from '../../src/commands/angel.js';
import type { TardisCheckResult } from '../../src/commands/tardis.js';

let cwd: string;
let output: string;

beforeEach(async () => {
  cwd = await mkdtemp(path.join(tmpdir(), 'dw-doctor-'));
  output = '';
});

afterEach(async () => {
  vi.restoreAllMocks();
  await rm(cwd, { recursive: true, force: true });
});

const allAnswering: TardisCheckResult[] = [
  { name: 'Command Center (this Mac)', target: '127.0.0.1:8771', ok: true, detail: 'answering' },
  { name: 'CybermanMac agent (this Mac)', target: '127.0.0.1:8765', ok: true, detail: 'answering' },
  {
    name: 'Moto G — CybermanWatch phone API',
    target: '192.168.1.80:8770',
    ok: true,
    detail: 'answering',
  },
  { name: 'iPhone 7 — CybermanServer', target: '192.168.1.82:8000', ok: true, detail: 'answering' },
];

function manifest(createdAt: string): AngelManifest {
  return {
    name: 'angel-20261221-183701',
    createdAt,
    source: '/home/test/Documents/Code',
    archive: '/home/test/Documents/Archive/angel-snapshots/angel-20261221-183701.tar.gz',
    fileCount: 10,
    sourceBytes: 100,
    archiveBytes: 50,
    sha256: 'abc',
  };
}

function healthyOptions() {
  return {
    cwd,
    env: {},
    now: new Date('2026-12-21T20:00:00Z'),
    write: (text: string) => {
      output += text;
    },
    legacyDoctor: vi.fn(async () => 0),
    checks: async () => allAnswering,
    dalekScan: async () => ({ items: [], reclaimableBytes: 0 }),
    snapshots: async () => [manifest('2026-12-21T18:37:01Z')],
    whisper: async () => [],
  };
}

describe('dw doctor boss checkup', () => {
  it('with a path runs only the legacy prerequisite check, unchanged', async () => {
    const options = healthyOptions();
    const code = await doctorBossCommand(['/some/project'], options);
    expect(code).toBe(0);
    expect(options.legacyDoctor).toHaveBeenCalledWith('/some/project');
    expect(output).toBe('');
  });

  it('with no path runs legacy check plus roster sections and a healthy verdict', async () => {
    await mkdir(path.join(cwd, '.git'));
    const options = healthyOptions();
    const code = await doctorBossCommand([], options);
    expect(code).toBe(0);
    expect(options.legacyDoctor).toHaveBeenCalledWith(cwd);
    expect(output).toContain('The Doctor — roster checkup');
    expect(output).toContain('Cybermen: 4/4 systems answering');
    expect(output).toContain('Dalek: no junk found');
    expect(output).toContain('Angels: latest snapshot angel-20261221-183701 (1h old)');
    expect(output).toContain('Whisper Men: no leaked secrets found here');
    expect(output).toContain("Allons-y — everything's healthy");
  });

  it('lists attention items and still exits 0 when things are off', async () => {
    await mkdir(path.join(cwd, '.git'));
    const options = {
      ...healthyOptions(),
      checks: async () =>
        allAnswering.map((system, index) =>
          index === 2 ? { ...system, ok: false, detail: 'not answering' } : system,
        ),
      dalekScan: async () => ({
        items: [{ path: '/x', size: 5, category: 'caches' as const, modifiedMs: 0 }],
        reclaimableBytes: 3 * 1024 * 1024 * 1024,
      }),
      snapshots: async () => [],
      whisper: async () => [
        { file: 'a.ts', line: 1, type: 'Generic secret assignment' },
        { file: 'b.ts', line: 2, type: 'Private key header' },
      ],
    };
    const code = await doctorBossCommand(['--quiet'], options);
    expect(code).toBe(0);
    expect(output).toContain('Cybermen: 3/4 systems answering');
    expect(output).toContain('[MISS] Moto G');
    expect(output).toContain('Dalek: 3.0 GB reclaimable across 1 item(s)');
    expect(output).toContain("Angels: no snapshots yet — don't blink");
    expect(output).toContain('Whisper Men: 2 possible leaked secret(s)');
    expect(output).toContain('needs attention');
    expect(output).toContain('Moto G — CybermanWatch phone API not answering');
    expect(output).toContain('2 possible leaked secret(s) whispered');
  });

  it('skips the Whisper sweep outside a git repo and survives section failures', async () => {
    const options = {
      ...healthyOptions(),
      checks: async (): Promise<TardisCheckResult[]> => {
        throw new Error('probe exploded');
      },
    };
    const code = await doctorBossCommand(['--no-animation'], options);
    expect(code).toBe(0);
    expect(output).toContain('Whisper Men: skipped — current directory is not a git repo');
    expect(output).toContain('Cybermen: check unavailable');
    expect(output).toContain('Cyberman systems check unavailable: probe exploded');
    expect(output).toContain('needs attention');
  });

  it('rejects unknown flags with usage and exit 2', async () => {
    const options = healthyOptions();
    const code = await doctorBossCommand(['--everything'], options);
    expect(code).toBe(2);
    expect(output).toContain('Usage: dw doctor');
    expect(options.legacyDoctor).not.toHaveBeenCalled();
  });
});

describe('doctorVerdict', () => {
  it('is healthy only when systems answer, snapshot is fresh, whisper is clean', () => {
    const healthy = doctorVerdict({
      systems: allAnswering,
      latestSnapshot: manifest('2026-12-21T18:37:01Z'),
      snapshotAgeMs: 60 * 60 * 1000,
      whisperFindings: 0,
      sectionErrors: [],
    });
    expect(healthy).toEqual({ healthy: true, attention: [] });

    const stale = doctorVerdict({
      systems: allAnswering,
      latestSnapshot: manifest('2026-12-01T00:00:00Z'),
      snapshotAgeMs: 20 * 24 * 60 * 60 * 1000,
      whisperFindings: undefined,
      sectionErrors: [],
    });
    expect(stale.healthy).toBe(false);
    expect(stale.attention[0]).toContain('latest Angel snapshot is 20d old');
  });
});
