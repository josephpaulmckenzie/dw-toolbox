import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { LanReport } from '../../src/commands/lan.js';
import {
  renderFindings,
  sonicCommand,
  sonicFixFindings,
  sonicScan,
  type SonicOptions,
} from '../../src/commands/sonic.js';

let home: string;
let codeRoot: string;
let writes: string[];

function git(cwd: string, args: string[]): void {
  execFileSync('git', args, {
    cwd,
    stdio: 'pipe',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Test',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@example.com',
    },
  });
}

async function makeRepo(name: string): Promise<string> {
  const repo = path.join(codeRoot, name);
  await mkdir(repo, { recursive: true });
  git(repo, ['init', '-b', 'main']);
  await writeFile(path.join(repo, 'index.ts'), 'export const x = 1;\n');
  git(repo, ['add', '.']);
  git(repo, ['commit', '-m', 'init']);
  return repo;
}

function cleanLan(): LanReport {
  return { ok: true, answering: 5, total: 5, driftDevices: 0, devices: [] };
}

function driftedLan(): LanReport {
  return {
    ok: false,
    answering: 4,
    total: 5,
    driftDevices: 1,
    devices: [
      {
        name: 'iphone',
        label: 'iPhone 7 — CybermanServer',
        expectedIp: '192.168.254.86',
        port: 8000,
        source: 'config',
        answering: false,
        detail: 'not answering on 192.168.254.86:8000',
        drifts: [
          {
            kind: 'found-elsewhere',
            evidence:
              'expected 192.168.254.86, found at 192.168.254.84 (recorded MAC aa:bb:cc:dd:ee:ff in the ARP table)',
            foundIp: '192.168.254.84',
            expectedMac: 'aa:bb:cc:dd:ee:ff',
          },
        ],
      },
    ],
  };
}

function options(extra: SonicOptions = {}): SonicOptions {
  return {
    home,
    cwd: home,
    env: { HOME: home, DW_SONIC_CODE_ROOT: codeRoot },
    write: (text) => writes.push(text),
    isTTY: false,
    checks: async () => [],
    dalekScan: async () => ({ items: [], reclaimableBytes: 0 }),
    snapshots: async () => [{ name: 'angel-fresh', createdAt: new Date().toISOString() }],
    whisper: async () => [],
    awsIdentity: async () => undefined,
    lanCheck: async () => cleanLan(),
    diskPercent: async () => 50,
    timeMachineAgeMs: async () => undefined,
    ...extra,
  };
}

beforeEach(async () => {
  home = await mkdtemp(path.join(tmpdir(), 'dw-sonic-home-'));
  codeRoot = path.join(home, 'Documents', 'Code');
  await mkdir(codeRoot, { recursive: true });
  writes = [];
});

afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

describe('dw sonic scan', { timeout: 30_000 }, () => {
  it('finds dirty and no-remote repos, numbered, exit 1; clean scope exit 0', async () => {
    const repo = await makeRepo('alpha');
    await writeFile(path.join(repo, 'dirty.txt'), 'wip\n');

    const findings = await sonicScan({ kind: 'category', category: 'git' }, options());
    expect(findings.map((f) => f.key)).toContain('git:alpha:dirty');
    expect(findings.map((f) => f.key)).toContain('git:alpha:no-remote');
    const dirty = findings.find((f) => f.key === 'git:alpha:dirty')!;
    expect(dirty.fixKind).toBeUndefined();
    expect(dirty.fixLabel).toContain('never commits');

    const rendered = renderFindings(findings, 'SONIC SCAN');
    expect(rendered).toContain('[1] (medium)');
    expect(rendered).toContain('Fix:');

    await expect(sonicCommand(['scan', 'git'], options())).resolves.toBe(1);
    await expect(sonicCommand(['scan', 'aws'], options())).resolves.toBe(0);
    expect(writes.join('')).toContain('No findings');
  });

  it('scopes to a single repo by name and rejects unknown targets with exit 2', async () => {
    await makeRepo('alpha');
    const beta = await makeRepo('beta');
    await writeFile(path.join(beta, 'dirty.txt'), 'wip\n');

    await expect(sonicCommand(['scan', 'alpha'], options())).resolves.toBe(1);
    const text = writes.join('');
    expect(text).toContain('alpha: no remote');
    expect(text).not.toContain('beta:');

    writes = [];
    await expect(sonicCommand(['scan', 'nope'], options())).resolves.toBe(2);
    expect(writes.join('')).toContain('Unknown sonic target/scope: nope');
    await expect(sonicCommand(['bogus-target'], options())).resolves.toBe(2);
  });

  it('reports stale angel, dalek junk, whisper count, and systems down', async () => {
    const findings = await sonicScan(
      { kind: 'all' },
      options({
        snapshots: async () => [
          { name: 'angel-old', createdAt: new Date(Date.now() - 9 * 86400000).toISOString() },
        ],
        dalekScan: async () => ({
          items: [{ path: '/x', size: 2048, category: 'caches' as const, modifiedMs: 0 }],
          reclaimableBytes: 2048,
        }),
        cwd: codeRoot,
        whisper: async () => [{ file: 'a.ts', line: 1, type: 'Generic secret assignment' }],
        checks: async () => [
          { name: 'Command Center', target: '127.0.0.1:8771', ok: false, detail: 'no answer' },
          { name: 'Moto G phone API', target: '192.168.1.80:8770', ok: false, detail: 'no answer' },
        ],
        awsIdentity: async () => false,
        diskPercent: async () => 96,
      }),
    );
    const keys = findings.map((f) => f.key);
    expect(keys).toContain('backup:angel-stale');
    expect(keys).toContain('backup:dalek-junk');
    expect(keys).toContain('aws:identity');
    expect(keys).toContain('system:disk');
    expect(findings.find((f) => f.key === 'system:Command Center')?.fixKind).toBe(
      'cyberman-upgrade',
    );
    expect(findings.find((f) => f.key === 'system:Moto G phone API')?.fixKind).toBeUndefined();
    // whisper needs cwd to be a repo; codeRoot is not, so it is skipped here.
    expect(keys).not.toContain('diagnostics:whisper');
  });

  it('lan finding appears in system scan and dw sonic lan only when present', async () => {
    const clean = await sonicScan({ kind: 'category', category: 'system' }, options());
    expect(clean.map((f) => f.key)).not.toContain('system:lan');
    await expect(sonicCommand(['lan'], options())).resolves.toBe(0);
    expect(writes.join('')).toContain('No findings');

    writes = [];
    const findings = await sonicScan(
      { kind: 'category', category: 'system' },
      options({ lanCheck: async () => driftedLan() }),
    );
    const lan = findings.find((f) => f.key === 'system:lan');
    expect(lan).toBeDefined();
    expect(lan?.fixKind).toBeUndefined();
    expect(lan?.evidence).toContain('DRIFT');
    expect(lan?.evidence).toContain('192.168.254.84');
    expect(lan?.fixLabel).toContain('no automatic fix');
    expect(lan?.fixLabel).toContain('router reservation');
    expect(lan?.fixLabel).toContain('dw lan expect iphone 192.168.254.84');
    expect(lan?.fixLabel).toContain('export DW_TARDIS_SERVER_HOST=192.168.254.84');

    // Point-and-buzz at lan: diagnoses just that, point-only, exit 1.
    const code = await sonicCommand(['lan'], options({ lanCheck: async () => driftedLan() }));
    expect(code).toBe(1);
    expect(writes.join('')).toContain('pointed at lan');
    expect(writes.join('')).toContain('LAN pinned device drift');
  });

  it('whisper finding is point-only in a repo cwd', async () => {
    const repo = await makeRepo('alpha');
    const findings = await sonicScan(
      { kind: 'target', target: 'whisper' },
      options({
        cwd: repo,
        whisper: async () => [{ file: 'a.ts', line: 1, type: 'Telegram bot token' }],
      }),
    );
    expect(findings).toHaveLength(1);
    expect(findings[0]?.fixKind).toBeUndefined();
    expect(findings[0]?.fixLabel).toContain('only points');
  });
});

