# Legacy command migration inventory

The preserved legacy dispatcher and self-test define 47 dispatched commands. The TypeScript CLI adds thirteen commands with no legacy equivalent: `integration-audit`, `release` (dry-run-first release cutter for the running dw-toolbox checkout: realpath-located like `update`; bare `dw release [patch|minor|major]` prints plan/blockers and changes nothing; `--yes` needs a terminal plus typed exact-version/tag/RELEASE confirmation, refuses dirty/detached/no-upstream/behind/diverged/existing-tag, bumps package.json + package-lock root version fields, gates on npm run check, commits "Release vX.Y.Z", annotated-tags, pushes branch + tag, never force; mid-way failure reports state + exact recovery), `update` (self-update of the running dw-toolbox checkout: realpath-located, package-name and git-top-level verified, dirty-tree refusal with count, git pull --rebase + npm ci --ignore-scripts + build + dw test self, version/commit before-after, `--check` fetch-only behind/ahead; never stash/force), `completion` (zsh/bash completion scripts plus atomic zsh install that never edits ~/.zshrc; `dw --version` meta route reads package.json), `companion` (first-run onboarding for a fresh public-repo clone: Node/git/self-test-route checks, DW_TARDIS_* host-export explanation, per-item-yes ~/.zprofile appends that never overwrite or duplicate, Master job enables and LAN pins delegated to `dw master enable` / `dw lan expect`; non-TTY and `--dry-run` are plan-only; never commits, pushes, or schedules by itself), `lan` (pinned-LAN-device check: answering board for Mac/Moto G/bulb/iPhone 7/gateway at their expected IPs, ARP drift detection, `expect`/`list` pin config; not roster, no portrait), `sonic` (sonic screwdriver point-and-buzz: read-only numbered findings across the toolbox, per-item-yes fixes delegating to existing safe actions, never auto-fixes secrets/cloud/dirty commits), `master` (scheduler: allowlisted roster jobs on macOS LaunchAgent schedules, nothing enabled by default, angel-snapshot the only scheduled mutating job with its secret pre-scan intact), plus the Doctor Who roster commands `dalek` (cleanup: read-only scan, Trash-only exterminate with dry-run default), `angel` (Weeping Angel backup snapshots with manifest/checksum, dry-run restore, Trash-only prune keeping the newest 4 by default), `whisper` (Whisper Men secret scanner, values never printed), `tardis` (materialization animation/sound plus Cyberman setup status board, Angel snapshot time travel), and `cyberman` (device-control status board, dashboard open, cc-update upgrade). Roster aliases (`daleks`, `angels`, `whisperman`, `whispermen`, `cybermen`) route to the canonical commands and do not inflate the count. Phase 1 namespaces (2026-12-21) made two-word family names canonical for 14 commands (`dw git status|check|recovery|sync|release-check`, `dw project snapshot|test|preflight|verify|config-check|report`, `dw test self|integration|hardening`), Phase 2 namespaces (2026-12-22) did the same for 14 more (`dw backup source|verify|recovery-plan`, `dw data backup|verify|restore-drill`, `dw cleanup preview|safe`, `dw mac disk|large-files|network|backup|startup`, `dw node audit`), and Phase 3 namespaces (2026-12-22) finished the grammar with the 11 AWS commands (`dw aws whoami|audit|stack|lambda|api|iam|cost|backup-inventory|changeset|recovery-inventory|dynamodb-backup`); every old one-word name is preserved as a permanent alias routing identically (`dw help aliases`), so the legacy names in the table below still work, and the count stayed 55 canonical leaf commands through Phase 2, 56 through Phase 3 (`lan`, added 2026-12-22 with no legacy equivalent and outside the parity audit, brings it to 56), 57 since `companion` (added 2026-12-22, also no legacy equivalent and outside the parity audit), 58 since `completion` (added 2026-12-22, likewise; `dw --version` is a meta route and not counted), 59 since `update` (added 2026-12-22, likewise), and 60 since `release` (added 2026-12-22, likewise). The TypeScript CLI registers all 47 legacy names (39 under their canonical two-word spellings, plus aliases) and publishes the primary `dw` executable; the Bash fallback is `cv-bash`. Registration is not, by itself, proof of full behavioral parity; delegated commands and environment-dependent behavior are called out below.

