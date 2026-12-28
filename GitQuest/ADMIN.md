# GitQuest admin guide

There is **no default admin username or password**. You create the admin yourself.
Never write your password or authenticator secret in this file, in Git, or in chat.

## 1. Create the admin (once)

Run in the Terminal app, inside this folder:

```bash
cd ~/Downloads/GitQuest
python3 server.py create-admin you@example.com
```

- **Username** = the email you type after `create-admin` (any email works).
- **Password** = what you type at "Admin password" (12 or more characters, hidden while typing, asked twice).
- It then prints a **Secret**. It is shown only once.

## 2. Add the secret to an authenticator app

Google Authenticator, Microsoft Authenticator, Authy or 1Password: choose "enter a setup key", paste the Secret. The app shows a 6-digit code that changes every 30 seconds.

## 3. Start the server

```bash
GITQUEST_DEV=1 python3 server.py
```

Keep that Terminal window open. Press Ctrl+C to stop.

## 4. Sign in

Open http://127.0.0.1:8765/admin/ and enter:

1. the admin email
2. the admin password
3. the current 6-digit code

## What the dashboard does

- Totals, pass rate, average best score, and a chart of how many players are at each level.
- Search players by email or certificate name.
- Revoke a certificate, reset a player's progress, delete a player (each asks to confirm).
- Export players to CSV.

## Good to know

- Create the admin and run the server from the **same folder**. Players and admins are stored in `gitquest.db` in that folder.
- After 5 wrong sign-in attempts, admin login is locked for 15 minutes.
- Each 6-digit code works only once. If you sign in twice quickly, wait for the next code.
- Admin sessions end after 30 minutes without activity.

## Lost the password or the secret?

They cannot be recovered. Delete the admin, then create a new one (step 1):

```bash
cd ~/Downloads/GitQuest
python3 -c "import sqlite3; c = sqlite3.connect('gitquest.db'); c.execute('DELETE FROM admins WHERE email = ?', ('you@example.com',)); c.commit()"
```

## Using it on the internet

Do not expose this server directly. Put it behind an HTTPS reverse proxy and run it **without** `GITQUEST_DEV=1`. Keep `gitquest.db` and your authenticator secret private and never commit them.
