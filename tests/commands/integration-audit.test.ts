import { describe, expect, it } from 'vitest';

import { parseIntegrationAuditArgs } from '../../src/commands/integration-audit.js';

describe('integration audit argument parsing', () => {
  it('defaults to safe optional infrastructure checks', () => {
    expect(parseIntegrationAuditArgs([])).toEqual({
      requireAws: false,
      requireDocker: false,
    });
  });

  it('can require AWS and Docker checks', () => {
    expect(parseIntegrationAuditArgs(['--require-aws', '--require-docker'])).toEqual({
      requireAws: true,
      requireDocker: true,
    });
  });

  it('accepts an explicit encrypted backup for an isolated restore drill', () => {
    expect(parseIntegrationAuditArgs(['--restore-archive', '/tmp/test.age'])).toEqual({
      requireAws: false,
      requireDocker: false,
      restoreArchive: '/tmp/test.age',
    });
  });

  it('rejects a missing restore archive path', () => {
    expect(() => parseIntegrationAuditArgs(['--restore-archive'])).toThrow(
      /requires an archive path/,
    );
  });

  it('rejects unknown options', () => {
    expect(() => parseIntegrationAuditArgs(['--deploy'])).toThrow(
      /Unknown integration-audit option/,
    );
  });

  it('rejects combining help with execution options', () => {
    expect(() => parseIntegrationAuditArgs(['--help', '--require-aws'])).toThrow(
      /cannot be combined/,
    );
  });
});
