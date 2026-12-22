# DW Toolbox CLI reference

Complete command syntax, behavior, defaults, and safety boundaries for the TypeScript CLI. Use dw --help for the compact catalog, dw help COMMAND or dw COMMAND --help for command help. Canonical names below include the Phase 1 two-word families (`dw git …`, `dw project …`, `dw test …`) the Phase 2 families (`dw backup …`, `dw data …`, `dw cleanup …`, `dw mac …`, `dw node audit`), and the Phase 3 family (`dw aws …`); every old one-word name remains a permanent alias — run `dw help aliases` for the table. Each family's `--help` lists its members; note `dw test [PATH]` is the alias for `dw project test [PATH]` and `dw backup [PATH]` is the alias for `dw backup source [PATH]`, while `dw test self|integration|hardening` and `dw backup source|verify|recovery-plan` are the families.

The legacy migration comparison and command-by-command verification status are documented in [legacy-parity-audit.md](legacy-parity-audit.md).

## General usage

```text
dw COMMAND [ARGUMENTS]
dw help [COMMAND]
dw COMMAND --help
dw git|project|test|backup|data|cleanup|mac|node|aws --help
dw help aliases
```

- Project commands resolve paths in this order: explicit path, CV_PROJECT_DIR, then the current working directory.
- AWS region defaults to AWS_REGION, then AWS_DEFAULT_REGION, then us-east-2 for commands that accept a region.
- AWS inspection commands are read-only. aws dynamodb-backup creates a billable backup only after exact interactive confirmation. deploy delegates to the guarded deployment container.
- git sync rebases and pushes; it changes Git history and remote state.
- Help output is descriptive, not authorization to perform an operation. No AWS resource is created or modified by help commands.

## Commands

### git status

```text
Usage: dw git status [PROJECT_PATH]

Shows the selected repository branch, HEAD commit, working-tree changes, recent commits, Node/npm versions, and package scripts.

PROJECT_PATH defaults to CV_PROJECT_DIR, then the current directory.

Example: dw git status ~/Documents/Code/collectors-vault

Alias: dw status (permanent).
```

### project snapshot

```text
Usage: dw project snapshot [PROJECT_PATH]

Writes a timestamped local diagnostic snapshot with repository, runtime, package-script, and disk information.

Review the generated report before sharing it because it contains local environment details.
```

### doctor

```text
Usage: dw doctor [PROJECT_PATH] [--all] [--quiet] [--no-animation]

The Doctor is the boss command. With a PROJECT_PATH, checks the local development environment and project prerequisites, including Node, npm, Git, Docker/Colima, AWS CLI, SAM, Python, Playwright, and toolkit container availability. It also reports source/encrypted backup destinations, age/GPG availability, and Time Machine destination status. That path mode is unchanged from the original doctor.

With no path, runs that same prerequisite check for the default project (CV_PROJECT_DIR, then the current directory), then conducts the whole roster as one checkup: Cyberman systems answering (N/4), Dalek reclaimable junk summary, latest Weeping Angel snapshot and its age, and a Whisper sweep of the current directory when it is a git repo (finding count only, values never shown; skipped with a note otherwise). Ends with the Doctor verdict: healthy means every system answering, a snapshot no older than a week, and no whispered secrets. Dalek junk is reported but never makes the verdict unhealthy. Roster sections are read-only and never fatal; a failed section reports itself unavailable and becomes an attention item.

`dw doctor --all` adds a cross-repo summary of every git repo in ~/Documents/Code (DW_SONIC_CODE_ROOT overrides, same convention as sonic, whose repo-summary helpers it reuses): branch, dirty count, behind/ahead upstream, no-remote/no-upstream/detached flags, and a totals line. --all takes no path; unknown doctor flags exit 2. The verdict logic is unchanged by --all, and bare/path output is unchanged when --all is absent.

This is diagnostic; it does not install missing tools, create backup destinations, delete junk, take snapshots, or modify cloud resources. Exit code is always 0, like the legacy doctor — the verdict line carries the health signal. No portrait: the Doctor is the boss, not an enemy.
```

### sonic

