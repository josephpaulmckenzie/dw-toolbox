import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, mkdir, writeFile, chmod, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  awsBackupInventory,
  awsDynamoBackup,
  awsLambda,
  awsRecoveryInventory,
} from '../../src/commands/aws.js';

describe('AWS backup inventory failure handling', { timeout: 30_000 }, () => {
  const originalPath = process.env.PATH;
  let temp: string | undefined;

  afterEach(async () => {
    if (originalPath === undefined) delete process.env.PATH;
    else process.env.PATH = originalPath;
    if (temp) await rm(temp, { recursive: true, force: true });
    temp = undefined;
    vi.restoreAllMocks();
  });

  async function installAwsStub(script: string): Promise<void> {
    temp = await mkdtemp(path.join(tmpdir(), 'cv-aws-inventory-'));
    const bin = path.join(temp, 'bin');
    await mkdir(bin);
    const executable = path.join(bin, 'aws');
    await writeFile(executable, '#!/bin/sh\n' + script + '\n');
    await chmod(executable, 0o755);
    process.env.PATH = bin + path.delimiter + (originalPath ?? '');
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  }

  it('returns a failing AWS command exit code instead of reporting success', async () => {
    await installAwsStub(`if [ "$1 $2" = "s3api list-buckets" ]; then
  printf 'bucket-one\\n'
  exit 0
fi
if [ "$1 $2" = "s3api get-bucket-versioning" ]; then
  exit 17
fi
exit 0`);

    await expect(awsBackupInventory('us-east-2')).resolves.toBe(17);
  });

  it('does not suppress access failures while listing AWS Backup vaults', async () => {
    await installAwsStub(`if [ "$1 $2" = "sts get-caller-identity" ]; then exit 0; fi
if [ "$1 $2" = "dynamodb list-tables" ]; then printf 'None\\n'; exit 0; fi
if [ "$1 $2" = "backup list-backup-vaults" ]; then
  printf 'AccessDeniedException: denied\\n' >&2
  exit 254
fi
exit 0`);

    await expect(awsRecoveryInventory('us-east-2')).rejects.toThrow(/AccessDeniedException/);
  });

  it('treats a bucket without lifecycle configuration as a valid inventory result', async () => {
    await installAwsStub(`if [ "$1 $2" = "s3api list-buckets" ]; then
  printf 'bucket-one\\n'
  exit 0
fi
if [ "$1 $2" = "s3api get-bucket-lifecycle-configuration" ]; then
  printf 'An error occurred (NoSuchLifecycleConfiguration): no lifecycle rules\\n' >&2
  exit 255
fi
if [ "$1 $2" = "dynamodb list-tables" ]; then
  printf 'None\\n'
  exit 0
fi
exit 0`);

    await expect(awsBackupInventory('us-east-2')).resolves.toBe(0);
  });

  it('does not create a DynamoDB backup without an interactive terminal', async () => {
    await installAwsStub(`if [ "$1 $2" = "sts get-caller-identity" ]; then printf '123456789012\\n'; exit 0; fi
if [ "$1 $2" = "dynamodb describe-table" ]; then printf 'arn:aws:dynamodb:us-east-2:123456789012:table/example\\n'; exit 0; fi
if [ "$1 $2" = "dynamodb create-backup" ]; then
  printf 'unexpected create-backup\\n' >&2
  exit 91
fi
exit 0`);
    const descriptor = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY');
    Object.defineProperty(process.stdin, 'isTTY', { configurable: true, value: false });
    try {
      await expect(awsDynamoBackup('example', 'us-east-2')).resolves.toBe(0);
    } finally {
      if (descriptor) Object.defineProperty(process.stdin, 'isTTY', descriptor);
      else Reflect.deleteProperty(process.stdin, 'isTTY');
    }
  });

  it('keeps Lambda configuration success when optional log-stream access is denied', async () => {
    await installAwsStub(
      `if [ "$1 $2" = "lambda get-function-configuration" ]; then printf '{}'; exit 0; fi
if [ "$1 $2" = "logs describe-log-streams" ]; then
  printf 'AccessDeniedException: logs unavailable\\n' >&2
  exit 254
fi
exit 0`,
    );
    await expect(awsLambda('example-function', 'us-east-2')).resolves.toBe(0);
  });
});
