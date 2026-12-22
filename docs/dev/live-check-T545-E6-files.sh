#!/usr/bin/env bash
# T545 E6 live check: keeps and gives back the two real files the run changes.
#
#   bash live-check-T545-E6-files.sh baseline   # once, before the app starts
#   bash live-check-T545-E6-files.sh check      # is there a complete baseline?
#   bash live-check-T545-E6-files.sh restore    # any number of times, after the app is gone
#   bash live-check-T545-E6-files.sh verify     # last: content, mode and link as before?
#
# Needs S (the run's scratch folder). `baseline` also needs KEEP, an existing folder outside S where a
# second copy goes, so a cleared scratch folder does not lose the originals. It deletes a file only when `baseline` recorded that there was
# none, and it saves whatever it writes over. A save can turn a 0600 file into 0644, or a symlink into
# a regular file, so both are recorded and brought back. Tested by tests/live-check-runbook.test.ts.

if [ -n "${ZSH_VERSION:-}" ]; then emulate sh; fi

NAMES="hooks settings"
S="${S:-}"

die() {
  printf '\n!!! STOP: %s\n' "$*" >&2
  exit 1
}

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
    die "$1: step 0 recorded no baseline for HOME=$HOME in $S."
  for name in $NAMES; do
    judge "$name" >/dev/null ||
      die "$1: the $name backup is missing or altered, and nothing says there was no file.
Look in $S and in $(second_copy) and put the file back by hand."
  done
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
      [ ! -e "$kept" ] || die "a baseline is already there ($kept). Nothing was overwritten.
Taking it again would save the files the run has changed. To undo the run, use: restore"
    done
    real="$(target "$name")"
    [ -f "$real" ] || { [ ! -e "$real" ] && [ ! -L "$real" ]; } || die "$real is not a regular file."
  done

  umask 077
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
  printf '%s\n' "$HOME" >"$S/home"
  printf '%s\n' "$durable" >"$S/durable-copy.txt"
  echo "second copy, outside the scratch folder: $durable (write this path in the report)"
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
  [ -z "$bad" ] || die "differs from the baseline: $bad. To put it back, use: restore"
  echo "both files are as before the run: content, mode and link"
}

require_app_gone() {
  if [ -f "$S/harnu.pid" ] && kill -0 "$(cat "$S/harnu.pid")" 2>/dev/null; then
    die "NOT RESTORED: the isolated Harnu (pid $(cat "$S/harnu.pid")) is still running."
  fi
  if pgrep -f -- "--user-data-dir=$S/userData" >/dev/null 2>&1; then
    die "NOT RESTORED: a process of the isolated Harnu is still running."
  fi
}

restore() {
  require_baseline "NOT RESTORED, nothing was changed"
  require_app_gone

  replaced="$S/replaced-$(date +%Y%m%d-%H%M%S)-$$"
  mkdir "$replaced" || die "NOT RESTORED: could not create $replaced."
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

  for name in $NAMES; do
    real="$(target "$name")"
    if [ "$(judge "$name")" = delete ]; then
      rm -f "$real" && [ ! -e "$real" ] || die "NOT RESTORED: could not remove $real."
      echo "removed $real (there was none before the run)"
    else
      link="$(recorded_link "$name")"
      content="$(content_of "$real" "$link")"
      mkdir -p "$(dirname "$real")" "$(dirname "$content")" ||
        die "NOT RESTORED: could not create the folder of $real."
      if [ -n "$link" ]; then
        rm -f "$real" && ln -s "$link" "$real" || die "NOT RESTORED: could not link $real to $link."
      elif [ -L "$real" ]; then
        rm -f "$real" || die "NOT RESTORED: could not remove the link $real."
      fi
      cp -p "$S/$name.json.before" "$content" && chmod "$(cat "$S/$name.mode")" "$content" ||
        die "NOT RESTORED: could not write $content. The backup is $S/$name.json.before."
      wrong="$(differences "$name")"
      [ -z "$wrong" ] || die "NOT RESTORED: $real differs from the baseline ($wrong)."
      echo "restored $real (content, mode and link OK)"
    fi
  done
  echo "what was there is kept in $replaced"
}

require_scratch
case "${1:-}" in
  baseline) baseline ;;
  check) require_baseline "do not go on" ;;
  restore) restore ;;
  verify) verify ;;
  *) die "usage: live-check-T545-E6-files.sh baseline|check|restore|verify" ;;
esac