```text
Usage: dw sonic scan [SCOPE]
       dw sonic fix [N|SCOPE]
       dw sonic <target>

Sonic screwdriver — point-and-buzz. The Doctor diagnoses; sonic acts.
scan is read-only: numbered findings across git (every repo in
~/Documents/Code: dirty, behind/ahead, no remote, detached HEAD,
whitespace), aws identity, system (Cyberman systems, LAN
pinned-device drift, disk, Time Machine), backup (Angel snapshot age,
Dalek junk), and diagnostics
(Whisper count), each with severity, evidence, and the fix named.
SCOPE is git|aws|system|backup|diagnostics or a repo name; bare scan
covers everything. Exit 0 when clean, 1 when findings exist.

fix re-scans, then walks findings with a per-item yes/no, delegating
to existing safe actions only: dw git sync, dw angel snapshot,
dw dalek exterminate (dry-run preview first, Trash only),
dw cyberman upgrade. A dirty-repo finding offers a guided commit
instead of no fix: changed files listed, Whisper pre-check on the
repo (effective findings, allowlist respected; any finding aborts
with locations, nothing staged), your typed commit message (empty
aborts), git add -A + commit, then a separate yes/no push prompt
(current branch to its upstream only; detached HEAD / no upstream
refuses the push). Non-TTY prints the exact guided-commit commands
and changes nothing. fix N acts on numbered finding N from a fresh
scan and refuses if it no longer matches. Other mutating fixes need
a terminal yes; non-TTY refuses with a clear message. fix exits 0.

dw sonic <target> points at one thing — a repo name, angel, dalek,
cyberman, tardis, whisper, doctor, or lan — diagnoses just that, and
offers its fixes on the spot. The system category also carries one
aggregated LAN finding (pinned-device drift / not answering) when
dw lan check is not clean; LAN drift is point-only, never auto-fixed.
Unknown target/scope exits 2 listing valid scopes and targets.

Never auto-fixed: secrets (sonic only points), AWS/cloud changes,
force-push, merge, permanent delete. Sonic never commits without
your typed message and never pushes without its own yes.
Angel snapshots taken by sonic still run the Whisper secret pre-scan
and ask an extra explicit yes if the source whispers. Repo root
defaults to ~/Documents/Code (DW_SONIC_CODE_ROOT). Portrait in help
only; sonic runs clean, no sound or animation.
```

### master

```text
Usage: dw master list
       dw master enable <job> [--daily HH:MM|--weekly DAY HH:MM|--every Nh] [--force-secrets]
       dw master disable <job>
       dw master run <job> [--scheduled]
       dw master log [job]
       dw master notify on|off|status [--endpoint URL]
       dw master notify test

The Master — scheduler. Always watching, always scheming; the drums
are a heartbeat schedule. The Doctor diagnoses, sonic fixes, the
Master makes the roster do its jobs on time.

Jobs (allowlist only — no arbitrary commands, no scheduled git
sync/push ever):
  angel-snapshot   Weeping Angel snapshot of ~/Documents/Code (default
                   weekly Sunday 03:00; the only scheduled mutating job)
  dalek-scan       Dalek junk scan, report only (default daily 09:00)
  whisper-scan     Whisper secret sweep of ~/Documents/Code (daily 09:05)
  doctor-checkup   Doctor roster checkup with verdict (daily 09:10)
  sonic-scan       Sonic read-only findings scan (daily 09:15)

enable writes ~/Library/LaunchAgents/com.joseph.dw-master.<job>.plist
and launchctl-bootstraps it, printing exactly what will run and when.
Nothing is enabled by default or by the installer. disable boots the
agent out and removes the plist. run executes a job now in the
foreground (the LaunchAgent invokes the same path with --scheduled).
list shows schedule, enabled state, and last run/result; log tails
run history. Unknown job/subcommand exits 2 listing the jobs.

angel-snapshot keeps its Whisper secret pre-scan: a scheduled snapshot
aborts if the source whispers, unless the job was enabled with
--force-secrets explicitly (recorded in config). dalek-scan never
exterminates on schedule.

notify is opt-in and OFF by default: dw master notify on --endpoint
URL stores the endpoint in the master config (0600, atomic;
--clear-endpoint removes it, off keeps it). Scheduled runs with
findings / a non-clean result POST a JSON summary {job, verdict,
counts, exitCode, summary, timestamp} to that endpoint; clean and
manual runs send nothing. There is no default or guessed phone
endpoint — the CybermanWatch phone API (:8770) has no notify route
yet, so a phone-side endpoint is still needed for real watch
delivery. The token comes only from DW_NOTIFY_TOKEN (Bearer header;
never stored, logged, or printed). TLS verification is on by default,
so the phone API pinned self-signed certificate will be rejected
unless DW_NOTIFY_INSECURE=1 is set explicitly (rejectUnauthorized:
false, warned in notify status). 5s timeout; missing endpoint/token
or a failed POST appends the payload to
~/Library/Logs/dw-toolbox/master-notify.jsonl and logs a line —
notify failure never fails the job. dw master notify test sends a
test payload, only when run explicitly; dw master notify status (or
bare notify) shows on/off, endpoint or unset, token set/unset, and
the TLS mode without ever showing the token.

State: ~/Library/Application Support/dw-toolbox/master.json (0600,
atomic writes); logs ~/Library/Logs/dw-toolbox/master-<job>.log. Off
macOS, enable writes the plist only and says so. Portrait in help
only; runs clean.
```

