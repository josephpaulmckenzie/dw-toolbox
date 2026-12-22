import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, mkdir, writeFile, chmod, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { awsApi, validateAwsApiUrl } from '../../src/commands/aws.js';

describe('AWS API HTTPS redirect boundary', { timeout: 30_000 }, () => {
  const originalPath = process.env.PATH;
  let temp: string | undefined;

  afterEach(async () => {
    if (originalPath === undefined) delete process.env.PATH;
    else process.env.PATH = originalPath;
    if (temp) await rm(temp, { recursive: true, force: true });
    temp = undefined;
    vi.restoreAllMocks();
  });

  it('rejects non-HTTPS URLs and embedded credentials', () => {
    expect(() => validateAwsApiUrl('http://example.com')).toThrow(/HTTPS/);
    expect(() => validateAwsApiUrl('https://user:secret@example.com')).toThrow(/credentials/);
  });

  it('restricts curl redirects to HTTPS protocols', async () => {
    temp = await mkdtemp(path.join(tmpdir(), 'cv-aws-api-'));
    const bin = path.join(temp, 'bin');
    const log = path.join(temp, 'args.log');
    await mkdir(bin);
    const curl = path.join(bin, 'curl');
    await writeFile(curl, "#!/bin/sh\nprintf '%s\\n' \"$@\" > '" + log + "'\nexit 0\n");
    await chmod(curl, 0o755);
    process.env.PATH = bin + path.delimiter + (originalPath ?? '');

    await expect(awsApi('https://example.com/api')).resolves.toBe(0);
    const args = await readFile(log, 'utf8');
    expect(args).toContain('--location');
    expect(args).toContain('--proto-redir');
    expect(args).toContain('=https');
  }, 20_000);
});
