import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { findExecutable } from '../../src/core/executable.js';

describe('findExecutable', () => {
  let directory = '';

  afterEach(async () => {
    if (directory) await rm(directory, { recursive: true, force: true });
    directory = '';
  });

  it('returns the executable path when a command is available on PATH', async () => {
    directory = await mkdtemp(path.join(tmpdir(), 'cv-path-test-'));
    const executable = path.join(directory, 'fixture-tool');
    await writeFile(executable, '#!/bin/sh\nexit 0\n');
    await chmod(executable, 0o700);

    await expect(findExecutable('fixture-tool', directory)).resolves.toBe(executable);
  });

  it('skips non-executable files', async () => {
    directory = await mkdtemp(path.join(tmpdir(), 'cv-path-test-'));
    await writeFile(path.join(directory, 'fixture-tool'), 'not executable', { mode: 0o600 });

    await expect(findExecutable('fixture-tool', directory)).resolves.toBeUndefined();
  });

  it('returns undefined when the command is absent', async () => {
    directory = await mkdtemp(path.join(tmpdir(), 'cv-path-test-'));

    await expect(findExecutable('missing-tool', directory)).resolves.toBeUndefined();
  });

  it('does not search the current directory through an empty PATH entry', async () => {
    directory = await mkdtemp(path.join(tmpdir(), 'cv-path-test-'));
    const executable = path.join(directory, 'fixture-tool');
    await writeFile(executable, '#!/bin/sh\nexit 0\n');
    await chmod(executable, 0o700);

    await expect(findExecutable('fixture-tool', path.delimiter)).resolves.toBeUndefined();
  });

  it('rejects command names containing path separators', async () => {
    await expect(findExecutable('../fixture-tool', '/tmp')).resolves.toBeUndefined();
  });
});
