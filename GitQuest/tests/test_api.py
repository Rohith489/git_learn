"""End-to-end API tests: python3 tests/test_api.py

Starts a real server on 127.0.0.1:8777 against a throwaway database.
"""
import base64
import http.cookiejar
import json
import os
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TMP = tempfile.mkdtemp(prefix="gq_test_")
os.environ.update(GITQUEST_DB=os.path.join(TMP, "test.db"), GITQUEST_DEV="1", GITQUEST_PORT="8777")
sys.path.insert(0, str(ROOT))
import server as S  # noqa: E402

# create an admin directly (the create-admin CLI needs a TTY for getpass)
S.init_db()
secret = base64.b32encode(b"0123456789abcdefghij").decode()
salt = b"s" * 16
with S.db() as c:
    c.execute("INSERT INTO admins (email,salt,hash,totp_secret) VALUES (?,?,?,?)",
              ("boss@example.com", salt.hex(), S.hash_password("correct horse battery", salt), secret))

proc = subprocess.Popen([sys.executable, str(ROOT / "server.py")], env=os.environ,
                        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
time.sleep(1.5)
BASE = "http://127.0.0.1:8777"


class Client:
    def __init__(self):
        self.jar = http.cookiejar.CookieJar()
        self.op = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(self.jar))

    def call(self, method, path, body=None, headers=None, raw=False):
        h = {"Content-Type": "application/json"} if body is not None else {}
        h.update(headers or {})
        data = json.dumps(body).encode() if body is not None else None
        req = urllib.request.Request(BASE + path, data=data, headers=h, method=method)
        try:
            r = self.op.open(req)
            status = r.status
        except urllib.error.HTTPError as e:
            r, status = e, e.code
        payload = r.read()
        return status, (payload if raw else (json.loads(payload) if payload[:1] in (b"{", b"[") else payload)), r.headers


fails = []


def check(name, cond):
    print(("PASS " if cond else "FAIL ") + name)
    if not cond:
        fails.append(name)


