import { execFile, execFileSync } from 'node:child_process';
import { readFile, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { beforeAll, describe, expect, it } from 'vitest';

const commands = [
  'git status',
  'project snapshot',
  'doctor',
  'sonic',
  'master',
  'companion',
  'update',
  'release',
  'completion',
  'project test',
  'project preflight',
  'git release-check',
  'git sync',
  'project verify',
  'deploy',
  'aws whoami',
  'aws audit',
  'aws stack',
  'aws lambda',
  'aws api',
  'aws iam',
  'aws cost',
  'aws backup-inventory',
  'aws changeset',
  'aws recovery-inventory',
  'aws dynamodb-backup',
  'mac disk',
  'mac large-files',
  'mac network',
  'docker',
  'novnc',
  'mcp',
  'mac backup',
  'mac startup',
  'pi-health',
  'git check',
  'git recovery',
  'backup source',
  'backup verify',
  'cleanup preview',
  'cleanup safe',
  'backup recovery-plan',
  'data backup',
  'data verify',
  'data restore-drill',
  'vault-integrity',
  'project config-check',
  'node audit',
  'playwright',
  'project report',
  'test self',
  'test integration',
  'test hardening',
  'integration-audit',
  'dalek',
  'angel',
  'whisper',
  'tardis',
  'cyberman',
  'lan',
];

/** Old one-word names: permanent aliases, checked but not counted. */
const aliases: Readonly<Record<string, string>> = {
  status: 'git status',
  'git-check': 'git check',
  'git-recovery': 'git recovery',
  sync: 'git sync',
  'release-check': 'git release-check',
  snapshot: 'project snapshot',
  test: 'project test',
  preflight: 'project preflight',
  verify: 'project verify',
  'config-check': 'project config-check',
  'report-json': 'project report',
  'self-test': 'test self',
  'integration-test': 'test integration',
  'hardening-test': 'test hardening',
  backup: 'backup source',
  'backup-verify': 'backup verify',
  'recovery-plan': 'backup recovery-plan',
  'data-backup': 'data backup',
  'data-verify': 'data verify',
  'data-restore-drill': 'data restore-drill',
  'cleanup-preview': 'cleanup preview',
  'cleanup-safe': 'cleanup safe',
  disk: 'mac disk',
  'large-files': 'mac large-files',
  network: 'mac network',
  'mac-backup': 'mac backup',
  'mac-startup': 'mac startup',
  'node-audit': 'node audit',
  'aws-whoami': 'aws whoami',
  'aws-audit': 'aws audit',
  'aws-stack': 'aws stack',
  'aws-lambda': 'aws lambda',
  'aws-api': 'aws api',
  'aws-iam': 'aws iam',
  'aws-cost': 'aws cost',
  'aws-backup-inventory': 'aws backup-inventory',
  'aws-changeset': 'aws changeset',
  'aws-recovery-inventory': 'aws recovery-inventory',
  'aws-dynamodb-backup': 'aws dynamodb-backup',
};

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const cliPath = path.join(repoRoot, 'dist', 'cli.js');

interface CliResult {
  code: number;
  stdout: string;
  stderr: string;
}

/** Run the built CLI exactly as a user would; CV_PROJECT_DIR is cleared. */
function runCli(argv: string[], cwd: string = repoRoot): Promise<CliResult> {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    NODE_COMPILE_CACHE: path.join(os.tmpdir(), 'dw-cli-test-cache'),
  };
  delete env.CV_PROJECT_DIR;
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      [cliPath, ...argv],
      { cwd, env, timeout: 30_000 },
      (error, stdout, stderr) => {
        const code =
          error && typeof (error as { code?: unknown }).code === 'number'
            ? ((error as { code: number }).code as number)
            : error
              ? 1
              : 0;
        resolve({ code, stdout, stderr });
      },
    );
  });
}

