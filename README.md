# DW Toolbox

![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg) ![Node >= 24](https://img.shields.io/badge/node-%3E%3D24-brightgreen.svg) ![macOS](https://img.shields.io/badge/platform-macOS-lightgrey.svg)

**A personal TypeScript CLI — the Doctor Who edition (formerly `cv`).**

DW Toolbox is the TypeScript migration of a Collector's Vault command
toolkit, renamed for Doctor Who on 2026-12-21: package `cv-toolbox` became
`dw-toolbox`, and the command `cv` became `dw`. It covers project and Git
operations, host diagnostics, backups and recovery, AWS inspection, and
guarded development workflows — plus a small roster of Doctor Who enemies,
each assigned a job (see [The roster](#the-roster)).

It provides a typed, testable CLI while preserving important system
boundaries: the preserved Bash **cv-bash** entry point remains available for
compatibility, MCP lifecycle behavior continues to use established launchers,
and deployment orchestration remains inside its existing container.

> **CLI status:** the TypeScript CLI is the primary **dw** command. The preserved Bash implementation remains available as **cv-bash** for compatibility and parity checks.

> **Personal project, public code:** this toolbox was built for one
> person's machines and workflows, so paths, defaults, and integrations
> assume that setup — expect to adapt them. It is open source under the
> MIT License (see [LICENSE](LICENSE)).

## Capabilities

| Area                      | Features                                                                                               |
| ------------------------- | ------------------------------------------------------------------------------------------------------ |
| Project and Git           | Worktree status, preflight, tests, release review, Git recovery inspection, configuration inventory    |
| Verification              | Pinned Linux/Node/Playwright verification through Docker and Colima                                    |
| AWS                       | Identity and read-only inventory for CloudFormation, Lambda, IAM, APIs, costs, backups, and recovery   |
| macOS and systems         | Disk, large-file, network, Docker/Colima, Time Machine, startup-item, and Raspberry Pi diagnostics     |
| Backup and recovery       | Source archives, encrypted data backups, SHA-256 verification, isolated restore drills, scoped cleanup |
| Integration diagnostics   | Local checks plus read-only MCP, Docker, and AWS connectivity checks                                   |
| Special workflows         | MCP launchers, noVNC lab operations, deployment-container handoff, JSON reports, recovery plans        |
| Cleanup (Dalek)           | Read-only junk scan; Trash-only extermination with dry-run default                                     |
| Snapshots (Angels)        | Timestamped, checksummed backup snapshots; dry-run restore                                             |
| Secret scan (Whisper)     | Leaked-token scan reporting file:line and type only, never values                                      |
| Materialize (TARDIS)      | Police-box materialization + Cyberman setup status board; Angel time travel                            |
| Point-and-buzz (Sonic)    | Numbered findings across the toolbox; per-item-yes fixes delegating to safe actions                    |
| Scheduler (Master)        | Always watching: allowlisted roster jobs on macOS LaunchAgent schedules, nothing enabled by default    |
| Onboarding (Companion)    | First-run setup for a fresh clone: checks, LAN host exports, Master jobs, LAN pins — per-item yes only |
| Device control (Cyberman) | Cyberman systems board, open Command Center dashboard, run cc-update upgrade                           |

## Requirements

Core: macOS or Linux, Node.js 24 or newer, npm, and Git.

Optional integrations, depending on the command:

- AWS CLI with an already configured profile
- Docker and Colima for container-backed verification
- age or GPG for encrypted data backups
- Python 3 for archive validation and selected diagnostics
- SSH for Raspberry Pi health checks
- Existing MCP launchers at ~/bin/cv-mcp and ~/bin/cv-mcp-stop
- The configured deployment container for deployment handoff

The CLI does not install or configure these dependencies automatically.

## Install and verify

From the repository root:

```sh
npm ci --ignore-scripts
npm run check
```

Build and run the CLI directly:

```sh
npm run build
node dist/cli.js help
node dist/cli.js git status
```

On the author's Mac the installed `dw` command is a symlink at `~/bin/dw`
pointing at this checkout's built `dist/cli.js` (with `~/bin` on `PATH`).
After rebuilding, the symlink picks up the new build automatically; recreate
it with `ln -sf "$PWD/dist/cli.js" ~/bin/dw` if it ever goes missing.
`npm link` from this checkout also works as an alternative install; remove
that global developer link with `npm unlink -g dw-toolbox`. The legacy Bash
launcher is preserved separately as `~/bin/cv-bash`.

Packed installs contain the compiled runtime and operator documentation, not the TypeScript source or test suite. The `prepack` hook rebuilds `dist`; packaged `dw test self` validates all 60 command help routes. Focused integration and hardening test commands remain source-checkout-only.

Use `dw` for the TypeScript CLI. Use `cv-bash` only when comparing against or temporarily falling back to the preserved Bash implementation.

### Getting started: `dw companion`

New clone? Run the companion first:

```sh
dw companion            # terminal walkthrough, one yes per change
dw companion --dry-run  # plan only, changes nothing
```

`dw companion` is the first-run onboarding: it checks Node >= 24, git
present, and the `dw test self` route, explains the `DW_TARDIS_*` LAN
host exports (`DW_TARDIS_PHONE_HOST` for the Moto G CybermanWatch
phone API, `DW_TARDIS_SERVER_HOST` for the iPhone 7 CybermanServer,
`DW_TARDIS_MAC_AGENT_HOST` for the Mac CybermanMac agent), and then
offers — in a terminal only, each with its own yes — to append missing
exports to `~/.zprofile` (prompted values, defaults from your `dw lan`
pins; existing export lines are never overwritten or duplicated),
enable Master scheduler jobs chosen from the allowlist (delegated to
`dw master enable`), and pin LAN devices (delegated to
`dw lan expect`). Non-TTY runs and `--dry-run` print the plan and
change nothing. Companion never commits, pushes, or enables a
schedule by itself. It sits after the Master in help: Doctor
diagnoses, sonic fixes, Master schedules, companion onboards.

### Keeping current: `dw update`

```sh
dw update          # pull, install, build, self-test this checkout
dw update --check  # fetch and report behind/ahead only
```

`dw update` self-updates the dw-toolbox checkout the running `dw`
lives in: it resolves the realpath of the running CLI (the `~/bin/dw`
symlink points into the checkout), verifies `package.json` says
`dw-toolbox` and the folder is a git worktree top level, and refuses
a dirty worktree with the change count (exit 1 — it never stashes,
forces, or commits for you). On a clean tree behind its upstream it
runs `git pull --rebase`, `npm ci --ignore-scripts`, `npm run build`,
and `dw test self` on the new build, printing version and commit
before and after; already current skips the rest. `--check` only
fetches and reports behind/ahead. A packaged install cannot update
itself and gets a clear error. It sits after companion in help:
onboards, then self-updates.

### Cutting a release: `dw release`

```sh
dw release          # dry-run plan: 1.0.0 -> 1.0.1, tag v1.0.1, steps, blockers
dw release minor    # dry-run plan for a minor bump (major works too)
dw release --yes    # do it for real (terminal + typed confirmation)
```

`dw release` cuts a release of this checkout (located like
`dw update`). Dry-run is the default: it prints the plan — current
version -> next (patch unless `minor`/`major` is named), tag
`vX.Y.Z`, every step, and any blockers — and changes nothing: no
fetch, bump, commit, tag, or push. `--yes` does it for real and
only in a terminal, after you type the exact next version (or its
`v`-prefixed tag, or `RELEASE`); it refuses a dirty worktree,
detached HEAD, missing upstream, a branch behind or diverged from
its upstream (checked after a fresh fetch), and an existing tag,
local or on the remote. Steps: bump `package.json` (and the
`package-lock.json` root version fields), `npm run check`, commit
`Release vX.Y.Z`, annotated tag, then push branch + tag together —
never force. A mid-way failure reports the exact state and the
recovery commands; nothing is rolled back automatically. It sits
after update in help: onboards, self-updates, releases.

## Usage

```sh
dw COMMAND [ARGUMENTS]
dw help
dw COMMAND --help
dw --version
```

`dw --version` (also `dw version`) prints the version from
`package.json`, the single source of truth:
`dw-toolbox 1.0.0 (Doctor Who edition)`. It is a meta route like
`dw help` and does not count as a leaf command.

### Shell completion

```sh
dw completion zsh       # print the zsh completion script
dw completion bash      # print the bash completion script
dw completion install   # write ~/.zsh/completions/_dw
```

Completion covers canonical commands, families and members, permanent
aliases, roster subcommands, Master jobs, and LAN device names.
`install` writes atomically and prints the `fpath`/`compinit` snippet
to add to `~/.zshrc` by hand — it never edits `~/.zshrc` itself.

Some commands own their own option parser and provide more detailed help than the generic dispatcher.

## The roster

The Doctor Who naming is not just decoration — each enemy has a job:

| Who                   | Job                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **The Doctor**        | The boss — everything goes through him. `dw doctor` with no path runs the prerequisite check, then conducts the whole roster as one checkup: Cyberman systems answering, Dalek reclaimable junk, latest Angel snapshot and its age, Whisper sweep of the current repo, and a verdict. `dw doctor --all` adds a cross-repo summary of every git repo in `~/Documents/Code` (`DW_SONIC_CODE_ROOT` overrides, same convention as sonic): branch, dirty count, behind/ahead upstream, no-remote/no-upstream/detached flags, and a totals line; the verdict logic is unchanged. `dw doctor [PATH]` is the original prerequisite check, unchanged. No portrait — he's the boss, not an enemy.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| **Sonic screwdriver** | Point-and-buzz. `dw sonic scan [SCOPE]` is read-only numbered findings across git/aws/system/backup/diagnostics (or one repo); `dw sonic fix [N\|SCOPE]` re-scans and walks findings with a per-item yes, delegating to existing safe actions only (git sync, angel snapshot, dalek exterminate dry-run-first, cyberman upgrade); `dw sonic <target>` diagnoses one repo/angel/dalek/cyberman/tardis/whisper/doctor/lan and offers its fixes on the spot; the system category carries one aggregated LAN drift/not-answering finding when `dw lan check` is not clean (point-only, never auto-fixed). A dirty-repo finding offers a guided commit (changed files, Whisper pre-check with allowlist respected, your typed message, git add -A + commit, separate push yes to the current branch's upstream only; non-TTY prints exact commands). Never auto-fixes secrets, cloud changes, force-push, merge, or permanent delete; mutating fixes need a terminal yes. Sits right after the Doctor in help: he diagnoses, sonic acts. Portrait in help only.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| **The Master**        | Scheduler — always watching, always scheming; the drums are a heartbeat schedule. `dw master list` shows the allowlisted jobs (`angel-snapshot` weekly, `dalek-scan`, `whisper-scan`, `doctor-checkup`, `sonic-scan`), schedules, enabled state, and last run/result. `dw master enable <job> [--daily HH:MM\|--weekly DAY HH:MM\|--every Nh]` writes a LaunchAgent plist and bootstraps it, printing exactly what will run and when; `disable` boots it out and removes the plist; `run <job>` executes now; `log [job]` tails history. Nothing is enabled by default or by the installer, there are no arbitrary commands, and no git sync/push is ever scheduled. `angel-snapshot` is the only scheduled mutating job and keeps its Whisper secret pre-scan: scheduled snapshots abort if the source whispers unless enabled with `--force-secrets` explicitly. `dalek-scan` is report-only on schedule. `dw master notify on\|off\|status [--endpoint URL]` (plus `notify test`) is opt-in and OFF by default: scheduled runs with findings / a non-clean result POST a JSON summary `{job, verdict, counts, exitCode, summary, timestamp}` to the explicitly configured endpoint; clean and manual runs send nothing. There is no default or guessed phone endpoint — the CybermanWatch phone API has no notify route yet, so a phone-side endpoint is still needed for real watch delivery. The token comes only from `DW_NOTIFY_TOKEN` (Bearer; never stored, logged, or printed), TLS verification is on by default (the pinned self-signed phone certificate needs explicit `DW_NOTIFY_INSECURE=1`, warned in status), the POST times out at 5s, and a missing endpoint/token or failed POST appends the payload to `~/Library/Logs/dw-toolbox/master-notify.jsonl` and logs a line — notify failure never fails the job. Sits right after sonic in help: Doctor diagnoses, sonic fixes, Master schedules. Portrait in help only. |
| **Cybermen**          | Device control. `dw cyberman` prints DELETE. DELETE. and lands a status board for the Cyberman systems — Command Center and CybermanMac agent on the Mac, the Moto G CybermanWatch phone API, the iPhone 7 CybermanServer; `dw cyberman open` opens the Command Center dashboard, and `dw cyberman upgrade` runs `~/bin/cc-update` (the one mutating roster subcommand). The Cybermen themselves live in separate Cyberman apps — CybermanWatch (Apple Watch ↔ Moto G bridge), Cyberman Command Center (Mac dashboard), and CybermanServer (jailbroken iPhone 7 home server). `dw git sync` also runs `cc-update` as part of its fetch → rebase → update → push sequence.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| **Dalek**             | Cleanup. `dw dalek scan` finds reclaimable junk (Desktop screenshots, old Downloads installers/archives, duplicates, caches); `dw dalek exterminate` moves selected categories to the Trash. Dry-run by default — nothing moves without `--yes`, and nothing is ever permanently deleted.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| **Weeping Angels**    | Backups. `dw angel snapshot` runs a Whisper secret pre-scan first (warns with the count and requires an explicit yes if the source whispers; non-interactive runs abort unless `--force-secrets`), then captures a timestamped, checksummed archive so files don't disappear when you blink; `dw angel list` / `verify` check them, `restore` is dry-run only, and `dw angel prune [--keep N] [--yes]` keeps the newest N snapshots (default 4) and moves older archive+manifest pairs to the Trash — dry-run by default, never permanent delete, never the newest.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| **Whisper Men**       | Secret scanning. `dw whisper scan` hunts leaked tokens and passwords in a tree and whispers back where they are — file, line, and type only. Secret values are never printed. Known false positives go on the allowlist (`dw whisper allow <file:line> [--reason TEXT]`, `dw whisper allowed`, `dw whisper disallow <file:line                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | path>`): a line allowance stores only that line's sha256, so a changed line alerts again as stale; a path-only allowance covers the whole file (broader, warned). Doctor, sonic, the Angel pre-scan, and the Master whisper-scan job use effective (post-allowlist) findings with the suppressed count reported. |
| **The TARDIS**        | Materialization + time travel. `dw tardis` fades the police box in with a synthesized wheeze-and-groan, then lands a status board for the whole Cyberman setup (Command Center and CybermanMac agent on the Mac, Moto G phone API, iPhone 7 server). `dw tardis back` travels to a Weeping Angel snapshot with dry-run restore instructions.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |

Phase 1 namespaces (2026-12-21) group the plain functional commands
into two-word families — `dw git …` (status, check, recovery, sync,
release-check), `dw project …` (snapshot, test, preflight, verify,
config-check, report), and `dw test …` (self, integration, hardening).
Phase 2 namespaces (2026-12-22) add `dw backup …` (source, verify,
recovery-plan), `dw data …` (backup, verify, restore-drill),
`dw cleanup …` (preview, safe), `dw mac …` (disk, large-files,
network, backup, startup), and `dw node audit`. Phase 3 namespaces
(2026-12-22) add `dw aws …` (whoami, audit, stack, lambda, api, iam,
cost, backup-inventory, changeset, recovery-inventory,
dynamodb-backup), finishing the grammar; each family's
`--help` lists its members. The old one-word names (`dw status`,
`dw sync`, `dw test`, `dw self-test`, `dw disk`, `dw cleanup-safe`,
…) are permanent aliases that route identically with no deprecation
warning — `dw help aliases` prints the full table. Two collisions to
know: `dw test [PATH]` still runs the project checks (alias for
`dw project test`), while `dw test self|integration|hardening` are
the test family and `dw test --help` shows that family; likewise
`dw backup [PATH]` still creates a source archive (alias for
`dw backup source`), while `dw backup source|verify|recovery-plan`
are the backup family and `dw backup --help` shows that family. Roster
aliases work too: `dw daleks`, `dw angels`, `dw whisperman`,
`dw whispermen`, and `dw cybermen` route to the canonical commands
(aliases don't inflate the 60 canonical leaf-command count). Roster portraits show in
help only (`dw dalek --help`, `dw cyberman --help`, …); command
execution runs without art. `--quiet` / `--no-animation` are still
accepted. The TARDIS materialization is the exception — that
animation is the command itself.

### Project and Git

| Command                               | Purpose                                                             |
| ------------------------------------- | ------------------------------------------------------------------- |
| git status [PROJECT_PATH]             | Branch, commit, worktree status, and recent history                 |
| doctor [PROJECT_PATH] [--all]         | The Doctor: prerequisites; no path roster, --all cross-repo         |
| sonic scan\|fix\|<target>             | Sonic screwdriver: numbered findings, fix with a yes each           |
| master list\|enable\|disable\|notify  | The Master: scheduler — roster jobs on LaunchAgent schedules        |
| companion [--dry-run]                 | First-run onboarding: checks, host exports, Master jobs, pins       |
| update [--check]                      | Self-update this checkout: pull, install, build, test self          |
| release [patch\|minor\|major] [--yes] | Cut a release: dry-run plan default; --yes bumps/checks/tags/pushes |
| completion zsh\|bash\|install         | Shell completion scripts; install writes zsh completion             |
| project snapshot [PROJECT_PATH]       | Private diagnostic snapshot                                         |
| project preflight [PROJECT_PATH]      | Project readiness and required tooling                              |
| project test [PROJECT_PATH]           | Run supported project verification scripts                          |
| git release-check [PROJECT_PATH]      | Release readiness and Git state                                     |
| git sync [PROJECT_PATH]               | Fetch origin, rebase onto origin/main, run cc-update, then push     |
| git check [PROJECT_PATH]              | Git state and whitespace errors                                     |
| git recovery [PROJECT_PATH]           | Read-only recovery inspection                                       |
| project config-check [PROJECT_PATH]   | Configuration inventory                                             |
| vault-integrity [PROJECT_PATH]        | Local project metadata/integrity prerequisites                      |
| project verify [OPTIONS]              | Pinned Linux verification workflow                                  |
| deploy [OPTIONS]                      | Handoff to cv-deploy inside the configured deployment container     |

The git sync command refuses a missing repository, detached HEAD, dirty worktree, missing origin, or an in-progress Git operation. It does not abort a failed rebase and does not force-push. Resolve any failed rebase manually before retrying.

### AWS

| Command                                 | Purpose                                                        |
| --------------------------------------- | -------------------------------------------------------------- |
| aws whoami                              | Active AWS identity and CLI configuration                      |
| aws audit [REGION]                      | Read-only identity, stack, Lambda, and S3 inventory            |
| aws stack STACK_NAME [REGION]           | CloudFormation stack and recent events                         |
| aws lambda FUNCTION_NAME [REGION]       | Lambda configuration and recent log-stream metadata            |
| aws api HTTPS_URL                       | Bounded HTTPS endpoint request                                 |
| aws iam                                 | Account summary, role metadata, and local policy metadata      |
| aws cost [DAYS]                         | Cost Explorer for 1–90 days; default 30                        |
| aws changeset CHANGE_SET_NAME [REGION]  | Describe a change set; never executes it                       |
| aws backup-inventory [REGION]           | AWS backup inventory                                           |
| aws recovery-inventory [REGION]         | Recovery-related AWS inventory                                 |
| aws dynamodb-backup TABLE_NAME [REGION] | On-demand DynamoDB backup after exact interactive confirmation |

AWS commands use the configured AWS CLI identity. The default region is AWS_REGION, then AWS_DEFAULT_REGION, then us-east-2. Inspection commands are read-only. DynamoDB backup creation is the exception and requires interactive confirmation of the generated backup name.

### macOS and system diagnostics

| Command                     | Purpose                                               |
| --------------------------- | ----------------------------------------------------- |
| mac disk                    | Filesystem capacity and disk usage                    |
| mac large-files [DIRECTORY] | Large-file scan; defaults to the home directory       |
| mac network                 | Network interfaces, DNS, and connectivity             |
| docker                      | Docker and Colima availability/status                 |
| mac backup                  | Time Machine status, destinations, and recent backups |
| mac startup                 | macOS startup/login item inspection                   |
| pi-health USER@HOST         | Read-only Raspberry Pi health diagnostics over SSH    |
| lan check\|list\|expect     | Pinned LAN devices: answering board, drift detection  |
| node audit [PROJECT_PATH]   | Node/npm versions and dependency audit                |
| playwright [PROJECT_PATH]   | Playwright/browser test setup diagnostics             |

### Backup and recovery

| Command                                | Purpose                                                      |
| -------------------------------------- | ------------------------------------------------------------ |
| backup source [PROJECT_PATH]           | Source archive outside the repository                        |
| backup verify ARCHIVE.tar.gz           | Archive readability and checksum verification                |
| data backup SOURCE_DIRECTORY [OPTIONS] | Encrypted data archive                                       |
| data verify ARCHIVE.age or .gpg        | Encrypted archive and checksum verification                  |
| data restore-drill ARCHIVE.age or .gpg | Validate and restore into an isolated temporary location     |
| backup recovery-plan [PROJECT_PATH]    | Recovery-readiness report                                    |
| cleanup preview [PROJECT_PATH]         | Preview exact test-cache cleanup targets                     |
| cleanup safe [PROJECT_PATH] [--yes]    | Remove allowlisted test-cache directories after confirmation |

Encrypted data backup examples:

```sh
dw data backup ./data --recipient AGE_RECIPIENT
dw data backup ./data --gpg
dw data verify ~/Backups/collectors-vault-data/backup.age
dw data restore-drill ~/Backups/collectors-vault-data/backup.age
```

Choose exactly one encryption mode: **--recipient** for age or **--gpg** for GPG. Keep recipient/private-key material outside the backup archive.

### Special workflows and diagnostics

| Command                         | Purpose                                    |
| ------------------------------- | ------------------------------------------ |
| mcp {start/stop/status/restart} | Existing MCP server/tunnel launchers       |
| novnc [OPTIONS]                 | noVNC lab management                       |
| project report [PROJECT_PATH]   | Private machine-readable diagnostic report |
| test self                       | Source or packaged CLI self-test           |
| test integration                | Focused integration test suite             |
| test hardening                  | Focused hardening test suite               |
| integration-audit [OPTIONS]     | Consolidated local and integration audit   |

### Cybermen, Dalek, Angels, Whisper Men, the TARDIS, and LAN

```sh
dw dalek scan
dw dalek exterminate [--screenshots] [--downloads] [--duplicates] [--caches] [--yes]
dw angel snapshot [PATH]
dw angel list
dw angel verify [NAME]
dw angel restore [NAME]
dw angel prune [--keep N] [--yes]
dw whisper scan [PATH]
dw whisper allow <file:line|path> [--reason TEXT]
dw whisper allowed
dw whisper disallow <file:line|path>
dw tardis [--no-sound] [--no-animation] [--quiet]
dw tardis back [NAME]
dw cyberman [status] [--no-animation] [--quiet]
dw cyberman open
dw cyberman upgrade
dw lan [check] [--json]
dw lan list [--json]
dw lan expect <name> <ip> [mac]
```

**Dalek** — `scan` is a read-only report: Desktop screenshots, old Downloads
installers/archives (older than 7 days), duplicate files (newest copy kept),
cache sizes, Trash size, large files, and total reclaimable space. It deletes
nothing. `exterminate` moves selected junk to the macOS Trash — never
permanent delete. It is a dry run by default and prints every path; `--yes`
actually trashes. With no category flags, all categories are selected.
Safety: never touches `~/Documents/Code`, `~/Documents/Archive`, or the photo
library; Downloads younger than 7 days are skipped.

**Weeping Angels** — `snapshot` creates a timestamped `tar.gz` of `PATH`
(default `~/Documents/Code`) into `~/Documents/Archive/angel-snapshots/`,
with a manifest recording file count, bytes, and SHA-256. It excludes
`node_modules`, `dist`, `.next`, `coverage`, and `.cache`, and keeps Git
history. `list` shows snapshots newest first. `verify` checks the latest (or
named) snapshot's checksum and archive readability. `restore` is dry-run
only: it prints the exact extract command into a new folder and never
overwrites anything itself. `prune` keeps the newest N snapshots
(default 4; `--keep N`, N >= 1) and moves older archive+manifest pairs
to the Trash — dry-run by default listing name/date/size, `--yes`
actually trashes (never permanent delete), and the newest snapshot is
never pruned. The snapshot directory resolves like `list`
(`DW_ANGEL_DIR` overrides); the Trash is `~/.Trash` (`DW_TRASH_DIR`
overrides).

**Whisper Men** — `scan` searches `PATH` (default: current directory) for
leaked Telegram bot tokens, AWS keys, GitHub/Slack/OpenAI-style tokens,
private key headers, and generic token/password assignments. It reports
file:line and secret type only — secret values are never printed. It skips
`node_modules`, `.git`, `dist`, and basic `.gitignore` entries, and exits
nonzero when effective findings exist. Note that scanning this repo itself
flags the deliberately fake secrets in the Whisper test fixtures (and the
occasional false positive); that is expected until you allowlist them.

`dw whisper allow <file:line> [--reason TEXT]` records a known false
positive so scans stop alerting on it. A line allowance stores only the
sha256 of that line's content — never the line or any secret value — so if
the line changes, the finding alerts again, reported as a stale allowlist
entry; review it, then re-run `allow` to renew. `dw whisper allow <path>`
with no `:line` allows the whole file, present and future findings alike;
that is broader, the command warns, and file:line is preferred. Never put
a real secret in `--reason`. `dw whisper allowed` lists entries with their
status (active, stale, whole file, file missing); `dw whisper disallow
<file:line|path>` removes one. The allowlist lives in
`~/Library/Application Support/dw-toolbox/whisper-allow.json` (mode 0600,
atomic writes; `DW_WHISPER_ALLOW_CONFIG` overrides the path). Nothing is
seeded automatically, and a corrupt config is an error, never silently
ignored. Scans report how many findings were suppressed by the allowlist,
and the exit code follows the effective findings — the Doctor checkup,
sonic, the Angel snapshot pre-scan, and the Master `whisper-scan` job all
use the same effective findings, so an allowed false positive stops crying
wolf everywhere.

**Cybermen** — `dw cyberman` (alias `dw cybermen`) prints DELETE.
DELETE. and a status board for the Cyberman systems,
reusing the TARDIS reachability checks (Command Center, CybermanMac
agent, Moto G phone API, iPhone 7 server; read-only, short timeouts,
example LAN defaults via the same `DW_TARDIS_*` env vars, with
`DW_CYBERMAN_*` as fallback). `dw cyberman open` opens the Command
Center dashboard in the default browser. `dw cyberman upgrade` is the
one mutating roster subcommand: it runs `~/bin/cc-update` if installed,
streaming its output and propagating its exit code, and does nothing
(with a clear message) if cc-update is missing.

**The TARDIS** — `dw tardis` materializes the whole Cyberman setup: the
police box phases in and out with a flashing lamp and a synthesized
wheeze-and-groan (generated in code — no recorded audio, no external
files), then lands a status board checking Command Center and the
CybermanMac agent on this Mac, the Moto G CybermanWatch phone API, and
the iPhone 7 CybermanServer. Checks are read-only reachability probes
with short timeouts; a device that does not answer is reported with a
hint, never fatal. Lights are checked in the Command Center dashboard
(no authenticated calls, no tokens). `--no-sound`, `--no-animation`, and
`--quiet` tame the entrance; non-TTY output is always quiet. LAN hosts
default to example addresses and can be overridden with
`DW_TARDIS_PHONE_HOST` / `DW_TARDIS_SERVER_HOST`. `dw tardis back [NAME]`
is time travel: it lists Weeping Angel snapshots and prints dry-run
restore instructions for the latest (or named) one, never extracting or
overwriting anything itself.

**LAN** — `dw lan` (not a roster command, no portrait; `dw network`
stays the mac network diagnostics alias) checks the pinned devices are
still at their pinned addresses: Mac agent (TCP 8765), Moto G phone API
(TCP 8770), AiDot bulb (ARP + ping), iPhone 7 server (TCP 8000), and the
gateway (ping / TCP 80), read-only with 1.5s timeouts. Drift is flagged
when the ARP MAC at the expected IP mismatches the recorded MAC, the
recorded MAC is found at a different IP in the ARP table, or a
`DW_TARDIS_*` export disagrees with a pinned config address; exit 0
means all answering and no drift, 1 otherwise (`--json` for machine
output). There is no automatic fix — the board points at the router
reservation / private Wi-Fi MAC and prints the `dw lan expect` + export
updates to run by hand. `dw lan list` shows the effective pins;
`dw lan expect <name> <ip> [mac]` moves one (config
`~/Library/Application Support/dw-toolbox/lan.json`, atomic, mode 0600;
the optional recorded MAC enables ARP drift detection). Expected
addresses resolve config first, then `DW_TARDIS_PHONE_HOST` /
`DW_TARDIS_SERVER_HOST` / `DW_TARDIS_MAC_AGENT_HOST`, then the built-in
defaults — Joseph's pinned map (192.168.254.79 Mac, .80 Moto G, .82
bulb, .86 iPhone 7, .254 gateway), editable via `dw lan expect`.
`dw sonic lan` points the screwdriver at the same board.

### A typical session

```sh
# See what the Dalek can reclaim (read-only):
dw dalek scan
# DALEK SCAN — read-only, nothing deleted.
# Desktop screenshots: 5 item(s), 6.0 MB
# Caches: 60 item(s), 2.4 GB
# Total reclaimable: 2.4 GB across 65 item(s).

# Preview the extermination (moves nothing):
dw dalek exterminate
# EXTERMINATE — dry run. Nothing will be moved.
#   [screenshots] 2.1 MB  ~/Desktop/Screenshot ….png
#   [caches] 512.0 MB  ~/Library/Caches/go-build
# 65 item(s), 2.4 GB would move to Trash.

# Actually trash it (Trash only, recoverable until emptied):
dw dalek exterminate --yes
# EXTERMINATE! 65 item(s), 2.4 GB moved to Trash.

# Don't blink — snapshot the whole Code folder:
dw angel snapshot
# Don't blink. Snapshot angel-YYYYMMDD-HHMMSS captured.
#   Source:  ~/Documents/Code (… files, … MB)
#   Archive: ~/Documents/Archive/angel-snapshots/angel-YYYYMMDD-HHMMSS.tar.gz

# Materialize the whole Cyberman setup and see what answers:
dw tardis
# ● Command Center (this Mac)  answering … [127.0.0.1:8771]
# ✗ Moto G — CybermanWatch phone API  not answering  [192.168.1.80:8770]
# 3/4 systems answering. Allons-y!

# Wake the Cyberman and check his systems (alias: dw cybermen):
dw cyberman
# DELETE. DELETE.
# Cyberman systems status:
# ● Command Center (this Mac)  answering … [127.0.0.1:8771]
# 3/4 systems answering. You will be upgraded.

# Check a repo for leaked secrets before pushing it anywhere:
dw whisper scan ~/Documents/Code/some-repo
# Reports file:line and type only; clean tree exits 0.

# Allow a known false positive (hash-bound to that exact line):
dw whisper allow src/commands/special.ts:482 --reason "generic-secret false positive"
dw whisper allowed
# A changed line alerts again as stale; remove an entry with:
# dw whisper disallow src/commands/special.ts:482
```

### Verification options

```sh
dw project verify [PROJECT_PATH] [OPTIONS]
```

| Option                        | Purpose                                |
| ----------------------------- | -------------------------------------- |
| --repo PATH                   | Select repository path                 |
| --browser all/chromium/webkit | Select browser coverage                |
| --skip-check                  | Skip project check stage               |
| --skip-build                  | Skip build stage                       |
| --skip-e2e                    | Skip browser E2E tests                 |
| --staging-smoke               | Include staging smoke workflow         |
| --set-project PATH            | Save default verification project path |

The workflow uses the pinned Linux verification environment and Colima. Review the selected project and options before running a staging smoke test. The verification command does not create or modify AWS resources.

### MCP and noVNC

```sh
dw mcp status
dw mcp start
dw mcp restart
dw mcp stop
```

MCP lifecycle operations delegate to the existing ~/bin/cv-mcp and ~/bin/cv-mcp-stop launchers, preserving their established Terminal-tab and process behavior.

The noVNC command uses CV_NOVNC_LAB_DIR when set; otherwise it expects ~/Documents/Code/novnc-lab. Run dw novnc --help for supported lab actions. The `config` action redacts every `.env` value and sensitive-looking values in the Compose file; it does not print stored credentials.

## Legacy parity smoke test

`dw-parity-smoke.sh` compares the legacy Bash `cv-bash` command with the TypeScript `dw` command for a strict allowlist of read-only commands. It normalizes only volatile output such as timestamps, durations, temporary paths, disk sizes, inode counters, capacity percentages, and PIDs; wording, statuses, versions, and exit codes remain part of the comparison.

List the safe comparison set:

```sh
./dw-parity-smoke.sh --list
```

Run a focused local comparison without AWS or network checks:

```sh
./dw-parity-smoke.sh --only status,preflight,git-check,git-recovery,config-check,vault-integrity,cleanup-preview,playwright --no-aws --no-network
```

The `--only`/`--skip` keys are the legacy one-word names on purpose: the
script passes the same name to `cv-bash` (which only knows the legacy
names) and to `dw` (where they are permanent aliases).

Use `--keep-output DIRECTORY` to retain raw and normalized output for review. Treat those files as potentially sensitive: diagnostic output can contain local paths, host details, and AWS account metadata. The script excludes commands that mutate files, Git state, services, containers, backups, deployments, or cloud resources.

## Project selection

Project-oriented commands resolve the target in this order:

1. Explicit project path argument.
2. CV_PROJECT_DIR.
3. Current working directory.

The project verify command also supports saved project selection and its own --repo / --set-project options.

## Integration audit

Run the consolidated audit:

```sh
dw integration-audit
```

Require Docker/Colima and AWS checks to pass:

```sh
dw integration-audit --require-docker --require-aws
```

Include an encrypted backup restore drill:

```sh
dw integration-audit --restore-archive /path/to/backup.age
```

The audit runs local checks, Git whitespace validation, and read-only MCP/tunnel, Docker, and AWS identity diagnostics. Missing optional infrastructure is skipped unless its corresponding --require-* flag is supplied.

The audit does not start or stop MCP processes, start Colima, modify AWS resources, change Git state, or deploy. It writes a mode-0600 JSON report under ~/Library/Logs/cv-toolkit (or CV_REPORT_DIR) and returns nonzero when a required check fails.

## Safety model

- **Subprocesses:** arguments are passed as arrays; shell interpolation is disabled.
- **AWS:** inspection is read-only. Change-set inspection never executes a change set. DynamoDB backup creation requires exact interactive confirmation.
- **Data backups:** encryption with age or GPG is mandatory and the destination is external.
- **Restore drills:** archive paths, traversal entries, links, and special files are rejected before extraction.
- **Cleanup:** `cleanup safe` deletion is limited to named test-cache directories and requires confirmation. The Dalek only ever moves junk to the Trash (dry-run by default, `--yes` to act), never permanently deletes, and never touches `~/Documents/Code`, `~/Documents/Archive`, or the photo library.
- **Snapshots:** Angel snapshots are additive archives with SHA-256 manifests; `angel restore` is dry-run only and never overwrites anything itself. `angel prune` keeps the newest 4 by default (`--keep N`, N >= 1), is a dry run unless `--yes` is given, moves older archive+manifest pairs only to the Trash (never permanent delete), and never prunes the newest snapshot.
- **Materialization:** `tardis` checks are read-only reachability probes with short timeouts — no tokens, no authenticated calls, nothing started or stopped. `tardis back` restore is dry-run only, same as `angel restore`.
- **Master:** scheduling is opt-in per job by name; the installer enables nothing. Notify is opt-in and off by default, scheduled-findings-only, to an explicit endpoint only (no guessed phone endpoint; a phone-side notify route is still needed for watch delivery), token only from `DW_NOTIFY_TOKEN` and never stored/logged/printed, TLS verified unless `DW_NOTIFY_INSECURE=1` is set explicitly, 5s timeout, fallback file in the log dir, and notify failure never fails the job. Jobs are an allowlist (no arbitrary commands, no scheduled git sync/push, Dalek report-only). The one scheduled mutating job, `angel-snapshot`, keeps the Whisper secret pre-scan and aborts scheduled runs on findings unless `--force-secrets` was recorded at enable time. Config is mode 0600 under `~/Library/Application Support/dw-toolbox/`; logs under `~/Library/Logs/dw-toolbox/`.
- **Companion:** onboarding is opt-in per item; non-TTY and `--dry-run` print the plan and change nothing. `~/.zprofile` edits are append-only and never duplicate or overwrite an existing export line; Master enables and LAN pins delegate to `dw master enable` / `dw lan expect`. Companion never commits, pushes, or schedules anything by itself.
- **Sonic:** `sonic scan` is read-only (exit 1 when findings exist). `sonic fix` and point-and-buzz delegate to existing safe actions only, one terminal yes per item; non-TTY refuses to mutate and, for a dirty repo, prints the exact guided-commit commands instead. Guided commit lists changed files, Whisper-checks the repo (effective findings; any finding aborts with locations), requires your typed commit message (empty aborts), runs `git add -A` + commit, then asks separately before pushing the current branch to its upstream (detached HEAD / no upstream refuses the push). Secrets and cloud changes are never auto-fixed. Angel snapshots (sonic-triggered or direct) run a Whisper secret pre-scan first and require an explicit extra yes if the source whispers; non-interactive snapshots abort unless `--force-secrets` is given.
- **Cybermen:** `cyberman` status checks are the same read-only probes; `cyberman open` only opens the local dashboard URL. `cyberman upgrade` is mutating — it runs the installed `~/bin/cc-update` Command Center updater and nothing else.
- **LAN:** `lan check`/`list` are read-only probes (TCP, bounded ping, ARP table reads; no tokens, nothing started or changed on any device). `lan expect` writes only the mode-0600 lan config. Drift is reported with evidence and hand-run pin/export updates, never auto-fixed — router reservations and private Wi-Fi MAC settings stay Joseph's to change.
- **Secret scanning:** Whisper reports file:line and secret type only; values are never printed, logged, or included in reports. The allowlist (`dw whisper allow`) stores only a line's sha256 — never the line or a secret — in a mode-0600 config; a changed line re-alerts as stale, path-only allowances warn that they cover the whole file, and a corrupt allowlist config errors loudly instead of being ignored.
- **Reports:** diagnostic reports use restrictive file permissions and avoid printing environment secret values.
- **Release:** `dw release` is dry-run by default (plan + blockers, nothing changed). `--yes` needs a terminal and the typed exact version/tag/`RELEASE`, refuses dirty/detached/behind/diverged/existing-tag, bumps only the version fields, gates on the full `npm run check`, then commits, annotated-tags, and pushes branch + tag together — never force. Mid-way failures report state plus exact recovery commands; no automatic rollback.
- **Git sync:** dirty trees, detached HEAD, missing upstream state, and in-progress operations stop the workflow. There is no force-push or automatic rebase abort. `git release-check` performs a read-only fetch when `origin` exists, which updates local remote-tracking refs.
- **Deployment:** the Mac-side command hands off to the established container program. The container owns AWS identity, change-set review, approval, execution, and health checks.
- **Dependencies:** audit and diagnostic commands do not silently upgrade packages or install missing tools. The `project test` command may run `npm ci --ignore-scripts` when `node_modules` is absent and a lockfile is present. `project verify` may start Colima, pull/build its verification image, and run checks in a container.

Review command output before approving any operation that changes data or remote state.

## Environment variables

| Variable                 | Purpose                                                               |
| ------------------------ | --------------------------------------------------------------------- |
| CV_PROJECT_DIR           | Default project path for project-oriented commands                    |
| CV_REPORT_DIR            | Private diagnostic/integration report destination                     |
| CV_BACKUP_DIR            | Source backup destination                                             |
| CV_DATA_BACKUP_DIR       | Encrypted data backup destination                                     |
| CV_TOOLKIT_CONTAINER     | Deployment container name; default cv-toolkit-deploy                  |
| CV_NOVNC_LAB_DIR         | noVNC lab directory                                                   |
| DW_TARDIS_PHONE_HOST     | Moto G address for `dw tardis`/`dw cyberman` (default 192.168.1.80)   |
| DW_TARDIS_SERVER_HOST    | iPhone 7 address for `dw tardis`/`dw cyberman` (default 192.168.1.82) |
| DW_MASTER_CONFIG         | Master scheduler config path override                                 |
| DW_MASTER_LOG_DIR        | Master scheduler log directory override                               |
| DW_NOTIFY_TOKEN          | Master notify Bearer token (env only; never stored/logged/printed)    |
| DW_NOTIFY_INSECURE       | `1` disables notify TLS verification (pinned self-signed endpoint)    |
| DW_TARDIS_CC_HOST        | Command Center host for `dw tardis` (default 127.0.0.1)               |
| DW_TARDIS_MAC_AGENT_HOST | CybermanMac agent host for `dw tardis` (default 127.0.0.1)            |
| DW_LAN_CONFIG            | LAN pin config path override for `dw lan`                             |
| DW_WHISPER_ALLOW_CONFIG  | Whisper allowlist config path override for `dw whisper`               |
| AWS_PROFILE              | AWS CLI profile                                                       |
| AWS_REGION               | Preferred AWS region                                                  |
| AWS_DEFAULT_REGION       | Fallback AWS region                                                   |

Credentials are read through normal AWS CLI configuration and environment. Do not put credentials in command arguments, source files, reports, or this README.

## Development

| Script               | Purpose                                                       |
| -------------------- | ------------------------------------------------------------- |
| npm run deps:install | Install lockfile dependencies with lifecycle scripts disabled |
| npm run deps:update  | Update/install dependencies with lifecycle scripts disabled   |
| npm run format       | Format TypeScript, JSON, and Markdown                         |
| npm run format:check | Check formatting without writing files                        |
| npm run typecheck    | Type-check source and tests                                   |
| npm test             | Run Vitest                                                    |
| npm run build        | Compile TypeScript into dist/                                 |
| npm run check        | Formatting, typecheck, tests, build, and `dw test self`       |
| npm run audit        | npm dependency audit                                          |

Repository layout:

```text
src/
  cli.ts
  commands/
    angel.ts
    aws.ts
    backup.ts
    banners.ts
    companion.ts
    completion.ts
    cyberman.ts
    dalek.ts
    doctor.ts
    integration-audit.ts
    lan.ts
    master.ts
    project.ts
    release.ts
    roster-aliases.ts
    sonic.ts
    special.ts
    system.ts
    tardis.ts
    update.ts
    version.ts
    whisper.ts
  core/
    command.ts
    executable.ts
    process.ts
    sync.ts
tests/
docs/
legacy/
dw-parity-smoke.sh
dist/
```

Engineering conventions:

- Preserve strict TypeScript, noUncheckedIndexedAccess, and exactOptionalPropertyTypes.
- Use async/await for asynchronous operations.
- Pass subprocess arguments as arrays; do not build shell command strings from user input.
- Keep filesystem operations scoped to validated paths.
- Add tests for argument parsing, failure paths, and safety boundaries.
- Update this README and docs/migration-inventory.md when behavior or migration status changes.
- Run npm run check before considering a change complete.

## Migration boundaries

The TypeScript CLI is not yet a drop-in replacement for every legacy implementation detail.

- The TypeScript CLI is the primary installed `dw` command. The preserved Bash dispatcher remains available as `cv-bash` for rollback and parity checks.
- MCP lifecycle behavior intentionally delegates to existing local launchers.
- Deployment intentionally delegates to the existing cv-deploy program inside the deployment container.
- Historical standalone scripts in legacy/ are not necessarily dispatcher commands and are not included in the legacy command parity count.
- A registered command name is not proof of full behavioral parity. The clean packed-install test and safe live parity suite pass; commands with side effects or external dependencies remain covered by isolated tests or deferred live checks.

See [docs/migration-inventory.md](docs/migration-inventory.md) for command-by-command migration status and known boundaries.

## Troubleshooting

**dw is not found:** run node dist/cli.js help, or run npm run build first.

**A dependency is missing:** check that it is installed and visible on PATH. Install/configure optional integrations separately, then rerun the diagnostic.

**Docker or Colima is unavailable:** run dw docker. Start and validate Colima separately before retrying; the audit does not start it for you.

**AWS access is denied:** run dw aws whoami to inspect the active identity. The toolkit does not change IAM permissions to repair access failures.

**Git sync is refused:** run dw git status, dw git check, and dw git recovery. Resolve dirty files or in-progress operations manually; do not discard changes just to make git sync pass.

## Deliberately not renamed

The 2026-12-21 `cv` → `dw` rename changed the package, the command, help text,
and `cv-parity-smoke.sh` → `dw-parity-smoke.sh`. These were deliberately left
as `cv`, so don't "fix" them without thinking about what depends on them:

- `legacy/bin/cv-*` and `legacy/local-bin/cv-*` filenames — the preserved
  Bash implementation keeps its original names for parity comparison.
- `~/bin/cv-mcp`, `~/bin/cv-mcp-stop`, and the `cv-deploy` container program —
  external launchers other tooling already points at.
- `CV_*` environment variables (see the table above) and state paths under
  `~/Library/Logs/cv-toolkit` and `~/Library/Caches/cv-toolkit` — renaming
  these would orphan existing config, logs, and saved state.
- Container/image names such as `cv-toolkit-deploy`.

Subcommand names stayed the same through that rename; the later Phase 1
namespace rename (2026-12-21) made `git`/`project`/`test` families
canonical (`dw git status`, `dw project test`, `dw test self`, …), and
Phase 2 (2026-12-22) added `backup`/`data`/`cleanup`/`mac`/`node`
families (`dw mac disk`, `dw cleanup safe`, …), and Phase 3
(2026-12-22) added the `aws` family (`dw aws whoami`, …), while keeping every
old one-word name as a permanent alias (`dw help aliases`).

## Rollback

The TypeScript **dw** command is the primary installed CLI. The original Bash launcher remains available as **cv-bash** for rollback and parity checks; it has not been deleted.

## License

MIT — see [LICENSE](LICENSE).
