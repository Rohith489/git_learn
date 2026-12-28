// Run with JavaScriptCore or Node-like engines that provide print/console.log:
//   jsc public/gitsim.js public/levels.js tests/levels.test.js
const out = typeof print === "function" ? print : console.log;
let failures = 0;
function check(name, cond, extra) {
  if (!cond) { failures++; out("FAIL " + name + (extra ? " :: " + extra : "")); } else out("PASS " + name);
}

// every level: not solved at the start, solved by its hint command
LEVELS.forEach((lv, i) => {
  const s = buildLevelState(i);
  const before = lv.goal(s, []);
  const r = GitSim.run(s, lv.hint);
  const after = lv.goal(s, [lv.hint.replace(/\s+/g, " ")]);
  check(`level ${i} (${lv.title}) unsolved at start`, before === false);
  check(`level ${i} hint runs and solves it`, r.ok && after === true, r.out);
});
check("26 levels", LEVELS.length === 26);

// engine edge cases
const run = (s, c) => GitSim.run(s, c);
let s = buildLevelState(4);
check("status shows untracked file", run(s, "git status").out.includes("Untracked files") && run(s, "git status").out.includes("index.html"));
check("git outside repo fails", !run(GitSim.create(), "git status").ok);
check("unknown command fails", !run(s, "curl evil.example").ok && !run(s, "git push --force-everything").ok);
check("bad file name rejected", !run(s, "touch ../x").ok && !run(s, "touch __proto__").ok);
check("commit without staged changes fails", !run(buildLevelState(7), 'git commit -m "x"').ok);

// dirty switch is refused when the file differs on the other branch
s = buildLevelState(14);
run(s, "git switch feature"); run(s, 'echo "F" > index.html'); run(s, 'git commit -am "F"');
run(s, "git switch main");
run(s, 'echo "dirty" >> index.html');
const refused = run(s, "git switch feature");
check("switch refused when local edit would be lost", !refused.ok && s.head.branch === "main" && s.files["index.html"] === "dirty");
run(s, "git restore index.html");
check("switch works once clean", run(s, "git switch feature").ok && s.head.branch === "feature");

// push rejected when remote is ahead, pull fixes it
s = buildLevelState(22);
run(s, 'echo "x" > local.txt'); run(s, "git add local.txt"); run(s, 'git commit -m "local"');
check("push rejected when behind", !run(s, "git push").ok);
check("pull merges (diverged)", run(s, "git pull").ok && GitSim.isAncestor(s, s.remoteHeads.origin.main, s.branches.main));
check("push after pull works", run(s, "git push").ok && s.remoteHeads.origin.main === s.branches.main);

// stash pop restores edits
s = buildLevelState(23);
run(s, "git stash");
check("stash pop restores edit", run(s, "git stash pop").ok && s.files["index.html"] === "hello" && s.stash.length === 0);

// merge conflict leaves state untouched
s = buildLevelState(13);
run(s, "git switch -c a"); run(s, 'echo "A" > f.txt'); run(s, "git add f.txt"); run(s, 'git commit -m "A"');
run(s, "git switch main"); run(s, "git switch -c b"); run(s, 'echo "B" > f.txt'); run(s, "git add f.txt"); run(s, 'git commit -m "B"');
const tip = s.branches.b;
check("conflicting merge is cancelled", !run(s, "git merge a").ok && s.branches.b === tip);

// branch -d refuses unmerged
s = buildLevelState(14);
run(s, "git switch feature"); run(s, 'echo "z" > z.txt'); run(s, "git add z.txt"); run(s, 'git commit -m "z"'); run(s, "git switch main");
check("branch -d refuses unmerged", !run(s, "git branch -d feature").ok && run(s, "git branch -D feature").ok);

// amend, tag, cherry-pick
s = buildLevelState(7);
check("amend changes message", run(s, 'git commit --amend -m "renamed"').ok && s.commits[G.head(s)].msg === "renamed");
check("tag shows in oneline log", run(s, "git tag v1.0").ok && run(s, "git log --oneline").out.includes("tag: v1.0"));

out(failures ? `\n${failures} FAILED` : "\nALL PASSED");
if (failures && typeof quit === "function") quit(1);
