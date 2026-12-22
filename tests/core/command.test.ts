import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { commandOutput } from '../../src/core/command.js';

describe('commandOutput', () => {
  it('returns trimmed stdout from a command', async () => {
    await expect(
      commandOutput(process.execPath, ['-e', "process.stdout.write('  result\\n\\n')"]),
    ).resolves.toBe('  result');
  });

  it('can include stderr when a tool reports version information there', async () => {
    await expect(
      commandOutput(
        process.execPath,
        ['-e', "process.stdout.write('out'); process.stderr.write('err')"],
        { includeStderr: true },
      ),
    ).resolves.toBe('outerr');
  });

  it('runs in the requested working directory', async () => {
    const directory = await mkdtemp(path.join(tmpdir(), 'cv-command-test-'));
    try {
      await expect(
        commandOutput(process.execPath, ['-e', 'process.stdout.write(process.cwd())'], directory),
      ).resolves.toBe(await realpath(directory));
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('rejects when the command exits unsuccessfully', async () => {
    await expect(commandOutput(process.execPath, ['-e', 'process.exit(19)'])).rejects.toMatchObject(
      { code: 19 },
    );
  });

  it('rejects when the executable cannot be started', async () => {
    await expect(commandOutput('dw-toolbox-command-that-does-not-exist', [])).rejects.toThrow();
  });
});
