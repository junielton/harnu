#!/usr/bin/env bash
# T545 E6 live check: keeps and gives back the two real files the run changes.
#
#   bash live-check-T545-E6-files.sh baseline      # once, before the app starts
#   bash live-check-T545-E6-files.sh check         # is there a complete baseline?
#   bash live-check-T545-E6-files.sh prepare-app   # before the app starts: its own HOME
#   bash live-check-T545-E6-files.sh stop-server   # agy's shared server, only if it is this run's
#   bash live-check-T545-E6-files.sh restore       # any number of times, after the app is gone
#   bash live-check-T545-E6-files.sh keep-edits    # instead of restore, when the operator keeps an edit
#   bash live-check-T545-E6-files.sh verify        # last: content, mode and link as before?
#   bash live-check-T545-E6-files.sh version <check>          # one agy for the whole run
#   bash live-check-T545-E6-files.sh calls <hook log>         # tool calls a pin hook logged
#   bash live-check-T545-E6-files.sh row <7 values>           # does one row of a print pin count?
#   bash live-check-T545-E6-files.sh own-ids                  # drops ids listed before the run
#   bash live-check-T545-E6-files.sh agy-in <workspace>       # is an agy running in $S/<workspace>?
#
# Needs S (the run's scratch folder). `baseline` also needs KEEP, an existing folder outside S where a
# second copy goes, so a cleared scratch folder does not lose the originals.
#
# `restore` writes over a file only when everything in it that differs from the baseline is something
# the run writes itself: in hooks.json a `harnu` group whose commands run a script under S, and in
# settings.json `sharedServer` set to "auto-start" and trusted folders under S. Otherwise it changes
# neither file, and there is no way to force it. `keep-edits` then takes out only those entries and
# leaves the rest of each file as the operator has it. It deletes a file only when `baseline` recorded that there was none, and it saves whatever
# it writes over next to the second copy. A save can turn a 0600 file into 0644, or a symlink into a
# regular file, so both are recorded and brought back.
#
# The isolated app gets its own HOME, where only .gemini is the real one, so it cannot write anywhere
# else in yours. `verify` checks that ~/.claude/settings.json did not change, from a checksum: no copy
# of it is taken. Tested by tests/live-check-runbook.test.ts.

if [ -n "${ZSH_VERSION:-}" ]; then emulate sh; fi

NAMES="hooks settings"
S="${S:-}"

# One version of agy for the whole run. agy updates itself from a process it starts at launch. The
# exact value `true` turns that off (before 1.6.2, `1` is ignored). It is a variable of this run's
# processes only: no file changes, and the operator's own agy behaves as before.
export AGY_CLI_DISABLE_AUTO_UPDATE=true

die() {
  printf '\n!!! STOP: %s\n' "$*" >&2
  exit 1
}

