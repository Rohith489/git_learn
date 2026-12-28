#!/usr/bin/env python3
"""GitQuest server: player API, server-graded test, certificates and admin API.

Standard library only. Always binds to 127.0.0.1; put a TLS-terminating reverse
proxy in front of it for anything beyond local use.

  python3 server.py create-admin you@example.com   # one-time admin setup (password + TOTP)
  python3 server.py                                # run the site
Set GITQUEST_DEV=1 when serving over plain http://127.0.0.1 (disables Secure cookies/HSTS).
"""
import base64
import getpass
import hashlib
import hmac
import json
import logging
import mimetypes
import os
import re
import secrets
import sqlite3
import struct
import sys
import threading
import time
import unicodedata
from datetime import datetime, timezone
from http.cookies import SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

ROOT = Path(__file__).resolve().parent
PUBLIC = (ROOT / "public").resolve()
DB_PATH = os.environ.get("GITQUEST_DB", str(ROOT / "gitquest.db"))
HOST = "127.0.0.1"  # never 0.0.0.0
PORT = int(os.environ.get("GITQUEST_PORT", "8765"))
DEV = os.environ.get("GITQUEST_DEV") == "1"

TOTAL_LEVELS = 26          # levels 0..25
PBKDF2_ITERATIONS = 600_000
USER_SESSION_TTL = 12 * 3600
ADMIN_SESSION_TTL = 30 * 60  # sliding
MAX_BODY = 16 * 1024
EMAIL_RE = re.compile(r"^[a-z0-9](?:[a-z0-9._+-]{0,62}[a-z0-9])?@gmail\.com$")

QUESTIONS = json.loads((ROOT / "questions.json").read_text(encoding="utf-8"))
QUESTION_BY_ID = {q["id"]: q for q in QUESTIONS}
RNG = secrets.SystemRandom()


class JsonFormatter(logging.Formatter):
    def format(self, record):
        data = {"ts": datetime.now(timezone.utc).isoformat(), "level": record.levelname, "event": record.getMessage()}
        data.update(getattr(record, "fields", {}))
        return json.dumps(data)


_h = logging.StreamHandler()
_h.setFormatter(JsonFormatter())
log = logging.getLogger("gitquest")
log.addHandler(_h)
log.setLevel(logging.INFO)


def event(name, level=logging.INFO, **fields):
    log.log(level, name, extra={"fields": fields})


class ApiError(Exception):
    def __init__(self, status, message):
        self.status, self.message = status, message


# ---------------------------------------------------------------- database
def db():
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    return conn


def init_db():
    with db() as c:
        c.executescript(
            """
            CREATE TABLE IF NOT EXISTS users (
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              email TEXT NOT NULL UNIQUE,
              salt TEXT NOT NULL, hash TEXT NOT NULL,
              level INTEGER NOT NULL DEFAULT 0,
              best INTEGER NOT NULL DEFAULT 0,
              attempts INTEGER NOT NULL DEFAULT 0,
              passed INTEGER NOT NULL DEFAULT 0,
              score INTEGER NOT NULL DEFAULT 0,
              cert_name TEXT NOT NULL DEFAULT '',
              cert_id TEXT NOT NULL DEFAULT '',
              cert_date TEXT NOT NULL DEFAULT '',
              created_at INTEGER NOT NULL,
              last_login INTEGER
            );
            CREATE TABLE IF NOT EXISTS admins (
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              email TEXT NOT NULL UNIQUE,
              salt TEXT NOT NULL, hash TEXT NOT NULL,
              totp_secret TEXT NOT NULL,
              last_totp_counter INTEGER NOT NULL DEFAULT 0
            );
            CREATE TABLE IF NOT EXISTS sessions (
              token_hash TEXT PRIMARY KEY,
              kind TEXT NOT NULL,
              subject INTEGER NOT NULL,
              expires INTEGER NOT NULL
            );
            """
        )


# ---------------------------------------------------------------- crypto
def hash_password(password, salt):
    return hashlib.pbkdf2_hmac("sha256", password.encode(), salt, PBKDF2_ITERATIONS).hex()


DUMMY_SALT = secrets.token_bytes(16)


