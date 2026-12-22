# Legacy CLI parity audit

Audit date: 2026-12-20  
Scope: the 47 legacy `cv` command names (now dispatched as `dw`; since the Phase 1 namespace rename on 2026-12-21, Phase 2 on 2026-12-22, and Phase 3 on 2026-12-22, 39 of them have canonical two-word family names — `dw git …`, `dw project …`, `dw test …`, `dw backup …`, `dw data …`, `dw cleanup …`, `dw mac …`, `dw node audit`, `dw aws …` — and the legacy one-word names in this audit remain permanent aliases, see `dw help aliases`) plus the TypeScript-only `integration-audit` command (48 commands at audit time). The Doctor Who roster commands added 2026-12-21 (`dalek`, `angel`, `whisper`, `tardis`, `cyberman`) have no legacy equivalent, are outside this parity audit, and bring the CLI to 53 commands total (54 since `sonic`, the point-and-buzz fixer added 2026-12-21, 55 since `master`, the scheduler added 2026-12-21, 56 since `lan`, the pinned-LAN-device check added 2026-12-22, 57 since `companion`, the first-run onboarding added 2026-12-22, 58 since `completion` (shell completion added 2026-12-22; `dw --version` is a meta route, not counted), 59 since `update` (self-update added 2026-12-22), and 60 since `release` (dry-run-first release cutter added 2026-12-22), all with no legacy equivalent and outside this audit) (roster aliases do not inflate the count).

This audit compares the installed legacy Bash dispatcher at `~/bin/cv-bash` with the built `dw` CLI. Live comparisons are limited to commands and arguments that can be run without changing repositories, deleting data, starting/stopping services, deploying, or creating cloud resources. Commands with side effects are assessed through source review and isolated tests instead of being executed live.

## Results

- **20 exact live comparisons** passed: the 14-command read-only smoke suite, plus `mcp status`, `novnc status`, `backup-verify`, `network`, and `data-verify` with both checksum-present and checksum-absent encrypted-archive fixtures.
- **0 exit-code mismatches** in the additional `integration-test` and `hardening-test` runs; both implementations returned exit code 0.
- The TypeScript `test` command was missing the legacy `check` stage. It now runs the same ordered script list: `typecheck`, `check`, `test`, `build`, `check:lambda-web`. A temporary-project regression test verifies all five stages and their order.
- `mcp status` output was brought into exact alignment with the legacy command. `backup-verify` now prints the checksum verifier's output, also restoring exact parity.
- `self-test` has a different contract: legacy Bash checks shell source, installer behavior, and installed helper-file parity; TypeScript checks route registration and runs the Vitest integration/hardening suites. Legacy `cv-bash self-test --source-only` passed 10 checks with one intentional skip. The default legacy self-test currently fails only its installed-file parity check because the installed `cv-bash` and several backup copies of `cv-verify` differ from the legacy toolkit source. The TypeScript self-test passed.

## Command-by-command disposition

