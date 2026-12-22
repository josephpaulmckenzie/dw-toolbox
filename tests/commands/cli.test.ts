import { readFile } from 'node:fs/promises';

import { describe, expect, it } from 'vitest';

const commands = [
  'status',
  'snapshot',
  'doctor',
  'test',
  'preflight',
  'release-check',
  'sync',
  'verify',
  'deploy',
  'aws-whoami',
  'aws-audit',
  'aws-stack',
  'aws-lambda',
  'aws-api',
  'aws-iam',
  'aws-cost',
  'aws-backup-inventory',
  'aws-changeset',
  'aws-recovery-inventory',
  'aws-dynamodb-backup',
  'disk',
  'large-files',
  'network',
  'docker',
  'novnc',
  'mcp',
  'mac-backup',
  'mac-startup',
  'pi-health',
  'git-check',
  'git-recovery',
  'backup',
  'backup-verify',
  'cleanup-preview',
  'cleanup-safe',
  'recovery-plan',
  'data-backup',
  'data-verify',
  'data-restore-drill',
  'vault-integrity',
  'config-check',
  'node-audit',
  'playwright',
  'report-json',
  'self-test',
  'integration-test',
  'hardening-test',
  'integration-audit',
  'dalek',
  'angel',
  'whisper',
  'tardis',
  'cyberman',
];

describe('legacy CLI command parity', () => {
  it('publishes only the dw executable so npm linking cannot replace legacy cv-bash', async () => {
    const packageJson = JSON.parse(
      await readFile(new URL('../../package.json', import.meta.url), 'utf8'),
    ) as { bin?: Record<string, string> };

    expect(packageJson.bin).toEqual({ dw: './dist/cli.js' });
  });

  it('registers all 47 legacy dispatcher names plus integration-audit, dalek, angel, whisper, tardis, and cyberman', async () => {
    const source = await readFile(new URL('../../src/cli.ts', import.meta.url), 'utf8');

    const routesMatch = source.match(/const routes:[\s\S]*?=\s*\{([\s\S]*?)\n\};/);

    expect(routesMatch, 'CLI routes object should exist').not.toBeNull();

    if (!routesMatch?.[1]) {
      throw new Error('CLI routes object could not be parsed');
    }

    const registeredCommands = [
      ...routesMatch[1].matchAll(/^\s*(?:'([^']+)'|"([^"]+)"|([A-Za-z_$][\w$]*))\s*:/gm),
    ].map((match) => match[1] ?? match[2] ?? match[3]);

    expect(registeredCommands).toHaveLength(52);
    expect(new Set(registeredCommands)).toEqual(
      new Set(commands.filter((command) => command !== 'sync')),
    );

    expect(source).toMatch(/command\s*===\s*['"]sync['"]/);
  });

  it('documents the complete command catalog and supports named help topics', async () => {
    const source = await readFile(new URL('../../src/cli.ts', import.meta.url), 'utf8');

    expect(source).toContain('const helpRows = [');
    expect(source).toContain("if (command === 'help')");
    expect(source).toContain('function printCommandHelp(name: string)');
    for (const name of [
      ...commands.filter((command) => command !== 'sync'),
      'sync',
      'integration-audit',
    ]) {
      expect(source, `help catalog should include ${name}`).toContain(`['${name}`);
    }
  });

  it('provides substantive named help instead of a generic placeholder', async () => {
    const source = await readFile(new URL('../../src/cli.ts', import.meta.url), 'utf8');

    expect(source).toContain('const detailedHelp:');
    expect(source).toContain("if (topic === 'verify') return verifyCommand(['--help'])");
    expect(source).toContain(
      "if (topic === 'integration-audit') return integrationAuditCommand(['--help'])",
    );
    expect(source).toContain(
      'PROJECT_PATH defaults to CV_PROJECT_DIR, then the current directory.',
    );
    expect(source).not.toContain('Run the command with --help for any command-specific options.');
    expect(source).not.toContain(
      'See the command implementation and error output for accepted positional arguments.',
    );
    expect(source).toContain(
      "if (!details) throw new Error('Missing detailed help for registered command: ' + name);",
    );
  });

  it('ships a complete reference covering every registered command', async () => {
    const reference = await readFile(
      new URL('../../docs/cli-reference.md', import.meta.url),
      'utf8',
    );

    for (const name of commands) {
      expect(reference, 'CLI reference should document ' + name).toContain('### ' + name);
    }
    expect(reference.match(/^### /gm)).toHaveLength(53);
    expect(reference).toContain('exact interactive confirmation');
    expect(reference).toContain('changes Git history and remote state');
  });

  it('preserves command-owned help parsers for structured commands', async () => {
    const source = await readFile(new URL('../../src/cli.ts', import.meta.url), 'utf8');

    const ownsHelpMatch = source.match(
      /const\s+ownsHelp\s*=\s*\[([\s\S]*?)\]\.includes\(\s*command,?\s*\)/,
    );

    expect(ownsHelpMatch, 'command-owned help list should exist').not.toBeNull();

    if (!ownsHelpMatch?.[1]) {
      throw new Error('Command-owned help list could not be parsed');
    }

    const ownedCommands = [...ownsHelpMatch[1].matchAll(/['"]([^'"]+)['"]/g)].map(
      (match) => match[1],
    );

    expect(ownedCommands).toEqual([
      'verify',
      'deploy',
      'novnc',
      'mcp',
      'integration-audit',
      'dalek',
      'angel',
      'whisper',
      'tardis',
      'cyberman',
    ]);

    expect(source).toMatch(
      /if\s*\(\s*!ownsHelp\s*&&\s*\(\s*args\.includes\(\s*['"]--help['"]\s*\)\s*\|\|\s*args\.includes\(\s*['"]-h['"]\s*\)\s*\)\s*\)/,
    );
  });

  it('resolves the self-test project root with platform-safe file URL conversion', async () => {
    const source = await readFile(
      new URL('../../src/commands/special.ts', import.meta.url),
      'utf8',
    );

    expect(source).toContain('path.dirname(fileURLToPath(import.meta.url))');
    expect(source).not.toContain('path.dirname(new URL(import.meta.url).pathname)');
  });

  it('documents delegated boundaries instead of claiming full parity', async () => {
    const inventory = await readFile(
      new URL('../../docs/migration-inventory.md', import.meta.url),
      'utf8',
    );

    expect(inventory).toContain('mcp');
    expect(inventory).toContain('deploy');
    expect(inventory).toContain('47 dispatched commands');
    expect(inventory).toContain('dalek');
    expect(inventory).toContain('angel');
    expect(inventory).toContain('whisper');
    expect(inventory).toContain('Full behavioral parity still requires');
  });
});