describe('dw sonic fix', { timeout: 30_000 }, () => {
  it('refuses mutating fixes without a TTY', async () => {
    let acted = false;
    const remaining = await sonicFixFindings(
      [
        {
          key: 'backup:angel-stale',
          category: 'backup',
          severity: 'medium',
          title: 'Angel snapshot is stale',
          evidence: '9d old',
          fixLabel: 'dw angel snapshot',
          fixKind: 'angel-snapshot',
        },
      ],
      options({
        isTTY: false,
        actions: {
          'angel-snapshot': async () => {
            acted = true;
            return 0;
          },
        },
      }),
    );
    expect(acted).toBe(false);
    expect(remaining).toBe(1);
    expect(writes.join('')).toContain('will not mutate without a terminal yes');
  });

  it('asks per item and delegates only on yes', async () => {
    const acted: string[] = [];
    const answers = [true, false];
    const remaining = await sonicFixFindings(
      [
        {
          key: 'backup:angel-stale',
          category: 'backup',
          severity: 'medium',
          title: 'Angel snapshot is stale',
          evidence: '9d old',
          fixLabel: 'dw angel snapshot',
          fixKind: 'angel-snapshot',
        },
        {
          key: 'backup:dalek-junk',
          category: 'backup',
          severity: 'low',
          title: 'Dalek found reclaimable junk',
          evidence: '2 KB',
          fixLabel: 'dw dalek exterminate',
          fixKind: 'dalek-exterminate',
        },
      ],
      options({
        isTTY: true,
        ask: async () => answers.shift() ?? false,
        actions: {
          'angel-snapshot': async () => {
            acted.push('angel');
            return 0;
          },
          'dalek-exterminate': async () => {
            acted.push('dalek');
            return 0;
          },
        },
      }),
    );
    expect(acted).toEqual(['angel']);
    expect(remaining).toBe(1);
  });

  it('fix N refuses when the numbered finding no longer matches a fresh scan', async () => {
    await expect(sonicCommand(['fix', '7'], options())).resolves.toBe(0);
    expect(writes.join('')).toContain('no longer matches a fresh scan');
    expect(writes.join('')).toContain('Nothing was changed');
  });

  it('point-and-buzz at angel diagnoses just that and offers the fix', async () => {
    let acted = false;
    const code = await sonicCommand(
      ['angel'],
      options({
        isTTY: true,
        ask: async () => true,
        snapshots: async () => [],
        actions: {
          'angel-snapshot': async () => {
            acted = true;
            return 0;
          },
        },
      }),
    );
    expect(code).toBe(0);
    expect(acted).toBe(true);
    expect(writes.join('')).toContain('pointed at angel');
    expect(writes.join('')).toContain('No Angel snapshots yet');
  });

  it('help shows the portrait and usage; scan runs clean', async () => {
    await expect(sonicCommand(['--help'], options())).resolves.toBe(0);
    const help = writes.join('');
    expect(help).toContain('Usage: dw sonic scan [SCOPE]');
    expect(help).toContain('◉');
    writes = [];
    await sonicCommand(['scan', 'aws'], options());
    expect(writes.join('')).not.toContain('◉');
  });
});