describe('legacy CLI command parity', () => {
  beforeAll(async () => {
    // Dispatch tests run the built CLI; build once so dist matches src
    // (skipped when dist is already newer than the dispatch sources).
    const distMtime = await stat(cliPath)
      .then((info) => info.mtimeMs)
      .catch(() => 0);
    const sourceMtimes = await Promise.all(
      [
        'src/cli.ts',
        'src/commands/special.ts',
        'src/commands/roster-aliases.ts',
        'src/commands/completion.ts',
        'src/commands/update.ts',
        'src/commands/release.ts',
        'src/commands/version.ts',
      ].map((file) => stat(path.join(repoRoot, file)).then((info) => info.mtimeMs)),
    );
    if (distMtime > Math.max(...sourceMtimes)) return;
    execFileSync(
      process.execPath,
      [path.join(repoRoot, 'node_modules', 'typescript', 'bin', 'tsc'), '-p', 'tsconfig.json'],
      { cwd: repoRoot, stdio: 'pipe' },
    );
  }, 60_000);

  it('publishes only the dw executable so npm linking cannot replace legacy cv-bash', async () => {
    const packageJson = JSON.parse(
      await readFile(new URL('../../package.json', import.meta.url), 'utf8'),
    ) as { bin?: Record<string, string> };

    expect(packageJson.bin).toEqual({ dw: './dist/cli.js' });
  });

  it('registers all 60 canonical leaf commands (git sync dispatched separately)', async () => {
    const source = await readFile(new URL('../../src/cli.ts', import.meta.url), 'utf8');

    const routesMatch = source.match(/const routes:[\s\S]*?=\s*\{([\s\S]*?)\n\};/);

    expect(routesMatch, 'CLI routes object should exist').not.toBeNull();

    if (!routesMatch?.[1]) {
      throw new Error('CLI routes object could not be parsed');
    }

    const registeredCommands = [
      ...routesMatch[1].matchAll(/^\s*(?:'([^']+)'|"([^"]+)"|([A-Za-z_$][\w$]*))\s*:/gm),
    ].map((match) => match[1] ?? match[2] ?? match[3]);

    expect(commands).toHaveLength(60);
    expect(registeredCommands).toHaveLength(59);
    expect(new Set(registeredCommands)).toEqual(
      new Set(commands.filter((command) => command !== 'git sync')),
    );

    expect(source).toMatch(/command\s*===\s*['"]git sync['"]/);
    // Every old one-word name is registered as an alias, not a route.
    for (const [oldName, canonical] of Object.entries(aliases)) {
      expect(source, `alias ${oldName} -> ${canonical}`).toMatch(
        new RegExp(`(?:'${oldName}'|${oldName})\\s*:\\s*'${canonical}'`),
      );
      expect(registeredCommands).not.toContain(oldName);
    }
  });

  it('documents the complete command catalog and supports named help topics', async () => {
    const source = await readFile(new URL('../../src/cli.ts', import.meta.url), 'utf8');

    expect(source).toContain('const helpRows = [');
    expect(source).toContain("if (command === 'help')");
    expect(source).toContain('function printCommandHelp(name: string)');
    for (const name of commands) {
      expect(source, `help catalog should include ${name}`).toContain(`['${name}`);
    }
  });

  it('groups roster commands by function in the help catalog', async () => {
    const source = await readFile(new URL('../../src/cli.ts', import.meta.url), 'utf8');
    const groups = source.slice(source.indexOf('const groups'), source.indexOf('const lines'));
    const section = (heading: string, next?: string): string => {
      const start = groups.indexOf(`'${heading}'`);
      expect(start, `help should have a ${heading} section`).toBeGreaterThanOrEqual(0);
      return groups.slice(start, next ? groups.indexOf(`'${next}'`, start) : undefined);
    };

    // No single roster section: each enemy lives with its functional peers.
    const mac = section('MAC & SYSTEM', 'BACKUP & RECOVERY');
    expect(mac).toContain("'tardis'");
    expect(mac).toContain("'cyberman'");
    // lan sits with tardis/cyberman in Mac & System (not roster, no portrait).
    expect(mac).toContain("'lan'");
    expect(mac.indexOf("'lan'")).toBeGreaterThan(mac.indexOf("'cyberman'"));
    const backup = section('BACKUP & RECOVERY', 'DIAGNOSTICS & TESTS');
    expect(backup).toContain("'angel'");
    expect(backup).toContain("'dalek'");
    const projectGit = section('PROJECT & GIT', 'AWS · INSPECTION & OPERATIONS');
    // Sonic sits immediately after the Doctor: he diagnoses, sonic acts.
    expect(projectGit.indexOf("'sonic'")).toBeGreaterThan(projectGit.indexOf("'doctor'"));
    expect(
      projectGit.slice(projectGit.indexOf("'doctor'"), projectGit.indexOf("'sonic'")),
    ).not.toContain("'project");
    // Master sits immediately after sonic: diagnoses, fixes, schedules.
    expect(projectGit.indexOf("'master'")).toBeGreaterThan(projectGit.indexOf("'sonic'"));
    expect(
      projectGit.slice(projectGit.indexOf("'sonic'"), projectGit.indexOf("'master'")),
    ).not.toContain("'project");
    // Companion sits immediately after master: diagnoses, fixes,
    // schedules, onboards (doctor/sonic/master/companion).
    expect(projectGit.indexOf("'companion'")).toBeGreaterThan(projectGit.indexOf("'master'"));
    expect(
      projectGit.slice(projectGit.indexOf("'master'"), projectGit.indexOf("'companion'")),
    ).not.toContain("'project");
    // Update sits immediately after companion: onboards, then self-updates.
    expect(projectGit.indexOf("'update'")).toBeGreaterThan(projectGit.indexOf("'companion'"));
    expect(
      projectGit.slice(projectGit.indexOf("'companion'"), projectGit.indexOf("'update'")),
    ).not.toContain("'project");
    // Release sits immediately after update: onboards, self-updates, releases.
    expect(projectGit.indexOf("'release'")).toBeGreaterThan(projectGit.indexOf("'update'"));
    expect(
      projectGit.slice(projectGit.indexOf("'update'"), projectGit.indexOf("'release'")),
    ).not.toContain("'project");
    for (const name of [
      'git status',
      'project snapshot',
      'project test',
      'project preflight',
      'git release-check',
      'git sync',
      'project verify',
      'git check',
      'git recovery',
      'project config-check',
    ]) {
      expect(projectGit, `${name} should stay in PROJECT & GIT`).toContain(`'${name}'`);
    }
    const diagnostics = section('DIAGNOSTICS & TESTS');
    expect(diagnostics).toContain("'whisper'");
    for (const name of ['project report', 'test self', 'test integration', 'test hardening']) {
      expect(diagnostics, `${name} should stay in DIAGNOSTICS & TESTS`).toContain(`'${name}'`);
    }
    for (const oldName of Object.keys(aliases)) {
      expect(
        projectGit + diagnostics,
        `old name ${oldName} should not be a group row`,
      ).not.toContain(`'${oldName}'`);
    }
    for (const name of ['dalek', 'angel', 'tardis', 'cyberman', 'lan']) {
      expect(diagnostics, `${name} should not be grouped under Diagnostics`).not.toContain(
        `'${name}'`,
      );
    }
  });

  it('provides substantive named help instead of a generic placeholder', async () => {
    const source = await readFile(new URL('../../src/cli.ts', import.meta.url), 'utf8');

    expect(source).toContain('const detailedHelp:');
    expect(source).toContain("if (topic === 'project verify') return verifyCommand(['--help'])");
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
    expect(reference.match(/^### /gm)).toHaveLength(60);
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
      'project verify',
      'deploy',
      'novnc',
      'mcp',
      'integration-audit',
      'dalek',
      'angel',
      'whisper',
      'tardis',
      'cyberman',
      'sonic',
      'master',
      'lan',
      'companion',
      'update',
      'release',
      'completion',
    ]);

    expect(source).toMatch(
      /if\s*\(\s*!ownsHelp\s*&&\s*\(\s*args\.includes\(\s*['"]--help['"]\s*\)\s*\|\|\s*args\.includes\(\s*['"]-h['"]\s*\)\s*\)\s*\)/,
    );
  });

  it('resolves the test self project root with platform-safe file URL conversion', async () => {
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

describe('Phase 1 namespace dispatch', () => {
  it('routes canonical and alias spellings to identical help for every rename', async () => {
    const renames = Object.entries(aliases).filter(
      ([oldName]) => oldName !== 'test' && oldName !== 'backup',
    );
    // Collisions ('test', 'backup') are covered separately below. Spawns run in
    // parallel so the suite stays fast on small machines.
    const results = [];
    for (let i = 0; i < renames.length; i += 4) {
      results.push(
        ...(await Promise.all(
          renames.slice(i, i + 4).map(async ([oldName, canonical]) => ({
            oldName,
            canonical,
            canonicalHelp: await runCli([...canonical.split(' '), '--help']),
            aliasHelp: await runCli([oldName, '--help']),
          })),
        )),
      );
    }
    for (const { oldName, canonical, canonicalHelp, aliasHelp } of results) {
      expect(canonicalHelp.code, `dw ${canonical} --help`).toBe(0);
      expect(aliasHelp.code, `dw ${oldName} --help`).toBe(0);
      expect(aliasHelp.stdout, `dw ${oldName} --help should match dw ${canonical} --help`).toBe(
        canonicalHelp.stdout,
      );
      expect(canonicalHelp.stdout).toContain(`Usage: dw ${canonical}`);
    }
  }, 60_000);

  it('resolves the dw test collision: path/nothing is project test, members are the family', async () => {
    // dw test --help: family help listing members, with the alias note.
    const familyHelp = await runCli(['test', '--help']);
    expect(familyHelp.code).toBe(0);
    expect(familyHelp.stdout).toContain('Usage: dw test COMMAND');
    for (const member of ['self', 'integration', 'hardening']) {
      expect(familyHelp.stdout).toContain(`dw test ${member}`);
    }
    expect(familyHelp.stdout).toContain('dw test [PATH] is the permanent alias');
    expect(familyHelp.stdout).toContain('dw project test');

    // dw project test --help: the project test help itself.
    const projectTestHelp = await runCli(['project', 'test', '--help']);
    expect(projectTestHelp.code).toBe(0);
    expect(projectTestHelp.stdout).toContain('Usage: dw project test [PROJECT_PATH]');

    // dw test <path> and dw project test <path> dispatch identically.
    const aliasPath = await runCli(['test', '/nonexistent-dw-namespace1']);
    const canonicalPath = await runCli(['project', 'test', '/nonexistent-dw-namespace1']);
    expect(aliasPath.code).toBe(canonicalPath.code);
    expect(aliasPath.stderr).toBe(canonicalPath.stderr);
    expect(aliasPath.stderr).toContain('Project directory does not exist');

    // dw test alone in an empty directory is project test (no package.json),
    // not family help.
    const alone = await runCli(['test'], os.tmpdir());
    expect(alone.code).toBe(1);
    expect(alone.stderr).toContain('No package.json');

    // Family members route (alias equivalence is covered in the loop above).
    const memberHelp = await runCli(['test', 'self', '--help']);
    expect(memberHelp.code).toBe(0);
    expect(memberHelp.stdout).toContain('Usage: dw test self');
  }, 60_000);

  it('prints family help for dw git / dw project alone and with --help', async () => {
    const [gitHelp, gitAlone, projectHelp, projectAlone, testHelp] = await Promise.all([
      runCli(['git', '--help']),
      runCli(['git']),
      runCli(['project', '--help']),
      runCli(['project']),
      runCli(['test', '--help']),
    ]);
    for (const [head, result] of [
      ['git', gitHelp],
      ['git', gitAlone],
      ['project', projectHelp],
      ['project', projectAlone],
      ['test', testHelp],
    ] as const) {
      expect(result.code, `dw ${head} family help`).toBe(0);
      expect(result.stdout).toContain(`Usage: dw ${head} COMMAND`);
    }
    expect(gitAlone.stdout).toBe(gitHelp.stdout);
    expect(projectAlone.stdout).toBe(projectHelp.stdout);
    for (const member of ['status', 'check', 'recovery', 'sync', 'release-check']) {
      expect(gitHelp.stdout).toContain(`dw git ${member}`);
    }
    for (const member of ['snapshot', 'test', 'preflight', 'verify', 'config-check', 'report']) {
      expect(projectHelp.stdout).toContain(`dw project ${member}`);
    }
  }, 60_000);

  it('rejects unknown family members with exit 2 listing the members', async () => {
    for (const head of ['git', 'project'] as const) {
      const result = await runCli([head, 'bogus']);
      expect(result.code, `dw ${head} bogus`).toBe(2);
      expect(result.stderr).toContain(`Unknown dw ${head} command: bogus`);
      expect(result.stderr).toContain('Members:');
      expect(result.stderr).toContain(`dw ${head} `);
    }
    const badTopic = await runCli(['help', 'git', 'bogus']);
    expect(badTopic.code).toBe(2);
    expect(badTopic.stderr).toContain('Members:');
  }, 60_000);

  it('supports two-word help topics, alias topics, and dw help aliases', async () => {
    const twoWord = await runCli(['help', 'git', 'status']);
    expect(twoWord.code).toBe(0);
    expect(twoWord.stdout).toContain('Usage: dw git status');

    const aliasTopic = await runCli(['help', 'status']);
    expect(aliasTopic.stdout).toBe(twoWord.stdout);

    const familyTopic = await runCli(['help', 'git']);
    expect(familyTopic.code).toBe(0);
    expect(familyTopic.stdout).toContain('Usage: dw git COMMAND');

    const testTopic = await runCli(['help', 'test']);
    expect(testTopic.stdout).toContain('Usage: dw test COMMAND');
    const testSelfTopic = await runCli(['help', 'test', 'self']);
    expect(testSelfTopic.stdout).toContain('Usage: dw test self');

    const aliasesHelp = await runCli(['help', 'aliases']);
    expect(aliasesHelp.code).toBe(0);
    for (const [oldName, canonical] of Object.entries(aliases)) {
      expect(aliasesHelp.stdout).toContain(`dw ${oldName}`);
      expect(aliasesHelp.stdout).toContain(`-> dw ${canonical}`);
    }
    for (const roster of ['daleks', 'angels', 'whisperman', 'whispermen', 'cybermen']) {
      expect(aliasesHelp.stdout).toContain(`dw ${roster}`);
    }

    const mainHelp = await runCli(['--help']);
    expect(mainHelp.code).toBe(0);
    expect(mainHelp.stdout).toContain('git status [PATH]');
    expect(mainHelp.stdout).toContain('project report [PATH]');
    expect(mainHelp.stdout).toContain('test self');
    expect(mainHelp.stdout).toContain('dw help aliases');
    expect(mainHelp.stdout).not.toContain('  status [PATH]');
    expect(mainHelp.stdout).not.toContain('  self-test');
  }, 60_000);
});

describe('Phase 2 namespace dispatch', () => {
  it('resolves the dw backup collision: path/nothing is backup source, members are the family', async () => {
    const familyHelp = await runCli(['backup', '--help']);
    expect(familyHelp.code).toBe(0);
    expect(familyHelp.stdout).toContain('Usage: dw backup COMMAND');
    for (const member of ['source', 'verify', 'recovery-plan']) {
      expect(familyHelp.stdout).toContain(`dw backup ${member}`);
    }
    expect(familyHelp.stdout).toContain('dw backup [PATH] is the permanent alias');
    expect(familyHelp.stdout).toContain('dw backup source');

    const sourceHelp = await runCli(['backup', 'source', '--help']);
    expect(sourceHelp.code).toBe(0);
    expect(sourceHelp.stdout).toContain('Usage: dw backup source [PROJECT_PATH]');
    expect(sourceHelp.stdout).toContain('Alias: dw backup [PROJECT_PATH] (permanent)');

    // dw backup <path> and dw backup source <path> dispatch identically.
    const aliasPath = await runCli(['backup', '/nonexistent-dw-namespace2']);
    const canonicalPath = await runCli(['backup', 'source', '/nonexistent-dw-namespace2']);
    expect(aliasPath.code).toBe(canonicalPath.code);
    expect(aliasPath.stderr).toBe(canonicalPath.stderr);

    // dw backup alone in a non-repo directory is backup source, not family help.
    const alone = await runCli(['backup'], os.tmpdir());
    expect(alone.code).toBe(1);
    expect(alone.stderr).toContain('Source directory must be a Git worktree');
  }, 60_000);

  it('prints family help for dw data / cleanup / mac / node alone and with --help', async () => {
    const families: Record<string, string[]> = {
      data: ['backup', 'verify', 'restore-drill'],
      cleanup: ['preview', 'safe'],
      mac: ['disk', 'large-files', 'network', 'backup', 'startup'],
      node: ['audit'],
    };
    for (const [head, members] of Object.entries(families)) {
      const [help, alone] = await Promise.all([runCli([head, '--help']), runCli([head])]);
      expect(help.code, `dw ${head} --help`).toBe(0);
      expect(help.stdout).toContain(`Usage: dw ${head} COMMAND`);
      expect(alone.code, `dw ${head} alone`).toBe(0);
      expect(alone.stdout).toBe(help.stdout);
      for (const member of members) {
        expect(help.stdout).toContain(`dw ${head} ${member}`);
      }
    }
  }, 60_000);

  it('rejects unknown Phase 2 family members with exit 2 listing the members', async () => {
    for (const head of ['data', 'cleanup', 'mac', 'node'] as const) {
      const result = await runCli([head, 'bogus']);
      expect(result.code, `dw ${head} bogus`).toBe(2);
      expect(result.stderr).toContain(`Unknown dw ${head} command: bogus`);
      expect(result.stderr).toContain('Members:');
      expect(result.stderr).toContain(`dw ${head} `);
    }
    const badTopic = await runCli(['help', 'mac', 'bogus']);
    expect(badTopic.code).toBe(2);
    expect(badTopic.stderr).toContain('Members:');
  }, 60_000);

  it('supports Phase 2 two-word help topics, alias topics, and dw help aliases rows', async () => {
    const twoWord = await runCli(['help', 'mac', 'disk']);
    expect(twoWord.code).toBe(0);
    expect(twoWord.stdout).toContain('Usage: dw mac disk');
    expect(twoWord.stdout).toContain('Alias: dw disk (permanent)');

    const aliasTopic = await runCli(['help', 'disk']);
    expect(aliasTopic.stdout).toBe(twoWord.stdout);

    const familyTopic = await runCli(['help', 'backup']);
    expect(familyTopic.code).toBe(0);
    expect(familyTopic.stdout).toContain('Usage: dw backup COMMAND');
    const backupVerifyTopic = await runCli(['help', 'backup', 'verify']);
    expect(backupVerifyTopic.stdout).toContain('Usage: dw backup verify');

    const aliasesHelp = await runCli(['help', 'aliases']);
    expect(aliasesHelp.code).toBe(0);
    for (const [oldName, canonical] of Object.entries(aliases)) {
      expect(aliasesHelp.stdout).toContain(`dw ${oldName}`);
      expect(aliasesHelp.stdout).toContain(`-> dw ${canonical}`);
    }

    const mainHelp = await runCli(['--help']);
    expect(mainHelp.code).toBe(0);
    for (const row of [
      'mac disk',
      'mac large-files [PATH]',
      'mac network',
      'mac backup',
      'mac startup',
      'backup source [PATH]',
      'backup verify ARCHIVE.tar.gz',
      'cleanup preview [PATH]',
      'cleanup safe [PATH] [--yes]',
      'backup recovery-plan [PATH]',
      'data backup SOURCE [OPTIONS]',
      'data verify ARCHIVE',
      'data restore-drill ARCHIVE',
      'node audit [PATH]',
    ]) {
      expect(mainHelp.stdout).toContain(row);
    }
    expect(mainHelp.stdout).not.toContain('  disk ');
    expect(mainHelp.stdout).not.toContain('  cleanup-safe');
    expect(mainHelp.stdout).not.toContain('  data-backup');
    expect(mainHelp.stdout).not.toContain('  node-audit');
  }, 60_000);
});

describe('Phase 3 namespace dispatch', () => {
  const members = [
    'whoami',
    'audit',
    'stack',
    'lambda',
    'api',
    'iam',
    'cost',
    'backup-inventory',
    'changeset',
    'recovery-inventory',
    'dynamodb-backup',
  ];

  it('prints aws family help alone and with --help, listing every member', async () => {
    const [help, alone] = await Promise.all([runCli(['aws', '--help']), runCli(['aws'])]);
    expect(help.code).toBe(0);
    expect(help.stdout).toContain('Usage: dw aws COMMAND');
    expect(alone.code).toBe(0);
    expect(alone.stdout).toBe(help.stdout);
    for (const member of members) {
      expect(help.stdout).toContain(`dw aws ${member}`);
    }
    expect(help.stdout).toContain('dw help aliases');
  }, 60_000);

  it('rejects unknown aws family members with exit 2 listing the members', async () => {
    const result = await runCli(['aws', 'bogus']);
    expect(result.code).toBe(2);
    expect(result.stderr).toContain('Unknown dw aws command: bogus');
    expect(result.stderr).toContain('Members:');
    expect(result.stderr).toContain('dw aws whoami');
    expect(result.stderr).toContain('dw aws dynamodb-backup');
    const badTopic = await runCli(['help', 'aws', 'bogus']);
    expect(badTopic.code).toBe(2);
    expect(badTopic.stderr).toContain('Members:');
  }, 60_000);

  it('supports aws two-word help topics, alias topics, and alias table rows', async () => {
    const twoWord = await runCli(['help', 'aws', 'whoami']);
    expect(twoWord.code).toBe(0);
    expect(twoWord.stdout).toContain('Usage: dw aws whoami');
    expect(twoWord.stdout).toContain('Alias: dw aws-whoami (permanent)');

    const aliasTopic = await runCli(['help', 'aws-whoami']);
    expect(aliasTopic.stdout).toBe(twoWord.stdout);

    const familyTopic = await runCli(['help', 'aws']);
    expect(familyTopic.code).toBe(0);
    expect(familyTopic.stdout).toContain('Usage: dw aws COMMAND');

    const aliasesHelp = await runCli(['help', 'aliases']);
    expect(aliasesHelp.code).toBe(0);
    expect(Object.keys(aliases)).toHaveLength(39);
    for (const member of members) {
      expect(aliasesHelp.stdout).toContain(`dw aws-${member}`);
      expect(aliasesHelp.stdout).toContain(`-> dw aws ${member}`);
    }

    const mainHelp = await runCli(['--help']);
    expect(mainHelp.code).toBe(0);
    expect(mainHelp.stdout).toContain('aws whoami');
    expect(mainHelp.stdout).toContain('aws dynamodb-backup TABLE [REGION]');
    expect(mainHelp.stdout).toContain('aws dynamodb-backup creates a billable backup');
    expect(mainHelp.stdout).not.toContain('  aws-whoami');
    expect(mainHelp.stdout).not.toContain('  aws-dynamodb-backup');
  }, 60_000);
});
