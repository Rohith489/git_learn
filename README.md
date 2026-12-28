# GitQuest

Learn Git by playing: log in with Gmail, read the basics, play levels 0 to 25, pass a 25-question test (more than 80%), and get a black-and-white certificate with your name.

Python 3 standard library only. No dependencies to install.

## Run

```bash
cd GitQuest
python3 server.py                  # http://127.0.0.1:8765  (players)
```

Use `GITQUEST_DEV=1 python3 server.py` when browsing over plain `http://127.0.0.1`. Without it, cookies are `Secure` and HSTS is sent, so run behind a TLS reverse proxy. The server only ever binds to `127.0.0.1`.

Optional environment variables: `GITQUEST_PORT` (default `8765`), `GITQUEST_DB` (default `./gitquest.db`).

## Admin dashboard

1. Create an admin (asks for a password of 12+ characters, prints a TOTP secret once):
   ```bash
   python3 server.py create-admin you@example.com
   ```
2. Add the secret to an authenticator app.
3. Open `http://127.0.0.1:8765/admin/` and sign in with password + 6-digit code.

The dashboard shows totals, pass rate, a chart of where players are in the game, and a searchable player table. Admins can revoke a certificate, reset a player's progress, delete a player, and export players to CSV.

## Tests

```bash
python3 tests/test_api.py                       # server, auth, test grading, certificates, admin
JSC=/System/Library/Frameworks/JavaScriptCore.framework/Versions/A/Helpers/jsc   # macOS; any JS shell with print() works
$JSC public/gitsim.js public/levels.js tests/levels.test.js                      # every level is solvable
$JSC public/gitsim.js public/levels.js public/graph.js tests/graph.test.js       # commit graph layout
```

## How the game works

Levels are played in a terminal next to a live commit graph. `public/gitsim.js` is a small Git simulator (init, add, commit, log, diff, restore, branch, switch, merge, remote, push, pull, clone, stash, revert, rebase, cherry-pick, tag) with a tiny shell (`echo "x" > file`, `touch`, `ls`, `cat`, `rm`). Each level in `public/levels.js` builds a starting repository and is complete when its goal holds on the repository state, so any correct way of solving it works. `public/graph.js` draws the commits, branches, HEAD and remote refs.

## Layout

| Path | Purpose |
| --- | --- |
| `server.py` | HTTP server, API, SQLite storage, admin CLI |
| `questions.json` | Test questions and answers. Server side only, never sent to browsers |
| `public/` | Player front end (`index.html`, `app.js`, `data.js`, `levels.js`, `gitsim.js`, `graph.js`, `styles.css`) |
| `public/admin/` | Admin dashboard |
| `tests/` | API tests (`test_api.py`) and game tests (`levels.test.js`, `graph.test.js`) |

## Security notes

- Passwords: PBKDF2-SHA256, 600k iterations, per-user salt. Admin login also needs a TOTP code (codes cannot be replayed).
- Sessions: random tokens, stored hashed, `HttpOnly` + `SameSite=Strict` cookies. Admin cookie is scoped to `/api/admin`, 30-minute sliding expiry.
- Login attempts are throttled (5 failures per account per 15 minutes).
- The test is graded on the server, so certificates cannot be forged from the browser. Level progress is reported by the browser (the server only allows one level at a time), which is acceptable for a learning game.
- Never commit `gitquest.db` or the admin TOTP secret.

## Credits

The idea of a terminal-plus-live-commit-graph Git game is inspired by [Dev Mastery](https://github.com/MikaStiebitz/Dev-Mastery). That project is under a restricted-use licence, so no code or assets from it are used here. The simulator, levels, graph and server in this repository are original.
