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
  doctorCommand,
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
import { resolveCommandAlias } from './commands/roster-aliases.js';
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

const [rawCommand, ...args] = process.argv.slice(2);

const command = rawCommand ? resolveCommandAlias(rawCommand) : rawCommand;

const projectArgument = (): string => args[0] ?? process.env.CV_PROJECT_DIR ?? process.cwd();

/** A CLI route handler that resolves to the process exit code. */
type CommandHandler = () => Promise<number>;

const routes: Readonly<Record<string, CommandHandler>> = {
  status: () => statusCommand(projectArgument()),
  preflight: () => preflightCommand(projectArgument()),
  test: () => testCommand(projectArgument()),
  'release-check': () => releaseCheckCommand(projectArgument()),
  'git-check': () => gitCheckCommand(projectArgument()),
  'git-recovery': () => gitRecoveryCommand(projectArgument()),
  'config-check': () => configCheckCommand(projectArgument()),
  'vault-integrity': () => vaultIntegrityCommand(projectArgument()),

  doctor: () => doctorCommand(projectArgument()),
  snapshot: () => snapshotCommand(projectArgument()),
  'backup-verify': () => backupVerifyCommand(args[0] ?? ''),
  'cleanup-preview': () => cleanupPreview(projectArgument()),
  'cleanup-safe': () => cleanupSafe(projectArgument(), args.includes('--yes') ? true : undefined),
  'node-audit': () => nodeAudit(projectArgument()),
  playwright: () => playwrightInfo(projectArgument()),
  'mac-backup': () => macBackup(),
  'mac-startup': () => macStartup(),
  network: () => networkInfo(),
  disk: () => diskInfo(),
  'large-files': () => largeFiles(args[0] ?? ''),
  docker: () => dockerInfo(),
  'pi-health': () => piHealth(args[0] ?? ''),

  'aws-whoami': () => awsWhoami(),
  'aws-audit': () => awsAudit(args[0]),
  'aws-stack': () => awsStack(args[0] ?? '', args[1]),
  'aws-lambda': () => awsLambda(args[0] ?? '', args[1]),
  'aws-api': () => awsApi(args[0] ?? ''),
  'aws-iam': () => awsIam(),
  'aws-cost': () => awsCost(args[0]),
  'aws-changeset': () => awsChangeSet(args[0] ?? '', args[1]),
  'aws-dynamodb-backup': () => awsDynamoBackup(args[0] ?? '', args[1]),
  'aws-backup-inventory': () => awsBackupInventory(args[0]),
  'aws-recovery-inventory': () => awsRecoveryInventory(args[0]),

  backup: () => sourceBackup(projectArgument()),
  'data-backup': () => dataBackup(args[0] ?? '', args.slice(1)),
  'data-verify': () => dataVerify(args[0] ?? ''),
  'data-restore-drill': () => dataRestoreDrill(args[0] ?? ''),

  'report-json': () => jsonReport(projectArgument()),
  'recovery-plan': () => recoveryPlan(projectArgument()),
  verify: () => verifyCommand(args),
  deploy: () => deployCommand(args),
  novnc: () => noVncCommand(args),
  mcp: () => mcpCommand(args),
  'integration-audit': () => integrationAuditCommand(args),
  dalek: () => dalekCommand(args),
  angel: () => angelCommand(args),
  whisper: () => whisperCommand(args),
  tardis: () => tardisCommand(args),
  cyberman: () => cybermanCommand(args),
  'self-test': () => toolkitSelfTest(),
  'integration-test': () => runToolkitSuite('integration'),
  'hardening-test': () => runToolkitSuite('hardening'),
};