def check_password(password, salt_hex, hash_hex):
    """Always performs one PBKDF2 run so unknown accounts take as long as known ones."""
    salt = bytes.fromhex(salt_hex) if salt_hex else DUMMY_SALT
    computed = hash_password(password, salt)
    return bool(salt_hex) and hmac.compare_digest(computed, hash_hex)


def totp_code(secret_b32, counter):
    key = base64.b32decode(secret_b32)
    digest = hmac.new(key, struct.pack(">Q", counter), "sha1").digest()
    off = digest[-1] & 0x0F
    value = (struct.unpack(">I", digest[off:off + 4])[0] & 0x7FFFFFFF) % 1_000_000
    return f"{value:06d}"


def verify_totp(secret_b32, code, last_counter):
    """Returns the matched counter (> last_counter, so a code cannot be replayed) or None."""
    now = int(time.time()) // 30
    for counter in (now - 1, now, now + 1):
        if counter > last_counter and hmac.compare_digest(totp_code(secret_b32, counter), code):
            return counter
    return None


def token_hash(token):
    return hashlib.sha256(token.encode()).hexdigest()


# ---------------------------------------------------------------- throttling
_fails = {}
_fails_lock = threading.Lock()
WINDOW = 15 * 60


def _recent(key):
    cutoff = time.time() - WINDOW
    lst = [t for t in _fails.get(key, []) if t > cutoff]
    _fails[key] = lst
    return lst


def is_throttled(*keys_limits):
    with _fails_lock:
        return any(len(_recent(k)) >= limit for k, limit in keys_limits)


def record_failure(*keys):
    with _fails_lock:
        for k in keys:
            _recent(k).append(time.time())


# ---------------------------------------------------------------- sessions
def create_session(conn, kind, subject, ttl):
    conn.execute("DELETE FROM sessions WHERE expires < ?", (int(time.time()),))
    token = secrets.token_urlsafe(32)
    conn.execute("INSERT INTO sessions VALUES (?,?,?,?)", (token_hash(token), kind, subject, int(time.time()) + ttl))
    return token


def session_subject(conn, kind, token, slide=0):
    if not token:
        return None
    now = int(time.time())
    row = conn.execute(
        "SELECT subject FROM sessions WHERE token_hash=? AND kind=? AND expires>?", (token_hash(token), kind, now)
    ).fetchone()
    if row and slide:
        conn.execute("UPDATE sessions SET expires=? WHERE token_hash=?", (now + slide, token_hash(token)))
    return row["subject"] if row else None


# ---------------------------------------------------------------- helpers
def user_payload(u):
    return {
        "email": u["email"],
        "progress": {
            "level": u["level"], "passed": bool(u["passed"]), "best": u["best"], "score": u["score"],
            "name": u["cert_name"], "certId": u["cert_id"], "date": u["cert_date"],
        },
    }


def clean_name(raw):
    name = re.sub(r"\s+", " ", str(raw)).strip()
    if not (2 <= len(name) <= 60) or not name[0].isalpha():
        return None
    if not all(ch.isalpha() or ch in " .'-" or unicodedata.category(ch).startswith("M") for ch in name):
        return None
    return name


def like_escape(s):
    return s.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


COOKIE_USER, COOKIE_ADMIN = "gq_session", "gq_admin"


