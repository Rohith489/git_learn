"use strict";

// Draws the repository as a commit graph (SVG). Original layout code for GitQuest.
// Left to right = older to newer. Each branch gets its own row. Labels sit above commits.
function drawGraph(container, s) {
  const NS = "http://www.w3.org/2000/svg";
  const COLORS = ["#ffd600", "#ffffff", "#ffab00", "#bdbdbd", "#fff176"];
  const svgEl = (tag, attrs, text) => {
    const n = document.createElementNS(NS, tag);
    Object.keys(attrs).forEach((k) => n.setAttribute(k, String(attrs[k])));
    if (text !== undefined) n.textContent = text;
    return n;
  };
  container.replaceChildren();

  // commits to show: everything reachable from branches, HEAD, remote refs and tags
  const roots = [...Object.values(s.branches), ...Object.values(s.remoteRefs), ...Object.values(s.tags)];
  const hid = GitSim.headId(s);
  if (hid) roots.push(hid);
  const shown = new Set();
  roots.forEach((r) => GitSim.ancestors(s, r).forEach((id) => shown.add(id)));
  if (!shown.size) {
    const p = document.createElement("p");
    p.className = "muted small graph-empty";
    p.textContent = "No commits yet. Your first commit will appear here as a dot.";
    container.appendChild(p);
    return;
  }
  const commits = [...shown].map((id) => s.commits[id]).sort((a, b) => a.seq - b.seq);

  // lane per branch: walk first parents from each tip; main first
  const names = Object.keys(s.branches).sort((a, b) => (a === "main" ? -1 : b === "main" ? 1 : a < b ? -1 : 1));
  const lane = {};
  let lanes = 0;
  names.forEach((b) => {
    let id = s.branches[b], used = false;
    while (id && !(id in lane)) { lane[id] = lanes; used = true; id = s.commits[id].parents[0]; }
    if (used) lanes++;
  });
  commits.forEach((c) => { if (!(c.id in lane)) { lane[c.id] = lanes; } });
  const extra = commits.some((c) => lane[c.id] === lanes) ? 1 : 0;
  const laneCount = Math.max(1, lanes + extra);

  // labels per commit
  const labels = {};
  const add = (id, text, kind) => { (labels[id] = labels[id] || []).push({ text, kind }); };
  names.forEach((b) => add(s.branches[b], b === s.head.branch ? `HEAD → ${b}` : b, b === s.head.branch ? "head" : "branch"));
  if (!s.head.branch && hid) add(hid, "HEAD", "head");
  Object.keys(s.remoteRefs).sort().forEach((r) => add(s.remoteRefs[r], r, "remote"));
  Object.keys(s.tags).sort().forEach((t) => add(s.tags[t], "tag: " + t, "tag"));
  const maxLabels = Math.max(1, ...Object.values(labels).map((l) => l.length));

  const GAP_X = 78, GAP_Y = 44 + maxLabels * 18, PAD_X = 60;
  const top = 12 + maxLabels * 18 + 14;
  const pos = {};
  commits.forEach((c, i) => { pos[c.id] = { x: PAD_X + i * GAP_X, y: top + lane[c.id] * GAP_Y }; });
  const width = PAD_X * 2 + (commits.length - 1) * GAP_X + 40;
  const height = top + (laneCount - 1) * GAP_Y + 58;

  const svg = svgEl("svg", { width, height, viewBox: `0 0 ${width} ${height}`, role: "img", "aria-label": "Commit graph" });
  const colorOf = (id) => COLORS[lane[id] % COLORS.length];

  // edges first so nodes draw on top
  commits.forEach((c) => {
    c.parents.forEach((p, pi) => {
      if (!pos[p]) return;
      const a = pos[p], b = pos[c.id];
      const d = a.y === b.y ? `M${a.x},${a.y} L${b.x},${b.y}` : `M${a.x},${a.y} C${a.x + GAP_X / 2},${a.y} ${b.x - GAP_X / 2},${b.y} ${b.x},${b.y}`;
      svg.appendChild(svgEl("path", { d, fill: "none", stroke: pi === 0 ? colorOf(c.id) : colorOf(p), "stroke-width": 3, "stroke-opacity": 0.9 }));
    });
  });

  commits.forEach((c) => {
    const { x, y } = pos[c.id];
    const isHead = c.id === hid;
    if (isHead) svg.appendChild(svgEl("circle", { cx: x, cy: y, r: 15, fill: "none", stroke: "#fff", "stroke-width": 2 }));
    svg.appendChild(svgEl("circle", { cx: x, cy: y, r: 10, fill: colorOf(c.id), stroke: "#000", "stroke-width": 3 }));
    svg.appendChild(svgEl("text", { x, y: y + 30, "text-anchor": "middle", fill: "#ffd600", "font-size": 11, "font-family": "monospace" }, c.id));
    const msg = c.msg.length > 11 ? c.msg.slice(0, 10) + "…" : c.msg;
    svg.appendChild(svgEl("text", { x, y: y + 43, "text-anchor": "middle", fill: "#9a9a9a", "font-size": 10, "font-family": "monospace" }, msg));
    (labels[c.id] || []).forEach((l, k) => {
      const w = l.text.length * 6.6 + 14;
      const ly = y - 28 - k * 18;
      const filled = l.kind === "head";
      svg.appendChild(svgEl("rect", {
        x: x - w / 2, y: ly - 12, width: w, height: 16, rx: 3,
        fill: filled ? "#ffd600" : "#000", stroke: l.kind === "remote" ? "#9a9a9a" : l.kind === "tag" ? "#fff" : "#ffd600",
        "stroke-width": 1.5, "stroke-dasharray": l.kind === "remote" ? "3 2" : "none",
      }));
      svg.appendChild(svgEl("text", {
        x, y: ly, "text-anchor": "middle", "font-size": 11, "font-family": "monospace", "font-weight": filled ? "700" : "400",
        fill: filled ? "#000" : l.kind === "remote" ? "#bdbdbd" : l.kind === "tag" ? "#fff" : "#ffd600",
      }, l.text));
    });
  });

  container.appendChild(svg);
  container.scrollLeft = container.scrollWidth;
}