const helpRows = [
  ['status [PATH]', 'Git branch, commit, worktree, and recent history'],
  ['snapshot [PATH]', 'Write a timestamped local diagnostic report'],
  ['doctor [PATH]', 'Check development prerequisites and integrations'],
  ['test [PATH]', 'Run project checks in sequence'],
  ['preflight [PATH]', 'Check repository readiness and prerequisites'],
  ['release-check [PATH]', 'Review release readiness against origin/main'],
  ['sync [PATH]', 'Fetch, rebase, run cc-update, and push'],
  ['verify [OPTIONS]', 'Run pinned Linux verification and optional E2E'],
  ['deploy [OPTIONS]', 'Hand off to guarded deployment container'],
  ['git-check [PATH]', 'Inspect Git state and whitespace'],
  ['git-recovery [PATH]', 'Inspect reflog, stashes, and unreachable commits'],
  ['config-check [PATH]', 'Validate JSON configuration files'],
  ['vault-integrity [PATH]', 'Inspect project layout and data paths'],
  ['aws-whoami', 'Show active local AWS identity'],
  ['aws-audit [REGION]', 'Read-only CloudFormation, Lambda, and S3 inventory'],
  ['aws-stack STACK [REGION]', 'Inspect CloudFormation stack and events'],
  ['aws-lambda FUNCTION [REGION]', 'Inspect Lambda configuration and log metadata'],
  ['aws-api HTTPS_URL', 'Check an HTTPS endpoint'],
  ['aws-iam', 'Inspect IAM account and role metadata'],
  ['aws-cost [DAYS]', 'Query Cost Explorer for 1–90 days'],
  ['aws-backup-inventory [REGION]', 'Inspect S3 and DynamoDB backup settings'],
  ['aws-changeset NAME [REGION]', 'Inspect change set; never execute it'],
  ['aws-recovery-inventory [REGION]', 'Inspect recovery capabilities'],
  ['aws-dynamodb-backup TABLE [REGION]', 'Create a backup after interactive confirmation'],
  ['disk', 'Show filesystem capacity and selected cache sizes'],
  ['large-files [PATH]', 'Find large files; never deletes'],
  ['network', 'Run DNS and connectivity diagnostics'],
  ['docker', 'Inspect Docker and Colima status'],
  ['novnc ACTION', 'Manage the separate local noVNC desktop lab'],
  ['mcp ACTION', 'Manage MCP server, tunnel, and logs'],
  ['mac-backup', 'Inspect Time Machine status and destinations'],
  ['mac-startup', 'Inspect login items and LaunchAgents'],
  ['pi-health USER@HOST', 'Inspect Raspberry Pi over SSH'],
  ['backup [PATH]', 'Create a source archive'],
  ['backup-verify ARCHIVE.tar.gz', 'Verify archive readability and checksum'],
  ['cleanup-preview [PATH]', 'Preview eligible cache cleanup targets'],
  ['cleanup-safe [PATH] [--yes]', 'Remove allowlisted caches after confirmation'],
  ['recovery-plan [PATH]', 'Write a recovery-readiness report'],
  ['data-backup SOURCE [OPTIONS]', 'Create an encrypted local archive'],
  ['data-verify ARCHIVE', 'Verify encrypted archive and checksum'],
  ['data-restore-drill ARCHIVE', 'Restore into an isolated directory'],
  ['node-audit [PATH]', 'Inspect Node/npm versions and dependency health'],
  ['playwright [PATH]', 'Inspect Playwright and browser setup'],
  ['report-json [PATH]', 'Write a private JSON diagnostic report'],
  ['self-test', 'Validate source or packaged CLI installation'],
  ['integration-test', 'Run mocked command integration tests'],
  ['hardening-test', 'Run archive, URL, and credential safety tests'],
  ['integration-audit [OPTIONS]', 'Run local and read-only integration diagnostics'],
  ['dalek scan|exterminate', 'Exterminate junk: scan reclaimable space, trash selected categories'],
  ['angel snapshot|list|verify', "Weeping Angel backup snapshots — don't blink"],
  ['whisper scan [PATH]', 'Whisper Men secret scanner — reports type only, never values'],
  ['tardis [--quiet] | back', 'Materialize the Cyberman setup: status board + Angel time travel'],
  ['cyberman [status|open|upgrade]', 'Cyberman device control: board, open, upgrade'],
] as const;

