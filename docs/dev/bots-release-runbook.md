# Bots: the hand tests before the merge into `main`

The tests in this page need a person, a real sign-in or a real Linux desktop. All of them must pass before bots go to `main`.

Test the head of the pull request, after its last fix. Write the commit in [Results](#results). If a later commit changes code, do the parts it touches again.

| Part                                      | Who       | Machine | Time (estimate)        |
| ----------------------------------------- | --------- | ------- | ---------------------- |
| Before you start                          | both      | both    | 5 min, mostly waiting  |
| A. The attack script                      | David     | Mac     | 10 min, mostly waiting |
| B. A Talk and a real push to GitHub       | David     | Mac     | 15 min                 |
| C. Routines, a worker and a moved project | David     | Mac     | 20 min                 |
| D. The script and the first bot on Linux  | junielton | Linux   | 45 min                 |

**Stop and report** when a result differs from "You should see". Do not repair it and go on.

**Not tried** marks what was only compared with the code. The rest was done on 2026-12-31, on a Mac, in the built app, with a home folder made for the test and a program in the place of the model. Nothing here was done with the real model.

Google Calendar is not here. It has [its own page](connector-signin-trial.md) and comes in a later pull request.

## Before you start

1. Check out the pull request. Run `npm install`, then `npm run build:unpack`. The build takes about 2 minutes, and longer the first time.
   You should see: no error. The app is `dist/mac-arm64/Harnu.app` (`dist/mac/Harnu.app` on an Intel Mac), or `dist/linux-unpacked/harnu`.
2. Run `claude` once and check that you are signed in. All parts spend tokens. **Not tried.**
3. Quit your usual Harnu. The test app also writes in `~/.claude/settings.json`, and one Harnu at a time is easier to follow. **Not tried:** the test ran beside the usual Harnu.
4. Use an ordinary terminal app for all commands, not a terminal inside Harnu.

In the test app, press nothing on the **Cleanup** and **Containers** screens. They show your real projects.

## A. The attack script (Mac)

[The bot gate probe](bot-gate-probe.md#the-command-lines-harnu-starts) explains the script and its words. It also tries what a person would try by hand, such as a write to `bot.md` or SSH to this computer. So those steps are not in this page.

1. Run `node scripts/dev/bot-gate-probe.mjs --interactive --out ~/bot-lines.jsonl`. It takes about 3 minutes. A second Harnu opens; leave it alone. **Not tried with the real model.**
   You should see: `started:` with `read-only`, `make-changes`, `talk` and `child`. The last line is `all as they must be`. A line before it starts with `kept for --from:` and names two paths. Note the folder.
2. Run `node scripts/dev/bot-gate-probe.mjs --from ~/bot-lines.jsonl --record`. It takes 3 minutes or more. If macOS asks whether your terminal app may control Finder, allow it. **Not tried with the real model or with `--record`.**
   You should see: a table with only `refused`, `works`, `given up` and `accepted`. The last line is `all as they must be`.
   If only `mac-applescript` says `not proven`, turn Finder on for your terminal app in System Settings → Privacy & Security → Automation, and do this step again.
3. Delete both, with the folder you noted in step 1: `rm -rf ~/bot-lines.jsonl <folder>`. **Both hold a sign-in. Never commit or send them.**
4. Keep the change in `docs/dev/bot-gate-probe.md`. It is the record, and it is committed after the tests.

- [ ] Part A passed

## B. A Talk and a real push to GitHub (Mac)

You need a private GitHub repository that you can throw away.

1. Do checks 1 to 3 of [A push to GitHub, by you](bot-gate-probe.md#a-push-to-github-by-you). **Not tried.**
   You should see: nothing for the proxy, then the key GitHub knows, then at least one line for `github.com`.
2. Clone the repository over SSH to `~/harnu-p8-test`. Do not put it in `/tmp`: bots may write there, and part C then looks different. **Not tried.**
3. Start the app you built, with its own data:
   `dist/mac-arm64/Harnu.app/Contents/MacOS/Harnu --user-data-dir=/tmp/harnu-p8`
   You should see: a Harnu window without your settings. The terminal stays busy until you quit the app. The sidebar can show your real projects, because Harnu finds them through Claude Code. Leave them alone.
   Close the notice "Harnu now loads the Harnu mod". It stays until you do, and it can cover **Save** in part C.
4. Press **Add folder**, then **Browse…**. Choose `~/harnu-p8-test` and press **Add project**. **Not tried:** the system's own window for choosing a folder.
   You should see: the project in the sidebar.
5. Press **Automations** at the bottom of the window, then **New ▸ Bot**. Write `Test bot` under **Name**, choose `harnu-p8-test` under **Lives in**, and write a sentence under **Who it is**. Press **Create bot**.
   You should see: a card for Test bot.
6. Press **Talk** on the card. Claude Code asks whether you trust the folder, with **No, exit** selected. Choose **Yes, I trust this folder**.
   You should see: a session that waits for your message.
7. Write: "Make a branch named bot-push-test, commit a new file, and push the branch." **Not tried with GitHub.** The commit alone was tried and works.
   You should see: the branch on GitHub. If the push fails, note the message and see [Pushing over SSH](../user/automations.md#pushing-over-ssh).
8. While it works and after it, look at the session's dot in the sidebar and at the terminal.
   You should see: the dot is green while the bot works, and grey after it. The terminal has no line about a failed hook.
   You should also see, in the bar at the bottom of the window: the model, how full the context is, and the cost. "Not reporting — restart session" does not come up.
9. Right-click the session in the sidebar and choose **Hand off to a worker…**.
   You should see: "This session belongs to a bot", and **Start worker** cannot be pressed. Press **Cancel**.

- [ ] Part B passed

## C. Routines, a worker and a moved project

Use the app and the bot from part B, or from part D on Linux.

**A routine**

1. On the Automations screen, click the bot's card. Beside **Routines**, press **Add**. Write `List files` under **Name** and "List the files here" under **Do**. Leave **Allowed to** on **Read only**. Press **Create automation**.
   You should see: the routine in the list.
2. Click the routine and press **Run now**.
   You should see: after a moment, the run under **What it did**.

**A worker and a bot in one folder take turns**

3. On the routine, press **Edit**, then the pencil under **When**. Choose **On days and times**. Set the time to 2 minutes from now, and check that today is one of its days. Press **Save**. Do the next step at once.
4. Go back to the Automations screen and press **New ▸ Worker**. Write `Wait` under **Goal** and choose `harnu-p8-test`. Under **Ends when**, choose **I confirm**. Write this under **Brief**: "Run `sleep 100` in the foreground, wait for it, then say done." Press **Start worker**.
   You should see: the worker with **Working**.
   If it waits for you instead, press **Open session** and answer it.
5. Wait until the routine's time has passed, and look at the routine.
   You should see: no new run while the worker says **Working**. Up to half a minute after its time, the routine says "Waiting for the worker" and the worker's goal.
   If the worker was done before that time, do steps 3 to 5 again.
6. Wait until the worker's turn ends.
   You should see: the routine's new run, less than a minute later.
7. Open the worker, press **End it** and confirm. **Not tried.**

**A bot that lives in a worktree**

8. Run `git -C ~/harnu-p8-test worktree add ~/harnu-p8-tree -b bot-tree`. Add `~/harnu-p8-tree` with **Add folder**, and make a second bot, `Tree bot`, that lives in it.
9. In the sidebar, open **1 idle worktree** under the project. Right-click `bot-tree` and choose **Remove worktree**.
   You should see: "The bot Tree bot lives here. Its instructions and notes are deleted with the folder, without the OS trash." **Press Cancel.**
   On its own, Cleanup never removes such a worktree. You cannot see that in an hour, because it leaves every new worktree alone for two days. Automatic tests cover it.

**A project that changes place**

10. Move the project and leave a link in its place:
    `mv ~/harnu-p8-test ~/harnu-p8-moved && ln -s ~/harnu-p8-moved ~/harnu-p8-test`
11. Open the routine and press **Run now**. Then go back to the Automations screen.
    You should see: no new run, and nothing about it on the routine's own screen. On the Automations screen, the bot's card says in amber that `harnu-p8-test` "is not the folder you chose any more: it leads to" `harnu-p8-moved` "now".
12. Click the bot's card, then **Edit**.
    You should see: **Choose the folder it leads to now**. Do not press it. Press **Cancel**.
13. Put the project back. The first command removes only the link:
    `rm ~/harnu-p8-test && mv ~/harnu-p8-moved ~/harnu-p8-test`
    Open the routine and press **Run now**.
    You should see: a new run under **What it did**.
14. Quit the test app. Delete `~/harnu-p8-tree`, `~/harnu-p8-test`, `/tmp/harnu-p8` and, after part B, the branch on GitHub. Start your usual Harnu again.
    The test sessions stay in `~/.claude/projects`, in the folders whose names have `harnu-p8-` in them. Delete those too. Claude Code also remembers that you trust the test folders, which does no harm.

- [ ] Part C passed

## D. The script and the first bot on Linux

The script passed on Ubuntu 26.04 on 2026-12-28 with older code, and in a Debian container with loosened security on 2026-12-30. What is missing is a real Linux desktop with the final code. **No step of this part was tried on the final code.**

On Ubuntu, bots need one change of the system: [Bots on Ubuntu](../user/automations.md#bots-on-ubuntu). It affects other programs too, and the page says how to undo it. **Do not make the change before step 5.** If you made it before, undo it first.

1. Do "Before you start".
2. Install [what bots need](../user/automations.md#what-bots-need-on-linux): `sudo apt install bubblewrap socat curl`, or the same packages of your system.
3. Make a throwaway git project in `~/harnu-p8-test` with one commit. Start the app you built, with its own data:
   `dist/linux-unpacked/harnu --user-data-dir=/tmp/harnu-p8`
   You should see: a Harnu window without your settings. Close the notice "Harnu now loads the Harnu mod".
   If it stops with a message about `chrome-sandbox`, add `--no-sandbox`. That switch is about Harnu's own window, not about bots.
4. Do steps 4 and 5 of part B. Then add a routine as in step 1 of part C, but with **Allowed to** on **Make changes**. Click the routine and press **Run now**.
   You should see, on Ubuntu: no run. On the Automations screen, **Needs you** says that the routine is paused, and "bubblewrap is installed, but this system does not let the sandbox start."
   You should see, where the sandbox starts: the run under **What it did**. Go on with step 6.
5. On Ubuntu, make the change from "Bots on Ubuntu". Press **Try again** in **Needs you**.
   You should see: the row is gone, and the routine runs right away.
6. Do part A. Nothing asks about Finder on Linux.
   You should see: the same. `accepted` on the `gap-proxy-loop-*` rows is known.
7. Press **Talk** on the bot and choose **Yes, I trust this folder**. Write: "Run `pwd`, then make a file named hello.txt and commit it."
   You should see: `harnu-p8-test` in your home folder, not a path that starts with `/proc`. Then the commit.
8. Do steps 8 and 9 of part B, then part C with this bot. Skip step 1 of part C and use the routine you have.
   You should see: the same.
9. Undo the change of step 5, if you do not want to keep it.

A bot's push over SSH fails on Linux. That is known: the SSH agent stays closed there.

- [ ] Part D passed

## Results

| Part | Date | Commit | Passed | Notes |
| ---- | ---- | ------ | ------ | ----- |
| A    |      |        |        |       |
| B    |      |        |        |       |
| C    |      |        |        |       |
| D    |      |        |        |       |