class Handler(BaseHTTPRequestHandler):
    server_version = "GitQuest"
    sys_version = ""
    protocol_version = "HTTP/1.1"

    def log_message(self, *args):  # request lines are not logged; events are
        pass

    # ---- response plumbing
    def _send(self, status, body, ctype, cookies=(), cache="no-store"):
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", cache)
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Frame-Options", "DENY")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header(
            "Content-Security-Policy",
            "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; "
            "base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
        )
        if not DEV:
            self.send_header("Strict-Transport-Security", "max-age=31536000; includeSubDomains")
        for c in cookies:
            self.send_header("Set-Cookie", c)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def send_json(self, status, obj, cookies=()):
        self._send(status, json.dumps(obj).encode(), "application/json; charset=utf-8", cookies)

    def cookie(self, name, value, path, max_age):
        parts = [f"{name}={value}", f"Path={path}", f"Max-Age={max_age}", "HttpOnly", "SameSite=Strict"]
        if not DEV:
            parts.append("Secure")
        return "; ".join(parts)

    def get_cookie(self, name):
        try:
            c = SimpleCookie(self.headers.get("Cookie", ""))
            return c[name].value if name in c else None
        except Exception:
            return None

    def read_json(self):
        if not self.headers.get("Content-Type", "").lower().startswith("application/json"):
            raise ApiError(415, "Unsupported request")
        origin = self.headers.get("Origin")
        if origin and urlparse(origin).netloc != self.headers.get("Host"):
            raise ApiError(403, "Forbidden")
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            raise ApiError(400, "Invalid request")
        if length < 0 or length > MAX_BODY:
            raise ApiError(413, "Request too large")
        try:
            data = json.loads(self.rfile.read(length) or b"{}")
        except (ValueError, UnicodeDecodeError):
            raise ApiError(400, "Invalid request")
        if not isinstance(data, dict):
            raise ApiError(400, "Invalid request")
        return data

    # ---- routing
    def do_GET(self):
        self.route("GET")

    def do_HEAD(self):
        self.route("GET")

    def do_POST(self):
        self.route("POST")

    def route(self, method):
        try:
            url = urlparse(self.path)
            if url.path.startswith("/api/"):
                self.api(method, url.path, parse_qs(url.query))
            elif method == "GET":
                self.static(url.path)
            else:
                raise ApiError(405, "Method not allowed")
        except ApiError as e:
            self.send_json(e.status, {"error": e.message})
        except Exception:
            log.exception("unhandled error")
            self.send_json(500, {"error": "Something went wrong"})

    def static(self, path):
        rel = path.lstrip("/")
        target = (PUBLIC / rel).resolve()
        if target.is_dir():
            target = target / "index.html"
        if (PUBLIC not in target.parents and target != PUBLIC) or not target.is_file() \
                or any(p.startswith(".") for p in target.relative_to(PUBLIC).parts):
            raise ApiError(404, "Not found")
        ctype = mimetypes.guess_type(target.name)[0] or "application/octet-stream"
        if ctype.startswith("text/") or ctype in ("application/javascript", "text/javascript"):
            ctype += "; charset=utf-8"
        self._send(200, target.read_bytes(), ctype, cache="no-cache")

    def api(self, method, path, query):
        player = {
            ("POST", "/api/register"): self.register, ("POST", "/api/login"): self.login,
            ("POST", "/api/logout"): self.logout, ("GET", "/api/me"): self.me,
            ("POST", "/api/progress"): self.progress, ("GET", "/api/test"): self.test_get,
            ("POST", "/api/test"): self.test_post, ("POST", "/api/certificate"): self.certificate,
            ("POST", "/api/admin/login"): self.admin_login, ("POST", "/api/admin/logout"): self.admin_logout,
            ("GET", "/api/admin/me"): self.admin_me, ("GET", "/api/admin/stats"): self.admin_stats,
        }
        fn = player.get((method, path))
        if fn:
            return fn()
        if (method, path) == ("GET", "/api/admin/users"):
            return self.admin_users(query)
        m = re.fullmatch(r"/api/admin/users/(\d{1,12})/(reset|revoke|delete)", path)
        if m and method == "POST":
            return self.admin_user_action(int(m.group(1)), m.group(2))
        raise ApiError(404, "Not found")

    # ---- auth guards
    def require_user(self, conn):
        uid = session_subject(conn, "user", self.get_cookie(COOKIE_USER))
        row = conn.execute("SELECT * FROM users WHERE id=?", (uid,)).fetchone() if uid else None
        if not row:
            raise ApiError(401, "Please log in")
        return row

    def require_admin(self, conn):
        aid = session_subject(conn, "admin", self.get_cookie(COOKIE_ADMIN), slide=ADMIN_SESSION_TTL)
        row = conn.execute("SELECT * FROM admins WHERE id=?", (aid,)).fetchone() if aid else None
        if not row:
            raise ApiError(401, "Please log in")
        return row

    def user_cookie(self, token):
        return self.cookie(COOKIE_USER, token, "/", USER_SESSION_TTL)

    # ---- player endpoints
    def register(self):
        b = self.read_json()
        email, pw = str(b.get("email", "")).strip().lower(), str(b.get("password", ""))
        if not EMAIL_RE.match(email):
            raise ApiError(400, "Enter a valid Gmail address (name@gmail.com).")
        if not (8 <= len(pw) <= 128 and re.search(r"[A-Za-z]", pw) and re.search(r"\d", pw)):
            raise ApiError(400, "Password needs 8+ characters with at least one letter and one number.")
        salt = secrets.token_bytes(16)
        pw_hash = hash_password(pw, salt)
        with db() as c:
            try:
                cur = c.execute(
                    "INSERT INTO users (email, salt, hash, created_at, last_login) VALUES (?,?,?,?,?)",
                    (email, salt.hex(), pw_hash, int(time.time()), int(time.time())),
                )
            except sqlite3.IntegrityError:
                raise ApiError(409, "Could not create account. Try logging in.")
            token = create_session(c, "user", cur.lastrowid, USER_SESSION_TTL)
            user = c.execute("SELECT * FROM users WHERE id=?", (cur.lastrowid,)).fetchone()
        event("user_registered", user_id=user["id"])
        self.send_json(201, user_payload(user), [self.user_cookie(token)])

    def login(self):
        b = self.read_json()
        email, pw = str(b.get("email", "")).strip().lower()[:254], str(b.get("password", ""))[:128]
        ip = self.client_address[0]
        if is_throttled((f"user:{email}", 5), (f"ip:{ip}", 30)):
            event("login_throttled", logging.WARNING, ip=ip)
            raise ApiError(429, "Too many attempts. Try again later.")
        with db() as c:
            u = c.execute("SELECT * FROM users WHERE email=?", (email,)).fetchone()
            ok = check_password(pw, u["salt"] if u else "", u["hash"] if u else "")
            if not ok:
                record_failure(f"user:{email}", f"ip:{ip}")
                event("login_failed", logging.WARNING, ip=ip)
                raise ApiError(401, "Invalid email or password.")
            c.execute("UPDATE users SET last_login=? WHERE id=?", (int(time.time()), u["id"]))
            token = create_session(c, "user", u["id"], USER_SESSION_TTL)
        self.send_json(200, user_payload(u), [self.user_cookie(token)])

    def logout(self):
        self.read_json()
        tok = self.get_cookie(COOKIE_USER)
        with db() as c:
            if tok:
                c.execute("DELETE FROM sessions WHERE token_hash=?", (token_hash(tok),))
        self.send_json(200, {"ok": True}, [self.cookie(COOKIE_USER, "", "/", 0)])

    def me(self):
        with db() as c:
            self.send_json(200, user_payload(self.require_user(c)))

    def progress(self):
        b = self.read_json()
        new = b.get("level")
        if type(new) is not int:
            raise ApiError(400, "Invalid request")
        with db() as c:
            u = self.require_user(c)
            if new < u["level"] or new > min(u["level"] + 1, TOTAL_LEVELS):
                raise ApiError(400, "Invalid level")
            c.execute("UPDATE users SET level=? WHERE id=?", (new, u["id"]))
            u = c.execute("SELECT * FROM users WHERE id=?", (u["id"],)).fetchone()
        self.send_json(200, user_payload(u))

    def test_get(self):
        with db() as c:
            u = self.require_user(c)
        if u["level"] < TOTAL_LEVELS:
            raise ApiError(403, "Finish all levels first")
        out = []
        for q in QUESTIONS:
            opts = list(q["o"])
            RNG.shuffle(opts)
            out.append({"id": q["id"], "q": q["q"], "options": opts})
        self.send_json(200, {"questions": out})

    def test_post(self):
        b = self.read_json()
        answers = b.get("answers")
        if not isinstance(answers, list) or len(answers) != len(QUESTIONS):
            raise ApiError(400, "Answer all questions")
        given = {}
        for a in answers:
            if not isinstance(a, dict) or type(a.get("id")) is not int or not isinstance(a.get("answer"), str) \
                    or a["id"] not in QUESTION_BY_ID or a["id"] in given:
                raise ApiError(400, "Invalid answers")
            given[a["id"]] = a["answer"]
        with db() as c:
            u = self.require_user(c)
            if u["level"] < TOTAL_LEVELS:
                raise ApiError(403, "Finish all levels first")
            correct, review = 0, []
            for q in QUESTIONS:
                if hmac.compare_digest(given[q["id"]].encode(), q["o"][0].encode()):
                    correct += 1
                else:
                    review.append({"q": q["q"], "yours": given[q["id"]][:200], "correct": q["o"][0], "why": q["why"]})
            total = len(QUESTIONS)
            percent = round(correct * 100 / total)
            passed = correct * 100 > 80 * total  # strictly more than 80%
            c.execute("UPDATE users SET attempts=attempts+1, best=MAX(best,?) WHERE id=?", (percent, u["id"]))
            if passed and not u["passed"]:
                c.execute(
                    "UPDATE users SET passed=1, score=?, cert_date=? WHERE id=?",
                    (percent, datetime.now(timezone.utc).strftime("%Y-%m-%d"), u["id"]),
                )
            u = c.execute("SELECT * FROM users WHERE id=?", (u["id"],)).fetchone()
        event("test_submitted", user_id=u["id"], percent=percent, passed=passed)
        self.send_json(200, {"correct": correct, "total": total, "percent": percent, "passed": passed,
                             "review": review, **user_payload(u)})

    def certificate(self):
        b = self.read_json()
        name = clean_name(b.get("name", ""))
        if not name:
            raise ApiError(400, "Use 2 to 60 letters (spaces, dots, hyphens and apostrophes are allowed).")
        with db() as c:
            u = self.require_user(c)
            if not u["passed"]:
                raise ApiError(403, "Pass the test first")
            if not u["cert_id"]:
                c.execute("UPDATE users SET cert_name=?, cert_id=? WHERE id=?",
                          (name, "GQ-" + secrets.token_hex(5).upper(), u["id"]))
                event("certificate_issued", user_id=u["id"])
            u = c.execute("SELECT * FROM users WHERE id=?", (u["id"],)).fetchone()
        self.send_json(200, user_payload(u))

    # ---- admin endpoints
    def admin_login(self):
        b = self.read_json()
        email = str(b.get("email", "")).strip().lower()[:254]
        pw, code = str(b.get("password", ""))[:128], str(b.get("code", "")).strip()
        ip = self.client_address[0]
        if is_throttled((f"admin:{email}", 5), (f"ip:{ip}", 30)):
            event("admin_login_throttled", logging.WARNING, ip=ip)
            raise ApiError(429, "Too many attempts. Try again later.")
        with db() as c:
            a = c.execute("SELECT * FROM admins WHERE email=?", (email,)).fetchone()
            pw_ok = check_password(pw, a["salt"] if a else "", a["hash"] if a else "")
            counter = verify_totp(a["totp_secret"], code, a["last_totp_counter"]) if (a and re.fullmatch(r"\d{6}", code)) else None
            if not (pw_ok and counter):
                record_failure(f"admin:{email}", f"ip:{ip}")
                event("admin_login_failed", logging.WARNING, ip=ip)
                raise ApiError(401, "Invalid credentials.")
            c.execute("UPDATE admins SET last_totp_counter=? WHERE id=?", (counter, a["id"]))
            token = create_session(c, "admin", a["id"], ADMIN_SESSION_TTL)
        event("admin_login", admin_id=a["id"])
        self.send_json(200, {"email": a["email"]}, [self.cookie(COOKIE_ADMIN, token, "/api/admin", ADMIN_SESSION_TTL)])

    def admin_logout(self):
        self.read_json()
        tok = self.get_cookie(COOKIE_ADMIN)
        with db() as c:
            if tok:
                c.execute("DELETE FROM sessions WHERE token_hash=?", (token_hash(tok),))
        self.send_json(200, {"ok": True}, [self.cookie(COOKIE_ADMIN, "", "/api/admin", 0)])

    def admin_me(self):
        with db() as c:
            self.send_json(200, {"email": self.require_admin(c)["email"]})

    def admin_stats(self):
        with db() as c:
            self.require_admin(c)
            r = c.execute(
                """SELECT COUNT(*) total,
                          COALESCE(SUM(level>=?),0) finished,
                          COALESCE(SUM(attempts>0),0) tested,
                          COALESCE(SUM(passed),0) passed,
                          COALESCE(SUM(cert_id!=''),0) certs,
                          COALESCE(SUM(created_at>?),0) week,
                          COALESCE(AVG(CASE WHEN attempts>0 THEN best END),0) avg_best
                   FROM users""",
                (TOTAL_LEVELS, int(time.time()) - 7 * 86400),
            ).fetchone()
            dist = {row["level"]: row["n"] for row in c.execute("SELECT level, COUNT(*) n FROM users GROUP BY level")}
        self.send_json(200, {
            "totalUsers": r["total"], "finishedGame": r["finished"], "tookTest": r["tested"],
            "passedTest": r["passed"], "certificates": r["certs"], "signupsLast7Days": r["week"],
            "passRate": round(r["passed"] * 100 / r["tested"]) if r["tested"] else 0,
            "averageBestScore": round(r["avg_best"]),
            "levelDistribution": [dist.get(i, 0) for i in range(TOTAL_LEVELS + 1)],
        })

    def admin_users(self, query):
        q = (query.get("q", [""])[0] or "").strip().lower()[:100]
        with db() as c:
            self.require_admin(c)
            rows = c.execute(
                """SELECT id, email, level, best, attempts, passed, cert_name, cert_id, cert_date, created_at, last_login
                   FROM users WHERE email LIKE ? ESCAPE '\\' OR cert_name LIKE ? ESCAPE '\\'
                   ORDER BY created_at DESC LIMIT 500""",
                (f"%{like_escape(q)}%", f"%{like_escape(q)}%"),
            ).fetchall()
        self.send_json(200, {"users": [dict(r) for r in rows]})

    def admin_user_action(self, user_id, action):
        self.read_json()
        with db() as c:
            admin = self.require_admin(c)
            if not c.execute("SELECT 1 FROM users WHERE id=?", (user_id,)).fetchone():
                raise ApiError(404, "User not found")
            if action == "delete":
                c.execute("DELETE FROM sessions WHERE kind='user' AND subject=?", (user_id,))
                c.execute("DELETE FROM users WHERE id=?", (user_id,))
            elif action == "revoke":
                c.execute("UPDATE users SET passed=0, score=0, cert_name='', cert_id='', cert_date='' WHERE id=?", (user_id,))
            else:  # reset
                c.execute("""UPDATE users SET level=0, best=0, attempts=0, passed=0, score=0,
                             cert_name='', cert_id='', cert_date='' WHERE id=?""", (user_id,))
        event("admin_action", admin_id=admin["id"], action=action, user_id=user_id)
        self.send_json(200, {"ok": True})