### companion

```text
Usage: dw companion [--dry-run]

First-run onboarding for a fresh clone of the public dw-toolbox repo.
Checks Node >= 24, git present, and the dw test self route, explains
the DW_TARDIS_PHONE_HOST / DW_TARDIS_SERVER_HOST /
DW_TARDIS_MAC_AGENT_HOST LAN host exports, then offers setup one item
at a time, each needing its own terminal yes: append missing exports
to ~/.zprofile (prompted values with dw lan pin defaults; existing
export lines are never overwritten or duplicated), enable Master
scheduler jobs chosen from the allowlist (delegated to dw master
enable), and pin LAN devices (delegated to dw lan expect).

Non-TTY runs and --dry-run print the plan only and change nothing.
Companion never commits, pushes, or enables a schedule by itself.
Exit 0 when the walkthrough completes (failed checks are reported,
not fatal); unknown arguments exit 2. TARDIS-door portrait in help
only; runs clean.
```

### update

```text
Usage: dw update [--check]

Self-update the dw-toolbox checkout this dw is running from. The repo
is located via the realpath of the running CLI (the ~/bin/dw symlink
resolves into the checkout), verified by package.json name
"dw-toolbox" and a git worktree top level — a packaged install or any
other tree is a clear error.

dw update refuses a dirty worktree (change count reported, exit 1; it
never stashes, forces, or commits for you). On a clean tree it
fetches, and when the branch is behind its upstream runs in order:
git pull --rebase, npm ci --ignore-scripts, npm run build, and
dw test self on the new build, printing version and commit before and
after. When nothing is behind it reports already current and skips
the rest.

dw update --check fetches and reports behind/ahead against the
upstream only — no worktree, dependency, or build changes (a dirty
tree is reported, since it would block a real update).
Unknown arguments exit 2. No portrait; runs clean.
```

### release

```text
Usage: dw release [patch|minor|major] [--yes]

Cut a dw-toolbox release from the checkout this dw is running from
(located like dw update: realpath of the running CLI, package.json
name "dw-toolbox", git worktree top level).

Dry-run is the DEFAULT: dw release prints the plan — current
version -> next (patch unless minor/major is named), tag vX.Y.Z,
every step, and any blockers — and changes nothing. No fetch, no
bump, no commit, no tag, no push.

dw release --yes does it for real. It requires a terminal and a
typed confirmation (type the exact next version, its v-prefixed
tag, or RELEASE), and refuses a dirty worktree, a detached HEAD,
a missing upstream, a branch behind or diverged from its upstream
(checked after a fresh fetch), and an existing tag, local or on
the remote. Steps in order: bump package.json (and the
package-lock.json root version fields when present), npm run
check (the full check), commit "Release vX.Y.Z", annotated tag
vX.Y.Z, then push branch + tag together. Never force, never
stash. If a step fails mid-way, dw release reports exactly what
state the repo is in and the exact recovery commands; nothing is
rolled back automatically. Unknown arguments exit 2.
No portrait; runs clean.
```

### completion

```text
Usage: dw completion zsh
       dw completion bash
       dw completion install

Shell completion for dw. dw completion zsh and dw completion bash
print a completion script covering canonical commands, families and
members, permanent aliases, roster subcommands, Master jobs, and LAN
device names. dw completion install writes the zsh script to
~/.zsh/completions/_dw atomically and prints the fpath/compinit
snippet to add to ~/.zshrc by hand — it never edits ~/.zshrc itself.
Unknown arguments exit 2.

dw --version (also dw version) prints the version from package.json,
the single source of truth: dw-toolbox 1.0.0 (Doctor Who edition).
It is a meta route like dw help, not a leaf command.
```

