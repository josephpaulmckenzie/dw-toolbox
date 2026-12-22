import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  gitCheckCommand,
  releaseCheckCommand,
  statusCommand,
  testCommand,
  vaultIntegrityCommand,
} from '../../src/commands/project.js';

async function createRepository(): Promise<string> {
  const repo = await mkdtemp(path.join(tmpdir(), 'cv-project-check-'));
  const git = (args: string[]) => execFileSync('git', args, { cwd: repo, stdio: 'ignore' });
  git(['init', '-b', 'main']);
  git(['config', 'user.name', 'DW Toolbox Tests']);
  git(['config', 'user.email', 'dw-toolbox-tests@example.invalid']);
  await writeFile(path.join(repo, 'tracked.txt'), 'clean baseline\n');
  git(['add', 'tracked.txt']);
  git(['commit', '-m', 'baseline']);
  return repo;
}

// Real git/npm subprocess fixtures; headroom for loaded machines.
describe('Git whitespace verification', { timeout: 30_000 }, () => {
  it('returns a failure when git check finds unstaged whitespace errors', async () => {
    const repo = await createRepository();
    try {
      await writeFile(path.join(repo, 'tracked.txt'), 'added line with trailing whitespace   \n');
      await expect(gitCheckCommand(repo)).resolves.toBeGreaterThan(0);
    } finally {
      await rm(repo, { recursive: true, force: true });
    }
  });

  it('stops git release-check when git diff --check finds whitespace errors', async () => {
    const repo = await createRepository();
    try {
      await writeFile(path.join(repo, 'tracked.txt'), 'added line with trailing whitespace   \n');
      await expect(releaseCheckCommand(repo)).resolves.toBeGreaterThan(0);
    } finally {
      await rm(repo, { recursive: true, force: true });
    }
  });
  it('propagates an origin fetch failure instead of reporting release readiness', async () => {
    const repo = await createRepository();
    try {
      execFileSync('git', ['remote', 'add', 'origin', path.join(repo, 'missing-remote.git')], {
        cwd: repo,
        stdio: 'ignore',
      });
      await expect(releaseCheckCommand(repo)).resolves.toBeGreaterThan(0);
    } finally {
      await rm(repo, { recursive: true, force: true });
    }
  });
});

async function captureStdout(run: () => Promise<number>): Promise<{ code: number; text: string }> {
  const chunks: string[] = [];
  const original = process.stdout.write.bind(process.stdout);
  process.stdout.write = ((chunk: string | Uint8Array) => {
    chunks.push(String(chunk));
    return true;
  }) as typeof process.stdout.write;
  try {
    return { code: await run(), text: chunks.join('') };
  } finally {
    process.stdout.write = original;
  }
}

describe('info-loss parity restorations', { timeout: 30_000 }, () => {
  it('runs the legacy validation script sequence including check', async () => {
    const repo = await mkdtemp(path.join(tmpdir(), 'cv-test-sequence-'));
    try {
      await mkdir(path.join(repo, 'node_modules'));
      const names = ['typecheck', 'check', 'test', 'build', 'check:lambda-web'];
      const scripts = Object.fromEntries(
        names.map((name) => [name, `node -e \"console.log('STEP:${name}')\"`]),
      );
      await writeFile(
        path.join(repo, 'package.json'),
        JSON.stringify({ name: 'cv-sequence-fixture', scripts }),
      );
      const { code, text } = await captureStdout(() => testCommand(repo));
      expect(code).toBe(0);
      const positions = names.map((name) => text.indexOf(`> npm run ${name}`));
      expect(positions.every((position) => position >= 0)).toBe(true);
      expect(positions).toEqual([...positions].sort((a, b) => a - b));
    } finally {
      await rm(repo, { recursive: true, force: true });
    }
  });

  it('status lists Node, npm, and full package script commands', async () => {
    const repo = await createRepository();
    try {
      await writeFile(
        path.join(repo, 'package.json'),
        JSON.stringify({ scripts: { build: 'tsc -p tsconfig.json', test: 'vitest run' } }),
      );
      const { code, text } = await captureStdout(() => statusCommand(repo));
      expect(code).toBe(0);
      expect(text).toMatch(/\nNode: v\d+/);
      expect(text).toMatch(/\nnpm:\s+\d+/);
      expect(text).toContain(
        'Package scripts:\n  build: tsc -p tsconfig.json\n  test: vitest run\n',
      );
    } finally {
      await rm(repo, { recursive: true, force: true });
    }
  });

  it('vault-integrity reports scripts, data paths, and secret-like tracked names only', async () => {
    const repo = await createRepository();
    try {
      await writeFile(
        path.join(repo, 'package.json'),
        JSON.stringify({ scripts: { build: 'tsc', test: 'vitest run' } }),
      );
      await mkdir(path.join(repo, 'data'));
      await writeFile(path.join(repo, 'data', 'catalog.json'), '{}');
      await writeFile(path.join(repo, '.env.local'), 'SECRET=never-print-this\n');
      execFileSync('git', ['add', '.env.local'], { cwd: repo, stdio: 'ignore' });
      const { code, text } = await captureStdout(() => vaultIntegrityCommand(repo));
      expect(code).toBe(0);
      expect(text).toContain('[WARN] directory infrastructure not found');
      expect(text).toContain('[OK] npm script build');
      expect(text).toContain('[WARN] npm script typecheck');
      expect(text).toContain('[OK] npm script test');
      expect(text).toContain('Potential local catalog/data paths (names and sizes only):');
      expect(text).toMatch(/\tdata\n/);
      expect(text).toContain(
        'Tracked secret-like filenames (names only; contents are never printed):',
      );
      expect(text).toContain('.env.local');
      expect(text).not.toContain('never-print-this');
    } finally {
      await rm(repo, { recursive: true, force: true });
    }
  });
});
