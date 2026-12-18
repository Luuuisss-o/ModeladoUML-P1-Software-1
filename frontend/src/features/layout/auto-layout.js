// Layered (Sugiyama-style) auto-layout for UML class diagrams. Pure logic: no React or DOM.
// Parents go above children, wholes above parts, association sources above targets.
export const LAYOUT_OPTIONS = { origin: 80, gapX: 90, gapY: 110, componentGap: 160, maxRowWidth: 2600, sweeps: 8 };

const STRONG = new Set(["inheritance", "composition", "aggregation"]);
const number = (value, fallback) => (Number.isFinite(Number(value)) && Number(value) > 0 ? Number(value) : fallback);
const list = (value) => (Array.isArray(value) ? value : []);

export function classSize(item, dimensions = {}) {
  return {
    width: number(dimensions?.width, 210),
    height: number(dimensions?.height, 47 + 16 + list(item?.attributes).length * 26 + 16 + list(item?.methods).length * 26),
  };
}

// Returns [upper, lower] class ids for a relation, or null when it cannot order two classes.
export function hierarchyEdge(relation) {
  const source = relation?.source_id, target = relation?.target_id;
  if (!source || !target || String(source) === String(target)) return null;
  return relation.type === "inheritance" ? [target, source] : [source, target];
}

function reaches(adjacency, from, to) {
  const stack = [from], seen = new Set();
  while (stack.length) {
    const node = stack.pop();
    if (node === to) return true;
    if (seen.has(node)) continue;
    seen.add(node);
    stack.push(...(adjacency.get(node) || []));
  }
  return false;
}

function components(ids, neighbors) {
  const seen = new Set(), groups = [];
  for (const id of ids) {
    if (seen.has(id)) continue;
    const group = [], queue = [id];
    seen.add(id);
    while (queue.length) {
      const node = queue.shift();
      group.push(node);
      for (const next of neighbors.get(node)) if (!seen.has(next)) { seen.add(next); queue.push(next); }
    }
    groups.push(group);
  }
  return groups;
}