### project test

```text
Usage: dw project test [PROJECT_PATH]

Runs the project validation sequence configured by the toolkit. It may install locked dependencies if the project dependency directory is missing.
```

### project preflight

```text
Usage: dw project preflight [PROJECT_PATH]

Checks repository cleanliness, required project files and scripts, Node version pinning, and Git whitespace before release work.
```

### git release-check

```text
Usage: dw git release-check [PROJECT_PATH]

Fetches origin refs and reviews the current branch against origin/main. It does not merge, push, tag, or deploy.
```

### git sync

```text
Usage: dw git sync [PROJECT_PATH]

Fetches origin, rebases the current branch onto origin/main, runs cc-update, and pushes. Requires a clean working tree and a valid origin remote.

WARNING: This changes Git history and pushes to the remote. Inspect dw git status and dw git release-check first.

Alias: dw sync (permanent).
```

### project verify

```text
Usage: dw project verify [PROJECT_PATH] [OPTIONS]
Runs the pinned Linux verification workflow using the configured Colima/Docker environment.
PROJECT_PATH or --repo PATH / -C PATH selects the repository. --browser all|chromium|webkit selects E2E browser coverage (default: all).
--skip-check skips the project check command; --skip-build skips the build; --skip-e2e skips browser tests.
--staging-smoke runs the staging smoke path and requires STAGING_BASE_URL to be a valid HTTPS URL without embedded credentials.
--set-project PATH validates and saves the default project directory under the user config directory, then exits without running verification.
Default run performs check, build, and E2E. Do not use skip flags to claim full verification.
```

### deploy

```text
Usage: dw deploy [cv-deploy options]

Forwards arguments to cv-deploy inside the configured CV Toolkit container (default: cv-toolkit-deploy). The container performs branch validation, CloudFormation review, exact change-set approval, execution, and health checks.

Examples: dw deploy --help | dw deploy --resume CHANGE_SET_NAME

This command can initiate a cloud deployment only through the guarded container workflow.
```

### git check

```text
Usage: dw git check [PROJECT_PATH]

Reports branch and working-tree state, tracked diff summaries, whitespace errors, and untracked non-ignored files. Read-only.
```

### git recovery

```text
Usage: dw git recovery [PROJECT_PATH]

Inspects local branches, stashes, reflog entries, and unreachable commits to help recover Git work. Does not reset, prune, or update refs.
```

### project config-check

```text
Usage: dw project config-check [PROJECT_PATH]

Parses JSON configuration files while excluding dependency and build-output directories. Does not rewrite files.
```

### vault-integrity

```text
Usage: dw vault-integrity [PROJECT_PATH]

Checks expected repository files, candidate data directories and sizes, package scripts, and secret-like tracked filenames. It reports names only, not secret values.
```

### aws whoami

```text
Usage: dw aws whoami

Displays the active AWS profile, configured region, caller identity, and effective credential-provider configuration.

Read-only; does not print access-key or secret-key values.

Alias: dw aws-whoami (permanent).
```

### aws audit

```text
Usage: dw aws audit [REGION]

Lists caller identity, selected CloudFormation stacks, up to 50 Lambda functions, and S3 bucket names.

REGION defaults to AWS_REGION, then AWS_DEFAULT_REGION, then us-east-2. S3 bucket listing is account-wide. Read-only.

Alias: dw aws-audit (permanent).
```

### aws stack

```text
Usage: dw aws stack STACK_NAME [REGION]

Describes one CloudFormation stack, including status, reason, outputs, parameters, and up to 25 recent events.

REGION defaults to AWS_REGION, then AWS_DEFAULT_REGION, then us-east-2. Read-only; does not execute change sets.

Alias: dw aws-stack (permanent).
```

### aws lambda

```text
Usage: dw aws lambda FUNCTION_NAME [REGION]

Displays Lambda runtime, handler, role, timeout, memory, state, update status, modification time, and environment variable names only.

Also lists up to five recent CloudWatch log-stream metadata entries when permitted. Log contents and environment values are not retrieved.

Alias: dw aws-lambda (permanent).
```

### aws api

```text
Usage: dw aws api HTTPS_URL

Makes a bounded HTTPS request (20-second timeout), follows HTTPS-only redirects, and reports HTTP status, elapsed time, and effective URL.

Rejects non-HTTPS URLs and URLs containing embedded credentials.

Alias: dw aws-api (permanent).
```

