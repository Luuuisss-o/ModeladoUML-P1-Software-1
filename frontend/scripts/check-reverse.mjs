import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { isAcceptedFile, memberSummary, relationText, selectionCounts, toggleClass } from "../src/features/reverse/reverse-model.js";

const proposal = {
  project_name: "tienda",
  classes: [
    { id: "c1", name: "Cliente", attributes: [{ name: "email", type: "string" }], methods: [{ name: "totalComprado", return_type: "decimal" }], selected: true },
    { id: "c2", name: "Pedido", attributes: [], methods: [], selected: true },
    { id: "c3", name: "Direccion", attributes: [], methods: [], selected: true },
  ],
  relations: [
    { id: "r1", source: "Pedido", target: "Cliente", source_id: "c2", target_id: "c1", type: "composition", source_multiplicity: "0..*", target_multiplicity: "1", label: "pedidos", selected: true },
    { id: "r2", source: "Direccion", target: "Pedido", source_id: "c3", target_id: "c2", type: "composition", source_multiplicity: "1", target_multiplicity: "1", selected: true },
  ],
};

assert.equal(relationText(proposal.relations[0]), "Pedido → Cliente (composition 0..* → 1) · pedidos");
assert.equal(relationText({ source: "A", target: "B", type: "inheritance" }), "A → B (inheritance)");
assert.equal(memberSummary(proposal.classes[0]), "email: string, totalComprado(): decimal");

// Unselecting a class also drops its relations (they would point to a class that is not added).
const without = toggleClass(proposal, "c3", false);
assert.deepEqual(selectionCounts(without), { classes: 2, relations: 1 });
assert.equal(without.relations.find((r) => r.id === "r2").selected, false);
assert.deepEqual(selectionCounts(toggleClass(without, "c3", true)), { classes: 3, relations: 2 }, "selecting it again restores them");
assert.equal(proposal.classes[2].selected, true, "the original proposal is not mutated");

assert.ok(isAcceptedFile("proyecto.ZIP") && isAcceptedFile("Cliente.java"));
assert.ok(!isAcceptedFile("foto.png") && !isAcceptedFile(""));

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const modal = read("../src/features/reverse/ImportFromCodeModal.jsx");
assert.match(modal, /\/reverse\/java`/);
assert.match(modal, /applyPhotoProposal\(proposal, diagramId\)/, "the same apply flow as the photo import");
assert.match(read("../src/components/layout/TopBar.jsx"), /Importar desde código Java/);
assert.match(read("../src/pages/board-canvas.jsx"), /onImportCode=\{readOnly \? null :/, "viewers cannot import");
assert.doesNotMatch(read("../src/features/reverse/reverse-model.js"), /from "react"|document\.|window\./, "reverse-model.js must stay pure");
console.log("Reverse engineering checks passed.");