function layoutComponent(nodes, edges, neighbors, sizes, options) {
  // Acyclic subset of edges: strong relations first, so a cycle drops an association instead of a generalization.
  const adjacency = new Map(nodes.map((id) => [id, []]));
  for (const [upper, lower] of edges) if (!reaches(adjacency, lower, upper)) adjacency.get(upper).push(lower);
  // Longest-path layering, in topological order.
  const layer = new Map(), indegree = new Map(nodes.map((id) => [id, 0])), topological = [];
  for (const targets of adjacency.values()) for (const id of targets) indegree.set(id, indegree.get(id) + 1);
  const queue = nodes.filter((id) => indegree.get(id) === 0);
  queue.forEach((id) => layer.set(id, 0));
  while (queue.length) {
    const node = queue.shift();
    topological.push(node);
    for (const next of adjacency.get(node)) {
      layer.set(next, Math.max(layer.get(next) ?? 0, layer.get(node) + 1));
      indegree.set(next, indegree.get(next) - 1);
      if (indegree.get(next) === 0) queue.push(next);
    }
  }
  // Pull each class down next to its closest child, so a lone "whole" does not float at the top with a long edge.
  for (const id of topological.slice().reverse()) {
    const children = adjacency.get(id);
    if (children.length) layer.set(id, Math.max(layer.get(id), Math.min(...children.map((child) => layer.get(child))) - 1));
  }
  // Edges spanning several levels get placeholder nodes, which reserve a lane and keep ordering accurate.
  const width = new Map(nodes.map((id) => [id, sizes.get(id).width])), up = new Map(nodes.map((id) => [id, []])), down = new Map(nodes.map((id) => [id, []]));
  let placeholders = 0;
  const seen = new Set();
  for (const [first, second] of edges) {
    const [upper, lower] = layer.get(first) <= layer.get(second) ? [first, second] : [second, first];
    const key = `${upper}>${lower}`;
    if (layer.get(upper) === layer.get(lower) || seen.has(key)) continue;
    seen.add(key);
    let previous = upper;
    for (let level = layer.get(upper) + 1; level <= layer.get(lower); level += 1) {
      const current = level === layer.get(lower) ? lower : `\u0000lane${placeholders++}`;
      if (current !== lower) { layer.set(current, level); width.set(current, PLACEHOLDER_WIDTH); up.set(current, []); down.set(current, []); }
      down.get(previous).push(current);
      up.get(current).push(previous);
      previous = current;
    }
  }
  const real = (id) => sizes.has(id) && !String(id).startsWith("\u0000");
  const rows = [];
  for (const id of [...nodes, ...[...layer.keys()].filter((id) => !real(id))]) (rows[layer.get(id)] ||= []).push(id);
  const levels = rows.filter(Boolean);
  // Barycenter sweeps (down using parents, up using children) reduce crossings deterministically.
  const order = new Map();
  levels.forEach((row) => row.forEach((id, position) => order.set(id, position)));
  const barycenter = (ids, fallback) => (ids.length ? ids.reduce((sum, other) => sum + fallback(other), 0) / ids.length : null);
  for (let sweep = 0; sweep < options.sweeps; sweep += 1) {
    const downward = sweep % 2 === 0, sequence = downward ? levels.slice(1) : levels.slice(0, -1).reverse();
    for (const row of sequence) {
      const center = new Map(row.map((id) => [id, barycenter((downward ? up : down).get(id), (other) => order.get(other)) ?? order.get(id)]));
      row.sort((a, b) => center.get(a) - center.get(b) || order.get(a) - order.get(b));
      row.forEach((id, position) => order.set(id, position));
    }
  }
  // Horizontal placement: move toward the neighbors' centers while keeping order and spacing.
  const gap = (a, b) => (real(a) && real(b) ? options.gapX : PLACEHOLDER_GAP);
  const x = new Map();
  for (const row of levels) row.reduce((left, id, position) => { const start = position ? left + gap(row[position - 1], id) : 0; x.set(id, start); return start + width.get(id); }, 0);
  const centerOf = (id) => x.get(id) + width.get(id) / 2;
  for (let pass = 0; pass < options.sweeps; pass += 1) {
    const downward = pass % 2 === 0, sequence = downward ? levels.slice(1) : levels.slice(0, -1).reverse();
    for (const row of sequence) {
      const wanted = row.map((id) => { const target = barycenter((downward ? up : down).get(id), centerOf); return target === null ? x.get(id) : target - width.get(id) / 2; });
      // Left-to-right and right-to-left packing, averaged, then made non-overlapping again.
      const fromLeft = [], fromRight = [];
      row.forEach((id, i) => { fromLeft[i] = i ? Math.max(wanted[i], fromLeft[i - 1] + width.get(row[i - 1]) + gap(row[i - 1], id)) : wanted[i]; });
      for (let i = row.length - 1; i >= 0; i -= 1) fromRight[i] = i < row.length - 1 ? Math.min(wanted[i], fromRight[i + 1] - width.get(row[i]) - gap(row[i], row[i + 1])) : wanted[i];
      row.forEach((id, i) => { const average = (fromLeft[i] + fromRight[i]) / 2; x.set(id, i ? Math.max(average, x.get(row[i - 1]) + width.get(row[i - 1]) + gap(row[i - 1], id)) : average); });
    }
  }
  const minX = Math.min(...[...x.values()]);
  const positions = {};
  let y = 0, right = 0;
  for (const row of levels) {
    for (const id of row) if (real(id)) { positions[id] = { x: x.get(id) - minX, y }; right = Math.max(right, x.get(id) - minX + width.get(id)); }
    y += Math.max(0, ...row.filter(real).map((id) => sizes.get(id).height)) + options.gapY;
  }
  return { positions, width: right, height: y - options.gapY };
}