### aws iam

```text
Usage: dw aws iam

Inspects caller identity, IAM account summary, up to 100 role names, and up to 100 locally managed policy metadata records.

Does not retrieve policy documents, credentials, access keys, or modify IAM.

Alias: dw aws-iam (permanent).
```

### aws cost

```text
Usage: dw aws cost [DAYS]

Queries AWS Cost Explorer for monthly unblended service costs over the preceding lookback window.

DAYS defaults to 30 and must be an integer from 1 through 90. Cost Explorer data may lag. Read-only billing query.

Alias: dw aws-cost (permanent).
```

### aws backup-inventory

```text
Usage: dw aws backup-inventory [REGION]

Inspects S3 bucket versioning and lifecycle metadata, then checks DynamoDB point-in-time recovery status for tables in the selected region.

REGION defaults to AWS_REGION, then AWS_DEFAULT_REGION, then us-east-2. Does not change backup settings.

Alias: dw aws-backup-inventory (permanent).
```

### aws changeset

```text
Usage: dw aws changeset CHANGE_SET_NAME [REGION]

Describes a CloudFormation change set and reports proposed actions, resource types, replacement indicators, and execution status.

REGION defaults to AWS_REGION, then AWS_DEFAULT_REGION, then us-east-2. Never executes or approves the change set.

Alias: dw aws-changeset (permanent).
```

### aws recovery-inventory

```text
Usage: dw aws recovery-inventory [REGION]

Inspects DynamoDB point-in-time recovery windows, AWS Backup vault recovery points, and S3 bucket versioning.

REGION defaults to AWS_REGION, then AWS_DEFAULT_REGION, then us-east-2. Read-only inventory.

Alias: dw aws-recovery-inventory (permanent).
```

### aws dynamodb-backup

```text
Usage: dw aws dynamodb-backup TABLE_NAME [REGION]

Creates an on-demand DynamoDB backup after interactive confirmation. Verify the AWS account, region, table, and potential backup cost before approving.

Alias: dw aws-dynamodb-backup (permanent).
```

### mac disk

```text
Usage: dw mac disk

Reports filesystem capacity and selected local cache-directory sizes to help identify storage pressure.

Read-only; does not delete or modify files.

Alias: dw disk (permanent).
```

### mac large-files

```text
Usage: dw mac large-files [ROOT_DIRECTORY]

Finds regular files larger than 100 MB below ROOT_DIRECTORY and reports sizes for up to 30 matches.

ROOT_DIRECTORY defaults to the user home directory. Read-only.

Alias: dw large-files (permanent).
```

### mac network

```text
Usage: dw mac network

Runs local DNS and network connectivity diagnostics and prints relevant macOS network configuration.

Diagnostic only; it does not change network settings.

Alias: dw network (permanent).
```

### docker

```text
Usage: dw docker

Reports Docker client/server versions, active context, engine platform/resources, Colima status when present, containers, and images.

Read-only. Does not start, stop, build, pull, or remove containers or images.
```

### novnc

```text
Usage: dw novnc {start|stop|restart|status|open|logs|config|password|shell}
start creates/starts the local noVNC lab; stop stops it; restart restarts the desktop container.
status reports container state; logs shows container logs; open launches the local VNC browser page.
config displays compose settings and .env variable names with values redacted.
password securely prompts for a new VNC password and writes the local .env with restrictive permissions.
shell opens an interactive shell in the desktop container. Lifecycle/password/shell actions change local state.
```

### mcp

```text
Usage: dw mcp {start|stop|status|restart}
status checks MCP server and tunnel processes without changing them.
start launches the MCP server, tunnel, and live log Terminal tabs; stop terminates the server and tunnel; restart performs stop then start.
Uses the installed ~/bin/cv-mcp and ~/bin/cv-mcp-stop helper scripts.
```

### mac backup

```text
Usage: dw mac backup

Inspects macOS Time Machine backup status, configured destinations, and available backup information.

Read-only; does not start, stop, or delete backups.

Alias: dw mac-backup (permanent).
```

### mac startup

```text
Usage: dw mac startup

Inventories macOS login items and LaunchAgents relevant to startup behavior.

Read-only; does not enable, disable, load, unload, or remove startup items.

Alias: dw mac-startup (permanent).
```

### pi-health

