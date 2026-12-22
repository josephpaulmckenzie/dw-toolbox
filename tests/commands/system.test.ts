import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { diskInfo, networkInfo } from '../../src/commands/system.js';

describe('disk info-loss parity restoration', () => {
  it('reports capacity, largest home entries, cache sizes, and the no-delete line', async () => {
    const home = await mkdtemp(path.join(tmpdir(), 'cv-disk-home-'));
    const originalHome = process.env.HOME;
    const chunks: string[] = [];
    const originalWrite = process.stdout.write.bind(process.stdout);
    try {
      await mkdir(path.join(home, 'big-dir'));
      await writeFile(path.join(home, 'big-dir', 'blob.bin'), Buffer.alloc(64 * 1024));
      await mkdir(path.join(home, '.npm'));
      process.env.HOME = home;
      process.stdout.write = ((chunk: string | Uint8Array) => {
        chunks.push(String(chunk));
        return true;
      }) as typeof process.stdout.write;
      await expect(diskInfo()).resolves.toBe(0);
    } finally {
      process.stdout.write = originalWrite;
      if (originalHome === undefined) delete process.env.HOME;
      else process.env.HOME = originalHome;
      await rm(home, { recursive: true, force: true });
    }
    const text = chunks.join('');
    expect(text).toContain('Filesystem capacity:');
    expect(text).toContain('Largest immediate directories under home (read-only):');
    expect(text).toContain('big-dir');
    expect(text).toContain('Common developer cache sizes:');
    expect(text).toContain('.npm');
    expect(text).toContain('No files were deleted.');
  });
});

describe('network diagnostic privacy and parity', { timeout: 30_000 }, () => {
  it('shows interface headers and IP addresses without MAC addresses or resolver internals', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'cv-network-privacy-'));
    const bin = path.join(root, 'bin');
    const oldPath = process.env.PATH;
    const spy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    try {
      await mkdir(bin);
      const commands: Record<string, string> = {
        ifconfig: `#!/bin/sh
printf '%s\n' 'en0: flags=8863' '  ether aa:bb:cc:dd:ee:ff' '  inet 192.0.2.10 netmask 0xffffff00' '  inet6 fd00::1'
`,
        scutil: `#!/bin/sh
printf '%s\n' 'nameserver[0] : 100.100.100.100' 'search domain : private-tailnet.ts.net'
`,
        ping: '#!/bin/sh\nexit 0\n',
      };
      for (const [name, contents] of Object.entries(commands)) {
        const executable = path.join(bin, name);
        await writeFile(executable, contents);
        await chmod(executable, 0o700);
      }
      process.env.PATH = bin + path.delimiter + (oldPath ?? '');
      await expect(networkInfo()).resolves.toBe(0);
      const output = spy.mock.calls.map((call) => String(call[0])).join('');
      expect(output).toContain('en0: flags=8863');
      expect(output).toContain('inet 192.0.2.10');
      expect(output).not.toContain('aa:bb:cc:dd:ee:ff');
      expect(output).not.toContain('inet6');
      expect(output).not.toContain('100.100.100.100');
      expect(output).not.toContain('private-tailnet.ts.net');
    } finally {
      spy.mockRestore();
      if (oldPath === undefined) delete process.env.PATH;
      else process.env.PATH = oldPath;
      await rm(root, { recursive: true, force: true });
    }
  }, 20_000);
});
