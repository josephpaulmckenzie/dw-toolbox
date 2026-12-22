import { describe, expect, it } from 'vitest';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { validateTarArchive } from '../src/commands/backup.js';

async function fixture(
  kind:
    | 'valid'
    | 'traversal'
    | 'absolute'
    | 'windows-drive'
    | 'backslash-traversal'
    | 'symlink'
    | 'hardlink'
    | 'fifo'
    | 'root',
): Promise<{ dir: string; archive: string }> {
  const dir = await mkdtemp(path.join(tmpdir(), 'cv-archive-test-'));
  const archive = path.join(dir, 'fixture.tar.gz');
  const script = `import io,sys,tarfile
kind,out=sys.argv[1:]
with tarfile.open(out,"w:gz") as tf:
 m=tarfile.TarInfo("safe/file.txt" if kind=="valid" else ("." if kind=="root" else "entry"))
 if kind=="traversal": m.name="../outside"
 elif kind=="absolute": m.name="/tmp/outside"
 elif kind=="windows-drive": m.name="C:/outside"
 elif kind=="backslash-traversal": m.name=r"..\\outside"
 elif kind=="symlink": m.type=tarfile.SYMTYPE; m.linkname="../../outside"
 elif kind=="hardlink": m.type=tarfile.LNKTYPE; m.linkname="../../outside"
 elif kind=="fifo": m.type=tarfile.FIFOTYPE
 elif kind=="root": m.type=tarfile.DIRTYPE
 elif kind=="valid":
  b=b"fixture"; m.size=len(b); tf.addfile(m,io.BytesIO(b)); raise SystemExit(0)
 else: raise SystemExit(2)
 tf.addfile(m)
`;
  execFileSync('python3', ['-c', script, kind, archive]);
  return { dir, archive };
}
describe('validateTarArchive', { timeout: 30_000 }, () => {
  it('accepts a regular archive', async () => {
    const f = await fixture('valid');
    try {
      expect(await validateTarArchive(f.archive)).toBe(0);
    } finally {
      await rm(f.dir, { recursive: true, force: true });
    }
  });
  for (const kind of [
    'traversal',
    'absolute',
    'windows-drive',
    'backslash-traversal',
    'symlink',
    'hardlink',
    'fifo',
    'root',
  ] as const) {
    it(`rejects ${kind} entries`, async () => {
      const f = await fixture(kind);
      try {
        expect(await validateTarArchive(f.archive)).not.toBe(0);
      } finally {
        await rm(f.dir, { recursive: true, force: true });
      }
    });
  }
  it('rejects a corrupt archive', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'cv-archive-test-'));
    const archive = path.join(dir, 'broken.tar.gz');
    try {
      await writeFile(archive, 'not a tar');
      expect(await validateTarArchive(archive)).not.toBe(0);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
