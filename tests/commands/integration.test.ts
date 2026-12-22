import { describe, expect, it } from 'vitest';
import { validateAwsApiUrl, validateCostDays } from '../../src/commands/aws.js';
describe('AWS argument validation', () => {
  it('accepts HTTPS URLs', () => {
    expect(validateAwsApiUrl('https://example.com/health').hostname).toBe('example.com');
  });
  for (const value of [
    'http://example.com',
    'ftp://example.com',
    '//example.com',
    'https:example.com',
    'https://user:pass@example.com',
    'not a URL',
  ]) {
    it('rejects unsafe URL ' + value, () =>
      expect(() => validateAwsApiUrl(value)).toThrow(/HTTPS/),
    );
  }
  it('accepts supported Cost Explorer windows', () => {
    expect(validateCostDays('1')).toBe(1);
    expect(validateCostDays('90')).toBe(90);
  });
  for (const value of ['0', '91', 'abc', '-1', '1.5', '']) {
    it('rejects invalid Cost Explorer range ' + JSON.stringify(value), () =>
      expect(() => validateCostDays(value)).toThrow(),
    );
  }
});