/** Print the full command catalog and common invocation rules. */
function usage(): void {
  const groups: [string, readonly string[]][] = [
    [
      'PROJECT & GIT',
      [
        'status',
        'snapshot',
        'doctor',
        'test',
        'preflight',
        'release-check',
        'sync',
        'verify',
        'deploy',
        'git-check',
        'git-recovery',
        'config-check',
        'vault-integrity',
      ],
    ],
    [
      'AWS · INSPECTION & OPERATIONS',
      [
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
      ],
    ],
    [
      'MAC & SYSTEM',
      [
        'disk',
        'large-files',
        'network',
        'docker',
        'novnc',
        'mcp',
        'mac-backup',
        'mac-startup',
        'pi-health',
      ],
    ],
    [
      'BACKUP & RECOVERY',
      [
        'backup',
        'backup-verify',
        'cleanup-preview',
        'cleanup-safe',
        'recovery-plan',
        'data-backup',
        'data-verify',
        'data-restore-drill',
      ],
    ],
    [
      'DIAGNOSTICS & TESTS',
      [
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
      ],
    ],
  ];
  const lines = [
    'DW TOOLBOX — TYPESCRIPT CLI',
    '',
    'Usage: dw COMMAND [ARGUMENTS]',
    '       dw help [COMMAND]',
    '       dw COMMAND --help',
    '',
    'Project path resolution: explicit PATH, then CV_PROJECT_DIR, then current directory.',
    'Use -h or --help for command-specific usage.',
    '',
  ];
  for (const [heading, names] of groups) {
    lines.push(heading);
    for (const name of names) {
      const row = helpRows.find(([syntax]) => syntax.split(/[ [\]]/)[0] === name);
      if (row) lines.push(`  ${row[0].padEnd(34)} ${row[1]}`);
    }
    lines.push('');
  }
  lines.push(
    'IMPORTANT SAFETY NOTES',
    '  AWS inspection commands are read-only; aws-dynamodb-backup creates a billable backup after confirmation.',
    '  deploy delegates to the guarded container workflow; it does not blindly deploy the current feature branch.',
    '  sync rebases and pushes. Review the target repository before running it.',
    '  The original Bash cv-bash remains installed and unchanged. Doctor Who edition — formerly cv.',
    '  Roster aliases: daleks, angels, whisperman, whispermen, cybermen.',
    '',
    'Examples:',
    '  dw status ~/Documents/Code/collectors-vault',
    '  dw help verify',
    '  dw verify --help',
    '  dw integration-audit --require-docker',
    '',
  );
  process.stdout.write(lines.join('\n'));
}