```text
Usage: dw pi-health USER@HOST

Connects over SSH in batch mode with an eight-second connection timeout and reports OS, uptime/load, disk, memory, Motion service/journal, Tailscale status, and camera device nodes.

Requires SSH access and configured key-based authentication. Inspection only; does not restart services or change the Pi.
```

### backup source

```text
Usage: dw backup source [PROJECT_PATH]

Creates a timestamped source archive for the selected project, excluding dependency/build/cache directories and common credential files.

PROJECT_PATH defaults to CV_PROJECT_DIR, then the current directory. Protect the resulting archive as project data.

Alias: dw backup [PROJECT_PATH] (permanent). Note dw backup source|verify|recovery-plan are the backup family; dw backup --help shows that family.
```

### backup verify

```text
Usage: dw backup verify ARCHIVE.tar.gz

Checks that the source archive is readable and validates its checksum sidecar when present.

Read-only verification; does not extract or overwrite files.

Alias: dw backup-verify (permanent).
```

### cleanup preview

```text
Usage: dw cleanup preview [PROJECT_PATH]

Previews only the allowlisted Python cache directories eligible for cleanup. Removes nothing.

Alias: dw cleanup-preview (permanent).
```

### cleanup safe

```text
Usage: dw cleanup safe [PROJECT_PATH] [--yes]

Removes only allowlisted __pycache__, .pytest_cache, and .mypy_cache directories. Without --yes, asks for confirmation. Never targets project data, uploads, .tmp, node_modules, or dist.

Alias: dw cleanup-safe (permanent).
```

### backup recovery-plan

```text
Usage: dw backup recovery-plan [PROJECT_PATH]

Writes a private recovery-readiness report covering local project/Git state and available recovery context.

Does not read .env contents, secret values, catalog records, or database items. Does not create backups or modify cloud resources.

Alias: dw recovery-plan (permanent).
```

### data backup

```text
Usage: dw data backup SOURCE_DIRECTORY [--output DIRECTORY] [--recipient AGE_RECIPIENT | --gpg]

Creates an encrypted archive using age or GPG. Exactly one encryption mode is required. The destination must be outside the source directory.

Example: dw data backup ./data --recipient age1... --output ~/Backups

Alias: dw data-backup (permanent).
```

### data verify

```text
Usage: dw data verify ENCRYPTED_ARCHIVE.age|.gpg

Checks an adjacent checksum when present, tests decryption, and validates tar readability. Does not restore data.

Alias: dw data-verify (permanent).
```

### data restore-drill

```text
Usage: dw data restore-drill ENCRYPTED_ARCHIVE.age|.gpg

Decrypts and extracts an archive into a new isolated directory under ~/Restore-Drills. Rejects unsafe archive paths and does not overwrite the live project.

Alias: dw data-restore-drill (permanent).
```

### node audit

```text
Usage: dw node audit [PROJECT_PATH]

Reports Node.js/npm versions, installed top-level dependency health, and the production dependency audit.

Runs npm ls and npm audit --omit=dev. Does not update dependencies or rewrite lockfiles.

Alias: dw node-audit (permanent).
```

### playwright

```text
Usage: dw playwright [PROJECT_PATH]

Inspects Python and Playwright availability and reports project E2E runner usage when present.

Diagnostic only; does not install browsers, packages, or system dependencies.
```

### project report

```text
Usage: dw project report [PROJECT_PATH]

Writes a private JSON diagnostic report with selected local environment, runtime, Git, and project metadata.

Review the report before sharing. It is not a database backup and does not include secret values.
```

### test self

```text
Usage: dw test self

In a source checkout, checks CLI registration and runs the focused integration and hardening suites. In a packaged install, validates all 60 command help routes without requiring source or test files.

The separate test integration and test hardening commands require a source checkout; packaged installs report this clearly because test files are excluded.

Alias: dw self-test (permanent).
```

### test integration

```text
Usage: dw test integration

Runs the focused mocked command integration test file through Vitest. Requires a DW Toolbox source checkout; packaged installs exclude test files and return a clear source-checkout-required message. No live service or cloud integration is invoked.
```

### test hardening

```text
Usage: dw test hardening

Runs the focused archive, URL, credential-redaction, and other hardening test file through Vitest.

Requires a DW Toolbox source checkout; packaged installs exclude test files and return a clear source-checkout-required message. No live service or cloud integration is invoked.
```

### integration-audit