Rename note (2026-12-21): the TypeScript CLI was renamed from `cv` to `dw` (Doctor Who) and the package from `cv-toolbox` to `dw-toolbox`; `cv-parity-smoke.sh` became `dw-parity-smoke.sh`. Legacy Bash filenames (`legacy/bin/cv-*`), the `cv-mcp`/`cv-deploy` external launchers, state paths under `~/Library/Logs/cv-toolkit` and `~/Library/Caches/cv-toolkit`, and `CV_*` environment variables were deliberately not renamed.

| Group            | Legacy commands                                                                                                                                            | TypeScript status                                                                                                                    |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Project/workflow | status, snapshot, doctor, test, preflight, release-check, sync                                                                                             | Implemented in TypeScript                                                                                                            |
| Project/workflow | verify                                                                                                                                                     | TypeScript argument parsing, saved project selection, pinned Dockerfile generation, Colima/image/container orchestration implemented |
| Project/workflow | deploy                                                                                                                                                     | TypeScript launcher; authoritative deployment program remains inside the existing container                                          |
| AWS              | aws whoami, aws audit, aws stack, aws lambda, aws api, aws iam, aws cost, aws backup-inventory, aws changeset, aws recovery-inventory, aws dynamodb-backup | Implemented in TypeScript; backup creation requires exact interactive confirmation                                                   |
| Mac/system       | disk, large-files, network, docker, mac-backup, mac-startup, pi-health                                                                                     | Implemented in TypeScript                                                                                                            |
| Mac/system       | novnc                                                                                                                                                      | Implemented in TypeScript, including key-only `.env` config output (all values redacted) and secure hidden password input            |
| Mac/system       | mcp                                                                                                                                                        | Implemented in TypeScript; preserves the established `cv-mcp` / `cv-mcp-stop` launchers, status PID checks, and restart sequencing   |
| Git/recovery     | git-check, git-recovery, backup, backup-verify, cleanup-preview, cleanup-safe, recovery-plan, data-backup, data-verify, data-restore-drill                 | Implemented in TypeScript                                                                                                            |
| Diagnostics      | vault-integrity, config-check, node-audit, playwright, report-json, self-test                                                                              | Implemented in TypeScript                                                                                                            |
| Diagnostics      | integration-test, hardening-test                                                                                                                           | Implemented as isolated Vitest suites                                                                                                |

## Preserved source observations

- Most legacy modules were resolved from `~/.local/bin`.
- `mcp` was resolved from `~/bin/cv-mcp-control`. Its lifecycle behavior is implemented in TypeScript while retaining the established `~/bin/cv-mcp` and `~/bin/cv-mcp-stop` launchers, preserving the existing Terminal-tab and process-startup behavior.
- `novnc` is sourced from `legacy/local-bin/cv-novnc`.
- `sync` (now canonical `git sync`, alias `sync`) was inline in the dispatcher.
- `verify` (now canonical `project verify`, alias `verify`) owns its option parser, saved project-directory setting, pinned Linux image, and Colima orchestration. These responsibilities have been ported into TypeScript.
- `deploy` is intentionally a Mac-side launcher. AWS authentication, CloudFormation review/approval/execution, and health checks belong to the container-side program. The TypeScript command preserves that boundary.
- The legacy tree contains additional standalone utilities and historical copies that are not dispatcher routes; they are not included in the 47-command parity count.
- The old `_cv-common` helper and root `install.sh` were absent from the preserved tree. Shared path resolution and confirmation behavior have been implemented in TypeScript rather than relying on those missing files.
- `mcp` and `deploy` remain intentionally delegated at the system boundary; their external launchers/container program are dependencies, not missing TypeScript command registrations.

## Validation

