import { execFile } from 'node:child_process';
import { mkdtemp, readFile, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import {
  completionAliases,
  completionFamilies,
  completionLanNames,
  completionMasterJobs,
  installCompletion,
} from '../../src/commands/completion.js';
import { toolkitVersion } from '../../src/commands/version.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const cliPath = path.join(repoRoot, 'dist', 'cli.js');

function runCli(argv: string[], env: NodeJS.ProcessEnv = process.env) {
  return new Promise<{ code: number; stdout: string; stderr: string }>((resolve) => {
    execFile(
      process.execPath,
      [cliPath, ...argv],
      { cwd: repoRoot, env },
      (error, stdout, stderr) => {
        const code =
          error && typeof (error as { code?: unknown }).code === 'number'
            ? ((error as { code: number }).code as number)
            : error
              ? 1
              : 0;
        resolve({ code, stdout, stderr });
      },
    );
  });
}

describe('dw version + completion', () => {
  it('version comes from package.json (single source)', async () => {
    const pkg = JSON.parse(await readFile(path.join(repoRoot, 'package.json'), 'utf8')) as {
      version: string;
    };
    expect(await toolkitVersion()).toBe(pkg.version);
    for (const argv of [['--version'], ['version'], ['-V']]) {
      const result = await runCli(argv);
      expect(result.code).toBe(0);
      expect(result.stdout).toBe(`dw-toolbox ${pkg.version} (Doctor Who edition)\n`);
    }
  });

  it('usage mentions --version; help aliases count is 60', async () => {
    const usage = await runCli(['--help']);
    expect(usage.stdout).toContain('dw --version');
    expect(usage.stdout).toContain('completion zsh|bash|install');
    expect(usage.stdout).toContain('update [--check]');
    expect(usage.stdout).toContain('release [patch|minor|major]');
    const aliases = await runCli(['help', 'aliases']);
    expect(aliases.stdout).toContain('60 canonical leaf commands');
  });

  it('zsh and bash scripts cover commands, families, aliases, jobs, LAN names', async () => {
    for (const shell of ['zsh', 'bash']) {
      const result = await runCli(['completion', shell]);
      expect(result.code).toBe(0);
      for (const name of [
        ...Object.keys(completionFamilies),
        'companion',
        'update',
        'release',
        'completion',
        'dalek',
        'angel',
        'whisper',
        'tardis',
        'cyberman',
        'lan',
        ...completionAliases.slice(0, 5),
        'aws-whoami',
        'cybermen',
        ...completionMasterJobs,
        ...completionLanNames,
      ]) {
        expect(result.stdout, `${shell} completion should include ${name}`).toContain(name);
      }
      for (const members of Object.values(completionFamilies)) {
        for (const member of members) expect(result.stdout).toContain(member);
      }
    }
    const zsh = await runCli(['completion', 'zsh']);
    expect(zsh.stdout.startsWith('#compdef dw')).toBe(true);
    const bash = await runCli(['completion', 'bash']);
    expect(bash.stdout).toContain('complete -F _dw dw');
  });

  it('install writes ~/.zsh/completions/_dw atomically, never touches .zshrc', async () => {
    const home = await mkdtemp(path.join(os.tmpdir(), 'dw-completion-home-'));
    const target = await installCompletion(home);
    expect(target).toBe(path.join(home, '.zsh', 'completions', '_dw'));
    const script = await readFile(target, 'utf8');
    expect(script.startsWith('#compdef dw')).toBe(true);
    await expect(stat(path.join(home, '.zshrc'))).rejects.toThrow();
    // CLI install under a fake HOME prints the snippet, creates no .zshrc.
    const result = await runCli(['completion', 'install'], { ...process.env, HOME: home });
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('fpath=(~/.zsh/completions $fpath)');
    expect(result.stdout).toContain('compinit');
    await expect(stat(path.join(home, '.zshrc'))).rejects.toThrow();
  });

  it('unknown completion arguments exit 2; bare completion prints help', async () => {
    expect((await runCli(['completion', 'fish'])).code).toBe(2);
    expect((await runCli(['completion', 'zsh', 'extra'])).code).toBe(2);
    const help = await runCli(['completion']);
    expect(help.code).toBe(0);
    expect(help.stdout).toContain('Usage: dw completion zsh');
    const topic = await runCli(['help', 'completion']);
    expect(topic.code).toBe(0);
    expect(topic.stdout).toContain('Usage: dw completion zsh');
  });
});
