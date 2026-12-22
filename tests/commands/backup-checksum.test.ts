import { describe, expect, it } from 'vitest';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { verifyChecksumSidecar } from '../../src/commands/backup.js';

async function fixture(): Promise<{ dir: string; archive: string; digest: string }> {
  const dir = await mkdtemp(path.join(tmpdir(), 'cv-checksum-test-'));
  const archive = path.join(dir, 'backup.tar.gz');
  const bytes = Buffer.from('backup fixture');
  const digest = createHash('sha256').update(bytes).digest('hex');
  await writeFile(archive, bytes);
  return { dir, archive, digest };
}

describe('verifyChecksumSidecar', () => {
  it('accepts a correctly named, matching SHA-256 sidecar', async () => {
    const f = await fixture();
    try {
      await writeFile(f.archive + '.sha256', `${f.digest}  backup.tar.gz\n`);
      await expect(verifyChecksumSidecar(f.archive)).resolves.toBeUndefined();
    } finally {
      await rm(f.dir, { recursive: true, force: true });
    }
  });

  it('rejects a sidecar naming a different archive', async () => {
    const f = await fixture();
    try {
      await writeFile(f.archive + '.sha256', `${f.digest}  another.tar.gz\n`);
      await expect(verifyChecksumSidecar(f.archive)).rejects.toThrow('Invalid SHA-256 sidecar');
    } finally {
      await rm(f.dir, { recursive: true, force: true });
    }
  });

  it('rejects malformed digests', async () => {
    const f = await fixture();
    try {
      await writeFile(f.archive + '.sha256', `not-a-digest  backup.tar.gz\n`);
      await expect(verifyChecksumSidecar(f.archive)).rejects.toThrow('Invalid SHA-256 sidecar');
    } finally {
      await rm(f.dir, { recursive: true, force: true });
    }
  });

  it('rejects a digest that does not match the archive', async () => {
    const f = await fixture();
    try {
      await writeFile(f.archive + '.sha256', `${'0'.repeat(64)}  backup.tar.gz\n`);
      await expect(verifyChecksumSidecar(f.archive)).rejects.toThrow('Checksum mismatch');
    } finally {
      await rm(f.dir, { recursive: true, force: true });
    }
  });
});
