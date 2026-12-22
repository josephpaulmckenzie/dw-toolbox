import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { LanReport } from '../../src/commands/lan.js';
import { whisperLineHash } from '../../src/commands/whisper.js';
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
  git(repo, ['config', 'user.name', 'Test']);
  git(repo, ['config', 'user.email', 'test@example.com']);
  await writeFile(path.join(repo, 'index.ts'), 'export const x = 1;\n');
  git(repo, ['add', '.']);
  git(repo, ['commit', '-m', 'init']);
  return repo;
}

function gitOut(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
}

/** Bare remote + upstream tracking for push tests. Returns bare path. */
async function addBareRemote(repo: string): Promise<string> {
  const bare = path.join(home, 'remote.git');
  git(home, ['init', '--bare', '-b', 'main', bare]);
  git(repo, ['remote', 'add', 'origin', bare]);
  git(repo, ['push', '-u', 'origin', 'main']);
  return bare;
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
    expect(dirty.fixKind).toBe('guided-commit');
    expect(dirty.repoPath).toBe(repo);
    expect(dirty.fixLabel).toContain('guided commit');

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

describe('dw sonic whisper allowlist (effective findings)', () => {
  it('allowed findings raise no sonic finding; suppressed count rides along', async () => {
    const repo = await makeRepo('alpha');
    const leakLine = 'const bot = "123456789:' + 'A'.repeat(35) + '";';
    await writeFile(path.join(repo, 'fixture.ts'), leakLine + '\n');
    const configPath = path.join(home, 'whisper-allow.json');
    await writeFile(
      configPath,
      JSON.stringify({
        version: 1,
        entries: [
          { path: path.join(repo, 'fixture.ts'), line: 1, lineHash: whisperLineHash(leakLine) },
        ],
      }),
    );
    const { whisper: _injected, ...base } = options({
      cwd: repo,
      env: { HOME: home, DW_SONIC_CODE_ROOT: codeRoot, DW_WHISPER_ALLOW_CONFIG: configPath },
    });
    // Fully allowed: no diagnostics finding at all.
    await expect(sonicScan({ kind: 'target', target: 'whisper' }, base)).resolves.toEqual([]);

    // A second, unallowed leak: one finding, suppressed count in evidence.
    await writeFile(path.join(repo, 'real.ts'), 'const key = "AKIA' + 'B'.repeat(16) + '";\n');
    const findings = await sonicScan({ kind: 'target', target: 'whisper' }, base);
    expect(findings).toHaveLength(1);
    expect(findings[0]?.key).toBe('diagnostics:whisper');
    expect(findings[0]?.evidence).toContain('1 finding(s)');
    expect(findings[0]?.evidence).toContain('1 suppressed by allowlist');
  });

  it('corrupt allowlist surfaces as a finding, never as clean', async () => {
    const repo = await makeRepo('alpha');
    const configPath = path.join(home, 'whisper-allow.json');
    await writeFile(configPath, 'not json {');
    const { whisper: _injected, ...base } = options({
      cwd: repo,
      env: { HOME: home, DW_SONIC_CODE_ROOT: codeRoot, DW_WHISPER_ALLOW_CONFIG: configPath },
    });
    const findings = await sonicScan({ kind: 'target', target: 'whisper' }, base);
    expect(findings).toHaveLength(1);
    expect(findings[0]?.title).toBe('Whisper sweep unavailable');
    expect(findings[0]?.evidence).toContain('corrupt');
  });
});

describe('dw sonic guided commit', { timeout: 30_000 }, () => {
  it('fix N on a dirty repo: lists files, Whisper-checks, commits with typed message', async () => {
    const repo = await makeRepo('alpha');
    await writeFile(path.join(repo, 'dirty.txt'), 'wip\n');
    const before = gitOut(repo, ['rev-parse', 'HEAD']);
    let pushAsked = false;
    const code = await sonicCommand(
      ['fix', '1'],
      options({
        isTTY: true,
        askText: async () => 'add dirty file',
        ask: async () => {
          pushAsked = true;
          return true;
        },
      }),
    );
    expect(code).toBe(0);
    const text = writes.join('');
    expect(text).toContain('Changed files');
    expect(text).toContain('dirty.txt');
    expect(text).toContain('Whisper pre-check clean');
    expect(text).toContain('Committed');
    // No remote/upstream: push refused with a message, never prompted.
    expect(text).toContain('Push refused');
    expect(text).toContain('no upstream');
    expect(pushAsked).toBe(false);
    expect(gitOut(repo, ['rev-parse', 'HEAD'])).not.toBe(before);
    expect(gitOut(repo, ['log', '-1', '--format=%s'])).toBe('add dirty file');
    expect(gitOut(repo, ['status', '--porcelain'])).toBe('');
  });

  it('Whisper findings abort before staging, with locations and no values', async () => {
    const repo = await makeRepo('alpha');
    const secret = 'AKIA' + 'B'.repeat(16);
    await writeFile(path.join(repo, 'leak.ts'), `const key = "${secret}";\n`);
    const before = gitOut(repo, ['rev-parse', 'HEAD']);
    const { whisper: _injected, ...base } = options({
      isTTY: true,
      askText: async () => 'should not commit',
    });
    const findings = await sonicScan({ kind: 'repo', repoPath: repo }, base);
    const dirty = findings.find((f) => f.key === 'git:alpha:dirty')!;
    const remaining = await sonicFixFindings([dirty], base);
    expect(remaining).toBe(1);
    const text = writes.join('');
    expect(text).toContain('Whisper pre-check found 1');
    expect(text).toContain('leak.ts:1');
    expect(text).toContain('nothing staged');
    expect(text).not.toContain(secret);
    expect(gitOut(repo, ['rev-parse', 'HEAD'])).toBe(before);
    expect(gitOut(repo, ['diff', '--cached', '--name-only'])).toBe('');
  });

  it('allowlisted Whisper findings do not block the guided commit', async () => {
    const repo = await makeRepo('alpha');
    const leakLine = 'const bot = "123456789:' + 'A'.repeat(35) + '";';
    await writeFile(path.join(repo, 'fixture.ts'), leakLine + '\n');
    const configPath = path.join(home, 'whisper-allow.json');
    await writeFile(
      configPath,
      JSON.stringify({
        version: 1,
        entries: [
          { path: path.join(repo, 'fixture.ts'), line: 1, lineHash: whisperLineHash(leakLine) },
        ],
      }),
    );
    const { whisper: _injected, ...base } = options({
      isTTY: true,
      askText: async () => 'add fixture',
      env: { HOME: home, DW_SONIC_CODE_ROOT: codeRoot, DW_WHISPER_ALLOW_CONFIG: configPath },
    });
    const findings = await sonicScan({ kind: 'repo', repoPath: repo }, base);
    const dirty = findings.find((f) => f.key === 'git:alpha:dirty')!;
    await expect(sonicFixFindings([dirty], base)).resolves.toBe(0);
    expect(writes.join('')).toContain('suppressed by allowlist');
    expect(gitOut(repo, ['log', '-1', '--format=%s'])).toBe('add fixture');
  });

  it('empty commit message aborts with nothing staged', async () => {
    const repo = await makeRepo('alpha');
    await writeFile(path.join(repo, 'dirty.txt'), 'wip\n');
    const before = gitOut(repo, ['rev-parse', 'HEAD']);
    const findings = await sonicScan({ kind: 'repo', repoPath: repo }, options());
    const dirty = findings.find((f) => f.key === 'git:alpha:dirty')!;
    const remaining = await sonicFixFindings(
      [dirty],
      options({ isTTY: true, askText: async () => '   ' }),
    );
    expect(remaining).toBe(1);
    expect(writes.join('')).toContain('Empty commit message');
    expect(gitOut(repo, ['rev-parse', 'HEAD'])).toBe(before);
    expect(gitOut(repo, ['diff', '--cached', '--name-only'])).toBe('');
    expect(gitOut(repo, ['status', '--porcelain'])).toContain('dirty.txt');
  });

  it('push yes pushes current branch to upstream (bare remote); push no keeps it local', async () => {
    const repo = await makeRepo('alpha');
    const bare = await addBareRemote(repo);
    await writeFile(path.join(repo, 'one.txt'), 'one\n');
    let findings = await sonicScan({ kind: 'repo', repoPath: repo }, options());
    let dirty = findings.find((f) => f.key === 'git:alpha:dirty')!;
    await expect(
      sonicFixFindings(
        [dirty],
        options({ isTTY: true, askText: async () => 'one', ask: async () => false }),
      ),
    ).resolves.toBe(0);
    expect(writes.join('')).toContain('Not pushed');
    expect(gitOut(bare, ['log', '-1', '--format=%s', 'main'])).toBe('init');
    expect(gitOut(repo, ['log', '-1', '--format=%s'])).toBe('one');

    writes = [];
    await writeFile(path.join(repo, 'two.txt'), 'two\n');
    findings = await sonicScan({ kind: 'repo', repoPath: repo }, options());
    dirty = findings.find((f) => f.key === 'git:alpha:dirty')!;
    const questions: string[] = [];
    await expect(
      sonicFixFindings(
        [dirty],
        options({
          isTTY: true,
          askText: async () => 'two',
          ask: async (question) => {
            questions.push(question);
            return true;
          },
        }),
      ),
    ).resolves.toBe(0);
    expect(questions).toEqual(['Push main to its upstream now?']);
    expect(writes.join('')).toContain('Pushed main to its upstream');
    expect(gitOut(bare, ['log', '-1', '--format=%s', 'main'])).toBe('two');
  });

  it('detached HEAD commits but push is refused', async () => {
    const repo = await makeRepo('alpha');
    git(repo, ['checkout', '--detach', 'HEAD']);
    await writeFile(path.join(repo, 'dirty.txt'), 'wip\n');
    const findings = await sonicScan({ kind: 'repo', repoPath: repo }, options());
    const dirty = findings.find((f) => f.key === 'git:alpha:dirty')!;
    await expect(
      sonicFixFindings(
        [dirty],
        options({
          isTTY: true,
          askText: async () => 'detached work',
          ask: async () => {
            throw new Error('push must not be prompted on detached HEAD');
          },
        }),
      ),
    ).resolves.toBe(0);
    expect(writes.join('')).toContain('Push refused: detached HEAD');
    expect(gitOut(repo, ['log', '-1', '--format=%s'])).toBe('detached work');
  });

  it('non-TTY prints exact commands and changes nothing', async () => {
    const repo = await makeRepo('alpha');
    await writeFile(path.join(repo, 'dirty.txt'), 'wip\n');
    const before = gitOut(repo, ['rev-parse', 'HEAD']);
    const findings = await sonicScan({ kind: 'repo', repoPath: repo }, options());
    const dirty = findings.find((f) => f.key === 'git:alpha:dirty')!;
    const remaining = await sonicFixFindings([dirty], options({ isTTY: false }));
    expect(remaining).toBe(1);
    const text = writes.join('');
    expect(text).toContain('Nothing was changed');
    expect(text).toContain(`git -C '${repo}' status --short`);
    expect(text).toContain(`dw whisper scan '${repo}'`);
    expect(text).toContain(`git -C '${repo}' add -A`);
    expect(text).toContain(`git -C '${repo}' commit -m '<your commit message>'`);
    expect(text).toContain(`git -C '${repo}' push`);
    expect(gitOut(repo, ['rev-parse', 'HEAD'])).toBe(before);
    expect(gitOut(repo, ['status', '--porcelain'])).toContain('dirty.txt');
  });

  it('clean repo raises no dirty finding', async () => {
    const repo = await makeRepo('alpha');
    await addBareRemote(repo);
    const findings = await sonicScan({ kind: 'repo', repoPath: repo }, options());
    expect(findings).toEqual([]);
  });
});
