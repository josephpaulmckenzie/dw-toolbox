/**
 * Host and development-environment diagnostics for macOS, Docker/Colima, network, storage, and Raspberry Pi systems.
 */
import {
  access,
  mkdir,
  readFile,
  writeFile,
  chmod,
  readdir,
  stat,
  lstat,
  realpath,
  rm,
} from 'node:fs/promises';
import { constants } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import { runProcess } from '../core/process.js';
import { commandOutput } from '../core/command.js';
async function present(p: string): Promise<boolean> {
  try {
    await access(p, constants.F_OK);
    return true;
  } catch {
    return false;
  }
}
/** Report project tooling, optional integrations, and deployment-container availability; missing tools are informational. */
export async function doctorCommand(project: string): Promise<number> {
  const repo = path.resolve(project || process.env.CV_PROJECT_DIR || process.cwd());
  const container = process.env.CV_TOOLKIT_CONTAINER || 'cv-toolkit-deploy';
  process.stdout.write(`Collector's Vault / project environment doctor\nProject: ${repo}\n\n`);
  const checks: readonly [string, string, readonly string[]][] = [
    ['Git available', 'git', ['--version']],
    ['Node.js available', 'node', ['--version']],
    ['npm available', 'npm', ['--version']],
    ['Docker CLI available', 'docker', ['--version']],
    ['Docker engine reachable', 'docker', ['info']],
    ['AWS CLI available', 'aws', ['--version']],
    ['Mac AWS credentials resolve (optional for cv-deploy)', 'aws', ['sts', 'get-caller-identity']],
    ['AWS SAM CLI available for local development', 'sam', ['--version']],
    ['Python 3 available', 'python3', ['--version']],
    [
      'Host Playwright Python package available (Linux cv-verify is separate)',
      'python3',
      ['-m', 'playwright', '--version'],
    ],
  ];
  const results = new Map<string, boolean>();
  for (const [label, bin, args] of checks) {
    let available = false;
    try {
      await commandOutput(bin, args, repo);
      available = true;
    } catch {}
    results.set(label, available);
    process.stdout.write(`[${available ? 'OK' : 'MISS'}]${available ? '   ' : ' '}${label}\n`);
  }
  if (results.get('Docker engine reachable')) {
    const containerChecks: readonly [string, readonly string[]][] = [
      [`CV Toolkit container exists (${container})`, ['container', 'inspect', container]],
      [
        `CV Toolkit container is running (${container})`,
        ['inspect', '--format', '{{.State.Status}}', container],
      ],
    ];
    for (const [label, args] of containerChecks) {
      let available = false;
      try {
        const value = await commandOutput('docker', args, repo);
        available = !label.startsWith('CV Toolkit container is running') || value === 'running';
      } catch {}
      results.set(label, available);
      process.stdout.write(`[${available ? 'OK' : 'MISS'}]${available ? '   ' : ' '}${label}\n`);
    }
    if (results.get(`CV Toolkit container is running (${container})`)) {
      let available = false;
      try {
        await commandOutput(
          'docker',
          ['exec', container, 'test', '-x', '/usr/local/bin/cv-deploy'],
          repo,
        );
        available = true;
      } catch {}
      process.stdout.write(
        `[${available ? 'OK' : 'MISS'}]   Container cv-deploy executable exists\n`,
      );
    }
  }
  for (const file of ['package.json', 'package-lock.json', 'requirements-e2e.txt']) {
    const available = await present(path.join(repo, file));
    process.stdout.write(
      `[${available ? 'OK' : 'MISS'}]${available ? '   ' : ' '}${file} present\n`,
    );
  }
  process.stdout.write('\nVersions:\n');
  for (const tool of ['node', 'npm', 'python3', 'git', 'docker', 'aws', 'sam']) {
    try {
      const version = await commandOutput(tool, ['--version'], { cwd: repo, includeStderr: true });
      process.stdout.write(`${tool.padEnd(10)} ${version.split('\n')[0]}\n`);
    } catch {}
  }
  process.stdout.write('\nBackup and recovery readiness:\n');
  const sourceBackup = path.resolve(
    process.env.CV_BACKUP_DIR || path.join(os.homedir(), 'Backups/collectors-vault'),
  );
  const dataBackup = path.resolve(
    process.env.CV_DATA_BACKUP_DIR || path.join(os.homedir(), 'Backups/collectors-vault-data'),
  );
  for (const [label, destination] of [
    ['Source archive destination', sourceBackup],
    ['Encrypted data destination', dataBackup],
  ] as const) {
    let state = 'will be created on first backup';
    try {
      const details = await stat(destination);
      if (!details.isDirectory()) state = 'not a directory';
      else {
        try {
          await access(destination, constants.W_OK);
          state = 'exists and is writable';
        } catch {
          state = 'exists but is not writable';
        }
      }
    } catch {}
    process.stdout.write(`  ${label}: ${state} (${destination})\n`);
  }
  for (const tool of ['age', 'gpg']) {
    let available = false;
    try {
      await commandOutput(tool, ['--version'], { cwd: repo, includeStderr: true });
      available = true;
    } catch {}
    process.stdout.write(
      `  ${tool} encryption tool: ${available ? 'available' : 'not installed'}\n`,
    );
  }
  if (process.platform === 'darwin') {
    let timeMachine = 'not configured';
    try {
      const destinations = await commandOutput('tmutil', ['destinationinfo'], repo);
      if (!/No destinations configured/i.test(destinations)) timeMachine = 'configured';
    } catch {
      timeMachine = 'status unavailable';
    }
    process.stdout.write(`  Time Machine destination: ${timeMachine}\n`);
  }
  process.stdout.write(
    '\nThis command is diagnostic only; it does not install or change anything.\n',
  );
  return 0;
}