- `npm run check` passed on the configured Mac development environment after archive, cleanup, subprocess, AWS, and saved-project-config hardening.
- TypeScript typecheck and production build passed.
- Latest full Vitest run: 16 test files and 104 tests passed, including ten archive validation cases, five executable-resolution tests, non-interactive DynamoDB backup protection, symlink-safe cleanup, safe saved-project configuration, noVNC credential redaction, and Raspberry Pi stdin forwarding.
- The CLI self-test (`dw test self`, alias `dw self-test`) confirmed all 60 canonical command names are registered, with the 39 old one-word names checked as aliases (not counted). The packaged install self-test also passes against all 60 compiled help routes plus the alias help routes without source/test files.
- The check workflow also ran the integration and hardening suites independently; 14 integration tests, 17 hardening tests, six integration-audit argument tests, and three project Git-check tests passed.
- Shared subprocess runner tests cover inherited stdio, explicit stdin forwarding/closure, cwd selection, nonzero exit, and executable launch failure.
- Sync tests use temporary bare remotes/worktrees and cover command order, failure propagation, dirty trees, detached HEAD, missing origin, and in-progress merge.
- Git check and git release-check now propagate `git diff --check` failures; git release-check also propagates fetch failures when an origin is configured.
- Archive hardening tests reject traversal (including Windows-drive and backslash forms), absolute paths, symlinks, hard links, special files, and corrupt archives before extraction.
- Cleanup tests cover non-confirmed cancellation, limited deletion scope, and symlink safety across both final targets and parent path components.
- Saved verification-project settings are written atomically so a pre-existing symlink cannot redirect the write to another file.
- The Raspberry Pi health command now sends its read-only diagnostic script through SSH stdin and rejects option-like host values.
- Optional Lambda log-stream inspection no longer turns a successful configuration lookup into a failure when CloudWatch Logs access is denied.
- The dependency audit reported zero known vulnerabilities. The read-only Bash-versus-TypeScript parity smoke comparison matched all 14 selected non-AWS, non-network commands on the configured Mac environment. Additional exact fixture comparisons passed for MCP status, backup verification, and encrypted data verification with and without a checksum sidecar. Encrypted data verification and isolated restore drills now have controlled age and GPG decryptor tests, including missing-tool handling, checksum rejection, and preservation of nested restored content. Snapshot, recovery-plan, and JSON report workflows were exercised with temporary destinations and restrictive file permissions. Source and encrypted data backup creation were exercised through interactive confirmation in temporary destinations, with checksum, metadata, permissions, and secret-exclusion checks; a controlled age executable was used rather than a real encryption identity. Network diagnostics now match the legacy output and omit MAC addresses and private resolver details.
- Shared child-process output handling is centralized in `src/core/command.ts`.
- The initial migration and CLI help-dispatch work were already committed locally on `main`. The documentation, parity, and additional hardening changes from this pass remain uncommitted. The TypeScript CLI is installed as the primary `dw` command; the preserved Bash implementation remains available as `cv-bash`. No remote push, merge, or deployment has occurred.

## Remaining parity work

There are no currently identified missing command registrations. The 47-command legacy parity matrix and remaining safe-to-run gaps are tracked in [docs/legacy-parity-audit.md](legacy-parity-audit.md). Full behavioral parity still requires a command-by-command comparison against the original Bash implementations and their external dependencies, especially the delegated `mcp` and `deploy` paths. Keep `cv-bash` available as the rollback path while remaining side-effecting and externally delegated commands receive further real-environment verification.

## Automated integration audit

Run the consolidated audit from the repository checkout:

```sh
dw integration-audit
```

The command runs the complete local check, Git whitespace validation, and read-only MCP
server/tunnel status. It also checks the Colima/Docker engine and AWS identity when those
tools are available. Missing optional infrastructure is recorded as skipped; use
`--require-docker` or `--require-aws` when those checks are mandatory for the environment.

An encrypted backup restore drill can be included explicitly:

```sh
dw integration-audit --restore-archive /path/to/backup.age
```

The restore drill uses the existing isolated restore destination. It does not restore over
the working checkout or production data. The command does not start or stop MCP processes,
start Colima, change AWS resources, modify Git state, or deploy. It writes a mode-0600 JSON
report under `~/Library/Logs/cv-toolkit` (or `CV_REPORT_DIR`) and returns a nonzero exit
code when a required check fails.