```text
Usage: dw integration-audit [--require-docker] [--require-aws] [--restore-archive FILE]
Runs local checks, MCP process status, a live tunnel health/control-plane poll, Docker/Colima and AWS identity diagnostics, and an optional isolated encrypted-backup restore drill.
No services are started/stopped; no cloud resources, Git state, or deployments are changed.
```

### dalek

```text
Usage: dw dalek scan [--quiet]
       dw dalek exterminate [--screenshots] [--downloads] [--duplicates] [--caches] [--yes] [--quiet]

Dalek is the DW Toolbox cleanup command. Daleks exterminate junk.

scan is a read-only report: Desktop screenshots, old Downloads
installers/archives (older than 7 days), duplicate files (newest copy
kept), cache sizes, Trash size, large files, and total reclaimable
space. It deletes nothing.

exterminate moves selected junk to the macOS Trash, never permanent
delete. It is a dry run by default and prints every path; --yes
actually trashes. With no category flags, all categories are selected.

Safety: never touches ~/Documents/Code, ~/Documents/Archive, or the
photo library. The Dalek portrait shows in help only (dw dalek
--help); scan/exterminate run without art. --quiet / --no-animation
are still accepted. Alias: dw daleks.
```

### angel

```text
Usage: dw angel snapshot [PATH] [--force-secrets] [--quiet]
       dw angel list [--quiet]
       dw angel verify [NAME]
       dw angel restore [NAME]
       dw angel prune [--keep N] [--yes] [--quiet]

Weeping Angels — backup snapshots. Don't blink.

snapshot creates a timestamped tar.gz of PATH (default
~/Documents/Code) into ~/Documents/Archive/angel-snapshots/, with a
manifest recording file count, bytes, and sha256. Excludes
node_modules, dist, .next, coverage, and .cache; keeps Git history.

list shows snapshots newest first. verify checks the latest or named
snapshot checksum and archive readability. restore is dry-run only:
it prints the exact extract command into a new folder and never
overwrites anything itself.

prune keeps the newest N snapshots (default 4; --keep N, N >= 1 —
anything else exits 2) and moves older archive+manifest pairs to the
Trash. It is a dry run by default, listing each candidate's name,
date, and size plus the total; --yes actually trashes (never
permanent delete, recoverable until the Trash is emptied). The
newest snapshot is never pruned. Only snapshots with a manifest in
the snapshot directory are considered, and an archive path outside
that directory is refused. The snapshot directory resolves the same
as list (DW_ANGEL_DIR overrides); the Trash is ~/.Trash (DW_TRASH_DIR
overrides). The Angel portrait shows in help only; prune runs
without art.
```

### whisper

```text
Usage: dw whisper scan [PATH] [--quiet]
       dw whisper allow <file:line|path> [--reason TEXT]
       dw whisper allowed
       dw whisper disallow <file:line|path>

Whisper Men — secret scanner. They whisper your secrets back.

scan searches PATH (default current directory) for leaked Telegram
bot tokens, AWS keys, GitHub/Slack/OpenAI-style tokens, private key
headers, and generic token/password assignments. Reports file:line
and secret type only — secret values are never printed. Skips
node_modules, .git, dist, and basic .gitignore entries. Exits
nonzero when effective (post-allowlist) findings exist, and reports
how many findings the allowlist suppressed.

allow records a known false positive. file:line stores only the
sha256 of that line (never the line or any secret); if the line
changes, the finding alerts again as a stale allowance — review it,
then re-run allow to renew. A path with no :line allows the whole
file, present and future findings alike; that is broader, the
command warns, and file:line is preferred. Never put a real secret
in --reason. allowed lists entries with status (active, stale,
whole file, file missing); disallow removes one by the same
file:line or path.

Allowlist: ~/Library/Application Support/dw-toolbox/whisper-allow.json
(mode 0600, atomic writes; DW_WHISPER_ALLOW_CONFIG overrides).
Nothing is seeded automatically. A corrupt config is an error,
never silently ignored. Doctor, sonic, the Angel pre-scan, and the
Master whisper-scan job use effective findings with the suppressed
count reported. The Whisper Man portrait shows in help only
(dw whisper --help); scans run without art.
--quiet / --no-animation are still accepted.
Aliases: dw whisperman, dw whispermen.
```

### tardis

