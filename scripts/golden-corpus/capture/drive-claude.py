#!/usr/bin/env python3
"""Drive one interactive Claude Code session for the golden corpus (T542).

Runs `claude` in a pseudo-terminal, types the corpus prompts, answers the permission prompt
and exits, while `hook-dump-settings.json` appends every hook body to $T542_HOOK_LOG. Each
leg waits on the hook it needs rather than on the screen, so it does not depend on how the
TUI draws.

  python3 drive-claude.py startup <cwd> <hook-log>          # permission, idle, subagent, exit
  python3 drive-claude.py resume  <cwd> <hook-log> <id>     # resume, permission_prompt, exit
  python3 drive-claude.py fork    <cwd> <hook-log> <id>     # interactive fork, exit

The headless fork is a plain command (see the corpus README). Uses Haiku to keep a capture
cheap. Python 3 standard library only; macOS and Linux.
"""
import json
import os
import pty
import select
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
SETTINGS = os.environ.get('T542_SETTINGS', os.path.join(HERE, 'hook-dump-settings.json'))
CLAUDE = os.environ.get('CLAUDE_BIN', os.path.expanduser('~/.local/bin/claude'))


def main():
    mode, cwd, log = sys.argv[1:4]
    sid = sys.argv[4] if len(sys.argv) > 4 else None
    os.environ['T542_HOOK_LOG'] = log
    args = [CLAUDE, '--model', 'haiku', '--permission-mode', 'default', '--settings', SETTINGS]
    if mode == 'resume':
        args += ['--resume', sid]
    elif mode == 'fork':
        args += ['--resume', sid, '--fork-session']
    pid, fd = pty.fork()
    if pid == 0:
        os.chdir(cwd)
        os.execv(CLAUDE, args)

    def pump(sec):
        end = time.time() + sec
        while time.time() < end:
            r, _, _ = select.select([fd], [], [], 0.2)
            if r:
                try:
                    if not os.read(fd, 65536):
                        return
                except OSError:
                    return

    def typeline(s):
        for ch in s:
            os.write(fd, ch.encode())
            time.sleep(0.01)
        time.sleep(0.3)
        os.write(fd, b'\r')

    def hooks():
        try:
            with open(log) as f:
                return [json.loads(line) for line in f if line.strip()]
        except FileNotFoundError:
            return []

    def count(event):
        return sum(1 for h in hooks() if h.get('hook_event_name') == event)

    def wait(pred, sec, label):
        end = time.time() + sec
        while time.time() < end:
            pump(1)
            if pred():
                print(f'{label}: ok', file=sys.stderr)
                return
        print(f'{label}: TIMED OUT', file=sys.stderr)

    def turn(prompt, approve_after=None):
        stops = count('Stop')
        perms = count('PermissionRequest')
        typeline(prompt)
        if approve_after is not None:
            wait(lambda: count('PermissionRequest') > perms, 90, 'permission request')
            if approve_after == 'notification':
                # Wait for the `permission_prompt` Notification (it fires a few seconds late).
                n = sum(1 for h in hooks() if h.get('notification_type') == 'permission_prompt')
                wait(
                    lambda: sum(1 for h in hooks() if h.get('notification_type') == 'permission_prompt') > n,
                    30,
                    'permission_prompt notification',
                )
            pump(1)
            os.write(fd, b'\r')  # the default option is "Yes"
        wait(lambda: count('Stop') > stops, 240, 'turn end')

    pump(8)
    if mode == 'startup':
        turn('Use the Bash tool to run exactly this command: echo t542-probe . '
             'Then reply with the single word: done', approve_after='request')
        wait(lambda: any(h.get('notification_type') == 'idle_prompt' for h in hooks()), 150, 'idle_prompt')
        turn('Use the Agent tool to launch one general-purpose subagent that reads package.json in '
             'this folder and reports the value of its "name" field. Then reply with that value only.')
    elif mode == 'resume':
        turn('Use the Bash tool to run exactly this command: echo t542-resumed . '
             'Then reply with the single word: done', approve_after='notification')
    elif mode == 'fork':
        turn('Reply with the single word: forked')
    pump(3)
    ends = count('SessionEnd')
    typeline('/exit')
    wait(lambda: count('SessionEnd') > ends, 30, 'session end')
    pump(2)
    try:
        os.kill(pid, 9)
    except OSError:
        pass


if __name__ == '__main__':
    main()
