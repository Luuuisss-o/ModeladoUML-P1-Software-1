import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { allChosen, boardHash, branchLine, conflictValue, mergeView } from "../src/features/branches/branch-model.js";

// --- conflicts ---
assert.equal(conflictValue("long"), "long");
assert.equal(conflictValue(null), "(eliminado)", "one side deleted it");
assert.equal(conflictValue({ name: "Venta", attributes: [1, 2] }), "Venta (2 atributo(s))");
const conflicts = [{ id: "attribute.type:a" }, { id: "class:b" }];
assert.equal(allChosen(conflicts, { "attribute.type:a": "main" }), false, "every conflict needs a choice");
assert.equal(allChosen(conflicts, { "attribute.type:a": "main", "class:b": "branch" }), true);
assert.equal(allChosen([], {}), true);

// --- merge drawing: main now vs merged result ---
const main_now = { title: "T", classes: [{ id: "a", name: "Cliente", attributes: [], methods: [] }], relations: [] };
const merged = { title: "T", classes: [{ id: "a", name: "Cliente", attributes: [{ id: "x", name: "email", type: "string" }], methods: [] }, { id: "n", name: "Pago", attributes: [], methods: [] }], relations: [] };
assert.deepEqual(mergeView({ main_now, merged }).marks, { classes: { a: "changed", n: "added" }, relations: {} });

// --- texts ---
assert.equal(branchLine({ changes: 3, conflicts: 1, merges: 2 }), "3 cambio(s) · 1 conflicto(s) · fusionada 2 veces");
assert.equal(branchLine({ changes: 0, conflicts: 0, merges: 1 }), "0 cambio(s) · fusionada 1 vez");
assert.equal(boardHash("abc"), "#/board/abc");

// --- wiring ---
const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const board = read("../src/pages/board-canvas.jsx");
assert.match(board, /const branches = useBranches\(id\)/);
assert.match(board, /<BranchBanner info=\{branches\.info\}/);
assert.match(board, /branches\.info\?\.is_branch \? <MergePanel/, "inside a branch the button merges; in the main diagram it lists branches");
assert.match(read("../src/components/layout/TopBar.jsx"), /onBranches && <button/);
const hook = read("../src/features/branches/useBranches.js");
for (const route of ["/branch-info", "/branches`", "/merge-preview", "/merge`"]) assert.ok(hook.includes(route), route);
const panel = read("../src/features/branches/BranchesPanel.jsx");
assert.match(panel, /allChosen\(preview\.conflicts, choices\)/, "merge stays disabled until every conflict is resolved");
assert.doesNotMatch(panel, /dangerouslySetInnerHTML/);
assert.doesNotMatch(read("../src/features/branches/branch-model.js"), /from "react"|document\.|window\./, "branch-model.js must stay pure");
console.log("Branch checks passed.");
