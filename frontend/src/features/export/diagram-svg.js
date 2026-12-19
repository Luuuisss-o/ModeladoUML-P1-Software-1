// Standalone, self-styled SVG of a class diagram for documents and slides. Pure logic: no React or DOM.
// Always light, so the image reads well on paper regardless of the editor theme.
import { associationLinkGeometry, endpointLabelPosition, selfLoopGeometry } from "../../relation-geometry.js";

const list = (value) => (Array.isArray(value) ? value : []);
const FONT = "'Segoe UI', Arial, sans-serif";
const PADDING = 40, TITLE = 34, STEREOTYPE = 14, LINE = 20, SECTION = 10, CHAR = 7.4, MIN_WIDTH = 160;
const INK = "#1f2933", MUTED = "#52606d", HEADER = "#e6eef8", ASSOCIATION_HEADER = "#fff4d6";
// Optional change marks (timeline comparison, branch merge): stroke and header colour per status.
export const MARK_STYLES = {
  added: { stroke: "#1a7f37", header: "#dcf3e2", label: "agregado" },
  removed: { stroke: "#c62828", header: "#fbe1e1", label: "eliminado", dash: "6 4" },
  changed: { stroke: "#b7791f", header: "#fdefcf", label: "modificado" },
};

export const escapeXml = (value) => String(value ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function memberLines(item) {
  return {
    attributes: list(item.attributes).map((attribute) => `${attribute.name} : ${attribute.type || "string"}`),
    methods: list(item.methods).map((method) => `${method.name}() : ${method.type || "void"}`),
  };
}

// Box for each class: measured width when the editor knows it, otherwise estimated from the text.
export function exportBoxes(diagram, classDimensions = {}) {
  const boxes = new Map();
  for (const item of list(diagram?.classes)) {
    const { attributes, methods } = memberLines(item);
    const longest = Math.max(String(item.name || "").length + 4, ...attributes.map((text) => text.length), ...methods.map((text) => text.length));
    const width = Math.max(MIN_WIDTH, Number(classDimensions[item.id]?.width) || 0, Math.ceil(longest * CHAR + 24));
    const header = TITLE + (item.is_association ? STEREOTYPE : 0);
    const attributeHeight = Math.max(1, attributes.length) * LINE + SECTION, methodHeight = Math.max(1, methods.length) * LINE + SECTION;
    const x = Number(item.x) || 0, y = Number(item.y) || 0, height = header + attributeHeight + methodHeight;
    boxes.set(item.id, { item, x, y, width, height, header, attributeHeight, attributes, methods, center: { x: x + width / 2, y: y + height / 2 } });
  }
  return boxes;
}

function edgePoint(box, toward) {
  const dx = toward.x - box.center.x, dy = toward.y - box.center.y;
  const scale = Math.max(Math.abs(dx) / (box.width / 2), Math.abs(dy) / (box.height / 2), 0.0001);
  return { x: box.center.x + dx / scale, y: box.center.y + dy / scale };
}

const unit = (from, to) => { const dx = to.x - from.x, dy = to.y - from.y, length = Math.hypot(dx, dy) || 1; return { x: dx / length, y: dy / length }; };
const MARKERS = { composition: ["url(#composition)", null], aggregation: ["url(#aggregation)", null], inheritance: [null, "url(#inheritance)"], dependency: [null, "url(#dependency)"] };

function relationSvg(relation, boxes, offset, mark) {
  const source = boxes.get(relation.source_id), target = boxes.get(relation.target_id);
  if (!source || !target) return "";
  let path, start, end, startTangent, endTangent, middle;
  if (relation.source_id === relation.target_id) {
    const loop = selfLoopGeometry(source, offset);
    ({ path } = loop); start = loop.sourceEdge; end = loop.targetEdge; startTangent = loop.sourceTangent; endTangent = loop.targetTangent; middle = loop.labelPoint;
  } else {
    // Parallel relations between the same pair are shifted sideways, as on the canvas.
    const direction = unit(source.center, target.center), normal = { x: -direction.y, y: direction.x };
    const shift = (point) => ({ x: point.x + normal.x * offset, y: point.y + normal.y * offset });
    start = edgePoint(source, shift(target.center)); end = edgePoint(target, shift(source.center));
    start = { x: start.x + normal.x * offset * 0.5, y: start.y + normal.y * offset * 0.5 }; end = { x: end.x + normal.x * offset * 0.5, y: end.y + normal.y * offset * 0.5 };
    path = `M ${start.x.toFixed(1)} ${start.y.toFixed(1)} L ${end.x.toFixed(1)} ${end.y.toFixed(1)}`;
    startTangent = unit(start, end); endTangent = startTangent;
    middle = { x: (start.x + end.x) / 2 + normal.x * 12, y: (start.y + end.y) / 2 + normal.y * 12 };
  }
  const [markerStart, markerEnd] = MARKERS[relation.type] || [null, null];
  const style = MARK_STYLES[mark], stroke = style?.stroke || INK, dash = style?.dash || (relation.type === "dependency" ? "6 4" : "");
  const parts = [`<path d="${path}" fill="none" stroke="${stroke}" stroke-width="${style ? 2.4 : 1.4}"${dash ? ` stroke-dasharray="${dash}"` : ""}${markerStart ? ` marker-start="${markerStart}"` : ""}${markerEnd ? ` marker-end="${markerEnd}"` : ""}/>`];
  const text = (point, value, className) => `<text x="${point.x.toFixed(1)}" y="${point.y.toFixed(1)}" text-anchor="middle" class="${className}">${escapeXml(value)}</text>`;
  if (relation.source_multiplicity) parts.push(text(endpointLabelPosition(start, startTangent, "source"), relation.source_multiplicity, "multiplicity"));
  if (relation.target_multiplicity) parts.push(text(endpointLabelPosition(end, endTangent, "target"), relation.target_multiplicity, "multiplicity"));
  if (relation.label) parts.push(text(middle, relation.label, "label"));
  const association = boxes.get(relation.association_class_id);
  if (association) {
    const link = associationLinkGeometry({ x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 }, association);
    parts.push(`<path d="M ${link.from.x.toFixed(1)} ${link.from.y.toFixed(1)} L ${link.to.x.toFixed(1)} ${link.to.y.toFixed(1)}" stroke="${INK}" stroke-width="1.2" stroke-dasharray="5 4"/>`);
  }
  return `<g>${parts.join("")}</g>`;
}

function classSvg(box, mark) {
  const { item, x, y, width, height, header, attributeHeight, attributes, methods } = box;
  const style = MARK_STYLES[mark], stroke = style?.stroke || INK, strokeWidth = style ? 2.6 : 1.4, dash = style?.dash ? ` stroke-dasharray="${style.dash}"` : "";
  const parts = [
    `<rect x="${x}" y="${y}" width="${width}" height="${height}" rx="4" fill="#ffffff" stroke="${stroke}" stroke-width="${strokeWidth}"${dash}/>`,
    `<rect x="${x}" y="${y}" width="${width}" height="${header}" rx="4" fill="${style?.header || (item.is_association ? ASSOCIATION_HEADER : HEADER)}" stroke="${stroke}" stroke-width="${strokeWidth}"${dash}/>`,
  ];
  if (style) parts.push(`<text x="${x + width - 6}" y="${y - 6}" text-anchor="end" class="mark" fill="${stroke}">${style.label}</text>`);
  if (item.is_association) parts.push(`<text x="${x + width / 2}" y="${y + 15}" text-anchor="middle" class="stereotype">«association»</text>`);
  parts.push(`<text x="${x + width / 2}" y="${y + header - 12}" text-anchor="middle" class="name">${escapeXml(item.name)}</text>`);
  const methodsTop = y + header + attributeHeight;
  parts.push(`<line x1="${x}" y1="${methodsTop}" x2="${x + width}" y2="${methodsTop}" stroke="${INK}" stroke-width="1"/>`);
  attributes.forEach((line, index) => parts.push(`<text x="${x + 10}" y="${y + header + SECTION / 2 + LINE * index + 14}" class="member">${escapeXml(line)}</text>`));
  methods.forEach((line, index) => parts.push(`<text x="${x + 10}" y="${methodsTop + SECTION / 2 + LINE * index + 14}" class="member">${escapeXml(line)}</text>`));
  return `<g>${parts.join("")}</g>`;
}

// Returns { svg, width, height }. Coordinates are shifted so the drawing starts at the padding.
// marks: { classes: { id: "added" | "removed" | "changed" }, relations: { id: ... } } colours what changed (optional).
export function diagramToSvg(diagram, classDimensions = {}, marks = {}) {
  const boxes = exportBoxes(diagram, classDimensions), all = [...boxes.values()];
  const minX = all.length ? Math.min(...all.map((box) => box.x)) : 0, minY = all.length ? Math.min(...all.map((box) => box.y)) : 0;
  const maxX = all.length ? Math.max(...all.map((box) => box.x + box.width)) : 320, maxY = all.length ? Math.max(...all.map((box) => box.y + box.height)) : 120;
  // Self-loops and labels may stick out to the right and below.
  const width = Math.ceil(maxX - minX + PADDING * 2 + 160), height = Math.ceil(maxY - minY + PADDING * 2 + 40);
  const groups = {};
  const relations = list(diagram?.relations).filter((relation) => boxes.has(relation?.source_id) && boxes.has(relation?.target_id));
  relations.forEach((relation) => { const key = [relation.source_id, relation.target_id].sort().join(":"); (groups[key] ||= []).push(relation); });
  const relationParts = relations.map((relation) => {
    const group = groups[[relation.source_id, relation.target_id].sort().join(":")];
    return relationSvg(relation, boxes, (group.indexOf(relation) - (group.length - 1) / 2) * 28, marks.relations?.[relation.id]);
  });
  const empty = all.length ? "" : `<text x="${width / 2}" y="${height / 2}" text-anchor="middle" class="label">Diagrama vacío</text>`;
  const svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
<title>${escapeXml(diagram?.title || "Diagrama de clases")}</title>
<style>text{font-family:${FONT};fill:${INK}}.name{font-size:14px;font-weight:700}.member{font-size:12.5px}.stereotype{font-size:11px;fill:${MUTED}}.multiplicity{font-size:12px}.label{font-size:12px;font-style:italic;fill:${MUTED}}.mark{font-size:11px;font-weight:700}</style>
<defs>
<marker id="composition" markerWidth="18" markerHeight="18" refX="17" refY="9" orient="auto-start-reverse" markerUnits="userSpaceOnUse"><path d="M0 9 L9 3 L18 9 L9 15 Z" fill="${INK}" stroke="${INK}"/></marker>
<marker id="aggregation" markerWidth="18" markerHeight="18" refX="17" refY="9" orient="auto-start-reverse" markerUnits="userSpaceOnUse"><path d="M0 9 L9 3 L18 9 L9 15 Z" fill="#ffffff" stroke="${INK}"/></marker>
<marker id="inheritance" markerWidth="18" markerHeight="18" refX="17" refY="9" orient="auto" markerUnits="userSpaceOnUse"><path d="M1 1 L17 9 L1 17 Z" fill="#ffffff" stroke="${INK}" stroke-width="1.3"/></marker>
<marker id="dependency" markerWidth="14" markerHeight="14" refX="13" refY="7" orient="auto" markerUnits="userSpaceOnUse"><path d="M1 1 L13 7 L1 13" fill="none" stroke="${INK}" stroke-width="1.3"/></marker>
</defs>
<rect width="100%" height="100%" fill="#ffffff"/>
<g transform="translate(${PADDING - minX} ${PADDING - minY})">
${relationParts.join("\n")}
${all.map((box) => classSvg(box, marks.classes?.[box.item.id])).join("\n")}
</g>${empty}
</svg>
`;
  return { svg, width, height };
}
