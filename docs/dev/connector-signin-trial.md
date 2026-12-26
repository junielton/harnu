# The sign-in trial for connectors

Can Harnu sign in to Google Calendar's own MCP server with **reading only**, and does Google then refuse a write? This is
the first step of connectors for bots (S-9, [security review](bot-connectors-security-review.md) §6 and §8). If the trial
fails, connectors stop there.

**You run it, with a throwaway Google account.** An agent must not: it would see your screen, and the command asks for a
secret. It takes about 15 minutes. At the end you paste one block that holds nothing private.

Texts marked **(?)** are not in Google's documents, so your screen may say something else. All others are as Google
documents them (read 2026-12-26).

## Before you start

1. Have a **personal** Google account that you use for nothing else. Not your own, and not one of a company.
2. Sign in to it in your **default** browser. The trial opens that browser.
3. Turn on [2-Step Verification](https://myaccount.google.com/signinoptions/twosv) for it. Google Cloud's pages do not
   open for a personal account without it.
4. Open its [calendar](https://calendar.google.com).
5. Make one event for tomorrow, with any title. The trial then has something to count.

## Make the client

1. Open [Google's quick setup for personal use](https://console.cloud.google.com/auth/overview/personal?apis=ws,wsmcp,tasksmcp&clientType=desktop&isAgent=true).
   You should see **Personal mode onboarding**. An account that is new to Google Cloud may first have to accept its terms
   **(?)**.
2. Look at the account picture at the top right **(?)**. It must be the throwaway account.
3. Under **Select Project**, click **Create a new project**.
4. If a form for the project opens, fill it in and finish it. Remember the project's name.
5. Type a **Name** for the client, such as `Harnu trial`.
6. Check that **Application type** is **Desktop app**. If it says anything else, change it: the trial works only with that
   kind.
7. Check that **Use this client for an AI-powered agent** is selected. Google's server accepts no other client.
8. Select **I agree to the Google API Services: User Data Policy.**
9. Click **Continue**. You should see a **Client ID** and a **Client Secret**. Google shows the whole secret only this
   once.
10. Leave that page open. Do not download the secret, and do not paste it into a chat or a file.

## Run it

1. Open a terminal **outside Harnu**, such as Terminal on a Mac. No agent can read there.
2. Go to the folder the agent gave you, with `cd` and its path. Until the pull request is merged, the script is only
   there, and not in your usual folder of this repository.
3. If the folder has no `node_modules`, run `npm install`.
4. Run this. It takes no arguments.

   ```bash
   node scripts/dev/connector-signin-trial.mjs
   ```

5. Wait for `Client ID (hidden):`. Paste only the ID and press Enter. The screen shows only `(received)`. If it was not
   an ID, the command says so and asks again.
6. Wait for `Client secret (hidden):`. Paste only the secret and press Enter. Again only `(received)`.
7. Your browser opens a Google page within a few seconds. Choose the **throwaway** account there. From now on you have 5
   minutes to finish in the browser.
8. Read what Google asks for: seeing your list of calendars, seeing availability, and viewing events **(?)**. If anything
   says "edit", stop here: press Ctrl+C in the terminal.
9. If there are boxes, select **all** of them.
10. Click the button that allows it, **Continue** or **Allow** **(?)**. You should see "You can close this window and go
    back to the terminal."
11. Go back to the terminal. You should see `PASS` for the sign-in, the permissions, the tools and the reading. Check that
    the number of calendars and events fits the throwaway account.
12. At `Type THROWAWAY to go on:`, type `THROWAWAY` and press Enter, but only if the account is one. The trial now tries to
    create one event on 2035-01-02, and Google should refuse it. Any other answer stops the trial.
13. Wait for `===== SAFE TO PASTE =====`.
14. Copy from there to `===== END =====` and paste it to the agent.
15. Only if a line says **THE WRITE WAS NOT REFUSED** and **REMOVE IT BY HAND**: open the throwaway calendar at 2 January
    2035 and delete "Harnu trial, safe to delete".

Google says that this kind of setup shows no warning about an unverified app. If you see one, the client was made another
way: press Ctrl+C in the terminal and make a new one with the link above.

**Paste one thing at a time, and only at its question.** If the command has ended (you see `===== END =====` or your
shell's own prompt), paste nothing more: the shell would show it and remember it. Start the command again first.

Ctrl+C stops the trial at any time. It still ends the sign-in at Google first, which can take half a minute. Closing the
window does the same, but then you do not see whether it worked: check "The access of the app" below.

## Undo everything

The trial saves nothing and ends the sign-in itself. What stays is what you made at Google. The third part removes the
client too, so the second is only for keeping the project.

**The access of the app**

1. Open [your linked apps](https://myaccount.google.com/linkedapps) with the throwaway account. If the trial's app is not
   there, this part is done.
2. Select **Access to your Google Account**.
3. Select the app.
4. Select **See details**.
5. Select **Remove access**.
6. Select **Confirm**.

**The client**

1. Open [Clients](https://console.cloud.google.com/auth/clients).
2. If another project is selected at the top, select the one you made.
3. Check the box next to the client.
4. Click **DELETE**. Google can restore it for 30 days.

**The project**

1. Open [IAM & Admin, Settings](https://console.cloud.google.com/iam-admin/settings).
2. Select the project you made. Look twice: this deletes everything in it.
3. Click **Shut down**.
4. Click **Shut down** again.
5. Enter the project ID.
6. Click **Shut down anyway**. Google deletes it for good after 30 days.

Clear the clipboard by copying something else.

## When it does not work

| What you see                                                                             | What to do                                                                                                                                                                                                                                      |
| ---------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| "You do not have the required "resourcemanager.projects.create" permission …"            | A company account. Use a personal one. For a company's own trial, its administrator has to give you the role Project Creator or a project                                                                                                       |
| `admin_policy_enforced` or `org_internal` on Google's page                               | The company does not allow this app or these permissions. Only its administrator can change that. Do not look for a way around: use the personal account, and note the name of the error, because people with company accounts will meet it too |
| `client_user_mismatch`                                                                   | You chose another account than the one that made the client. Run the trial again and choose the throwaway one                                                                                                                                   |
| `redirect_uri_mismatch`                                                                  | The client is not a desktop one. Make a new one with the link above                                                                                                                                                                             |
| Another error page of Google. The trial then says "nobody answered"                      | Note the name of the error, not the address of the page, which holds the client ID. If it speaks of a parameter called `resource`, say so: it would mean that Google refuses something the MCP library always sends                             |
| `the ID or the secret is wrong`                                                          | Copy both again. If the page is closed, open [Clients](https://console.cloud.google.com/auth/clients), click the client and click **Add Secret**                                                                                                |
| `fewer permissions than asked for`                                                       | Run it again and select every box                                                                                                                                                                                                               |
| Tools pass, **Reading** says `no permission`, `not known` or `the token is not accepted` | Tools are listed without any sign-in, so that line proves little. Check **Use this client for an AI-powered agent** in [Clients](https://console.cloud.google.com/auth/clients)                                                                 |
| `the Calendar API or its MCP service is switched off`                                    | Turn both on: [Calendar API](https://console.cloud.google.com/flows/enableapi?apiid=calendar-json.googleapis.com), [Calendar MCP API](https://console.cloud.google.com/flows/enableapi?apiid=calendarmcp.googleapis.com)                        |
| **Writing** says `why it was refused is not known`                                       | Google refused the write, but not clearly for the permission: a limit, a policy, or no reason named. That is no pass: paste the block                                                                                                           |
| `lists no create_event`                                                                  | Google changed its tools. That is no pass: paste the block                                                                                                                                                                                      |
| `proves nothing about the permission`                                                    | The write failed for another reason. That is no pass: paste the block                                                                                                                                                                           |
| `its answer was lost`                                                                    | Google may have signed the trial in without the trial knowing. Do "The access of the app" above                                                                                                                                                 |
| `End it by hand`                                                                         | Do "The access of the app" above                                                                                                                                                                                                                |
| `Run this first, then the command again: unset` and names                                | Do that. With these variables set, somebody else could read or change what is sent. If your company's network needs one of them, use another network                                                                                            |

## The result

To be filled in from the block after the run.

| Step                                          | Result | What the block says |
| --------------------------------------------- | ------ | ------------------- |
| Date, Node version                            |        |                     |
| Client made with the personal setup           |        |                     |
| Sign-in                                       |        |                     |
| Permissions asked for and returned            |        |                     |
| Tools: offered of all                         |        |                     |
| Reading                                       |        |                     |
| **Writing: refused, by whom and how**         |        |                     |
| Renewal, and whether a new refresh token came |        |                     |
| How long the refresh token lasts              |        |                     |
| Forgetting                                    |        |                     |
| Ended sign-in seen                            |        |                     |
| Screens that differed from this document      |        |                     |

## How it decides

- **A desktop client, not a web one.** Google documents the loopback address `http://127.0.0.1:<port>` with any free port
  for [desktop clients](https://developers.google.com/identity/protocols/oauth2/native-app), says there to always use
  PKCE, and says that they always get a refresh token. For a web client the address must be registered exactly, so with a
  fixed port that can be taken, and its [page](https://developers.google.com/identity/protocols/oauth2/web-server) does
  not mention PKCE. Google calls a desktop client's secret optional and not confidential. The trial sends it all the same
  and treats it as a secret.
- **Harnu's own permissions.** Google's server names twelve, writing ones included, and the library would ask for those.
  The trial asks for three: `calendar.calendarlist.readonly`, `calendar.events.freebusy` and `calendar.events.readonly`.
  One more or one less in the answer fails the trial.
- **A refused write counts only if reading worked** with the same token, before and after, and if the refusal is one that
  Google [documents](https://developers.google.com/workspace/guides/configure-mcp-servers#tool-call-errors) for a missing
  permission: HTTP 401 or 403, or an error of the tool, with a text that names it. A limit, a quota, a policy or a refusal without a
  reason has the same status and does not count. A disabled API or a client without the agent setting is refused in a similar way, and that would
  say nothing about reading only. The calendar is also looked at again: an event that is there counts as written,
  whatever the answer said.
- **The library may not sign in by itself.** Given a sign-in helper, it answers a missing permission by asking for a wider
  sign-in. The trial therefore gives it only the finished token. S-9 has to do the same.
- **It talks to three addresses only**, `calendarmcp.googleapis.com`, `accounts.google.com` and `oauth2.googleapis.com`,
  and follows no redirect. Only a test can name another, on 127.0.0.1, and its block says STAND-IN.
- **`safeStorage` is not tested here.** It needs Electron and makes a keychain item, which can open a macOS dialog. It is
  left to S-9.

The rules are tested against a stand-in, without Google: `npx vitest run tests/scripts`.
