// Algoritmo de carriles para dibujar el árbol de commits.
// Recibe los commits en orden (más reciente primero) y devuelve, por fila,
// el carril del nodo, su color y los segmentos que bajan hasta la fila siguiente.
const GRAPH_COLORS = ['#5b9cff', '#3fbf7f', '#e3a33b', '#c678dd', '#f0616d', '#2ec4c4', '#e6d36b', '#ff8a5c', '#8fa7ff', '#a3d977'];

function layoutGraph(commits) {
  const lanes = [];      // hash esperado en cada carril (o null)
  const laneColor = [];
  let nextColor = 0;
  const rows = [];

  const freeLane = () => { const i = lanes.indexOf(null); return i === -1 ? lanes.length : i; };
  const newColor = () => GRAPH_COLORS[nextColor++ % GRAPH_COLORS.length];

  for (const c of commits) {
    let lane = lanes.indexOf(c.hash);
    if (lane === -1) { lane = freeLane(); lanes[lane] = c.hash; laneColor[lane] = newColor(); }
    // Otros carriles que también esperaban este commit terminan aquí (ramas que salen de él).
    for (let k = 0; k < lanes.length; k++) if (k !== lane && lanes[k] === c.hash) lanes[k] = null;
    const color = laneColor[lane];
    lanes[lane] = null;

    const fromNode = [];     // carriles que nacen en este nodo: [carril, ¿nuevo?]
    c.parents.forEach((p, i) => {
      let pl = lanes.indexOf(p);
      if (pl !== -1) { fromNode.push([pl, false]); return; }       // el padre ya tiene carril: línea de fusión
      if (i === 0) { lanes[lane] = p; pl = lane; }                    // primer padre: continúa el carril
      else { pl = freeLane(); lanes[pl] = p; laneColor[pl] = newColor(); }
      fromNode.push([pl, true]);
    });
    while (lanes.length && lanes[lanes.length - 1] === null) { lanes.pop(); }
    rows.push({ lane, color, fromNode, after: lanes.slice(), colors: laneColor.slice(0, lanes.length) });
  }

  // Segmentos entre la fila r y la r+1.
  let maxLanes = 1;
  for (let r = 0; r < rows.length; r++) {
    const row = rows[r];
    const next = commits[r + 1];
    const nextLane = next ? rows[r + 1].lane : -1;
    const born = new Set(row.fromNode.filter(f => f[1]).map(f => f[0]));
    const segs = [];
    const target = k => (next && row.after[k] === next.hash ? nextLane : k);
    row.after.forEach((h, k) => {
      if (h === null) return;
      segs.push({ from: born.has(k) ? row.lane : k, to: target(k), color: row.colors[k], end: !next });
    });
    for (const [pl, isNew] of row.fromNode) {
      if (!isNew) segs.push({ from: row.lane, to: target(pl), color: row.colors[pl], end: !next });
    }
    row.segs = segs;
    maxLanes = Math.max(maxLanes, row.lane + 1, row.after.length);
  }
  return { rows, maxLanes };
}

window.layoutGraph = layoutGraph;
window.GRAPH_COLORS = GRAPH_COLORS;
