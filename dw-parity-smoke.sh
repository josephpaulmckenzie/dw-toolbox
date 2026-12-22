#!/usr/bin/env bash

set -u

PROJECT="$PWD"
ONLY=""
SKIP=""
INCLUDE_AWS=1
INCLUDE_NETWORK=1
TIMEOUT=60
KEEP_OUTPUT=""
FULL_DIFF=0
LIST_ONLY=0

usage() {
  sed -n '2,34p' "$0" | sed 's/^# \{0,1\}//'
}

while [ $# -gt 0 ]; do
  case "$1" in
    --project)     [ $# -ge 2 ] || { echo "--project needs a path" >&2; exit 2; }; PROJECT="$2"; shift 2 ;;
    --only)        [ $# -ge 2 ] || { echo "--only needs a list" >&2; exit 2; }; ONLY="$2"; shift 2 ;;
    --skip)        [ $# -ge 2 ] || { echo "--skip needs a list" >&2; exit 2; }; SKIP="$2"; shift 2 ;;
    --timeout)     [ $# -ge 2 ] || { echo "--timeout needs seconds" >&2; exit 2; }; TIMEOUT="$2"; shift 2 ;;
    --keep-output) [ $# -ge 2 ] || { echo "--keep-output needs a dir" >&2; exit 2; }; KEEP_OUTPUT="$2"; shift 2 ;;
    --no-aws)      INCLUDE_AWS=0; shift ;;
    --no-network)  INCLUDE_NETWORK=0; shift ;;
    --full-diff)   FULL_DIFF=1; shift ;;
    --list)        LIST_ONLY=1; shift ;;
    -h|--help)     usage; exit 0 ;;
    *) echo "Unknown option: $1 (try --help)" >&2; exit 2 ;;
  esac
done

case "$TIMEOUT" in
  ''|*[!0-9]*) echo "--timeout must be a positive integer" >&2; exit 2 ;;
esac
[ "$TIMEOUT" -gt 0 ] || { echo "--timeout must be > 0" >&2; exit 2; }

# Keys are the legacy one-word names on purpose: the same name is passed to
# cv-bash (legacy names only) and to dw, where they are permanent aliases
# for the canonical two-word names (dw git status, dw project preflight, ...).
COMMANDS='status|project|project
preflight|project|project
git-check|project|project
git-recovery|project|project
config-check|project|project
vault-integrity|project|project
cleanup-preview|project|project
playwright|project|project
doctor|project|project
disk|system|none
large-files|system|project
docker|system|none
mac-backup|system|none
mac-startup|system|none
network|network|none
aws-whoami|aws|none
aws-audit|aws|none
aws-iam|aws|none
aws-backup-inventory|aws|none
aws-recovery-inventory|aws|none'

if [ "$LIST_ONLY" -eq 1 ]; then
  echo "Read-only parity commands (name [category]):"
  printf '%s\n' "$COMMANDS" | while IFS='|' read -r name cat arg; do
    printf '  %-24s [%s]\n' "$name" "$cat"
  done
  exit 0
fi

validate_list() {
  _list="$1"; _flag="$2"
  [ -z "$_list" ] && return 0
  _oldifs="$IFS"; IFS=','
  for _item in $_list; do
    IFS="$_oldifs"
    if ! printf '%s\n' "$COMMANDS" | cut -d'|' -f1 | grep -qx "$_item"; then
      echo "$_flag: '$_item' is not in the read-only whitelist (see --list)." >&2
      echo "Mutating/report-writing commands are excluded on purpose." >&2
      exit 2
    fi
    IFS=','
  done
  IFS="$_oldifs"
}
validate_list "$ONLY" "--only"
validate_list "$SKIP" "--skip"

in_list() { # in_list name comma-list
  case ",$2," in *",$1,"*) return 0 ;; *) return 1 ;; esac
}

if [ ! -d "$PROJECT" ]; then
  echo "Project directory does not exist: $PROJECT" >&2; exit 2
fi
PROJECT="$(cd "$PROJECT" && pwd -P)"

