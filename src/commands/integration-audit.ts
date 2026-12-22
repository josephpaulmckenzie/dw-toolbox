/**
 * Consolidated environment audit. Optional infrastructure checks are observational and must not start services or mutate cloud resources.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { commandOutput } from '../core/command.js';
import { findExecutable } from '../core/executable.js';
import { runProcess } from '../core/process.js';
import { dataRestoreDrill } from './backup.js';
import { mcpCommand } from './special.js';

type Status = 'passed' | 'failed' | 'skipped';

/** One audit operation with outcome, duration, and optional diagnostic detail. */
interface Stage {
  name: string;
  status: Status;
  durationMs: number;
  detail?: string;
}

/** Parsed infrastructure requirements and optional restore-drill input. */
interface Options {
  requireAws: boolean;
  requireDocker: boolean;
  restoreArchive?: string;
}

/** Parse strict audit flags without running checks; reject unknown options and missing values. */
export function parseIntegrationAuditArgs(args: readonly string[]): Options {
  const options: Options = {
    requireAws: false,
    requireDocker: false,
  };

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;

    switch (arg) {
      case '--require-aws':
        options.requireAws = true;
        break;
      case '--require-docker':
        options.requireDocker = true;
        break;
      case '--restore-archive': {
        const archive = args[index + 1];
        if (!archive || archive.startsWith('--')) {
          throw new Error('--restore-archive requires an archive path.');
        }
        options.restoreArchive = archive;
        index += 1;
        break;
      }
      case '--help':
      case '-h':
        break;
      default:
        throw new Error('Unknown integration-audit option: ' + arg);
    }
  }

  if ((args.includes('--help') || args.includes('-h')) && args.length !== 1) {
    throw new Error('--help cannot be combined with other options.');
  }

  return options;
}

