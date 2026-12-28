"use strict";

(() => {
  const TOTAL_LEVELS = LEVELS.length; // 26 (levels 0..25)

  const $ = (id) => document.getElementById(id);

  let user = null;    // { email, progress }
  let current = 0;    // level being played
  let answered = false;
  let questions = []; // current test questions from the server

  const prog = () => user.progress;

  async function api(path, method = "GET", body) {
    const opt = { method, credentials: "same-origin", headers: {} };
    if (body !== undefined) {
      opt.headers["Content-Type"] = "application/json";
      opt.body = JSON.stringify(body);
    }
    const res = await fetch(path, opt);
    let data = {};
    try { data = await res.json(); } catch { /* non-JSON error body */ }
    if (!res.ok) {
      const err = new Error(data.error || "Request failed");
      err.status = res.status;
      throw err;
    }
    return data;
  }

  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  }

  // ---------- Step 1: auth ----------
  let mode = "login";
  const EMAIL_RE = /^[a-z0-9](?:[a-z0-9._+-]{0,62}[a-z0-9])?@gmail\.com$/;

  function setMode(m) {
    mode = m;
    $("tabLogin").classList.toggle("active", m === "login");
    $("tabRegister").classList.toggle("active", m === "register");
    $("confirmWrap").hidden = m === "login";
    $("authSubmit").textContent = m === "login" ? "Log in" : "Create account";
    $("password").autocomplete = m === "login" ? "current-password" : "new-password";
    $("authError").textContent = "";
  }
  $("tabLogin").addEventListener("click", () => setMode("login"));
  $("tabRegister").addEventListener("click", () => setMode("register"));

  $("authForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const err = $("authError");
    const email = $("email").value.trim().toLowerCase();
    const password = $("password").value;
    err.textContent = "";

    if (!EMAIL_RE.test(email)) { err.textContent = "Enter a valid Gmail address (name@gmail.com)."; return; }
    if (mode === "register") {
      if (password.length < 8 || password.length > 128 || !/[A-Za-z]/.test(password) || !/\d/.test(password)) {
        err.textContent = "Password needs 8+ characters with at least one letter and one number."; return;
      }
      if (password !== $("confirm").value) { err.textContent = "Passwords do not match."; return; }
    }
    $("authSubmit").disabled = true;
    try {
      startSession(await api(mode === "register" ? "/api/register" : "/api/login", "POST", { email, password }));
    } catch (ex) {
      err.textContent = ex.message;
    } finally {
      $("authSubmit").disabled = false;
    }
  });

  function startSession(data) {
    user = data;
    $("authForm").reset();
    $("userEmail").textContent = user.email;
    $("topbar").hidden = false;
    current = Math.min(prog().level, TOTAL_LEVELS - 1);
    show("learn"); // Step 2 comes right after login
  }

  $("logoutBtn").addEventListener("click", async () => {
    try { await api("/api/logout", "POST", {}); } catch { /* session already gone */ }
    user = null;
    $("topbar").hidden = true;
    $("userEmail").textContent = "";
    show("auth");
  });

  // ---------- navigation ----------
  const SCREENS = ["auth", "learn", "play", "test", "cert"];
  function updateNavLocks() {
    document.querySelector('nav [data-nav="test"]').disabled = prog().level < TOTAL_LEVELS;
    document.querySelector('nav [data-nav="cert"]').disabled = !prog().passed;
  }
  function show(name) {
    SCREENS.forEach((s) => { $("screen-" + s).hidden = s !== name; });
    document.querySelectorAll("nav button").forEach((b) => b.classList.toggle("active", b.dataset.nav === name));
    if (user) updateNavLocks();
    if (name === "play") renderLevel();
    if (name === "test") renderTestEntry();
    if (name === "cert") renderCert();
    window.scrollTo(0, 0);
  }
  document.querySelectorAll("nav button").forEach((b) => b.addEventListener("click", () => show(b.dataset.nav)));

  // ---------- Step 2: learn ----------
  (function buildLearn() {
    const list = $("learnList");
    LEARN.forEach((g) => {
      const card = el("div", "card learn-group");
      card.appendChild(el("h3", "", g.title));
      g.items.forEach((it) => {
        const row = el("div", "cmd-item");
        row.appendChild(el("code", "", it.cmd));
        row.appendChild(el("span", "", it.desc));
        card.appendChild(row);
      });
      list.appendChild(card);
    });
    FIRST_PUSH_GUIDE.forEach((s) => $("guideList").appendChild(el("li", "", s)));
  })();
  $("startGameBtn").addEventListener("click", () => {
    current = Math.min(prog().level, TOTAL_LEVELS - 1);
    show("play");
  });

  // ---------- Step 3: game (real commands against the Git simulator) ----------
  let sim = null;          // simulated repository for the current level
  let typed = [];          // successful commands typed in this level
  let cmdHistory = [];     // all lines typed (for the up/down arrows)
  let histPos = 0;

  function refreshPlayPanels() {
    drawGraph($("graph"), sim);
    const where = sim.head.branch ? `You are on branch ${sim.head.branch}.` : "HEAD is detached.";
    const names = Object.keys(sim.files).sort();
    $("graphNote").textContent = `${where} Files: ${names.length ? names.join(", ") : "none"}.`;
    $("prompt").textContent = (sim.initialized && sim.head.branch ? sim.head.branch + " " : "") + "$";
  }

  function appendTerm(text) {
    const out = $("termOut");
    out.textContent = (out.textContent + text + "\n").slice(-20000);
    out.scrollTop = out.scrollHeight;
  }

  function loadLevelState() {
    sim = buildLevelState(current);
    typed = [];
    answered = false;
    $("termOut").textContent = "Type real commands below. Type help to see what works in this game.\n";
    $("lvlFeedback").textContent = "";
    $("lvlFeedback").className = "feedback";
    $("nextBtn").hidden = true;
    $("cmdInput").value = "";
    $("cmdInput").disabled = false;
    $("cmdInput").focus();
    refreshPlayPanels();
  }

  function renderLevel() {
    const p = prog();
    const lv = LEVELS[current];
    $("progressFill").style.width = Math.round((p.level / TOTAL_LEVELS) * 100) + "%";
    $("progressText").textContent = `${p.level} of ${TOTAL_LEVELS} levels completed`;

    const grid = $("levelGrid");
    grid.replaceChildren();
    LEVELS.forEach((_, i) => {
      const b = el("button", "", String(i));
      b.type = "button";
      b.setAttribute("aria-label", "Level " + i);
      if (i < p.level) b.classList.add("done");
      if (i === current) b.classList.add("current");
      b.disabled = i > p.level;
      b.addEventListener("click", () => { current = i; renderLevel(); });
      grid.appendChild(b);
    });

    $("lvlTitle").textContent = `Level ${current}: ${lv.title}`;
    $("lvlStory").textContent = lv.story;
    $("lvlTask").textContent = lv.task;
    $("hintBtn").textContent = "Show hint";
    loadLevelState();
  }

  $("hintBtn").addEventListener("click", () => {
    const fb = $("lvlFeedback");
    fb.className = "feedback";
    fb.textContent = "Hint: " + LEVELS[current].hint;
  });

  $("resetBtn").addEventListener("click", loadLevelState);

  $("cmdInput").addEventListener("keydown", (e) => {
    if (e.key === "ArrowUp" && histPos > 0) { histPos -= 1; $("cmdInput").value = cmdHistory[histPos]; e.preventDefault(); }
    else if (e.key === "ArrowDown") {
      histPos = Math.min(histPos + 1, cmdHistory.length);
      $("cmdInput").value = cmdHistory[histPos] || "";
      e.preventDefault();
    }
  });

  $("cmdForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    if (answered) return;
    const line = $("cmdInput").value.trim().replace(/\s+/g, " ");
    if (!line) return;
    $("cmdInput").value = "";
    cmdHistory.push(line);
    histPos = cmdHistory.length;

    const r = GitSim.run(sim, line);
    if (r.clear) $("termOut").textContent = "";
    else appendTerm(`${$("prompt").textContent} ${line}` + (r.out ? `\n${r.out}` : ""));
    if (r.ok) typed.push(line);
    refreshPlayPanels();

    const lv = LEVELS[current];
    if (!lv.goal(sim, typed)) return;

    answered = true;
    const fb = $("lvlFeedback");
    fb.className = "feedback ok";
    fb.textContent = "Level complete! " + lv.why;
    $("cmdInput").disabled = true;
    try {
      if (current + 1 > prog().level) user = await api("/api/progress", "POST", { level: current + 1 });
    } catch (ex) {
      fb.className = "feedback bad";
      fb.textContent = "Level complete, but your progress could not be saved: " + ex.message;
    }
    const p = prog();
    $("progressFill").style.width = Math.round((p.level / TOTAL_LEVELS) * 100) + "%";
    $("progressText").textContent = `${p.level} of ${TOTAL_LEVELS} levels completed`;
    $("nextBtn").hidden = false;
    $("nextBtn").textContent = current === TOTAL_LEVELS - 1 ? "Go to the final test" : "Next level";
    $("nextBtn").focus();
    updateNavLocks();
  });

  $("nextBtn").addEventListener("click", () => {
    if (current === TOTAL_LEVELS - 1) { show("test"); return; }
    current += 1;
    renderLevel();
  });

  // ---------- Steps 4/5: test (graded on the server) ----------
  function renderTestEntry() {
    const unlocked = prog().level >= TOTAL_LEVELS;
    $("testLocked").hidden = unlocked;
    $("testIntro").hidden = !unlocked;
    $("testForm").hidden = true;
    $("testResult").hidden = true;
  }

  async function beginTest() {
    const form = $("testForm");
    try {
      questions = (await api("/api/test")).questions;
    } catch (ex) {
      $("testLocked").hidden = false;
      $("testLocked").textContent = ex.message;
      return;
    }
    form.replaceChildren();
    questions.forEach((t, qi) => {
      const box = el("div", "q");
      box.appendChild(el("p", "", `${qi + 1}. ${t.q}`));
      t.options.forEach((text, oi) => {
        const lab = el("label");
        const inp = document.createElement("input");
        inp.type = "radio"; inp.name = "q" + qi; inp.value = String(oi);
        lab.append(inp, el("span", "", text));
        box.appendChild(lab);
      });
      form.appendChild(box);
    });
    const err = el("p", "error"); err.id = "testError"; err.setAttribute("role", "alert");
    const submit = el("button", "primary", "Submit test"); submit.type = "submit";
    form.append(err, submit);
    $("testIntro").hidden = true;
    $("testResult").hidden = true;
    form.hidden = false;
    window.scrollTo(0, 0);
  }
  $("beginTestBtn").addEventListener("click", beginTest);

  $("testForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const form = $("testForm");
    const answers = [];
    for (let qi = 0; qi < questions.length; qi++) {
      const c = form.querySelector(`input[name="q${qi}"]:checked`);
      if (!c) { $("testError").textContent = "Answer all 25 questions before submitting."; return; }
      answers.push({ id: questions[qi].id, answer: questions[qi].options[Number(c.value)] });
    }
    let r;
    try {
      r = await api("/api/test", "POST", { answers });
    } catch (ex) {
      $("testError").textContent = ex.message;
      return;
    }
    user = { email: r.email, progress: r.progress };

    const res = $("testResult");
    res.replaceChildren();
    res.appendChild(el("div", "score", `${r.correct} / ${r.total} (${r.percent}%)`));
    res.appendChild(el("p", "", r.passed
      ? "Passed! You scored more than 80%. Your certificate is ready."
      : "Not yet. You need more than 80% (at least 21 correct). Review the answers below and try again."));
    const btn = el("button", "primary", r.passed ? "Get my certificate" : "Retake test");
    btn.type = "button";
    btn.addEventListener("click", () => { if (r.passed) show("cert"); else beginTest(); });
    res.appendChild(btn);
    if (r.review.length) {
      res.appendChild(el("h3", "", "Review your mistakes"));
      r.review.forEach((w) => {
        const box = el("div", "q wrong");
        box.appendChild(el("p", "", w.q));
        box.appendChild(el("div", "why", `Your answer: ${w.yours}`));
        box.appendChild(el("div", "why", `Correct answer: ${w.correct}`));
        box.appendChild(el("div", "why", w.why));
        res.appendChild(box);
      });
    }
    form.hidden = true;
    res.hidden = false;
    updateNavLocks();
    window.scrollTo(0, 0);
  });

  // ---------- Step 6: certificate ----------
  function renderCert() {
    const p = prog();
    $("certLocked").hidden = p.passed;
    $("certNameBox").hidden = !p.passed || !!p.certId;
    $("certWrap").hidden = !p.passed || !p.certId;
    if (p.passed && p.certId) {
      $("certPerson").textContent = p.name;
      $("certScore").textContent = `${p.score}%`;
      $("certDate").textContent = p.date;
      $("certId").textContent = p.certId;
    }
  }

  $("nameForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      user = await api("/api/certificate", "POST", { name: $("certName").value });
      $("nameError").textContent = "";
      renderCert();
    } catch (ex) {
      $("nameError").textContent = ex.message;
    }
  });

  $("printBtn").addEventListener("click", () => window.print());
  $("retakeBtn").addEventListener("click", () => show("test"));

  // ---------- init: resume an existing session ----------
  api("/api/me").then(startSession).catch(() => show("auth"));
})();