# Compares one file with its baseline. Values are never printed.
#   judge  prints the keys that changed in a way the run does not make. Exit 3 when there are some.
#   left   prints the entries of the run that the file still holds.
#   drop   takes those entries out of the file. Exit 6 when there are none.
# Exit 4: not readable as a JSON object. A file that is gone holds nothing.
JUDGE='
  const fs = require("fs")
  const path = require("path")
  const { isDeepStrictEqual: same } = require("util")
  const [mode, name, before, live, ...scratch] = process.argv.slice(1)
  const object = (text) => {
    const value = text.trim() === "" ? {} : JSON.parse(text)
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("not an object")
    return value
  }
  let text
  try {
    text = fs.readFileSync(live, "utf8")
  } catch (err) {
    process.exit(err.code === "ENOENT" ? 0 : 4)
  }
  try {
    const now = object(text)
    if (mode === "valid") process.exit(0)
    const was = before ? object(fs.readFileSync(before, "utf8")) : {}
    const roots = scratch.map((root) => path.resolve(root) + "/")
    const under = (entry) =>
      typeof entry === "string" &&
      roots.some((root) => (path.resolve(entry) + "/").startsWith(root))
    const commands = (v) => {
      if (Array.isArray(v)) return v.flatMap(commands)
      if (!v || typeof v !== "object") return []
      return "command" in v ? [v.command] : Object.values(v).flatMap(commands)
    }
    // The group the isolated app writes: switched on, and every command in its own userData.
    const ofTheRun = (group) => {
      const all = commands(group)
      const ours = (c) =>
        typeof c === "string" && roots.some((root) => c.includes(root + "userData/"))
      return (group?.enabled ?? true) === true && all.length > 0 && all.every(ours)
    }
    const trust = () => [was.trustedWorkspaces ?? [], now.trustedWorkspaces ?? []]
    const writtenByTheRun = (key) => {
      if (name === "hooks") return key === "harnu" && ofTheRun(now.harnu)
      if (key === "sharedServer") return now[key] === "auto-start"
      if (key !== "trustedWorkspaces") return false
      const [had, has] = trust()
      if (!Array.isArray(had) || !Array.isArray(has)) return false
      return had.every((e) => has.includes(e)) && has.every((e) => had.includes(e) || under(e))
    }
    const keys = [...new Set([...Object.keys(was), ...Object.keys(now)])]
    const changed = keys.filter((k) => !same(was[k], now[k]))
    if (mode === "judge") {
      const other = changed.filter((k) => !writtenByTheRun(k))
      if (other.length === 0) process.exit(0)
      process.stdout.write(other.map((k) => JSON.stringify(k).slice(1, -1)).join(", "))
      process.exit(3)
    }
    // Entry by entry, so an edit of the operator beside them does not hide them.
    const left = changed.filter((key) => {
      if (name === "hooks") return writtenByTheRun(key)
      if (key === "sharedServer") return writtenByTheRun(key)
      const [had, has] = trust()
      if (key !== "trustedWorkspaces" || !Array.isArray(had) || !Array.isArray(has)) return false
      return has.some((e) => under(e) && !had.includes(e))
    })
    if (mode === "left") {
      process.stdout.write(left.join(", "))
      process.exit(0)
    }
    if (left.length === 0) process.exit(6)
    for (const key of left) {
      if (key === "trustedWorkspaces") {
        const [had, has] = trust()
        now[key] = has.filter((e) => had.includes(e) || !under(e))
        if (now[key].length === 0 && !(key in was)) delete now[key]
      } else if (key in was) now[key] = was[key]
      else delete now[key]
    }
    fs.writeFileSync(live, Object.keys(now).length ? JSON.stringify(now, null, 2) + "\n" : "{}")
  } catch {
    process.exit(4)
  }
'

target() {
  case "$1" in
    hooks) echo "$HOME/.gemini/config/hooks.json" ;;
    settings) echo "$HOME/.gemini/antigravity-cli/settings.json" ;;
  esac
}

sum() { shasum -a 256 "$1" | cut -d' ' -f1; }
# Octal permissions of the content, through a link. GNU stat first, then BSD.
mode() { stat -L -c %a "$1" 2>/dev/null || stat -L -f %Lp "$1"; }
# Where the content of a path lives, given the link it had ($2, empty for a regular file).
content_of() {
  case "$2" in
    '') echo "$1" ;;
    /*) echo "$2" ;;
    *) echo "$(dirname "$1")/$2" ;;
  esac
}
recorded_link() { [ ! -f "$S/$1.link" ] || cat "$S/$1.link"; }
link_of() { [ ! -L "$1" ] || readlink "$1"; }
# The file a chain of links ends at.
final_of() {
  step_at="$1"
  hops=0
  while [ -L "$step_at" ]; do
    hops=$((hops + 1))
    [ "$hops" -le 20 ] || return 1
    step_at="$(content_of "$step_at" "$(readlink "$step_at")")"
  done
  echo "$step_at"
}

# Runs JUDGE in mode $1 on file $3, against the baseline of $2.
judged() {
  before="$S/$2.json.before"
  [ ! -f "$S/$2.absent" ] || before=""
  node -e "$JUDGE" -- "$1" "$2" "$before" "$3" "$S" "$(cd "$S" && pwd -P)"
}

# What file $2 holds beyond what the run writes, against the baseline of $1. Empty when nothing.
beyond_run() {
  keys="$(judged judge "$1" "$2")"
  case $? in
    0) ;;
    3) echo "$1.json: $keys" ;;
    4) echo "$1.json: it cannot be read as a JSON object" ;;
    *) echo "$1.json: it could not be compared (is node on PATH?)" ;;
  esac
}

# Everything a restore would destroy. Empty when it may write both files.
foreign() {
  all=""
  for name in $NAMES; do
    real="$(target "$name")"
    recorded="$(recorded_link "$name")"
    now="$(link_of "$real")"
    if [ -n "$now" ] && [ "$now" != "$recorded" ]; then
      found="$name.json: a link the run does not make"
    else
      found="$(beyond_run "$name" "$real")"
      # A save replaced the link: the file it pointed to will be written too.
      if [ -z "$found" ] && [ -n "$recorded" ] && [ -z "$now" ]; then
        found="$(beyond_run "$name" "$(content_of "$real" "$recorded")")"
      fi
    fi
    [ -z "$found" ] || all="${all:+$all; }$found"
  done
  echo "$all"
}

# The entries of the run that are still in the two files. Empty when there are none.
left_of_run() {
  all=""
  for name in $NAMES; do
    entries="$(judged left "$name" "$(target "$name")")"
    [ -z "$entries" ] || all="${all:+$all; }$name.json: $entries"
  done
  echo "$all"
}

# Every agy process: by its name, or by the program its command line starts with. Never the whole
# line, which in a shell can hold the text of a block of the runbook.
agy_pids() {
  { pgrep -x agy; pgrep -f -- '^([^ ]*/)?agy( |$)'; } 2>/dev/null | sort -un
}

