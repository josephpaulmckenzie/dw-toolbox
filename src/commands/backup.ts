/**
 * Source and encrypted-data backup workflows, including checksum verification and isolated restore validation.
 */
import {
  access,
  mkdir,
  readFile,
  writeFile,
  chmod,
  mkdtemp,
  rm,
  realpath,
  stat,
  link,
} from 'node:fs/promises';
import { constants } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import { runProcess } from '../core/process.js';
import { findExecutable } from '../core/executable.js';
async function exists(p: string): Promise<boolean> {
  try {
    await access(p, constants.F_OK);
    return true;
  } catch {
    return false;
  }
}
/** Hash large backup files incrementally so verification does not buffer an entire archive in memory. */
async function sha256File(file: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}
/** Verify the archive against its adjacent SHA-256 sidecar and expected basename; throw on mismatch. */
export async function verifyChecksumSidecar(archive: string): Promise<void> {
  const sidecar = await readFile(archive + '.sha256', 'utf8');
  const match = /^([a-f0-9]{64})[ \t]+\*?([^\r\n]+)\r?\n?$/i.exec(sidecar);
  if (!match || match[2] !== path.basename(archive))
    throw new Error('Invalid SHA-256 sidecar format or filename.');
  const actual = await sha256File(archive);
  if (match[1]?.toLowerCase() !== actual) throw new Error('Checksum mismatch.');
}
async function run(bin: string, args: readonly string[], cwd = process.cwd()): Promise<number> {
  return (await runProcess(bin, args, cwd)).code;
}
/** Run a validation subprocess without streaming potentially large archive listings to the terminal. */
async function runQuiet(
  bin: string,
  args: readonly string[],
  cwd = process.cwd(),
): Promise<number> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, [...args], {
      cwd,
      stdio: 'ignore',
      shell: false,
      env: process.env,
    });
    child.once('error', reject);
    child.once('close', (code, signal) => {
      if (code !== null) resolve(code);
      else
        reject(
          new Error(
            signal
              ? `Process ${bin} terminated by signal ${signal}`
              : `Process ${bin} closed without an exit code`,
          ),
        );
    });
  });
}
async function confirm(question: string): Promise<boolean> {
  if (!stdin.isTTY) return false;
  const rl = createInterface({ input: stdin, output: stdout });
  try {
    return (await rl.question(question + ' Type YES to continue: ')) === 'YES';
  } finally {
    rl.close();
  }
}
/** Create a private source archive outside the worktree after interactive confirmation, excluding local data and common secrets. */
export async function sourceBackup(project: string): Promise<number> {
  const repo = await realpath(path.resolve(project || process.env.CV_PROJECT_DIR || process.cwd()));
  if (!(await exists(path.join(repo, '.git'))))
    throw new Error('Source directory must be a Git worktree.');
  let out = path.resolve(
    process.env.CV_BACKUP_DIR || path.join(os.homedir(), 'Backups/collectors-vault'),
  );
  await mkdir(out, { recursive: true, mode: 0o700 });
  out = await realpath(out);
  await chmod(out, 0o700);
  if (out === repo || out.startsWith(repo + path.sep))
    throw new Error('Backup destination must be outside the repository to prevent self-inclusion.');
  const stamp = new Date()
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}Z$/, 'Z');
  const name = path.basename(repo) + '-' + stamp + '.tar.gz';
  const archive = path.join(out, name);
  const checksum = archive + '.sha256';
  if ((await exists(archive)) || (await exists(checksum)))
    throw new Error('Backup target already exists.');
  process.stdout.write(
    `Source: ${repo}\nDestination: ${archive}\nIncluded: physically present project files, excluding .git, dependencies, caches, build output, .env files, common keys and local data folders.\nThis is a source backup, not a database/data backup.\n`,
  );
  if (!(await confirm('Create this archive?'))) {
    process.stdout.write('Cancelled.\n');
    return 0;
  }
  const excludes = [
    '.git',
    'node_modules',
    '.venv*',
    'venv',
    '.pytest_cache',
    '__pycache__',
    'dist',
    'coverage',
    '.env',
    '.env.*',
    '.npmrc',
    '.pypirc',
    'uploads',
    'data',
    'catalog',
    '.data',
    '.tmp',
    '*.pem',
    '*.key',
    '*.p12',
    '*.pfx',
    '*.secret*',
  ];
  const temp = await mkdtemp(path.join(out, '.cv-source-backup-'));
  const staged = path.join(temp, name);
  const stagedChecksum = staged + '.sha256';
  try {
    const args = ['-czf', staged, '-C', path.dirname(repo)];
    for (const e of excludes) args.push('--exclude=' + path.basename(repo) + '/' + e);
    for (const e of ['.env', '.env.*', '.npmrc', '.pypirc']) args.push('--exclude=*/' + e);
    args.push('--', path.basename(repo));
    const c = await run('tar', args);
    if (c !== 0) return c;
    await chmod(staged, 0o600);
    const digest = await sha256File(staged);
    await writeFile(stagedChecksum, digest + '  ' + name + '\n', { mode: 0o600, flag: 'wx' });
    let archivePublished = false;
    try {
      await link(staged, archive);
      archivePublished = true;
      await link(stagedChecksum, checksum);
    } catch (error) {
      if (archivePublished) await rm(archive, { force: true });
      throw error;
    }
    process.stdout.write(archive + '\n' + digest + '\n');
    return 0;
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}
/** Create an encrypted data archive with age or GPG; the destination must be external and creation is confirmed interactively. */
export async function dataBackup(source: string, args: readonly string[]): Promise<number> {
  let out =
    process.env.CV_DATA_BACKUP_DIR || path.join(os.homedir(), 'Backups/collectors-vault-data');
  let recipient = '';
  let gpg = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i] ?? '';
    if (a === '--output') {
      out = args[++i] ?? '';
      if (!out) throw new Error('--output requires a directory.');
    } else if (a === '--recipient') {
      recipient = args[++i] ?? '';
      if (!recipient) throw new Error('--recipient requires an age public recipient.');
    } else if (a === '--gpg') gpg = true;
    else if (a === '--help' || a === '-h') {
      process.stdout.write(
        'Usage: dw data-backup SOURCE_DIRECTORY [--output DIRECTORY] [--recipient AGE_RECIPIENT | --gpg]\n',
      );
      return 0;
    } else if (a.startsWith('--')) throw new Error('Unknown option: ' + a);
    else throw new Error('Only one source directory is supported.');
  }
  if (!source || !(await exists(source)))
    throw new Error(
      'Usage: dw data-backup SOURCE_DIRECTORY [--output DIRECTORY] --recipient AGE_RECIPIENT|--gpg',
    );
  if (Boolean(recipient) === gpg)
    throw new Error('Choose exactly one encryption mode: --recipient or --gpg.');
  const src = await realpath(source);
  if (!(await stat(src)).isDirectory()) throw new Error('Source must be a directory.');
  out = path.resolve(out);
  await mkdir(out, { recursive: true, mode: 0o700 });
  out = await realpath(out);
  await chmod(out, 0o700);
  if (out === src || out.startsWith(src + path.sep))
    throw new Error('Backup destination must be outside source directory.');
  const tool = gpg ? 'gpg' : 'age';
  if (!(await findExecutable(tool)))
    throw new Error(tool + ' is required; no installation attempted.');
  const stamp = new Date()
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}Z$/, 'Z');
  const base = path.basename(src);
  const raw = path.join(out, `${base}-data-${stamp}.tar.gz`);
  const encrypted = raw + (gpg ? '.gpg' : '.age');
  if (
    (await exists(encrypted)) ||
    (await exists(encrypted + '.sha256')) ||
    (await exists(encrypted + '.info'))
  )
    throw new Error('Backup target already exists: ' + encrypted);
  process.stdout.write(
    `Source: ${src}\nDestination: ${encrypted}\nEncryption: ${gpg ? 'GPG AES256' : 'age public key'}\nDefault exclusions: .git, node_modules, venvs, caches, .env*, private keys\n`,
  );
  if (!(await confirm('Create encrypted backup of this exact directory?'))) {
    process.stdout.write('Cancelled.\n');
    return 0;
  }
  const temp = await mkdtemp(path.join(out, '.cv-data-backup-'));
  try {
    const tar = await run('tar', [
      '-czf',
      path.join(temp, 'payload.tar.gz'),
      '--exclude=.git',
      '--exclude=*/.git',
      '--exclude=node_modules',
      '--exclude=*/node_modules',
      '--exclude=.venv*',
      '--exclude=*/.venv*',
      '--exclude=venv',
      '--exclude=*/venv',
      '--exclude=__pycache__',
      '--exclude=*/__pycache__',
      '--exclude=.pytest_cache',
      '--exclude=*/.pytest_cache',
      '--exclude=.env',
      '--exclude=.env.*',
      '--exclude=*/.env',
      '--exclude=*/.env.*',
      '--exclude=.npmrc',
      '--exclude=*/.npmrc',
      '--exclude=.pypirc',
      '--exclude=*/.pypirc',
      '--exclude=*.pem',
      '--exclude=*.key',
      '--exclude=*.p12',
      '--exclude=*.pfx',
      '--exclude=*.secret*',
      '-C',
      path.dirname(src),
      '--',
      base,
    ]);
    if (tar !== 0) return tar;
    const payload = path.join(temp, 'payload.tar.gz');
    const staged = path.join(temp, path.basename(encrypted));
    const c = gpg
      ? await run('gpg', ['--symmetric', '--cipher-algo', 'AES256', '--output', staged, payload])
      : await run('age', ['--recipient', recipient, '--output', staged, payload]);
    if (c !== 0) return c;
    await chmod(staged, 0o600);
    const digest = await sha256File(staged);
    const stagedChecksum = staged + '.sha256';
    const stagedInfo = staged + '.info';
    await writeFile(stagedChecksum, digest + '  ' + path.basename(encrypted) + '\n', {
      mode: 0o600,
      flag: 'wx',
    });
    await writeFile(
      stagedInfo,
      `created_at=${new Date().toISOString()}\nsource_directory=${src}\narchive_format=tar.gz\nencryption=${gpg ? 'gpg-symmetric-AES256' : 'age'}\nencrypted_file=${path.basename(encrypted)}\nchecksum_file=${path.basename(encrypted)}.sha256\n`,
      { mode: 0o600, flag: 'wx' },
    );
    let archivePublished = false;
    let checksumPublished = false;
    try {
      await link(staged, encrypted);
      archivePublished = true;
      await link(stagedChecksum, encrypted + '.sha256');
      checksumPublished = true;
      await link(stagedInfo, encrypted + '.info');
    } catch (error) {
      if (checksumPublished) await rm(encrypted + '.sha256', { force: true });
      if (archivePublished) await rm(encrypted, { force: true });
      throw error;
    }
    process.stdout.write('Encrypted backup created: ' + encrypted + '\n');
    return 0;
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}
/** Verify an optional checksum, decrypt to temporary storage, and list an encrypted archive without extracting it. */
export async function dataVerify(archive: string): Promise<number> {
  if (!archive || !(await exists(archive)))
    throw new Error('Usage: dw data-verify ENCRYPTED_ARCHIVE.age|.gpg');
  const ext = archive.endsWith('.age') ? 'age' : archive.endsWith('.gpg') ? 'gpg' : '';
  if (!ext) throw new Error('Unsupported archive extension. Expected .age or .gpg.');
  if (!(await findExecutable(ext))) throw new Error(ext + ' is required to test decryption.');
  process.stdout.write('Encrypted archive checksum:\n');
  const checksum = archive + '.sha256';
  if (await exists(checksum)) {
    await verifyChecksumSidecar(archive);
    process.stdout.write(path.basename(archive) + ': OK\n');
  } else {
    process.stdout.write(
      'WARNING: adjacent checksum file not found; cannot compare against a recorded digest.\n',
    );
    const digest = await sha256File(archive);
    process.stdout.write(digest + '  ' + archive + '\n');
  }
  const temp = await mkdtemp(path.join(os.tmpdir(), 'cv-data-verify-'));
  try {
    const payload = path.join(temp, 'payload.tar.gz');
    const c =
      ext === 'age'
        ? await run('age', ['--decrypt', '--output', payload, archive])
        : await run('gpg', ['--quiet', '--decrypt', '--output', payload, archive]);
    if (c !== 0) return c;
    const t = await runQuiet('tar', ['-tzf', payload]);
    if (t !== 0) return t;
    process.stdout.write(
      '[OK] checksum (if present), decryption, and tar listing all succeeded.\nThis validates readability, not application-level restoration.\n',
    );
    return 0;
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}
/** Reject traversal, absolute paths, links, and special members before archive extraction. */
export async function validateTarArchive(payload: string): Promise<number> {
  const validator = `import sys,tarfile\np=sys.argv[1]\ntry:\n with tarfile.open(p,"r:gz") as tf:\n  for m in tf.getmembers():\n   n=m.name.replace(chr(92),"/")\n   parts=n.split("/")\n   if not n or n in {".", "./"}: raise SystemExit("Archive root entry rejected: "+m.name)\n   if n.startswith("/") or (len(n)>1 and n[1]==":") or ".." in parts: raise SystemExit("Unsafe archive path rejected: "+m.name)\n   if m.issym() or m.islnk(): raise SystemExit("Link entry rejected: "+m.name)\n   if not (m.isfile() or m.isdir()): raise SystemExit("Special file entry rejected: "+m.name)\nexcept (tarfile.TarError,OSError,EOFError):\n print("Invalid or corrupt tar archive",file=sys.stderr)\n sys.exit(2)\n`;
  return run('python3', ['-c', validator, payload]);
}
/** Decrypt and validate an archive before extracting it to a separate restore-drill directory. */
export async function dataRestoreDrill(archive: string): Promise<number> {
  if (!archive || !(await exists(archive)))
    throw new Error('Usage: dw data-restore-drill ENCRYPTED_ARCHIVE.age|.gpg');
  const checksum = archive + '.sha256';
  if (await exists(checksum)) {
    await verifyChecksumSidecar(archive);
    process.stdout.write('[OK] SHA-256 checksum matches\n');
  } else
    process.stdout.write('WARNING: no adjacent checksum file; integrity comparison unavailable.\n');
  const ext = archive.endsWith('.age') ? 'age' : archive.endsWith('.gpg') ? 'gpg' : '';
  if (!ext) throw new Error('Expected .age or .gpg archive.');
  if (!(await findExecutable(ext))) throw new Error(ext + ' is required.');
  const temp = await mkdtemp(path.join(os.tmpdir(), 'cv-restore-drill-'));
  try {
    const payload = path.join(temp, 'payload.tar.gz');
    const c =
      ext === 'age'
        ? await run('age', ['--decrypt', '--output', payload, archive])
        : await run('gpg', ['--quiet', '--decrypt', '--output', payload, archive]);
    if (c !== 0) return c;
    const checked = await validateTarArchive(payload);
    if (checked !== 0) throw new Error('Archive safety validation failed; nothing was extracted.');
    const destRoot = path.resolve(
      process.env.CV_RESTORE_DRILL_DIR || path.join(os.homedir(), 'Restore-Drills'),
    );
    await mkdir(destRoot, { recursive: true, mode: 0o700 });
    const dest = path.join(destRoot, 'isolated-restore-' + Date.now());
    await mkdir(dest, { mode: 0o700 });
    let restoreComplete = false;
    try {
      const extract = await run('tar', ['-xzf', payload, '-C', dest]);
      if (extract !== 0) return extract;
      restoreComplete = true;
      process.stdout.write(
        'Isolated restore drill extracted to: ' +
          dest +
          '\nNothing was restored over your working checkout or production data.\n',
      );
      return 0;
    } finally {
      // A failed extraction must not leave a partial directory that looks like a completed restore.
      if (!restoreComplete) await rm(dest, { recursive: true, force: true });
    }
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}