const detailedHelp: Readonly<Record<string, readonly string[]>> = {
  status: [
    'Usage: dw status [PROJECT_PATH]',
    'Shows the selected repository branch, HEAD commit, working-tree changes, recent commits, Node/npm versions, and package scripts.',
    'PROJECT_PATH defaults to CV_PROJECT_DIR, then the current directory.',
    'Example: dw status ~/Documents/Code/collectors-vault',
  ],
  snapshot: [
    'Usage: dw snapshot [PROJECT_PATH]',
    'Writes a timestamped local diagnostic snapshot with repository, runtime, package-script, and disk information.',
    'Review the generated report before sharing it because it contains local environment details.',
  ],
  doctor: [
    'Usage: dw doctor [PROJECT_PATH]',
    'Checks the local development environment and project prerequisites, including Node, npm, Git, Docker/Colima, AWS CLI, SAM, Python, Playwright, and toolkit container availability.',
    'This is diagnostic; it does not install missing tools or modify cloud resources.',
  ],
  test: [
    'Usage: dw test [PROJECT_PATH]',
    'Runs the project validation sequence configured by the toolkit. It may install locked dependencies if the project dependency directory is missing.',
  ],
  preflight: [
    'Usage: dw preflight [PROJECT_PATH]',
    'Checks repository cleanliness, required project files and scripts, Node version pinning, and Git whitespace before release work.',
  ],
  'release-check': [
    'Usage: dw release-check [PROJECT_PATH]',
    'Fetches origin refs and reviews the current branch against origin/main. It does not merge, push, tag, or deploy.',
  ],
  sync: [
    'Usage: dw sync [PROJECT_PATH]',
    'Fetches origin, rebases the current branch onto origin/main, runs cc-update, and pushes. Requires a clean working tree and a valid origin remote.',
    'WARNING: This changes Git history and pushes to the remote. Inspect status and release-check first.',
  ],
  deploy: [
    'Usage: dw deploy [cv-deploy options]',
    'Forwards arguments to cv-deploy inside the configured CV Toolkit container (default: cv-toolkit-deploy). The container performs branch validation, CloudFormation review, exact change-set approval, execution, and health checks.',
    'Examples: dw deploy --help | dw deploy --resume CHANGE_SET_NAME',
    'This command can initiate a cloud deployment only through the guarded container workflow.',
  ],
  'git-check': [
    'Usage: dw git-check [PROJECT_PATH]',
    'Reports branch and working-tree state, tracked diff summaries, whitespace errors, and untracked non-ignored files. Read-only.',
  ],
  'git-recovery': [
    'Usage: dw git-recovery [PROJECT_PATH]',
    'Inspects local branches, stashes, reflog entries, and unreachable commits to help recover Git work. Does not reset, prune, or update refs.',
  ],
  'config-check': [
    'Usage: dw config-check [PROJECT_PATH]',
    'Parses JSON configuration files while excluding dependency and build-output directories. Does not rewrite files.',
  ],
  'vault-integrity': [
    'Usage: dw vault-integrity [PROJECT_PATH]',
    'Checks expected repository files, candidate data directories and sizes, package scripts, and secret-like tracked filenames. It reports names only, not secret values.',
  ],
  'aws-dynamodb-backup': [
    'Usage: dw aws-dynamodb-backup TABLE_NAME [REGION]',
    'Creates an on-demand DynamoDB backup after interactive confirmation. Verify the AWS account, region, table, and potential backup cost before approving.',
  ],
  'cleanup-preview': [
    'Usage: dw cleanup-preview [PROJECT_PATH]',
    'Previews only the allowlisted Python cache directories eligible for cleanup. Removes nothing.',
  ],
  'cleanup-safe': [
    'Usage: dw cleanup-safe [PROJECT_PATH] [--yes]',
    'Removes only allowlisted __pycache__, .pytest_cache, and .mypy_cache directories. Without --yes, asks for confirmation. Never targets project data, uploads, .tmp, node_modules, or dist.',
  ],
  'data-backup': [
    'Usage: dw data-backup SOURCE_DIRECTORY [--output DIRECTORY] [--recipient AGE_RECIPIENT | --gpg]',
    'Creates an encrypted archive using age or GPG. Exactly one encryption mode is required. The destination must be outside the source directory.',
    'Example: dw data-backup ./data --recipient age1... --output ~/Backups',
  ],
  'data-verify': [
    'Usage: dw data-verify ENCRYPTED_ARCHIVE.age|.gpg',
    'Checks an adjacent checksum when present, tests decryption, and validates tar readability. Does not restore data.',
  ],
  'data-restore-drill': [
    'Usage: dw data-restore-drill ENCRYPTED_ARCHIVE.age|.gpg',
    'Decrypts and extracts an archive into a new isolated directory under ~/Restore-Drills. Rejects unsafe archive paths and does not overwrite the live project.',
  ],
  'integration-audit': [
    'Usage: dw integration-audit [--require-docker] [--require-aws] [--restore-archive FILE]',
    'Runs local checks plus read-only MCP, Docker, and AWS diagnostics. Optionally performs an isolated encrypted-backup restore drill.',
    '--require-docker makes Docker availability mandatory. --require-aws makes AWS identity/permissions mandatory. --restore-archive FILE adds an isolated restore drill.',
    'Does not start or stop services, modify AWS resources, change Git state, or deploy.',
  ],

  'aws-whoami': [
    'Usage: dw aws-whoami',
    'Displays the active AWS profile, configured region, caller identity, and effective credential-provider configuration.',
    'Read-only; does not print access-key or secret-key values.',
  ],
  'aws-audit': [
    'Usage: dw aws-audit [REGION]',
    'Lists caller identity, selected CloudFormation stacks, up to 50 Lambda functions, and S3 bucket names.',
    'REGION defaults to AWS_REGION, then AWS_DEFAULT_REGION, then us-east-2. S3 bucket listing is account-wide. Read-only.',
  ],
  'aws-stack': [
    'Usage: dw aws-stack STACK_NAME [REGION]',
    'Describes one CloudFormation stack, including status, reason, outputs, parameters, and up to 25 recent events.',
    'REGION defaults to AWS_REGION, then AWS_DEFAULT_REGION, then us-east-2. Read-only; does not execute change sets.',
  ],
  'aws-lambda': [
    'Usage: dw aws-lambda FUNCTION_NAME [REGION]',
    'Displays Lambda runtime, handler, role, timeout, memory, state, update status, modification time, and environment variable names only.',
    'Also lists up to five recent CloudWatch log-stream metadata entries when permitted. Log contents and environment values are not retrieved.',
  ],
  'aws-api': [
    'Usage: dw aws-api HTTPS_URL',
    'Makes a bounded HTTPS request (20-second timeout), follows HTTPS-only redirects, and reports HTTP status, elapsed time, and effective URL.',
    'Rejects non-HTTPS URLs and URLs containing embedded credentials.',
  ],
  'aws-iam': [
    'Usage: dw aws-iam',
    'Inspects caller identity, IAM account summary, up to 100 role names, and up to 100 locally managed policy metadata records.',
    'Does not retrieve policy documents, credentials, access keys, or modify IAM.',
  ],
  'aws-cost': [
    'Usage: dw aws-cost [DAYS]',
    'Queries AWS Cost Explorer for monthly unblended service costs over the preceding lookback window.',
    'DAYS defaults to 30 and must be an integer from 1 through 90. Cost Explorer data may lag. Read-only billing query.',
  ],
  'aws-backup-inventory': [
    'Usage: dw aws-backup-inventory [REGION]',
    'Inspects S3 bucket versioning and lifecycle metadata, then checks DynamoDB point-in-time recovery status for tables in the selected region.',
    'REGION defaults to AWS_REGION, then AWS_DEFAULT_REGION, then us-east-2. Does not change backup settings.',
  ],
  'aws-changeset': [
    'Usage: dw aws-changeset CHANGE_SET_NAME [REGION]',
    'Describes a CloudFormation change set and reports proposed actions, resource types, replacement indicators, and execution status.',
    'REGION defaults to AWS_REGION, then AWS_DEFAULT_REGION, then us-east-2. Never executes or approves the change set.',
  ],
  'aws-recovery-inventory': [
    'Usage: dw aws-recovery-inventory [REGION]',
    'Inspects DynamoDB point-in-time recovery windows, AWS Backup vault recovery points, and S3 bucket versioning.',
    'REGION defaults to AWS_REGION, then AWS_DEFAULT_REGION, then us-east-2. Read-only inventory.',
  ],
  disk: [
    'Usage: dw disk',
    'Reports filesystem capacity and selected local cache-directory sizes to help identify storage pressure.',
    'Read-only; does not delete or modify files.',
  ],
  'large-files': [
    'Usage: dw large-files [ROOT_DIRECTORY]',
    'Finds regular files larger than 100 MB below ROOT_DIRECTORY and reports sizes for up to 30 matches.',
    'ROOT_DIRECTORY defaults to the user home directory. Read-only.',
  ],
  network: [
    'Usage: dw network',
    'Runs local DNS and network connectivity diagnostics and prints relevant macOS network configuration.',
    'Diagnostic only; it does not change network settings.',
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
  'mac-backup': [
    'Usage: dw mac-backup',
    'Inspects macOS Time Machine backup status, configured destinations, and available backup information.',
    'Read-only; does not start, stop, or delete backups.',
  ],
  'mac-startup': [
    'Usage: dw mac-startup',
    'Inventories macOS login items and LaunchAgents relevant to startup behavior.',
    'Read-only; does not enable, disable, load, unload, or remove startup items.',
  ],
  'pi-health': [
    'Usage: dw pi-health USER@HOST',
    'Connects over SSH in batch mode with an eight-second connection timeout and reports OS, uptime/load, disk, memory, Motion service/journal, Tailscale status, and camera device nodes.',
    'Requires SSH access and configured key-based authentication. Inspection only; does not restart services or change the Pi.',
  ],
  backup: [
    'Usage: dw backup [PROJECT_PATH]',
    'Creates a timestamped source archive for the selected project, excluding dependency/build/cache directories and common credential files.',
    'PROJECT_PATH defaults to CV_PROJECT_DIR, then the current directory. Protect the resulting archive as project data.',
  ],
  'backup-verify': [
    'Usage: dw backup-verify ARCHIVE.tar.gz',
    'Checks that the source archive is readable and validates its checksum sidecar when present.',
    'Read-only verification; does not extract or overwrite files.',
  ],
  'recovery-plan': [
    'Usage: dw recovery-plan [PROJECT_PATH]',
    'Writes a private recovery-readiness report covering local project/Git state and available recovery context.',
    'Does not read .env contents, secret values, catalog records, or database items. Does not create backups or modify cloud resources.',
  ],
  'node-audit': [
    'Usage: dw node-audit [PROJECT_PATH]',
    'Reports Node.js/npm versions, installed top-level dependency health, and the production dependency audit.',
    'Runs npm ls and npm audit --omit=dev. Does not update dependencies or rewrite lockfiles.',
  ],
  playwright: [
    'Usage: dw playwright [PROJECT_PATH]',
    'Inspects Python and Playwright availability and reports project E2E runner usage when present.',
    'Diagnostic only; does not install browsers, packages, or system dependencies.',
  ],
  'report-json': [
    'Usage: dw report-json [PROJECT_PATH]',
    'Writes a private JSON diagnostic report with selected local environment, runtime, Git, and project metadata.',
    'Review the report before sharing. It is not a database backup and does not include secret values.',
  ],
  'self-test': [
    'Usage: dw self-test',
    'In a source checkout, checks CLI registration and runs the focused integration and hardening suites. In a packaged install, validates all 53 command help routes without requiring source or test files.',
    'The separate integration-test and hardening-test commands require a source checkout; packaged installs exclude test files.',
  ],
  'integration-test': [
    'Usage: dw integration-test',
    'Runs the focused mocked command integration test file through Vitest.',
    'Requires a DW Toolbox source checkout; packaged installs exclude test files and return a clear source-checkout-required message. No live service or cloud integration is invoked.',
  ],
  whisper: [
    'Usage: dw whisper scan [PATH]',
    'Whisper Men secret scanner. Scans PATH (default current directory) for leaked Telegram bot tokens, AWS keys, GitHub/Slack/OpenAI-style tokens, private key headers, and generic token/password assignments.',
    'Reports file:line and secret type only — secret values are never printed. Skips node_modules, .git, dist, and basic .gitignore entries. Exits nonzero when findings exist.',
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
  angel: [
    'Usage: dw angel snapshot [PATH]',
    '       dw angel list',
    '       dw angel verify [NAME]',
    '       dw angel restore [NAME]',
    "Weeping Angels backup snapshots — don't blink. snapshot creates a timestamped tar.gz of PATH (default ~/Documents/Code) in ~/Documents/Archive/angel-snapshots/ with a manifest (file count, bytes, sha256), excluding node_modules/dist/.next/coverage/.cache and keeping Git history.",
    'list shows snapshots newest first. verify checks the latest or named snapshot checksum and archive readability. restore is dry-run only: it prints the exact extract command into a new folder and never overwrites anything.',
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
  'hardening-test': [
    'Usage: dw hardening-test',
    'Runs the focused archive, URL, credential-redaction, and other hardening test file through Vitest.',
    'Requires a DW Toolbox source checkout; packaged installs exclude test files and return a clear source-checkout-required message. No live service or cloud integration is invoked.',
  ],
};

/** Print a useful command reference with actual options and safety boundaries. */
function printCommandHelp(name: string): boolean {
  const row = helpRows.find(([syntax]) => syntax.split(/[ [\]]/)[0] === name);
  if (!row) return false;
  const details = detailedHelp[name];
  if (!details) throw new Error('Missing detailed help for registered command: ' + name);
  process.stdout.write(details.join('\n\n') + '\n');
  return true;
}

/** Resolve the requested command, preserve command-owned help parsing, and normalize failures. */
async function dispatch(): Promise<number> {
  if (!command || ['--help', '-h'].includes(command)) {
    usage();
    return 0;
  }

  if (command === 'help') {
    const topic = args[0] ? resolveCommandAlias(args[0]) : args[0];
    if (!topic) {
      usage();
      return 0;
    }
    if (topic === 'verify') return verifyCommand(['--help']);
    if (topic === 'integration-audit') return integrationAuditCommand(['--help']);
    if (topic === 'dalek') return dalekCommand(['--help']);
    if (topic === 'angel') return angelCommand(['--help']);
    if (topic === 'whisper') return whisperCommand(['--help']);
    if (topic === 'tardis') return tardisCommand(['--help']);
    if (topic === 'cyberman') return cybermanCommand(['--help']);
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

  if (command === 'sync') {
    if (args.includes('--help') || args.includes('-h')) {
      process.stdout.write(
        [
          'Usage: dw sync [PROJECT_PATH]',
          'Requires a clean worktree, a checked-out branch, and an origin remote.',
          'Fetches origin, rebases the current branch onto origin/main, runs cc-update, then pushes the current branch.',
          'This changes local Git history and pushes to the remote. Inspect status and release-check first; resolve any rebase conflicts manually.',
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