BASH_CV="${CV_BASH:-}"
if [ -z "$BASH_CV" ]; then
  if command -v cv-bash >/dev/null 2>&1; then BASH_CV="$(command -v cv-bash)"
  elif [ -x "$HOME/bin/cv-bash" ]; then BASH_CV="$HOME/bin/cv-bash"
  fi
fi
if [ -z "$BASH_CV" ] || [ ! -x "$BASH_CV" ]; then
  echo "Bash cv-bash not found/executable. Set CV_BASH=/path/to/cv-bash" >&2; exit 2
fi

TS_DESC=""
TS_EXEC=""
TS_SCRIPT=""
if [ -n "${CV_CLI:-}" ]; then
  [ -x "$CV_CLI" ] || { echo "CV_CLI is not executable: $CV_CLI" >&2; exit 2; }
  TS_EXEC="$CV_CLI"
  TS_DESC="$CV_CLI"
elif command -v dw >/dev/null 2>&1; then
  TS_EXEC="$(command -v dw)"
  TS_DESC="$TS_EXEC"
else
  TOOLBOX="${CV_TOOLBOX:-$HOME/Documents/Code/dw-toolbox}"
  if [ -f "$TOOLBOX/dist/cli.js" ] && command -v node >/dev/null 2>&1; then
    TS_EXEC="$(command -v node)"
    TS_SCRIPT="$TOOLBOX/dist/cli.js"
    TS_DESC="$TS_EXEC $TS_SCRIPT"
  else
    echo "dw not found. Install/link it, set CV_CLI=/path/to/dw," >&2
    echo "or set CV_TOOLBOX to a built dw-toolbox checkout (dist/cli.js)." >&2
    exit 2
  fi
fi

command -v perl >/dev/null 2>&1 || { echo "perl is required (ships with macOS)" >&2; exit 2; }

if [ -n "$KEEP_OUTPUT" ]; then
  mkdir -p "$KEEP_OUTPUT" || exit 2
  KEEP_OUTPUT="$(cd "$KEEP_OUTPUT" && pwd -P)"
  WORK="$(mktemp -d "$KEEP_OUTPUT/dw-parity.XXXXXX")" || exit 2
  CLEANUP=0
else
  WORK="$(mktemp -d "${TMPDIR:-/tmp}/dw-parity.XXXXXX")" || exit 2
  CLEANUP=1
fi
cleanup() { [ "$CLEANUP" -eq 1 ] && rm -rf "$WORK"; }
trap cleanup EXIT INT TERM