try:
    p, a, anon = Client(), Client(), Client()

    # static + headers
    s, body, h = anon.call("GET", "/", raw=True)
    check("landing page served with CSP + nosniff",
          s == 200 and b"certificate" in body and "script-src 'self'" in h["Content-Security-Policy"]
          and h["X-Content-Type-Options"] == "nosniff")
    check("admin page served", anon.call("GET", "/admin/", raw=True)[0] == 200)
    for bad in ("/server.py", "/../server.py", "/%2e%2e/server.py", "/questions.json", "/gitquest.db"):
        check("not exposed: " + bad, anon.call("GET", bad, raw=True)[0] == 404)

    # register validation
    check("non-gmail rejected", p.call("POST", "/api/register", {"email": "a@yahoo.com", "password": "abcdefg1"})[0] == 400)
    check("weak password rejected", p.call("POST", "/api/register", {"email": "ada@gmail.com", "password": "abcdefgh"})[0] == 400)
    s, d, h = p.call("POST", "/api/register", {"email": "Ada@gmail.com", "password": "abcdefg1"})
    check("register ok, cookie HttpOnly+SameSite",
          s == 201 and "HttpOnly" in h["Set-Cookie"] and "SameSite=Strict" in h["Set-Cookie"] and d["progress"]["level"] == 0)
    check("duplicate register rejected", anon.call("POST", "/api/register", {"email": "ada@gmail.com", "password": "abcdefg1"})[0] == 409)
    check("api needs auth", anon.call("GET", "/api/me")[0] == 401)
    check("CSRF: non-json content-type refused", anon.call("POST", "/api/login", {"email": "x"}, headers={"Content-Type": "text/plain"})[0] == 415)
    check("CSRF: foreign Origin refused", anon.call("POST", "/api/login", {"email": "x"}, headers={"Origin": "http://evil.example"})[0] == 403)

    # progress rules
    check("cannot skip levels", p.call("POST", "/api/progress", {"level": 5})[0] == 400)
    check("test locked before finishing", p.call("GET", "/api/test")[0] == 403)
    for i in range(1, 27):
        s, d, _ = p.call("POST", "/api/progress", {"level": i})
        assert s == 200, (i, s, d)
    check("26 levels recorded", d["progress"]["level"] == 26)
    check("cannot exceed 26", p.call("POST", "/api/progress", {"level": 27})[0] == 400)

    # test: server-graded, answers not leaked
    s, d, _ = p.call("GET", "/api/test")
    qs = d["questions"]
    check("25 questions, no answers leaked",
          len(qs) == 25 and "correct" not in json.dumps(qs) and all(len(q["options"]) == 4 for q in qs))
    correct = {q["id"]: q["o"][0] for q in S.QUESTIONS}

    def submit(n_correct):
        ans = []
        for i, q in enumerate(qs):
            good = correct[q["id"]]
            ans.append({"id": q["id"], "answer": good if i < n_correct else next(o for o in q["options"] if o != good)})
        return p.call("POST", "/api/test", {"answers": ans})

    s, d, _ = submit(20)
    check("20/25 (80%) does NOT pass", s == 200 and d["correct"] == 20 and d["passed"] is False and len(d["review"]) == 5)
    check("cert locked while failing", p.call("POST", "/api/certificate", {"name": "Ada Lovelace"})[0] == 403)
    s, d, _ = submit(21)
    check("21/25 (84%) passes", d["passed"] is True and d["percent"] == 84)
    check("bad name rejected", p.call("POST", "/api/certificate", {"name": "<b>x</b>"})[0] == 400)
    s, d, _ = p.call("POST", "/api/certificate", {"name": "Ada Lovelace"})
    cert_id = d["progress"]["certId"]
    check("certificate issued",
          s == 200 and cert_id.startswith("GQ-") and d["progress"]["name"] == "Ada Lovelace" and d["progress"]["score"] == 84)
    s, d, _ = p.call("POST", "/api/certificate", {"name": "Someone Else"})
    check("certificate name cannot be changed", d["progress"]["name"] == "Ada Lovelace" and d["progress"]["certId"] == cert_id)
    check("tampered answers rejected", p.call("POST", "/api/test", {"answers": [{"id": 999, "answer": "x"}] * 25})[0] == 400)

    # a second player (still playing)
    b = Client()
    b.call("POST", "/api/register", {"email": "bob@gmail.com", "password": "abcdefg1"})
    b.call("POST", "/api/progress", {"level": 1})

    # admin
    check("admin API closed to anon", anon.call("GET", "/api/admin/stats")[0] == 401)
    check("player cookie is not an admin session", p.call("GET", "/api/admin/stats")[0] == 401)
    now = int(time.time()) // 30
    check("admin login: wrong code refused",
          a.call("POST", "/api/admin/login", {"email": "boss@example.com", "password": "correct horse battery", "code": "000000"})[0] == 401)
    check("admin login: wrong password refused",
          a.call("POST", "/api/admin/login", {"email": "boss@example.com", "password": "nope nope nope!", "code": S.totp_code(secret, now)})[0] == 401)
    code = S.totp_code(secret, now)
    s, d, h = a.call("POST", "/api/admin/login", {"email": "boss@example.com", "password": "correct horse battery", "code": code})
    check("admin login ok (password + TOTP)", s == 200 and "Path=/api/admin" in h["Set-Cookie"])
    a2 = Client()
    check("TOTP code cannot be replayed",
          a2.call("POST", "/api/admin/login", {"email": "boss@example.com", "password": "correct horse battery", "code": code})[0] == 401)

    s, st, _ = a.call("GET", "/api/admin/stats")
    check("stats correct",
          s == 200 and st["totalUsers"] == 2 and st["finishedGame"] == 1 and st["passedTest"] == 1 and st["certificates"] == 1
          and st["tookTest"] == 1 and st["passRate"] == 100 and st["levelDistribution"][1] == 1 and st["levelDistribution"][26] == 1)
    s, ul, _ = a.call("GET", "/api/admin/users")
    check("user list hides credentials", len(ul["users"]) == 2 and "hash" not in json.dumps(ul) and "salt" not in json.dumps(ul))
    check("search by email", [u["email"] for u in a.call("GET", "/api/admin/users?q=bob")[1]["users"]] == ["bob@gmail.com"])
    check("search by cert name", [u["email"] for u in a.call("GET", "/api/admin/users?q=lovelace")[1]["users"]] == ["ada@gmail.com"])
    check("search treats % literally", a.call("GET", "/api/admin/users?q=%25")[1]["users"] == [])
    ada = next(u for u in ul["users"] if u["email"] == "ada@gmail.com")
    bob = next(u for u in ul["users"] if u["email"] == "bob@gmail.com")

    check("admin CSRF: foreign Origin refused",
          a.call("POST", f"/api/admin/users/{ada['id']}/revoke", {}, headers={"Origin": "http://evil.example"})[0] == 403)
    check("revoke certificate", a.call("POST", f"/api/admin/users/{ada['id']}/revoke", {})[0] == 200)
    s, me, _ = p.call("GET", "/api/me")
    check("player sees revoked cert", me["progress"]["passed"] is False and me["progress"]["certId"] == "" and me["progress"]["level"] == 26)
    check("reset progress", a.call("POST", f"/api/admin/users/{ada['id']}/reset", {})[0] == 200 and p.call("GET", "/api/me")[1]["progress"]["level"] == 0)
    check("delete player", a.call("POST", f"/api/admin/users/{bob['id']}/delete", {})[0] == 200)
    check("deleted player's session dies", b.call("GET", "/api/me")[0] == 401)
    check("unknown user -> 404", a.call("POST", "/api/admin/users/99999/delete", {})[0] == 404)
    check("admin logout kills session", a.call("POST", "/api/admin/logout", {})[0] == 200 and a.call("GET", "/api/admin/stats")[0] == 401)

    # throttling last (it locks ada's account for 15 minutes)
    t = Client()
    codes = [t.call("POST", "/api/login", {"email": "ada@gmail.com", "password": "wrong-pass1"})[0] for _ in range(6)]
    check("login throttled after 5 failures", codes[:5] == [401] * 5 and codes[5] == 429)
    check("correct login also blocked while throttled",
          t.call("POST", "/api/login", {"email": "ada@gmail.com", "password": "abcdefg1"})[0] == 429)
finally:
    proc.terminate()

print("\nFAILED:" if fails else "\nALL PASSED", fails if fails else "")
sys.exit(1 if fails else 0)