# The shared server is one for the whole machine: stop it only when every agy running is from this
# run, which it shows by the S it inherited. Environments are read, never printed.
stop_server() {
  pids="$(agy_pids)"
  [ -n "$pids" ] || {
    echo "no agy is running: there is no shared server to stop"
    return 0
  }
  others=""
  for pid in $pids; do
    case " $(ps eww -o command= -p "$pid" 2>/dev/null) " in
      *" S=$S "*) ;;
      *) others="${others:+$others }$pid" ;;
    esac
  done
  if [ -n "$others" ]; then
    echo "agy server stop SKIPPED: this run cannot tell that it started agy pid $others, and it may
be yours. Report it. When you no longer need it, look at: agy server status"
    return 0
  fi
  agy server stop || echo "agy server stop failed. Look at: agy server status"
}

claude_settings() { echo "$HOME/.claude/settings.json"; }
# The three things recorded of the Claude settings: never its content.
claude_now() {
  file="$(claude_settings)"
  case "$1" in
    content) if [ -f "$file" ]; then sum "$file"; fi ;;
    mode) if [ -f "$file" ]; then mode "$file"; fi ;;
    link) link_of "$file" ;;
  esac
}

# Prints "restore" or "delete"; fails when the baseline cannot say which.
judge() {
  before="$S/$1.json.before"
  checksum="$S/$1.sha-before"
  absent="$S/$1.absent"
  if [ -f "$absent" ]; then
    [ ! -e "$before" ] && [ ! -e "$checksum" ] || return 1
    echo delete
  else
    [ -f "$before" ] && [ -f "$checksum" ] && [ -f "$S/$1.mode" ] || return 1
    [ "$(sum "$before")" = "$(cat "$checksum")" ] || return 1
    echo restore
  fi
}

# Where the second copy is: as step 0 recorded it, or as much as is known without the scratch folder.
second_copy() {
  if [ -n "$S" ] && [ -f "$S/durable-copy.txt" ]; then
    cat "$S/durable-copy.txt"
  else
    echo "the folder step 0 printed${KEEP:+, under $KEEP}"
  fi
}

require_scratch() {
  [ -n "$S" ] || die "S is not set. Nothing was changed.
If step 0 already ran, the second copy is in $(second_copy)."
  [ -d "$S" ] || die "S is not a folder: $S. Nothing was changed.
If step 0 already ran, the second copy is in $(second_copy)."
  [ -n "${HOME:-}" ] && [ -d "$HOME" ] || die "HOME is not a folder. Nothing was changed."
}

require_baseline() {
  [ -f "$S/home" ] && [ "$(cat "$S/home")" = "$HOME" ] ||
    die "$1: step 0 recorded no baseline for HOME=$HOME in $S.
If step 0 stopped half-way, it changed nothing: start again with a new scratch folder. If the scratch
folder was cleared later (a reboot), your two files may still be changed: restore them by hand, as
\"If the scratch folder is gone\" in the E6 runbook says."
  for name in $NAMES; do
    judge "$name" >/dev/null ||
      die "$1: the $name backup is missing or altered, and nothing says there was no file.
Look in $S and in $(second_copy) and put the file back by hand."
  done
}