```text
Usage: dw tardis [--no-sound] [--no-animation] [--quiet]
       dw tardis back [NAME]

The TARDIS — materialize the whole Cyberman setup.

dw tardis materializes: the police box fades in with a synthesized
wheeze-and-groan (generated in code, no recorded audio), then a status
board checks Command Center and the CybermanMac agent on this Mac, the
Moto G CybermanWatch phone API, and the iPhone 7 CybermanServer.
Read-only reachability checks with short timeouts; devices that do not
answer are reported with a hint, never fatal. Lights are checked in the
Command Center dashboard — no authenticated calls, no tokens.

--no-sound skips the sound, --no-animation skips the animation, --quiet
does both. Non-TTY output is always quiet.

dw tardis back [NAME] is time travel: it lists Weeping Angel snapshots
and prints dry-run restore instructions for the latest (or named)
snapshot. It never extracts or overwrites anything itself.

LAN hosts default to example addresses (phone 192.168.1.80,
server 192.168.1.82); set real addresses with
DW_TARDIS_PHONE_HOST / DW_TARDIS_SERVER_HOST.
```

### cyberman

```text
Usage: dw cyberman [status] [--no-animation] [--quiet]
       dw cyberman open
       dw cyberman upgrade

Cyberman — device control. You will be upgraded.

dw cyberman [status] prints DELETE. DELETE. and lands a status board for the Cyberman systems: Command
Center and CybermanMac agent on this Mac, the Moto G CybermanWatch
phone API, and the iPhone 7 CybermanServer. Read-only reachability
checks with short timeouts, reusing the TARDIS probes; systems that
do not answer are reported with a hint, never fatal. No sound.
The Cyberman portrait shows in help only (dw cyberman --help);
status runs without art. --no-animation / --quiet are still accepted.

dw cyberman open opens the Command Center dashboard
(http://127.0.0.1:8771 by default) in the default browser and prints
its URL; if no opener is found it just prints the URL.

dw cyberman upgrade is MUTATING: it runs ~/bin/cc-update, the Command
Center updater, streaming its output and propagating its exit code.
If cc-update is not installed it says so and does nothing.

LAN hosts default to example addresses (phone 192.168.1.80,
server 192.168.1.82), reuse the DW_TARDIS_* env vars, and accept
DW_CYBERMAN_* as a fallback. Alias: dw cybermen. Roster aliases
(daleks, angels, whisperman, whispermen, cybermen) route to the
canonical commands and do not inflate the command count.
```

### lan

```text
Usage: dw lan [check] [--json]
       dw lan list [--json]
       dw lan expect <name> <ip> [mac]

LAN check — are the pinned devices still at their pinned addresses?
Not a roster command (no portrait); dw network is the separate mac
network diagnostics alias.

dw lan alone is dw lan check: a board of known devices at their
expected IPs — Mac agent (TCP 8765), Moto G phone API (TCP 8770),
AiDot bulb (ARP presence via arp -n IP, plus bounded ping), iPhone 7
server (TCP 8000), gateway (ping / TCP 80). Read-only, 1.5s probe
timeouts. Drift is flagged with evidence when the ARP MAC at the
expected IP mismatches the recorded MAC, the recorded MAC is found
at a different IP in the ARP table, or a DW_TARDIS_* export disagrees
with a pinned config address. Exit 0 when all are answering with no
drift, 1 otherwise; --json for machine output. No automatic fix:
the board points at the router reservation / private Wi-Fi MAC and
prints the dw lan expect + export updates to run by hand.

dw lan list shows the effective pins and where each came from
(config, env, or default). dw lan expect <name> <ip> [mac] pins a
device (mac, moto, bulb, iphone, gateway — aliases phone, server,
router, … — or a new lowercase name for an extra ping-probed
device); the optional recorded MAC enables ARP drift detection.
Writes ~/Library/Application Support/dw-toolbox/lan.json atomically
at mode 0600; bad name/IP/MAC exits 2. Prints the export line that
keeps dw tardis / dw cyberman probing the same address.

Expected addresses resolve config file first, then
DW_TARDIS_PHONE_HOST / DW_TARDIS_SERVER_HOST /
DW_TARDIS_MAC_AGENT_HOST, then the built-in defaults — Joseph's
pinned map (192.168.254.79 Mac, .80 Moto G, .82 bulb, .86 iPhone 7,
.254 gateway), editable via dw lan expect. DW_LAN_CONFIG overrides
the config path. dw sonic lan points the screwdriver at this board.
```
