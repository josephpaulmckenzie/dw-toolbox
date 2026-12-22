#!/usr/bin/env node
/**
 * Command-line entry point. Keeps routing and process exit handling in one place; command implementations live in focused modules.
 */
import { syncProject, SyncError } from './core/sync.js';
import {
  statusCommand,
  preflightCommand,
  testCommand,
  releaseCheckCommand,
  gitCheckCommand,
  gitRecoveryCommand,
  configCheckCommand,
  vaultIntegrityCommand,
} from './commands/project.js';
import {
  snapshotCommand,
  backupVerifyCommand,
  cleanupPreview,
  cleanupSafe,
  nodeAudit,
  playwrightInfo,
  macBackup,
  macStartup,
  networkInfo,
  diskInfo,
  largeFiles,
  dockerInfo,
  piHealth,
} from './commands/system.js';
import {
  jsonReport,
  recoveryPlan,
  verifyCommand,
  deployCommand,
  noVncCommand,
  mcpCommand,
  toolkitSelfTest,
  runToolkitSuite,
} from './commands/special.js';
import { integrationAuditCommand } from './commands/integration-audit.js';
import { dalekCommand } from './commands/dalek.js';
import { angelCommand } from './commands/angel.js';
import { whisperCommand } from './commands/whisper.js';
import { tardisCommand } from './commands/tardis.js';
import { cybermanCommand } from './commands/cyberman.js';
import { doctorBossCommand } from './commands/doctor.js';
import { sonicCommand } from './commands/sonic.js';
import { masterCommand } from './commands/master.js';
import { lanCommand } from './commands/lan.js';
import { companionCommand } from './commands/companion.js';
import { completionCommand } from './commands/completion.js';
import { updateCommand } from './commands/update.js';
import { releaseCommand } from './commands/release.js';
import { versionCommand } from './commands/version.js';
import { commandAliases, resolveCommandAlias } from './commands/roster-aliases.js';
import { sourceBackup, dataBackup, dataVerify, dataRestoreDrill } from './commands/backup.js';
import {
  awsWhoami,
  awsAudit,
  awsStack,
  awsLambda,
  awsApi,
  awsIam,
  awsCost,
  awsChangeSet,
  awsDynamoBackup,
  awsBackupInventory,
  awsRecoveryInventory,
} from './commands/aws.js';

/**
 * Phase 1 + Phase 2 + Phase 3 namespaces: canonical two-word families. Members are
 * the second token; `dw git status` is the canonical spelling of the old
 * `dw status`, and `dw mac disk` of the old `dw disk`.
 */
const families: Readonly<Record<string, readonly string[]>> = {
  git: ['status', 'check', 'recovery', 'sync', 'release-check'],
  project: ['snapshot', 'test', 'preflight', 'verify', 'config-check', 'report'],
  test: ['self', 'integration', 'hardening'],
  backup: ['source', 'verify', 'recovery-plan'],
  data: ['backup', 'verify', 'restore-drill'],
  cleanup: ['preview', 'safe'],
  mac: ['disk', 'large-files', 'network', 'backup', 'startup'],
  node: ['audit'],
  aws: [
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
  ],
};

/**
 * Old one-word names are permanent aliases for the canonical two-word
 * names: they route identically, with no deprecation warning, and do not
 * inflate the 60 canonical leaf-command count. See `dw help aliases`.
 */