# The conversation ids in the run's output files. Saved at every version check, because repeating a
# check writes over those files and step 5 removes conversations by id.
collect_ids() {
  [ -f "$S/conversation-ids.txt" ] || return 0
  {
    cat "$S/conversation-ids.txt"
    cat "$S"/ws-*/hooks.log 2>/dev/null | grep -ho '"conversationId":"[0-9a-f-]\{36\}"' | cut -d'"' -f4
    cat "$S"/*.json "$S"/*.out 2>/dev/null | grep -ho '"conversation_id": *"[0-9a-f-]\{36\}"' | cut -d'"' -f4
  } | sort -u >"$S/conversation-ids.new" &&
    mv "$S/conversation-ids.new" "$S/conversation-ids.txt" ||
    die "could not save the conversation ids in $S"
}

# What agy's own logs of this run say about its updater.
updater_log() {
  logs="$HOME/.gemini/antigravity-cli/log"
  [ -d "$logs" ] && [ -f "$S/start-marker" ] || return 0
  if [ -n "$(find "$logs" -name '*.log' -newer "$S/start-marker" -exec grep -l 'Spawned background update process' {} + 2>/dev/null)" ]; then
    echo "WARNING: a log of this run says an agy started its updater. Write it in the report."
  elif [ -n "$(find "$logs" -name '*.log' -newer "$S/start-marker" -exec grep -l 'Auto-update disabled via environment variable' {} + 2>/dev/null)" ]; then
    echo "updates are off, as agy's own log says"
  else
    echo "no log of this run says yet whether updates are off"
  fi
}

# agy changed. The checks are repeated once, on the new version: what the first pass left in the
# workspaces is set aside, because some checks read a whole hook log or ask only whether a file is
# there. A second change ends the checks. version-run.txt then stays behind, so every later call stops.
version_changed() {
  was="$(cat "$S/version-run.txt")"
  [ ! -f "$S/version-changed.txt" ] || die "agy changed a second time. It was: $was. It is: $1.
Run no more checks. Go to step 5, restore, and report which check ran on which version
($S/versions.log)."
  echo "$was" >"$S/version-changed.txt" || die "could not write $S/version-changed.txt"
  for f in "$S"/ws-*/hooks.log "$S"/ws-*/*.txt; do
    [ ! -f "$f" ] || mv "$f" "$f.first-pass" || die "could not set aside $f"
  done
  echo "$1" >"$S/version-run.txt" || die "could not write $S/version-run.txt"
  die "agy changed during the run. It was: $was. It is: $1.
The checks so far count for the old one only. Restart the isolated Harnu as the E6 runbook says under
\"If agy changed\". Repeat them all from step 2, once, in this sitting. Never take a second baseline."
}

# Records agy's version and binary around a check, and stops when they are not the run's. The first
# call, right after the baseline, sets what the run's are.
version_check() {
  require_scratch
  require_baseline "no check counts"
  [ -n "$1" ] || die "name the check: version '<check>, before' or '<check>, after'"
  collect_ids
  bin="$(command -v agy)" || die "agy is not on the PATH."
  now="$(agy --version 2>/dev/null | head -1) $(sum "$bin")"
  printf '%s | %s | %s\n' "$(date +%H:%M:%S)" "$now" "$1" >>"$S/versions.log" ||
    die "could not write $S/versions.log"
  [ -f "$S/version-run.txt" ] || echo "$now" >"$S/version-run.txt"
  echo "version at $1: ${now%% *}"
  [ "$now" = "$(cat "$S/version-run.txt")" ] || version_changed "$now"
  updater_log
}

# Sets keep_at, the absolute path of KEEP.
require_keep() {
  [ -n "${KEEP:-}" ] || die "KEEP is not set: the folder for the second copy. Nothing was changed."
  [ -d "$KEEP" ] || die "KEEP is not an existing folder: $KEEP. Nothing was changed."
  keep_at="$(cd "$KEEP" && pwd -P)" && scratch_at="$(cd "$S" && pwd -P)" ||
    die "could not open KEEP or S. Nothing was changed."
  case "$keep_at/" in
    "$scratch_at"/*) die "KEEP is the scratch folder or inside it: $KEEP. Nothing was changed." ;;
  esac
}

baseline() {
  require_keep
  for name in $NAMES; do
    for kept in "$S/$name.json.before" "$S/$name.sha-before" "$S/$name.absent" \
      "$S/$name.mode" "$S/$name.link" "$S/home"; do
      [ -e "$kept" ] || continue
      [ -f "$S/home" ] || die "the last baseline in $S did not finish. Nothing of yours was changed by it.
Start again with a new scratch folder."
      die "a baseline is already there ($kept). Nothing was overwritten.
Taking it again would save the files the run has changed. To undo the run, use: restore"
    done
  done
  for earlier in "$keep_at"/*/; do
    [ -f "${earlier}taken" ] && [ ! -f "${earlier}finished" ] || continue
    die "an earlier run was never restored and verified: ${earlier%/}
Your files may still hold its changes, and a baseline now would record those as the originals.
Restore that run first (with its scratch folder as S), or compare the copies in that folder with your
files and then delete the folder."
  done
  running="$(agy_pids | tr '\n' ' ')"
  [ -z "$running" ] || die "agy is already running (pid ${running% }). Nothing was changed.
This run turns on agy's shared server and stops it at the end, which would hit a session of yours.
Close it yourself, then run this block again."
  for name in $NAMES; do
    real="$(target "$name")"
    [ -f "$real" ] || { [ ! -e "$real" ] && [ ! -L "$real" ]; } || die "$real is not a regular file."
    node -e "$JUDGE" -- valid "$name" "" "$real" || die "$real cannot be read as a JSON object (comments and
trailing commas count), so this check could not compare it later. Nothing was changed."
  done

  umask 077
  chmod 700 "$S" || die "could not make $S private."
  for part in content mode link; do
    claude_now "$part" >"$S/claude.$part" || die "could not record the $part of $(claude_settings)."
  done
  durable="$keep_at/$(date +%Y%m%d-%H%M%S)-$$"
  mkdir "$durable" || die "could not create $durable."
  for name in $NAMES; do
    real="$(target "$name")"
    if [ -f "$real" ]; then
      cp -p "$real" "$S/$name.json.before" || die "could not copy $real."
      [ "$(sum "$real")" = "$(sum "$S/$name.json.before")" ] || die "the copy of $real differs."
      sum "$real" >"$S/$name.sha-before" || die "could not record the checksum of $real."
      mode "$real" >"$S/$name.mode" || die "could not read the mode of $real."
      cp -p "$real" "$durable/$name.json" || die "could not copy $real to $durable."
      cp "$S/$name.mode" "$durable/$name.mode" || die "could not copy the mode to $durable."
      if [ -L "$real" ]; then
        readlink "$real" >"$S/$name.link" || die "could not read the link $real."
        cp "$S/$name.link" "$durable/$name.link" || die "could not copy the link to $durable."
        echo "kept $real ($(cat "$S/$name.mode"), link to $(cat "$S/$name.link"))"
      else
        echo "kept $real ($(cat "$S/$name.mode"))"
      fi
    else
      : >"$S/$name.absent" || die "could not write the marker for $real."
      echo "noted: there is no $real"
    fi
  done
  printf '%s\n' "$durable" >"$S/durable-copy.txt" || die "could not record the second copy."
  : >"$durable/taken" || die "could not mark $durable."
  printf '%s\n' "$HOME" >"$S/home" || die "could not record HOME."
  echo "second copy, outside the scratch folder: $durable"
}

