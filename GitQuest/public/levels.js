"use strict";

// Levels 0..25. Each level builds a starting repository (setup), then the player types real
// commands into the simulator. A level is complete when goal(state, commandsTyped) is true.
const G = {
  has: GitSim.has,
  head: (s) => GitSim.headId(s),
  tree: (s) => GitSim.headTree(s),
  typed: (h, re) => h.some((c) => re.test(c)),
};

const REPO = ["git init", "touch index.html"];
const FIRST = [...REPO, "git add index.html", 'git commit -m "first commit"'];
const EDITED = [...FIRST, 'echo "hello" >> index.html'];
const FEATURE_DONE = [
  ...FIRST, "git switch -c feature", 'echo "feature" > feature.txt', "git add feature.txt", 'git commit -m "Add feature"',
  "git switch main",
];
const REMOTE_SET = [...FIRST, "git remote add origin https://github.com/ada/hello.git"];

const LEVELS = [
  { title: "Is Git installed?", story: "Every journey starts by checking your gear.", task: "Show the installed Git version.",
    hint: "git --version", setup: [], goal: (s, h) => G.typed(h, /^git (--version|version)$/),
    why: "--version prints the installed version, proving Git is ready." },
  { title: "Who are you?", story: "Git stamps your name on every commit.", task: "Set your global user name to \"Ada Lovelace\".",
    hint: 'git config --global user.name "Ada Lovelace"', setup: [], goal: (s) => !!s.config["user.name"],
    why: "--global stores the setting for every repository on this computer." },
  { title: "Your email", story: "Commits also carry an email. GitHub uses it to link commits to your account.", task: "Set your global user email to ada@gmail.com.",
    hint: 'git config --global user.email "ada@gmail.com"', setup: ['git config --global user.name "Ada Lovelace"'], goal: (s) => !!s.config["user.email"],
    why: "Use the same email as your GitHub account so your commits are linked to you." },
  { title: "Create a repository", story: "You are inside an empty project folder.", task: "Turn this folder into a Git repository.",
    hint: "git init", setup: [], goal: (s) => s.initialized,
    why: "git init creates the hidden .git folder where Git stores all history." },
  { title: "Check the status", story: "You just created index.html. What does Git think?", task: "Show the repository status.",
    hint: "git status", setup: REPO, goal: (s, h) => G.typed(h, /^git status$/),
    why: "Untracked means Git sees the file but is not recording it yet." },
  { title: "Stage a file", story: "index.html is untracked.", task: "Stage index.html.",
    hint: "git add index.html", setup: REPO, goal: (s) => G.has(s.index, "index.html"),
    why: "The staging area is where you choose what goes into the next commit." },
  { title: "Your first commit", story: "index.html is staged and ready.", task: "Commit with a message of your choice, for example \"first commit\".",
    hint: 'git commit -m "first commit"', setup: [...REPO, "git add index.html"], goal: (s) => !!G.head(s),
    why: "A commit is a permanent snapshot. -m gives it a message. Look at the graph: your first commit is a dot." },
  { title: "Read the history", story: "You want to see what has been committed.", task: "Show the full commit log.",
    hint: "git log", setup: FIRST, goal: (s, h) => G.typed(h, /^git log$/),
    why: "git log lists commits, newest first." },
  { title: "Stage everything", story: "You edited index.html and created style.css and app.js.", task: "Stage all changes in one command.",
    hint: "git add .",
    setup: [...FIRST, 'echo "body{}" > style.css', 'echo "x" > app.js', 'echo "hi" >> index.html'],
    goal: (s) => G.has(s.index, "style.css") && G.has(s.index, "app.js") && s.index["index.html"] === "hi",
    why: "The dot means 'everything in the current folder'." },
  { title: "Compact history", story: "The full log is too long. This repo has three commits.", task: "Show the history as one line per commit.",
    hint: "git log --oneline",
    setup: [...FIRST, 'echo "body{}" > style.css', "git add style.css", 'git commit -m "Add styles"', 'echo "x" > app.js', "git add app.js", 'git commit -m "Add app"'],
    goal: (s, h) => G.typed(h, /^git log --oneline$/),
    why: "--oneline shows a short hash, the labels and the message only." },
  { title: "What changed?", story: "You edited index.html but have not staged it.", task: "Show the unstaged changes.",
    hint: "git diff", setup: EDITED, goal: (s, h) => G.typed(h, /^git diff$/),
    why: "git diff compares your working files with the staged version." },
  { title: "Oops, wrong file staged", story: "You staged index.html by mistake.", task: "Unstage index.html but keep your edits.",
    hint: "git restore --staged index.html", setup: [...EDITED, "git add index.html"],
    goal: (s) => s.index["index.html"] === G.tree(s)["index.html"] && s.files["index.html"] === "hello",
    why: "--staged only touches the staging area, not your file contents." },
  { title: "Discard edits", story: "Your edits to index.html are broken. You want the last committed version back.", task: "Discard the uncommitted changes in index.html.",
    hint: "git restore index.html", setup: EDITED, goal: (s) => s.files["index.html"] === G.tree(s)["index.html"],
    why: "Careful: discarded uncommitted edits cannot be recovered." },
  { title: "Create a branch", story: "You want to build a new feature without touching main.", task: "Create a branch called feature.",
    hint: "git branch feature", setup: FIRST, goal: (s) => G.has(s.branches, "feature"),
    why: "A branch is a lightweight, movable pointer to a commit. Watch the new label appear in the graph." },
  { title: "List branches", story: "Which branches exist?", task: "List all local branches.",
    hint: "git branch", setup: [...FIRST, "git branch feature"], goal: (s, h) => G.typed(h, /^git branch( --list)?$/),
    why: "The * marks the branch you are on." },
  { title: "Switch branch", story: "Time to work on the feature.", task: "Move to the feature branch.",
    hint: "git switch feature", setup: [...FIRST, "git branch feature"], goal: (s) => s.head.branch === "feature",
    why: "git switch moves HEAD. The HEAD label in the graph jumps to the new branch." },
  { title: "Create and switch", story: "You need another branch called login, and you want to jump into it right away.", task: "Create the branch login and switch to it in one command.",
    hint: "git switch -c login", setup: FIRST, goal: (s) => s.head.branch === "login" && G.has(s.branches, "login"),
    why: "-c means create." },
  { title: "Merge", story: "You are on main. The feature branch has a new commit, and main moved on too.", task: "Merge feature into the current branch.",
    hint: "git merge feature",
    setup: [...FEATURE_DONE, 'echo "main" > main.txt', "git add main.txt", 'git commit -m "Update main"'],
    goal: (s) => s.head.branch === "main" && GitSim.isAncestor(s, s.branches.feature, s.branches.main),
    why: "Both lines of work are joined by a merge commit with two parents. Look at the graph." },
  { title: "Clean up", story: "feature is merged and no longer needed.", task: "Delete the feature branch safely.",
    hint: "git branch -d feature", setup: [...FEATURE_DONE, "git merge feature"],
    goal: (s) => !G.has(s.branches, "feature") && s.head.branch === "main",
    why: "-d refuses to delete a branch that has unmerged work, which keeps you safe." },
  { title: "Connect to GitHub", story: "You created an empty repo on GitHub: https://github.com/ada/hello.git", task: "Add it as a remote named origin.",
    hint: "git remote add origin https://github.com/ada/hello.git", setup: FIRST, goal: (s) => G.has(s.remotes, "origin"),
    why: "origin is the conventional nickname for your main remote." },
  { title: "Push your first code", story: "Your commits are local. Send them to GitHub for the first time.", task: "Push main to origin and set it as upstream.",
    hint: "git push -u origin main", setup: REMOTE_SET,
    goal: (s) => s.remoteRefs["origin/main"] === s.branches.main && s.upstream.main === "origin/main",
    why: "-u links local main to origin/main, so later 'git push' and 'git pull' need no arguments." },
  { title: "Clone a project", story: "A teammate shares https://github.com/team/app.git and you have an empty folder.", task: "Download a copy of it.",
    hint: "git clone https://github.com/team/app.git", setup: [], goal: (s) => s.initialized && G.has(s.remotes, "origin"),
    why: "clone copies all files and the full history, and sets up origin for you." },
  { title: "Get the latest", story: "Your teammate pushed a new commit to GitHub.", task: "Download and merge the latest changes from the remote.",
    hint: "git pull",
    setup: ["git clone https://github.com/team/app.git", (s) => GitSim.remoteCommit(s, "origin", "main", "Update README", "README.md", "# app\nUpdated")],
    goal: (s) => s.branches.main === s.remoteHeads.origin.main,
    why: "pull is fetch followed by merge." },
  { title: "Stash your work", story: "You are mid-edit and must switch branches urgently, but you are not ready to commit.", task: "Put your unfinished changes aside.",
    hint: "git stash", setup: EDITED, goal: (s) => s.stash.length === 1 && s.files["index.html"] === G.tree(s)["index.html"],
    why: "Bring them back later with git stash pop." },
  { title: "Safely undo a pushed commit", story: "A bad commit is already on GitHub. Rewriting shared history would hurt your team.", task: "Undo the latest commit by creating a new opposite commit.",
    hint: "git revert HEAD", setup: [...EDITED, 'git commit -am "bad change"'],
    goal: (s) => { const c = GitSim.commitOf(s, G.head(s)); return !!c && c.msg.startsWith("Revert") && G.tree(s)["index.html"] === ""; },
    why: "revert adds history instead of erasing it, so it is safe on shared branches." },
  { title: "Final boss: rebase", story: "main moved ahead while you worked on your login branch. You want a straight history.", task: "Replay your current branch on top of main.",
    hint: "git rebase main",
    setup: [...FIRST, "git switch -c login", 'echo "login" > login.txt', "git add login.txt", 'git commit -m "Add login"',
      "git switch main", 'echo "main" > main.txt', "git add main.txt", 'git commit -m "Update main"', "git switch login"],
    goal: (s) => s.head.branch === "login" && GitSim.isAncestor(s, s.branches.main, s.branches.login) && G.has(GitSim.treeOf(s, s.branches.login), "login.txt"),
    why: "rebase rewrites your branch commits on top of main, so history becomes one straight line. Never rebase commits you have already shared." },
];

function buildLevelState(i) {
  const lv = LEVELS[i];
  const s = GitSim.create();
  if (i >= 3) { s.config["user.name"] = "Ada Lovelace"; s.config["user.email"] = "ada@gmail.com"; }
  lv.setup.forEach((step) => {
    if (typeof step === "function") { step(s); return; }
    const r = GitSim.run(s, step);
    if (!r.ok) throw new Error(`Level ${i} setup failed on "${step}": ${r.out}`);
  });
  return s;
}