# ---------------------------------------------------------------- CLI
def create_admin(email):
    email = email.strip().lower()
    if not re.fullmatch(r"[^@\s]{1,64}@[^@\s]{1,189}", email):
        sys.exit("Invalid email.")
    pw = getpass.getpass("Admin password (min 12 chars): ")
    if len(pw) < 12 or pw != getpass.getpass("Repeat password: "):
        sys.exit("Password must be at least 12 characters and match.")
    secret = base64.b32encode(secrets.token_bytes(20)).decode()
    salt = secrets.token_bytes(16)
    init_db()
    with db() as c:
        try:
            c.execute("INSERT INTO admins (email, salt, hash, totp_secret) VALUES (?,?,?,?)",
                      (email, salt.hex(), hash_password(pw, salt), secret))
        except sqlite3.IntegrityError:
            sys.exit("An admin with that email already exists.")
    print("\nAdmin created. Add this to an authenticator app (Google Authenticator, Authy, 1Password...):")
    print(f"  Secret : {secret}")
    print(f"  URI    : otpauth://totp/GitQuest:{email}?secret={secret}&issuer=GitQuest")
    print("The secret is shown once. Do not share or commit it.")


def main():
    if len(sys.argv) == 3 and sys.argv[1] == "create-admin":
        return create_admin(sys.argv[2])
    if len(sys.argv) != 1:
        sys.exit(__doc__)
    init_db()
    srv = ThreadingHTTPServer((HOST, PORT), Handler)
    event("server_started", host=HOST, port=PORT, dev=DEV)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
