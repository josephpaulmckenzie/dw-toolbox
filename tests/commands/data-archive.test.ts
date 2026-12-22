import { describe, expect, it } from 'vitest';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { dataRestoreDrill, dataVerify } from '../../src/commands/backup.js';

async function encryptedFixture(extension: 'age' | 'gpg' = 'age'): Promise<{
  root: string;
  archive: string;
  payload: string;
  restore: string;
  bin: string;
}> {
  const root = await mkdtemp(path.join(tmpdir(), 'cv-data-archive-'));
  const archive = path.join(root, 'fixture.' + extension);
  const payload = path.join(root, 'payload.tar.gz');
  const restore = path.join(root, 'restore');
  const bin = path.join(root, 'bin');
  await mkdir(bin);
  await mkdir(restore);
  const fixtureDir = path.join(root, 'payload');
  await mkdir(path.join(fixtureDir, 'nested'), { recursive: true });
  await writeFile(path.join(fixtureDir, 'nested', 'data.txt'), 'restore fixture');
  execFileSync('tar', ['-czf', payload, '-C', root, 'payload']);
  await writeFile(archive, 'encrypted-fixture');
  const decryptor = path.join(bin, extension);
  const outputArgument = extension === 'age' ? '$3' : '$4';
  await writeFile(decryptor, '#!/bin/sh\ncp "$CV_TEST_PAYLOAD" "' + outputArgument + '"\n');
  await chmod(decryptor, 0o700);
  return { root, archive, payload, restore, bin };
}

describe('encrypted data archive workflows', { timeout: 30_000 }, () => {
  it('verifies decryption and tar readability with a controlled age fixture', async () => {
    const f = await encryptedFixture();
    const oldPath = process.env.PATH;
    const oldPayload = process.env.CV_TEST_PAYLOAD;
    try {
      process.env.PATH = f.bin + path.delimiter + (oldPath ?? '');
      process.env.CV_TEST_PAYLOAD = f.payload;
      await expect(dataVerify(f.archive)).resolves.toBe(0);
    } finally {
      if (oldPath === undefined) delete process.env.PATH;
      else process.env.PATH = oldPath;
      if (oldPayload === undefined) delete process.env.CV_TEST_PAYLOAD;
      else process.env.CV_TEST_PAYLOAD = oldPayload;
      await rm(f.root, { recursive: true, force: true });
    }
  });

  it('verifies and restores GPG archives through the GPG argument path', async () => {
    const f = await encryptedFixture('gpg');
    const oldPath = process.env.PATH;
    const oldPayload = process.env.CV_TEST_PAYLOAD;
    const oldRestore = process.env.CV_RESTORE_DRILL_DIR;
    try {
      process.env.PATH = f.bin + path.delimiter + (oldPath ?? '');
      process.env.CV_TEST_PAYLOAD = f.payload;
      process.env.CV_RESTORE_DRILL_DIR = f.restore;
      await expect(dataVerify(f.archive)).resolves.toBe(0);
      await expect(dataRestoreDrill(f.archive)).resolves.toBe(0);
      const entries = await (await import('node:fs/promises')).readdir(f.restore);
      await expect(
        readFile(path.join(f.restore, entries[0]!, 'payload/nested/data.txt'), 'utf8'),
      ).resolves.toBe('restore fixture');
    } finally {
      if (oldPath === undefined) delete process.env.PATH;
      else process.env.PATH = oldPath;
      if (oldPayload === undefined) delete process.env.CV_TEST_PAYLOAD;
      else process.env.CV_TEST_PAYLOAD = oldPayload;
      if (oldRestore === undefined) delete process.env.CV_RESTORE_DRILL_DIR;
      else process.env.CV_RESTORE_DRILL_DIR = oldRestore;
      await rm(f.root, { recursive: true, force: true });
    }
  });

  it('reports a missing decryption tool before starting a subprocess', async () => {
    const f = await encryptedFixture();
    const oldPath = process.env.PATH;
    try {
      process.env.PATH = f.restore;
      await expect(dataVerify(f.archive)).rejects.toThrow('age is required to test decryption.');
      await expect(dataRestoreDrill(f.archive)).rejects.toThrow('age is required.');
    } finally {
      if (oldPath === undefined) delete process.env.PATH;
      else process.env.PATH = oldPath;
      await rm(f.root, { recursive: true, force: true });
    }
  });

  it('rejects an incorrect checksum before attempting decryption', async () => {
    const f = await encryptedFixture();
    const oldPath = process.env.PATH;
    const oldPayload = process.env.CV_TEST_PAYLOAD;
    try {
      await writeFile(f.archive + '.sha256', '0'.repeat(64) + '  fixture.age\n');
      process.env.PATH = f.bin + path.delimiter + (oldPath ?? '');
      process.env.CV_TEST_PAYLOAD = f.payload;
      await expect(dataVerify(f.archive)).rejects.toThrow('Checksum mismatch.');
    } finally {
      if (oldPath === undefined) delete process.env.PATH;
      else process.env.PATH = oldPath;
      if (oldPayload === undefined) delete process.env.CV_TEST_PAYLOAD;
      else process.env.CV_TEST_PAYLOAD = oldPayload;
      await rm(f.root, { recursive: true, force: true });
    }
  });

  it('restores only into a new isolated directory and preserves nested content', async () => {
    const f = await encryptedFixture();
    const oldPath = process.env.PATH;
    const oldPayload = process.env.CV_TEST_PAYLOAD;
    const oldRestore = process.env.CV_RESTORE_DRILL_DIR;
    try {
      process.env.PATH = f.bin + path.delimiter + (oldPath ?? '');
      process.env.CV_TEST_PAYLOAD = f.payload;
      process.env.CV_RESTORE_DRILL_DIR = f.restore;
      await expect(dataRestoreDrill(f.archive)).resolves.toBe(0);
      const entries = await (await import('node:fs/promises')).readdir(f.restore);
      expect(entries).toHaveLength(1);
      await expect(
        readFile(path.join(f.restore, entries[0]!, 'payload/nested/data.txt'), 'utf8'),
      ).resolves.toBe('restore fixture');
    } finally {
      if (oldPath === undefined) delete process.env.PATH;
      else process.env.PATH = oldPath;
      if (oldPayload === undefined) delete process.env.CV_TEST_PAYLOAD;
      else process.env.CV_TEST_PAYLOAD = oldPayload;
      if (oldRestore === undefined) delete process.env.CV_RESTORE_DRILL_DIR;
      else process.env.CV_RESTORE_DRILL_DIR = oldRestore;
      await rm(f.root, { recursive: true, force: true });
    }
  });
});