const PLACEHOLDER_WIDTH = 24, PLACEHOLDER_GAP = 36;

// Returns { [classId]: { x, y } } with integer, non-negative coordinates for every class.
export function autoLayout(diagram, classDimensions = {}, overrides = {}) {
  const options = { ...LAYOUT_OPTIONS, ...overrides };
  // Start from the current reading order (top to bottom, left to right) so the result stays familiar.
  const classes = list(diagram?.classes).filter((item) => item?.id).slice().sort((a, b) => Number(a.y) - Number(b.y) || Number(a.x) - Number(b.x));
  const ids = classes.map((item) => item.id), known = new Set(ids);
  const sizes = new Map(classes.map((item) => [item.id, classSize(item, classDimensions[item.id])]));
  const neighbors = new Map(ids.map((id) => [id, []]));
  const strong = [], weak = [];
  const link = (upper, lower, strength) => {
    if (!known.has(upper) || !known.has(lower) || upper === lower) return;
    (strength ? strong : weak).push([upper, lower]);
    neighbors.get(upper).push(lower);
    neighbors.get(lower).push(upper);
  };
  for (const relation of list(diagram?.relations)) {
    const edge = hierarchyEdge(relation);
    if (edge) link(edge[0], edge[1], STRONG.has(relation.type));
    // The association class hangs below both ends of its relation.
    if (relation?.association_class_id) { link(relation.source_id, relation.association_class_id, false); link(relation.target_id, relation.association_class_id, false); }
  }
  const groups = components(ids, neighbors);
  const connected = groups.filter((group) => group.length > 1).sort((a, b) => b.length - a.length);
  const isolated = groups.filter((group) => group.length === 1).map(([id]) => id);
  const blocks = connected.map((group) => {
    const members = new Set(group);
    return layoutComponent(group, [...strong, ...weak].filter(([upper]) => members.has(upper)), neighbors, sizes, options);
  });
  // Isolated classes become one grid block after the connected groups.
  if (isolated.length) {
    const columns = Math.max(1, Math.ceil(Math.sqrt(isolated.length))), cellWidth = Math.max(...isolated.map((id) => sizes.get(id).width)) + options.gapX;
    const positions = {}, rowHeights = [];
    isolated.forEach((id, position) => { const row = Math.floor(position / columns); rowHeights[row] = Math.max(rowHeights[row] || 0, sizes.get(id).height); });
    isolated.forEach((id, position) => {
      const row = Math.floor(position / columns);
      positions[id] = { x: (position % columns) * cellWidth, y: rowHeights.slice(0, row).reduce((sum, value) => sum + value + options.gapY, 0) };
    });
    blocks.push({ positions, width: columns * cellWidth - options.gapX, height: rowHeights.reduce((sum, value) => sum + value, 0) + options.gapY * (rowHeights.length - 1) });
  }
  // Pack blocks left to right, wrapping into rows.
  const result = {};
  let x = 0, y = 0, rowHeight = 0;
  for (const block of blocks) {
    if (x > 0 && x + block.width > options.maxRowWidth) { x = 0; y += rowHeight + options.componentGap; rowHeight = 0; }
    for (const [id, point] of Object.entries(block.positions)) result[id] = { x: Math.round(options.origin + x + point.x), y: Math.round(options.origin + y + point.y) };
    x += block.width + options.componentGap;
    rowHeight = Math.max(rowHeight, block.height);
  }
  return result;
}

// Only the classes whose position actually changes, as [{ id, x, y, previous: { x, y } }].
export function layoutChanges(diagram, positions) {
  return list(diagram?.classes).flatMap((item) => {
    const next = positions[item.id];
    if (!next || (Math.round(Number(item.x)) === next.x && Math.round(Number(item.y)) === next.y)) return [];
    return [{ id: item.id, x: next.x, y: next.y, previous: { x: Math.max(0, Math.round(Number(item.x) || 0)), y: Math.max(0, Math.round(Number(item.y) || 0)) } }];
  });
}