export async function snapshotCommand(project: string): Promise<number> {
  const repo = path.resolve(project || process.env.CV_PROJECT_DIR || process.cwd());
  const out = process.env.CV_REPORT_DIR || path.join(os.homedir(), 'Library/Logs/cv-toolkit');
  await mkdir(out, { recursive: true, mode: 0o700 });
  const stamp = new Date()
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}Z$/, 'Z');
  const file = path.join(out, `project-snapshot-${stamp}.txt`);
  const sections: string[] = [
    `Collector's Vault / Project Snapshot\nGenerated: ${new Date().toString()}\nProject: ${repo}`,
  ];
  for (const [name, cmd, args] of [
    ['GIT', 'git', ['status', '--short', '--branch']],
    ['RECENT COMMITS', 'git', ['log', '-5', '--oneline', '--decorate']],
    ['DIFF CHECK', 'git', ['diff', '--check']],
    ['NODE', 'node', ['--version']],
    ['NPM', 'npm', ['--version']],
    ['PYTHON', 'python3', ['--version']],
    ['DOCKER', 'docker', ['--version']],
    ['AWS', 'aws', ['--version']],
    ['SAM', 'sam', ['--version']],
    ['DISK', 'df', ['-h', os.homedir()]],
  ] as const) {
    try {
      sections.push(`=== ${name} ===\n${await commandOutput(cmd, args, repo)}`);
    } catch (e) {
      sections.push(`=== ${name} ===\nunavailable: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  try {
    const pkg = JSON.parse(await readFile(path.join(repo, 'package.json'), 'utf8')) as {
      scripts?: unknown;
    };
    sections.push('=== PACKAGE SCRIPTS ===\n' + JSON.stringify(pkg.scripts ?? {}, null, 2));
  } catch {
    sections.push('=== PACKAGE SCRIPTS ===\nunavailable');
  }
  await writeFile(file, sections.join('\n\n') + '\n', { mode: 0o600, flag: 'wx' });
  await chmod(file, 0o600);
  process.stdout.write(`Saved report: ${file}\n`);
  return 0;
}
/** Check archive readability and verify its adjacent SHA-256 sidecar when present. */
export async function backupVerifyCommand(file: string): Promise<number> {
  if (!file || !(await present(file))) throw new Error('Usage: dw backup verify ARCHIVE.tar.gz');
  process.stdout.write('Archive integrity:\n');
  await commandOutput('tar', ['-tzf', file]);
  process.stdout.write('[OK] gzip/tar index is readable\n');
  const side = file + '.sha256';
  if (await present(side)) {
    const checksum = await commandOutput(
      'shasum',
      ['-a', '256', '-c', path.basename(side)],
      path.dirname(path.resolve(side)),
    );
    process.stdout.write(checksum + '\n');
  } else process.stdout.write('[WARN] no adjacent .sha256 file; checksum comparison skipped\n');
  process.stdout.write(
    'Archive verified for readability. A full restore test is still recommended.\n',
  );
  return 0;
}
/** Resolve a cleanup target only when every component is a real directory inside the repository. */
async function safeCleanupTarget(repo: string, relative: string): Promise<string | undefined> {
  const root = await realpath(repo);
  let current = root;
  const parts = relative.split(path.sep).filter(Boolean);
  for (const part of parts) {
    current = path.join(current, part);
    let info;
    try {
      info = await lstat(current);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw error;
    }
    // Never traverse a symlink in any component of a cleanup path.
    if (info.isSymbolicLink() || !info.isDirectory()) return undefined;
  }
  const resolved = await realpath(current);
  const fromRoot = path.relative(root, resolved);
  if (!fromRoot || fromRoot.startsWith('..') || path.isAbsolute(fromRoot)) return undefined;
  return resolved;
}
/** Preview the three allowlisted test-cache cleanup targets; never deletes files. */
export async function cleanupPreview(project: string): Promise<number> {
  const repo = await realpath(path.resolve(project || process.env.CV_PROJECT_DIR || process.cwd()));
  process.stdout.write(`Safe cleanup preview for ${repo}\n`);
  for (const p of ['tests/e2e/__pycache__', '.pytest_cache', '.mypy_cache']) {
    const target = await safeCleanupTarget(repo, p);
    if (target) {
      const s = await commandOutput('du', ['-sh', target]);
      process.stdout.write(s + '\n');
    } else {
      let exists = false;
      try {
        await lstat(path.join(repo, p));
        exists = true;
      } catch {}
      process.stdout.write(`[${exists ? 'unsafe path skipped' : 'absent'}] ${p}\n`);
    }
  }
  process.stdout.write(
    '\nNothing is removed. This deliberately excludes .tmp, node_modules, dist, uploads, catalog data, and all AWS resources.\n',
  );
  return 0;
}
/** Remove only allowlisted test-cache directories after interactive YES or explicit caller confirmation. */
export async function cleanupSafe(project: string, confirmed?: boolean): Promise<number> {
  const repo = await realpath(path.resolve(project || process.env.CV_PROJECT_DIR || process.cwd()));
  const targets = ['tests/e2e/__pycache__', '.pytest_cache', '.mypy_cache'];
  await cleanupPreview(repo);
  if (confirmed === undefined) {
    if (!stdin.isTTY) {
      process.stdout.write('Cancelled: interactive confirmation is required.\n');
      return 0;
    }
    const rl = createInterface({ input: stdin, output: stdout });
    let answer = '';
    try {
      answer = await rl.question('Remove only the listed cache directories? Type YES to confirm: ');
    } finally {
      rl.close();
    }
    if (answer !== 'YES') {
      process.stdout.write('Cancelled.\n');
      return 0;
    }
  } else if (!confirmed) {
    process.stdout.write('Cancelled.\n');
    return 0;
  }
  for (const p of targets) {
    const target = await safeCleanupTarget(repo, p);
    if (target) {
      await rm(target, { recursive: true, force: false });
      process.stdout.write(`Removed ${p}\n`);
    } else {
      process.stdout.write(`Skipped absent or unsafe cleanup path: ${p}\n`);
    }
  }
  return 0;
}
/** Inspect Node/npm, dependency consistency, production vulnerabilities, and outdated packages without updating files. */
export async function nodeAudit(project: string): Promise<number> {
  const repo = path.resolve(project || process.env.CV_PROJECT_DIR || process.cwd());
  for (const [label, args] of [
    ['Node', ['--version']],
    ['npm', ['--version']],
  ] as const) {
    process.stdout.write(
      `${label}: ${await commandOutput(label === 'Node' ? 'node' : 'npm', args, repo)}\n`,
    );
  }
  process.stdout.write('\nLockfile consistency:\n');
  await runProcess('npm', ['ls', '--depth=0'], repo);
  process.stdout.write('\nProduction dependency vulnerabilities:\n');
  const audit = await runProcess('npm', ['audit', '--omit=dev'], repo);
  process.stdout.write('\nOutdated direct dependencies:\n');
  await runProcess('npm', ['outdated'], repo);
  process.stdout.write('Audit only; no package files were modified.\n');
  return audit.code;
}
/** Report Python Playwright availability, browser cache, dependency pins, and E2E runner help. */
export async function playwrightInfo(project: string): Promise<number> {
  const repo = path.resolve(project || process.env.CV_PROJECT_DIR || process.cwd());
  process.stdout.write('Python:\n');
  try {
    process.stdout.write((await commandOutput('python3', ['--version'], repo)) + '\n');
  } catch {
    process.stdout.write('Python unavailable\n');
  }
  process.stdout.write('\nPlaywright package:\n');
  try {
    process.stdout.write(
      (await commandOutput('python3', ['-m', 'playwright', '--version'], repo)) + '\n',
    );
  } catch {
    process.stdout.write('Playwright package unavailable\n');
  }
  process.stdout.write('\nInstalled browser cache:\n');
  const libraryCache = path.join(os.homedir(), 'Library/Caches/ms-playwright');
  const userCache = path.join(os.homedir(), '.cache/ms-playwright');
  if (await present(libraryCache))
    process.stdout.write((await commandOutput('du', ['-sh', libraryCache])) + '\n');
  else if (await present(userCache))
    process.stdout.write((await commandOutput('du', ['-sh', userCache])) + '\n');
  else process.stdout.write('No standard Playwright browser cache found.\n');
  process.stdout.write('\n');
  const req = path.join(repo, 'requirements-e2e.txt');
  if (await present(req)) {
    const pin = (await readFile(req, 'utf8'))
      .split('\n')
      .filter((line) => /^playwright/i.test(line))
      .join('\n');
    if (pin) process.stdout.write('E2E dependency pin:\n' + pin + '\n');
  }
  process.stdout.write('\nE2E runner usage:\n');
  const runner = path.join(repo, 'tests/e2e/run_browser_tests.py');
  if (await present(runner)) {
    try {
      const help = await commandOutput('python3', [runner, '--help'], repo);
      process.stdout.write(help.split('\n').slice(0, 40).join('\n') + '\n');
    } catch {
      process.stdout.write('E2E runner help unavailable.\n');
    }
  } else process.stdout.write('tests/e2e/run_browser_tests.py not found.\n');
  process.stdout.write('Read-only diagnostics; no browser installation or package changes.\n');
  return 0;
}
/** Inspect Time Machine status, destinations, and recent backups without starting a backup. */
export async function macBackup(): Promise<number> {
  for (const [label, args] of [
    ['Time Machine status', ['status']],
    ['Backup destinations', ['destinationinfo']],
    ['Recent backups', ['listbackups']],
  ] as const) {
    process.stdout.write(label + ':\n');
    try {
      const value = await commandOutput('tmutil', args);
      process.stdout.write(value.split('\n').slice(-15).join('\n') + '\n');
    } catch (error) {
      const stderr = (error as { stderr?: string }).stderr;
      if (stderr) process.stdout.write(stderr.trim().split('\n').slice(-15).join('\n') + '\n');
      else process.stdout.write('Unavailable\n');
    }
    if (label !== 'Recent backups') process.stdout.write('\n');
  }
  process.stdout.write('\nInspection only. No backup was started, deleted, or changed.\n');
  return 0;
}

export async function macStartup(): Promise<number> {
  if (os.platform() !== 'darwin') throw new Error('This command is for macOS.');
  process.stdout.write('Login items (may be limited by macOS privacy controls):\n');
  try {
    const items = await commandOutput('osascript', [
      '-e',
      'tell application "System Events" to get the name of every login item',
    ]);
    if (items) process.stdout.write(items + '\n');
  } catch (error) {
    const stderr = (error as { stderr?: string }).stderr;
    if (stderr) process.stdout.write(stderr.trim() + '\n');
  }
  process.stdout.write('\n');
  for (const directory of [
    path.join(os.homedir(), 'Library/LaunchAgents'),
    '/Library/LaunchAgents',
    '/Library/LaunchDaemons',
  ]) {
    if (await present(directory)) {
      process.stdout.write(directory + '\n');
      try {
        const files = await commandOutput('find', [
          directory,
          '-maxdepth',
          '1',
          '-type',
          'f',
          '-name',
          '*.plist',
        ]);
        for (const file of files.split('\n').filter(Boolean).sort())
          process.stdout.write(file + '\n');
      } catch {}
    }
  }
  process.stdout.write('\nNo launch agents or login items were changed.\n');
  return 0;
}

export async function networkInfo(): Promise<number> {
  process.stdout.write('Network interfaces:\n');
  try {
    const interfaces = await commandOutput('ifconfig', []);
    const summary = interfaces
      .split('\n')
      .filter((line) => /^[a-z0-9]+:/.test(line) || /^\s+inet /.test(line))
      .slice(0, 40);
    process.stdout.write(summary.join('\n') + '\n');
  } catch {}
  process.stdout.write('\n');
  for (const h of ['apple.com', 'github.com', 'aws.amazon.com']) {
    try {
      await commandOutput('ping', ['-c', '1', '-W', '2', h]);
      process.stdout.write(`${h.padEnd(20)} reachable (ICMP)\n`);
    } catch {
      process.stdout.write(`${h.padEnd(20)} ICMP unavailable or host did not respond\n`);
    }
  }
  process.stdout.write('\n');
  try {
    await commandOutput('scutil', ['--dns']);
    process.stdout.write('macOS DNS configuration:\n');
  } catch {}
  process.stdout.write('Diagnostics only.\n');
  return 0;
}
/** Report filesystem capacity, largest home-directory entries, and common developer cache sizes. */
export async function diskInfo(): Promise<number> {
  const home = os.homedir();
  process.stdout.write('Filesystem capacity:\n');
  try {
    process.stdout.write((await commandOutput('df', ['-h', home, '/'])) + '\n');
  } catch {}
  process.stdout.write('\nLargest immediate directories under home (read-only):\n');
  try {
    const entries = await readdir(home);
    const paths = entries.map((entry) => path.join(home, entry));
    let listing = '';
    try {
      listing = await commandOutput('du', ['-sh', ...paths], { cwd: home, timeoutMs: 120_000 });
    } catch (error) {
      listing = (error as { stdout?: string }).stdout ?? '';
    }
    const rows = listing
      .split('\n')
      .map((line) => {
        const match = /^(\S+)\s+(.+)$/.exec(line.trim());
        if (!match) return undefined;
        const size = /^([0-9.]+)([KMGTPE]?)$/i.exec(match[1] ?? '');
        const units: Record<string, number> = {
          '': 1,
          K: 1024,
          M: 1024 ** 2,
          G: 1024 ** 3,
          T: 1024 ** 4,
          P: 1024 ** 5,
          E: 1024 ** 6,
        };
        return {
          size: size ? Number(size[1]) * (units[(size[2] ?? '').toUpperCase()] ?? 1) : 0,
          line,
        };
      })
      .filter((row): row is { size: number; line: string } => row !== undefined);
    for (const row of rows.sort((a, b) => a.size - b.size).slice(-20))
      process.stdout.write(row.line + '\n');
  } catch {}
  process.stdout.write('\nCommon developer cache sizes:\n');
  for (const directory of [
    path.join(home, 'Library/Caches'),
    path.join(home, '.npm'),
    path.join(home, '.cache'),
    path.join(home, '.docker'),
    path.join(home, '.colima'),
  ]) {
    if (await present(directory)) {
      try {
        process.stdout.write((await commandOutput('du', ['-sh', directory])) + '\n');
      } catch (error) {
        const partial = (error as { stdout?: string }).stdout;
        if (partial) process.stdout.write(partial.trimEnd() + '\n');
      }
    }
  }
  process.stdout.write('\nNo files were deleted.\n');
  return 0;
}

export async function largeFiles(root: string): Promise<number> {
  const p = path.resolve(root || os.homedir());
  if (!(await present(p)) || !(await stat(p)).isDirectory())
    throw new Error(`Not a directory: ${p}`);
  process.stdout.write('Largest files over 100 MB under: ' + p + '\n');
  try {
    const v = await commandOutput('find', [p, '-type', 'f', '-size', '+100M', '-print'], p);
    const rows = v.split('\n').filter(Boolean);
    for (const f of rows.slice(-30)) {
      try {
        process.stdout.write((await commandOutput('du', ['-h', f])) + '\n');
      } catch {}
    }
  } catch {}
  process.stdout.write('Read-only scan; no files were changed.\n');
  return 0;
}
/** Inspect Docker version, context, engine, containers, images, and Colima status. */
export async function dockerInfo(): Promise<number> {
  for (const [label, args] of [
    ['Docker version', ['version', '--format', '{{.Client.Version}}']],
    ['Docker context', ['context', 'show']],
    [
      'Engine',
      [
        'info',
        '--format',
        'OS={{.OSType}} Arch={{.Architecture}} CPUs={{.NCPU}} Memory={{.MemTotal}}',
      ],
    ],
  ] as const) {
    process.stdout.write(label + ':\n');
    try {
      const value = await commandOutput('docker', args);
      if (label === 'Docker version') {
        const server = await commandOutput('docker', [
          'version',
          '--format',
          '{{.Server.Version}}',
        ]);
        process.stdout.write(`Client: ${value}\nServer: ${server}\n`);
      } else process.stdout.write(value + '\n');
    } catch (error) {
      const stderr = (error as { stderr?: string }).stderr;
      process.stdout.write(
        (stderr || (error instanceof Error ? error.message : String(error))) + '\n',
      );
    }
    process.stdout.write('\n');
  }
  if (await present(path.join(os.homedir(), '.colima'))) {
    process.stdout.write('Colima status:\n');
    try {
      const status = await commandOutput('colima', ['status'], { includeStderr: true });
      process.stdout.write(status + '\n');
    } catch (error) {
      const stderr = (error as { stderr?: string }).stderr;
      process.stdout.write(stderr || (error instanceof Error ? error.message : String(error)));
    }
    process.stdout.write('\n');
  }
  for (const [label, args] of [
    ['Containers', ['ps', '-a']],
    ['Images', ['image', 'ls']],
  ] as const) {
    process.stdout.write(label + ':\n');
    try {
      process.stdout.write((await commandOutput('docker', args)) + '\n');
    } catch (error) {
      const stderr = (error as { stderr?: string }).stderr;
      process.stdout.write(
        (stderr || (error instanceof Error ? error.message : String(error))) + '\n',
      );
    }
  }
  process.stdout.write('Read-only diagnostics.\n');
  return 0;
}

export async function piHealth(host: string): Promise<number> {
  if (!host || !/^[A-Za-z0-9_][A-Za-z0-9_.-]*@[A-Za-z0-9][A-Za-z0-9.-]*$/.test(host))
    throw new Error('Usage: dw pi-health user@raspberry-pi-host');
  const script =
    'set -u; echo "Hostname / OS:"; hostname; uname -a; echo; echo "Uptime / load:"; uptime; echo; echo "Disk:"; df -h; echo; echo "Memory:"; free -h 2>/dev/null || true; echo; echo "Motion service:"; systemctl is-active motion 2>&1 || true; systemctl --no-pager --full status motion 2>&1 | head -25 || true; echo; echo "Recent Motion journal:"; journalctl -u motion -n 25 --no-pager 2>&1 || true; echo; echo "Tailscale:"; if command -v tailscale >/dev/null 2>&1; then tailscale status 2>&1 | head -20; else echo "Tailscale CLI not installed"; fi; echo; echo "Camera devices:"; ls -l /dev/video* 2>/dev/null || echo "No /dev/video devices visible"';
  return (
    await runProcess(
      'ssh',
      ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', host, 'bash -s'],
      process.cwd(),
      script + '\n',
    )
  ).code;
}
