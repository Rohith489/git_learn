"use strict";

// GitSim: a small, original, in-browser simulation of Git for the GitQuest levels.
// State is plain JSON. No eval, no network. Supports the commands taught in the game.
const GitSim = (() => {
  const NAME_RE = /^[A-Za-z0-9._\/-]{1,60}$/;
  const BAD = new Set(["__proto__", "constructor", "prototype"]);
  const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
  const copy = (o) => Object.assign({}, o);
  const ok = (out, extra) => Object.assign({ ok: true, out }, extra);
  const fail = (out) => ({ ok: false, out });

  function validName(n) {
    if (typeof n !== "string" || !NAME_RE.test(n) || n.startsWith("-") || n.includes("..")) return false;
    const parts = n.split("/");
    return !parts.some((p) => p === "" || BAD.has(p)) && parts[0] !== ".git";
  }

  function create() {
    return {
      initialized: false, cwd: "project", config: {}, files: {}, index: {}, commits: {},
      branches: {}, head: { branch: "main" }, upstream: {}, seq: 0,
      remotes: {}, remoteHeads: {}, remoteRefs: {}, tags: {}, stash: [],
    };
  }
  const copyState = (s) => JSON.parse(JSON.stringify(s));

  // ---------- object helpers ----------
  function hex7(str) {
    let h = 2166136261;
    for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
    return (h >>> 0).toString(16).padStart(8, "0").slice(0, 7);
  }
  const fullId = (id) => (id + [..."abcde"].map((c) => hex7(id + c)).join("")).slice(0, 40);
  const headId = (s) => (s.head.branch ? (has(s.branches, s.head.branch) ? s.branches[s.head.branch] : null) : s.head.id);
  const commitOf = (s, id) => (id && has(s.commits, id) ? s.commits[id] : null);
  const treeOf = (s, id) => { const c = commitOf(s, id); return c ? c.tree : {}; };
  const headTree = (s) => treeOf(s, headId(s));

  function ancestors(s, id) {
    const seen = new Set();
    const stack = id ? [id] : [];
    while (stack.length) {
      const x = stack.pop();
      if (seen.has(x)) continue;
      seen.add(x);
      s.commits[x].parents.forEach((p) => stack.push(p));
    }
    return seen;
  }
  const isAncestor = (s, a, b) => !!a && !!b && ancestors(s, b).has(a);

  function mergeBase(s, a, b) {
    const A = ancestors(s, a), B = ancestors(s, b);
    let best = null;
    for (const id of A) if (B.has(id) && (!best || s.commits[id].seq > s.commits[best].seq)) best = id;
    return best;
  }

  const author = (s) => `${s.config["user.name"] || "Ada Lovelace"} <${s.config["user.email"] || "ada@gmail.com"}>`;

  function newCommit(s, msg, parents, tree) {
    s.seq += 1;
    const id = hex7(JSON.stringify([parents, msg, tree, s.seq]));
    s.commits[id] = { id, msg, parents, tree: copy(tree), seq: s.seq, author: author(s) };
    return id;
  }
  function advanceHead(s, id) {
    if (s.head.branch) s.branches[s.head.branch] = id; else s.head = { id };
  }

  function resolveRef(s, ref) {
    const m = /^([^~^]+)(?:~(\d{1,3})|(\^))?$/.exec(ref);
    if (!m) return null;
    const base = m[1];
    let id = null;
    if (base === "HEAD") id = headId(s);
    else if (has(s.branches, base)) id = s.branches[base];
    else if (has(s.remoteRefs, base)) id = s.remoteRefs[base];
    else if (has(s.tags, base)) id = s.tags[base];
    else if (/^[0-9a-f]{4,40}$/.test(base)) {
      const hit = Object.keys(s.commits).find((c) => fullId(c).startsWith(base));
      id = hit || null;
    }
    if (!id) return null;
    let steps = m[3] ? 1 : m[2] ? Number(m[2]) : 0;
    while (steps-- > 0) {
      const p = s.commits[id].parents[0];
      if (!p) return null;
      id = p;
    }
    return id;
  }

  // ---------- tree helpers ----------
  function diffTrees(a, b) {
    const added = [], modified = [], deleted = [];
    Object.keys(b).forEach((f) => { if (!has(a, f)) added.push(f); else if (a[f] !== b[f]) modified.push(f); });
    Object.keys(a).forEach((f) => { if (!has(b, f)) deleted.push(f); });
    return { added: added.sort(), modified: modified.sort(), deleted: deleted.sort() };
  }

  function lineDiff(oldText, newText) {
    const a = oldText === "" ? [] : oldText.split("\n");
    const b = newText === "" ? [] : newText.split("\n");
    const dp = Array.from({ length: a.length + 1 }, () => new Array(b.length + 1).fill(0));
    for (let i = a.length - 1; i >= 0; i--)
      for (let j = b.length - 1; j >= 0; j--)
        dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    const out = [];
    let i = 0, j = 0;
    while (i < a.length && j < b.length) {
      if (a[i] === b[j]) { out.push("  " + a[i]); i++; j++; }
      else if (dp[i + 1][j] >= dp[i][j + 1]) out.push("- " + a[i++]);
      else out.push("+ " + b[j++]);
    }
    while (i < a.length) out.push("- " + a[i++]);
    while (j < b.length) out.push("+ " + b[j++]);
    return out;
  }

  function fileDiff(f, oldC, newC) {
    const lines = [`diff --git a/${f} b/${f}`];
    if (oldC === undefined) lines.push("new file mode 100644");
    if (newC === undefined) lines.push("deleted file mode 100644");
    lines.push(oldC === undefined ? "--- /dev/null" : `--- a/${f}`, newC === undefined ? "+++ /dev/null" : `+++ b/${f}`, "@@");
    return lines.concat(lineDiff(oldC || "", newC || "")).join("\n");
  }

  // Moves index and working files from the current HEAD tree to newTree (checkout/merge/etc.).
  // Returns an error string if local changes would be lost, otherwise null.
  function moveTo(s, newTree) {
    const old = headTree(s);
    const names = new Set([...Object.keys(old), ...Object.keys(newTree)]);
    const dirty = [], untracked = [], changed = [];
    names.forEach((f) => {
      if (old[f] === newTree[f]) return;
      changed.push(f);
      const tracked = has(old, f) || has(s.index, f);
      if (tracked) {
        const modified = s.index[f] !== old[f] || s.files[f] !== old[f];
        const alreadyThere = s.index[f] === newTree[f] && s.files[f] === newTree[f];
        if (modified && !alreadyThere) dirty.push(f);
      } else if (has(s.files, f) && s.files[f] !== newTree[f]) untracked.push(f);
    });
    if (dirty.length) return `error: Your local changes to the following files would be overwritten:\n\t${dirty.sort().join("\n\t")}\nPlease commit your changes or stash them first.`;
    if (untracked.length) return `error: The following untracked working tree files would be overwritten:\n\t${untracked.sort().join("\n\t")}\nPlease move or remove them first.`;
    changed.forEach((f) => {
      if (has(newTree, f)) { s.index[f] = newTree[f]; s.files[f] = newTree[f]; }
      else { delete s.index[f]; delete s.files[f]; }
    });
    return null;
  }

  // Applies the change "parentTree -> commitTree" on top of baseTree. Returns null on conflict.
  function applyChange(parentTree, commitTree, baseTree) {
    const out = copy(baseTree);
    const names = new Set([...Object.keys(parentTree), ...Object.keys(commitTree)]);
    for (const f of names) {
      if (parentTree[f] === commitTree[f]) continue;
      if (baseTree[f] !== parentTree[f] && baseTree[f] !== commitTree[f]) return null;
      if (has(commitTree, f)) out[f] = commitTree[f]; else delete out[f];
    }
    return out;
  }

  function mergeTrees(base, ours, theirs) {
    const out = {};
    const names = new Set([...Object.keys(base), ...Object.keys(ours), ...Object.keys(theirs)]);
    const conflicts = [];
    names.forEach((f) => {
      const b = base[f], o = ours[f], t = theirs[f];
      let v;
      if (o === t) v = o; else if (o === b) v = t; else if (t === b) v = o; else { conflicts.push(f); return; }
      if (v !== undefined) out[f] = v;
    });
    return { tree: out, conflicts: conflicts.sort() };
  }

  // ---------- presentation ----------
  function decorations(s, id) {
    const parts = [];
    const hid = headId(s);
    if (hid === id) parts.push(s.head.branch ? `HEAD -> ${s.head.branch}` : "HEAD");
    Object.keys(s.branches).sort().forEach((b) => { if (s.branches[b] === id && b !== s.head.branch) parts.push(b); });
    Object.keys(s.remoteRefs).sort().forEach((r) => { if (s.remoteRefs[r] === id) parts.push(r); });
    Object.keys(s.tags).sort().forEach((t) => { if (s.tags[t] === id) parts.push("tag: " + t); });
    return parts.length ? ` (${parts.join(", ")})` : "";
  }

  function changeSummary(a, b) {
    const d = diffTrees(a, b);
    const n = d.added.length + d.modified.length + d.deleted.length;
    const lines = [` ${n} file${n === 1 ? "" : "s"} changed`];
    d.added.forEach((f) => lines.push(` create mode 100644 ${f}`));
    d.deleted.forEach((f) => lines.push(` delete mode 100644 ${f}`));
    return lines.join("\n");
  }

  function statusText(s) {
    const L = [];
    const hid = headId(s);
    L.push(s.head.branch ? `On branch ${s.head.branch}` : `HEAD detached at ${hid}`);
    if (!hid) L.push("", "No commits yet");
    else if (s.head.branch && has(s.upstream, s.head.branch) && has(s.remoteRefs, s.upstream[s.head.branch])) {
      const up = s.upstream[s.head.branch], rid = s.remoteRefs[up];
      const mine = ancestors(s, hid), theirs = ancestors(s, rid);
      const ahead = [...mine].filter((x) => !theirs.has(x)).length;
      const behind = [...theirs].filter((x) => !mine.has(x)).length;
      if (!ahead && !behind) L.push(`Your branch is up to date with '${up}'.`);
      else if (ahead && !behind) L.push(`Your branch is ahead of '${up}' by ${ahead} commit${ahead > 1 ? "s" : ""}.`);
      else if (!ahead) L.push(`Your branch is behind '${up}' by ${behind} commit${behind > 1 ? "s" : ""}, and can be fast-forwarded.`);
      else L.push(`Your branch and '${up}' have diverged.`);
    }
    const staged = diffTrees(headTree(s), s.index);
    const stagedRows = [
      ...staged.added.map((f) => [f, "new file:   "]), ...staged.modified.map((f) => [f, "modified:   "]),
      ...staged.deleted.map((f) => [f, "deleted:    "]),
    ].sort((x, y) => (x[0] < y[0] ? -1 : 1));
    const unstaged = Object.keys(s.index).sort().map((f) => (!has(s.files, f) ? [f, "deleted:    "] : s.files[f] !== s.index[f] ? [f, "modified:   "] : null)).filter(Boolean);
    const untracked = Object.keys(s.files).filter((f) => !has(s.index, f)).sort();
    if (stagedRows.length) {
      L.push("", "Changes to be committed:", '  (use "git restore --staged <file>..." to unstage)');
      stagedRows.forEach(([f, k]) => L.push(`        ${k}${f}`));
    }
    if (unstaged.length) {
      L.push("", "Changes not staged for commit:", '  (use "git add <file>..." to update what will be committed)',
        '  (use "git restore <file>..." to discard changes in working directory)');
      unstaged.forEach(([f, k]) => L.push(`        ${k}${f}`));
    }
    if (untracked.length) {
      L.push("", "Untracked files:", '  (use "git add <file>..." to include in what will be committed)');
      untracked.forEach((f) => L.push(`        ${f}`));
    }
    if (!stagedRows.length && !unstaged.length) {
      L.push("", untracked.length ? 'nothing added to commit but untracked files present (use "git add" to track)'
        : hid ? "nothing to commit, working tree clean" : "nothing to commit (create/copy files and use \"git add\" to track)");
    }
    return L.join("\n");
  }

  function fakeDate(seq) {
    return new Date(Date.UTC(2026, 0, 1, 9, 0, 0) + seq * 3600 * 1000).toUTCString().replace("GMT", "+0000");
  }

  // ---------- shell ----------
  function tokenize(line) {
    const out = [];
    let cur = "", inTok = false, q = null;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (q) { if (ch === q) q = null; else cur += ch; continue; }
      if (ch === '"' || ch === "'") { q = ch; inTok = true; continue; }
      if (/\s/.test(ch)) { if (inTok) { out.push({ v: cur, op: false }); cur = ""; inTok = false; } continue; }
      if (ch === ">") {
        if (inTok) { out.push({ v: cur, op: false }); cur = ""; inTok = false; }
        if (line[i + 1] === ">") { out.push({ v: ">>", op: true }); i++; } else out.push({ v: ">", op: true });
        continue;
      }
      cur += ch; inTok = true;
    }
    if (q) return null;
    if (inTok) out.push({ v: cur, op: false });
    return out;
  }

  const HELP = [
    "Shell:  echo \"text\" > file   echo \"text\" >> file   touch file   ls   cat file   rm file   clear",
    "Git:    --version  config  init  status  add  commit  log  diff  restore  reset  branch",
    "        switch  checkout  merge  remote  push  pull  fetch  clone  stash  revert  rebase",
    "        cherry-pick  tag",
  ].join("\n");

  function shell(s, cmd, args, redirect) {
    switch (cmd) {
      case "echo": {
        const text = args.join(" ");
        if (!redirect) return ok(text);
        if (!validName(redirect.file)) return fail(`bash: invalid file name: ${redirect.file}`);
        const old = has(s.files, redirect.file) ? s.files[redirect.file] : "";
        s.files[redirect.file] = redirect.mode === ">>" && has(s.files, redirect.file) ? (old ? old + "\n" : "") + text : text;
        return ok("");
      }
      case "touch":
        if (!args.length) return fail("usage: touch file ...");
        for (const f of args) if (!validName(f)) return fail(`touch: invalid file name: ${f}`);
        args.forEach((f) => { if (!has(s.files, f)) s.files[f] = ""; });
        return ok("");
      case "ls": return ok(Object.keys(s.files).sort().join("\n"));
      case "pwd": return ok(`/${s.cwd}`);
      case "cat":
        if (!args.length) return fail("usage: cat file");
        if (!has(s.files, args[0])) return fail(`cat: ${args[0]}: No such file or directory`);
        return ok(s.files[args[0]]);
      case "rm":
        if (!args.length) return fail("usage: rm file ...");
        for (const f of args) if (!has(s.files, f)) return fail(`rm: ${f}: No such file or directory`);
        args.forEach((f) => { delete s.files[f]; });
        return ok("");
      case "clear": return ok("", { clear: true });
      case "help": return ok(HELP);
      default: return fail(`${cmd}: command not found. Type help to see what works here.`);
    }
  }

  function run(s, rawLine) {
    const line = String(rawLine).slice(0, 300).trim();
    const toks = tokenize(line);
    if (toks === null) return fail("Unterminated quote.");
    if (!toks.length) return ok("");
    let redirect = null;
    const words = [];
    for (let i = 0; i < toks.length; i++) {
      const t = toks[i];
      if (t.op) {
        const target = toks[i + 1];
        if (!target || target.op) return fail("syntax error near unexpected token");
        redirect = { mode: t.v, file: target.v };
        i++;
      } else words.push(t.v);
    }
    if (!words.length) return fail("syntax error near unexpected token");
    if (words[0] === "git") {
      if (redirect) return fail("Redirecting git output is not supported here.");
      return git(s, words.slice(1));
    }
    return shell(s, words[0], words.slice(1), redirect);
  }

  // ---------- git ----------
  const NOT_REPO = "fatal: not a git repository (or any of the parent directories): .git";

  function git(s, args) {
    const sub = args[0];
    const rest = args.slice(1);
    if (sub === undefined) return ok("usage: git <command> [<args>]\nType help for the commands used in this game.");
    if (sub === "--version" || sub === "version") return ok("git version 2.47.0");
    if (sub === "help" || sub === "--help") return ok(HELP);
    if (sub === "config") return gitConfig(s, rest);
    if (sub === "init") return gitInit(s);
    if (sub === "clone") return gitClone(s, rest);
    const table = {
      status: gitStatus, add: gitAdd, commit: gitCommit, log: gitLog, diff: gitDiff, restore: gitRestore,
      reset: gitReset, branch: gitBranch, switch: gitSwitch, checkout: gitCheckout, merge: gitMerge,
      remote: gitRemote, push: gitPush, pull: gitPull, fetch: gitFetch, stash: gitStash, revert: gitRevert,
      rebase: gitRebase, "cherry-pick": gitCherryPick, tag: gitTag,
    };
    if (!has(table, sub)) return fail(`git: '${sub}' is not a git command in this game. Type help.`);
    if (!s.initialized) return fail(NOT_REPO);
    return table[sub](s, rest);
  }

  function gitConfig(s, a) {
    const rest = a.filter((x) => x !== "--global" && x !== "--local");
    if (rest.length === 1 && !rest[0].startsWith("-")) return has(s.config, rest[0]) ? ok(s.config[rest[0]]) : { ok: false, out: "" };
    if (rest.length >= 2 && /^[a-z][a-z0-9]*\.[a-z0-9.]+$/i.test(rest[0]) && !rest[0].startsWith("-")) {
      const key = rest[0].toLowerCase();
      if (BAD.has(key)) return fail("error: invalid key");
      s.config[key] = rest.slice(1).join(" ").slice(0, 100);
      return ok("");
    }
    return fail('usage: git config --global user.name "Your Name"');
  }

  function gitInit(s) {
    if (s.initialized) return ok(`Reinitialized existing Git repository in /${s.cwd}/.git/`);
    s.initialized = true;
    s.head = { branch: "main" };
    return ok(`Initialized empty Git repository in /${s.cwd}/.git/`);
  }

  function gitClone(s, a) {
    const url = a[0];
    if (!url || !/^(https:\/\/|git@|ssh:\/\/)[\w@.:\/-]{3,200}$/.test(url)) return fail("fatal: You must specify a repository URL (https://... or git@...)");
    let name = a[1] || url.replace(/\/+$/, "").split("/").pop().split(":").pop().replace(/\.git$/, "");
    if (!validName(name) || name.includes("/")) name = "repo";
    const config = s.config;
    Object.assign(s, create());
    s.config = config;
    s.initialized = true;
    s.cwd = name;
    s.remotes.origin = url;
    const t1 = { "README.md": `# ${name}` };
    const c1 = newCommit(s, "Initial commit", [], t1);
    const t2 = Object.assign(copy(t1), { "app.js": "console.log('hello');" });
    const c2 = newCommit(s, "Add app.js", [c1], t2);
    s.branches.main = c2;
    s.head = { branch: "main" };
    s.index = copy(t2);
    s.files = copy(t2);
    s.remoteHeads.origin = { main: c2 };
    s.remoteRefs["origin/main"] = c2;
    s.upstream.main = "origin/main";
    return ok(`Cloning into '${name}'...\nremote: Enumerating objects: 6, done.\nReceiving objects: 100% (6/6), done.`);
  }

  function gitStatus(s) { return ok(statusText(s)); }

  function gitAdd(s, a) {
    if (!a.length) return fail("Nothing specified, nothing added.");
    for (const p of a) {
      if (p === "." || p === "-A" || p === "--all") {
        Object.keys(s.files).forEach((f) => { s.index[f] = s.files[f]; });
        Object.keys(s.index).forEach((f) => { if (!has(s.files, f)) delete s.index[f]; });
      } else if (p.startsWith("-")) return fail(`error: unknown option '${p}'`);
      else if (has(s.files, p)) s.index[p] = s.files[p];
      else if (has(s.index, p)) delete s.index[p];
      else return fail(`fatal: pathspec '${p}' did not match any files`);
    }
    return ok("");
  }

  function gitCommit(s, a) {
    let msg = null, all = false, amend = false;
    for (let i = 0; i < a.length; i++) {
      const x = a[i];
      if (x === "-m" || x === "-am" || x === "-ma") { msg = a[++i]; if (x !== "-m") all = true; }
      else if (x === "-a") all = true;
      else if (x === "--amend") amend = true;
      else if (x === "--no-edit") continue;
      else return fail(`error: unknown option '${x}'`);
    }
    if (all) {
      Object.keys(s.index).forEach((f) => { if (has(s.files, f)) s.index[f] = s.files[f]; else delete s.index[f]; });
    }
    const hid = headId(s);
    if (amend && !hid) return fail("fatal: You have nothing to amend.");
    const base = amend ? commitOf(s, hid) : null;
    if (msg === null && !amend) return fail("Aborting commit due to empty commit message. Use: git commit -m \"message\"");
    if (msg !== null && (!msg.trim() || msg.length > 200)) return fail("Aborting commit: the message must be 1 to 200 characters.");
    const parentTree = amend ? treeOf(s, base.parents[0]) : headTree(s);
    const d = diffTrees(headTree(s), s.index);
    if (!amend && !d.added.length && !d.modified.length && !d.deleted.length) {
      return { ok: false, out: statusText(s) };
    }
    const text = msg !== null ? msg : base.msg;
    const parents = amend ? base.parents : hid ? [hid] : [];
    const id = newCommit(s, text, parents, s.index);
    advanceHead(s, id);
    const label = s.head.branch || "detached HEAD";
    return ok(`[${label}${parents.length ? "" : " (root-commit)"} ${id}] ${text}\n${changeSummary(parentTree, s.index)}`);
  }

  function gitLog(s, a) {
    const oneline = a.includes("--oneline");
    if (a.some((x) => x !== "--oneline")) return fail("This game supports: git log and git log --oneline");
    const hid = headId(s);
    if (!hid) return fail(`fatal: your current branch '${s.head.branch}' does not have any commits yet`);
    const list = [...ancestors(s, hid)].map((id) => s.commits[id]).sort((x, y) => y.seq - x.seq);
    if (oneline) return ok(list.map((c) => `${c.id}${decorations(s, c.id)} ${c.msg}`).join("\n"));
    return ok(list.map((c) => `commit ${fullId(c.id)}${decorations(s, c.id)}\nAuthor: ${c.author}\nDate:   ${fakeDate(c.seq)}\n\n    ${c.msg}\n`).join("\n").trimEnd());
  }

  function gitDiff(s, a) {
    const staged = a.includes("--staged") || a.includes("--cached");
    if (a.some((x) => !["--staged", "--cached"].includes(x))) return fail("This game supports: git diff and git diff --staged");
    const out = [];
    if (staged) {
      const h = headTree(s);
      const d = diffTrees(h, s.index);
      [...d.added, ...d.modified, ...d.deleted].sort().forEach((f) => out.push(fileDiff(f, h[f], s.index[f])));
    } else {
      Object.keys(s.index).sort().forEach((f) => {
        if (s.files[f] !== s.index[f]) out.push(fileDiff(f, s.index[f], s.files[f]));
      });
    }
    return ok(out.join("\n"));
  }

  function unstage(s, f) {
    const h = headTree(s);
    if (has(h, f)) s.index[f] = h[f]; else delete s.index[f];
  }

  function gitRestore(s, a) {
    const staged = a.includes("--staged");
    const paths = a.filter((x) => x !== "--staged");
    if (!paths.length) return fail("fatal: you must specify path(s) to restore");
    if (paths.some((p) => p.startsWith("-"))) return fail("This game supports: git restore <file> and git restore --staged <file>");
    const targets = paths.includes(".") ? Object.keys(Object.assign({}, s.files, s.index)) : paths;
    for (const f of targets) {
      if (staged) {
        if (!has(s.index, f) && !has(headTree(s), f)) return fail(`error: pathspec '${f}' did not match any file(s) known to git`);
        unstage(s, f);
      } else {
        if (!has(s.index, f)) return fail(`error: pathspec '${f}' did not match any file(s) known to git`);
        s.files[f] = s.index[f];
      }
    }
    return ok("");
  }

  function gitReset(s, a) {
    const paths = a.filter((x) => x !== "HEAD");
    if (!paths.length || paths.some((p) => p.startsWith("-"))) return fail("This game supports: git reset [HEAD] <file> (to unstage a file)");
    for (const f of paths) {
      if (!has(s.index, f) && !has(headTree(s), f)) return fail(`error: pathspec '${f}' did not match any file(s) known to git`);
      unstage(s, f);
    }
    return ok("Unstaged changes after reset:");
  }

  function gitBranch(s, a) {
    const hid = headId(s);
    const flags = a.filter((x) => x.startsWith("-"));
    const names = a.filter((x) => !x.startsWith("-"));
    if (!a.length || (flags.every((f) => f === "--list" || f === "-a" || f === "-l") && !names.length)) {
      const rows = Object.keys(s.branches).sort().map((b) => `${b === s.head.branch ? "* " : "  "}${b}`);
      if (!s.head.branch) rows.unshift(`* (HEAD detached at ${hid})`);
      if (s.head.branch && !has(s.branches, s.head.branch)) rows.unshift(`* ${s.head.branch}`);
      if (flags.includes("-a")) Object.keys(s.remoteRefs).sort().forEach((r) => rows.push(`  remotes/${r}`));
      return ok(rows.join("\n"));
    }
    if (flags.length === 1 && (flags[0] === "-d" || flags[0] === "-D" || flags[0] === "--delete") && names.length === 1) {
      const b = names[0];
      if (!has(s.branches, b)) return fail(`error: branch '${b}' not found.`);
      if (b === s.head.branch) return fail(`error: cannot delete branch '${b}' used by worktree`);
      if (flags[0] !== "-D" && !isAncestor(s, s.branches[b], hid)) {
        return fail(`error: the branch '${b}' is not fully merged.\nIf you are sure you want to delete it, run 'git branch -D ${b}'.`);
      }
      const old = s.branches[b];
      delete s.branches[b];
      delete s.upstream[b];
      return ok(`Deleted branch ${b} (was ${old}).`);
    }
    if (flags.length === 1 && (flags[0] === "-M" || flags[0] === "-m") && names.length === 1) {
      const nn = names[0];
      if (!validName(nn) || nn.includes("/")) return fail(`fatal: '${nn}' is not a valid branch name`);
      const cur = s.head.branch;
      if (!cur) return fail("fatal: cannot rename a detached HEAD");
      if (nn !== cur) {
        if (has(s.branches, cur)) { s.branches[nn] = s.branches[cur]; delete s.branches[cur]; }
        if (has(s.upstream, cur)) { s.upstream[nn] = s.upstream[cur]; delete s.upstream[cur]; }
        s.head = { branch: nn };
      }
      return ok("");
    }
    if (!flags.length && names.length >= 1 && names.length <= 2) {
      const nn = names[0];
      if (!validName(nn) || nn.includes("/")) return fail(`fatal: '${nn}' is not a valid branch name`);
      if (has(s.branches, nn)) return fail(`fatal: a branch named '${nn}' already exists`);
      const start = names[1] ? resolveRef(s, names[1]) : hid;
      if (!start) return fail(`fatal: not a valid object name: '${names[1] || s.head.branch}'`);
      s.branches[nn] = start;
      return ok("");
    }
    return fail("This game supports: git branch, git branch <name>, git branch -d <name>, git branch -M <name>");
  }

  function switchBranch(s, name) {
    const err = moveTo(s, treeOf(s, s.branches[name]));
    if (err) return fail(err);
    s.head = { branch: name };
    return ok(`Switched to branch '${name}'`);
  }

  function createAndSwitch(s, name, start) {
    if (!validName(name) || name.includes("/")) return fail(`fatal: '${name}' is not a valid branch name`);
    if (has(s.branches, name)) return fail(`fatal: a branch named '${name}' already exists`);
    const hid = headId(s);
    if (!hid && !start) { s.head = { branch: name }; return ok(`Switched to a new branch '${name}'`); }
    const id = start ? resolveRef(s, start) : hid;
    if (!id) return fail(`fatal: invalid reference: ${start}`);
    const err = moveTo(s, treeOf(s, id));
    if (err) return fail(err);
    s.branches[name] = id;
    s.head = { branch: name };
    return ok(`Switched to a new branch '${name}'`);
  }

  function gitSwitch(s, a) {
    if (a[0] === "-c" || a[0] === "--create") {
      if (!a[1] || a.length > 3) return fail("fatal: missing branch name");
      return createAndSwitch(s, a[1], a[2]);
    }
    if (a.length !== 1 || a[0].startsWith("-")) return fail("This game supports: git switch <branch> and git switch -c <branch>");
    if (!has(s.branches, a[0])) return fail(`fatal: invalid reference: ${a[0]}`);
    if (s.head.branch === a[0]) return ok(`Already on '${a[0]}'`);
    return switchBranch(s, a[0]);
  }

  function gitCheckout(s, a) {
    if (a[0] === "-b") {
      if (!a[1] || a.length > 3) return fail("fatal: missing branch name");
      return createAndSwitch(s, a[1], a[2]);
    }
    if (a[0] === "--") {
      return gitRestore(s, a.slice(1));
    }
    if (a.length !== 1 || a[0].startsWith("-")) return fail("This game supports: git checkout <branch>, git checkout -b <branch>, git checkout -- <file>");
    const t = a[0];
    if (has(s.branches, t)) return s.head.branch === t ? ok(`Already on '${t}'`) : switchBranch(s, t);
    const id = resolveRef(s, t);
    if (id) {
      const err = moveTo(s, treeOf(s, id));
      if (err) return fail(err);
      s.head = { id };
      return ok(`Note: switching to '${t}'.\nYou are in 'detached HEAD' state.\nHEAD is now at ${id} ${s.commits[id].msg}`);
    }
    if (has(s.index, t)) { s.files[t] = s.index[t]; return ok(""); }
    return fail(`error: pathspec '${t}' did not match any file(s) known to git`);
  }

  function integrate(s, targetId, label, noFf) {
    const hid = headId(s);
    if (!hid) return fail("fatal: you do not have an initial commit yet");
    if (ancestors(s, hid).has(targetId)) return ok("Already up to date.");
    if (!noFf && ancestors(s, targetId).has(hid)) {
      const err = moveTo(s, treeOf(s, targetId));
      if (err) return fail(err);
      const before = headTree(s);
      advanceHead(s, targetId);
      return ok(`Updating ${hid}..${targetId}\nFast-forward\n${changeSummary(before, treeOf(s, targetId))}`);
    }
    const base = mergeBase(s, hid, targetId);
    const m = mergeTrees(treeOf(s, base), headTree(s), treeOf(s, targetId));
    if (m.conflicts.length) {
      return fail(m.conflicts.map((f) => `CONFLICT (content): Merge conflict in ${f}`).join("\n") +
        "\nAutomatic merge failed. (In this game the merge is cancelled and nothing changes.)");
    }
    const err = moveTo(s, m.tree);
    if (err) return fail(err);
    const before = treeOf(s, hid);
    const id = newCommit(s, label, [hid, targetId], m.tree);
    advanceHead(s, id);
    return ok(`Merge made by the 'ort' strategy.\n${changeSummary(before, m.tree)}`);
  }

  function gitMerge(s, a) {
    const noFf = a.includes("--no-ff");
    const names = a.filter((x) => x !== "--no-ff");
    if (names.length !== 1 || names[0].startsWith("-")) return fail("This game supports: git merge <branch> [--no-ff]");
    const id = resolveRef(s, names[0]);
    if (!id) return fail(`merge: ${names[0]} - not something we can merge`);
    const label = has(s.remoteRefs, names[0]) ? `Merge remote-tracking branch '${names[0]}'` : `Merge branch '${names[0]}'`;
    return integrate(s, id, label, noFf);
  }

  function gitRemote(s, a) {
    if (!a.length) return ok(Object.keys(s.remotes).sort().join("\n"));
    if (a[0] === "-v") return ok(Object.keys(s.remotes).sort().map((r) => `${r}\t${s.remotes[r]} (fetch)\n${r}\t${s.remotes[r]} (push)`).join("\n"));
    if (a[0] === "add" && a.length === 3) {
      const [, name, url] = a;
      if (!validName(name) || name.includes("/")) return fail(`fatal: '${name}' is not a valid remote name`);
      if (!/^(https:\/\/|git@|ssh:\/\/)[\w@.:\/-]{3,200}$/.test(url)) return fail("fatal: use a URL like https://github.com/you/repo.git or git@github.com:you/repo.git");
      if (has(s.remotes, name)) return fail(`error: remote ${name} already exists.`);
      s.remotes[name] = url;
      return ok("");
    }
    return fail("This game supports: git remote add <name> <url>, git remote -v");
  }

  function fetchRemote(s, name) {
    const lines = [];
    const heads = has(s.remoteHeads, name) ? s.remoteHeads[name] : {};
    Object.keys(heads).sort().forEach((b) => {
      const ref = `${name}/${b}`;
      const old = s.remoteRefs[ref];
      if (old !== heads[b]) {
        s.remoteRefs[ref] = heads[b];
        lines.push(old ? `   ${old}..${heads[b]}  ${b} -> ${ref}` : ` * [new branch]      ${b} -> ${ref}`);
      }
    });
    return lines;
  }

  function gitFetch(s, a) {
    const name = a[0] || "origin";
    if (!has(s.remotes, name)) return fail(`fatal: '${name}' does not appear to be a git repository`);
    const lines = fetchRemote(s, name);
    return ok(lines.length ? `From ${s.remotes[name]}\n${lines.join("\n")}` : "");
  }

  function gitPush(s, a) {
    const setUp = a.includes("-u") || a.includes("--set-upstream");
    const pos = a.filter((x) => !x.startsWith("-"));
    const cur = s.head.branch;
    if (!cur) return fail("fatal: You are not currently on a branch.");
    let remote, branch;
    if (pos.length === 0) {
      if (!has(s.upstream, cur)) {
        return fail(`fatal: The current branch ${cur} has no upstream branch.\nTo push the current branch and set the remote as upstream, use\n\n    git push --set-upstream origin ${cur}`);
      }
      [remote, branch] = [s.upstream[cur].split("/")[0], cur];
    } else if (pos.length === 2) [remote, branch] = pos;
    else return fail("This game supports: git push, git push -u origin <branch>");
    if (!has(s.remotes, remote)) return fail(`fatal: '${remote}' does not appear to be a git repository`);
    if (!has(s.branches, branch)) return fail(`error: src refspec ${branch} does not match any`);
    const id = s.branches[branch];
    if (!has(s.remoteHeads, remote)) s.remoteHeads[remote] = {};
    const heads = s.remoteHeads[remote];
    const prev = has(heads, branch) ? heads[branch] : null;
    if (prev === id) return ok("Everything up-to-date");
    if (prev && !ancestors(s, id).has(prev)) {
      return fail(`To ${s.remotes[remote]}\n ! [rejected]        ${branch} -> ${branch} (fetch first)\nerror: failed to push some refs. Run git pull first.`);
    }
    heads[branch] = id;
    s.remoteRefs[`${remote}/${branch}`] = id;
    const lines = ["Enumerating objects: 5, done.", `To ${s.remotes[remote]}`, prev ? `   ${prev}..${id}  ${branch} -> ${branch}` : ` * [new branch]      ${branch} -> ${branch}`];
    if (setUp) {
      s.upstream[branch] = `${remote}/${branch}`;
      lines.push(`branch '${branch}' set up to track '${remote}/${branch}'.`);
    }
    return ok(lines.join("\n"));
  }

  function gitPull(s, a) {
    const cur = s.head.branch;
    if (!cur) return fail("You are not currently on a branch.");
    let remote, branch;
    if (a.length === 0) {
      if (!has(s.upstream, cur)) return fail("There is no tracking information for the current branch.\nTry: git pull origin <branch>");
      [remote, branch] = [s.upstream[cur].split("/")[0], s.upstream[cur].split("/")[1]];
    } else if (a.length === 2) [remote, branch] = a;
    else return fail("This game supports: git pull, git pull origin <branch>");
    if (!has(s.remotes, remote)) return fail(`fatal: '${remote}' does not appear to be a git repository`);
    const fetched = fetchRemote(s, remote);
    const ref = `${remote}/${branch}`;
    if (!has(s.remoteRefs, ref)) return fail(`fatal: couldn't find remote ref ${branch}`);
    const head = fetched.length ? `From ${s.remotes[remote]}\n${fetched.join("\n")}\n` : "";
    const r = integrate(s, s.remoteRefs[ref], `Merge branch '${branch}' of ${s.remotes[remote]}`, false);
    return { ok: r.ok, out: head + r.out };
  }

  function stashDirty(s) {
    const h = headTree(s);
    const names = new Set([...Object.keys(h), ...Object.keys(s.index)]);
    const changed = {};
    names.forEach((f) => {
      const w = has(s.files, f) ? s.files[f] : null;
      if (s.index[f] !== h[f] || w !== (has(h, f) ? h[f] : null)) changed[f] = w;
    });
    return changed;
  }

  function gitStash(s, a) {
    const sub = a[0] || "push";
    if (sub === "list") return ok(s.stash.map((_, i) => `stash@{${i}}: WIP on ${s.stash[i].branch}`).join("\n"));
    if (sub === "push") {
      const hid = headId(s);
      if (!hid) return fail("You do not have the initial commit yet");
      const changed = stashDirty(s);
      if (!Object.keys(changed).length) return ok("No local changes to save");
      s.stash.unshift({ branch: s.head.branch || "HEAD", files: changed });
      const h = headTree(s);
      Object.keys(changed).forEach((f) => {
        if (has(h, f)) { s.index[f] = h[f]; s.files[f] = h[f]; } else { delete s.index[f]; delete s.files[f]; }
      });
      return ok(`Saved working directory and index state WIP on ${s.head.branch || "HEAD"}: ${hid} ${s.commits[hid].msg}`);
    }
    if (sub === "pop") {
      if (!s.stash.length) return fail("No stash entries found.");
      const entry = s.stash[0];
      const h = headTree(s);
      for (const f of Object.keys(entry.files)) {
        if (s.files[f] !== (has(h, f) ? h[f] : undefined) && has(s.files, f)) {
          return fail(`error: Your local changes to the following files would be overwritten by merge:\n\t${f}\nPlease commit your changes or stash them first.`);
        }
      }
      s.stash.shift();
      Object.keys(entry.files).forEach((f) => {
        if (entry.files[f] === null) delete s.files[f]; else s.files[f] = entry.files[f];
      });
      return ok(statusText(s) + "\nDropped refs/stash@{0}");
    }
    return fail("This game supports: git stash, git stash pop, git stash list");
  }

  function gitRevert(s, a) {
    const refs = a.filter((x) => x !== "--no-edit");
    if (refs.length !== 1 || refs[0].startsWith("-")) return fail("This game supports: git revert <commit>");
    const id = resolveRef(s, refs[0]);
    if (!id) return fail(`fatal: bad revision '${refs[0]}'`);
    const c = s.commits[id];
    if (!c.parents.length) return fail("error: cannot revert a root commit in this game");
    const tree = applyChange(c.tree, treeOf(s, c.parents[0]), headTree(s));
    if (!tree) return fail(`error: could not revert ${id}... ${c.msg}\nSomething changed those lines later. (The revert is cancelled.)`);
    const before = headTree(s);
    const err = moveTo(s, tree);
    if (err) return fail(err);
    const nid = newCommit(s, `Revert "${c.msg}"`, [headId(s)], tree);
    advanceHead(s, nid);
    return ok(`[${s.head.branch || "detached HEAD"} ${nid}] Revert "${c.msg}"\n${changeSummary(before, tree)}`);
  }

  function replay(s, ids, startId, startTree) {
    let tipId = startId, tipTree = startTree;
    for (const id of ids) {
      const c = s.commits[id];
      const tree = applyChange(treeOf(s, c.parents[0]), c.tree, tipTree);
      if (!tree) return { conflict: c };
      tipId = newCommit(s, c.msg, [tipId], tree);
      tipTree = tree;
    }
    return { id: tipId, tree: tipTree };
  }

  function gitRebase(s, a) {
    if (a.length !== 1 || a[0].startsWith("-")) return fail("This game supports: git rebase <branch>");
    const cur = s.head.branch;
    if (!cur || !has(s.branches, cur)) return fail("fatal: you must be on a branch with commits");
    const target = resolveRef(s, a[0]);
    if (!target) return fail(`fatal: invalid upstream '${a[0]}'`);
    const mine = s.branches[cur];
    if (ancestors(s, mine).has(target)) return ok(`Current branch ${cur} is up to date.`);
    if (ancestors(s, target).has(mine)) {
      const err = moveTo(s, treeOf(s, target));
      if (err) return fail(err);
      s.branches[cur] = target;
      return ok(`Successfully rebased and updated refs/heads/${cur}.`);
    }
    const theirs = ancestors(s, target);
    const mineOnly = [...ancestors(s, mine)].filter((x) => !theirs.has(x)).map((x) => s.commits[x])
      .filter((c) => c.parents.length === 1).sort((x, y) => x.seq - y.seq).map((c) => c.id);
    const r = replay(s, mineOnly, target, treeOf(s, target));
    if (r.conflict) return fail(`CONFLICT: could not apply ${r.conflict.id}... ${r.conflict.msg}\nThe rebase is cancelled and nothing changes in this game.`);
    const err = moveTo(s, r.tree);
    if (err) return fail(err);
    s.branches[cur] = r.id;
    return ok(`Successfully rebased and updated refs/heads/${cur}.`);
  }

  function gitCherryPick(s, a) {
    if (a.length !== 1 || a[0].startsWith("-")) return fail("This game supports: git cherry-pick <commit>");
    const id = resolveRef(s, a[0]);
    if (!id) return fail(`fatal: bad revision '${a[0]}'`);
    const c = s.commits[id];
    if (c.parents.length !== 1) return fail("error: this game can only cherry-pick a normal commit");
    const hid = headId(s);
    if (!hid) return fail("fatal: you do not have an initial commit yet");
    const tree = applyChange(treeOf(s, c.parents[0]), c.tree, headTree(s));
    if (!tree) return fail(`error: could not apply ${id}... ${c.msg}\nThe cherry-pick is cancelled.`);
    const before = headTree(s);
    const err = moveTo(s, tree);
    if (err) return fail(err);
    const nid = newCommit(s, c.msg, [hid], tree);
    advanceHead(s, nid);
    return ok(`[${s.head.branch || "detached HEAD"} ${nid}] ${c.msg}\n${changeSummary(before, tree)}`);
  }

  function gitTag(s, a) {
    if (!a.length) return ok(Object.keys(s.tags).sort().join("\n"));
    const hid = headId(s);
    if (a.length !== 1 || a[0].startsWith("-")) return fail("This game supports: git tag and git tag <name>");
    if (!hid) return fail("fatal: Failed to resolve 'HEAD' as a valid ref.");
    if (!validName(a[0]) || a[0].includes("/")) return fail(`fatal: '${a[0]}' is not a valid tag name.`);
    if (has(s.tags, a[0])) return fail(`fatal: tag '${a[0]}' already exists`);
    s.tags[a[0]] = hid;
    return ok("");
  }

  // Test/setup helper: someone else pushes a commit to the remote.
  function remoteCommit(s, remote, branch, msg, file, content) {
    const base = s.remoteHeads[remote][branch];
    const tree = copy(treeOf(s, base));
    tree[file] = content;
    s.remoteHeads[remote][branch] = newCommit(s, msg, [base], tree);
  }

  return { create, copyState, run, remoteCommit, headId, headTree, treeOf, commitOf, ancestors, isAncestor, resolveRef, validName, has };
})();
