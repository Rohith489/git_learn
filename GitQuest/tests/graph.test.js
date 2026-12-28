// jsc public/gitsim.js public/levels.js public/graph.js tests/graph.test.js
// Runs drawGraph against a minimal fake DOM: no exceptions, no NaN coordinates, sensible node counts.
const out = typeof print === "function" ? print : console.log;
let failures = 0;
const check = (n, c, x) => { if (!c) { failures++; out("FAIL " + n + (x ? " :: " + x : "")); } else out("PASS " + n); };

function fakeNode(tag) {
  return {
    tag, attrs: {}, children: [], textContent: "", scrollLeft: 0, scrollWidth: 0, className: "",
    setAttribute(k, v) { this.attrs[k] = v; },
    appendChild(c) { this.children.push(c); return c; },
    replaceChildren() { this.children = []; },
  };
}
globalThis.document = { createElementNS: (ns, tag) => fakeNode(tag), createElement: (tag) => fakeNode(tag) };

function walk(n, fn) { fn(n); n.children.forEach((c) => walk(c, fn)); }

LEVELS.forEach((lv, i) => {
  [false, true].forEach((solved) => {
    const s = buildLevelState(i);
    if (solved) GitSim.run(s, lv.hint);
    const box = fakeNode("div");
    let err = null;
    try { drawGraph(box, s); } catch (e) { err = e; }
    let nan = false, circles = 0;
    walk(box, (n) => {
      Object.values(n.attrs).forEach((v) => { if (/NaN|undefined/.test(String(v))) nan = true; });
      if (n.tag === "circle" && n.attrs.r === "10") circles++;
    });
    const reachable = new Set();
    [...Object.values(s.branches), ...Object.values(s.remoteRefs), ...Object.values(s.tags)].forEach((r) => GitSim.ancestors(s, r).forEach((x) => reachable.add(x)));
    const hid = GitSim.headId(s);
    if (hid) GitSim.ancestors(s, hid).forEach((x) => reachable.add(x));
    check(`graph level ${i} ${solved ? "solved" : "start"}: no error/NaN, ${reachable.size} commit nodes`,
      !err && !nan && circles === reachable.size, err ? String(err) : `circles=${circles} commits=${reachable.size}`);
  });
});

out(failures ? `\n${failures} FAILED` : "\nALL PASSED");
if (failures && typeof quit === "function") quit(1);