| Command                  | Classification                    | Audit disposition                                                                                                            |
| ------------------------ | --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `status`                 | Read-only                         | Exact live match                                                                                                             |
| `snapshot`               | Writes a local report             | Temporary report generated, mode 0600; TypeScript includes additional diagnostic sections                                    |
| `doctor`                 | Read-only                         | Exact live match                                                                                                             |
| `test`                   | Runs project validation scripts   | Sequence restored; isolated regression test passed; not run against a live project                                           |
| `preflight`              | Read-only                         | Exact live match                                                                                                             |
| `release-check`          | Fetches remote refs               | Deferred; fetch changes local Git refs and requires network                                                                  |
| `sync`                   | Git mutation                      | Not run; rebases and pushes                                                                                                  |
| `verify`                 | Container/build workflow          | Not run live; isolated safety tests cover option validation and mocked Docker flow                                           |
| `deploy`                 | Deployment workflow               | Not run; can change AWS resources                                                                                            |
| `git-check`              | Read-only                         | Exact live match                                                                                                             |
| `git-recovery`           | Read-only                         | Exact live match                                                                                                             |
| `aws-whoami`             | AWS read-only                     | Not run in this parity pass                                                                                                  |
| `aws-audit`              | AWS read-only                     | Not run in this parity pass                                                                                                  |
| `aws-stack`              | AWS read-only                     | Not run; requires stack identifier                                                                                           |
| `aws-lambda`             | AWS read-only                     | Not run; requires function identifier                                                                                        |
| `aws-api`                | HTTPS request                     | Not run; requires a target URL                                                                                               |
| `aws-iam`                | AWS read-only                     | Not run in this parity pass                                                                                                  |
| `aws-cost`               | AWS read-only query               | Not run in this parity pass                                                                                                  |
| `aws-backup-inventory`   | AWS read-only                     | Not run in this parity pass                                                                                                  |
| `aws-changeset`          | AWS read-only                     | Not run; requires change-set identifier                                                                                      |
| `aws-recovery-inventory` | AWS read-only                     | Not run in this parity pass                                                                                                  |
| `aws-dynamodb-backup`    | Creates a billable AWS backup     | Not run; explicit approval required                                                                                          |
| `disk`                   | Read-only                         | Exact live match                                                                                                             |
| `large-files`            | Read-only                         | Exact live match                                                                                                             |
| `network`                | Read-only                         | Exact live match; TypeScript filters MAC addresses and private resolver details                                              |
| `docker`                 | Read-only                         | Exact live match                                                                                                             |
| `novnc`                  | Local service/container control   | Not run live; help and safety paths covered by tests                                                                         |
| `mcp`                    | Service lifecycle                 | `status` exact live match; start/stop/restart not run                                                                        |
| `mac-backup`             | Read-only                         | Exact live match                                                                                                             |
| `mac-startup`            | Read-only                         | Exact live match                                                                                                             |
| `pi-health`              | Remote SSH diagnostics            | Not run live; remote command construction covered by mocked test                                                             |
| `backup`                 | Creates a local archive           | Controlled interactive drill in a temporary repo; mode 0600, checksum valid, `.env` excluded                                 |
| `backup-verify`          | Read-only archive verification    | Exact live match with a temporary archive/checksum fixture                                                                   |
| `cleanup-preview`        | Read-only                         | Exact live match                                                                                                             |
| `cleanup-safe`           | Deletes allowlisted caches        | Not run live; confirmation and path safety covered by tests                                                                  |
| `recovery-plan`          | Writes a local report             | Temporary report generated, mode 0600; candidate directory sizes included                                                    |
| `data-backup`            | Creates encrypted archive         | Controlled interactive age-executable drill in temporary paths; archive, sidecar, metadata, permissions, exclusions verified |
| `data-verify`            | Reads/decrypts archive            | Exact live match with a controlled decryptor fixture, with and without checksum sidecar                                      |
| `data-restore-drill`     | Extracts into isolated directory  | Controlled decryptor fixture restored nested content into a fresh isolated directory; unsafe archive members rejected        |
| `vault-integrity`        | Read-only                         | Exact live match                                                                                                             |
| `config-check`           | Read-only                         | Exact live match                                                                                                             |
| `node-audit`             | Dependency/network inspection     | Not run; may invoke npm audit/network access                                                                                 |
| `playwright`             | Read-only                         | Exact live match                                                                                                             |
| `report-json`            | Writes a local report             | Temporary report generated, mode 0600; JSON field set matches legacy                                                         |
| `self-test`              | Toolkit regression suite          | Different contracts; both source-only legacy and TypeScript self-tests passed                                                |
| `integration-test`       | Mocked regression suite           | Both exit 0; output differs because legacy Bash and Vitest report formats differ                                             |
| `hardening-test`         | Mocked regression suite           | Both exit 0; output differs because legacy Bash and Vitest report formats differ                                             |
| `integration-audit`      | TypeScript-only integration audit | No legacy equivalent; writes a private report and optional restore drill                                                     |

## Remaining parity work

1. Run AWS read-only commands only when valid, intended resource identifiers and working credentials are available. No AWS resource creation or modification is part of this audit.
2. Keep the legacy Bash `self-test` installed-file drift separate from TypeScript CLI parity; repair the old installation only if the legacy installation is still intended to be maintained.
3. Add guarded parity fixtures for the remaining container/service commands where safe output comparison is possible.
4. Exercise the remaining local service/container lifecycle commands with mocked dependencies; live service start/stop/restart operations remain intentionally unrun.

## Verification performed

- `./dw-parity-smoke.sh --no-aws --full-diff`: 15 passed, 0 differences, 0 timeouts; five live AWS checks were skipped by request.
- Additional live comparisons: `mcp status`, `novnc status`, `backup-verify`, `network`, and `data-verify` (with and without checksum) exact matches after parity fixes.
- Safe report workflows (`snapshot`, `recovery-plan`, `report-json`) were exercised with temporary destinations; all outputs were mode 0600. The JSON report retained the same field set as legacy; the TypeScript snapshot adds diagnostics.
- Source and encrypted data backup creation were exercised with interactive pseudo-terminal confirmation and temporary destinations. Archive modes, checksum sidecars, metadata, and `.env` exclusion were verified; a controlled age executable was used, not a real encryption identity.
- `integration-test`: both implementations exited 0; output formats differ.
- `hardening-test`: both implementations exited 0; output formats differ.
- `cv-bash self-test --source-only`: 10 passed, 0 failed, 1 skipped.
- `dw test self` (alias `dw self-test`): passed.
- Full `npm run check`: passed after the validation-sequence, MCP status, checksum-output, archive-root validation, and streaming-checksum adjustments (104 tests across 16 files, build, and TypeScript self-test).
- `npm audit --audit-level=low`: zero known vulnerabilities.
- `npm pack --dry-run` and an isolated local package installation passed. The package contains 60 runtime/documentation files and excludes legacy backups, TypeScript source, and tests. The `prepack` hook rebuilds `dist`; the package exposes only `dw`. Packaged `test self` (alias `self-test`) validated all 48 help routes at audit time (60 since the roster commands, sonic, master, lan, companion, completion, update, and release were added); focused `test integration`/`test hardening` commands clearly require a source checkout.

No AWS resources were created or modified. No deployment, push, real backup destination, real encryption identity, or live service lifecycle action was used. Backup creation tests wrote only to temporary directories and removed those fixtures afterward.
