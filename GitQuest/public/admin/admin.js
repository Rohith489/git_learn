"use strict";

(() => {
  const TOTAL_LEVELS = 26;
  const $ = (id) => document.getElementById(id);

  let users = [];
  let timer = null;

  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null) n.textContent = text;
    return n;
  }

  async function api(path, method = "GET", body) {
    const opt = { method, credentials: "same-origin", headers: {} };
    if (body !== undefined) {
      opt.headers["Content-Type"] = "application/json";
      opt.body = JSON.stringify(body);
    }
    const res = await fetch(path, opt);
    let data = {};
    try { data = await res.json(); } catch { /* non-JSON body */ }
    if (!res.ok) {
      const err = new Error(data.error || "Request failed");
      err.status = res.status;
      throw err;
    }
    return data;
  }

  // ---------- views ----------
  function showLogin() {
    clearInterval(timer);
    $("dashView").hidden = true;
    $("loginView").hidden = false;
    $("aEmail").focus();
  }
  function showDash(email) {
    $("loginView").hidden = true;
    $("dashView").hidden = false;
    $("adminEmail").textContent = email;
    refresh();
    clearInterval(timer);
    timer = setInterval(refresh, 30000);
  }
  function handleError(ex) {
    if (ex.status === 401) { showLogin(); return; }
    $("pageError").textContent = ex.message;
  }

  // ---------- login ----------
  $("loginForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    $("loginError").textContent = "";
    try {
      const me = await api("/api/admin/login", "POST", {
        email: $("aEmail").value, password: $("aPassword").value, code: $("aCode").value,
      });
      $("loginForm").reset();
      showDash(me.email);
    } catch (ex) {
      $("loginError").textContent = ex.message;
      $("aCode").value = "";
    }
  });

  $("logoutBtn").addEventListener("click", async () => {
    try { await api("/api/admin/logout", "POST", {}); } catch { /* already signed out */ }
    users = [];
    showLogin();
  });

  // ---------- data ----------
  async function refresh() {
    $("pageError").textContent = "";
    try {
      const [stats, list] = await Promise.all([
        api("/api/admin/stats"),
        api("/api/admin/users?q=" + encodeURIComponent($("search").value.trim())),
      ]);
      renderStats(stats);
      users = list.users;
      renderUsers();
      $("updated").textContent = "Updated " + new Date().toLocaleTimeString();
    } catch (ex) {
      handleError(ex);
    }
  }
  $("refreshBtn").addEventListener("click", refresh);

  let searchTimer = null;
  $("search").addEventListener("input", () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(refresh, 300);
  });

  // ---------- stats ----------
  function renderStats(s) {
    const cards = [
      ["Total players", s.totalUsers],
      ["New in last 7 days", s.signupsLast7Days],
      ["Finished all levels", s.finishedGame],
      ["Took the test", s.tookTest],
      ["Passed (over 80%)", s.passedTest],
      ["Certificates issued", s.certificates],
      ["Pass rate", s.passRate + "%"],
      ["Average best score", s.averageBestScore + "%"],
    ];
    const grid = $("stats");
    grid.replaceChildren();
    cards.forEach(([label, value]) => {
      const c = el("div", "stat");
      c.appendChild(el("div", "num", String(value)));
      c.appendChild(el("div", "lbl", label));
      grid.appendChild(c);
    });

    const f = $("funnel");
    f.replaceChildren();
    const max = Math.max(1, ...s.levelDistribution);
    s.levelDistribution.forEach((n, i) => {
      const col = el("div", "fcol" + (i === TOTAL_LEVELS ? " last" : ""));
      col.title = `${n} player(s) with ${i} level(s) completed`;
      col.appendChild(el("div", "fval", n ? String(n) : ""));
      const bar = el("div", "fbar" + (n ? "" : " zero"));
      bar.style.height = Math.round((n / max) * 130) + "px";
      col.appendChild(bar);
      col.appendChild(el("div", "flbl", String(i)));
      f.appendChild(col);
    });
  }

  // ---------- users table ----------
  const fmtDate = (ts) => (ts ? new Date(ts * 1000).toLocaleDateString() : "-");

  function status(u) {
    if (u.cert_id) return ["Certified", "certified"];
    if (u.passed) return ["Passed, no certificate yet", "passed"];
    if (u.level >= TOTAL_LEVELS) return [u.attempts ? "Test not passed" : "Finished game", "finished"];
    return ["Playing", "playing"];
  }

  function renderUsers() {
    const body = $("usersBody");
    body.replaceChildren();
    $("userCount").textContent = `(${users.length})`;
    $("emptyMsg").hidden = users.length > 0;
    users.forEach((u) => {
      const tr = el("tr");

      tr.appendChild(el("td", "", u.email));

      const prog = el("td");
      prog.appendChild(el("div", "", `${u.level} / ${TOTAL_LEVELS}`));
      const bar = el("div", "mini-bar");
      const fill = el("div");
      fill.style.width = Math.round((u.level / TOTAL_LEVELS) * 100) + "%";
      bar.appendChild(fill);
      prog.appendChild(bar);
      tr.appendChild(prog);

      const test = el("td");
      test.appendChild(el("div", "", u.attempts ? `${u.best}%` : "-"));
      test.appendChild(el("div", "sub", `${u.attempts} attempt(s)`));
      tr.appendChild(test);

      const st = status(u);
      const stTd = el("td");
      stTd.appendChild(el("span", "badge " + st[1], st[0]));
      tr.appendChild(stTd);

      const cert = el("td");
      if (u.cert_id) {
        cert.appendChild(el("div", "", u.cert_name));
        cert.appendChild(el("div", "sub", `${u.cert_id} · ${u.cert_date}`));
      } else cert.textContent = "-";
      tr.appendChild(cert);

      tr.appendChild(el("td", "", fmtDate(u.created_at)));
      tr.appendChild(el("td", "", fmtDate(u.last_login)));

      const acts = el("td");
      const wrap = el("div", "acts");
      const mk = (label, cls, fn) => {
        const b = el("button", cls, label);
        b.type = "button";
        b.addEventListener("click", fn);
        wrap.appendChild(b);
      };
      if (u.passed || u.cert_id) {
        mk("Revoke certificate", "", () => act(u, "revoke", "Revoke certificate",
          `Remove the certificate and pass status for ${u.email}? They must retake the test.`));
      }
      mk("Reset progress", "", () => act(u, "reset", "Reset progress",
        `Reset levels, test results and certificate for ${u.email}?`));
      mk("Delete", "del", () => act(u, "delete", "Delete player",
        `Permanently delete ${u.email} and all their data? This cannot be undone.`));
      acts.appendChild(wrap);
      tr.appendChild(acts);

      body.appendChild(tr);
    });
  }

  // ---------- actions ----------
  function confirmDialog(title, text) {
    return new Promise((resolve) => {
      const dlg = $("confirmDlg");
      $("dlgTitle").textContent = title;
      $("dlgText").textContent = text;
      dlg.addEventListener("close", () => resolve(dlg.returnValue === "ok"), { once: true });
      dlg.returnValue = "cancel";
      dlg.showModal();
    });
  }

  async function act(u, action, title, text) {
    if (!(await confirmDialog(title, text))) return;
    try {
      await api(`/api/admin/users/${u.id}/${action}`, "POST", {});
      await refresh();
    } catch (ex) {
      handleError(ex);
    }
  }

  // ---------- CSV export ----------
  function csvCell(v) {
    let s = String(v ?? "");
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // neutralise spreadsheet formulas
    return '"' + s.replace(/"/g, '""') + '"';
  }
  $("exportBtn").addEventListener("click", () => {
    const head = ["email", "levels_completed", "best_score", "attempts", "passed", "certificate_name", "certificate_id", "certificate_date", "joined", "last_login"];
    const rows = users.map((u) => [
      u.email, u.level, u.best, u.attempts, u.passed ? "yes" : "no", u.cert_name, u.cert_id, u.cert_date,
      u.created_at ? new Date(u.created_at * 1000).toISOString() : "",
      u.last_login ? new Date(u.last_login * 1000).toISOString() : "",
    ]);
    const csv = [head, ...rows].map((r) => r.map(csvCell).join(",")).join("\r\n");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    a.download = "gitquest-players.csv";
    a.click();
    URL.revokeObjectURL(a.href);
  });

  // ---------- init ----------
  api("/api/admin/me").then((me) => showDash(me.email)).catch(showLogin);
})();