# The isolated app's own HOME. Only .gemini in it is the real one, and `agy` gets the real HOME back.
prepare_app() {
  require_baseline "do not start the app"
  for prefs in hook-prefs.json statusline-prefs.json; do
    [ -f "$S/userData/$prefs" ] && [ "$(cat "$S/userData/$prefs")" = '{"enabled": false}' ] ||
      die "do not start the app: $S/userData/$prefs is missing or is not {\"enabled\": false}."
  done
  [ -d "$HOME/.gemini" ] || die "do not start the app: there is no $HOME/.gemini. agy was never run."
  agy="$(command -v agy)" || die "do not start the app: agy is not on PATH."
  case "$agy" in
    "$S"/*) die "do not start the app: agy on PATH is this run's own wrapper. Use a new shell." ;;
    /*) ;;
    *) die "do not start the app: agy is not a program on PATH ($agy)." ;;
  esac

  umask 077
  mkdir -p "$S/apphome" "$S/bin" || die "could not create the app's HOME in $S."
  if [ -L "$S/apphome/.gemini" ]; then
    [ "$(readlink "$S/apphome/.gemini")" = "$HOME/.gemini" ] ||
      die "do not start the app: $S/apphome/.gemini links somewhere else."
  else
    [ ! -e "$S/apphome/.gemini" ] || die "do not start the app: $S/apphome/.gemini is not a link."
    ln -s "$HOME/.gemini" "$S/apphome/.gemini" || die "could not link .gemini into the app's HOME."
  fi
  printf '%s\n' "$agy" >"$S/real-agy.txt" || die "could not record where agy is."
  cat >"$S/bin/agy" <<'WRAPPER'
#!/bin/sh
# agy with the operator's HOME. The isolated app has its own, and agy keeps everything under HOME.
run="${0%/*}/.."
export AGY_CLI_DISABLE_AUTO_UPDATE=true
HOME="$(cat "$run/home")" exec "$(cat "$run/real-agy.txt")" "$@"
WRAPPER
  chmod 700 "$S/bin/agy" || die "could not make the agy wrapper runnable."
  # The app looks for programs on the PATH of a login shell, which reads this.
  printf 'PATH="%s/bin:$PATH"\nexport PATH\n' "$S" >"$S/apphome/.profile" ||
    die "could not write the app's .profile."
  echo "the app's HOME is $S/apphome: in yours it can write only to .gemini"
}

# What is not as the baseline recorded it, e.g. "content, mode". Empty when all is.
differences() {
  real="$(target "$1")"
  if [ -f "$S/$1.absent" ]; then
    [ ! -e "$real" ] && [ ! -L "$real" ] || echo "it was not there"
    return 0
  fi
  found=""
  [ -f "$real" ] && [ "$(sum "$real")" = "$(cat "$S/$1.sha-before")" ] || found="content"
  [ -f "$real" ] && [ "$(mode "$real")" = "$(cat "$S/$1.mode")" ] || found="${found:+$found, }mode"
  now=""
  [ ! -L "$real" ] || now="$(readlink "$real")"
  [ "$now" = "$(recorded_link "$1")" ] || found="${found:+$found, }link"
  echo "$found"
}

verify() {
  require_baseline "not verified"
  bad=""
  for name in $NAMES; do
    wrong="$(differences "$name")"
    [ -z "$wrong" ] || bad="${bad:+$bad; }$name ($wrong)"
  done
  if [ -n "$bad" ]; then
    found="$(foreign)"
    [ -z "$found" ] || die "differs from the baseline: $bad. There are also changes the run does not
make ($found), so a restore will refuse. To keep them and take out only the run's entries:
keep-edits. To drop them, undo them first."
    die "differs from the baseline: $bad. To put it back, use: restore"
  fi
  : >"$(cat "$S/durable-copy.txt")/finished" || die "could not mark this run as finished."
  echo "both files are as before the run: content, mode and link"
  claude_check
}

claude_check() {
  changed=""
  for part in content mode link; do
    [ "$(claude_now "$part")" = "$(cat "$S/claude.$part")" ] || changed="${changed:+$changed, }$part"
  done
  [ -z "$changed" ] || die "$(claude_settings) is not as step 0 found it ($changed).
The isolated app has its own HOME and nothing here writes that file, so something else did: your own
Claude Code or Harnu, for example. Nothing was changed. Look at it."
  echo "$(claude_settings) is as before the run"
}

require_app_gone() {
  # The saved PID may be another program's by now: it counts only with this run on its command line.
  if [ -f "$S/harnu.pid" ] && kill -0 "$(cat "$S/harnu.pid")" 2>/dev/null; then
    case "$(ps -o command= -p "$(cat "$S/harnu.pid")" 2>/dev/null)" in
      *"--user-data-dir=$S/userData"*)
        die "NOT RESTORED: the isolated Harnu (pid $(cat "$S/harnu.pid")) is still running."
        ;;
    esac
  fi
  if pgrep -f -- "--user-data-dir=$S/userData" >/dev/null 2>&1; then
    die "NOT RESTORED: a process of the isolated Harnu is still running."
  fi
}

# Once the app is gone: its way into the real .gemini, and what a crashed app left of its hook bridge.
# A clean quit removes these itself; among them is the proof key of the hook's replies.
drop_app_leftovers() {
  [ ! -L "$S/apphome/.gemini" ] || rm -f "$S/apphome/.gemini"
  for left in "$S/userData/hook-proof-key" "$S/userData/hook-proof-key".*.tmp \
    "$S/userData/hook-endpoint" "$S/userData/hook-endpoint".*.tmp; do
    [ ! -e "$left" ] || rm -f "$left" || die "could not remove $left."
  done
}

restore() {
  require_baseline "NOT RESTORED, nothing was changed"
  require_app_gone
  drop_app_leftovers

  keep="$(cat "$S/durable-copy.txt")" && [ -n "$keep" ] ||
    die "NOT RESTORED, nothing was changed: $S/durable-copy.txt does not name the second copy."
  found="$(foreign)"
  [ -z "$found" ] || die "NOT RESTORED, nothing was changed. There are changes the run does not make,
and a restore would destroy them ($found). Values are not printed.

Still in your files from this run: $(left_of_run).
KEEP $S until this is finished: the harnu hooks in hooks.json run a script in it, and it holds the
originals ($S/<name>.json.before; second copy: $keep).
To finish, do one of these:
 - undo your edit, then run step 5 again;
 - keep your edit: S='$S' bash '$0' keep-edits
   It takes out only the entries of the run and leaves everything else as you have it."

  save_replaced

  for name in $NAMES; do
    real="$(target "$name")"
    if [ "$(judge "$name")" = delete ]; then
      rm -f "$real" && [ ! -e "$real" ] || die "NOT RESTORED: could not remove $real."
      echo "removed $real (there was none before the run)"
    else
      link="$(recorded_link "$name")"
      mkdir -p "$(dirname "$real")" || die "NOT RESTORED: could not create the folder of $real."
      if [ -n "$link" ]; then
        rm -f "$real" && ln -s "$link" "$real" || die "NOT RESTORED: could not link $real to $link."
      elif [ -L "$real" ]; then
        rm -f "$real" || die "NOT RESTORED: could not remove the link $real."
      fi
      content="$(final_of "$real")" && mkdir -p "$(dirname "$content")" ||
        die "NOT RESTORED: could not follow the link $real."
      # Written beside it and renamed over it: never half a file, and a read-only one is replaced.
      part="$content.harnu-restore.$$"
      cp -p "$S/$name.json.before" "$part" && chmod "$(cat "$S/$name.mode")" "$part" &&
        mv -f "$part" "$content" ||
        die "NOT RESTORED: could not write $content. The backup is $S/$name.json.before."
      wrong="$(differences "$name")"
      [ -z "$wrong" ] || die "NOT RESTORED: $real differs from the baseline ($wrong)."
      echo "restored $real (content, mode and link OK)"
    fi
  done
  echo "what was there is kept in $replaced"
}

# Saves both files, and the target of a recorded link, before something writes over them.
save_replaced() {
  umask 077
  replaced="$keep/replaced-$(date +%Y%m%d-%H%M%S)-$$"
  mkdir -p "$replaced" || die "NOT RESTORED: could not create $replaced."
  for name in $NAMES; do
    real="$(target "$name")"
    [ ! -e "$real" ] || cp -p "$real" "$replaced/$name.json" ||
      die "NOT RESTORED: could not save $real first."
    [ ! -L "$real" ] || readlink "$real" >"$replaced/$name.link" ||
      die "NOT RESTORED: could not save the link $real first."
    link="$(recorded_link "$name")"
    content="$(content_of "$real" "$link")"
    [ -z "$link" ] || [ ! -e "$content" ] || cp -p "$content" "$replaced/$name.target.json" ||
      die "NOT RESTORED: could not save $content first."
  done
}

# Takes the run's entries out of the file $2, the baseline being that of $1.
drop_from() {
  was_mode="$(mode "$2")" && part="$2.harnu-restore.$$" && cp -p "$2" "$part" && chmod u+w "$part" ||
    die "could not copy $2. It was not changed."
  judged drop "$1" "$part"
  case $? in
    0)
      if [ -f "$S/$1.absent" ] && [ "$(cat "$part")" = "{}" ]; then
        rm -f "$part" "$2" && echo "removed $2: it held only what the run wrote"
      else
        chmod "$was_mode" "$part" && mv -f "$part" "$2" && echo "took the run's entries out of $2.
Its layout is rewritten (two spaces, LF) and an integer above 2^53 is rounded. The file as it was is
in $replaced."
      fi || die "could not write $2. A copy of what it held is in $replaced."
      ;;
    6) rm -f "$part" ;;
    *)
      rm -f "$part"
      die "could not take the run's entries out of $2. A copy of what it held is in $replaced."
      ;;
  esac
}

# A save during the run leaves 644, also on a file that was stricter: that one gets its mode back.
# Any other change of mode is the operator's, and stays.
mode_back() {
  [ -f "$S/$1.mode" ] && [ -f "$2" ] || return 0
  was="$(cat "$S/$1.mode")"
  has="$(mode "$2")" || die "could not read the mode of $2."
  [ "$has" != "$was" ] || return 0
  if [ "$has" = 644 ] && [ $((0644 & ~0$was)) -ne 0 ]; then
    chmod "$was" "$2" || die "could not give $2 its mode $was back."
    echo "gave $2 its mode $was back: a save during the run had left it 644"
  else
    echo "note: $2 has mode $has, and it was $was before the run. A save of the run does not leave
that, so it stays as you have it."
  fi
}

# For when the operator keeps an edit made during the run.
keep_edits() {
  require_baseline "nothing was changed"
  require_app_gone
  drop_app_leftovers
  keep="$(cat "$S/durable-copy.txt")" && [ -n "$keep" ] ||
    die "nothing was changed: $S/durable-copy.txt does not name the second copy."
  for name in $NAMES; do
    real="$(target "$name")"
    node -e "$JUDGE" -- valid "$name" "" "$real" ||
      die "nothing was changed: $real cannot be read as a JSON object, so the entries of the run cannot
be told from yours. If you added a comment or a trailing comma: copy it aside, take it out, run
keep-edits again, then put it back. Keep $S until this run is finished."
  done

  save_replaced
  for name in $NAMES; do
    real="$(target "$name")"
    if [ -f "$real" ]; then
      content="$(final_of "$real")" || die "could not follow the link $real."
      drop_from "$name" "$content"
      mode_back "$name" "$content"
    fi
    link="$(recorded_link "$name")"
    [ -n "$link" ] && [ ! -L "$real" ] || continue
    content="$(content_of "$real" "$link")"
    if [ -f "$content" ]; then
      drop_from "$name" "$content"
      mode_back "$name" "$content"
    fi
    echo "note: $real was a link to $link before the run and is not one now. It was left as it is."
  done
  echo "what was there is kept in $replaced"

  hooks="$(target hooks)"
  if [ -f "$hooks" ] && grep -qF -e "$S/" -e "$(cd "$S" && pwd -P)/" "$hooks"; then
    die "$hooks still has a hook that runs a script under $S: the harnu group was changed, so it was
left as it is. Take that hook out by hand before you delete $S, then run keep-edits again."
  fi
  : >"$keep/finished" || die "could not mark this run as finished."
  echo "finished: the entries of the run are gone and your edits are still there"
  claude_check
}

require_scratch
# The tool calls the pin hook has logged in a file so far.
tool_calls() {
  n="$(grep -c '^PreToolUse ' "$1" 2>/dev/null)"
  echo "${n:-0}"
}
# One row of a print-mode pin. An agy that died or never answered leaves the file untouched, which
# reads like a refusal: a row counts only when the hook logged the call and, where agy must refuse it,
# agy's output says so.
# <label> <expected: ran|refused> <seen: ran|not> <calls before> <hook log> <agy output> <what was seen>
pin_row() {
  if [ "$(tool_calls "$5")" -le "$4" ]; then
    verdict="no result, the hook logged no call"
  elif [ "$2" = ran ] && [ "$3" = ran ]; then
    verdict=ok
  elif [ "$2" = refused ] && [ "$3" = not ]; then
    if grep -qiE 'denied|blocked' "$6"; then
      verdict=ok
    else
      verdict="no result, the output of agy shows no refusal"
    fi
  else
    verdict="FAIL, expected: $2"
  fi
  echo "$1: $7 -> $verdict"
}
# Reads ids, and writes back only those that were not there before the run.
own_ids() {
  require_scratch
  listed="$S/conversations-before.txt"
  [ -s "$listed" ] || die "there is no listing of the conversations from before the run ($listed).
No conversation is removed: the run's cannot be told from yours."
  while IFS= read -r id; do
    [ -n "$id" ] || continue
    if grep -qF -e "$id" "$listed"; then
      echo "not removed, it was there before the run: $id" >&2
    else
      echo "$id"
    fi
  done
}
# Succeeds when an agy process has $S/<workspace> as its folder.
agy_in() {
  require_scratch
  want="$(cd "$S/$1" 2>/dev/null && pwd -P)" || die "there is no $S/$1."
  for pid in $(pgrep -f -- '(^|/)agy( |$)' 2>/dev/null); do
    [ "$(lsof -a -p "$pid" -d cwd -Fn 2>/dev/null | sed -n 's/^n//p')" != "$want" ] || return 0
  done
  return 1
}
case "${1:-}" in
  calls) tool_calls "${2:-}" ;;
  row) pin_row "${2:-}" "${3:-}" "${4:-}" "${5:-}" "${6:-}" "${7:-}" "${8:-}" ;;
  own-ids) own_ids ;;
  agy-in) agy_in "${2:-}" ;;
  baseline) baseline ;;
  check) require_baseline "do not go on" ;;
  prepare-app) prepare_app ;;
  stop-server) stop_server ;;
  restore) restore ;;
  keep-edits) keep_edits ;;
  verify) verify ;;
  version) version_check "${2:-}" ;;
  *) die "usage: live-check-T545-E6-files.sh baseline|check|prepare-app|stop-server|restore|keep-edits|verify|version|calls|row|own-ids|agy-in" ;;
esac