const legacyAliases: Readonly<Record<string, string>> = {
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

interface Invocation {
  command?: string;
  args: string[];
  familyHelp?: string;
  familyError?: string;
}

/**
 * Resolve argv to a canonical command name plus its arguments.
 *
 * `dw git` / `dw project` alone (or with --help) print family help;
 * an unknown family member is a usage error listing the members.
 * The `test` head collides with the old `dw test [PATH]` alias for
 * `project test`, so it resolves by the next token: `self`,
 * `integration`, or `hardening` select the test family, `--help`/`-h`
 * prints family help, and anything else (a path, flags, or nothing)
 * is the `project test` alias exactly as before. The `backup` head
 * collides the same way with the old `dw backup [PATH]` alias for
 * `backup source`: `source`, `verify`, or `recovery-plan` select the
 * backup family, `--help`/`-h` prints family help, and anything else
 * (a path or nothing) is the `backup source` alias exactly as before.
 * The `data`, `cleanup`, `mac`, `node`, and `aws` heads have no legacy
 * bare form, so alone they print family help like `git`/`project`.
 */
function resolveInvocation(argv: string[]): Invocation {
  const [rawCommand, ...rest] = argv;
  if (!rawCommand) return { args: [] };

  if (rawCommand === 'backup') {
    const member = rest[0];
    if (member && families.backup!.includes(member)) {
      return { command: `backup ${member}`, args: rest.slice(1) };
    }
    if (member === '--help' || member === '-h') {
      return { command: 'backup', args: rest, familyHelp: 'backup' };
    }
    return { command: 'backup source', args: rest };
  }

  if (rawCommand === 'test') {
    const member = rest[0];
    if (member && families.test!.includes(member)) {
      return { command: `test ${member}`, args: rest.slice(1) };
    }
    if (member === '--help' || member === '-h') {
      return { command: 'test', args: rest, familyHelp: 'test' };
    }
    return { command: 'project test', args: rest };
  }

  const members = families[rawCommand];
  if (members) {
    const member = rest[0];
    if (!member || member === '--help' || member === '-h' || member === 'help') {
      return { command: rawCommand, args: rest, familyHelp: rawCommand };
    }
    if (members.includes(member)) {
      return { command: `${rawCommand} ${member}`, args: rest.slice(1) };
    }
    return {
      command: rawCommand,
      args: rest,
      familyError:
        `Unknown dw ${rawCommand} command: ${member}\n` +
        `Members: ${members.map((name) => `dw ${rawCommand} ${name}`).join(', ')}\n` +
        `Run dw ${rawCommand} --help for the family catalog.\n`,
    };
  }

  const alias = legacyAliases[rawCommand];
  if (alias) return { command: alias, args: rest };
  return { command: resolveCommandAlias(rawCommand), args: rest };
}

const { command, args, familyHelp, familyError } = resolveInvocation(process.argv.slice(2));

const projectArgument = (): string => args[0] ?? process.env.CV_PROJECT_DIR ?? process.cwd();

/** A CLI route handler that resolves to the process exit code. */
type CommandHandler = () => Promise<number>;

const routes: Readonly<Record<string, CommandHandler>> = {
  'git status': () => statusCommand(projectArgument()),
  'project preflight': () => preflightCommand(projectArgument()),
  'project test': () => testCommand(projectArgument()),
  'git release-check': () => releaseCheckCommand(projectArgument()),
  'git check': () => gitCheckCommand(projectArgument()),
  'git recovery': () => gitRecoveryCommand(projectArgument()),
  'project config-check': () => configCheckCommand(projectArgument()),
  'vault-integrity': () => vaultIntegrityCommand(projectArgument()),

  doctor: () => doctorBossCommand(args),
  sonic: () => sonicCommand(args),
  master: () => masterCommand(args),
  companion: () => companionCommand(args),
  update: () => updateCommand(args),
  release: () => releaseCommand(args),
  completion: () => completionCommand(args),
  'project snapshot': () => snapshotCommand(projectArgument()),
  'backup verify': () => backupVerifyCommand(args[0] ?? ''),
  'cleanup preview': () => cleanupPreview(projectArgument()),
  'cleanup safe': () => cleanupSafe(projectArgument(), args.includes('--yes') ? true : undefined),
  'node audit': () => nodeAudit(projectArgument()),
  playwright: () => playwrightInfo(projectArgument()),
  'mac backup': () => macBackup(),
  'mac startup': () => macStartup(),
  'mac network': () => networkInfo(),
  'mac disk': () => diskInfo(),
  'mac large-files': () => largeFiles(args[0] ?? ''),
  docker: () => dockerInfo(),
  'pi-health': () => piHealth(args[0] ?? ''),

  'aws whoami': () => awsWhoami(),
  'aws audit': () => awsAudit(args[0]),
  'aws stack': () => awsStack(args[0] ?? '', args[1]),
  'aws lambda': () => awsLambda(args[0] ?? '', args[1]),
  'aws api': () => awsApi(args[0] ?? ''),
  'aws iam': () => awsIam(),
  'aws cost': () => awsCost(args[0]),
  'aws changeset': () => awsChangeSet(args[0] ?? '', args[1]),
  'aws dynamodb-backup': () => awsDynamoBackup(args[0] ?? '', args[1]),
  'aws backup-inventory': () => awsBackupInventory(args[0]),
  'aws recovery-inventory': () => awsRecoveryInventory(args[0]),

  'backup source': () => sourceBackup(projectArgument()),
  'data backup': () => dataBackup(args[0] ?? '', args.slice(1)),
  'data verify': () => dataVerify(args[0] ?? ''),
  'data restore-drill': () => dataRestoreDrill(args[0] ?? ''),

  'project report': () => jsonReport(projectArgument()),
  'backup recovery-plan': () => recoveryPlan(projectArgument()),
  'project verify': () => verifyCommand(args),
  deploy: () => deployCommand(args),
  novnc: () => noVncCommand(args),
  mcp: () => mcpCommand(args),
  'integration-audit': () => integrationAuditCommand(args),
  dalek: () => dalekCommand(args),
  angel: () => angelCommand(args),
  whisper: () => whisperCommand(args),
  tardis: () => tardisCommand(args),
  cyberman: () => cybermanCommand(args),
  lan: () => lanCommand(args),
  'test self': () => toolkitSelfTest(),
  'test integration': () => runToolkitSuite('integration'),
  'test hardening': () => runToolkitSuite('hardening'),
};

const helpRows = [
  ['git status [PATH]', 'Git branch, commit, worktree, and recent history'],
  ['project snapshot [PATH]', 'Write a timestamped local diagnostic report'],
  ['doctor [PATH] [--all]', 'The Doctor: prerequisites, roster checkup, --all cross-repo'],
  ['sonic scan|fix|<target>', 'Sonic screwdriver: numbered findings, fix with a yes each'],
  ['master list|enable|disable|notify', 'The Master: scheduler, roster jobs on time'],
  ['companion [--dry-run]', 'First-run onboarding: checks, host exports, master jobs, LAN pins'],
  ['update [--check]', 'Self-update this dw-toolbox checkout: pull, install, build, test'],
  ['release [patch|minor|major]', 'Cut a release: dry-run default, --yes to ship'],
  ['completion zsh|bash|install', 'Shell completion scripts + zsh install'],
  ['project test [PATH]', 'Run project checks in sequence'],
  ['project preflight [PATH]', 'Check repository readiness and prerequisites'],
  ['git release-check [PATH]', 'Review release readiness against origin/main'],
  ['git sync [PATH]', 'Fetch, rebase, run cc-update, and push'],
  ['project verify [OPTIONS]', 'Run pinned Linux verification and optional E2E'],
  ['deploy [OPTIONS]', 'Hand off to guarded deployment container'],
  ['git check [PATH]', 'Inspect Git state and whitespace'],
  ['git recovery [PATH]', 'Inspect reflog, stashes, and unreachable commits'],
  ['project config-check [PATH]', 'Validate JSON configuration files'],
  ['vault-integrity [PATH]', 'Inspect project layout and data paths'],
  ['aws whoami', 'Show active local AWS identity'],
  ['aws audit [REGION]', 'Read-only CloudFormation, Lambda, and S3 inventory'],
  ['aws stack STACK [REGION]', 'Inspect CloudFormation stack and events'],
  ['aws lambda FUNCTION [REGION]', 'Inspect Lambda configuration and log metadata'],
  ['aws api HTTPS_URL', 'Check an HTTPS endpoint'],
  ['aws iam', 'Inspect IAM account and role metadata'],
  ['aws cost [DAYS]', 'Query Cost Explorer for 1–90 days'],
  ['aws backup-inventory [REGION]', 'Inspect S3 and DynamoDB backup settings'],
  ['aws changeset NAME [REGION]', 'Inspect change set; never execute it'],
  ['aws recovery-inventory [REGION]', 'Inspect recovery capabilities'],
  ['aws dynamodb-backup TABLE [REGION]', 'Create a backup after interactive confirmation'],
  ['mac disk', 'Show filesystem capacity and selected cache sizes'],
  ['mac large-files [PATH]', 'Find large files; never deletes'],
  ['mac network', 'Run DNS and connectivity diagnostics'],
  ['docker', 'Inspect Docker and Colima status'],
  ['novnc ACTION', 'Manage the separate local noVNC desktop lab'],
  ['mcp ACTION', 'Manage MCP server, tunnel, and logs'],
  ['mac backup', 'Inspect Time Machine status and destinations'],
  ['mac startup', 'Inspect login items and LaunchAgents'],
  ['pi-health USER@HOST', 'Inspect Raspberry Pi over SSH'],
  ['tardis [--quiet] | back', 'Materialize the Cyberman setup: status board + Angel time travel'],
  ['cyberman [status|open|upgrade]', 'Cyberman device control: board, open, upgrade'],
  ['lan check|list|expect', 'LAN pinned devices: answering board, drift detection'],
  ['backup source [PATH]', 'Create a source archive'],
  ['backup verify ARCHIVE.tar.gz', 'Verify archive readability and checksum'],
  ['angel snapshot|list|verify|prune', "Weeping Angel backup snapshots — don't blink"],
  ['cleanup preview [PATH]', 'Preview eligible cache cleanup targets'],
  ['cleanup safe [PATH] [--yes]', 'Remove allowlisted caches after confirmation'],
  ['dalek scan|exterminate', 'Exterminate junk: scan reclaimable space, trash selected categories'],
  ['backup recovery-plan [PATH]', 'Write a recovery-readiness report'],
  ['data backup SOURCE [OPTIONS]', 'Create an encrypted local archive'],
  ['data verify ARCHIVE', 'Verify encrypted archive and checksum'],
  ['data restore-drill ARCHIVE', 'Restore into an isolated directory'],
  ['node audit [PATH]', 'Inspect Node/npm versions and dependency health'],
  ['playwright [PATH]', 'Inspect Playwright and browser setup'],
  ['project report [PATH]', 'Write a private JSON diagnostic report'],
  ['test self', 'Validate source or packaged CLI installation'],
  ['test integration', 'Run mocked command integration tests'],
  ['test hardening', 'Run archive, URL, and credential safety tests'],
  ['integration-audit [OPTIONS]', 'Run local and read-only integration diagnostics'],
  ['whisper scan|allow|allowed|disallow', 'Whisper Men secret scanner — type only, never values'],
] as const;

/** Print the full command catalog and common invocation rules. */
function usage(): void {
  const groups: [string, readonly string[]][] = [
    [
      'PROJECT & GIT',
      [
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
        'git check',
        'git recovery',
        'project config-check',
        'vault-integrity',
      ],
    ],
    [
      'AWS · INSPECTION & OPERATIONS',
      [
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
      ],
    ],
    [
      'MAC & SYSTEM',
      [
        'mac disk',
        'mac large-files',
        'mac network',
        'docker',
        'novnc',
        'mcp',
        'mac backup',
        'mac startup',
        'pi-health',
        'tardis',
        'cyberman',
        'lan',
      ],
    ],
    [
      'BACKUP & RECOVERY',
      [
        'backup source',
        'backup verify',
        'angel',
        'cleanup preview',
        'cleanup safe',
        'dalek',
        'backup recovery-plan',
        'data backup',
        'data verify',
        'data restore-drill',
      ],
    ],
    [
      'DIAGNOSTICS & TESTS',
      [
        'node audit',
        'playwright',
        'project report',
        'test self',
        'test integration',
        'test hardening',
        'integration-audit',
        'whisper',
      ],
    ],
  ];
  const lines = [
    'DW TOOLBOX — TYPESCRIPT CLI',
    '',
    'Usage: dw COMMAND [ARGUMENTS]',
    '       dw help [COMMAND]',
    '       dw COMMAND --help',
    '       dw --version',
    '       dw git|project|test|backup|data|cleanup|mac|node|aws --help   (command families)',
    '',
    'Project path resolution: explicit PATH, then CV_PROJECT_DIR, then current directory.',
    'Use -h or --help for command-specific usage.',
    '',
  ];
  for (const [heading, names] of groups) {
    lines.push(heading);
    for (const name of names) {
      const row = helpRows.find(([syntax]) => syntax === name || syntax.startsWith(name + ' '));
      if (row) lines.push(`  ${row[0].padEnd(34)} ${row[1]}`);
    }
    lines.push('');
  }
  lines.push(
    'IMPORTANT SAFETY NOTES',
    '  AWS inspection commands are read-only; aws dynamodb-backup creates a billable backup after confirmation.',
    '  deploy delegates to the guarded container workflow; it does not blindly deploy the current feature branch.',
    '  git sync rebases and pushes. Review the target repository before running it.',
    '  The original Bash cv-bash remains installed and unchanged. Doctor Who edition — formerly cv.',
    '  Old one-word names still work as permanent aliases — run dw help aliases for the full table.',
    '',
    'Examples:',
    '  dw git status ~/Documents/Code/collectors-vault',
    '  dw help git status',
    '  dw project verify --help',
    '  dw integration-audit --require-docker',
    '',
  );
  process.stdout.write(lines.join('\n'));
}

const detailedHelp: Readonly<Record<string, readonly string[]>> = {
  'git status': [
    'Usage: dw git status [PROJECT_PATH]',
    'Shows the selected repository branch, HEAD commit, working-tree changes, recent commits, Node/npm versions, and package scripts.',
    'PROJECT_PATH defaults to CV_PROJECT_DIR, then the current directory.',
    'Example: dw git status ~/Documents/Code/collectors-vault',
    'Alias: dw status (permanent).',
  ],
  'project snapshot': [
    'Usage: dw project snapshot [PROJECT_PATH]',
    'Writes a timestamped local diagnostic snapshot with repository, runtime, package-script, and disk information.',
    'Review the generated report before sharing it because it contains local environment details.',
    'Alias: dw snapshot (permanent).',
  ],
  doctor: [
    'Usage: dw doctor [PROJECT_PATH] [--all] [--quiet] [--no-animation]',
    'The Doctor is the boss command — everything goes through him. With a PROJECT_PATH, checks the local development environment and project prerequisites, including Node, npm, Git, Docker/Colima, AWS CLI, SAM, Python, Playwright, and toolkit container availability, exactly as before.',
    'With no path, runs that same prerequisite check for the default project (CV_PROJECT_DIR, then the current directory), then conducts the whole roster as one checkup: Cyberman systems answering, Dalek reclaimable junk, latest Weeping Angel snapshot and its age, and a Whisper sweep of the current directory when it is a git repo (finding count only, values never shown). Ends with the Doctor verdict: healthy means every system answering, a snapshot no older than a week, and no whispered secrets. Dalek junk is reported but never makes the verdict unhealthy.',
    'dw doctor --all adds a cross-repo summary of every git repo in ~/Documents/Code (DW_SONIC_CODE_ROOT overrides, same convention as sonic): branch, dirty count, behind/ahead upstream, no-remote/no-upstream/detached flags, and a totals line. --all takes no path; unknown flags exit 2. The verdict logic is unchanged by --all.',
    'Read-only and diagnostic; it does not install missing tools, delete junk, take snapshots, or modify cloud resources. Exit code is always 0, like the legacy doctor — the verdict line carries the health signal. No portrait: the Doctor is the boss, not an enemy.',
  ],
  sonic: [
    'Usage: dw sonic scan [SCOPE]',
    '       dw sonic fix [N|SCOPE]',
    '       dw sonic <target>',
    'Sonic screwdriver — point-and-buzz. The Doctor diagnoses; sonic acts. scan is read-only: numbered findings across git (every repo in ~/Documents/Code: dirty, behind/ahead, no remote, detached HEAD, whitespace), aws identity, system (Cyberman systems, LAN pinned-device drift, disk, Time Machine), backup (Angel snapshot age, Dalek junk), and diagnostics (Whisper count), each with severity, evidence, and the fix named. SCOPE is git|aws|system|backup|diagnostics or a repo name; bare scan covers everything. Exit 0 when clean, 1 when findings exist.',
    'fix re-scans, then walks findings with a per-item yes/no, delegating to existing safe actions only: dw git sync, dw angel snapshot, dw dalek exterminate (dry-run preview first, Trash only), dw cyberman upgrade. A dirty-repo finding offers a guided commit instead of no fix: changed files listed, Whisper pre-check on the repo (effective findings, allowlist respected; any finding aborts with locations, nothing staged), your typed commit message (empty aborts), git add -A + commit, then a separate yes/no push prompt (current branch to its upstream only; detached HEAD / no upstream refuses the push). Non-TTY prints the exact guided-commit commands and changes nothing. fix N acts on numbered finding N from a fresh scan and refuses if it no longer matches. Other mutating fixes need a terminal yes; non-TTY refuses with a clear message.',
    'dw sonic <target> points at one thing — a repo name, angel, dalek, cyberman, tardis, whisper, doctor, or lan — diagnoses just that, and offers its fixes on the spot. The system category also carries one aggregated LAN finding (pinned-device drift / not answering) when dw lan check is not clean; LAN drift is point-only, never auto-fixed. Unknown target/scope exits 2 listing valid scopes and targets.',
    'Never auto-fixed: secrets (sonic only points), AWS/cloud changes, force-push, merge, permanent delete. Sonic never commits without your typed message and never pushes without its own yes. Angel snapshots taken by sonic still run the Whisper secret pre-scan and ask an extra explicit yes if the source whispers. Repo root defaults to ~/Documents/Code (DW_SONIC_CODE_ROOT). Portrait in help only; sonic runs clean, no sound or animation.',
  ],
  master: [
    'Usage: dw master list',
    '       dw master enable <job> [--daily HH:MM|--weekly DAY HH:MM|--every Nh] [--force-secrets]',
    '       dw master disable <job>',
    '       dw master run <job> [--scheduled]',
    '       dw master log [job]',
    '       dw master notify on|off|status [--endpoint URL]',
    '       dw master notify test',
    'The Master — scheduler. Always watching, always scheming; the drums are a heartbeat schedule. The Doctor diagnoses, sonic fixes, the Master makes the roster do its jobs on time. Jobs are an allowlist only (angel-snapshot, dalek-scan, whisper-scan, doctor-checkup, sonic-scan) — no arbitrary commands and no scheduled git sync/push ever.',
    'enable writes ~/Library/LaunchAgents/com.joseph.dw-master.<job>.plist and launchctl-bootstraps it, printing exactly what will run and when. Nothing is enabled by default or by the installer. disable boots the agent out and removes the plist. run executes a job now in the foreground (the LaunchAgent invokes the same path with --scheduled). list shows schedule, enabled state, and last run/result; log tails run history.',
    'angel-snapshot is the only scheduled mutating job, and its Whisper secret pre-scan still applies: a scheduled snapshot aborts if the source whispers, unless the job was enabled with --force-secrets explicitly (recorded in config). dalek-scan is report-only on schedule, never exterminate. State lives in ~/Library/Application Support/dw-toolbox/master.json (0600), logs in ~/Library/Logs/dw-toolbox/master-<job>.log. Portrait in help only; runs clean.',
    'notify is opt-in, OFF by default: dw master notify on --endpoint URL stores an explicit endpoint in the master config (no default/guessed phone endpoint — the CybermanWatch phone API has no notify route yet, so a phone-side endpoint is still needed for real watch delivery). Scheduled runs with findings / a non-clean result POST JSON {job, verdict, counts, exitCode, summary, timestamp}; clean and manual runs send nothing. Token only from DW_NOTIFY_TOKEN (Bearer, never stored/logged/printed). TLS verification on by default; the pinned self-signed phone certificate needs explicit DW_NOTIFY_INSECURE=1 (rejectUnauthorized: false, warned in status). 5s timeout; missing endpoint/token or a failed POST appends the payload to ~/Library/Logs/dw-toolbox/master-notify.jsonl and logs a line — notify failure never fails the job. dw master notify test sends a test payload only when run explicitly.',
  ],
  companion: [
    'Usage: dw companion [--dry-run]',
    'First-run onboarding for a fresh clone of the public dw-toolbox repo. Checks Node >= 24, git present, and the dw test self route, explains the DW_TARDIS_PHONE_HOST / DW_TARDIS_SERVER_HOST / DW_TARDIS_MAC_AGENT_HOST LAN host exports, then offers setup one item at a time, each needing its own terminal yes: append missing exports to ~/.zprofile (prompted values with dw lan pin defaults; existing export lines are never overwritten or duplicated), enable Master scheduler jobs chosen from the allowlist (delegated to dw master enable), and pin LAN devices (delegated to dw lan expect).',
    'Non-TTY runs and --dry-run print the plan only and change nothing. Companion never commits, pushes, or enables a schedule by itself. Exit 0 when the walkthrough completes (failed checks are reported, not fatal); unknown arguments exit 2. TARDIS-door portrait in help only; runs clean.',
  ],
  update: [
    'Usage: dw update [--check]',
    'Self-update the dw-toolbox checkout this dw is running from, located via the realpath of the running CLI (the ~/bin/dw symlink resolves into the checkout) and verified by package.json name "dw-toolbox" plus a git worktree top level — a packaged install or any other tree is a clear error.',
    'Refuses a dirty worktree (change count reported, exit 1; never stashes, forces, or commits for you). On a clean tree it fetches, and when behind its upstream runs git pull --rebase, npm ci --ignore-scripts, npm run build, and dw test self on the new build, printing version and commit before and after. Already current skips the rest. --check fetches and reports behind/ahead only, changing nothing. Unknown arguments exit 2. No portrait; runs clean.',
  ],
  release: [
    'Usage: dw release [patch|minor|major] [--yes]',
    'Cut a dw-toolbox release from the checkout this dw is running from, located like dw update (realpath of the running CLI, package.json name "dw-toolbox", git worktree top level). Dry-run is the DEFAULT: dw release prints the plan — current version -> next (patch unless minor/major is named), tag vX.Y.Z, every step, and any blockers — and changes nothing.',
    'dw release --yes does it for real: terminal plus typed confirmation (the exact next version, its v-prefixed tag, or RELEASE), refusing a dirty worktree, detached HEAD, missing upstream, behind/diverged upstream (after a fresh fetch), and an existing tag local or remote. Steps: bump package.json (+ package-lock.json root version fields), npm run check, commit "Release vX.Y.Z", annotated tag, push branch + tag together, never force. A mid-way failure reports the exact state and recovery commands. Unknown arguments exit 2. No portrait; runs clean.',
  ],
  completion: [
    'Usage: dw completion zsh',
    '       dw completion bash',
    '       dw completion install',
    'Shell completion for dw. dw completion zsh and dw completion bash print a completion script covering canonical commands, families and members, permanent aliases, roster subcommands, Master jobs, and LAN device names.',
    'dw completion install writes the zsh script to ~/.zsh/completions/_dw atomically and prints the fpath/compinit snippet to add to ~/.zshrc by hand — it never edits ~/.zshrc itself. Unknown arguments exit 2.',
  ],
  'project test': [
    'Usage: dw project test [PROJECT_PATH]',
    'Runs the project validation sequence configured by the toolkit. It may install locked dependencies if the project dependency directory is missing.',
    'Alias: dw test [PROJECT_PATH] (permanent). Note dw test self|integration|hardening are the test family; dw test --help shows that family.',
  ],
  'project preflight': [
    'Usage: dw project preflight [PROJECT_PATH]',
    'Checks repository cleanliness, required project files and scripts, Node version pinning, and Git whitespace before release work.',
    'Alias: dw preflight (permanent).',
  ],
  'git release-check': [
    'Usage: dw git release-check [PROJECT_PATH]',
    'Fetches origin refs and reviews the current branch against origin/main. It does not merge, push, tag, or deploy.',
    'Alias: dw release-check (permanent).',
  ],
  'git sync': [
    'Usage: dw git sync [PROJECT_PATH]',
    'Fetches origin, rebases the current branch onto origin/main, runs cc-update, and pushes. Requires a clean working tree and a valid origin remote.',
    'WARNING: This changes Git history and pushes to the remote. Inspect dw git status and dw git release-check first.',
    'Alias: dw sync (permanent).',
  ],
  'project verify': [
    'Usage: dw project verify [PROJECT_PATH] [OPTIONS]',
    'Runs the pinned Linux verification workflow using the configured Colima/Docker environment. PROJECT_PATH or --repo PATH / -C PATH selects the repository; --browser, --skip-check, --skip-build, --skip-e2e, --staging-smoke, and --set-project are documented by dw project verify --help, which the command itself prints.',
    'Alias: dw verify (permanent).',
  ],
  deploy: [
    'Usage: dw deploy [cv-deploy options]',
    'Forwards arguments to cv-deploy inside the configured CV Toolkit container (default: cv-toolkit-deploy). The container performs branch validation, CloudFormation review, exact change-set approval, execution, and health checks.',
    'Examples: dw deploy --help | dw deploy --resume CHANGE_SET_NAME',
    'This command can initiate a cloud deployment only through the guarded container workflow.',
  ],
  'git check': [
    'Usage: dw git check [PROJECT_PATH]',
    'Reports branch and working-tree state, tracked diff summaries, whitespace errors, and untracked non-ignored files. Read-only.',
    'Alias: dw git-check (permanent).',
  ],
  'git recovery': [
    'Usage: dw git recovery [PROJECT_PATH]',
    'Inspects local branches, stashes, reflog entries, and unreachable commits to help recover Git work. Does not reset, prune, or update refs.',
    'Alias: dw git-recovery (permanent).',
  ],
  'project config-check': [
    'Usage: dw project config-check [PROJECT_PATH]',
    'Parses JSON configuration files while excluding dependency and build-output directories. Does not rewrite files.',
    'Alias: dw config-check (permanent).',
  ],
  'vault-integrity': [
    'Usage: dw vault-integrity [PROJECT_PATH]',
    'Checks expected repository files, candidate data directories and sizes, package scripts, and secret-like tracked filenames. It reports names only, not secret values.',
  ],
  'aws dynamodb-backup': [
    'Usage: dw aws dynamodb-backup TABLE_NAME [REGION]',
    'Creates an on-demand DynamoDB backup after interactive confirmation. Verify the AWS account, region, table, and potential backup cost before approving.',
    'Alias: dw aws-dynamodb-backup (permanent).',
  ],
  'cleanup preview': [
    'Usage: dw cleanup preview [PROJECT_PATH]',
    'Previews only the allowlisted Python cache directories eligible for cleanup. Removes nothing.',
    'Alias: dw cleanup-preview (permanent).',
  ],
  'cleanup safe': [
    'Usage: dw cleanup safe [PROJECT_PATH] [--yes]',
    'Removes only allowlisted __pycache__, .pytest_cache, and .mypy_cache directories. Without --yes, asks for confirmation. Never targets project data, uploads, .tmp, node_modules, or dist.',
    'Alias: dw cleanup-safe (permanent).',
  ],
  'data backup': [
    'Usage: dw data backup SOURCE_DIRECTORY [--output DIRECTORY] [--recipient AGE_RECIPIENT | --gpg]',
    'Creates an encrypted archive using age or GPG. Exactly one encryption mode is required. The destination must be outside the source directory.',
    'Example: dw data backup ./data --recipient age1... --output ~/Backups',
    'Alias: dw data-backup (permanent).',
  ],
  'data verify': [
    'Usage: dw data verify ENCRYPTED_ARCHIVE.age|.gpg',
    'Checks an adjacent checksum when present, tests decryption, and validates tar readability. Does not restore data.',
    'Alias: dw data-verify (permanent).',
  ],
  'data restore-drill': [
    'Usage: dw data restore-drill ENCRYPTED_ARCHIVE.age|.gpg',
    'Decrypts and extracts an archive into a new isolated directory under ~/Restore-Drills. Rejects unsafe archive paths and does not overwrite the live project.',
    'Alias: dw data-restore-drill (permanent).',
  ],
  'integration-audit': [
    'Usage: dw integration-audit [--require-docker] [--require-aws] [--restore-archive FILE]',
    'Runs local checks plus read-only MCP, Docker, and AWS diagnostics. Optionally performs an isolated encrypted-backup restore drill.',
    '--require-docker makes Docker availability mandatory. --require-aws makes AWS identity/permissions mandatory. --restore-archive FILE adds an isolated restore drill.',
    'Does not start or stop services, modify AWS resources, change Git state, or deploy.',
  ],

  'aws whoami': [
    'Usage: dw aws whoami',
    'Displays the active AWS profile, configured region, caller identity, and effective credential-provider configuration.',
    'Read-only; does not print access-key or secret-key values.',
    'Alias: dw aws-whoami (permanent).',
  ],
  'aws audit': [
    'Usage: dw aws audit [REGION]',
    'Lists caller identity, selected CloudFormation stacks, up to 50 Lambda functions, and S3 bucket names.',
    'REGION defaults to AWS_REGION, then AWS_DEFAULT_REGION, then us-east-2. S3 bucket listing is account-wide. Read-only.',
    'Alias: dw aws-audit (permanent).',
  ],
  'aws stack': [
    'Usage: dw aws stack STACK_NAME [REGION]',
    'Describes one CloudFormation stack, including status, reason, outputs, parameters, and up to 25 recent events.',
    'REGION defaults to AWS_REGION, then AWS_DEFAULT_REGION, then us-east-2. Read-only; does not execute change sets.',
    'Alias: dw aws-stack (permanent).',
  ],
  'aws lambda': [
    'Usage: dw aws lambda FUNCTION_NAME [REGION]',
    'Displays Lambda runtime, handler, role, timeout, memory, state, update status, modification time, and environment variable names only.',
    'Also lists up to five recent CloudWatch log-stream metadata entries when permitted. Log contents and environment values are not retrieved.',
    'Alias: dw aws-lambda (permanent).',
  ],
  'aws api': [
    'Usage: dw aws api HTTPS_URL',
    'Makes a bounded HTTPS request (20-second timeout), follows HTTPS-only redirects, and reports HTTP status, elapsed time, and effective URL.',
    'Rejects non-HTTPS URLs and URLs containing embedded credentials.',
    'Alias: dw aws-api (permanent).',
  ],
  'aws iam': [
    'Usage: dw aws iam',
    'Inspects caller identity, IAM account summary, up to 100 role names, and up to 100 locally managed policy metadata records.',
    'Does not retrieve policy documents, credentials, access keys, or modify IAM.',
    'Alias: dw aws-iam (permanent).',
  ],
  'aws cost': [
    'Usage: dw aws cost [DAYS]',
    'Queries AWS Cost Explorer for monthly unblended service costs over the preceding lookback window.',
    'DAYS defaults to 30 and must be an integer from 1 through 90. Cost Explorer data may lag. Read-only billing query.',
    'Alias: dw aws-cost (permanent).',
  ],
  'aws backup-inventory': [
    'Usage: dw aws backup-inventory [REGION]',
    'Inspects S3 bucket versioning and lifecycle metadata, then checks DynamoDB point-in-time recovery status for tables in the selected region.',
    'REGION defaults to AWS_REGION, then AWS_DEFAULT_REGION, then us-east-2. Does not change backup settings.',
    'Alias: dw aws-backup-inventory (permanent).',
  ],
  'aws changeset': [
    'Usage: dw aws changeset CHANGE_SET_NAME [REGION]',
    'Describes a CloudFormation change set and reports proposed actions, resource types, replacement indicators, and execution status.',
    'REGION defaults to AWS_REGION, then AWS_DEFAULT_REGION, then us-east-2. Never executes or approves the change set.',
    'Alias: dw aws-changeset (permanent).',
  ],
  'aws recovery-inventory': [
    'Usage: dw aws recovery-inventory [REGION]',
    'Inspects DynamoDB point-in-time recovery windows, AWS Backup vault recovery points, and S3 bucket versioning.',
    'REGION defaults to AWS_REGION, then AWS_DEFAULT_REGION, then us-east-2. Read-only inventory.',
    'Alias: dw aws-recovery-inventory (permanent).',
  ],
  'mac disk': [
    'Usage: dw mac disk',
    'Reports filesystem capacity and selected local cache-directory sizes to help identify storage pressure.',
    'Read-only; does not delete or modify files.',
    'Alias: dw disk (permanent).',
  ],
  'mac large-files': [
    'Usage: dw mac large-files [ROOT_DIRECTORY]',
    'Finds regular files larger than 100 MB below ROOT_DIRECTORY and reports sizes for up to 30 matches.',
    'ROOT_DIRECTORY defaults to the user home directory. Read-only.',
    'Alias: dw large-files (permanent).',
  ],
  'mac network': [
    'Usage: dw mac network',
    'Runs local DNS and network connectivity diagnostics and prints relevant macOS network configuration.',
    'Diagnostic only; it does not change network settings.',
    'Alias: dw network (permanent).',
  ],
  docker: [
    'Usage: dw docker',
    'Reports Docker client/server versions, active context, engine platform/resources, Colima status when present, containers, and images.',
    'Read-only. Does not start, stop, build, pull, or remove containers or images.',
  ],
  novnc: [
    'Usage: dw novnc {start|stop|restart|status|open|logs|config|password|shell}',
    'Manages the separate local noVNC lab at CV_NOVNC_LAB_DIR or ~/Documents/Code/novnc-lab.',
    'start/stop/restart change container state; status/logs inspect; open launches the local browser page; config redacts values; password securely prompts to update the VNC password; shell opens an interactive container shell.',
  ],
  mcp: [
    'Usage: dw mcp {start|stop|status|restart}',
    'Controls the local MCP server and tunnel using installed ~/bin/cv-mcp and ~/bin/cv-mcp-stop helpers.',
    'status is read-only. start, stop, and restart launch or terminate local processes and may open or close Terminal log tabs.',
  ],
  'mac backup': [
    'Usage: dw mac backup',
    'Inspects macOS Time Machine backup status, configured destinations, and available backup information.',
    'Read-only; does not start, stop, or delete backups.',
    'Alias: dw mac-backup (permanent).',
  ],
  'mac startup': [
    'Usage: dw mac startup',
    'Inventories macOS login items and LaunchAgents relevant to startup behavior.',
    'Read-only; does not enable, disable, load, unload, or remove startup items.',
    'Alias: dw mac-startup (permanent).',
  ],
  'pi-health': [
    'Usage: dw pi-health USER@HOST',
    'Connects over SSH in batch mode with an eight-second connection timeout and reports OS, uptime/load, disk, memory, Motion service/journal, Tailscale status, and camera device nodes.',
    'Requires SSH access and configured key-based authentication. Inspection only; does not restart services or change the Pi.',
  ],
  'backup source': [
    'Usage: dw backup source [PROJECT_PATH]',
    'Creates a timestamped source archive for the selected project, excluding dependency/build/cache directories and common credential files.',
    'PROJECT_PATH defaults to CV_PROJECT_DIR, then the current directory. Protect the resulting archive as project data.',
    'Alias: dw backup [PROJECT_PATH] (permanent). Note dw backup source|verify|recovery-plan are the backup family; dw backup --help shows that family.',
  ],
  'backup verify': [
    'Usage: dw backup verify ARCHIVE.tar.gz',
    'Checks that the source archive is readable and validates its checksum sidecar when present.',
    'Read-only verification; does not extract or overwrite files.',
    'Alias: dw backup-verify (permanent).',
  ],
  'backup recovery-plan': [
    'Usage: dw backup recovery-plan [PROJECT_PATH]',
    'Writes a private recovery-readiness report covering local project/Git state and available recovery context.',
    'Does not read .env contents, secret values, catalog records, or database items. Does not create backups or modify cloud resources.',
    'Alias: dw recovery-plan (permanent).',
  ],
  'node audit': [
    'Usage: dw node audit [PROJECT_PATH]',
    'Reports Node.js/npm versions, installed top-level dependency health, and the production dependency audit.',
    'Runs npm ls and npm audit --omit=dev. Does not update dependencies or rewrite lockfiles.',
    'Alias: dw node-audit (permanent).',
  ],
  playwright: [
    'Usage: dw playwright [PROJECT_PATH]',
    'Inspects Python and Playwright availability and reports project E2E runner usage when present.',
    'Diagnostic only; does not install browsers, packages, or system dependencies.',
  ],
  'project report': [
    'Usage: dw project report [PROJECT_PATH]',
    'Writes a private JSON diagnostic report with selected local environment, runtime, Git, and project metadata.',
    'Review the report before sharing. It is not a database backup and does not include secret values.',
    'Alias: dw report-json (permanent).',
  ],
  'test self': [
    'Usage: dw test self',
    'In a source checkout, checks CLI registration and runs the focused integration and hardening suites. In a packaged install, validates all 60 command help routes without requiring source or test files.',
    'The separate test integration and test hardening commands require a source checkout; packaged installs exclude test files.',
    'Alias: dw self-test (permanent).',
  ],
  'test integration': [
    'Usage: dw test integration',
    'Runs the focused mocked command integration test file through Vitest.',
    'Requires a DW Toolbox source checkout; packaged installs exclude test files and return a clear source-checkout-required message. No live service or cloud integration is invoked.',
    'Alias: dw integration-test (permanent).',
  ],
  whisper: [
    'Usage: dw whisper scan [PATH]',
    '       dw whisper allow <file:line|path> [--reason TEXT]',
    '       dw whisper allowed',
    '       dw whisper disallow <file:line|path>',
    'Whisper Men secret scanner. Scans PATH (default current directory) for leaked Telegram bot tokens, AWS keys, GitHub/Slack/OpenAI-style tokens, private key headers, and generic token/password assignments.',
    'Reports file:line and secret type only — secret values are never printed. Skips node_modules, .git, dist, and basic .gitignore entries. Exits nonzero when effective findings exist.',
    'allow records a known false positive: file:line stores only the sha256 of that line, so a changed line alerts again as a stale allowance; a path with no :line allows the whole file (broader — warned). allowed lists entries; disallow removes one. Allowlist: ~/Library/Application Support/dw-toolbox/whisper-allow.json (0600, DW_WHISPER_ALLOW_CONFIG overrides); nothing seeded, corrupt config errors loudly. Doctor/sonic/Angel/Master use effective findings with the suppressed count reported.',
    'Aliases: dw whisperman, dw whispermen.',
  ],
  tardis: [
    'Usage: dw tardis [--no-sound] [--no-animation] [--quiet]',
    '       dw tardis back [NAME]',
    'The TARDIS materializes the whole Cyberman setup: the police box fades in with a synthesized wheeze-and-groan, then a status board checks Command Center and the CybermanMac agent on this Mac, the Moto G CybermanWatch phone API, and the iPhone 7 CybermanServer. Read-only reachability checks with short timeouts; devices that do not answer are reported, never fatal. --no-sound, --no-animation, and --quiet tame the entrance; non-TTY output is always quiet.',
    'dw tardis back [NAME] is time travel: it lists Weeping Angel snapshots and prints dry-run restore instructions for the latest or named snapshot. It never extracts or overwrites anything.',
    'LAN hosts default to example addresses (phone 192.168.1.80, server 192.168.1.82) and can be overridden with DW_TARDIS_PHONE_HOST and DW_TARDIS_SERVER_HOST.',
  ],
  cyberman: [
    'Usage: dw cyberman [status] [--no-animation] [--quiet]',
    '       dw cyberman open',
    '       dw cyberman upgrade',
    'Cyberman device control. dw cyberman [status] prints DELETE. DELETE. and lands a status board for Command Center and the CybermanMac agent on this Mac, the Moto G CybermanWatch phone API, and the iPhone 7 CybermanServer. Read-only reachability checks with short timeouts; systems that do not answer are reported, never fatal. No sound, no art on run — the Cyberman portrait shows in help only. --no-animation and --quiet are still accepted.',
    'dw cyberman open opens the Command Center dashboard in the default browser and prints its URL.',
    'dw cyberman upgrade is MUTATING: it runs ~/bin/cc-update, the Command Center updater, streaming its output and propagating its exit code. If cc-update is not installed, it says so and does nothing.',
    'LAN hosts default to example addresses (phone 192.168.1.80, server 192.168.1.82), reuse the DW_TARDIS_* env vars, and accept DW_CYBERMAN_* as a fallback. Alias: dw cybermen.',
  ],
  lan: [
    'Usage: dw lan [check] [--json]',
    '       dw lan list [--json]',
    '       dw lan expect <name> <ip> [mac]',
    'LAN check — are the pinned devices still at their pinned addresses? dw lan alone is dw lan check: a board of known devices at their expected IPs (Mac agent TCP 8765, Moto G phone API TCP 8770, AiDot bulb ARP + ping, iPhone 7 server TCP 8000, gateway ping / TCP 80), read-only with 1.5s probe timeouts. Drift is flagged when the ARP MAC at the expected IP mismatches the recorded MAC, the recorded MAC is found at a different IP in the ARP table, or a DW_TARDIS_* export disagrees with a pinned config address. Exit 0 when all are answering with no drift, 1 otherwise; --json for machine output. No automatic fix — the board points at the router reservation / private Wi-Fi MAC and prints the dw lan expect + export updates to run by hand.',
    'dw lan list shows the effective pins and where each came from. dw lan expect <name> <ip> [mac] pins a device (mac, moto, bulb, iphone, gateway, or a new lowercase name; optional recorded MAC enables ARP drift detection), writing ~/Library/Application Support/dw-toolbox/lan.json atomically at mode 0600; bad name/IP/MAC exits 2.',
    "Expected addresses resolve config file first, then DW_TARDIS_PHONE_HOST / DW_TARDIS_SERVER_HOST / DW_TARDIS_MAC_AGENT_HOST, then the built-in defaults — Joseph's pinned map (192.168.254.79 Mac, .80 Moto G, .82 bulb, .86 iPhone 7, .254 gateway), editable via dw lan expect. DW_LAN_CONFIG overrides the config path. Not a roster command: no portrait. dw network stays the mac network diagnostics alias.",
  ],
  angel: [
    'Usage: dw angel snapshot [PATH] [--force-secrets]',
    '       dw angel list',
    '       dw angel verify [NAME]',
    '       dw angel restore [NAME]',
    '       dw angel prune [--keep N] [--yes]',
    "Weeping Angels backup snapshots — don't blink. snapshot creates a timestamped tar.gz of PATH (default ~/Documents/Code) in ~/Documents/Archive/angel-snapshots/ with a manifest (file count, bytes, sha256), excluding node_modules/dist/.next/coverage/.cache and keeping Git history. Before archiving, a Whisper secret pre-scan runs over the source: if possible secrets are found, it warns with the count (values never shown) and requires an explicit yes, because snapshots are unencrypted; non-interactive runs abort unless --force-secrets is given.",
    'list shows snapshots newest first. verify checks the latest or named snapshot checksum and archive readability. restore is dry-run only: it prints the exact extract command into a new folder and never overwrites anything. prune keeps the newest N snapshots (default 4, --keep N with N >= 1) and moves older archive+manifest pairs to the Trash: dry-run by default listing name/date/size, --yes actually trashes (never permanent delete), and the newest snapshot is never pruned. The snapshot directory resolves like list (DW_ANGEL_DIR overrides); Trash is ~/.Trash (DW_TRASH_DIR overrides).',
    'Alias: dw angels.',
  ],
  dalek: [
    'Usage: dw dalek scan',
    '       dw dalek exterminate [--screenshots] [--downloads] [--duplicates] [--caches] [--yes]',
    'Dalek is the DW Toolbox cleanup command. scan is a read-only report of Desktop screenshots, old Downloads installers/archives, duplicate files, caches, Trash size, large files, and total reclaimable space.',
    'exterminate moves selected junk to the macOS Trash, never permanent delete. It is a dry run unless --yes is given; with no category flags all categories are selected.',
    'Safety: never touches ~/Documents/Code, ~/Documents/Archive, or the photo library. Duplicates keep the newest copy and Downloads younger than 7 days are skipped.',
    'Alias: dw daleks.',
  ],
  'test hardening': [
    'Usage: dw test hardening',
    'Runs the focused archive, URL, credential-redaction, and other hardening test file through Vitest.',
    'Requires a DW Toolbox source checkout; packaged installs exclude test files and return a clear source-checkout-required message. No live service or cloud integration is invoked.',
    'Alias: dw hardening-test (permanent).',
  ],
};

/** Print one command family's member catalog. */
function printFamilyHelp(head: string): void {
  const lines = [`Usage: dw ${head} COMMAND [ARGUMENTS]`, '', `${head} commands:`];
  for (const member of families[head]!) {
    const name = `${head} ${member}`;
    const row = helpRows.find(([syntax]) => syntax === name || syntax.startsWith(name + ' '));
    if (row) lines.push(`  dw ${row[0].padEnd(30)} ${row[1]}`);
  }
  lines.push('');
  if (head === 'backup') {
    lines.push(
      'Note: dw backup [PATH] is the permanent alias for dw backup source [PATH]',
      '(create a source archive); dw backup --help shows this family instead.',
      'For backup source help: dw backup source --help.',
    );
  } else if (head === 'test') {
    lines.push(
      'Note: dw test [PATH] is the permanent alias for dw project test [PATH]',
      '(run the project checks); dw test --help shows this family instead.',
      'For project test help: dw project test --help.',
    );
  } else {
    lines.push('Old one-word names still work as permanent aliases — see dw help aliases.');
  }
  lines.push('');
  process.stdout.write(lines.join('\n'));
}

/** Print the old-name -> canonical-name alias table (`dw help aliases`). */
function printAliases(): void {
  const lines = [
    'DW TOOLBOX — COMMAND ALIASES',
    '',
    'Old names are permanent aliases: they route identically to the canonical',
    'two-word names, with no deprecation warning, and do not add to the',
    '60 canonical leaf commands.',
    '',
  ];
  for (const [oldName, canonical] of Object.entries(legacyAliases)) {
    lines.push(`  dw ${oldName.padEnd(20)} -> dw ${canonical}`);
  }
  lines.push('', 'Roster aliases:', '');
  for (const [oldName, canonical] of Object.entries(commandAliases)) {
    lines.push(`  dw ${oldName.padEnd(20)} -> dw ${canonical}`);
  }
  lines.push('');
  process.stdout.write(lines.join('\n'));
}

/** Print a useful command reference with actual options and safety boundaries. */
function printCommandHelp(name: string): boolean {
  const row = helpRows.find(([syntax]) => syntax === name || syntax.startsWith(name + ' '));
  if (!row) return false;
  const details = detailedHelp[name];
  if (!details) throw new Error('Missing detailed help for registered command: ' + name);
  process.stdout.write(details.join('\n\n') + '\n');
  return true;
}

/** Resolve the requested command, preserve command-owned help parsing, and normalize failures. */
async function dispatch(): Promise<number> {
  if (familyError) {
    process.stderr.write(familyError);
    return 2;
  }
  if (familyHelp) {
    printFamilyHelp(familyHelp);
    return 0;
  }
  if (!command || ['--help', '-h'].includes(command)) {
    usage();
    return 0;
  }
  if (['--version', '-V', 'version'].includes(command)) {
    return versionCommand();
  }

  if (command === 'help') {
    if (!args[0]) {
      usage();
      return 0;
    }
    if (args[0] === 'aliases') {
      printAliases();
      return 0;
    }
    let topic: string;
    const headMembers = families[args[0]];
    if (headMembers) {
      if (!args[1]) {
        printFamilyHelp(args[0]);
        return 0;
      }
      if (!headMembers.includes(args[1])) {
        process.stderr.write(
          `Unknown help topic: dw ${args[0]} ${args[1]}\n` +
            `Members: ${headMembers.map((name) => `dw ${args[0]} ${name}`).join(', ')}\n`,
        );
        return 2;
      }
      topic = `${args[0]} ${args[1]}`;
    } else {
      topic = legacyAliases[args[0]] ?? resolveCommandAlias(args[0]);
    }
    if (topic === 'project verify') return verifyCommand(['--help']);
    if (topic === 'integration-audit') return integrationAuditCommand(['--help']);
    if (topic === 'dalek') return dalekCommand(['--help']);
    if (topic === 'angel') return angelCommand(['--help']);
    if (topic === 'whisper') return whisperCommand(['--help']);
    if (topic === 'tardis') return tardisCommand(['--help']);
    if (topic === 'cyberman') return cybermanCommand(['--help']);
    if (topic === 'sonic') return sonicCommand(['--help']);
    if (topic === 'master') return masterCommand(['--help']);
    if (topic === 'lan') return lanCommand(['--help']);
    if (topic === 'companion') return companionCommand(['--help']);
    if (topic === 'update') return updateCommand(['--help']);
    if (topic === 'release') return releaseCommand(['--help']);
    if (topic === 'completion') return completionCommand(['--help']);
    if (topic === 'version') return versionCommand();
    if (topic === 'novnc') return noVncCommand(['--help']);
    if (topic === 'mcp') return mcpCommand(['--help']);
    if (topic === 'deploy') {
      process.stdout.write(detailedHelp.deploy!.join('\n\n') + '\n');
      return 0;
    }
    if (printCommandHelp(topic)) return 0;
    process.stderr.write(`Unknown help topic: ${topic}\nRun dw --help for the full catalog.\n`);
    return 2;
  }

  if (command === 'git sync') {
    if (args.includes('--help') || args.includes('-h')) {
      process.stdout.write(
        [
          'Usage: dw git sync [PROJECT_PATH]',
          'Requires a clean worktree, a checked-out branch, and an origin remote.',
          'Fetches origin, rebases the current branch onto origin/main, runs cc-update, then pushes the current branch.',
          'This changes local Git history and pushes to the remote. Inspect dw git status and dw git release-check first; resolve any rebase conflicts manually.',
          '',
        ].join('\n'),
      );
      return 0;
    }
    if (args.length > 1) return 2;

    try {
      await syncProject(args[0] ? { projectPath: args[0] } : {});
      process.stdout.write('Sync completed successfully.\n');
      return 0;
    } catch (error) {
      if (error instanceof SyncError) {
        process.stderr.write(`ERROR: ${error.message}\n`);
        return error.exitCode;
      }
      process.stderr.write(`ERROR: ${error instanceof Error ? error.message : String(error)}\n`);
      return 1;
    }
  }

  const handler = routes[command];
  if (!handler) {
    process.stderr.write(
      `Command not migrated yet: ${command}\n` +
        'Run dw help for the complete legacy command catalog.\n',
    );
    return 2;
  }

  const ownsHelp = [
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
  ].includes(command);
  if (!ownsHelp && (args.includes('--help') || args.includes('-h'))) {
    if (printCommandHelp(command)) return 0;
    process.stdout.write(`Usage: dw ${command} [arguments]\n`);
    return 0;
  }

  try {
    return await handler();
  } catch (error) {
    process.stderr.write(`ERROR: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}

process.exitCode = await dispatch();
