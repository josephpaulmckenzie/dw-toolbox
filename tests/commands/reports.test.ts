import { describe, expect, it, vi } from 'vitest';
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { recoveryPlan } from '../../src/commands/special.js';

describe('recovery report safety and completeness', () => {
  it('reports local candidate directory sizes without reading their contents and writes privately', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'cv-recovery-report-'));
    const reports = path.join(root, 'reports');
    const bin = path.join(root, 'bin');
    const data = path.join(root, 'project', 'data');
    const oldReportDir = process.env.CV_REPORT_DIR;
    const oldPath = process.env.PATH;
    const spy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    try {
      await mkdir(reports, { recursive: true });
      await mkdir(bin);
      await mkdir(data, { recursive: true });
      await writeFile(path.join(data, 'fixture.txt'), 'not inspected by the report');
      const aws = path.join(bin, 'aws');
      await writeFile(aws, '#!/bin/sh\nprintf \'%s\\n\' \'{"Account":"fixture"}\'\n');
      await chmod(aws, 0o700);
      process.env.CV_REPORT_DIR = reports;
      process.env.PATH = bin + path.delimiter + (oldPath ?? '');
      await expect(recoveryPlan(path.join(root, 'project'))).resolves.toBe(0);
      const output = spy.mock.calls.map((call) => String(call[0])).join('');
      const reportPath = output.match(/Recovery readiness report saved: (.+)\n/)?.[1];
      expect(reportPath).toBeDefined();
      const report = await readFile(reportPath!, 'utf8');
      expect(report).toMatch(/\d+(?:\.\d+)?[KMGTP]?\s+data/);
      expect(report).toContain('"Account":"fixture"');
      expect(report).not.toContain('not inspected by the report');
      expect((await stat(reportPath!)).mode & 0o777).toBe(0o600);
      expect(await readdir(reports)).toHaveLength(1);
    } finally {
      spy.mockRestore();
      if (oldReportDir === undefined) delete process.env.CV_REPORT_DIR;
      else process.env.CV_REPORT_DIR = oldReportDir;
      if (oldPath === undefined) delete process.env.PATH;
      else process.env.PATH = oldPath;
      await rm(root, { recursive: true, force: true });
    }
  });
});