/** Runs local verification and read-only integration checks, then writes a private report. */
export async function integrationAuditCommand(args: readonly string[]): Promise<number> {
  const options = parseIntegrationAuditArgs(args);

  if (args.includes('--help') || args.includes('-h')) {
    const help = [
      'Usage: dw integration-audit [--require-docker] [--require-aws] [--restore-archive FILE]',
      'Runs local checks, read-only MCP/Docker/AWS diagnostics, and an optional isolated',
      'encrypted-backup restore drill.',
      'No services are started/stopped; no cloud resources, Git state, or deployments are changed.',
      '',
    ];
    process.stdout.write(help.join('\n'));
    return 0;
  }

  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
  const stages: Stage[] = [];

  const execute = async (name: string, task: () => Promise<number>): Promise<number> => {
    const startedAt = Date.now();

    try {
      const code = await task();
      const status: Status = code === 0 ? 'passed' : 'failed';

      stages.push({
        name,
        status,
        durationMs: Date.now() - startedAt,
      });
      process.stdout.write('[' + status.toUpperCase() + '] ' + name + ' (exit ' + code + ')\n');
      return code;
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);

      stages.push({
        name,
        status: 'failed',
        durationMs: Date.now() - startedAt,
        detail,
      });
      process.stderr.write('[FAIL] ' + name + ': ' + detail + '\n');
      return 1;
    }
  };

  const skip = (name: string, detail: string): void => {
    stages.push({
      name,
      status: 'skipped',
      durationMs: 0,
      detail,
    });
    process.stdout.write('[SKIP] ' + name + ': ' + detail + '\n');
  };

  process.stdout.write('DW Toolbox integration audit\nRepository: ' + root + '\n\n');

  await execute('Full local check', async () => {
    const result = await runProcess('npm', ['run', 'check'], root);
    return result.code;
  });

  await execute('Git whitespace validation', async () => {
    const result = await runProcess('git', ['diff', '--check'], root);
    return result.code;
  });

  await execute('MCP lifecycle status (read-only)', async () => mcpCommand(['status']));

  const tunnelClient = await findExecutable('tunnel-client');
  if (tunnelClient) {
    await execute('MCP tunnel health and control-plane poll', async () => {
      await commandOutput(
        tunnelClient,
        [
          'health',
          '--port',
          process.env.CV_MCP_HEALTH_PORT || '8080',
          '--require-control-plane-poll',
          '--json',
        ],
        { cwd: root, timeoutMs: 15000 },
      );
      return 0;
    });
  } else {
    skip(
      'MCP tunnel health and control-plane poll',
      'tunnel-client is unavailable; restore it to PATH or set up the tunnel client before relying on remote MCP access.',
    );
  }

  const colima = await findExecutable('colima');
  const docker = await findExecutable('docker');

  if (!colima || !docker) {
    let detail = 'Docker or Colima is unavailable.';
    if (!colima && !docker) detail = 'Colima and Docker are unavailable.';
    else if (!colima) detail = 'Colima is unavailable.';
    else if (!docker) detail = 'Docker is unavailable.';

    if (options.requireDocker) {
      stages.push({
        name: 'Docker/Colima',
        status: 'failed',
        durationMs: 0,
        detail,
      });
    } else {
      skip('Docker/Colima', detail);
    }
  } else {
    const colimaCode = await execute('Colima status', async () => {
      const result = await runProcess('colima', ['status'], root);
      return result.code;
    });

    if (colimaCode === 0) {
      await execute('Docker engine (Colima context)', async () => {
        const result = await runProcess('docker', ['--context', 'colima', 'info'], root);
        return result.code;
      });
    } else if (options.requireDocker) {
      stages.push({
        name: 'Docker engine',
        status: 'failed',
        durationMs: 0,
        detail: 'Colima is not running.',
      });
    } else {
      skip('Docker engine', 'Colima is stopped; audit did not start it.');
    }
  }

  const aws = await findExecutable('aws');

  if (!aws) {
    if (options.requireAws) {
      stages.push({
        name: 'AWS identity',
        status: 'failed',
        durationMs: 0,
        detail: 'AWS CLI unavailable.',
      });
    } else {
      skip('AWS identity', 'AWS CLI unavailable.');
    }
  } else {
    const startedAt = Date.now();

    try {
      await commandOutput(
        'aws',
        ['sts', 'get-caller-identity', '--query', 'Arn', '--output', 'text'],
        {
          cwd: root,
          timeoutMs: 15000,
        },
      );

      stages.push({
        name: 'AWS identity (read-only)',
        status: 'passed',
        durationMs: Date.now() - startedAt,
        detail: 'Identity verified; ARN omitted.',
      });
      process.stdout.write('[PASS] AWS identity (read-only); ARN omitted.\n');
    } catch (error) {
      let detail = 'Credentials or permissions unavailable.';
      if (options.requireAws) {
        detail = error instanceof Error ? error.message : String(error);
      }

      stages.push({
        name: 'AWS identity',
        status: options.requireAws ? 'failed' : 'skipped',
        durationMs: Date.now() - startedAt,
        detail,
      });
      process.stdout.write(
        (options.requireAws ? '[FAIL]' : '[SKIP]') +
          ' AWS identity: credentials or permissions unavailable.\n',
      );
    }
  }

  if (options.restoreArchive) {
    await execute('Encrypted backup restore drill (isolated)', async () => {
      return dataRestoreDrill(path.resolve(options.restoreArchive!));
    });
  }

  const reportDirectory =
    process.env.CV_REPORT_DIR || path.join(os.homedir(), 'Library/Logs/cv-toolkit');

  await mkdir(reportDirectory, {
    recursive: true,
    mode: 0o700,
  });

  const timestamp = new Date()
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}Z$/, 'Z');
  const reportPath = path.join(reportDirectory, 'integration-audit-' + timestamp + '.json');
  const failed = stages.filter((stage) => stage.status === 'failed').length;

  const report = {
    schema_version: 1,
    generated_at: new Date().toISOString(),
    repository: root,
    platform: os.platform() + ' ' + os.release(),
    node: process.version,
    summary: {
      passed: stages.filter((stage) => stage.status === 'passed').length,
      failed,
      skipped: stages.filter((stage) => stage.status === 'skipped').length,
      result: failed > 0 ? 'failed' : 'passed',
    },
    stages,
    safety: {
      cloud_mutations: false,
      deployments: false,
      git_mutations: false,
      mcp_process_changes: false,
    },
  };

  await writeFile(reportPath, JSON.stringify(report, null, 2) + '\n', {
    mode: 0o600,
    flag: 'wx',
  });

  process.stdout.write(
    [
      '',
      'Audit: ' +
        report.summary.passed +
        ' passed, ' +
        failed +
        ' failed, ' +
        report.summary.skipped +
        ' skipped.',
      'Report: ' + reportPath,
      '',
    ].join('\n'),
  );

  return failed > 0 ? 1 : 0;
}
