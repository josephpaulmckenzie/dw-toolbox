import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { doctorBossCommand, doctorVerdict } from '../../src/commands/doctor.js';
import type { AngelManifest } from '../../src/commands/angel.js';
import type { TardisCheckResult } from '../../src/commands/tardis.js';
import { whisperLineHash } from '../../src/commands/whisper.js';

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

  it('bare and path output are byte-unchanged when --all is absent', async () => {
    await mkdir(path.join(cwd, '.git'));
    const options = {
      ...healthyOptions(),
      repos: async (): Promise<never> => {
        throw new Error('repos must not be scanned without --all');
      },
    };
    expect(await doctorBossCommand([], options)).toBe(0);
    expect(output).toBe(
      '\nThe Doctor — roster checkup\n\n' +
        'Cybermen: 4/4 systems answering (dw cyberman)\n' +
        'Dalek: no junk found — nothing to exterminate (dw dalek scan)\n' +
        'Angels: latest snapshot angel-20261221-183701 (1h old) (dw angel list)\n' +
        'Whisper Men: no leaked secrets found here (dw whisper scan)\n\n' +
        "🪛 Doctor's verdict: Allons-y — everything's healthy.\n",
    );
    output = '';
    expect(await doctorBossCommand(['/some/project'], options)).toBe(0);
    expect(output).toBe('');
  });

  it(
    '--all adds a cross-repo summary across fixture repos, exit 0, verdict unchanged',
    { timeout: 30_000 },
    async () => {
      const git = (dir: string, args: string[]): void => {
        execFileSync('git', args, {
          cwd: dir,
          stdio: 'pipe',
          env: {
            ...process.env,
            GIT_AUTHOR_NAME: 'Test',
            GIT_AUTHOR_EMAIL: 'test@example.com',
            GIT_COMMITTER_NAME: 'Test',
            GIT_COMMITTER_EMAIL: 'test@example.com',
          },
        });
      };
      const codeRoot = path.join(cwd, 'Code');
      const origin = path.join(cwd, 'origin.git');
      await mkdir(codeRoot, { recursive: true });
      git(cwd, ['init', '--bare', '-b', 'main', origin]);

      // alpha: clean, even with upstream (after pushing its second commit).
      const alpha = path.join(codeRoot, 'alpha');
      await mkdir(alpha);
      git(alpha, ['init', '-b', 'main']);
      await writeFile(path.join(alpha, 'a.txt'), 'a\n');
      git(alpha, ['add', '.']);
      git(alpha, ['commit', '-m', 'init']);
      git(alpha, ['remote', 'add', 'origin', origin]);
      git(alpha, ['push', '-u', 'origin', 'main']);

      // beta: clone, one local commit (ahead), then alpha pushes (beta behind), one dirty file.
      git(codeRoot, ['clone', origin, 'beta']);
      const beta = path.join(codeRoot, 'beta');
      await writeFile(path.join(beta, 'b.txt'), 'b\n');
      git(beta, ['add', '.']);
      git(beta, ['commit', '-m', 'beta work']);
      await writeFile(path.join(alpha, 'a2.txt'), 'a2\n');
      git(alpha, ['add', '.']);
      git(alpha, ['commit', '-m', 'alpha second']);
      git(alpha, ['push']);
      git(beta, ['fetch']);
      await writeFile(path.join(beta, 'dirty.txt'), 'wip\n');

      // gamma: detached HEAD, no remote, clean.
      const gamma = path.join(codeRoot, 'gamma');
      await mkdir(gamma);
      git(gamma, ['init', '-b', 'main']);
      await writeFile(path.join(gamma, 'g.txt'), 'g\n');
      git(gamma, ['add', '.']);
      git(gamma, ['commit', '-m', 'init']);
      git(gamma, ['checkout', '--detach', 'HEAD']);

      // delta: remote configured but no upstream, two dirty paths.
      const delta = path.join(codeRoot, 'delta');
      await mkdir(delta);
      git(delta, ['init', '-b', 'main']);
      await writeFile(path.join(delta, 'd.txt'), 'd\n');
      git(delta, ['add', '.']);
      git(delta, ['commit', '-m', 'init']);
      git(delta, ['remote', 'add', 'origin', origin]);
      await writeFile(path.join(delta, 'dirty1.txt'), 'wip\n');
      await writeFile(path.join(delta, 'dirty2.txt'), 'wip\n');

      // Non-repo entries are ignored.
      await mkdir(path.join(codeRoot, 'epsilon'));
      await writeFile(path.join(codeRoot, 'notes.txt'), 'not a repo\n');

      const options = { ...healthyOptions(), env: { DW_SONIC_CODE_ROOT: codeRoot }, home: cwd };
      const code = await doctorBossCommand(['--all'], options);
      expect(code).toBe(0);
      expect(output).toContain('The Doctor — roster checkup');
      expect(output).toContain(`Cross-repo checkup (${codeRoot}):`);
      expect(output).toContain('  alpha: main, clean, even with upstream');
      expect(output).toContain('  beta: main, 1 dirty path(s), 1 behind, 1 ahead of upstream');
      expect(output).toContain('  delta: main, 2 dirty path(s), no upstream');
      expect(output).toContain('  gamma: detached HEAD, clean, no remote');
      expect(output).not.toContain('epsilon');
      expect(output).toContain(
        'Totals: 4 repo(s), 2 dirty (3 path(s)), 1 behind, 1 ahead, 1 no remote, 1 no upstream, 1 detached HEAD',
      );
      // Dirty/diverged repos do not change the roster verdict.
      expect(output).toContain("Allons-y — everything's healthy");
    },
  );

  it('--all with no repos reports an empty totals line and still exits 0', async () => {
    const options = {
      ...healthyOptions(),
      env: { DW_SONIC_CODE_ROOT: path.join(cwd, 'no-such-code-root') },
      home: cwd,
    };
    expect(await doctorBossCommand(['--all', '--quiet'], options)).toBe(0);
    expect(output).toContain('  no git repos found');
    expect(output).toContain(
      'Totals: 0 repo(s), 0 dirty (0 path(s)), 0 behind, 0 ahead, 0 no remote, 0 no upstream, 0 detached HEAD',
    );
  });

  it('rejects unknown flags with usage and exit 2', async () => {
    const options = healthyOptions();
    const code = await doctorBossCommand(['--everything'], options);
    expect(code).toBe(2);
    expect(output).toContain('Usage: dw doctor');
    expect(options.legacyDoctor).not.toHaveBeenCalled();
    output = '';
    expect(await doctorBossCommand(['--all', '--everything'], options)).toBe(2);
    expect(output).toContain('Usage: dw doctor [PROJECT_PATH] [--all]');
    output = '';
    expect(await doctorBossCommand(['/some/project', '--all'], options)).toBe(2);
    expect(output).toContain('Usage: dw doctor [PROJECT_PATH] [--all]');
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

describe('dw doctor whisper allowlist (effective findings)', () => {
  it('allowed false positives do not make the verdict cry wolf', async () => {
    await mkdir(path.join(cwd, '.git'));
    const leakLine = 'const bot = "123456789:' + 'A'.repeat(35) + '";';
    await writeFile(path.join(cwd, 'fixture.ts'), leakLine + '\n');
    const configPath = path.join(cwd, 'whisper-allow.json');
    await writeFile(
      configPath,
      JSON.stringify({
        version: 1,
        entries: [
          {
            path: path.join(cwd, 'fixture.ts'),
            line: 1,
            lineHash: whisperLineHash(leakLine),
            reason: 'fake fixture',
          },
        ],
      }),
    );
    const { whisper: _injected, ...rest } = healthyOptions();
    const code = await doctorBossCommand([], {
      ...rest,
      env: { DW_WHISPER_ALLOW_CONFIG: configPath },
    });
    expect(code).toBe(0);
    expect(output).toContain(
      'Whisper Men: no leaked secrets found here (1 suppressed by allowlist) (dw whisper scan)',
    );
    expect(output).toContain("Allons-y — everything's healthy");
  });

  it('effective findings still earn attention, suppressed count shown', async () => {
    await mkdir(path.join(cwd, '.git'));
    const options = {
      ...healthyOptions(),
      whisper: async () => ({
        findings: [{ file: 'a.ts', line: 1, type: 'Telegram bot token' }],
        suppressed: 2,
        stale: 0,
      }),
    };
    expect(await doctorBossCommand([], options)).toBe(0);
    expect(output).toContain(
      'Whisper Men: 1 possible leaked secret(s) here — values never shown (2 suppressed by allowlist)',
    );
    expect(output).toContain('1 possible leaked secret(s) whispered');
    expect(output).toContain('needs attention');
  });
});