cat > "$WORK/normalize.pl" <<'PERL'
use strict; use warnings;
my $home = $ENV{HOME} // '';
my $proj = $ENV{CV_PARITY_PROJECT} // '';
local $/;
my $s = <STDIN> // '';
$s =~ s/\e\[[0-9;]*[A-Za-z]//g;          # ANSI escapes
$s =~ s/\r\n?/\n/g;                       # CR / CRLF
$s =~ s/\Q$proj\E/<PROJECT>/g if length $proj;
$s =~ s/\Q$home\E/~/g if length $home;
$s =~ s{/(?:private/)?var/folders/\S+}{<TMP>}g;
$s =~ s{/tmp/dw-parity\.\S+}{<TMP>}g;
$s =~ s/\b\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2})?(\.\d+)?(Z|[+-]\d{2}:?\d{2})?\b/<TIMESTAMP>/g;
$s =~ s/\b\d{4}-\d{2}-\d{2}\b/<DATE>/g;
$s =~ s/\b(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun) (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) +\d{1,2} \d{2}:\d{2}:\d{2}(?: [A-Z]{2,4})? \d{4}\b/<TIMESTAMP>/g;
$s =~ s/\b\d{1,2}:\d{2}:\d{2}\b/<TIME>/g;
$s =~ s/^(Generated|Saved report|Recovery readiness report saved|Report|Snapshot).*$/<GENERATED-LINE>/gmi;
$s =~ s/HEAD\@\{[^}]*\}/HEAD\@\{<WHEN>\}/g;
$s =~ s/\btime[=<][\d.]+ ?ms\b/time=<DURATION>/gi;
$s =~ s/\b\d+(?:\.\d+)? ?(?:ms|s|sec|seconds|minutes|hours|days) ago\b/<AGO>/gi;
$s =~ s/^.*packets transmitted.*$/<PING-STATS>/gmi;
$s =~ s/^.*round-trip.*$/<PING-STATS>/gmi;
$s =~ s/\bUp (?:About )?\d+ \w+(?:,.*)?$/Up <DURATION>/gmi;
$s =~ s/\b\d+(?:\.\d+)?[KMGTP]i?B?\b/<SIZE>/g;
$s =~ s/\b\d{1,3}%/<PCT>/g;
$s =~ s{^(/dev/\S+\s+<SIZE>\s+<SIZE>\s+<SIZE>\s+<PCT>)\s+\d+\s+\d+(\s+<PCT>\s+.*)$}{$1 <INODES> <INODES>$2}gm;
$s =~ s/\b(pid|PID)[=:]? ?\d+\b/$1=<PID>/g;
$s =~ s/\[\d+\]/[<PID>]/g;
if ($s =~ /Validate tracked JSON files \(excluding dependencies\/build output\):/) {
  my @lines = split /\n/, $s, -1;
  my $section = 0;
  my @inventory;
  my @normalized;
  for my $line (@lines) {
    if ($line eq 'Validate tracked JSON files (excluding dependencies/build output):') {
      $section = 1;
      push @normalized, $line;
      next;
    }
    if ($section && $line =~ /^\[OK\] \.\/.*\.json$/) {
      push @inventory, $line;
      next;
    }
    if ($section && $line =~ /^\[INVALID\] \.\/.*\.json$/) {
      push @inventory, $line;
      next;
    }
    if ($section && $line !~ /^\[(?:OK|INVALID)\] \.\/.*\.json$/) {
      push @normalized, sort @inventory;
      @inventory = ();
      $section = 0;
    }
    push @normalized, $line;
  }
  push @normalized, sort @inventory if @inventory;
  $s = join "\n", @normalized;
}
$s =~ s/[ \t]+$//gm;
$s =~ s/\n{3,}/\n\n/g;
$s =~ s/\A\n+//; $s =~ s/\n+\z/\n/;
print $s;
PERL

normalize() { # normalize infile outfile
  CV_PARITY_PROJECT="$PROJECT" perl "$WORK/normalize.pl" < "$1" > "$2"
}

run_capture() {
  _out="$1"; shift
  NO_COLOR=1 TERM=dumb GIT_PAGER=cat PAGER=cat AWS_PAGER="" \
  perl -e '
    my $timeout = shift @ARGV;
    my $pid = fork();
    die "fork failed" unless defined $pid;
    if ($pid == 0) { setpgrp(0,0); exec @ARGV; exit 127; }
    my $timed_out = 0;
    local $SIG{ALRM} = sub { $timed_out = 1; kill "TERM", -$pid; };
    alarm $timeout;
    waitpid($pid, 0);
    my $status = $?;
    alarm 0;
    if ($timed_out) {
      # give the group a moment, then force-kill survivors
      select undef, undef, undef, 2;
      kill "KILL", -$pid;
      waitpid($pid, 0);
      exit 124;
    }
    exit($status >> 8) if ($status & 127) == 0;
    exit(128 + ($status & 127));
  ' "$TIMEOUT" "$@" > "$_out" 2>&1 < /dev/null
  echo $?
}

run_ts() {
  _out="$1"; shift
  if [ -n "$TS_SCRIPT" ]; then
    run_capture "$_out" "$TS_EXEC" "$TS_SCRIPT" "$@"
  else
    run_capture "$_out" "$TS_EXEC" "$@"
  fi
}

echo "DW parity smoke (read-only commands only)"
echo "  Bash cv-bash: $BASH_CV"
echo "  TS dw: $TS_DESC"
echo "  Project : $PROJECT"
echo "  Timeout : ${TIMEOUT}s per run"
[ -n "$KEEP_OUTPUT" ] && echo "  Output  : $WORK"
echo

