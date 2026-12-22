import { describe, expect, it } from 'vitest';
import { runProcess } from '../../src/core/process.js';

describe('runProcess', () => {
  it('preserves a successful child exit code', async () => {
    await expect(
      runProcess(process.execPath, ['-e', 'process.exit(0)'], process.cwd()),
    ).resolves.toEqual({ code: 0 });
  });

  it('preserves a nonzero child exit code', async () => {
    await expect(
      runProcess(process.execPath, ['-e', 'process.exit(23)'], process.cwd()),
    ).resolves.toEqual({ code: 23 });
  });

  it('rejects when the executable cannot be started', async () => {
    await expect(
      runProcess('dw-toolbox-command-that-does-not-exist', [], process.cwd()),
    ).rejects.toThrow();
  });

  it('writes optional input to child stdin and closes the stream', async () => {
    await expect(
      runProcess(
        process.execPath,
        [
          '-e',
          'let value = ""; process.stdin.setEncoding("utf8"); process.stdin.on("data", chunk => value += chunk); process.stdin.on("end", () => process.exit(value === "health-script" ? 0 : 1));',
        ],
        process.cwd(),
        'health-script',
      ),
    ).resolves.toEqual({ code: 0 });
  });
});
