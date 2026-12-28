"use strict";

// ---------- Step 2: Learn content ----------
const LEARN = [
  {
    title: "1. Setup",
    items: [
      { cmd: "git --version", desc: "Checks that Git is installed and shows its version." },
      { cmd: 'git config --global user.name "Your Name"', desc: "Sets the name stored in every commit you make." },
      { cmd: 'git config --global user.email "you@gmail.com"', desc: "Sets the email stored in your commits. Use the same email as your GitHub account." },
    ],
  },
  {
    title: "2. The basic workflow",
    items: [
      { cmd: "git init", desc: "Turns the current folder into a Git repository (creates a hidden .git folder)." },
      { cmd: "git status", desc: "Shows which files are changed, staged, or untracked. Run it often." },
      { cmd: "git add <file>", desc: "Moves a change into the staging area. Use 'git add .' to stage everything." },
      { cmd: 'git commit -m "message"', desc: "Saves the staged changes as a snapshot with a short message." },
      { cmd: "git log --oneline", desc: "Shows the commit history, one line per commit." },
      { cmd: "git diff", desc: "Shows changes you have made but not yet staged." },
    ],
  },
  {
    title: "3. Undoing small mistakes",
    items: [
      { cmd: "git restore --staged <file>", desc: "Unstages a file but keeps your edits." },
      { cmd: "git restore <file>", desc: "Throws away your uncommitted edits to a file. This cannot be undone." },
    ],
  },
  {
    title: "4. Branches",
    items: [
      { cmd: "git branch", desc: "Lists branches. The current branch is marked with *." },
      { cmd: "git branch <name>", desc: "Creates a new branch." },
      { cmd: "git switch <name>", desc: "Moves to another branch. 'git switch -c <name>' creates it and moves in one step." },
      { cmd: "git merge <name>", desc: "Brings the commits of another branch into the current one." },
      { cmd: "git branch -d <name>", desc: "Deletes a branch that has already been merged." },
    ],
  },
  {
    title: "5. Remotes (GitHub)",
    items: [
      { cmd: "git remote add origin <url>", desc: "Links your local repository to a remote one. 'origin' is the usual name." },
      { cmd: "git push -u origin main", desc: "Uploads your main branch and remembers it, so later 'git push' is enough." },
      { cmd: "git clone <url>", desc: "Downloads a full copy of a remote repository." },
      { cmd: "git pull", desc: "Downloads new commits from the remote and merges them into your branch." },
      { cmd: "git fetch", desc: "Downloads new commits but does not merge them." },
    ],
  },
  {
    title: "6. Advanced",
    items: [
      { cmd: "git stash / git stash pop", desc: "Puts unfinished work aside, then brings it back." },
      { cmd: "git revert <commit>", desc: "Undoes a commit by creating a new opposite commit. Safe for shared history." },
      { cmd: "git rebase main", desc: "Replays your branch's commits on top of main for a straight, tidy history." },
      { cmd: "git cherry-pick <commit>", desc: "Copies one commit from another branch onto the current one." },
      { cmd: "git commit --amend", desc: "Rewrites your last commit (only before you push it)." },
      { cmd: "git tag v1.0", desc: "Puts a permanent label on a commit, e.g. a release." },
      { cmd: ".gitignore", desc: "A file listing patterns Git must not track, such as .env files, secrets and node_modules/." },
    ],
  },
];

const FIRST_PUSH_GUIDE = [
  "Go to github.com, choose Sign up, and create an account with your email, a strong password and a username.",
  "Install Git, then run: git config --global user.name \"Your Name\" and git config --global user.email \"the-email-you-used-on-github\".",
  "On GitHub click New repository, give it a name, and leave 'Add a README' unchecked (your code is already local).",
  "In your project folder run: git init, then git add ., then git commit -m \"first commit\".",
  "Name your branch main: git branch -M main.",
  "Link the repo: git remote add origin https://github.com/YOUR-USERNAME/YOUR-REPO.git.",
  "Push: git push -u origin main. GitHub does not accept your account password here. Use a personal access token, or set up an SSH key (ssh-keygen -t ed25519) and add the PUBLIC key under Settings > SSH and GPG keys.",
  "Refresh the repository page on GitHub. Your first code is online.",
];