PASS=0; DIFF=0; TIMED=0; SKIPPED=0
DIFF_NAMES=""

printf '%s\n' "$COMMANDS" | while IFS='|' read -r name cat arg; do
  # selection filters
  if [ -n "$ONLY" ] && ! in_list "$name" "$ONLY"; then continue; fi
  if in_list "$name" "$SKIP"; then echo "SKIP    $name (excluded by --skip)"; continue; fi
  if [ "$cat" = "aws" ] && [ "$INCLUDE_AWS" -eq 0 ]; then echo "SKIP    $name (--no-aws)"; continue; fi
  if [ "$cat" = "network" ] && [ "$INCLUDE_NETWORK" -eq 0 ]; then echo "SKIP    $name (--no-network)"; continue; fi

  if [ "$arg" = "project" ]; then set -- "$name" "$PROJECT"; else set -- "$name"; fi

  bash_raw="$WORK/$name.bash.raw"; ts_raw="$WORK/$name.ts.raw"
  bash_norm="$WORK/$name.bash.norm"; ts_norm="$WORK/$name.ts.norm"

  bash_code="$(run_capture "$bash_raw" "$BASH_CV" "$@")"
  ts_code="$(run_ts "$ts_raw" "$@")"
  normalize "$bash_raw" "$bash_norm"
  normalize "$ts_raw" "$ts_norm"

  if [ "$bash_code" -eq 124 ] || [ "$ts_code" -eq 124 ]; then
    echo "TIMEOUT $name (bash=$bash_code ts=$ts_code, limit ${TIMEOUT}s)"
    echo "TIMEOUT $name" >> "$WORK/results.txt"
    continue
  fi

  if [ "$bash_code" -eq "$ts_code" ] && cmp -s "$bash_norm" "$ts_norm"; then
    echo "PASS    $name (exit $bash_code)"
    echo "PASS $name" >> "$WORK/results.txt"
  else
    echo "DIFF    $name (bash exit $bash_code, ts exit $ts_code)"
    echo "DIFF $name" >> "$WORK/results.txt"
    if [ "$FULL_DIFF" -eq 1 ]; then
      diff -u -L "bash: cv-bash $name" -L "ts:   dw $name" "$bash_norm" "$ts_norm" | sed 's/^/    /'
    else
      diff -u -L "bash: cv-bash $name" -L "ts:   dw $name" "$bash_norm" "$ts_norm" | head -n 60 | sed 's/^/    /'
      _lines="$(diff -u "$bash_norm" "$ts_norm" | wc -l | tr -d ' ')"
      [ "$_lines" -gt 60 ] && echo "    ... diff truncated ($_lines lines total; use --full-diff --keep-output DIR)"
    fi
  fi
done

if [ -f "$WORK/results.txt" ]; then
  PASS="$(grep -c '^PASS ' "$WORK/results.txt" || true)"
  DIFF="$(grep -c '^DIFF ' "$WORK/results.txt" || true)"
  TIMED="$(grep -c '^TIMEOUT ' "$WORK/results.txt" || true)"
  DIFF_NAMES="$(grep -E '^(DIFF|TIMEOUT) ' "$WORK/results.txt" | cut -d' ' -f2 | tr '\n' ' ')"
fi

if [ "$PASS" -eq 0 ] && [ "$DIFF" -eq 0 ] && [ "$TIMED" -eq 0 ]; then
  echo "No commands were selected for comparison."
  exit 2
fi

echo
echo "Summary: $PASS pass, $DIFF diff, $TIMED timeout"
if [ "$DIFF" -gt 0 ] || [ "$TIMED" -gt 0 ]; then
  echo "Needs review: $DIFF_NAMES"
  [ -n "$KEEP_OUTPUT" ] && echo "Raw + normalized output kept in: $WORK"
  exit 1
fi
echo "All compared read-only commands match."
exit 0
