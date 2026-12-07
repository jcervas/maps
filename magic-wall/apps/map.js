/* The map app: national races, drill into a state, read a race.
 *
 * What P0 wires together. The view knows nothing about elections and the
 * store knows nothing about drawing; this is the piece that joins them, and
 * it is the one that should be read to understand how a new app would be
 * written.
 */
import { createView } from "../core/view.js";
import { loadTopo, dissolveBy, indexBy } from "../core/geo.js";
import { getJSON } from "../core/fetch.js";
import { stateProjection, fitProjection } from "../core/projection.js";
import { innerPoint } from "../core/geom.js";
import { layoutLabels, drawLabels, relaxLabels } from "../core/labels.js";
import { theme, onThemeChange } from "../core/theme.js";
import { ago } from "../data/freshness.js";
import { stateName } from "../data/states.js";
import { ballotText, createControlStrip, delegationStripHTML, ensureStyles, fitPopularIn } from "./seatbar.js";
import { CHAMBER_TITLES, ALL_CHAMBERS } from "../data/seats.js";
import { ratingFor, legLabel, ratingSource, parseRating, RATINGS, LEG_RATINGS } from "../data/ratings.js";
import { DISTRICT_PRES_2024 } from "../data/district_pres.js";
import { PRES_2024_CD_TWOPARTY } from "../data/pres_2024_cd_votes.js";

/* A district's PVI, Cook's formula on one election: its share of the 2024
 * two-party presidential vote for Harris less the nation's, in points,
 * rounded; "EVEN" under half a point. The nation's is the official count
 * (FEC: Harris 75,017,613, Trump 77,302,580). The district's is the estimate
 * in data/district_pres.js, from Dave's Redistricting App on the 2026
 * lines. Not the Cook Political Report's PVI, which weights 2024
 * and 2020 together; the readout says so. */
const NATION_D_2024 = 75017613 / (75017613 + 77302580);

/* Same-party races -- California's top two, D against D or R against R --
 * colored by candidate (the user, November 9: "CA-04 is an example"). The
 * race's leader keeps the party's color; the runner-up has one of their
 * own, the same in every county: teal against a Democrat, orange against
 * a Republican, neither read as the other party nor as an independent's
 * purple. Steps lightest to strongest, matched by eye to --ramp-steps; a
 * theme can set --alt-dem-steps / --alt-rep-steps (wall.css) to override. */
const ALT_STEPS = {
  dem: ["#d5efec", "#8fd0c8", "#3ea69c", "#0e7c74"],
  rep: ["#fde3c6", "#f7b56d", "#ec8b2b", "#c76800"],
};
export function districtPVI(id) {
  const v = DISTRICT_PRES_2024[id];
  if (!v || !(v[0] + v[1])) return null;
  const d = Math.round(100 * (v[0] / (v[0] + v[1]) - NATION_D_2024));
  return d === 0 ? "EVEN" : `${d > 0 ? "D" : "R"}+${Math.abs(d)}`;
}
const PVI_NOTE = "PVI: the district's 2024 presidential vote against the nation's, " +
  "from Dave's Redistricting App. Not Cook's PVI, which also weights 2020.";
const PVI_SHORT = "PVI: 2024 vote vs. the nation, from Dave's Redistricting App.";

// Canvas text follows the broadcast type scale (theme().scale: 1, 1.5, 2):
// 12 px is a laptop size and unreadable on a wall seen from across a room.
const FONT = (weight, px) =>
  `${weight} ${Math.round(px * (theme().scale || 1))}px "Libre Franklin", Helvetica, Arial, sans-serif`;

// Margin and swing both get the diverging ramp, at different clamps: a county
// margin runs to ±100 and is unreadable clamped there, while a swing of 15
// points is enormous. Clamping is a claim about what counts as a lot, so the
// numbers are here rather than buried in a scale.
const MARGIN_CLAMP = 40;
const SWING_CLAMP = 15;
// Raw lead is votes, so what counts as a lot depends on what is being
// colored: 100,000 votes is Philadelphia's whole margin and a fraction of
// California's. The ramp is square-root, so a county lead of a few hundred
// stays pale and the places the votes come from are the ones that are dark.
const LEAD_CLAMP_UNIT = 100000;
const LEAD_CLAMP_STATE = 1000000;
// Turnout against a baseline: a midterm runs 60-75% of a presidential year,
// a presidential year runs close to 100%. Clamped a little above parity so
// that the interesting range is not squashed into the bottom of the ramp.
const TURNOUT_CLAMP = 1.2;
// Partisan colors are classes with round breaks a viewer can read off the
// key -- a county is "R+10 to 20", not some fraction of the way along a
// blend. White is an exact tie and nothing else: R+0.3 is still a Republican
// lead and is drawn light red. Margin has three classes a side, 0-10, 10-20
// and 20+ (the user, November 9); the others have four breaks, five classes
// a side, one more than the four colors a side in --ramp-steps (wall.css).
// partisanClasses respreads the theme's steps to the count. The clamps above
// are only for a theme without steps, which falls back to the blend.
const BREAKS = {
  margin: [10, 20],
  swing: [2, 5, 10, 15],
  leadUnit: [1000, 5000, 25000, 100000],
  leadState: [10000, 50000, 250000, 1000000],
};

/* The color variables, in rail order. `seq` ones are not partisan and must
 * not use the red-blue ramp: a county 90% reported is not "very blue". */
export const VARIABLES = [
  { key: "margin", label: "Margin" },
  { key: "lead", label: "Raw lead" },
  { key: "reporting", label: "Reporting", seq: true },
  { key: "swing", label: "Swing" },
  { key: "turnout", label: "Turnout", seq: true },
  // Against the pre-election ratings (data/ratings.js), 2026 races only.
  { key: "rating", label: "Rating" },
  { key: "vsrating", label: "vs. Rating" },
];

/* Who the party keys of a baseline file were. Baseline files carry votes by
 * party and no candidates (docs/schema.md §5), and "Democratic 48.3%" on a
 * presidential map is a worse readout than the name. */
const BASELINE_NAMES = {
  "pres-2024": { dem: "Kamala Harris", rep: "Donald Trump" },
  "pres-2020": { dem: "Joe Biden", rep: "Donald Trump" },
};

/* National race modes that are drawn from a baseline file at its own tier,
 * rather than state by state from results files. Statewide modes (Senate,
 * governor, per cycle) are generated from the registry in raceModes(), so a
 * cycle that appears in the registry appears in the switcher. */
const FIXED_MODES = [
  { key: "pres-2024", label: "President 2024", baseline: "pres-2024", office: "president", cycle: "2024" },
  { key: "pres-2020", label: "President 2020", baseline: "pres-2020", office: "president", cycle: "2020" },
  { key: "house-2024", label: "House 2024", baseline: "house-2024", office: "house", cycle: "2024" },
  // Live, district by district: each district is colored from its own
  // results file (2026-house-pa-07), drawn on the 2024 shapes it borrows
  // from house-2024. States that drew new lines for 2026 are not drawn as
  // districts at all -- see redrawn.
  { key: "house-2026", label: "House 2026", geometry: "house-2024", office: "house", cycle: "2026",
    districts: true },
];
// Secretary of State (race key "sos", 2026-sos-<st>): a statewide race like
// governor, from the same state feeds, in the 26 states that elect one.
const STATEWIDE_OFFICES = ["senate", "governor", "secretary-of-state"];
const OFFICE_RANK = { president: 0, senate: 1, governor: 2, house: 3, "secretary-of-state": 4,
                      "state-house": 5, "state-senate": 6 };
const OFFICE_LABEL = { president: "President", senate: "Senate", governor: "Governor", house: "House",
                       "secretary-of-state": "Secretary of State",
                       "state-house": "State House", "state-senate": "State Senate" };
// A legislature's race is one file whose units are its districts (adapters/
// pa_leg.py): picked inside the state from the Race menu, never a national
// mode or a state's default race, and read out as seats rather than votes.
const LEGISLATURE = new Set(["state-house", "state-senate"]);
/* The phone's national map, after the user's redrawn-districts explorer
 * (buildPanels there): the country is wide and a phone is tall, so fitted
 * whole it is a third of the screen high with everything too small to aim
 * at. Cut in two at state lines -- the western borders of Minnesota, Iowa,
 * Missouri, Arkansas and Louisiana -- and stacked east above west (where
 * most of the close seats are, so what a reader meets first), each half
 * fitted to the full width, it draws about twice the size. Alaska and Hawaii
 * ride in the western half, at its lower left, as the composite puts them. */
const SPLIT_EAST = new Set(["AL", "AR", "CT", "DC", "DE", "FL", "GA", "IA", "IL", "IN", "KY", "LA", "MA",
  "MD", "ME", "MI", "MN", "MO", "MS", "NC", "NH", "NJ", "NY", "OH", "PA", "RI", "SC", "TN", "VA", "VT",
  "WI", "WV"]);
const SPLIT_GAP = 0.05;           // between the halves, as a share of the width

/* The two halves as one projection, so every layer, label, hit test and
 * cached path works on it unchanged: each half is its own geoAlbersUsa,
 * fitted to the same width and laid one under the other, and the whole is
 * k * layout + t, which is what the view's path cache assumes of a refit.
 * A shape goes to the half its state is in, decided once per polygon from a
 * point inside it -- never per vertex, or a county on the cut would send its
 * border to the other half and draw a spike across the screen. */
function halvesProjection(states) {
  const fc = (fs) => ({ type: "FeatureCollection", features: fs });
  const east = states.filter((f) => SPLIT_EAST.has(f.properties.id));
  const west = states.filter((f) => !SPLIT_EAST.has(f.properties.id));
  const W0 = 1000;
  const pe = d3.geoAlbersUsa().fitWidth(W0, fc(east));
  const be = d3.geoPath(pe).bounds(fc(east));
  pe.translate([pe.translate()[0] - be[0][0], pe.translate()[1] - be[0][1]]);
  const pw = d3.geoAlbersUsa().fitWidth(W0, fc(west));
  const bw = d3.geoPath(pw).bounds(fc(west));
  pw.translate([pw.translate()[0] - bw[0][0],
                pw.translate()[1] - bw[0][1] + (be[1][1] - be[0][1]) + SPLIT_GAP * W0]);

  // Which half a point is in: the state whose outline holds it, by box then
  // by ray casting on lon/lat (planar is plenty inside one state).
  const rings = [];
  for (const f of states) {
    const g = f.geometry;
    if (!g) continue;
    const polys = g.type === "Polygon" ? [g.coordinates] : g.type === "MultiPolygon" ? g.coordinates : [];
    for (const poly of polys) {
      const ring = poly[0];
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (const [x, y] of ring) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
      rings.push({ x0, y0, x1, y1, ring, east: SPLIT_EAST.has(f.properties.id) });
    }
  }
  const inside = (ring, x, y) => {
    let c = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i], [xj, yj] = ring[j];
      if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) c = !c;
    }
    return c;
  };
  const isEast = (x, y) => {
    for (const r of rings) {
      if (x < r.x0 || x > r.x1 || y < r.y0 || y > r.y1) continue;
      if (inside(r.ring, x, y)) return r.east;
    }
    // In no state's outline (a bay, a generalized coast): by longitude.
    return x > -95.5 && x < -60;
  };
  // A point inside a ring: the middle of the first stretch a horizontal
  // line through its middle crosses.
  const interior = (ring) => {
    let y0 = Infinity, y1 = -Infinity;
    for (const p of ring) { if (p[1] < y0) y0 = p[1]; if (p[1] > y1) y1 = p[1]; }
    const y = (y0 + y1) / 2;
    const xs = [];
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i], [xj, yj] = ring[j];
      if ((yi > y) !== (yj > y)) xs.push((xj - xi) * (y - yi) / (yj - yi) + xi);
    }
    xs.sort((a, b) => a - b);
    return xs.length >= 2 ? [(xs[0] + xs[1]) / 2, y] : ring[0];
  };

  let k = 1, tx = 0, ty = 0;
  const half = (east) => (east ? pe : pw);
  const P = (ll) => {
    const q = half(isEast(ll[0], ll[1]))(ll);
    return q && [q[0] * k + tx, q[1] * k + ty];
  };
  P.invert = ([x, y]) => {
    const u = [(x - tx) / k, (y - ty) / k];
    const e = pe.invert(u);
    if (e && isEast(e[0], e[1])) return e;
    return pw.invert(u);
  };
  P.scale = (v) => (v === undefined ? k : (k = v, P));
  P.translate = (v) => (v === undefined ? [tx, ty] : ([tx, ty] = v, P));
  P.stream = (out) => {
    const sink = {
      point(x, y) { out.point(x * k + tx, y * k + ty); },
      lineStart() { out.lineStart(); }, lineEnd() { out.lineEnd(); },
      polygonStart() { out.polygonStart(); }, polygonEnd() { out.polygonEnd(); },
      sphere() { if (out.sphere) out.sphere(); },
    };
    const se = pe.stream(sink), sw = pw.stream(sink);
    const replay = (s, lines) => { for (const l of lines) { s.lineStart(); for (const [x, y] of l) s.point(x, y); s.lineEnd(); } };
    let poly = null, line = null;
    return {
      polygonStart() { poly = []; },
      polygonEnd() {
        const s = poly.length && isEast(...interior(poly[0])) ? se : sw;
        s.polygonStart(); replay(s, poly); s.polygonEnd();
        poly = null;
      },
      lineStart() { line = []; },
      lineEnd() {
        if (poly) poly.push(line);
        else if (line.length) replay(isEast(...line[line.length >> 1]) ? se : sw, [line]);
        line = null;
      },
      point(x, y) {
        if (line) line.push([x, y]);
        else (isEast(x, y) ? se : sw).point(x, y);
      },
      sphere() {},
    };
  };
  // Height over width of the two halves laid out, for sizing the stage.
  P.aspect = (bw[1][1] - bw[0][1] + be[1][1] - be[0][1] + SPLIT_GAP * W0) / W0;
  // Where the box's top really is: under the menus over the map, which the
  // view's own refit does not know about (set by the map, see halvesProj).
  P.top = null;
  P.fitExtent = (E, obj) => {
    k = 1; tx = 0; ty = 0;
    const [[bx0, by0], [bx1, by1]] = d3.geoPath(P).bounds(obj);
    const y0 = Math.max(E[0][1], P.top ? P.top() : 0);
    const w = E[1][0] - E[0][0], h = E[1][1] - y0;
    k = Math.min(w / (bx1 - bx0), h / (by1 - by0));
    tx = E[0][0] + (w - k * (bx1 - bx0)) / 2 - k * bx0;
    // At the top of the box, not in its middle: the halves are width-bound
    // and belong right under the menus. Every fit lands there this way,
    // the view's own refit on a resize included, rather than centered until
    // fitClear moves it up (a band of blank screen over the map meanwhile).
    ty = y0 - k * by0;
    return P;
  };
  return P;
}

// Each map's radio menus (Shapes, Races, Seats) get names of their own: a
// split screen has two maps.
let radioGroups = 0;
// The tiers a district carries a number on, inside a state.
const DISTRICT_TIERS = new Set(["cd", "district", "senate-district"]);

/* The files the map draws from. A split panel is handed the same bundle
 * rather than parsing the same TopoJSON a second time. Only what the default
 * view draws is fetched up front: the counties (every state outline is
 * dissolved from them), the basemap and both sets of congressional lines
 * (House 2026 draws the 2026 lines where a state redrew and the 2024 lines
 * everywhere else). The rest waits until a view needs it (the user,
 * November 26: "Can things load as needed instead?"): see LAZY_GEO. */
async function loadBundle(base) {
  const [counties, basemap, congress, congress26, house, holdovers, expected, candidates] =
    await Promise.all([
    loadTopo(`${base}/geo/counties.topojson`),
    loadTopo(`${base}/geo/nation-states.topojson`),
    // Optional, and the House mode is offered only when both the
    // districts and their baseline arrived.
    loadTopo(`${base}/geo/congress.topojson`).catch(() => ({ districts: [] })),
    // The 2026 lines (scripts/build_geo_2026.sh), for House 2026 in the
    // states that redrew. Optional: without it those states are crosshatched.
    loadTopo(`${base}/geo/congress-2026.topojson`).catch(() => ({ districts: [] })),
    getJSON(`${base}/baselines/house-2024.json`, { cache: "no-store" }, { optional: true }).catch(() => null),
    // The 2026 seats up, which the boards keep; only read here, to tell
    // a race with no feed from a state with no race.
    getJSON(`${base}/data/reference/holdovers_2026.json`, { cache: "no-store" }, { optional: true }).catch(() => null),
    // Every 2026 race and whether a feed stands behind it (scripts/expected.py).
    // Optional: without it a race with no file falls back to the seat list.
    getJSON(`${base}/registry/expected_2026.json`, { cache: "no-store" }, { optional: true }).catch(() => null),
    // Who is on the 2026 ballot, read off Wikipedia (scripts/candidates_wiki.py),
    // for a race with no results file yet. Optional.
    getJSON(`${base}/registry/candidates_2026.json`, { cache: "no-store" }, { optional: true }).catch(() => null),
  ]);
  return { base, counties, basemap, congress, congress26, house, holdovers, expected, candidates, parts: {} };
}

/* Fetched the first time a view asks (part()), once per bundle, so a split
 * panel shares them. Each is optional: a missing file costs that view its
 * shapes (the state draws whole, or as counties), never the wall.
 *   towns   New England's towns, for a race reported by town
 *   house   state house districts: Pennsylvania's and West Virginia's seats,
 *           and Alaska's reporting units
 *   senate  state senate districts (Pennsylvania, West Virginia)
 *   places  city and town names, inside a state and in a district's readout
 *   carto-* the equal-size cartogram (scripts/build_cartogram.py), only on
 *           Cartogram: its national layout, then each chamber's cells when a
 *           state, or a legislature, is drawn on it */
const LAZY_GEO = {
  towns: (base) => loadTopo(`${base}/geo/towns.topojson`).catch(() => ({ towns: [] })),
  house: (base) => loadTopo(`${base}/geo/state-house.topojson`).catch(() => ({ districts: [] })),
  senate: (base) => loadTopo(`${base}/geo/state-senate.topojson`).catch(() => ({ districts: [] })),
  places: (base) => getJSON(`${base}/geo/places.json`, {}, { optional: true }).catch(() => null),
  "carto-nat": (base) => loadTopo(`${base}/geo/cartogram/national.topojson`).catch(() => null),
  "carto-cd": (base) => loadTopo(`${base}/geo/cartogram/congress.topojson`).catch(() => ({ districts: [] })),
  "carto-cd26": (base) => loadTopo(`${base}/geo/cartogram/congress-2026.topojson`).catch(() => ({ districts: [] })),
  "carto-house": (base) => loadTopo(`${base}/geo/cartogram/state-house.topojson`).catch(() => ({ districts: [] })),
  "carto-senate": (base) => loadTopo(`${base}/geo/cartogram/state-senate.topojson`).catch(() => ({ districts: [] })),
};
function bundlePart(b, key) {
  if (!b.parts[key]) b.parts[key] = LAZY_GEO[key](b.base);
  return b.parts[key];
}
function groupByState(feats) {
  const m = new Map();
  for (const f of feats) {
    const st = f.properties.state;
    if (!m.has(st)) m.set(st, []);
    m.get(st).push(f);
  }
  return m;
}
// The states that report by town (geo/towns.topojson).
const TOWN_STATES = new Set(["CT", "MA", "ME", "NH", "RI", "VT"]);

/* The 2026 precinct files (geo/precincts-2026, scripts/build_precincts_2026.py),
 * shared by a split screen's panels: url -> { st, v, waiters }, v undefined
 * while loading and null if it failed. Only the two states drawn most
 * recently are kept, so going on to other states lets them go. */
const PCT_FILES = new Map();
let pctRecent = [];
function pctFile(url, st, load, done) {
  let e = PCT_FILES.get(url);
  if (!e) {
    e = { st, v: undefined, waiters: new Set() };
    PCT_FILES.set(url, e);
    const entry = e;
    load(url).then((d) => { entry.v = d || null; }, () => { entry.v = null; })
      .then(() => { const w = [...entry.waiters]; entry.waiters.clear(); for (const fn of w) fn(); });
  }
  if (e.v === undefined && done) e.waiters.add(done);
  return e.v;
}
function pctPeek(url) {
  const e = PCT_FILES.get(url);
  return e ? e.v : undefined;
}
function pctKeep(st) {
  if (pctRecent[pctRecent.length - 1] === st) return;
  pctRecent = [...pctRecent.filter((x) => x !== st), st].slice(-2);
  for (const [u, e] of PCT_FILES) if (e.st && !pctRecent.includes(e.st)) PCT_FILES.delete(u);
}

/* The same counties and districts at full 1:500,000 detail, for inside a
 * state (scripts/build_geo.sh). The national files are thinned to 15% of
 * their vertices so that all 3,144 counties redraw quickly; inside a state
 * only its own units draw, so they can afford every vertex. Fetched once per
 * bundle, after the wall is up, so the first frame never waits on 11 MB; until
 * it lands a state draws from the national file. */
function loadDetail(b) {
  if (!b.detail) {
    b.detail = Promise.all([
      getJSON(`${b.base}/geo/detail/counties.topojson`),
      getJSON(`${b.base}/geo/detail/congress.topojson`).catch(() => null),
      getJSON(`${b.base}/geo/detail/congress-2026.topojson`).catch(() => null),
    ]).then(([counties, congress, congress26]) => ({
      counties: packTopo(counties), congress: congress && packTopo(congress), congress26: congress26 && packTopo(congress26),
    })).catch(() => null);                    // a missing file costs detail, not the wall
  }
  return b.detail;
}

/* The full-detail geometry, held compact (the user's Chrome reloaded the
 * wall for its memory, November 10). The three files are 1.5 million
 * points; kept as GeoJSON for every state at once, beside their parsed
 * topologies, they were about 170 MB of heap for as long as the page was
 * open. Now each file's arcs are packed into typed arrays (about 12 MB),
 * a state's features are built from them when that state is drawn, and
 * only the last few states' are kept, so the view's Path2D cache (a
 * WeakMap on the features) lets the rest go with them. */
const DETAIL_KEEP = 3;
function packTopo(topo) {
  const arcs = topo.arcs.map((a) => {
    const t = new Int32Array(a.length * 2);
    for (let i = 0; i < a.length; i++) { t[2 * i] = a[i][0]; t[2 * i + 1] = a[i][1]; }
    return t;
  });
  const name = Object.keys(topo.objects)[0];
  // Only these outlive the call: the parsed file is let go.
  const transform = topo.transform;
  const byState = new Map();
  for (const g of topo.objects[name].geometries) {
    const st = g.properties && g.properties.state;
    if (!byState.has(st)) byState.set(st, []);
    byState.get(st).push(g);
  }
  const cache = new Map();            // state -> { feats, outline }, least recent first
  /** A topology with only these geometries' arcs unpacked. */
  function mini(geoms) {
    const used = new Set();
    const walk = (a) => { if (typeof a === "number") used.add(a < 0 ? ~a : a); else for (const x of a) walk(x); };
    for (const g of geoms) if (g.arcs) walk(g.arcs);
    const out = new Array(arcs.length);
    for (const i of used) {
      const t = arcs[i], pts = new Array(t.length / 2);
      for (let j = 0; j < pts.length; j++) pts[j] = [t[2 * j], t[2 * j + 1]];
      out[i] = pts;
    }
    return { type: "Topology", transform, arcs: out, objects: {} };
  }
  function entry(st) {
    let e = cache.get(st);
    if (e) { cache.delete(st); cache.set(st, e); return e; }
    const geoms = byState.get(st);
    if (!geoms) return null;
    const t = mini(geoms);
    e = { feats: topojson.feature(t, { type: "GeometryCollection", geometries: geoms }).features, t, geoms, outline: null };
    cache.set(st, e);
    while (cache.size > DETAIL_KEEP) cache.delete(cache.keys().next().value);
    return e;
  }
  return {
    get size() { return byState.size; },
    has: (st) => byState.has(st),
    get: (st) => { const e = entry(st); return e ? e.feats : undefined; },
    /** The state dissolved from these units, landing on their edges. */
    outline(st) {
      const e = entry(st);
      if (!e) return null;
      if (!e.outline) e.outline = topojson.merge(e.t, e.geoms);
      return e.outline;
    },
  };
}

export function createMapApp({ stage, canvas, readout, store, onState, link = null, seats: seatsIn = null }) {
  let geo = null;                 // { counties, towns, nation, cds }
  let countiesByState = new Map();
  let townsByState = new Map();   // the six New England states
  let districtsByState = new Map(); // state house districts: Alaska's reporting units, Pennsylvania's seats
  let senatesByState = new Map();   // state senate districts (Pennsylvania)
  let cdsByState = new Map();     // congressional districts, when the file exists
  let cds26ByState = new Map();   // the same on 2026 lines, see newLines
  let fine = null;                // the same at full detail, once loaded: see loadDetail
  let carto = null;               // the cartogram's national layout, once loaded: see LAZY_GEO
  let unitIndex = new Map();      // every unit id at every tier -> feature
  let stateFeatures = [];
  let focus = null;               // state abbreviation, or null for national
  let raceId = null;              // live race, when one is selected
  let raceAuto = true;            // raceFor's pick, not a reader's (see refresh)
  let modeKey = "pres-2024";      // national race mode, see raceModes()
  let baselineKey = "pres-2024";  // what swing and turnout compare against
  let baselineAuto = true;        // until someone picks one, see autoBaseline
  let variable = "margin";
  let hovered = null;
  let pressed = null;             // under a finger or a held button, outlined at once
  let moving = 0;                 // when a drill-in or -out morph started, or 0
  let pendingTap = null;          // a tap made during that morph, replayed after it
  let pinned = null;              // a tapped unit stays in the readout
  let pinnedAt = null;            // its id, for a split panel that has no such shape
  let lastAside = null;           // the aside's last HTML, so a redraw that changes nothing is skipped
  let lastAsideNode = null;
  let legendOn = true;
  let seatsUp = new Map();        // "2026 senate GA" -> seat, from the holdover file
  let redrawn = new Set();        // states with new House lines for 2026, from the same file
  let expected = new Map();       // "2026 senate GA" -> [expected race], registry/expected_<cycle>.json
  let ballots = new Map();        // race id -> [{name, party, label}], registry/candidates_2026.json
  // A legislature race expected on the ballot but not yet harvested, built
  // from its expected row (scripts/expected.py LEGISLATURES), so it can be
  // picked and drawn as waiting before its first file: Pennsylvania's 2026
  // chambers, whose API returns nothing until votes exist.
  let pending = new Map();        // race id -> race-shaped object
  // What the House and the legislatures are drawn on: the cartogram (the
  // default), the race's own district lines, or, in House 2026, the 2024
  // lines. Remembered per screen. See shapeChoices.
  let shapes = "cartogram";
  try { shapes = localStorage.getItem("mw.shapes") || "cartogram"; } catch (_) { /* private window */ }
  // Cities and towns, biggest first: { byState: st -> [place], byDistrict:
  // "cd24:PA-12" -> [place] }. See adoptPlaces.
  let places = null;
  /* Geometry loaded as views ask (LAZY_GEO): need(key) fetches it once per
   * bundle and takes it into this panel when it lands (partsIn). */
  let partsAsked = new Set();
  let partsIn = new Set();
  let houseFeats = [];              // state house districts, once loaded
  let senateFeats = [];             // state senate districts, once loaded
  let cartoCells = { cd: null, cd26: null, house: null, senate: null };
  let cartoFailed = false;
  function need(key) {
    if (!bundle || partsAsked.has(key)) return;
    partsAsked.add(key);
    const b = bundle;
    bundlePart(b, key).then((d) => { if (bundle === b) takePart(key, d); });
  }
  function indexUnits() {
    unitIndex = new Map([...indexBy(geo.towns), ...indexBy(houseFeats), ...indexBy(senateFeats),
                         ...indexBy(geo.cds), ...geo.countyIndex]);
  }
  function takePart(key, d) {
    partsIn.add(key);
    if (key === "places") {
      if (d) adoptPlaces(d);
      view.render();
      showReadout(hovered || pinned);
      return;
    }
    if (key === "towns") {
      geo.towns = (d && d.towns) || [];
      townsByState = groupByState(geo.towns);
      indexUnits();
    } else if (key === "house") {
      houseFeats = (d && d.districts) || [];
      districtsByState = groupByState(houseFeats);
      indexUnits();
    } else if (key === "senate") {
      senateFeats = (d && d.districts) || [];
      senatesByState = groupByState(senateFeats);
      indexUnits();
    } else if (key === "carto-nat") {
      if (!d) { cartoFailed = true; return; }
      // Its states are states to the pointer and the readout (stateUnder).
      for (const f of d.states || []) f.properties.tier = "state";
      carto = { states: d.states || [], cd2024: d.cd2024 || [], cd2026: d.cd2026 || [] };
    } else if (key.startsWith("carto-")) {
      cartoCells[key.slice(6)] = groupByState((d && d.districts) || []);
    }
    changed();
  }
  /** A tier's units by state, asking for its file the first time. */
  function tierUnits(tier) {
    if (tier === "town") { need("towns"); return townsByState; }
    if (tier === "district") { need("house"); return districtsByState; }
    if (tier === "senate-district") { need("senate"); return senatesByState; }
    return null;
  }

  /** The registry's race, else a pending legislature race. */
  function raceOf(id) {
    return (id && (store.race(id) || pending.get(id))) || null;
  }
  let bundle = null;              // the loaded geometry, shared with a split panel
  let split = null;               // the right-hand panel's map app, in split screen
  let syncing = false;            // a zoom being copied from the other panel
  let titleOn = !!link;           // a split panel names what it shows
  // The card beside the pointer (see updateTip). On by default; the API's
  // setTip turns it off, remembered per screen.
  let tipOn = true;
  try { tipOn = localStorage.getItem("mw.tip") !== "off"; } catch (_) { /* private window */ }

  /* Each map draws into a pane of its own inside the stage, because the view
   * sizes its canvas to whatever it is given to measure: two maps measuring
   * the whole stage would each draw full width, one over the other. One
   * pane at full size is exactly the old layout. */
  const pane = document.createElement("div");
  pane.className = "map-pane";
  pane.style.cssText = "position:absolute;top:0;right:0;bottom:0;left:0;";
  canvas.parentNode.insertBefore(pane, canvas);
  pane.appendChild(canvas);

  /* The first draw waits for the first results (the user, November 10: on
   * load the map drew grey across the whole stage, then recolored and
   * refitted smaller once the seat bar and the Races chip arrived, which
   * read as the map resizing). Until the first poll is in, the pane is laid
   * out but invisible and the aside and the office bar say Loading; then
   * the map is fitted to the overlays it keeps and shown once they have
   * held still for a few frames: one fit, seen once. A split screen's second
   * panel never waits. No grey map at all while loading (the user: "we
   * dont need 'large gray map'"): the stage says Loading, quietly, until the
   * poll is in. A poll that fails counts as in, so a dead feed still ends
   * the wait (and the badge says why). */
  let readyAt = Infinity;
  let loaded = !!link;
  function dataReady() {
    if (loaded) return true;
    const w = typeof window !== "undefined" && window.wall;
    const src = w && w.source;
    const st = src && src.status ? src.status() : null;
    // In once the first poll is, and no race group this view asked for is
    // still on its way (data/poller.js loads results as views ask).
    loaded = !!(st && ((st.ageMs != null && !st.loading) || st.failures > 0));
    if (loaded) {
      readyAt = performance.now();
      requestAnimationFrame(() => { syncButtons(); showReadout(hovered || pinned); view.render(); });
    }
    return loaded;
  }
  let revealed = !!link;
  if (!revealed) {
    pane.style.visibility = "hidden";
    pane.style.opacity = "0";
    const wait = document.createElement("div");
    wait.className = "mw-loading";
    wait.setAttribute("role", "status");
    wait.textContent = "Loading…";
    wait.style.cssText = "position:absolute;top:0;right:0;bottom:0;left:0;display:flex;align-items:center;" +
      "justify-content:center;color:var(--ink-soft);font-size:15px;letter-spacing:.02em;pointer-events:none;";
    pane.parentNode.insertBefore(wait, pane);
    let still = 0;
    const hold = () => {
      if (revealed) return;
      if (!geo || !dataReady()) { still = 0; requestAnimationFrame(hold); return; }
      const t = view.transform;
      fitWatch(t);
      const settledNow = !fitQueued && !morphing() && (t.k !== 1 || t.x !== 0 || t.y !== 0 || boxesSig() === fitSig);
      still = settledNow ? still + 1 : 0;
      // Four still frames; a fit that keeps moving gets two seconds, then shows.
      if (still < 4 && performance.now() - readyAt < 2000) { requestAnimationFrame(hold); return; }
      revealed = true;
      wait.remove();
      pane.style.transition = "opacity 180ms ease-out";
      pane.style.visibility = "";
      pane.style.opacity = "1";
      setTimeout(() => { pane.style.transition = ""; pane.style.opacity = ""; }, 260);
    };
    requestAnimationFrame(hold);
  }

  // The look of the map's own buttons and menus.
  const PILL_CSS = "position:absolute;top:10px;right:10px;z-index:2;font:inherit;font-size:13px;" +
    "padding:6px 10px;border-radius:6px;border:1px solid var(--rule);background:var(--paper);color:var(--ink);cursor:pointer;";

  /* The map's own menus, out of Map options so the choice is always in
   * sight (the user's call): Shapes at the top left, Races at the top right
   * beside Map options, Seats in the control bar. Each is a row of radio
   * buttons, not a button that cycles: House 2026 has three shapes, and a
   * reader should see them all and pick one (the user's call). Native
   * radios sharing a name, so the arrow keys move between them; the name
   * is this map's own, since a split screen has two. The top-left column
   * wraps short of what is at the top right (stackButtons). */
  /* On a phone (a pane under NARROW_W wide), after the user's
   * redrawn-districts explorer: the menus are segmented buttons across the
   * top, a group to a line where they do not fit, the map fits under them, the
   * control bar spans the bottom with the legend above it, and a picked
   * shape's card docks at the bottom rather than over the map's corner.
   * See applyNarrow. */
  const NARROW_W = 600;
  const narrow = () => pane.clientWidth > 0 && pane.clientWidth < NARROW_W;
  if (!document.getElementById("mw-map-narrow")) {
    const st = document.createElement("style");
    st.id = "mw-map-narrow";
    st.textContent = `
:is(.map-pane.narrow, .mw-ctlstrip.narrow) [role=radiogroup] { flex-wrap: nowrap !important; flex: none; padding: 3px !important;
  gap: 2px !important; font-size: 13px !important; max-width: none !important; }
:is(.map-pane.narrow, .mw-ctlstrip.narrow) [role=radiogroup] > span { padding: 0 5px; font-size: 11px; font-weight: 600 !important;
  text-transform: uppercase; letter-spacing: 0.04em; color: var(--ink-soft); }
:is(.map-pane.narrow, .mw-ctlstrip.narrow) [role=radiogroup] label { position: relative; padding: 6px 9px; border-radius: 4px; min-height: 18px; }
:is(.map-pane.narrow, .mw-ctlstrip.narrow) [role=radiogroup] input { position: absolute; opacity: 0; width: 1px; height: 1px; pointer-events: none; }
:is(.map-pane.narrow, .mw-ctlstrip.narrow) [role=radiogroup] label:has(input:checked) { background: var(--ink); color: var(--paper); }
:is(.map-pane.narrow, .mw-ctlstrip.narrow) [role=radiogroup] label:has(input:focus-visible) { outline: 2px solid var(--accent, var(--ink)); }
:is(.map-pane.narrow .mw-ctlstrip, .mw-ctlstrip.narrow) [role=radiogroup] { justify-content: center; }
/* No race for the pressed tab in this state: what is missing, then what the
   map shows instead (modeMissing). */
.mw-nomode { font-size: 12px; line-height: 1.35; font-weight: 600; color: var(--ink); margin: 0 0 6px;
  padding: 0 0 6px; border-bottom: 1px solid var(--rule); }
.mw-nomode span { font-weight: 400; color: var(--ink-soft); }
/* The Shapes switch: Map | track | Cartogram, the side that is on in ink. */
.mw-shapes > span:nth-child(2), .mw-shapes > span:nth-child(4) { color: var(--ink-soft); }
.mw-shapes[data-on="map"] > span:nth-child(2), .mw-shapes[data-on="cartogram"] > span:nth-child(4) { color: var(--ink); font-weight: 600; }
.mw-shapes[data-on="precincts"] > span:nth-child(2), .mw-shapes[data-on="counties"] > span:nth-child(4) { color: var(--ink); font-weight: 600; }
.mw-switch { position: relative; flex: none; width: 40px; height: 22px; padding: 0; margin: 0; border-radius: 999px;
  min-width: 0; min-height: 0;
  border: 1px solid var(--rule); background: color-mix(in srgb, var(--ink) 14%, var(--paper)); cursor: pointer;
  transition: background 0.15s; }
.mw-switch[aria-checked="true"] { background: var(--ink); border-color: var(--ink); }
.mw-switch .mw-knob { position: absolute; top: 2px; left: 2px; width: 16px; height: 16px; border-radius: 50%;
  background: var(--ink-soft); box-shadow: 0 1px 2px rgba(0,0,0,0.35); transition: left 0.15s; }
.mw-switch[aria-checked="true"] .mw-knob { left: 20px; background: var(--paper); }
.mw-switch:focus-visible { outline: 2px solid var(--accent, var(--ink)); outline-offset: 2px; }
.map-pane.narrow .mw-shapes { padding: 5px 10px !important; gap: 10px !important; font-size: 14px !important; }
.map-pane.narrow .mw-shapes > span:first-child { font-size: 11px; font-weight: 600; text-transform: uppercase;
  letter-spacing: 0.04em; color: var(--ink-soft); }
.map-pane.narrow .mw-switch { width: 52px; height: 30px; }
.map-pane.narrow .mw-switch .mw-knob { width: 24px; height: 24px; }
.map-pane.narrow .mw-switch[aria-checked="true"] .mw-knob { left: 24px; }`;
    document.head.append(st);
  }
  const corner = document.createElement("div");
  corner.className = "mw-corner";
  corner.style.cssText = "position:absolute;top:10px;left:10px;z-index:2;display:flex;flex-direction:column;" +
    "align-items:flex-start;gap:6px;max-width:calc(100% - 150px);";
  for (const t of ["click", "pointerdown", "mousedown", "wheel"]) {
    corner.addEventListener(t, (ev) => ev.stopPropagation());
  }
  pane.appendChild(corner);
  function radioMenu(label, title, pick, host = corner) {
    const el = document.createElement("div");
    el.hidden = true;
    el.setAttribute("role", "radiogroup");
    el.setAttribute("aria-label", label);
    el.title = title;
    // Shown and hidden by display (syncRadioMenu): an inline display:flex
    // would win over the hidden attribute.
    el.style.cssText = PILL_CSS + "position:static;display:none;flex-wrap:wrap;align-items:center;" +
      "gap:4px 10px;cursor:default;box-sizing:border-box;max-width:100%;";
    el.dataset.label = label;
    el.dataset.name = `mw-${label.toLowerCase()}-${++radioGroups}`;
    el.addEventListener("change", (ev) => pick(ev.target.value));
    // A press on a menu is not a press on the map under it.
    for (const t of ["click", "pointerdown", "mousedown", "wheel"]) {
      el.addEventListener(t, (ev) => ev.stopPropagation());
    }
    host.appendChild(el);
    return el;
  }
  /** Fill a corner menu with [value, label] choices, the current one
   *  checked; fewer than two hides it. */
  function syncRadioMenu(el, choices, now) {
    el.hidden = choices.length < 2;
    el.style.display = el.hidden ? "none" : "flex";
    // Under a split panel's title, which is drawn at the same corner.
    corner.style.top = `${titleOn ? 40 * (theme().scale || 1) : 10}px`;
    if (el.hidden) return;
    const want = choices.map(([v, l]) => `${v}=${l}`).join("|");
    if (el.dataset.opts !== want) {
      const head = document.createElement("span");
      head.textContent = el.dataset.label;
      head.style.fontWeight = "600";
      el.replaceChildren(head, ...choices.map(([v, label]) => {
        const l = document.createElement("label");
        l.style.cssText = "display:flex;align-items:center;gap:4px;cursor:pointer;white-space:nowrap;";
        const r = document.createElement("input");
        r.type = "radio";
        r.name = el.dataset.name;
        r.value = v;
        r.style.cssText = "margin:0;accent-color:var(--ink);cursor:pointer;";
        l.append(r, label);
        return l;
      }));
      el.dataset.opts = want;
    }
    for (const r of el.querySelectorAll("input")) r.checked = r.value === now;
  }

  /* Shapes is a switch, Map on the left and Cartogram on the right (the
   * user, November 10: "instead of radio buttons, we can have a toggle"):
   * a rounded track with a sliding knob, the side that is on in ink and
   * the other muted. A real button with role="switch", so Space and Enter
   * work; tapping either word picks that side. The 2024 lines are gone
   * from it; see shapeChoices. */
  function pickShapes(v) {
    if (!shapeChoices().includes(v) || v === shapesNow()) return;
    // The district tapped and zoomed to stays tapped and zoomed to, on the
    // lines or the cartogram: its cells share the districts' ids. Clearing
    // it here lost the precincts, and the Units switch with them, after
    // Cartogram and back (the user, November 30: "my precicnt option goes
    // away after cartogram is switched on then off").
    const keep = { cd: pinnedCd(), zoomed: zoomedCd, unit: zoomedUnit };
    shapes = v;
    try { localStorage.setItem("mw.shapes", shapes); } catch (_) { /* private window */ }
    hovered = null;
    pinned = null; pinnedAt = null; zoomedCd = null; zoomedUnit = null;
    changed();
    const f = focus && keep.cd ? featureById(keep.cd) : null;
    if (!f) return;
    pinned = f;
    zoomedCd = keep.zoomed === keep.cd ? keep.cd : null;
    zoomedUnit = keep.unit;
    changed();
  }
  const shapesBtn = document.createElement("div");
  shapesBtn.className = "mw-shapes";
  shapesBtn.hidden = true;
  shapesBtn.title = "Draw the districts on the map, or as an equal-size cartogram (one cell per seat)";
  shapesBtn.style.cssText = PILL_CSS + "position:static;display:none;align-items:center;gap:8px;cursor:default;" +
    "box-sizing:border-box;max-width:100%;";
  const shapesHead = document.createElement("span");
  shapesHead.textContent = "Shapes";
  shapesHead.style.fontWeight = "600";
  const shapesMapLbl = document.createElement("span");
  const shapesCartoLbl = document.createElement("span");
  shapesMapLbl.textContent = "Map";
  shapesCartoLbl.textContent = "Cartogram";
  const shapesSwitch = document.createElement("button");
  shapesSwitch.type = "button";
  shapesSwitch.setAttribute("role", "switch");
  shapesSwitch.setAttribute("aria-label", "Cartogram");
  shapesSwitch.className = "mw-switch";
  shapesSwitch.innerHTML = '<span class="mw-knob"></span>';
  shapesBtn.append(shapesHead, shapesMapLbl, shapesSwitch, shapesCartoLbl);
  shapesSwitch.addEventListener("click", () => pickShapes(shapesNow() === "cartogram" ? "lines" : "cartogram"));
  shapesMapLbl.addEventListener("click", () => pickShapes("lines"));
  shapesCartoLbl.addEventListener("click", () => pickShapes("cartogram"));
  for (const l of [shapesMapLbl, shapesCartoLbl]) l.style.cssText = "cursor:pointer;white-space:nowrap;user-select:none;";
  for (const t of ["click", "pointerdown", "mousedown", "wheel"]) shapesBtn.addEventListener(t, (ev) => ev.stopPropagation());
  corner.appendChild(shapesBtn);
  /* Circles, the user's ask (November 6): over a district's county pieces,
   * a circle on each piece as big as its vote lead (area for votes), in the
   * leader's color, with the pieces drawn as plain land under them so the
   * circles carry the result. Only where the pieces show. See drawLeadCircles.
   * Off on every page load, the user's ask (November 29: "Default to
   * 'circles' vote lead off"): the choice lasts the visit and is no longer
   * remembered; the key earlier builds saved is cleared. */
  let leadCircles = false;
  try { localStorage.removeItem("mw.leadCircles"); } catch (_) { /* private window */ }
  const circlesBtn = radioMenu("Circles", "A circle on each precinct, county or county piece, sized by its vote lead", (v) => {
    leadCircles = v === "lead";
    changed();
  });
  /* Circles over precincts and over a statewide race's counties too (the
   * user, November 30: "size of lead circles and clorepleths for each"), so
   * precincts or counties, each as fill or as circles. */
  const circleUnits = () => piecesShown || pctShown || unitsShown;
  const circlesOn = () => leadCircles && circleUnits();
  /* Precincts or counties, wherever the precincts would draw (the user,
   * November 30: "is there a way to toggle between precincts and
   * counties"): a switch like Shapes, Precincts on the left. Counties is
   * the same race at county level in the same view: a district's county
   * pieces, a statewide race's counties. Precincts on every load. */
  let pctUnits = "precincts";
  function pickPctUnits(v) {
    if (v === pctUnits) return;
    pctUnits = v;
    hovered = null;
    // A tapped precinct is not on the counties map: back to what it sits in
    // (the district, or the county zoomed to), which keeps the view.
    if (pinned && pinned.properties.tier === "precinct") {
      const up = districtMode() ? pinnedCd() : zoomedUnit;
      pinned = (up && featureById(up)) || null;
      pinnedAt = null;
    }
    changed();
  }
  const pctBtn = document.createElement("div");
  pctBtn.className = "mw-shapes mw-pctunits";
  pctBtn.hidden = true;
  pctBtn.title = "Results by precinct, or by county";
  pctBtn.style.cssText = shapesBtn.style.cssText;
  const pctHead = document.createElement("span");
  pctHead.textContent = "Units";
  pctHead.style.fontWeight = "600";
  const pctPLbl = document.createElement("span");
  const pctCLbl = document.createElement("span");
  pctPLbl.textContent = "Precincts";
  pctCLbl.textContent = "Counties";
  const pctSwitch = document.createElement("button");
  pctSwitch.type = "button";
  pctSwitch.setAttribute("role", "switch");
  pctSwitch.setAttribute("aria-label", "Counties");
  pctSwitch.className = "mw-switch";
  pctSwitch.innerHTML = '<span class="mw-knob"></span>';
  pctBtn.append(pctHead, pctPLbl, pctSwitch, pctCLbl);
  pctSwitch.addEventListener("click", () => pickPctUnits(pctUnits === "counties" ? "precincts" : "counties"));
  pctPLbl.addEventListener("click", () => pickPctUnits("precincts"));
  pctCLbl.addEventListener("click", () => pickPctUnits("counties"));
  for (const l of [pctPLbl, pctCLbl]) l.style.cssText = "cursor:pointer;white-space:nowrap;user-select:none;";
  for (const t of ["click", "pointerdown", "mousedown", "wheel"]) pctBtn.addEventListener(t, (ev) => ev.stopPropagation());
  corner.insertBefore(pctBtn, circlesBtn);
  /* Swing arrows, the user's ask (November 10): with Color on Swing, an
   * arrow on each district or state (or county, where the map draws
   * counties) leaning right in Democratic blue for a shift toward the
   * Democrats and left in Republican red for one toward the Republicans,
   * as long as the swing (capped at 20 points). The shapes go plain under
   * them so the arrows carry the swing. A county piece of a House district
   * has no 2024 House count of its own, so zoomed in it is the district's
   * arrow. Remembered per machine. */
  /* Labels on the map -- state letters, district numbers, city names --
   * on or off, the user's ask (November 11: "can there be a button to turn
   * off labels?"). Remembered per machine; the Display menu sets it. */
  let labelsOn = true;
  try { labelsOn = localStorage.getItem("mw.labels") !== "off"; } catch (_) { /* private window */ }
  let swingArrows = false;
  try { swingArrows = localStorage.getItem("mw.swingArrows") === "on"; } catch (_) { /* private window */ }
  const arrowsBtn = radioMenu("Arrows", "An arrow on each place, leaning toward the party it swung to, as long as the swing", (v) => {
    swingArrows = v === "on";
    try { localStorage.setItem("mw.swingArrows", swingArrows ? "on" : "off"); } catch (_) { /* private window */ }
    changed();
  });
  const arrowsOn = () => swingArrows && variable === "swing" && variableAvailable("swing") && !chiclets() && !bins.on;
  const SWING_ARROW_CAP = 20;
  /* Rating as fill, or as chiclets: in chiclets the map stays plain and only
   * the races in play -- Lean and Toss-up, and under vs. Rating any upset --
   * carry a small marker in their rating color, so a national House map is
   * fifty markers rather than 435 shaded districts. Remembered per machine. */
  let ratingStyle = "fill";
  try { ratingStyle = localStorage.getItem("mw.ratingStyle") === "chiclet" ? "chiclet" : "fill"; } catch (_) { /* private window */ }
  const ratingBtn = document.createElement("button");
  ratingBtn.type = "button";
  ratingBtn.hidden = true;
  ratingBtn.title = "Rating as filled shapes, or as markers on the races in play only (Lean and Toss-up)";
  ratingBtn.style.cssText = PILL_CSS;
  ratingBtn.addEventListener("click", (ev) => {
    ev.stopPropagation();
    ratingStyle = ratingStyle === "chiclet" ? "fill" : "chiclet";
    try { localStorage.setItem("mw.ratingStyle", ratingStyle); } catch (_) { /* private window */ }
    changed();
  });
  pane.appendChild(ratingBtn);

  /* Called races only: on tonight's Margin and Raw lead maps, every race
   * not yet called is plain land -- the state, district or legislature
   * district and the counties inside it -- so the map shows only what has
   * been decided (calls.json). Flips only, the user's ask (November 3):
   * likewise every race that is not a called flip -- called (calls.json)
   * for a party other than the one holding the seat (data/seats.js
   * seat.flip, the Boards' Pickups). Remembered per machine. */
  const RACE_FILTERS = ["all", "called", "flips"];
  const RACE_FILTER_LABEL = { all: "All", called: "Called", flips: "Flips" };
  let raceFilter = "all";
  try {
    const v = localStorage.getItem("mw.raceFilter");
    raceFilter = RACE_FILTERS.includes(v) ? v : localStorage.getItem("mw.calledOnly") === "on" ? "called" : "all";
  } catch (_) { /* private window */ }
  const calledBtn = radioMenu("Races",
    "Every race, only the races that have been called, or only the seats changing hands", (v) => {
      if (!RACE_FILTERS.includes(v)) return;
      raceFilter = v;
      try { localStorage.setItem("mw.raceFilter", raceFilter); } catch (_) { /* private window */ }
      changed();
    }, pane);
  calledBtn.style.cssText += "position:absolute;top:10px;right:10px;z-index:2;max-width:none;";
  /* The filter in force: all races once zoomed in on one state (the user,
   * November 21: "it does not make sense to have this radio menu once zoomed
   * in on a jurisdiction"). The menu is hidden there, and the national
   * choice is kept, not cleared, so it comes back on the way out. */
  const raceFilterNow = () => (focus ? "all" : raceFilter);

  /* The control bar's box (see syncStrip): the live count, then Seats, a
   * row of radio buttons inside the same box (the user's ask), so the
   * choice between the map and the bins sits with the count it repeats.
   * The count is apps/seatbar.js's and redraws itself, so the box is the
   * map's own, styled as the bar (mw-ctlstrip), with the count drawn
   * plain inside it. While the bins are up the count leaves (they carry
   * it) and Seats stays, so a reader can always go back to the map. */
  ensureStyles();
  const stripBox = document.createElement("div");
  stripBox.className = "mw-ctlstrip";
  stripBox.hidden = true;
  for (const t of ["click", "pointerdown", "mousedown", "wheel"]) {
    stripBox.addEventListener(t, (ev) => ev.stopPropagation());
  }
  /* In the aside, at its top above the race summary, so the map has the
   * whole stage (the user, November 10: "move class="mw-ctlstrip" to the
   * aside to make good use of space"). On a phone the aside runs under the
   * map, so the bar sits right below it, full width. A split screen's right
   * panel has no aside and keeps its bar over its own corner. */
  const stripHost = readout && readout.parentNode;
  const stripInPane = !stripHost;
  if (stripHost) stripHost.insertBefore(stripBox, readout);
  else pane.appendChild(stripBox);
  // The aside's own strips (a state's delegation) refit their vote line
  // when the aside changes width.
  if (readout && typeof ResizeObserver === "function") {
    let w = 0;
    new ResizeObserver(() => { if (readout.clientWidth !== w) { w = readout.clientWidth; fitPopularIn(readout); } }).observe(readout);
  }
  /** The bar sits over the map (a split screen's right panel only). */
  const stripOver = () => stripInPane && !stripBox.hidden;
  // Seats: the map, or every seat of the chamber in three bins (see bins).
  const binsBtn = radioMenu("Seats",
    "Fly every seat into Democrat, Toss-up and Republican bins, with counts and the majority marked; " +
    "or into a histogram by vote share", (v) => {
      const on = bins.on && !bins.out;
      if (v === "map") { if (on) binsClose(); }
      else if (!on) binsOpen(v);
      else if (bins.mode !== v) binsSwitch(v);
    }, stripBox);
  binsBtn.style.cssText += "border:0;border-radius:0;background:none;padding:0;font-size:12px;justify-content:center;";

  /* The map's own controls (Style) fold into one
   * button at the top right, the user's ask: four stacked buttons covered
   * the map's corner. A press opens them as a panel over the map, and
   * another press (or Escape) folds them away. Open or folded is remembered
   * per machine. They stay in the map pane rather than the readout, which
   * is rewritten with every hover. */
  const OPT_BTNS = [ratingBtn];
  const optsBtn = document.createElement("button");
  optsBtn.type = "button";
  optsBtn.hidden = true;
  optsBtn.title = "Rating style for this map";
  optsBtn.style.cssText = PILL_CSS;
  const optsPanel = document.createElement("div");
  optsPanel.className = "map-options";
  optsPanel.hidden = true;
  optsPanel.style.cssText = "position:absolute;right:10px;z-index:3;display:flex;flex-direction:column;" +
    "align-items:flex-end;gap:6px;";
  for (const b of OPT_BTNS) {
    b.style.position = "static";
    optsPanel.appendChild(b);
  }
  pane.append(optsBtn, optsPanel);
  let optsOpen = false;
  try { optsOpen = localStorage.getItem("mw.mapOptions") === "open"; } catch (_) { /* private window */ }
  function setOpts(open) {
    optsOpen = open;
    try { localStorage.setItem("mw.mapOptions", open ? "open" : "closed"); } catch (_) { /* private window */ }
    stackButtons();
  }
  optsBtn.addEventListener("click", (ev) => { ev.stopPropagation(); setOpts(!optsOpen); });
  for (const t of ["click", "pointerdown", "mousedown", "wheel"]) {
    optsBtn.addEventListener(t, (ev) => ev.stopPropagation());
    optsPanel.addEventListener(t, (ev) => ev.stopPropagation());
  }
  for (const el of [optsBtn, optsPanel]) {
    el.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape" && optsOpen) { setOpts(false); optsBtn.focus(); }
    });
  }

  function syncBinsButton() {
    const spec = binsSpec();
    if (!spec && bins.on) binsReset();
    const on = bins.on && !bins.out;
    syncRadioMenu(binsBtn, spec ? [["map", "Map"], ["bins", "Bins"], ["hist", "Histogram"]] : [], on ? bins.mode : "map");
    // Shown or hidden here, outside syncButtons, so the stack is
    // redone here too.
    stackButtons();
    syncStrip();
  }

  /* The live control bar (apps/seatbar.js createControlStrip, the Boards'
   * own count: seats not up plus calls, leaders beside them), the user's
   * ask: the chamber of the race in view, 2026 only, over the map's
   * bottom-right corner, clear of the legend (bottom left), the buttons
   * (top right) and the docked card (top left). Not for president or
   * secretary of state, which fill no chamber; not for a national
   * legislature view, which is two states' chambers; and not while the
   * seat bins are up, which carry the same count. */
  const stripEl = document.createElement("div");
  stripEl.hidden = true;
  stripBox.prepend(stripEl);
  let strip = null;
  /* Inside a state whose ballot has no race for the national mode's office
   * (Pennsylvania from the Senate 2026 map) the state is drawn blank
   * (blankState), or shows a race the reader picked. The tab means its office (the
   * user, November 11: the Senate button pressed over "28 GOVERNORS 20"):
   * the bar keeps that chamber, and a line says what is missing and what the
   * map shows instead. The mode, plus whether a race is listed with no
   * results yet; null when the race in view is the mode's own, or one the
   * reader picked from the Race menu while the mode's race was there. */
  function modeMissing() {
    const m = mode();
    if (!focus || !m.statewide || m.office === "house") return null;
    const r = raceId ? raceOf(raceId) : null;
    if (r && r.office === m.office && r.race_id.startsWith(m.cycle)) return null;
    const listed = store.racesFor(focus, m.office, m.cycle);
    if (listed.some((x) => store.hasResults(x.race_id))) return null;
    if (LEGISLATURE.has(m.office) && primaryRace(focus, m)) return null;
    return { ...m, listed: listed.length > 0 };
  }
  const MISSING_WORD = { senate: "U.S. Senate", governor: "governor's", "secretary-of-state": "secretary of state",
                         "state-house": "state House", "state-senate": "state Senate", president: "presidential" };
  const missEl = document.createElement("div");
  missEl.className = "mw-nomode";
  missEl.hidden = true;
  stripBox.prepend(missEl);
  function syncMissing() {
    const m = modeMissing();
    const html = !m ? "" : (m.listed
      ? `No ${esc(MISSING_WORD[m.office] || m.office)} results yet for ${esc(stateName(focus))} in ${esc(m.cycle)}.`
      : `No ${esc(MISSING_WORD[m.office] || m.office)} race in ${esc(stateName(focus))} in ${esc(m.cycle)}.`) +
      (m && raceId ? ` <span>Showing: ${esc(raceLabel(raceId))}.</span>`
        : m && !blankState() ? ` <span>Showing: ${esc(raceLabel(drawKey()))}.</span>` : "");
    if (missEl.innerHTML !== html) missEl.innerHTML = html;
    missEl.hidden = !m;
  }
  function stripChamber() {
    const miss = modeMissing();
    const r = !miss && raceId ? raceOf(raceId) : null;
    const office = r ? r.office : mode().office;
    const cycle = r ? r.race_id.slice(0, 4) : mode().cycle;
    if (cycle !== "2026" || (bins.on && !bins.out)) return null;
    if (office === "senate" || office === "house" || office === "governor") return office;
    if (LEGISLATURE.has(office)) {
      const st = focus || (r && r.state);
      const c = st && `${st.toLowerCase()}-${office === "state-house" ? "house" : "senate"}`;
      return c && CHAMBER_TITLES[c] ? c : null;
    }
    return null;
  }
  function syncStrip() {
    const S = seatsSrc();
    if (!S) return;
    if (!strip) strip = createControlStrip({ el: stripEl, seats: S, titles: CHAMBER_TITLES });
    const c = stripChamber();
    if (c !== strip.chamber) strip.show(c);
    syncMissing();
    // The count drawn plain: the box is stripBox's.
    stripEl.style.cssText = "border:0;border-radius:0;background:none;padding:0;min-width:0;";
    const W = pane.clientWidth;
    // Not before the first poll: a bar of zeros is not news (the load fix).
    stripBox.hidden = !dataReady() || (stripEl.hidden && binsBtn.hidden && missEl.hidden);
    // Out of the map pane, the phone's segmented Seats buttons come along.
    stripBox.classList.toggle("narrow", !stripInPane && narrow());
    stripBox.style.cssText = !stripInPane ? "position:relative;min-width:0;width:auto;margin:0 0 14px;"
      : "position:absolute;right:10px;bottom:10px;z-index:2;" + (stripEl.hidden ? "min-width:0;"
        : narrow() ? "left:8px;right:8px;bottom:8px;min-width:0;"
        : `width:${Math.round(Math.max(260, Math.min(380, W - 270)))}px;`);
    // The notice alone (secretary of state fills no chamber): no rule under it.
    missEl.style.cssText = stripEl.hidden && binsBtn.hidden ? "border:0;margin:0;padding:0;" : "";
    binsBtn.style.borderTop = stripEl.hidden ? "0" : "1px solid var(--rule)";
    binsBtn.style.marginTop = stripEl.hidden ? "0" : "5px";
    binsBtn.style.paddingTop = stripEl.hidden ? "0" : "4px";
  }

  /* The rating legend as a bar, after the Times's Cook graphic, the user's
   * ask: a sliver per rated race from Solid D to Solid R, a box per kind of
   * race to watch (Likely, Lean, Toss-up) as wide as its count, the count a
   * side, and the source. A click on a box or a sliver keeps those races on
   * the map and greys the rest, several kinds at once; a second click, or
   * "Show all", brings them back. In the page rather than on the canvas,
   * because it is a control. It takes the canvas legend's corner (bottom
   * left), clear of the control bar (bottom right). */
  const RATING_CATS = [
    ["dem-2", "Solid D", "dem", 2], ["dem-1", "Likely D", "dem", 1], ["dem-0", "Lean D", "dem", 0],
    ["tossup", "Toss-up", null, null],
    ["rep-0", "Lean R", "rep", 0], ["rep-1", "Likely R", "rep", 1], ["rep-2", "Solid R", "rep", 2]];
  const ratingPick = new Set();          // RATING_CATS keys kept on the map; empty = all
  const ratingBar = document.createElement("div");
  ratingBar.className = "map-ratingbar";
  ratingBar.hidden = true;
  pane.appendChild(ratingBar);
  let barMemo = { feats: null, key: null };
  let barSig = null;
  onThemeChange(() => { barSig = null; barMemo = { feats: null, key: null }; });
  ratingBar.addEventListener("click", (ev) => {
    const el = ev.target.closest("[data-cat],[data-clear]");
    if (!el) return;
    if (el.dataset.clear != null) ratingPick.clear();
    else if (ratingPick.has(el.dataset.cat)) ratingPick.delete(el.dataset.cat);
    else ratingPick.add(el.dataset.cat);
    view.render();
  });
  ratingBar.addEventListener("keydown", (ev) => {
    if ((ev.key === "Enter" || ev.key === " ") && ev.target.closest("[data-cat],[data-clear]")) {
      ev.preventDefault();
      ev.target.click();
    }
  });

  /** A cell's RATING_CATS key, or null if unrated. */
  function ratingKey(c) {
    const R = ratingOf(c);
    if (!R) return null;
    return R.parsed.party ? `${R.parsed.party}-${RATING_LEVEL[R.parsed.strength]}` : "tossup";
  }
  /** False for a race the bar's picks leave off the map. */
  function ratingPicked(c) {
    return !ratingPick.size || (variable !== "rating" && variable !== "vsrating") || binsFilling ||
      ratingPick.has(ratingKey(c));
  }
  /** The rated races on this map, as cells: the same set the chiclets mark. */
  function ratedInView() {
    const r = raceOf(raceId);
    const leg = r ? LEGISLATURE.has(r.office) : LEGISLATURE.has(mode().office);
    const out = [];
    if (districtMode() || leg) {
      const L = view.getLayers().find((x) => x.id === "data");
      for (const f of (L && L.features) || []) {
        const t = f.properties.tier;
        if (t !== "state") out.push(cellFor(f));
      }
    } else {
      for (const f of stateFeatures) if (!focus || f.properties.id === focus) out.push(stateCell(f.properties.id));
    }
    return out;
  }

  /* Run with every frame's overlay, so it follows focus, mode and data; the
   * work is skipped unless what it reads has changed. */
  function syncRatingBar() {
    const L = view.getLayers().find((x) => x.id === "data");
    const feats = (L && L.features) || null;
    const on = legendOn && (variable === "rating" || variable === "vsrating") && !variableNote(variable) &&
      binsCover() < 0.5;
    const key = [on, variable, focus, raceId, modeKey, chiclets(), [...ratingPick].join(), pane.clientWidth,
                 stripBox.hidden, stripBox.offsetHeight].join("|");
    if (barMemo.feats === feats && barMemo.key === key) return;
    barMemo = { feats, key };
    const cells = on ? ratedInView() : [];
    const count = Object.fromEntries(RATING_CATS.map((c) => [c[0], 0]));
    let unrated = 0;
    for (const c of cells) {
      const k = ratingKey(c);
      if (k) count[k] += 1;
      else if (!c.noRace && !c.notUp) unrated += 1;
    }
    const total = RATING_CATS.reduce((s, c) => s + count[c[0]], 0);
    // One race (a state's own statewide race) needs no bar: the canvas key
    // takes the corner, and picks made elsewhere would grey it unexplained.
    if (total < 2) {
      ratingBar.hidden = true;
      if (ratingPick.size) { ratingPick.clear(); requestAnimationFrame(() => view.render()); }
      return;
    }
    ratingBar.hidden = false;
    const sig = `${key}|${RATING_CATS.map((c) => count[c[0]])}|${unrated}`;
    if (sig === barSig) return;
    barSig = sig;

    const T = theme();
    const r = raceOf(raceId);
    const office = r ? r.office : mode().office;
    const leg = LEGISLATURE.has(office);
    const asOf = leg ? LEG_RATINGS.as_of : RATINGS.as_of[office];
    const day = asOf ? new Date(`${asOf}T12:00:00`).toLocaleDateString("en-US",
      { month: "long", day: "numeric", year: "numeric" }) : null;
    const color = (c) => c[2] ? ratingShade(c[2], c[3]) : tossupColor();
    const inkOn = (bg) => (d3.lab(bg).l > 62 ? "#000" : "#fff");
    const dim = (k) => ratingPick.size && !ratingPick.has(k);
    const cat = (c, extra) => `data-cat="${c[0]}" role="button" tabindex="0" aria-pressed="${ratingPick.has(c[0])}" ` +
      `title="${c[1]}: ${count[c[0]]}" style="${extra}background:${color(c)};opacity:${dim(c[0]) ? 0.3 : 1};` +
      `cursor:pointer;${ratingPick.has(c[0]) ? `outline:2px solid ${T.ink};outline-offset:-2px;` : ""}"`;

    // The thin bar: a sliver per race where there are few enough to count,
    // one block a rating where there are hundreds (the House).
    const few = total <= 60;
    const slivers = RATING_CATS.filter((c) => count[c[0]]).map((c) => few
      ? Array.from({ length: count[c[0]] }, () => `<span ${cat(c, "flex:1 1 0;")}></span>`).join("")
      : `<span ${cat(c, `flex:${count[c[0]]} 1 0;`)}></span>`).join("");
    const watchCats = RATING_CATS.filter((c) => c[3] !== 2);
    const watch = watchCats.reduce((s, c) => s + count[c[0]], 0);
    const boxes = watchCats.filter((c) => count[c[0]]).map((c) =>
      `<span ${cat(c, `flex:${count[c[0]]} 1 0;min-width:40px;color:${inkOn(color(c))};` +
        "display:flex;flex-direction:column;align-items:center;justify-content:center;padding:3px 2px;" +
        "overflow:hidden;white-space:nowrap;")}><b style="font-size:15px;line-height:1.1">${count[c[0]]}</b>` +
      `<span style="font-size:10px;line-height:1.1">${c[1]}</span></span>`).join("");
    const side = (p) => RATING_CATS.filter((c) => c[2] === p).reduce((s, c) => s + count[c[0]], 0);
    const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
    const solid = count["dem-2"] + count["rep-2"];
    const source = leg ? `StateNavigate${day ? `, ${day}` : ""} (Tilt shown as Toss-up).`
      : `Cook Political Report${day ? `, ${day}` : ""}.`;
    // vs. Rating colors the map by who leads against the rating, which the
    // bar does not key: its own swatches follow.
    const swatch = (fill) => fill === "hatch" ? `repeating-linear-gradient(45deg,${T.inkSoft} 0 1px,transparent 1px 4px)`
      : fill === "dots" ? `radial-gradient(${T.inkSoft} 1px,transparent 1.3px) 0 0/4px 4px` : fill;
    const keys = variable === "vsrating" ? ratingLegend(null).keys.map(([lab, fill]) => fill === "text"
      ? `<span style="color:var(--ink-soft)">${esc(lab)}</span>`
      : `<span style="white-space:nowrap"><i style="display:inline-block;width:10px;height:10px;vertical-align:-1px;` +
        `margin-right:3px;border:1px solid var(--baseedge);background:${swatch(fill)}"></i>${esc(lab)}</span>`).join(" ") : "";

    const W = pane.clientWidth;
    // On a phone the bar sits above the full-width control bar.
    const over = narrow() && stripOver();
    const room = !stripOver() || over ? 0 : stripBox.offsetWidth + 20;
    ratingBar.style.cssText = `position:absolute;left:10px;bottom:${over ? stripBox.offsetHeight + 16 : 10}px;z-index:2;box-sizing:border-box;` +
      `width:${Math.round(over ? W - 20 : Math.max(220, Math.min(340, W - room - 30)))}px;padding:7px 9px 6px;border-radius:4px;` +
      "background:color-mix(in srgb,var(--paper) 92%,transparent);color:var(--ink);font-size:11px;line-height:1.35;";
    ratingBar.innerHTML =
      `<div style="display:flex;justify-content:space-between;align-items:baseline;gap:8px">` +
        `<b style="letter-spacing:.06em;font-size:10px">${leg ? "STATENAVIGATE RATING" : "COOK POLITICAL REPORT RATING"}</b>` +
        // A span, not a button: the wall's buttons are 44 px touch targets.
        (ratingPick.size ? `<span data-clear role="button" tabindex="0" style="font-size:10px;padding:0 6px;` +
          "border:1px solid var(--ink-soft);border-radius:3px;cursor:pointer;white-space:nowrap\">Show all</span>" : "") +
      `</div>` +
      `<div style="display:flex;justify-content:space-between;font-weight:600;margin-top:3px">` +
        `<span style="color:var(--dem)">Democratic</span><span style="color:var(--rep)">Republican</span></div>` +
      `<div style="display:flex;gap:${few ? 1 : 0}px;height:8px;margin-top:1px">${slivers}</div>` +
      (boxes ? `<div style="display:flex;gap:2px;margin-top:4px;min-height:34px">${boxes}</div>` : "") +
      `<div style="margin-top:4px">${side("dem")} Democratic · ${side("rep")} Republican · ` +
        `${plural(count.tossup, "toss-up", "toss-ups")}</div>` +
      `<div>${plural(watch, "race", "races")} to watch · ${solid} solid` +
        `${unrated ? ` · ${unrated} not rated` : ""}</div>` +
      (keys ? `<div style="margin-top:3px;display:flex;flex-wrap:wrap;gap:2px 8px">${keys}</div>` : "") +
      `<div style="color:var(--ink-soft);margin-top:2px">${source}` +
        `${ratingPick.size ? "" : " Click a rating to show only those races."}</div>`;
  }

  /* On the cartogram every district is the same size, so a filled rating
   * map no longer reads as land: the user asked for the ratings filled
   * there. Chiclets are a lines-only style; the button hides with them. */
  let binsFilling = false;       // binSeats is reading fills: see binSeats
  function chiclets() {
    return ratingStyle === "chiclet" && (variable === "rating" || variable === "vsrating") && !cartoOn() &&
      !binsFilling;
  }

  function syncRatingButton() {
    const on = (variable === "rating" || variable === "vsrating") && !cartoOn();
    ratingBtn.hidden = !on;
    if (!on) return;
    ratingBtn.textContent = ratingStyle === "chiclet" ? "Style: Chiclets" : "Style: Fill";
    ratingBtn.setAttribute("aria-pressed", String(ratingStyle === "chiclet"));
  }

  function syncCalledButton() {
    syncRadioMenu(calledBtn, callsApply() && !focus ? RACE_FILTERS.map((v) => [v, RACE_FILTER_LABEL[v]]) : [], raceFilter);
  }

  function syncCirclesButton() {
    syncRadioMenu(circlesBtn, circleUnits() ? [["off", "Off"], ["lead", "Vote lead"]] : [], leadCircles ? "lead" : "off");
    syncRadioMenu(arrowsBtn, variable === "swing" && variableAvailable("swing") ? [["off", "Off"], ["on", "Swing"]] : [],
      swingArrows ? "on" : "off");
  }

  const SHAPE_LABEL = { cartogram: "Cartogram", lines2024: "2024 lines" };
  function syncShapesButton() {
    const lines = mode().office === "house" && !raceId ? `${mode().cycle} lines` : "District lines";
    const c = shapeChoices();
    shapesBtn.hidden = c.length < 2;
    shapesBtn.style.display = shapesBtn.hidden ? "none" : "flex";
    if (shapesBtn.hidden) return;
    const on = shapesNow() === "cartogram";
    shapesSwitch.setAttribute("aria-checked", String(on));
    shapesBtn.dataset.on = on ? "cartogram" : "map";
    shapesMapLbl.title = lines;
  }

  /** Phone or not (see NARROW_W): the menus in rows across the top, or
   *  Shapes at the top left and Races at the top right. Checked with every
   *  sync and every frame, since the pane resizes with the window. */
  let wasNarrow = null;
  function applyNarrow() {
    const n = narrow();
    if (n === wasNarrow) return false;
    wasNarrow = n;
    pane.classList.toggle("narrow", n);
    corner.style.flexDirection = n ? "row" : "column";
    corner.style.flexWrap = n ? "wrap" : "nowrap";
    corner.style.alignItems = n ? "center" : "flex-start";
    corner.style.left = n ? "8px" : "10px";
    // Races joins the row on a phone; at the top right otherwise.
    if (n) corner.appendChild(calledBtn);
    else pane.appendChild(calledBtn);
    calledBtn.style.position = n ? "static" : "absolute";
    return true;
  }

  /** The options button shows while any of its controls applies; the panel
   *  opens under it, whichever controls are showing. */
  function stackButtons() {
    const any = OPT_BTNS.some((b) => !b.hidden);
    optsBtn.hidden = !any;
    optsPanel.hidden = !any || !optsOpen;
    optsBtn.textContent = optsOpen ? "Map options \u25B4" : "Map options \u25BE";
    optsBtn.setAttribute("aria-expanded", String(optsOpen));
    optsPanel.style.top = `${10 + (optsBtn.offsetHeight || 34) + 6}px`;
    // Races to the left of Map options; Shapes wraps short of both. On a
    // phone the rows of menus run to Map options.
    applyNarrow();
    const optsW = optsBtn.hidden ? 0 : optsBtn.offsetWidth + 8;
    if (narrow()) {
      corner.style.maxWidth = "none";
      corner.style.right = `${8 + optsW}px`;
    } else {
      calledBtn.style.right = `${10 + optsW}px`;
      corner.style.right = "auto";
      corner.style.maxWidth = `calc(100% - ${optsW + (calledBtn.hidden ? 0 : calledBtn.offsetWidth + 8) + 30}px)`;
    }
  }

  function syncPctButton() {
    pctBtn.hidden = !pctAvail();
    pctBtn.style.display = pctBtn.hidden ? "none" : "flex";
    if (pctBtn.hidden) return;
    const on = pctUnits === "counties";
    pctSwitch.setAttribute("aria-checked", String(on));
    pctBtn.dataset.on = pctUnits;
  }

  /** The map's menus and Map options, for what is drawn now. */
  function syncButtons() {
    syncShapesButton();
    syncPctButton();
    syncCirclesButton();
    syncBinsButton();
    syncRatingButton();
    syncCalledButton();
    stackButtons();
    dockTip();
  }

  const view = createView({
    stage: pane, canvas, pad: 22,
    // A little room to zoom out past the fit, the user's ask, for a corner
    // an overlay still covers.
    scaleExtent: [0.75, 220],
    extentFeatures: () => (focus ? countiesByState.get(focus) : geo && nationalFrame()),
  });
  const nationalProj = view.projection;   // see unfocus
  const cartoProj = d3.geoEquirectangular();   // the cartogram's national layout, see LAZY_GEO

  /* --------------------------------------------------------- race modes */

  /* Whether a race has votes in, without loading it: its numbers if they
   * are in the store, else the manifest's word. raceModes() counts every
   * mode for the office bar's titles, and reading each race would load
   * every race of every year (the user, November 26: "Can things load as
   * needed instead?"); a mode's races load when it is drawn. */
  function votesIn(id, race) {
    const d = store.peek(id);
    if (d) return store.totalVotes(store.partyTotals(statewideVotes(d), race)) > 0;
    const src = typeof window !== "undefined" && window.wall && window.wall.source;
    const meta = src && src.manifest && src.manifest.races && src.manifest.races[id];
    return !!(meta && (meta.final || meta.reporting_pct > 0));
  }

  function raceModes() {
    const out = [];
    for (const m of FIXED_MODES) {
      // House needs both the district file and its baseline; without them it
      // is not offered rather than offered and empty.
      const ok = store.baseline(m.baseline || m.geometry) &&
        (m.office !== "house" || (geo && geo.cds && geo.cds.length));
      if (!ok) continue;
      out.push(m.districts ? { ...m, statewide: false, ...districtCounts() } : { ...m, statewide: false });
    }
    const seen = new Set();
    // A legislature is a national mode too, so the office bar offers it: the
    // states with a chamber on this wall draw their districts, the rest read
    // no race. Pennsylvania's 2026 chambers count from their expected rows
    // before their first file.
    for (const r of [...((store.registry && store.registry.races) || []), ...pending.values()]) {
      if (!STATEWIDE_OFFICES.includes(r.office) && !LEGISLATURE.has(r.office)) continue;
      const cycle = r.race_id.slice(0, 4);
      const key = `${r.office}-${cycle}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ key, label: `${OFFICE_LABEL[r.office]} ${cycle}`, office: r.office,
                 cycle, statewide: true });
    }
    // A statewide office expected tonight but not yet harvested anywhere
    // (Secretary of State before the first state stages it) is offered too,
    // its states reading "feed waiting" from their expected rows.
    for (const list of expected.values()) {
      for (const r of list) {
        if (!STATEWIDE_OFFICES.includes(r.office)) continue;
        const cycle = String(r.race_id).slice(0, 4);
        const key = `${r.office}-${cycle}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({ key, label: `${OFFICE_LABEL[r.office]} ${cycle}`, office: r.office, cycle, statewide: true });
      }
    }
    out.sort((a, b) => b.cycle.localeCompare(a.cycle) ||
      OFFICE_RANK[a.office] - OFFICE_RANK[b.office]);
    for (const m of out) {
      if (!m.statewide) continue;
      // How many states it would color, so the switcher can say "3 of 35".
      let states = 0, reporting = 0, nofeed = 0;
      for (const st of store.states()) {
        const r = primaryRace(st, m);
        if (!r) continue;
        states += 1;
        if (votesIn(r.race_id, r)) reporting += 1;
      }
      for (const k of seatsUp.keys()) {
        const [cycle, office, st] = k.split(" ");
        if (cycle === m.cycle && office === m.office && !primaryRace(st, m)) nofeed += 1;
      }
      m.states = states;
      m.reporting = reporting;
      m.noFeed = nofeed;
      m.seatList = [...seatsUp.keys()].some((k) => k.startsWith(`${m.cycle} `));
      m.summary = `${reporting} of ${states}${nofeed ? ` (+${nofeed} no feed)` : ""}`;
      // With the expected-races file the count is by race, not by state,
      // and every race on the ballot is in it: a results file wins, and the
      // rest are waiting (a job, no election published yet) or have no
      // live feed (certified-only, or nothing).
      const ids = new Set(store.registry ? (store.registry.races || [])
        .filter((r) => r.office === m.office && r.race_id.startsWith(`${m.cycle}-`))
        .map((r) => r.race_id) : []);
      const exp = new Map();
      for (const [k, list] of expected) {
        if (!k.startsWith(`${m.cycle} ${m.office} `)) continue;
        for (const e of list) { ids.add(e.race_id); exp.set(e.race_id, e); }
      }
      if (exp.size) {
        const n = { reporting: 0, staged: 0, waiting: 0, nolive: 0 };
        for (const id of ids) {
          if (store.hasResults(id)) {
            n[votesIn(id, store.race(id)) ? "reporting" : "staged"] += 1;
          } else {
            const f = (exp.get(id) || {}).feed;
            n[f === "staged" ? "staged" : f === "waiting" ? "waiting" : "nolive"] += 1;
          }
        }
        Object.assign(m, { total: ids.size, staged: n.staged, waiting: n.waiting, noLive: n.nolive });
        m.reporting = n.reporting;
        const parts = [n.staged && `${n.staged} staged`, n.waiting && `${n.waiting} waiting`,
                       n.nolive && `${n.nolive} no live feed`].filter(Boolean);
        m.summary = `${n.reporting} of ${ids.size} reporting${parts.length ? ` · ${parts.join(", ")}` : ""}`;
      }
      if (LEGISLATURE.has(m.office)) Object.assign(m, legislatureCounts(m));
    }
    // The office bar's counts likewise wait for the first poll.
    if (!dataReady()) {
      for (const m of out) if (m.summary || m.statewide || m.districts) { m.summary = "Loading…"; m.total = m.total || m.states || 1; }
    }
    return out;
  }

  /* A chamber counts by seat, not by state: "1 of 1" said nothing about
   * Pennsylvania's 25 Senate districts. The seats up are the file's units
   * once there is a file, else the expected row's district list. */
  function legislatureCounts(m) {
    const n = { total: 0, reporting: 0, staged: 0, waiting: 0, noLive: 0 };
    for (const st of new Set([...store.states(), ...[...pending.values()].map((r) => r.state)])) {
      const race = primaryRace(st, m);
      if (!race || !LEGISLATURE.has(race.office)) continue;
      // Not loaded for the count alone: by its expected seats until drawn.
      const data = store.peek(race.race_id);
      if (data) {
        for (const u of data.units || []) {
          n.total += 1;
          n[store.totalVotes(store.partyTotals(u.votes, race)) > 0 ? "reporting" : "staged"] += 1;
        }
      } else {
        const up = race.up ? race.up.size : 0;
        n.total += up;
        n[race.feed === "waiting" ? "waiting" : race.feed === "staged" ? "staged" : "noLive"] += up;
      }
    }
    const parts = [n.staged && `${n.staged} staged`, n.waiting && `${n.waiting} waiting`,
                   n.noLive && `${n.noLive} no live feed`].filter(Boolean);
    return { ...n, summary: `${n.reporting} of ${n.total} districts${n.reporting < n.total ? " reporting" : ""}` +
      (parts.length ? ` · ${parts.join(", ")}` : "") };
  }

  /* The mode without the counting: called once per state per frame, so it
   * is parsed from the key rather than looked up in raceModes(). */
  function mode() {
    const fixed = FIXED_MODES.find((m) => m.key === modeKey);
    if (fixed) return { ...fixed, statewide: false };
    // "state-house-2026": the office is everything before the year.
    const cut = modeKey.lastIndexOf("-");
    const office = modeKey.slice(0, cut), cycle = modeKey.slice(cut + 1);
    return { key: modeKey, label: `${OFFICE_LABEL[office] || office} ${cycle}`,
             office, cycle, statewide: true };
  }

  /* The race a state contributes to a statewide mode: the regular seat,
   * unless only a special has been harvested. Oklahoma 2022 had both; the
   * readout lists the other. */
  function primaryRace(st, m) {
    const races = store.racesFor(st, m.office, m.cycle);
    return races.find((r) => !r.special && store.hasResults(r.race_id)) ||
      races.find((r) => store.hasResults(r.race_id)) || races[0] ||
      // A legislature expected but not yet harvested (see pending).
      (LEGISLATURE.has(m.office) && [...pending.values()].find((r) =>
        r.state === st && r.office === m.office && r.race_id.startsWith(m.cycle))) || null;
  }

  function statewideVotes(data) {
    if (data.statewide && data.statewide.votes) return data.statewide.votes;
    // A file without a statewide block still has every unit, mapped or not.
    const out = {};
    for (const u of data.units || []) {
      for (const [k, v] of Object.entries(u.votes || {})) out[k] = (out[k] || 0) + (Number(v) || 0);
    }
    return out;
  }

  /** What is drawn when no race file is: the mode's baseline, or 2024. The
   *  House 2026 mode names house-2024 for its shapes and tier, not its colors. */
  function drawKey() {
    const m = mode();
    const k = m.baseline || m.geometry;
    return k && store.baseline(k) ? k : "pres-2024";
  }

  /** House 2026 at the district tier: each district from its own file. A
   *  district's own race chosen inside a state draws that race instead. */
  function districtMode() {
    return !raceId && !!mode().districts;
  }

  /** The thing being colored: a race id, or a baseline key. */
  function subject() {
    return raceId || drawKey();
  }

  /** At national zoom a statewide mode reads out and picks states. It draws
   *  each state's own units where its race file has them (statewideUnits),
   *  so stateLevel() is about the pointer and the readout, not the shapes. */
  function stateLevel() {
    return !focus && mode().statewide;
  }

  function seatListFor(m) {
    for (const k of seatsUp.keys()) if (k.startsWith(`${m.cycle} `)) return true;
    return false;
  }

  function stateOf(id) {
    const f = unitIndex.get(id);
    if (f) return f.properties.state;
    const m = /^([A-Z]{2})-/.exec(id);
    return m ? m[1] : null;
  }

  /* ------------------------------------------------------------ the cell */

  /* Everything a variable or the readout needs about one drawn shape, unit or
   * state, in one place. Coloring and reading out the same shape from two
   * different computations is how a map and its readout come to disagree. */
  function unitCell(id, rid = null) {
    // rid: the race a unit is drawn from at national zoom in a statewide
    // mode, where each state brings its own race (statewideUnits).
    if (!rid && blankState()) return { kind: "unit", id, noRace: true, race: null, data: null, subj: null, unit: null };
    const subj = rid || subject();
    const race = raceOf(subj);
    const unit = store.baselineUnit(subj, id);
    const live = rid || raceId;
    const data = live ? store.results(live) : null;
    const cell = { kind: "unit", id, race, data, subj, unit,
                   // Florida and Oklahoma print no line for an unopposed
                   // seat, so the baseline carries the winner with no votes.
                   unopposed: unit && unit.unopposed ? unit.winner || null : null,
                   votes: unit ? unit.votes : null,
                   totals: unit ? store.partyTotals(unit.votes, race) : null,
                   reporting: data ? store.reportingPct(unit, data) : null,
                   basis: data ? store.reportingBasis(unit, data) : null };
    // Half a state senate is elected each cycle (Pennsylvania: the odd
    // districts in 2024). A district the file leaves out was not on the
    // ballot, which is not the same as no data.
    if (race && LEGISLATURE.has(race.office)) {
      if (data ? !unit : race.up && !race.up.has(String(id))) cell.notUp = true;
      // Before the first file: what its expected row says about the feed.
      else if (!data) cell[FEED_STATE[race.feed] || "waiting"] = true;
    }
    if (rid ? subj !== baselineKey && store.baselineTier(subj) === store.baselineTier(baselineKey)
            : comparable()) {
      const was = store.baselineUnit(baselineKey, id);
      if (was) cell.baseTotals = store.partyTotals(was.votes, store.race(baselineKey));
      // The House 2024 map by district against 2024 presidential: DRA's
      // shares on the 2024 lines.
      else if (presCdOn() && store.baselineTier(subj) === "cd") {
        const pres = presCdVotes(String(id), "2024");
        if (pres) cell.baseTotals = pres;
      }
      // A legislature's district against 2024 president in the same lines.
      else if (presCdOn() && race && LEGISLATURE.has(race.office)) {
        const pres = legPresVotes(String(id));
        if (pres) cell.baseTotals = pres;
      }
    }
    return cell;
  }

  /* Why a race with no numbers on the wall has none. A results file is
   * authoritative when there is one; otherwise expected_<cycle>.json says
   * whether a job is waiting for the state to publish, whether the race
   * only ever arrives certified (by hand, through overrides.json), or
   * whether nothing stands behind it. Three different facts on camera:
   * "soon", "only later" and "not from us". */
  const FEED_STATE = { waiting: "waiting", "certified-only": "certOnly", none: "noLive" };

  function expectedFor(st, m, race) {
    const list = expected.get(`${m.cycle} ${m.office} ${st}`) || [];
    return (race && list.find((e) => e.race_id === race.race_id)) ||
      list.find((e) => !/special/.test(e.seat_type || "")) || list[0] || null;
  }

  function stateCell(st) {
    const m = mode();
    const race = primaryRace(st, m);
    const exp = expectedFor(st, m, race);
    if (!(race && store.hasResults(race.race_id)) && exp && exp.feed !== "staged") {
      const why = FEED_STATE[exp.feed] || "noLive";
      return { kind: "state", st, [why]: true, expected: exp,
               seat: seatsUp.get(`${m.cycle} ${m.office} ${st}`) || null };
    }
    if (!race) {
      // On the ballot but not on this wall: no adapter, or certified-only.
      // Drawing it as "no race" would tell a viewer Georgia has no Senate
      // race in 2026.
      const seat = seatsUp.get(`${m.cycle} ${m.office} ${st}`);
      return seat ? { kind: "state", st, noFeed: true, seat }
                  : { kind: "state", st, noRace: true };
    }
    const data = store.results(race.race_id);
    const cell = { kind: "state", st, race, data, subj: race.race_id, expected: exp,
                   others: store.racesFor(st, m.office, m.cycle).filter((r) => r !== race) };
    if (!data) { cell.awaiting = true; return cell; }
    cell.votes = statewideVotes(data);
    cell.totals = store.partyTotals(cell.votes, race);
    cell.reporting = store.reportingPct(data.statewide, data);
    cell.basis = store.reportingBasis(data.statewide, data);
    cell.precincts = data.statewide && data.statewide.precincts;
    if (comparableAtState()) {
      const sums = store.baselineStateTotals(baselineKey, stateOf);
      if (sums && sums.get(st)) cell.baseTotals = sums.get(st);
    }
    return cell;
  }

  /** A file that says it is a slice of the race (Harris County's own feed:
   *  source.partial, source.coverage "Harris County only"), whatever the
   *  expected file says about the state. */
  function selfPartial(data) {
    return !!(data && data.source && data.source.partial === true);
  }

  /** A file a fallback wrote: the New York Times or AP. Where our own feed
   *  is partial (IL, NJ, MS, WI), a fallback's file is the full count and
   *  replaces it, so the partial marking does not apply; the readout names
   *  the source. */
  const FALLBACKS = { nyt: "New York Times", ap: "AP" };
  function fromFallback(data) {
    return !!(data && data.source && FALLBACKS[data.source.provider]);
  }

  /* ---------------------------------------------------- House by district */

  /* The race id for a district shape: "PA-07" -> 2026-house-pa-07, and an
   * at-large seat -> -al (harvest.py's spelling; data/seats.js also reads
   * -00, so this does too). */
  function houseRaceId(cd) {
    const [st, d] = cd.split("-");
    // The live mode's cycle, not the current mode's: the switcher counts
    // House 2026 while the map shows something else.
    const base = `${FIXED_MODES.find((m) => m.districts).cycle}-house-${st.toLowerCase()}-`;
    if (d !== "AL") return base + d;
    return !store.results(base + "al") && store.results(base + "00") ? base + "00" : base + "al";
  }

  /* Why a district with no file has none. The expected file lists House
   * races when scripts/expected.py does; until then a state with a job for
   * its statewide races is presumed to bring its House races with it, since
   * every adapter emits them (house-2026.md), and a state with none has no
   * live feed. */
  function districtFeed(st, rid) {
    const own = (expected.get(`${rid.slice(0, 4)} house ${st}`) || []).find((e) => e.race_id === rid);
    if (own) return own.feed;
    for (const [k, list] of expected) {
      if (!k.startsWith(`${rid.slice(0, 4)} `) || !k.endsWith(` ${st}`)) continue;
      if (list.some((e) => e.feed === "staged" || e.feed === "waiting")) return "waiting";
    }
    return "none";
  }

  /* The 2024 presidential vote by district, on the 2026 and the 2024 lines
   * (baselines/pres-2024-cd.json, built by scripts/build_pres_cd_baseline.py
   * from Dave's Redistricting App). Shares, not counts: swing, not turnout
   * (presCdHere). With Compare to on 2024 presidential, a House map's swing
   * is the House margin less the Harris-Trump margin in the same place --
   * on the same lines, so it holds in the states that redrew too (the
   * user, November 10: "why can't I do swing from 2024 president???").
   * Fetched the first time it is wanted. */
  let presCd = null;                 // null, "loading", false (none), or { "2026": Map, "2024": Map }
  function presCdReady() {
    if (presCd && presCd !== "loading") return true;
    if (presCd === null && bundle) {
      presCd = "loading";
      getJSON(`${bundle.base}/baselines/pres-2024-cd.json`).then((d) => {
        const m = (list) => new Map((list || []).map((u) => [u.id, u.votes]));
        presCd = { "2026": m(d.lines && d.lines["2026"]), "2024": m(d.lines && d.lines["2024"]) };
        changed();
      }).catch(() => { presCd = false; });
    }
    return false;
  }
  const presCdOn = () => baselineKey === "pres-2024";
  /** Swing here is against presCd: a House map by district, 2024 presidential on. */
  const presCdHere = () => presCdOn() && !stateLevel() && (districtMode() || store.baselineTier(subject()) === "cd");
  /** 2024 presidential { dem, rep, other } (parts per million) for a district id on these lines. */
  function presCdVotes(id, lines) {
    if (!presCdOn() || !presCdReady()) return null;
    const v = presCd[lines] && presCd[lines].get(id);
    return v ? store.partyTotals(v, null) : null;
  }

  /* The 2024 presidential vote by legislative district (data/district_pres.js),
   * for Swing and Turnout on a legislature map with Compare to on 2024
   * president (the user, November 11). Pennsylvania's are counts from Dave's
   * Redistricting App's district totals, on the 2022 lines that are 2024's
   * and 2026's; West Virginia's are estimates from precincts laid over the
   * districts, so its maps say so and leave Turnout out. */
  const LEG_DIST_ID = /^[A-Z]{2}-(\d{3}|S\d{2})$/;
  const LEG_PRES_EST = new Set(["WV"]);
  const legPresMemo = new Map();
  /** { dem, rep, other } for a legislative district id, or null. */
  function legPresVotes(id) {
    if (!presCdOn()) return null;
    if (!legPresMemo.has(id)) {
      const v = LEG_DIST_ID.test(id) && DISTRICT_PRES_2024[id];
      legPresMemo.set(id, v ? { dem: v[0], rep: v[1], other: v[2] || 0 } : null);
    }
    return legPresMemo.get(id);
  }
  /** A state has 2024 presidential numbers for its legislative districts. */
  const legPresState = (st) => !!st && (`${st}-001` in DISTRICT_PRES_2024 || `${st}-S01` in DISTRICT_PRES_2024);
  /** The legislature race on the map, if that is what is on it. */
  function legRaceNow() {
    const r = raceOf(subject());
    return r && LEGISLATURE.has(r.office) ? r : null;
  }
  /** Swing here is against 2024 president by legislative district. */
  const legPresHere = () => presCdOn() && !stateLevel() && !!legRaceNow() && legPresState(legRaceNow().state);
  /** "2024 president", with "(est.)" where the district numbers are estimates. */
  const presVsLabel = (st) => `2024 president${st && LEG_PRES_EST.has(st) ? " (est.)" : ""}`;

  function districtCell(id) {
    const st = id.slice(0, 2);
    const rid = houseRaceId(id);
    const data = store.results(rid);
    const race = store.race(rid);
    const cell = { kind: "district", id, st, rid, race, data, subj: rid, redrawn: redrawn.has(st) };
    // A partial feed's district file holds only the counties that feed
    // covers (Illinois: the collar counties), so its total is a slice.
    cell.expected = (expected.get(`${rid.slice(0, 4)} house ${st}`) || []).find((e) => e.race_id === rid) || null;
    cell.partial = (!!(cell.expected && cell.expected.partial) || selfPartial(data)) && !fromFallback(data);
    if (!data) {
      // Called with no results file: an unopposed seat in a state that prints
      // no votes for one (FL-10, Maxwell Frost, November 2026: AP calls it,
      // the feed has nothing to count, so harvest makes no file). The call
      // decides it: drawn as won, read out as unopposed.
      const S = seatsSrc();
      const call = S && S.call && S.call(rid);
      if (call) {
        cell.calledOnly = call;
        cell.unopposed = call.party;
        return cell;
      }
      const f = districtFeed(st, rid);
      cell[f === "staged" ? "awaiting" : FEED_STATE[f] || "noLive"] = true;
      return cell;
    }
    cell.votes = statewideVotes(data);
    cell.totals = store.partyTotals(cell.votes, race);
    cell.reporting = store.reportingPct(data.statewide, data);
    cell.basis = store.reportingBasis(data.statewide, data);
    cell.precincts = data.statewide && data.statewide.precincts;
    // Against the same-numbered 2024 district, which is the same place
    // only where the lines did not move.
    if (!cell.redrawn && store.baselineTier(baselineKey) === "cd") {
      const was = store.baselineUnit(baselineKey, id);
      if (was) cell.baseTotals = store.partyTotals(was.votes, store.race(baselineKey));
    } else if (presCdOn()) {
      // The same district on the 2026 lines, redrawn or not.
      const was = presCdVotes(id, "2026");
      if (was) cell.baseTotals = was;
    }
    return cell;
  }

  /* A district's county piece (geo/detail/cd-pieces, scripts/build_cd_pieces.py):
   * AP counts a House race by the part of each county inside the district,
   * a unit of the district's own file keyed by county FIPS. Null where the
   * file has no such unit (a feed by district total only, Illinois's). */
  function pieceCell(f) {
    const p = f.properties;
    const rid = houseRaceId(p.cd);
    const data = store.results(rid);
    const unit = data && (data.units || []).find((u) => u.id === p.fips);
    if (!unit) return null;
    const race = store.race(rid);
    return { kind: "piece", id: p.id, cd: p.cd, st: p.state, rid, race, data, subj: rid, unit,
             votes: unit.votes, totals: store.partyTotals(unit.votes, race),
             reporting: store.reportingPct(unit, data), basis: store.reportingBasis(unit, data) };
  }

  /* The seat count the switcher and the national readout give, by district:
   * reporting, staged (a file of zeros), waiting, no live feed. */
  function districtCounts() {
    const n = { reporting: 0, staged: 0, waiting: 0, nolive: 0, lead: { dem: 0, rep: 0, ind: 0 } };
    for (const f of geo.cds) {
      const c = districtCell(f.properties.id);
      if (c.data) {
        if (store.totalVotes(c.totals) > 0) {
          n.reporting += 1;
          const s = leadSide(c, "margin");
          if (s && cellValue(c, "margin") !== 0) n.lead[s] += 1;
        } else n.staged += 1;
      } else if (c.awaiting) n.staged += 1;
      else if (c.waiting) n.waiting += 1;
      else n.nolive += 1;
    }
    const parts = [n.staged && `${n.staged} staged`, n.waiting && `${n.waiting} waiting`,
                   n.nolive && `${n.nolive} no live feed`].filter(Boolean);
    return { total: geo.cds.length, reporting: n.reporting, staged: n.staged, waiting: n.waiting,
             noLive: n.nolive, leading: n.lead, states: null, noFeed: 0,
             summary: `${n.reporting} of ${geo.cds.length} reporting${parts.length ? ` · ${parts.join(", ")}` : ""}` };
  }

  /* A redrawn state's districts on the 2024 shapes would put PA-07's votes
   * on a district that no longer exists there. So such a state is drawn as
   * itself, patterned, and its districts are listed in the readout. */
  let redrawnPat = null;
  onThemeChange(() => { redrawnPat = null; });
  function redrawnFill() {
    const T = theme();
    if (!redrawnPat) {
      const c = document.createElement("canvas");
      c.width = c.height = 10;
      const g = c.getContext("2d");
      g.fillStyle = T.paper;
      g.fillRect(0, 0, 10, 10);
      g.strokeStyle = T.warn;
      g.lineWidth = 1.4;
      g.beginPath();
      g.moveTo(0, 10); g.lineTo(10, 0);
      g.moveTo(0, 0); g.lineTo(10, 10);
      g.stroke();
      redrawnPat = view.ctx.createPattern(c, "repeat");
    }
    const k = view.transform.k || 1;
    if (redrawnPat.setTransform && window.DOMMatrix) redrawnPat.setTransform(new DOMMatrix().scale(1 / k));
    return redrawnPat;
  }

  /** The districts of a state in number order, as cells. */
  /** "Lake County only" / "Lake and Will counties only", from the file's units. */
  function partialWhat(c) {
    if (c.data && c.data.source && c.data.source.coverage) return c.data.source.coverage;
    const names = (c.data && c.data.units || [])
      .map((u) => u.name || ((unitIndex.get(u.id) || {}).properties || {}).name)
      .filter(Boolean).sort();
    if (!names.length) return "a slice of the district";
    const list = names.length === 1 ? names[0]
      : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
    return `${list} ${names.length === 1 ? "County" : "counties"} only`;
  }

  /* A partial count keeps its color, striped with paper, so it still says
   * who leads the slice counted but cannot be read as the district. */
  const partialPats = new Map();
  onThemeChange(() => partialPats.clear());
  function partialFill(color) {
    let pat = partialPats.get(color);
    if (!pat) {
      const c = document.createElement("canvas");
      c.width = c.height = 8;
      const g = c.getContext("2d");
      g.fillStyle = color;
      g.fillRect(0, 0, 8, 8);
      g.strokeStyle = theme().paper;
      g.globalAlpha = 0.6;
      g.lineWidth = 2;
      g.beginPath();
      g.moveTo(-2, 2); g.lineTo(2, -2);
      g.moveTo(-2, 10); g.lineTo(10, -2);
      g.moveTo(6, 10); g.lineTo(10, 6);
      g.stroke();
      pat = view.ctx.createPattern(c, "repeat");
      partialPats.set(color, pat);
    }
    const k = view.transform.k || 1;
    if (pat.setTransform && window.DOMMatrix) pat.setTransform(new DOMMatrix().scale(1 / k));
    return pat;
  }

  function districtCellsIn(st) {
    return (cdsByState.get(st) || []).map((f) => f.properties.id).sort().map(districtCell);
  }

  /* The state's raw vote by party over a by-district race, above the seat
   * count in a state's House aside (the user, November 11: the seat bar's
   * popular-vote line, which there is the nation's): Democrats left in blue, Republicans right in red, each
   * with its two-party share; no label, no letters. Summed over the
   * state's districts as the aside reads them, every
   * candidate of a party together, so a same-party race (CA-12, two
   * Democrats) counts toward that party. Blank and void lines are not
   * votes; anyone else is a muted note at 2% or more. "" with no votes. */
  const NOT_VOTES = /^(blank|void|over|under)/i;
  function partyVoteSums(list) {
    const n = { dem: 0, rep: 0, other: 0, seats: 0, oneSided: 0 };
    for (const { votes, race, called } of list) {
      // Called with no count (Florida prints none for an unopposed seat):
      // uncontested, as data/seats.js popularVote counts it.
      if (!votes) { if (called) n.oneSided += 1; continue; }
      const t = store.partyTotals(votes, race);
      let blank = 0;
      for (const k in votes) if (NOT_VOTES.test(k)) blank += Number(votes[k]) || 0;
      const o = Math.max(0, t.other - blank);
      if (!(t.dem + t.rep + o)) { if (called) n.oneSided += 1; continue; }
      n.dem += t.dem; n.rep += t.rep; n.other += o; n.seats += 1;
      if (!t.dem || !t.rep) n.oneSided += 1;
    }
    return n;
  }
  function partyVoteRow(list) {
    const n = partyVoteSums(list);
    const two = n.dem + n.rep;
    if (!two) return "";
    const side = (p) => `<span style="color:${partyColor(p)}">${fmt(n[p])}` +
      `<i style="font-style:normal;font-weight:400;font-size:11px;color:var(--ink-soft)"> · ${d3.format(".1f")(100 * n[p] / two)}%</i></span>`;
    const other = n.other >= 0.02 * (two + n.other)
      ? `<p class="mw-statepv-other" style="margin:0 0 4px;font-size:11px;color:var(--ink-soft)">Other ${fmt(n.other)} votes</p>` : "";
    return `<div class="mw-statepv" style="display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap;` +
      `font-size:13px;font-weight:600;font-variant-numeric:tabular-nums;margin:0 0 ${other ? 2 : 6}px">` +
      `${side("dem")}${side("rep")}</div>` + other;
  }

  /* Every district of a state in a table: who leads and by how much, or why
   * there is nothing. Used for a redrawn state, and inside any state with
   * nothing under the pointer. */
  function districtTable(st) {
    const cells = districtCellsIn(st);
    if (!cells.length) return "";
    const lead = { dem: 0, rep: 0, ind: 0 };
    const was = { dem: 0, rep: 0, ind: 0 };     // the compare-to election, before votes
    const swatch = (p) => `<span style="display:inline-block;width:8px;height:8px;border-radius:2px;background:${partyColor(p)}"></span>`;
    const label = esc(store.baselineLabel(baselineKey));
    const rows = cells.map((c) => {
      const d = c.id.slice(3);
      let who = "", by = "";
      if (c.data && store.totalVotes(c.totals) > 0) {
        const t = topOf(c);
        const side = leadSide(c, "margin");
        if (side && cellValue(c, "margin") !== 0) lead[side] += 1;   // a tie leads nobody
        // topTwo folds a party's candidates together and may carry no name;
        // the candidate rows have the leader's.
        const top = t && store.candidateRows(c.votes, c.race).find((r) => r.party === t.leader.party);
        const name = t && (t.leader.name || (top && top.name) || t.leader.key);
        const m = cellValue(c, "margin");
        // A check once the race is called for the leader (calls.json).
        const call = t && callFor(c);
        const sw = t ? (t.same && t.leader.alt ? altColor(t.same) : partyColor(t.leader.party)) : "";
        const sn = (n) => (surname(n) || "").toLowerCase();
        const won = call && call.party === t.leader.party && (!t.same || !call.winner || sn(call.winner) === sn(name))
          ? ` <span class="mw-won" title="Called by ${esc(call.by)}" style="color:${sw};font-weight:800">✓</span>` : "";
        who = t ? `<span style="display:inline-block;width:8px;height:8px;border-radius:2px;background:${sw}"></span> ${esc(name)}${won}` : "";
        // Color on Swing: the swing in the margin's place.
        const swg = swingText(c);
        by = `${swg ? (swg.value === "n/a" ? "swing n/a" : `${swg.value} swing`) : m === 0 ? "Tied" : marginLabel(m, t)}${c.reporting != null ? ` · ${d3.format(".0f")(c.reporting)}%` : ""}` +
          (c.partial ? ` · <span style="color:var(--warn)">partial</span>` : "");
      } else {
        by = c.data || c.awaiting ? "awaiting votes" : c.waiting ? "feed waiting" : c.certOnly ? "override only" : "no live feed";
        if (c.calledOnly) {
          const w = calledOnlyLine(c);
          who = `<span style="display:inline-block;width:8px;height:8px;border-radius:2px;background:${partyColor(w.party)}"></span> ${esc(w.name)}` +
            ` <span class="mw-won" title="Called by ${esc(w.by)}" style="color:${partyColor(w.party)};font-weight:800">✓</span>`;
          by = w.alone ? "unopposed" : "called";
        }
        // What the Swing map shows for it until then: the compare-to election.
        const b = variable === "swing" && !c.calledOnly ? compareCell(c) : null;
        const m = b && cellValue(b, "margin");
        if (m != null) {
          const side = m > 0 ? "dem" : m < 0 ? "rep" : null;
          const p = b.unopposed || (topOf(b) && topOf(b).leader.party) || side;
          if (p) was[p === "dem" || p === "rep" ? p : "ind"] += 1;
          who = `${p ? swatch(p) : ""} <span style="color:var(--ink-soft)">${label}</span>`;
          by = `${b.unopposed ? "unopposed" : marginLabel(m, topOf(b))} · ${by}`;
        }
      }
      return `<tr><td style="padding:2px 6px 2px 0;font-weight:600">${d === "AL" ? "AL" : Number(d)}</td>
        <td style="padding:2px 6px">${who}</td>
        <td style="padding:2px 0;text-align:right;color:var(--ink-soft);white-space:nowrap">${by}</td></tr>`;
    }).join("");
    const counted = lead.dem + lead.rep + lead.ind;
    const shown = was.dem + was.rep + was.ind;
    const head = counted
      ? `Leading: D ${lead.dem} · R ${lead.rep}${lead.ind ? ` · other ${lead.ind}` : ""} of ${cells.length}`
      : `${cells.length} district${cells.length === 1 ? "" : "s"}, none reporting` +
        (shown ? `. Shown until votes: ${label}, D ${was.dem} · R ${was.rep}${was.ind ? ` · other ${was.ind}` : ""}` : "");
    const list = cells.map((c) => ({ votes: c.data ? c.votes : null, race: c.race, called: !!(c.calledOnly || callFor(c)) }));
    // A 2026 House view: the delegation in the control strip's look, in
    // place of the vote line and the "Leading" count (apps/seatbar.js
    // delegationStripHTML). Other years, and before any votes, as before.
    const m = mode();
    const S = m.cycle === "2026" && m.office === "house" ? seatsSrc() : null;
    const mine = S ? S.seats("house").filter((s) => s.state === st) : [];
    const strip = mine.length === cells.length
      ? delegationStripHTML({ seats: mine, pv: partyVoteSums(list), title: `${st} delegation` }) : "";
    return (strip || partyVoteRow(list) + `<p class="hint" style="margin:0 0 6px">${head}</p>`) +
      `<table class="cands" style="width:100%;border-collapse:collapse;margin:0 0 10px;font-variant-numeric:tabular-nums">${rows}</table>`;
  }

  const NEW_LINES_NOTE = "New district lines for 2026, drawn from the Census 120th Congress " +
    "districts. Swing and turnout against 2024 are off here: the same number is a different place.";
  const REDRAWN_NOTE = "New district lines for 2026. The map has only the 2024 shapes, " +
    "so this state's districts are listed here, not drawn.";
  const OLD_LINES_NOTE = "New district lines for 2026. The lines drawn are 2024's, for reference; " +
    "this state's 2026 districts are listed here.";

  /* Until a race has a results file, who is running: the Wikipedia list
   * (registry/candidates_2026.json), majors first, as the boards print it.
   * Once a file exists its registry candidates are the ones read out. */
  function onBallot(rid) {
    const list = rid && ballots.get(rid);
    if (!list || !list.length) return "";
    const m = /^(\d{4})-(sen|gov|sos|house|statehouse|statesenate)-([a-z]{2})/.exec(rid);
    const like = m && { race_id: rid, state: m[3].toUpperCase(),
      office: { sen: "senate", gov: "governor", sos: "secretary-of-state", statehouse: "state-house", statesenate: "state-senate" }[m[2]] || m[2] };
    return `<p class="hint">On the ballot: ${ballotText(like ? list.map((c) => ({ ...c, incumbent: store.isIncumbent(like, c.name) })) : list)}</p>`;
  }

  /** The race id a statewide cell with no file stands for. */
  function cellRaceId(c) {
    if (c.race) return c.race.race_id;
    if (c.expected && c.expected.race_id) return c.expected.race_id;
    const m = mode();
    const office = { senate: "sen", governor: "gov", "secretary-of-state": "sos" }[m.office] || m.office;
    return `${m.cycle}-${office}-${c.st.toLowerCase()}${c.seat && c.seat.special ? "-special" : ""}`;
  }

  /** A race called with no results file: who won, unopposed, and why there
   *  is no count. No vote table, no margin. */
  function calledOnlyLine(c) {
    const call = c.calledOnly;
    const like = { race_id: c.rid, state: c.st, office: "house" };
    const list = ballots.get(c.rid) || [];
    const name = call.winner || (list[0] && list[0].name) || "";
    const inc = name && store.isIncumbent(like, name);
    // One name on the ballot (or none listed): unopposed.
    const alone = list.length <= 1;
    return { name, inc, alone, party: call.party, by: call.by };
  }
  function calledOnlyHTML(c) {
    const w = calledOnlyLine(c);
    const swatch = `<span style="display:inline-block;width:8px;height:8px;border-radius:2px;background:${partyColor(w.party)}"></span>`;
    const check = `<span class="mw-won" title="Called by ${esc(w.by)}" style="color:${partyColor(w.party)};font-weight:800">✓</span>`;
    return `<div class="mw-calledonly"><p style="margin:0 0 6px;font-weight:700">${swatch} ${esc(w.name)}${w.inc ? ' <span title="Incumbent" style="color:var(--ink-soft);font-size:11px;font-weight:400">(i)</span>' : ""} ${check}</p>` +
      `<p class="hint" style="margin:0 0 8px">${w.alone
        ? `Unopposed. ${esc(stateName(c.st))} doesn't count votes for unopposed candidates.`
        : "No vote count on this wall for this race."} Called by ${esc(w.by)}.</p></div>`;
  }

  function districtReadout(id) {
    const c = districtCell(id);
    const d = id.slice(3);
    const pvi = districtPVI(id);
    let html = `<h2>${esc(stateName(c.st))} ${d === "AL" ? "at-large" : `District ${Number(d)}`}</h2>` +
      `<p class="hint" style="margin:-6px 0 10px">${esc(mode().label)}${pvi && !c.data
        ? `<span class="mw-pvi-tag"> · <span title="${esc(PVI_NOTE)}">PVI <span style="color:var(--ink);font-weight:600">${pvi}</span></span></span>` : ""}</p>`;
    const pviNote = pvi ? `<p class="hint mw-pvi" style="margin:6px 0 0;font-size:0.786rem">${esc(PVI_NOTE)}</p>` : "";
    if (c.calledOnly) return html + calledOnlyHTML(c) + pviNote;
    if (!c.data) {
      const what = c.awaiting ? "results file staged; no votes yet."
        : c.waiting ? "feed waiting for the state to publish its 2026 results."
        : c.certOnly ? "no live feed. Numbers arrive only as an override, from certified results."
        : "no live feed for this race.";
      return html + `<p class="hint">${what}</p>` + compareDl(c) + ratingDl(c) + onBallot(c.rid) + pviNote;
    }
    if (c.partial) {
      html += `<p class="hint" style="color:var(--warn);font-weight:600">Partial: ${esc(partialWhat(c))}, not the district total.</p>`;
    }
    html += flipHint(c);
    html += candHead(c, pvi) + candidateTable(c.votes, c.race, null, callFor(c));
    if (awaiting(c)) html += compareDl(c);
    return html + unmappedNote(c.data) + srcLine(c) + pviNote;
  }

  /* Votes in a race file's units with no shape: AP's "Overseas Absentee"
   * (Alaska, Rhode Island, Maine), a town AP names that the map has no
   * id for. They are in the total above; the note says they are not drawn
   * (Alaska, November 10). */
  function unmappedNote(data) {
    const left = ((data && data.units) || []).filter((u) => u.id == null)
      .map((u) => ({ name: u.name || "unnamed", n: d3.sum(Object.values(u.votes || {})) }))
      .filter((u) => u.n > 0).sort((a, b) => b.n - a.n);
    if (!left.length) return "";
    const names = left.slice(0, 2).map((u) => u.name).join(", ") + (left.length > 2 ? ` and ${left.length - 2} more` : "");
    return `<p class="hint mw-unmapped" style="margin:4px 0 0;font-size:0.786rem">Not on the map: ${esc(names)}, ` +
      `${d3.format(",")(d3.sum(left, (u) => u.n))} votes, counted in the total.</p>`;
  }

  /** A district's county piece: its own count, and the district's beside it. */
  function pieceReadout(f) {
    const p = f.properties;
    const c = pieceCell(f);
    if (!c) return districtReadout(p.cd);
    const d = p.cd.slice(3);
    const where = `${stateName(p.state)} ${d === "AL" ? "at-large" : `District ${Number(d)}`}`;
    // "(part)" where the district takes only some of the county (the user,
    // November 9); a whole county is just its name. The PVI is the district's.
    const pvi = districtPVI(p.cd);
    return `<h2>${esc(c.unit.name || p.name)}${p.part ? ` <span style="font-weight:400;color:var(--ink-soft)">(part)</span>` : ""}</h2>` +
      `<p class="hint" style="margin:-6px 0 10px">${esc(where)}</p>` +
      candHead(c, pvi) + candidateTable(c.votes, c.race, null, callFor(c)) + srcLine(c) +
      (pvi ? `<p class="hint mw-pvi" style="margin:6px 0 0;font-size:0.786rem">${esc(PVI_NOTE)}</p>` : "");
  }

  /** A baseline's state total, for the readout under a county at national zoom. */
  function baselineStateCell(st) {
    const key = drawKey();
    const sums = store.baselineStateTotals(key, stateOf);
    const t = sums && sums.get(st);
    return t ? { kind: "state", st, subj: key, votes: t, totals: t } : null;
  }

  /* Swing and turnout need a baseline at the same tier as the thing being
   * colored. At national zoom in a statewide mode both are states -- any
   * baseline file sums to states -- so the question is answerable whenever
   * the baseline is a file rather than another state's race. */
  function comparableAtState() {
    return !!store.baseline(baselineKey) && !store.race(baselineKey);
  }

  function comparable() {
    if (stateLevel()) return comparableAtState();
    if (districtMode()) return store.baselineTier(baselineKey) === "cd" || (presCdOn() && presCdReady());
    const subj = subject();
    if (subj === baselineKey) return false;
    const tier = store.baselineTier(subj);
    if (tier === "cd" && presCdOn()) return presCdReady();
    const lr = raceOf(subj);
    if (presCdOn() && lr && LEGISLATURE.has(lr.office)) return legPresState(lr.state);
    return !!tier && tier === store.baselineTier(baselineKey);
  }

  function variableAvailable(key) {
    // DRA's district numbers are shares: no turnout against them.
    if (key === "turnout") return comparable() && !presCdHere() &&
      !(legPresHere() && LEG_PRES_EST.has(legRaceNow().state));
    if (key === "swing") return comparable();
    if (key === "rating" || key === "vsrating") return ratingsHere();
    // Reporting is a property of a count in progress. A baseline file is a
    // certified result, and calling every county "100% reported" would be a
    // map of nothing.
    if (key === "reporting") return stateLevel() || districtMode() || !!raceId;
    return true;
  }

  function variableNote(key) {
    if (variableAvailable(key)) return null;
    if (key === "reporting") return "Only a race file reports progress";
    if (key === "rating" || key === "vsrating") return "Ratings are for 2026 races";
    if (subject() === baselineKey) return "Pick a different baseline to compare against";
    if (key === "turnout" && presCdHere() && comparable()) return "2024 by district has shares, not vote counts";
    if (key === "turnout" && legPresHere()) return "2024 by district here is an estimate, not a count";
    return "No baseline at this tier";
  }

  const share = (t) => (t ? store.twoPartyDemShare(t) : null);
  const bothParties = (t) => !!t && t.dem > 0 && t.rep > 0;

  /* Who leads a cell, computed once per cell. */
  function topOf(c) {
    if (!c || !c.votes) return null;
    if (c._top === undefined) {
      const race = c.race || store.race(c.subj);
      const pair = samePair(race);
      c._top = pair ? pairTopTwo(c.votes, race, pair) : store.topTwo(c.votes, race);
    }
    return c._top;
  }

  /* A race whose two leading candidates (over the whole race) are of one
   * party: { party, lead, trail } by candidate id, else null. Legislature
   * files hold every district at once and are never one pair. */
  const pairMemo = new Map();
  function samePair(race) {
    if (!race || !race.race_id || LEGISLATURE.has(race.office)) return null;
    const data = store.results(race.race_id);
    if (!data) return null;
    const memo = pairMemo.get(race.race_id);
    if (memo && memo.data === data) return memo.pair;
    const party = new Map((race.candidates || []).map((x) => [x.id, x.party]));
    const tot = new Map();
    const add = (votes) => { for (const [k, v] of Object.entries(votes || {})) tot.set(k, (tot.get(k) || 0) + (Number(v) || 0)); };
    if (data.statewide && data.statewide.votes) add(data.statewide.votes);
    else for (const u of data.units || []) add(u.votes);
    const top = [...tot].filter(([k]) => party.has(k)).sort((a, b) => b[1] - a[1]);
    let pair = null;
    if (top.length >= 2 && top[0][1] > 0) {
      const p = party.get(top[0][0]);
      if ((p === "dem" || p === "rep") && party.get(top[1][0]) === p) pair = { party: p, lead: top[0][0], trail: top[1][0] };
    }
    pairMemo.set(race.race_id, { data, pair });
    return pair;
  }

  /** topTwo by candidate rather than by party, for a same-party race. */
  function pairTopTwo(votes, race, pair) {
    const byId = new Map((race.candidates || []).map((x) => [x.id, x]));
    const rows = Object.entries(votes || {}).filter(([k]) => byId.has(k))
      .map(([k, v]) => ({ key: k, party: byId.get(k).party || "other", name: byId.get(k).name, votes: Number(v) || 0, alt: k === pair.trail }))
      .sort((a, b) => b.votes - a.votes);
    const [a, b] = rows;
    if (!a || a.votes <= 0) return null;
    const bv = b ? b.votes : 0;
    return { leader: a, second: b || null, pts: (100 * (a.votes - bv)) / (a.votes + bv), lead: a.votes - bv, same: pair.party };
  }

  /** The side a shape is colored from: leadSide, or the runner-up's own
   *  ramp ("alt-dem", "alt-rep") where they lead in a same-party race. */
  function colorSide(c, key = variable) {
    const s = leadSide(c, key);
    const t = s && topOf(c);
    return t && t.same && t.leader.alt ? `alt-${t.same}` : s;
  }

  /** A candidate's color: the runner-up of a same-party race has theirs. */
  function candColor(race, id, party) {
    const pair = samePair(race);
    return pair && id === pair.trail ? altColor(pair.party) : partyColor(party);
  }

  function altSteps(party) {
    const css = getComputedStyle(document.documentElement).getPropertyValue(`--alt-${party}-steps`);
    const list = css.split(",").map((x) => x.trim()).filter(Boolean);
    return list.length >= 2 ? list : ALT_STEPS[party];
  }
  const altColor = (party) => { const st = altSteps(party); return st[st.length - 1]; };

  /* "dem", "rep", or "ind" for anyone else ahead -- King in Maine, Osborn in
   * Nebraska -- who is colored on a ramp of their own rather than as a
   * Democrat or as nothing. Only margin and lead have a side. */
  function leadSide(c, key = variable) {
    if (key !== "margin" && key !== "lead") return null;
    if (c && c.unopposed) return c.unopposed === "rep" ? "rep" : c.unopposed === "dem" ? "dem" : "ind";
    const t = topOf(c);
    if (!t) return null;
    const p = t.leader.party;
    return p === "dem" || p === "rep" ? p : "ind";
  }

  function cellValue(c, key = variable) {
    if (!c || c.noRace || c.noFeed || c.waiting || c.certOnly || c.noLive || c.awaiting || !c.totals) return null;
    // An unopposed seat is the most one-sided result there is, not a
    // missing one; it is drawn at the end of the ramp and nothing else.
    if (c.unopposed && key === "margin") return c.unopposed === "dem" ? 100 : c.unopposed === "rep" ? -100 : null;
    const total = store.totalVotes(c.totals);
    if (key === "reporting") return c.reporting;
    // Nothing counted is not a margin of zero and not a turnout of zero.
    if (total <= 0) return null;
    if (key === "margin" || key === "lead") {
      // The two leading contenders, not Democrat against Republican: see
      // store.topTwo. Signed for the parties (D positive, R negative); an
      // independent's lead is positive and leadSide() says whose it is.
      const t = topOf(c);
      if (!t) return null;
      const v = key === "margin" ? t.pts : t.lead;
      return t.leader.party === "rep" ? -v : v;
    }
    if (!variableAvailable(key) || !c.baseTotals) return null;
    if (key === "swing") {
      // A two-party shift needs both parties at both ends: with no
      // Republican (CA-12, Simon against Joyce) the Democratic share is 100%
      // and the "swing" a number about the ballot, not the voters.
      if (!bothParties(c.totals) || !bothParties(c.baseTotals)) return null;
      const a = share(c.totals), b = share(c.baseTotals);
      return a == null || b == null ? null : (a - b) * 200;
    }
    if (key === "turnout") {
      const was = store.totalVotes(c.baseTotals);
      return was > 0 ? total / was : null;
    }
    return null;
  }

  /** A race file whose every count is zero: staged, polls not closed. */
  function awaiting(c) {
    if (!c || c.noRace || c.notUp || c.noFeed || c.waiting || c.certOnly || c.noLive) return false;
    if (c.awaiting) return true;
    return !!(c.data && c.totals && store.totalVotes(c.totals) === 0);
  }

  /* --------------------------------------------------- against the ratings */

  /* The pre-election ratings (data/ratings.js): Cook for Senate, governor
   * and House, StateNavigate for Pennsylvania's legislature, all 2026. A race
   * is rated as a whole, so a Senate race's counties all carry the state's
   * rating and are judged on the state's count; a legislature's districts
   * are each a race of their own. */
  const RATED_RACE = /^(\d{4})-(sen|gov|house|statehouse|statesenate)-([a-z]{2})(?:-(.+))?$/;

  /** The seat data/ratings.js keys a race by, or null. */
  function ratedSeat(rid, unit) {
    const m = RATED_RACE.exec(rid || "");
    if (!m || m[1] !== "2026") return null;
    const st = m[3].toUpperCase();
    switch (m[2]) {
      case "sen": return { chamber: "senate", state: st };
      case "gov": return { chamber: "governor", state: st };
      case "house": return { chamber: "house", label: `${st}-${/^(al|00)$/.test(m[4] || "") ? "AL" : m[4]}` };
      case "statehouse": return unit ? { chamber: `${m[3]}-house`, unitId: String(unit) } : null;
      // West Virginia's unexpired terms (2026-statesenate-wv-unexpired) are
      // rated apart from the regular seat in the same district: "WV-S03:unexpired".
      case "statesenate": return unit ? { chamber: `${m[3]}-senate`, unitId: m[4] ? `${unit}:${m[4]}` : String(unit) } : null;
      default: return null;
    }
  }

  function ratingsHere() {
    if (raceId) return !!ratedSeat(raceId, "-");
    const m = mode();
    return m.cycle === "2026" && (m.statewide || !!m.districts);
  }

  /** The race a cell is rated as: { rid, unit, own } (own: the cell is that race). */
  function ratedRace(c) {
    if (c.kind === "district") return { rid: c.rid, own: true };
    if (c.kind === "state") return { rid: cellRaceId(c), own: true };
    const r = c.race;
    if (r && LEGISLATURE.has(r.office)) return { rid: r.race_id, unit: c.id, own: true };
    if (r && ratedSeat(r.race_id)) return { rid: r.race_id, own: false };
    // A county of a 2026 statewide race whose state has no file yet.
    const st = stateOf(c.id), m = mode();
    if (st && m.statewide && m.cycle === "2026" && !LEGISLATURE.has(m.office)) {
      return { rid: cellRaceId(stateCell(st)), own: false };
    }
    return null;
  }

  /** A cell's rating: Cook's or StateNavigate's label, parsed. Null if unrated. */
  function ratingOf(c) {
    if (!c) return null;
    const r = ratedRace(c);
    const seat = r && ratedSeat(r.rid, r.unit);
    const label = seat && ratingFor(seat);
    const parsed = parseRating(label);
    if (!parsed) return null;
    return { ...r, label, parsed, shown: legLabel(seat) || label, src: ratingSource(seat) };
  }

  /** Who leads the rated race, or null before a vote is counted. */
  function raceLeader(R, c) {
    if (R.own) return cellValue(c, "margin") == null ? null : topOf(c);
    const data = store.results(R.rid);
    if (!data) return null;
    const race = store.race(R.rid);
    const votes = statewideVotes(data);
    if (store.totalVotes(store.partyTotals(votes, race)) <= 0) return null;
    return store.topTwo(votes, race);
  }

  /* Against the rating: "held" when the rated favorite leads, "tossup" when
   * the race was rated a toss-up, "upset" when the other side leads. */
  function versus(c) {
    const R = ratingOf(c);
    if (!R) return null;
    const t = raceLeader(R, c);
    if (!t || t.pts === 0) return { R, t: null, kind: null };
    const lead = t.leader.party === "dem" || t.leader.party === "rep" ? t.leader.party : "ind";
    const fav = R.parsed.party;
    return { R, t, lead, kind: !fav ? "tossup" : lead === fav ? "held" : "upset" };
  }

  /* Three shades a side: Lean, Likely, Solid -- and for vs. Rating, as
   * rated, a toss-up decided, an upset. The theme's own classes where it
   * has them. */
  function ratingShade(side, level) {
    const P = partisanClasses(3);
    if (P) return P[side][level];
    const T = theme();
    if (side === "ind") return d3.interpolateLab(T.paper, T.ind)([0.35, 0.65, 1][level]);
    return diverge((side === "rep" ? -1 : 1) * [0.25, 0.55, 1][level] * MARGIN_CLAMP, MARGIN_CLAMP);
  }

  /* Cook's toss-up orange, the same in every theme: the theme's gold mixed
   * into Studio's black paper came out olive, which read as green. */
  function tossupColor() {
    return "#f39c33";
  }

  const RATING_LEVEL = { Lean: 0, Likely: 1, Solid: 2 };

  function ratingFill(c) {
    const R = ratingOf(c);
    if (!R) return theme().nodata;
    return R.parsed.party ? ratingShade(R.parsed.party, RATING_LEVEL[R.parsed.strength]) : tossupColor();
  }

  function versusFill(v) {
    return v.kind === "held" ? ratingShade(v.lead, 0)
      : v.kind === "tossup" ? ratingShade(v.lead, 1) : ratingShade(v.lead, 2);
  }

  const ratingDl = (c) => { const r = ratingRows(c); return r.length ? dl(r) : ""; };

  /** The readout's rows for a rated race. */
  function ratingRows(c) {
    const v = versus(c);
    if (!v || !v.R.own) return [];
    const rows = [[`Rating (${esc(v.R.src)})`, esc(v.R.shown)]];
    if (v.kind) {
      rows.push(["vs. Rating", v.kind === "upset" ? `<strong>Upset</strong>: ${PARTY_LETTER[v.lead] || "other"} ahead`
        : v.kind === "tossup" ? `Toss-up: ${PARTY_LETTER[v.lead] || "other"} ahead` : "As rated"]);
    }
    return rows;
  }

  /* ------------------------------------------------------------- coloring */

  function diverge(value, clamp) {
    if (value == null) return null;
    const t = Math.max(0, Math.min(1, (value + clamp) / (2 * clamp)));
    return theme().election(t);
  }

  /* A single-hue ramp for the non-partisan variables. It starts at a tint
   * rather than at the paper, so a county at 0% reported is still visibly a
   * county with a count, not a hole. */
  function sequential(t, hue) {
    const T = theme();
    const lo = d3.interpolateRgb(T.paper, hue)(0.14);
    return d3.interpolateRgb(lo, hue)(Math.max(0, Math.min(1, t)));
  }

  function seqHue(key) {
    const T = theme();
    return key === "reporting" ? T.good : T.warn;
  }

  function breaksFor(key, atState) {
    if (key === "lead") return atState ? BREAKS.leadState : BREAKS.leadUnit;
    return BREAKS[key] || null;
  }

  /* The theme's steps respread to n classes a side, lightest first, plus
   * the tie color, interpolated in Lab between its steps so the lightness
   * matching in wall.css carries over. The strongest color is the theme's;
   * the lightest starts a third of the way to the next step, because the
   * theme's lightest tint was made to sit next to white and, alone in a
   * close county, reads as white on a wall. Null for a theme without steps. */
  let classCache = null;
  onThemeChange(() => { classCache = null; });
  function partisanClasses(n) {
    const cls = theme().classes;
    if (!cls || cls.length < 5 || cls.length % 2 === 0) return null;
    if (classCache && classCache.n === n) return classCache;
    const mid = (cls.length - 1) / 2;
    const side = (c) => {
      const f = d3.piecewise(d3.interpolateLab, c);
      const t0 = 1 / (3 * (c.length - 1));      // a third of the first step
      return d3.range(n).map((i) => d3.color(f(t0 + (1 - t0) * i / (n - 1))).formatHex());
    };
    const ind = theme().indSteps;
    classCache = {
      n,
      tie: cls[mid],
      rep: side(cls.slice(0, mid).reverse()),
      dem: side(cls.slice(mid + 1)),
      // An independent's ramp, lightness-matched to the parties' (wall.css).
      ind: ind && ind.length >= 2 ? side(ind) : side(cls.slice(mid + 1)),
      // A same-party race's runner-up (ALT_STEPS).
      "alt-dem": side(altSteps("dem")),
      "alt-rep": side(altSteps("rep")),
    };
    return classCache;
  }

  /* The class a value falls in: white only for an exact tie, else the
   * lightest red or blue inside the first break and one step darker per
   * break crossed. Null when the theme has no steps. */
  function stepped(v, breaks, side = null) {
    if (!breaks) return null;
    const P = partisanClasses(breaks.length + 1);
    if (!P) return null;
    if (v === 0) return P.tie;
    let i = 0;
    while (i < breaks.length && Math.abs(v) >= breaks[i]) i++;
    return (side === "ind" ? P.ind : side && P[side] ? P[side] : v < 0 ? P.rep : P.dem)[i];
  }

  function colorFor(v, key = variable, atState = false, side = null) {
    if (v == null) return null;
    const s = stepped(v, breaksFor(key, atState), side);
    if (s) return s;
    if (side === "ind" || (side && side.startsWith("alt-"))) {
      const clamp = key === "lead" ? (atState ? LEAD_CLAMP_STATE : LEAD_CLAMP_UNIT) : MARGIN_CLAMP;
      const hue = side === "ind" ? theme().ind : altColor(side.slice(4));
      return d3.interpolateLab(theme().paper, hue)(Math.min(1, Math.abs(v) / clamp));
    }
    switch (key) {
      case "margin": return diverge(v, MARGIN_CLAMP);
      case "swing": return diverge(v, SWING_CLAMP);
      case "lead": {
        const L = atState ? LEAD_CLAMP_STATE : LEAD_CLAMP_UNIT;
        const t = Math.sign(v) * Math.sqrt(Math.min(1, Math.abs(v) / L));
        return theme().election(0.5 + 0.5 * t);
      }
      case "reporting": return sequential(v / 100, seqHue(key));
      case "turnout": return sequential(v / TURNOUT_CLAMP, seqHue(key));
      default: return null;
    }
  }

  /* Awaiting votes is hatched, not grey: grey already means "no number for
   * this variable", and a race that exists but has not reported is a
   * different fact from one that has no baseline. The hatch is kept a
   * constant size on screen by undoing the zoom in its own transform. */
  let hatch = null;
  onThemeChange(() => { hatch = null; });
  function hatchFill() {
    const T = theme();
    if (!hatch) {
      const c = document.createElement("canvas");
      c.width = c.height = 8;
      const g = c.getContext("2d");
      // Stripes on paper, not on grey: averaged by the eye at national
      // zoom, grey-on-grey stripes read as the solid "no feed" grey.
      g.fillStyle = T.paper;
      g.fillRect(0, 0, 8, 8);
      g.strokeStyle = T.nodata;
      g.lineWidth = 2.2;
      g.beginPath();
      g.moveTo(-2, 10); g.lineTo(10, -2);
      g.moveTo(6, 10); g.lineTo(10, 6);
      g.moveTo(-2, 2); g.lineTo(2, -2);
      g.stroke();
      hatch = view.ctx.createPattern(c, "repeat");
    }
    const k = view.transform.k || 1;
    if (hatch.setTransform && window.DOMMatrix) hatch.setTransform(new DOMMatrix().scale(1 / k));
    return hatch;
  }

  /* Feed waiting: dots, not stripes. Both say "nothing yet", but a staged
   * race will light up at poll close and a waiting one only once the state
   * publishes its election -- the second is the one to keep an eye on. */
  let dots = null;
  onThemeChange(() => { dots = null; });
  function dotFill() {
    const T = theme();
    if (!dots) {
      const c = document.createElement("canvas");
      c.width = c.height = 7;
      const g = c.getContext("2d");
      g.fillStyle = T.paper;
      g.fillRect(0, 0, 7, 7);
      g.fillStyle = T.nodata;
      g.beginPath();
      g.arc(3.5, 3.5, 1.6, 0, 2 * Math.PI);
      g.fill();
      dots = view.ctx.createPattern(c, "repeat");
    }
    const k = view.transform.k || 1;
    if (dots.setTransform && window.DOMMatrix) dots.setTransform(new DOMMatrix().scale(1 / k));
    return dots;
  }

  function lightGrey() {
    const T = theme();
    return d3.interpolateRgb(T.paper, T.nodata)(0.45);
  }

  /* Swing with no D-vs-R race at one end (the user, November 11: "why are
   * so many showing up as 'No Data' when there clearly is data"): an
   * uncontested Pennsylvania House seat has votes, just no two-party swing.
   * Its own fill -- level lines on paper, neither the "no data" grey nor
   * the awaiting stripes -- and its own key. */
  let levels = null;
  onThemeChange(() => { levels = null; });
  function uncontFill() {
    const T = theme();
    if (!levels) {
      const c = document.createElement("canvas");
      c.width = c.height = 6;
      const g = c.getContext("2d");
      g.fillStyle = T.paper;
      g.fillRect(0, 0, 6, 6);
      g.strokeStyle = d3.interpolateRgb(T.paper, T.ink)(0.45);
      g.lineWidth = 1.2;
      g.beginPath();
      g.moveTo(0, 3); g.lineTo(6, 3);
      g.stroke();
      levels = view.ctx.createPattern(c, "repeat");
    }
    const k = view.transform.k || 1;
    if (levels.setTransform && window.DOMMatrix) levels.setTransform(new DOMMatrix().scale(1 / k));
    return levels;
  }
  /** Why a counted cell has no D-vs-R swing: "uncontested", "D vs. D",
   *  "no Republican", "no Democrat", "then" (the compare-to election had no
   *  D-vs-R race there), or null when it has one or nothing is counted. */
  function oneSided(c) {
    if (!c || c.notUp) return null;
    const counted = c.totals && store.totalVotes(c.totals) > 0;
    if (!counted) return c.unopposed === "dem" || c.unopposed === "rep" ? "uncontested" : null;
    if (!bothParties(c.totals)) {
      const named = c.votes ? Object.entries(c.votes).filter(([k, v]) => Number(v) > 0 && !/^(blank|void|over|under|write)/i.test(k)) : [];
      if (named.length <= 1) return "uncontested";
      const t = topOf(c);
      if (t && t.same) return `${PARTY_LETTER[t.same] || "?"} vs. ${PARTY_LETTER[t.same] || "?"}`;
      return c.totals.rep > 0 ? "no Democrat" : c.totals.dem > 0 ? "no Republican" : "no D or R";
    }
    if (c.baseTotals && !bothParties(c.baseTotals)) return "then";
    return null;
  }

  function cellFill(c, atState) {
    const T = theme();
    // A blank state's counties (blankState): the legend's No data gray.
    if (c.kind === "unit" && c.noRace) return T.nodata;
    if (c.noRace || c.notUp) return T.basefill;
    // A race the rating bar's picks leave out is plain land.
    if (!ratingPicked(c)) return d3.interpolateRgb(T.paper, T.ink)(0.14);
    // A rating is there before any feed is: every rated race takes its color.
    // Chiclets: the shapes are plain land; the markers carry the rating.
    if (chiclets()) return d3.interpolateRgb(T.paper, T.ink)(0.14);
    // Circles over the county pieces: a piece with a lead is plain land, so
    // its circle carries the result.
    if ((c.kind === "piece" || c.kind === "precinct" || (c.kind === "unit" && unitsShown)) && circlesOn() &&
        cellValue(c, "lead") != null) return d3.interpolateRgb(T.paper, T.ink)(0.14);
    if (arrowsOn() && cellValue(c, "swing") != null) return d3.interpolateRgb(T.paper, T.ink)(0.1);
    if (variable === "swing" && variableAvailable("swing") && c.baseTotals && oneSided(c)) return uncontFill();
    if (variable === "rating") return ratingFill(c);
    if (variable === "vsrating") {
      const v = versus(c);
      if (v && v.kind) return versusFill(v);
    }
    if (variable === "swing" && beforeVotes(c)) {
      const b = compareCell(c);
      const v = b && cellValue(b, "margin");
      if (v != null) return colorFor(v, "margin", atState, colorSide(b, "margin"));
    }
    // A called race is its winner's color at full strength, votes or not
    // (an unopposed seat is called before a vote is counted).
    // Hidden first: under Flips only, a called seat that stays put is land too.
    if (raceHidden(c)) return d3.interpolateRgb(T.paper, T.ink)(0.14);
    const call = callOf(c);
    // A county piece keeps its own margin; its district's call only lifts
    // it from muted to full strength, as the district is.
    if (call && c.kind !== "piece" && c.kind !== "precinct") return wonColor(call.party, atState, callSide(c, call));
    if (c.noFeed || c.certOnly) return T.nodata;
    if (c.noLive) return lightGrey();
    if (c.waiting) return dotFill();
    if (awaiting(c)) return hatchFill();
    const fill = colorFor(cellValue(c), variable, atState, colorSide(c));
    // Counted but not called: the same margin, muted toward the paper, so a
    // call reads as the shape filling in -- the networks' convention.
    return call === null && typeof fill === "string" ? pendingColor(fill) : fill;
  }

  /* Called or not, for a shape that is a whole race -- a state on a
   * statewide map, a House district, a legislature district -- on tonight's
   * Margin and Lead maps: the call (calls.json, through data/seats.js), null
   * when there is none yet, undefined where the question does not apply
   * (a county, a past election, another variable). */
  function callOf(c) {
    if (variable !== "margin" && variable !== "lead") return undefined;
    const S = seatsSrc();
    if (!S || !S.call) return undefined;
    let id = null;
    if (c.kind === "state") id = c.noRace ? null : cellRaceId(c);
    else if (c.kind === "district" || c.kind === "piece" || c.kind === "precinct") id = c.rid;
    else if (c.kind === "unit" && c.race && LEGISLATURE.has(c.race.office)) id = `${c.race.race_id}:${c.id}`;
    if (!id || !id.startsWith(`${FIXED_MODES.find((m) => m.districts).cycle}-`)) return undefined;
    return S.call(id) || null;
  }

  const liveCycle = () => FIXED_MODES.find((m) => m.districts).cycle;

  /** Whether this map is one of tonight's races on Margin or Raw lead, where
   *  calls mean something: the Called only switch shows here. */
  function callsApply() {
    const S = seatsSrc();
    return !!(S && S.call) && (variable === "margin" || variable === "lead") &&
      (raceId ? raceId.slice(0, 4) : mode().cycle) === liveCycle() && !!mode().office &&
      mode().office !== "president";
  }

  /** Tonight's race a shape belongs to, for the Races filter and the flip
   *  outline: a whole race's own id, a county read by its state's race;
   *  null for anything else. */
  function liveRaceKey(c) {
    let id = null;
    if (c.kind === "state") id = c.noRace ? null : cellRaceId(c);
    else if (c.kind === "district" || c.kind === "piece" || c.kind === "precinct") id = c.rid;
    else if (c.kind === "unit" && c.race && LEGISLATURE.has(c.race.office)) id = `${c.race.race_id}:${c.id}`;
    else if (c.kind === "unit") id = c.race ? c.race.race_id : null;
    return id && id.startsWith(`${liveCycle()}-`) ? id : null;
  }

  /** Called only / Flips only: a shape whose race is not in. */
  function raceHidden(c) {
    const rf = raceFilterNow();
    if (rf === "all" || !callsApply()) return false;
    const id = liveRaceKey(c);
    if (!id) return false;
    if (rf === "called") return !seatsSrc().call(id);
    const s = seatByRace(id);
    return !(s && s.flip && s.status === "called");
  }

  /* data/seats.js's seats by race id and seat id ("2026-house-pa-07",
   * "2026-statehouse-pa:PA-001"), rebuilt when the seats change (a call, a
   * new count). A legislature chamber is one race for all its seats, so its
   * race id is left out: those are looked up by seat. */
  let seatIdx = null, seatIdxOf = null;
  /* The chamber a race or seat id belongs to, so only that chamber's seats
   * are built: building all of them read every chamber's races, which
   * loaded the Senate, governors and the legislatures for the House map. */
  const CHAMBER_OF = { sen: "senate", gov: "governor", house: "house", statehouse: "house", statesenate: "senate" };
  function chamberOf(id) {
    const m = /^\d{4}-(sen|gov|house|statehouse|statesenate)-([a-z]{2})(?:-|:|$)/.exec(id);
    if (!m) return null;
    const ch = CHAMBER_OF[m[1]];
    return m[1].startsWith("state") ? `${m[2]}-${ch}` : ch;
  }
  function seatByRace(id) {
    const S = seatsSrc();
    if (!S || !S.seats) return null;
    if (seatIdxOf !== S) {
      seatIdxOf = S;
      seatIdx = null;
      if (S.onChange) S.onChange(() => { seatIdx = null; });
    }
    const ch = chamberOf(String(id));
    if (!ch || !ALL_CHAMBERS.includes(ch)) return null;
    if (!seatIdx) seatIdx = new Map();
    let idx = seatIdx.get(ch);
    if (!idx) {
      idx = new Map();
      for (const s of S.seats(ch)) {
        idx.set(s.id, s);
        if (s.raceId && !s.id.includes(":") && !idx.has(s.raceId)) idx.set(s.raceId, s);
      }
      if (!idx.size) return null;            // seats not loaded yet: ask again later
      seatIdx.set(ch, idx);
    }
    return idx.get(id) || null;
  }

  /** The seat behind a whole-race shape when it has changed hands tonight:
   *  called for a party other than the one holding it. A party only leading
   *  is not a flip until the call is entered, the user's rule (November 3). */
  function flipOf(c) {
    if (!callsApply()) return null;
    const id = liveRaceKey(c);
    const s = id && seatByRace(id);
    return s && s.flip && s.status === "called" ? s : null;
  }

  /* Flips hashed, the user's ask (November 3; a gold outline first, which
   * did not look good): stripes in the paper color laid over the shape's
   * own fill, so a pickup keeps its party's color; only once it is called
   * (flipOf). The stripes run the
   * other way from Awaiting votes' grey hatch, which is on paper, not on a
   * party's color. Over the whole race's shape: the state on a statewide
   * map (over its counties), the district, the legislature district. */
  function flipShapes(data) {
    if (!callsApply() || chiclets()) return [];
    const r = raceId && raceOf(raceId);
    // Zoomed to one state, a statewide race (Senate, governor) is one seat, so
    // stripes there say nothing (the user, November 20, on Mississippi's Senate
    // race: "we don't need the 'flipped' hash fill"). The House and the
    // legislatures keep them at every zoom (the user, November 26: "it should
    // on the House map"). The readout still says "Flip" either way. This also
    // takes the legend's "Flip (called)" key away, which reads from here.
    if (focus && STATEWIDE_OFFICES.includes((r || mode()).office)) return [];
    // A legislature's seats are its districts, which it draws at every zoom.
    if (LEGISLATURE.has((r || mode()).office) || districtMode()) return data;
    return focus ? focusOutline(focus) : natStates();
  }
  let flipHashPat = null;
  onThemeChange(() => { flipHashPat = null; });
  function flipHash() {
    if (!flipHashPat) {
      const c = document.createElement("canvas");
      c.width = c.height = 9;
      const g = c.getContext("2d");
      const paper = d3.color(theme().paper);
      paper.opacity = 0.62;
      g.strokeStyle = paper.formatRgb();
      g.lineWidth = 2.6;
      g.beginPath();                       // "\": top left to bottom right
      g.moveTo(-2, -2); g.lineTo(11, 11);
      g.moveTo(-2, 7); g.lineTo(2, 11);
      g.moveTo(7, -2); g.lineTo(11, 2);
      g.stroke();
      flipHashPat = view.ctx.createPattern(c, "repeat");
    }
    const k = view.transform.k || 1;
    if (flipHashPat.setTransform && window.DOMMatrix) flipHashPat.setTransform(new DOMMatrix().scale(1 / k));
    return flipHashPat;
  }
  const PARTY_WORD = { dem: "Democratic", rep: "Republican", ind: "independent", other: "independent" };
  function flipHint(c) {
    const s = flipOf(c);
    if (!s) return "";
    const was = PARTY_WORD[s.held] || s.held, now = PARTY_WORD[s.party] || s.party;
    return `<p class="hint" style="color:var(--warn);font-weight:600">Flip: ${esc(was)} seat, called for the ${esc(now)} candidate.</p>`;
  }

  /** The side a call is drawn in: the runner-up's own color when a
   *  same-party race is called for the candidate who trailed overall. */
  function callSide(c, call) {
    const race = c.race || store.race(c.rid || c.subj);
    const pair = samePair(race);
    if (!pair || call.party !== pair.party || !call.winner) return null;
    const trail = (race.candidates || []).find((x) => x.id === pair.trail);
    const sn = (n) => (surname(n) || "").toLowerCase();
    return trail && sn(trail.name) === sn(call.winner) ? `alt-${pair.party}` : null;
  }

  function wonColor(party, atState, sideIn = null) {
    const side = sideIn || (party === "dem" || party === "rep" ? party : "ind");
    const clamp = variable === "lead" ? (atState ? LEAD_CLAMP_STATE : LEAD_CLAMP_UNIT) : MARGIN_CLAMP;
    return colorFor(party === "rep" ? -clamp : clamp, variable, atState, side) || theme()[side] || theme().ind;
  }

  const pendingMemo = new Map();
  onThemeChange(() => pendingMemo.clear());
  function pendingColor(color) {
    let c = pendingMemo.get(color);
    if (!c) {
      c = muteColor(color, 0.45);
      if (pendingMemo.size > 2000) pendingMemo.clear();
      pendingMemo.set(color, c);
    }
    return c;
  }

  /* A party color made weaker but still the party's. On a light paper,
   * toward the paper: a paler tint. On a dark one (Dark, Studio) the paper
   * is near black, and the same blend turned a Democratic blue slate grey
   * and a Republican red brown, neither party (the user, November 10: "on
   * dark mode the light blue leading districts are changed to gray"). There
   * it goes toward a pale tint of its own hue instead: lighter, less
   * saturated, still blue or red. A color with no hue (a tie, no data)
   * just fades a little. */
  function muteColor(color, t) {
    const T = theme();
    if (d3.hcl(T.paper).l >= 50) return d3.interpolateLab(color, T.paper)(t);
    const c = d3.hcl(color);
    if (!Number.isFinite(c.h) || c.c < 4) return d3.interpolateLab(color, T.paper)(t * 0.6);
    return d3.interpolateLab(color, d3.hcl(c.h, Math.min(c.c, 30) * 0.4, 88))(t);
  }

  /* Before a race has a vote, the Swing map -- the one about the election
   * it is compared to (COMPARE TO) -- shows that election's margin in the
   * same place, so it opens on last time's map rather than a field of
   * patterns; each shape changes over to its swing as its count starts.
   * Margin and Raw lead show tonight only. Not where the place is not the
   * same one: a district redrawn for 2026 keeps its pattern. */
  function beforeVotes(c) {
    if (!c) return false;
    if (c.waiting || c.noLive || c.certOnly || c.noFeed || awaiting(c)) return true;
    // A county a partial feed does not cover (Illinois's collar-county file,
    // Harris County's) has no unit in the file; until the race counts a vote
    // it is no different from the rest.
    return c.kind === "unit" && !!c.data && !c.unit &&
      !Object.values(statewideVotes(c.data)).some((v) => Number(v) > 0);
  }

  function compareCell(c) {
    if (!c || !(store.baseline(baselineKey) || store.race(baselineKey))) return null;
    let votes = null;
    if (c.kind === "state") {
      if (!comparableAtState()) return null;
      const sums = store.baselineStateTotals(baselineKey, stateOf);
      votes = sums && sums.get(c.st);
    } else if (c.kind === "district" || c.kind === "unit") {
      if (c.redrawn) return null;
      const f = unitIndex.get(c.id);
      const tier = c.kind === "district" ? "cd" : f && f.properties.tier;
      if (!tier || store.baselineTier(baselineKey) !== tier) return null;
      const u = store.baselineUnit(baselineKey, c.id);
      votes = u && u.votes;
      // Florida and Oklahoma print no line for an unopposed seat (unitCell).
      if (u && u.unopposed) {
        const race = store.race(baselineKey);
        return { kind: "compare", votes: votes || {}, totals: store.partyTotals(votes || {}, race), race,
                 subj: baselineKey, unopposed: u.winner || null };
      }
    }
    if (!votes) return null;
    const race = store.race(baselineKey);
    return { kind: "compare", votes, totals: store.partyTotals(votes, race), race, subj: baselineKey };
  }

  /** The readout's line for the election a no-vote race is shown as. */
  function compareRows(c) {
    if (variable !== "swing" || !beforeVotes(c)) return [];
    const b = compareCell(c);
    const m = b && cellValue(b, "margin");
    if (m == null) return [];
    return [[esc(store.baselineLabel(baselineKey)), `${marginLabel(m, topOf(b))} <span style="color:var(--ink-soft);font-weight:400">(on the map until votes are in)</span>`]];
  }
  const compareDl = (c) => { const r = compareRows(c); return r.length ? dl(r) : ""; };

  /* The full-detail counties and districts (15 MB) on the first drill into
   * a state, not at startup: a viewer who stays national never needs them.
   * Until they land the state draws from the national file. */
  let detailAsked = null;         // the bundle this panel asked for detail on
  function wantDetail() {
    const b = bundle;
    if (!b || detailAsked === b) return;
    detailAsked = b;
    // A split panel shares the bundle, so the fetch is shared (loadDetail
    // keeps one promise per bundle); each panel indexes it for itself.
    loadDetail(b).then((d) => {
      if (!d || bundle !== b) return;
      // Built a state at a time from the packed files (packTopo), shared
      // by a split screen's panels.
      const none = { size: 0, has: () => false, get: () => undefined };
      fine = { counties: d.counties, cds: d.congress || none, cds26: d.congress26 || none, outlines: new Map() };
      // A state already open swaps to its detailed units in place.
      if (focus) refresh();
    });
  }

  /** The cell a drawn shape is colored and read out from. */
  function cellFor(f, atState = stateLevel()) {
    if (f.properties.tier === "precinct") return precinctCell(f) || { kind: "precinct", noFeed: true };
    if (f.properties.tier === "cdpiece") return pieceCell(f) || districtCell(f.properties.cd);
    if (atState) {
      return f.properties.tier === "state" ? stateCell(f.properties.id)
        : unitCell(f.properties.id, natRaceOf.get(f.properties.state));
    }
    if (districtMode() && f.properties.tier === "cd") return districtCell(f.properties.id);
    return unitCell(f.properties.id);
  }

  function fillFor(f) {
    if (districtMode() && f.properties.tier === "state") return redrawnFill();
    const c = cellFor(f, false);
    const fill = cellFill(c, false);
    // A rating is not a count, partial or otherwise.
    // Nor is last time's map, shown before a vote (compareCell): partial
    // says how much of tonight's count is in.
    return c.partial && variable !== "rating" && !chiclets() && !beforeVotes(c) && typeof fill === "string" ? partialFill(fill) : fill;
  }

  function stateFill(f) {
    return cellFill(stateCell(f.properties.id), true);
  }

  /** National zoom in a statewide mode: a state's units where they are drawn,
   *  the state where they are not. */
  function nationalFill(f) {
    return f.properties.tier === "state" ? stateFill(f) : cellFill(cellFor(f, true), false);
  }

  /* --------------------------------------------------------------- layers */

  /* Which geography a state draws at. New England reports by town, so the
   * answer is not a property of the state -- it is a property of the file
   * being shown. A race whose registry entry says unit_tier "town" draws
   * towns; everything else draws counties. A state with no results falls back
   * to the baseline's tier: counties, or congressional districts in the House
   * mode. */
  function tierOf(st) {
    const race = raceId ? raceOf(raceId) : null;
    // Until a tier's file is in, the state draws counties.
    const lazy = race && tierUnits(race.unit_tier);
    if (lazy && lazy.has(st)) return race.unit_tier;
    if (!race && store.baselineTier(drawKey()) === "cd" && cdsByState.has(st)) return "cd";
    // (House 2026 names house-2024 as its drawKey, so it lands here too.)
    return "county";
  }

  /* Zoomed in on a district, the user's ask (November 6): each district
   * drawn as its county pieces, each by its own count, under the district's
   * outline. Inside a state in House 2026 on Margin, Raw lead or Reporting,
   * once zoomed past PIECE_K -- a tap on a district zooms well past it --
   * so the whole state still reads district by district. They replaced
   * the 2024 presidential precincts, which the map no longer draws (the
   * user's call, November 6). The pieces are on
   * the lines the state is drawn on, one file per state, fetched on the way
   * in and let go on leaving it. */
  const PIECE_K = 1.5;
  const cdPieces = new Map();       // "2024/PA" -> features; null while loading, false if none
  let piecesShown = false;
  let soloCd = null;                // the one district drawn, zoomed to it (see layers)
  const piecesLines = (st) => (newLines(st) ? "2026" : "2024");
  function piecesWanted() {
    return !!focus && districtMode() && mode().cycle === liveCycle() && !cartoOn() &&
      (variable === "margin" || variable === "lead" || variable === "reporting") &&
      !(redrawn.has(focus) && !newLines(focus));
  }
  function loadPieces(st) {
    const key = `${piecesLines(st)}/${st}`;
    if (cdPieces.has(key) || !bundle) return;
    for (const k of [...cdPieces.keys()]) if (!k.endsWith(`/${st}`)) cdPieces.delete(k);
    cdPieces.set(key, null);
    loadTopo(`${bundle.base}/geo/detail/cd-pieces/${key}.topojson`)
      .then((t) => {
        // A county with pieces in more than one district is "(part)" in
        // each (slivers were dropped at build, so a line that only grazes a
        // county does not count).
        const feats = (t.pieces || []).map(rewound);
        const n = d3.rollup(feats, (v) => v.length, (f) => f.properties.fips);
        for (const f of feats) f.properties.part = n.get(f.properties.fips) > 1;
        cdPieces.set(key, feats);
        if (focus === st) refresh();
      })
      .catch(() => cdPieces.set(key, false));
  }
  /* A polygon wound the wrong way is, to d3, the whole globe outside it:
   * one piece (Walker County's part of TX-08, after quantization) filled
   * the screen. Turned the right way round, part by part. */
  function rewound(f) {
    const g = f.geometry;
    if (!g || d3.geoArea(f) <= 2 * Math.PI && g.type === "Polygon") return f;
    const fix = (poly) => (d3.geoArea({ type: "Polygon", coordinates: poly }) > 2 * Math.PI
      ? poly.map((ring) => ring.slice().reverse()) : poly);
    const coordinates = g.type === "Polygon" ? fix(g.coordinates)
      : g.type === "MultiPolygon" ? g.coordinates.map(fix) : g.coordinates;
    return { ...f, geometry: { ...g, coordinates } };
  }

  /** This state's pieces, when they are what the zoom shows; null otherwise. */
  /* Or zoomed to a tapped district, at whatever scale that took: a big
   * district fitted to a phone's width is under PIECE_K, and Iowa's 1st
   * (most of the state's east) never showed its counties there (the user,
   * November 8). Until another shape is picked or the view goes back to the
   * whole state. */
  let zoomedCd = null;              // the district a tap zoomed to
  let zoomedUnit = null;            // the county (or other unit) a second tap zoomed to
  /* The district a shareable link names (#nc-05, wall-shell's hash): the one
   * a tap zoomed to, while the map is still in its state. onState fires
   * when it changes, so the shell can rewrite the hash. */
  let lastDistrict = null;
  let pendingPin = null;            // a district asked for before its state was in focus
  const districtNow = () => (focus && zoomedCd && zoomedCd.startsWith(`${focus}-`) ? zoomedCd : null);
  function noteDistrict() {
    const d = districtNow();
    if (d === lastDistrict) return;
    lastDistrict = d;
    if (onState) onState(api.status());
  }
  const pinnedCd = () => pinned && (pinned.properties.tier === "cd" ? pinned.properties.id
    : pinned.properties.tier === "cdpiece" ? pinned.properties.cd
    : pinned.properties.tier === "precinct" && districtMode() ? pctCd(pinned) : null);
  function piecesHere() {
    if (!piecesWanted()) return null;
    loadPieces(focus);
    const k = view.transform.k;
    const near = k >= PIECE_K || (zoomedCd && pinnedCd() === zoomedCd);
    const all = near && cdPieces.get(`${piecesLines(focus)}/${focus}`);
    return all && all.some((f) => pieceCell(f)) ? all : null;
  }

  /** The pieces to draw over these districts: those with a count of their own. */
  function pieceFeatures(districts) {
    const all = piecesHere();
    if (!all) return [];
    const drawn = new Set(districts.map((f) => f.properties.id));
    return all.filter((f) => drawn.has(f.properties.cd) && pieceCell(f));
  }

  /* ----------------------------------------------------- 2026 precincts */

  /* Zoomed in on a state, the 2026 House and Senate counts by precinct,
   * where the state publishes them and its precincts can be drawn (the
   * user, November 27; scripts/build_precincts_2026.py). Inside a state the
   * map asks only for the list of states that have them (about 1 KB); past
   * PRECINCT_K, once the zoom pauses, the state's index and then only the
   * counties on screen, one small file each. Each precinct is colored by its
   * own count, over the units it sits in, on Margin and Raw lead. */
  const PRECINCT_K = 2.5;
  /* When the precincts draw (the user, November 30: "show the precincts at
   * the district view for House and state legislature, and county for
   * statewide races"): a by-district race once a district is tapped and
   * zoomed to, a statewide race once a county is (its second tap), and
   * either way past PRECINCT_K zoomed in by hand. At the whole state, the
   * districts or counties. */
  const pctNear = () => view.transform.k >= PRECINCT_K ||
    (districtMode() ? !!(zoomedCd && pinnedCd() === zoomedCd) : !!zoomedUnit);
  let pctShown = false;
  // A statewide race's counties drawn inside a state (for Circles).
  let unitsShown = false;
  let pctTimer = 0, pctRaf = 0;
  const pctCells = new WeakMap();
  const pctBase = () => `${bundle.base}/geo/precincts-2026`;
  const pctTileUrl = (st, cf) => `${pctBase()}/${st}/${cf}.json`;
  function pctLanded() {
    if (pctRaf) return;
    // The pieces give way to the precincts here, and the Circles row with them.
    pctRaf = requestAnimationFrame(() => { pctRaf = 0; if (focus) { refresh(); syncButtons(); } });
  }
  /** The states with precincts: { MS: {...}, ... }, once the list is in. */
  function pctStates() {
    return bundle ? pctFile(`${pctBase()}/index.json`, null, (u) => getJSON(u, {}, { optional: true }), pctLanded) : null;
  }
  function pctIndex(st, load = true) {
    const top = pctStates();
    if (!top || !top[st]) return null;
    const url = `${pctBase()}/${st}/index.json`;
    return (load ? pctFile(url, st, (u) => getJSON(u), pctLanded) : pctPeek(url)) || null;
  }
  /** What precincts can color now: race ids, "house" for each precinct's own
   *  House race (House 2026 by district), or null. */
  function precinctRaces() {
    if (!focus || !bundle || cartoOn() || chiclets() || !(variable === "margin" || variable === "lead")) return null;
    if (raceId) {
      if (/^2026-(sen|house)-/.test(raceId)) return [raceId];
      // Another statewide race where the state's precincts carry it
      // (Georgia's governor and secretary of state, from the SoS export).
      const top = pctStates(), e = top && top[focus];
      return e && Array.isArray(e.races) && e.races.includes(raceId) ? [raceId] : null;
    }
    if (!districtMode() || mode().cycle !== liveCycle()) return null;
    const cd = pinnedCd();
    return cd ? [houseRaceId(cd)] : "house";
  }
  function pctRace(f, want = precinctRaces()) {
    const r = f.properties.r;
    if (!want || !r) return null;
    if (want !== "house") return want.find((k) => r[k]) || null;
    // A precinct split between districts: the part with more votes.
    let best = null, n = -1;
    for (const k in r) {
      if (!k.startsWith("2026-house-")) continue;
      const v = d3.sum(r[k]);
      if (v > n) { n = v; best = k; }
    }
    return best;
  }
  /** A precinct's district ("NC-05"), from its House race. */
  function pctCd(f) {
    const rid = pctRace(f, "house");
    const m = rid && /^\d{4}-house-([a-z]{2})-(\w+)$/.exec(rid);
    return m ? `${m[1].toUpperCase()}-${/^(al|00)$/.test(m[2]) ? "AL" : m[2]}` : null;
  }
  /** The counties of a state's index whose box is on screen. */
  function pctOnScreen(ix) {
    const t = view.transform, { W, H } = view.size, pr = view.projection;
    const v = [-t.x / t.k, -t.y / t.k, (W - t.x) / t.k, (H - t.y) / t.k];
    const out = [];
    for (const [cf, c] of Object.entries(ix.counties)) {
      const [x0, y0, x1, y1] = c.b, xm = (x0 + x1) / 2, ym = (y0 + y1) / 2;
      let a = Infinity, b = Infinity, e = -Infinity, d = -Infinity;
      for (const ll of [[x0, y0], [x1, y0], [x0, y1], [x1, y1], [xm, y0], [xm, y1], [x0, ym], [x1, ym]]) {
        const q = pr(ll);
        if (!q) continue;
        a = Math.min(a, q[0]); b = Math.min(b, q[1]); e = Math.max(e, q[0]); d = Math.max(d, q[1]);
      }
      if (!(e < v[0] || a > v[2] || d < v[1] || b > v[3])) out.push(cf);
    }
    return out;
  }
  function pctFetch() {
    pctTimer = 0;
    if (!precinctRaces() || !pctNear() || morphing()) return;
    const st = focus, ix = pctIndex(st);
    if (!ix) return;
    // In a district view only the district's own counties (the index's
    // "h", the House districts each county's precincts carry): MN-07 fills
    // the state's height, and the screen alone asked for 64 of 87.
    const pick = districtMode() && zoomedCd && pinnedCd() === zoomedCd ? zoomedCd : null;
    const d0 = pick && houseRaceId(pick).split("-").pop();
    const dn = d0 && Object.values(ix.counties).some((c) => c.h && c.h.includes(d0)) ? d0 : null;
    for (const cf of pctOnScreen(ix)) {
      const h = ix.counties[cf].h;
      if (dn && h && !h.includes(dn)) continue;
      pctFile(pctTileUrl(st, cf), st, (u) => loadTopo(u).then((t) => (t.precincts || []).map((f) => {
        const g = rewound(f);
        g.properties.tier = "precinct";
        g.properties.state = st;
        return g;
      })), pctLanded);
    }
  }
  /** Whether this view has precincts to offer, whichever of Precincts and
   *  Counties is picked: the switch shows only then. */
  function pctAvail() {
    const want = precinctRaces();
    const top = want && pctStates();
    return !!(top && top[focus] && pctNear());
  }
  /** The focused state's counties at full detail (the precincts' own lines). */
  function pctCounties() {
    return (focus && TIER_MAPS().county.get(focus)) || [];
  }
  /** The precincts loaded for the focused state that have a count for what
   *  is shown; asks for the ones on screen once the zoom pauses. */
  function precinctFeatures() {
    const want = precinctRaces();
    if (!want) return [];
    const top = pctStates();
    if (!top || !top[focus]) return [];
    pctKeep(focus);
    if (!pctNear() || pctUnits === "counties") return [];
    clearTimeout(pctTimer);
    pctTimer = setTimeout(pctFetch, 250);
    const ix = pctIndex(focus, false);
    if (!ix) return [];
    const out = [];
    for (const cf of Object.keys(ix.counties)) {
      const d = pctPeek(pctTileUrl(focus, cf));
      if (d) for (const f of d) if (pctRace(f, want)) out.push(f);
    }
    return out;
  }
  function precinctCell(f) {
    const rid = pctRace(f);
    if (!rid) return null;
    const hit = pctCells.get(f);
    if (hit && hit.rid === rid) return hit.c;
    const ix = pctIndex(f.properties.state, false);
    const e = ix && ix.races[rid];
    const race = store.race(rid);
    if (!e || !race) return null;
    const row = f.properties.r[rid];
    let votes = Object.fromEntries(e.cands.map((id, i) => [id, row[i] || 0]));
    // A legislature's count runs over the whole chamber's candidates (347
    // for Pennsylvania's House), zero outside the precinct's own district:
    // only that district's candidates, found by who has votes here.
    let seat = null;
    if (LEGISLATURE.has(race.office)) {
      seat = legSeatOf(rid, votes);
      votes = seat ? Object.fromEntries(Object.keys(seat.votes || {}).map((k) => [k, votes[k] || 0]))
        : Object.fromEntries(Object.entries(votes).filter(([, v]) => v > 0));
    }
    const c = { kind: "precinct", id: f.properties.id, st: f.properties.state, rid, race, subj: rid,
                data: null, votes, totals: store.partyTotals(votes, race), reporting: null, basis: null,
                seat: seat ? { id: seat.id, name: seat.name || null } : null };
    pctCells.set(f, { rid, c });
    return c;
  }
  /** A legislative race's district (its results unit) whose candidates
   *  have votes in this count, or null. The candidate-to-district map is
   *  kept per results file. */
  const legSeats = new WeakMap();
  function legSeatOf(rid, votes) {
    const data = store.results(rid);
    if (!data || !Array.isArray(data.units)) return null;
    let by = legSeats.get(data);
    if (!by) {
      by = new Map();
      for (const u of data.units) for (const k of Object.keys(u.votes || {})) if (!by.has(k)) by.set(k, u);
      legSeats.set(data, by);
    }
    let best = null, n = 0;
    for (const [k, v] of Object.entries(votes)) if (v > n && by.has(k)) { n = v; best = by.get(k); }
    return best;
  }
  /** The precinct layer's lines for the legend: whose count, and what it leaves out. */
  function pctLegendKeys() {
    const want = precinctRaces();
    const top = want && pctStates();
    if (!top || !top[focus] || pctUnits === "counties") return [];
    if (!pctShown) return [[pctNear() ? "Loading precincts…" : districtMode() ? "Tap a district for its precincts"
      : "Tap a county twice for its precincts", "text"]];
    const ix = pctIndex(focus, false);
    if (!ix) return [];
    const rids = want === "house" ? Object.keys(ix.races).filter((k) => k.startsWith("2026-house-"))
      : want.filter((k) => ix.races[k]);
    let all = 0, pool = 0, off = 0;
    for (const k of rids) {
      const e = ix.races[k];
      const t = e.drawn / Math.max(1e-9, 1 - e.pooled - e.unplaced);
      all += t; pool += e.pooled * t; off += e.unplaced * t;
    }
    const pc = d3.format(".0%");
    // One race's own counties where the index says (Montana's Senate sheets
    // cover 45 of the 56 counties its House file does).
    const n = rids.length === 1 && ix.races[rids[0]].nc ? ix.races[rids[0]].nc : Object.keys(ix.counties).length;
    const of = (countiesByState.get(focus) || []).length;
    const keys = [[`Precincts${ix.estimated ? " (shapes estimated from the voter file)" : ""}` +
      (ix.lines ? ` (${ix.lines} lines)` : "") +
      (of && n < 0.95 * of ? ` · ${n} of ${of} counties` : ""), "text"]];
    if (all && pool / all >= 0.005) keys.push([`${pc(pool / all)} of votes counted countywide, in no precinct`, "text"]);
    if (all && off / all >= 0.005) keys.push([`${pc(off / all)} of votes on no precinct shape`, "text"]);
    // RDH's terms: credit it as the source wherever its layers are drawn.
    const rdh = (s) => /^Redistricting Data Hub/.test(s.text || "") || /^Redistricting Data Hub/.test(s.shapes || "");
    if (ix.sources.some((s) => rdh(s) && (s.races === "all" || s.races === "shapes" ||
        rids.some((k) => s.races === k || s.races === (/-sen-/.test(k) ? "senate" : /-house-/.test(k) ? "house" : ""))))) {
      keys.push(["Precinct source: Redistricting Data Hub", "text"]);
    }
    return keys;
  }
  function pctSourceText(ix, rid) {
    // A source names its races by kind ("senate", "house"), by race id
    // ("2026-gov-ga"), or "all".
    const kind = /-sen-/.test(rid) ? "senate" : /-house-/.test(rid) ? "house" : null;
    const counts = [...new Set(ix.sources.filter((x) => x.races === "all" || x.races === rid ||
      (kind && x.races === kind)).map((x) => x.text))];
    const sh = (ix.sources.find((x) => x.races === "shapes") || {}).text ||
      (ix.sources.find((x) => x.shapes) || {}).shapes;
    return `Precinct count: ${esc(counts.join("; "))}${sh ? ` · Shapes: ${esc(sh)}` : ""}`;
  }
  function precinctReadout(f) {
    const p = f.properties, c = precinctCell(f), ix = pctIndex(p.state, false);
    if (!c || !ix) return "";
    const cty = ((geo.countyIndex && geo.countyIndex.get(p.c)) || {}).properties;
    const cname = cty && cty.name;
    const m = /-house-[a-z]{2}-(\w+)$/.exec(c.rid);
    // A legislative precinct names its district: "100th House District · State House 2026".
    const what = m ? (/^(al|00)$/.test(m[1]) ? "At-large district" : `District ${Number(m[1])}`)
      : c.seat ? `${c.seat.name || c.seat.id} · ${raceLabel(c.rid)}` : raceLabel(c.rid);
    const pooled = ix.counties[p.c] && ix.counties[p.c].p;
    const notes = [];
    if (ix.estimated) notes.push("This precinct's shape is estimated from the voter file; it is not an official boundary.");
    // Shapes older than the count (Georgia's 2024 file; no 2026 one yet).
    if (ix.lines) notes.push(`Drawn on ${stateName(p.state)}'s ${ix.lines} precinct lines; precincts changed since are not drawn.`);
    // A precinct a district line runs through is drawn as one part per
    // district (the build clips it), and each part carries its own district's
    // count, which the results report separately.
    if (p.d) {
      const dn = /-AL$/.test(p.d) ? "the at-large district" : `District ${Number(p.d.slice(3))}`;
      notes.push(m ? `A district line splits this precinct; shown is its part in ${dn}, with that part's own House count.`
        : `A district line splits this precinct; this is its part in ${dn}. The ${raceLabel(c.rid)} count is the whole precinct's.`);
    }
    if (pooled >= 0.005) notes.push(`${d3.format(".0%")(pooled)} of the vote in ${cname || "this county"} was counted countywide ` +
      "(early voting, absentee or provisional ballots) and is in no precinct, so this count leaves it out.");
    return `<h2>${esc(p.n || "Precinct")}</h2>` +
      `<p class="hint" style="margin:-6px 0 10px">${esc([cname, stateName(p.state)].filter(Boolean).join(", "))} · precinct · ${esc(what)}</p>` +
      candHead(c) + candidateTable(c.votes, c.race, null, null) +
      notes.map((t) => `<p class="hint mw-pctnote" style="margin:4px 0 0;font-size:0.786rem">${esc(t)}</p>`).join("") +
      `<p class="hint mw-src" style="margin:4px 0 0;font-size:0.786rem">${pctSourceText(ix, c.rid)}</p>`;
  }

  const TIER_MAPS = () => ({ town: townsByState, district: districtsByState, "senate-district": senatesByState,
                             cd: (fine && fine.cds.size && fine.cds) || cdsByState,
                             county: (fine && fine.counties) || countiesByState });

  /* The focused state's outline, dissolved from the full-detail counties so
   * that it lands on their edges; the national outline is thinned with the
   * national counties and would wander across the detailed ones. */
  function focusOutline(st) {
    if (!fine) return stateFeatures.filter((f) => f.properties.id === st);
    // One state's outline at a time: the same feature while it stays
    // the focus (the view keeps its path), a new one for the next.
    const hit = fine.outlines.get(st);
    if (hit) return hit;
    const g = fine.counties.outline(st);
    if (!g) return stateFeatures.filter((f) => f.properties.id === st);
    fine.outlines.clear();
    fine.outlines.set(st, [{ type: "Feature", geometry: g, properties: { state: st, id: st, name: st, tier: "state" } }]);
    return fine.outlines.get(st);
  }

  /* A state that redrew for 2026 draws its districts on the 2026 lines when
   * the Census file for them is loaded. Every other state draws the 2024
   * file, whose lines are the same ones (scripts/build_geo_2026.sh). The
   * redrawn list decides, so the boards and the map agree on which states
   * moved. */
  function cds26For(st) {
    return ((fine && fine.cds26 && fine.cds26.size && fine.cds26) || cds26ByState).get(st) || [];
  }
  function newLines(st) {
    return redrawn.has(st) && cds26ByState.has(st) && shapesNow() !== "lines2024";
  }

  /* ------------------------------------------------------------- shapes */

  /** The shapes on offer for what is drawn now, cartogram first: the House
   *  modes and the legislatures, where the cartogram has the chamber. House
   *  2026 adds the 2024 lines; Pennsylvania's legislature has one plan for
   *  2022-2030, so its lines are its lines. */
  function shapeChoices() {
    if (cartoFailed) return [];
    const r = raceId ? raceOf(raceId) : null;
    const office = r ? r.office : mode().office;
    if (LEGISLATURE.has(office)) {
      // Offered before its cells are in; once they are, only where they
      // cover the state.
      const m = cartoCells[cartoChamber()];
      return !m || (focus ? m.has(focus) : m.size) ? ["cartogram", "lines"] : [];
    }
    if (r || office !== "house") return [];
    // The 2024 lines are no longer offered (the user, November 10); a stored
    // or preset "lines2024" reads as the lines (shapesNow).
    return ["cartogram", "lines"];
  }
  function shapesNow() {
    const c = shapeChoices();
    if (!c.length) return null;
    return c.includes(shapes) ? shapes : shapes === "lines2024" ? "lines" : c[0];
  }
  /* On the cartogram once its files are in: the national layout, and the
   * chamber's cells inside a state or for a legislature. Asked for here,
   * the first time Cartogram is what is wanted; lines meanwhile. */
  function cartoOn() {
    if (shapesNow() !== "cartogram" || !cartoPart("carto-nat") || !carto) return false;
    const r = raceId ? raceOf(raceId) : null;
    if (focus || LEGISLATURE.has(r ? r.office : mode().office)) return cartoPart(`carto-${cartoChamber()}`);
    return true;
  }
  /* A cartogram file is asked for a moment later, and only if Cartogram is
   * still what is wanted then: the opening view switches a stored Cartogram
   * to the map in the same breath as it draws (shell.js). */
  const cartoSoon = new Set();
  function cartoPart(key) {
    if (partsIn.has(key)) return true;
    if (!partsAsked.has(key) && !cartoSoon.has(key)) {
      cartoSoon.add(key);
      setTimeout(() => { cartoSoon.delete(key); if (shapesNow() === "cartogram") need(key); }, 0);
    }
    return false;
  }
  /** The House at national zoom on the cartogram's own layout and projection. */
  function cartoNational() {
    return !focus && mode().office === "house" && cartoOn();
  }
  /** The cartogram's cells for what is drawn, by state. */
  function cartoChamber() {
    const r = raceId ? raceOf(raceId) : null;
    const office = r ? r.office : mode().office;
    if (office === "state-house") return "house";
    if (office === "state-senate") return "senate";
    return mode().districts ? "cd26" : "cd";
  }
  function cartoUnits() {
    return cartoCells[cartoChamber()] || new Map();
  }
  /** The states drawn at national zoom, outlined, labeled and pointed at. */
  function natStates() {
    return cartoNational() ? carto.states : stateFeatures;
  }
  /** What the national projection is fitted to. */
  function nationalFrame() {
    return cartoNational() ? carto.states : splitNational() ? stateFeatures : geo.nation;
  }
  /** The phone's national map in two halves (see halvesProjection): on a
   *  narrow pane, at national zoom, on real ground (not the cartogram). */
  function splitNational() {
    return narrow() && !focus && !cartoNational() && stateFeatures.length > 0;
  }
  let halves = null;              // { of: stateFeatures, proj }
  function halvesProj() {
    if (!halves || halves.of !== stateFeatures) {
      halves = { of: stateFeatures, proj: halvesProjection(stateFeatures) };
      halves.proj.top = topInset;
    }
    return halves.proj;
  }
  /* The two halves need more height than a phone's stage has, and only the
   * map knows how much: the menus above, both halves at the full width,
   * the legend and the control bar below. wall.css reads --mw-stage-h for
   * the map's row on a phone (wall-shell's hook); unset, the stage keeps
   * its own height. The left panel of a split screen only. */
  let stageH = null;
  function sizeStage() {
    if (link) return;
    let want = null;
    if (splitNational() && !bins.on) {
      const pad = 22;
      const mapH = (pane.clientWidth - 2 * pad) * halvesProj().aspect;
      const below = (legendBox ? legendBox.h + 10 : 90) + (stripOver() ? stripBox.offsetHeight + 10 : 0);
      want = `${Math.ceil(topInset() + mapH + pad + below + 8)}px`;
    }
    if (want === stageH) return;
    stageH = want;
    // Taller than the screen, the map has to let a finger scroll the page:
    // a vertical swipe is the page's, a tap, a sideways drag or a pinch the
    // map's (wall.css gives the canvas touch-action: none).
    canvas.style.touchAction = want ? "pan-y" : "";
    if (want) document.documentElement.style.setProperty("--mw-stage-h", want);
    else document.documentElement.style.removeProperty("--mw-stage-h");
  }
  /** The national projection for this pane: whole, or in halves. */
  function natProj() {
    return splitNational() ? halvesProj() : nationalProj;
  }
  /** House 2026 on the 2024 lines: a redrawn state stays crosshatched, its
   *  districts listed, with the old lines over it for where things were. */
  function oldLines() {
    if (!districtMode() || shapesNow() !== "lines2024") return [];
    if (focus) return redrawn.has(focus) ? (TIER_MAPS().cd.get(focus) || []) : [];
    return geo.cds.filter((f) => redrawn.has(f.properties.state));
  }

  function unitsIn(st) {
    if (cartoOn()) return cartoUnits().get(st) || [];
    if (districtMode() && redrawn.has(st)) return newLines(st) ? cds26For(st) : focusOutline(st);
    return TIER_MAPS()[tierOf(st)].get(st) || [];
  }

  let cds2026 = null;                // House 2026's national layer, see redrawn

  /* Which no-number kinds are on screen in House 2026, for the legend. The
   * legend draws every frame and this reads 435 cells, so it is kept until
   * the data or the view changes (refresh, changed). */
  let kindsMemo = null;
  function districtKinds() {
    const key = `${focus}|${modeKey}`;
    if (kindsMemo && kindsMemo.key === key) return kindsMemo;
    const cells = focus ? districtCellsIn(focus)
      : geo.cds.filter((f) => !redrawn.has(f.properties.state) || newLines(f.properties.state))
        .map((f) => districtCell(f.properties.id));
    kindsMemo = { key, waiting: cells.some((c) => c.waiting), certOnly: cells.some((c) => c.certOnly),
                  noLive: cells.some((c) => c.noLive),
                  partial: cells.some((c) => c.partial && c.data && store.totalVotes(c.totals) > 0) };
    return kindsMemo;
  }
  /* Senate and governor at national zoom, drawn like President: each state's
   * counties (towns in New England, house districts in Alaska) from its own
   * race's file, so a state's urban-rural split is on the map and not just
   * its total. A state whose file has no units -- a backfill that is
   * statewide only, a race not harvested, a state with no race -- keeps its
   * state fill. A partial file (Illinois's two counties) draws what it has;
   * the rest of the state reads "no data", and its readout says partial. */
  let natRaceOf = new Map();       // state -> race id, for states drawn by unit
  function unitRace(st, m = mode()) {
    const race = primaryRace(st, m);
    const data = race && store.results(race.race_id);
    return data && data.units && data.units.length ? race : null;
  }
  const STATE_UNITS_K = 2.5;      // national zoom past which a statewide map shows counties
  let natWhole = true;

  function statewideUnits() {
    const m = mode();
    const out = [];
    natRaceOf = new Map();
    const cells = cartoOn() ? cartoUnits() : null;   // a legislature on the cartogram
    // A statewide race is rated as a whole, so under Rating and vs. Rating
    // every county is the state's one color. Drawn county by county, the
    // antialiased edges between them showed as a faint grid inside the
    // state (plainest on Studio's black paper): the state draws as one shape.
    // A legislature's districts are rated one by one and keep their lines.
    // At national zoom a statewide race (Senate, governor, Secretary of State)
    // is read state by state, so each state draws as one shape in its
    // statewide color; its counties come in once the map is zoomed in.
    const whole = !LEGISLATURE.has(m.office) &&
      (variable === "rating" || variable === "vsrating" || view.transform.k < STATE_UNITS_K);
    for (const s of stateFeatures) {
      const st = s.properties.id;
      const race = whole ? null : unitRace(st, m);
      const feats = race ? (cells && cells.get(st)) ||
        (tierUnits(race.unit_tier) || countiesByState).get(st) : null;
      if (feats && feats.length) {
        out.push(...feats);
        natRaceOf.set(st, race.race_id);
      } else {
        out.push(s);
      }
    }
    return out;
  }

  function nationalUnits() {
    if (cartoNational()) return mode().districts ? carto.cd2026 : carto.cd2024;
    if (districtMode() && geo.cds && geo.cds.length) {
      if (!cds2026) {
        cds2026 = geo.cds.filter((f) => !redrawn.has(f.properties.state))
          .concat((geo.cds26 || []).filter((f) => newLines(f.properties.state)))
          .concat(stateFeatures.filter((f) => redrawn.has(f.properties.id) && !newLines(f.properties.id)));
      }
      return cds2026;
    }
    return store.baselineTier(drawKey()) === "cd" && geo.cds && geo.cds.length
      ? geo.cds : geo.counties;
  }

  /* Poll closings (data/reference/poll_close_2026.json): each state's first
   * close, when its first numbers can arrive. On a live-cycle map a state's
   * inner lines are faint until then. Without the file nothing fades. A
   * minute's check redraws when a state crosses its time, numbers or not. */
  let pollFirst = null;           // state -> ms of its first close
  let closedNow = "";
  function loadPollClose(base) {
    getJSON(`${base}/data/reference/poll_close_2026.json`, {}, { optional: true })
      .then((d) => {
        const st = (d && d.states) || {};
        pollFirst = new Map(Object.entries(st).map(([k, v]) => [k, Date.parse(v.first || v.close)])
          .filter(([, t]) => !Number.isNaN(t)));
        closedNow = closedKey();
        refresh();
      })
      .catch(() => {});
  }
  function closedKey() {
    if (!pollFirst) return "";
    const now = Date.now();
    return [...pollFirst].filter(([, t]) => t <= now).map(([k]) => k).join(",");
  }
  setInterval(() => {
    const k = closedKey();
    if (k !== closedNow) { closedNow = k; refresh(); }
  }, 60000);
  function liveCycleMap() {
    const live = FIXED_MODES.find((m) => m.districts).cycle;
    return (raceId ? raceId.slice(0, 4) : mode().cycle) === live;
  }
  function beforeClose(f) {
    if (!pollFirst || !liveCycleMap()) return false;
    const st = f.properties.state || stateOf(f.properties.id);
    const t = st && pollFirst.get(st);
    return !!t && Date.now() < t;
  }
  const fadedMemo = new Map();
  function faded(color) {
    let out = fadedMemo.get(color);
    if (!out) {
      const c = d3.color(color);
      if (c) c.opacity = 0.18;
      out = c ? c.formatRgb() : color;
      fadedMemo.set(color, out);
    }
    return out;
  }

  function layers() {
    const T = theme();
    const atState = stateLevel();
    const data = focus ? unitsIn(focus) : atState ? statewideUnits() : nationalUnits();
    const fill = atState ? nationalFill : fillFor;
    const quietEdge = d3.interpolateRgb(T.paper, T.ink)(0.4);
    // County lines over precincts: near ink, on a light halo so they read
    // over red, blue and the precincts' own white lines (the user, November
    // 30, on #nc-07: "county borders not showing" at 0.9 px gray).
    const countyEdge = d3.interpolateRgb(T.paper, T.ink)(0.85);
    const countyHalo = (() => { const c = d3.color(T.paper); c.opacity = 0.8; return c.formatRgb(); })();
    // Inside a state, only that state. The country's outline and its
    // neighbours still project under the state's CRS -- they just land
    // somewhere arbitrary, and drew as stray lines across the frame.
    // The country's own outline is one shape across both halves of the
    // phone's split, so there the states' outlines stand in for it.
    const rest = focus || cartoNational() || splitNational() ? [] : geo.nation;
    // In a statewide mode a state with no contest (no Secretary of State in
    // Pennsylvania) is left out: no outline, no label, just the country's.
    const outlines = focus ? focusOutline(focus)
      : stateLevel() ? natStates().filter((f) => !stateCell(f.properties.id).noRace) : natStates();
    const cd = !focus && (data === geo.cds || data === cds2026 || cartoNational());
    const flips = flipShapes(data);
    lastData = data;
    // Pieces after their districts in one layer: drawn and picked over them,
    // and a sliver the pieces leave shows (and picks) the district.
    let pieces = focus && districtMode() ? pieceFeatures(data) : [];
    // Zoomed in further, the precincts where the state has them: over the
    // units, in place of the pieces.
    const pcts = focus ? precinctFeatures() : [];
    pctShown = pcts.length > 0;
    if (pctShown) pieces = [];
    // Zoomed to one district (tapped, so pinned), the user's ask (November
    // 6): that district alone, its county pieces filled; no other district
    // drawn at all, and no county lines but those between its own pieces
    // (the user's follow-up: "only show the county inner lines to the
    // district"). Zoomed in without a district picked, every district's pieces.
    const pick = pinnedCd();
    soloCd = pick && (pctShown && districtMode() || pieces.some((f) => f.properties.cd === pick)) ? pick : null;
    if (soloCd) pieces = pieces.filter((f) => f.properties.cd === soloCd);
    piecesShown = pieces.length > 0;
    unitsShown = !!focus && !pctShown && !districtMode() && !cartoOn() && !chiclets() &&
      (variable === "margin" || variable === "lead") && ["county", "town"].includes(tierOf(focus));
    const shownCds = soloCd ? data.filter((f) => f.properties.id === soloCd) : data;
    const circleGround = !pctShown && circlesOn() ? d3.interpolateRgb(T.paper, T.ink)(0.14) : null;
    const unitEdge = d3.interpolateRgb(T.paper, T.ink)(0.5);
    return [
      // The country's fill goes behind the data; its borders go over it.
      { id: "nation-fill", features: rest, fill: () => T.basefill },
      { id: "data", svgId: () => (pctShown ? "precincts" : piecesShown ? "county-pieces" : dataLayerName(cd)), features: pctShown ? [...shownCds, ...pcts] : piecesShown ? [...shownCds, ...pieces] : data,
        fill, blank: T.nodata, pick: true,
        // Inside a state the unit boundary is structure and always draws;
        // at national zoom 3,143 hairlines are noise until zoomed in. 435
        // districts are not, and a district map without its lines is a
        // map of blobs.
        // A line in the paper color vanishes into a patterned fill (dots,
        // hatching) whose ground is the paper too -- in Studio, a whole state
        // of waiting districts with no lines -- so those get the edge color.
        // A unit in the base color (a seat not up this year) has the paper
        // color around it, which is its own fill in Studio: a mid tone
        // between paper and ink keeps those borders on the map.
        stroke: (f) => {
          if (!(focus || cd || view.transform.k > 4)) return null;
          // Chiclets at national zoom: state lines only, or 435 district
          // hairlines bury them (and the markers).
          if (chiclets() && !focus) return null;
          const c = fill(f);
          // Counties (or pieces) gone plain under Circles: a white line on
          // the plain gray barely showed, so a mid gray, the borders kept.
          if (circleGround && c === circleGround) return unitEdge;
          const line = typeof c !== "string" ? T.baseedge : c === T.basefill ? quietEdge : T.water;
          // Before a state's polls close, its district and county lines are
          // faint: the map reads as the states that can report.
          return beforeClose(f) ? faded(line) : line;
        },
        lineWidth: pctShown ? 0.25 : circleGround ? 1 : focus ? (districtMode() ? 1 : 0.5) : cd ? 0.4 : 0.3 },
      // Over the county pieces, the districts they make up.
      { id: "piece-districts", svgId: "district-lines", features: piecesShown ? shownCds : [], stroke: () => T.ink, lineWidth: 1.6 },
      // Over the precincts, the counties (the user, November 30: "show the
      // county borders when showing precincts"), from the full-detail file
      // the precincts are clipped to, so the lines meet; thin and quiet, but
      // over the 0.25 px precinct lines. In a district view only inside it.
      { id: "precinct-county-halo", svgId: "county-lines-halo", features: pctShown ? pctCounties() : [], stroke: () => countyHalo,
        lineWidth: 3.4, clip: soloCd ? shownCds : null },
      { id: "precinct-counties", svgId: "county-lines", features: pctShown ? pctCounties() : [], stroke: () => countyEdge,
        lineWidth: 1.5, clip: soloCd ? shownCds : null },
      // Then the districts (or other units, not counties) they sit in.
      { id: "precinct-units", svgId: () => (districtMode() ? "district-lines" : "unit-lines"), features: pctShown && (districtMode() || tierOf(focus) !== "county") ? shownCds : [],
        stroke: () => T.ink, lineWidth: districtMode() ? 2.4 : 0.9 },
      { id: "old-lines", features: oldLines(), stroke: () => T.ink, lineWidth: focus ? 1 : 0.5 },
      // On the cartogram the states are islands of hatched cells, and a
      // hairline in the base color vanished into them: the user asked for
      // state boundaries there, so they draw in ink, well over the 0.4 px
      // district lines.
      // Not over county pieces: the stripes would hide their colors, and the
      // readout still says flip.
      { id: "flip-hash", svgId: "flip-hatching", features: piecesShown || pctShown ? [] : flips, fill: (f) => (flipOf(cellFor(f)) ? flipHash() : null) },
      { id: "state-lines", features: outlines,
        // A theme may fix the state-line color (--stateline: white in dark
        // and Studio, the user's call, November 3, 2026); otherwise it
        // follows the view.
        stroke: () => T.stateline ||
          (chiclets() || cartoNational() ? T.ink : focus ? T.baseedge : atState ? T.baseedge : T.baseline),
        lineWidth: cartoNational() ? 1.6 : focus ? 1.2 : chiclets() ? 1 : atState ? 0.8 : 0.7 },
      { id: "nation-line", svgId: "nation-outline", features: rest, stroke: () => T.baseedge,
        lineWidth: 1 },
      // Thick enough to read against the unit lines under it: inside a state
      // district lines are 1 px, the same color as this one over a dotted
      // fill, and a 1.6 px outline there did not look like a hover at all.
      { id: "hover", features: hovered ? [hovered] : [],
        stroke: () => T.ink, lineWidth: focus ? 2.8 : 2 },
      // A press shows before it is a tap: the morph only starts on release,
      // and a finger on a wall otherwise gets nothing back until then.
      { id: "press", features: pressed ? [pressed] : [],
        stroke: () => T.ink, lineWidth: 3.5 },
    ];
  }

  /* The data layer's features as last laid out, for the legend's flip key. */
  let lastData = [];
  const legendData = () => lastData;

  function refresh() {
    // The same for the race (racePick).
    if (!morphing()) {
      const was = raceId;
      raceId = racePick(raceId);
      if (raceId !== was) { changed(); return; }
    }
    // A race file that lands after its race was picked can change what
    // Compare to starts on: a link straight to #pa/state-house opens before
    // 2024's House file is in, and the pick fell to 2024 president. Asked
    // again while nobody has chosen; changed() redraws with the new pick.
    if (baselineAuto) {
      const was = baselineKey;
      autoBaseline();
      if (baselineKey !== was) { changed(); return; }
    }
    kindsMemo = null;
    view.setLayers(layers());
    view.render();
    if (split) split.refresh();
    showReadout(hovered || pinned);
  }

  /* -------------------------------------------------------------- readout */

  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"]/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

  function fmt(n) {
    return n == null ? "—" : d3.format(",")(Math.round(n));
  }

  /* The side a margin is labeled with: D or R, or for anyone else ahead the
   * leader's surname ("King +17.5"), since "I+17.5" would not say which
   * independent. `who` is the cell's top two, or null for a D/R number. */
  const PARTY_LETTER = { dem: "D", rep: "R" };
  function sideLabel(v, who) {
    // "D+5" says nothing in a race between two Democrats.
    if (who && who.same) return surname(who.leader.name) || PARTY_LETTER[who.same];
    const p = who && who.leader.party;
    if (p && !PARTY_LETTER[p]) return surname(who.leader.name) || "Ind.";
    return v >= 0 ? "D" : "R";
  }
  function surname(name) {
    if (!name) return null;
    // "King, Angus S. Jr." (last name first) or "Dan Osborn"; a ticket
    // ("Jim Pillen and Joe Kelly") is named by its first half.
    const n = String(name).split(/\s+(?:and|&)\s+|\s*\/\s*/)[0];
    if (n.includes(",")) return n.split(",")[0].trim();
    const words = n.trim().split(/\s+/).filter((w) => !/^(jr|sr|ii|iii|iv)\.?$/i.test(w));
    return words[words.length - 1] || null;
  }

  function marginLabel(pts, who = null) {
    if (pts == null) return "no result";
    const side = sideLabel(pts, who);
    return `${side}${side.length > 1 ? " " : ""}+${d3.format(".1f")(Math.abs(pts))}`;
  }

  function partyColor(p) {
    const T = theme();
    return p === "dem" ? T.dem : p === "rep" ? T.rep : p === "ind" ? T.ind : T.inkSoft;
  }

  function raceLabel(id) {
    const r = raceOf(id);
    if (!r) return store.baselineLabel(id);
    return `${OFFICE_LABEL[r.office] || r.office} ${id.slice(0, 4)}${r.special ? " (special)" : ""}`;
  }

  function asOf(data) {
    if (!data || !data.updated) return null;
    const t = new Date(data.updated);
    const clock = t.toLocaleString("en-US", { month: "short", day: "numeric",
                                              hour: "numeric", minute: "2-digit" });
    return `${clock} (${ago(Date.now() - t.getTime())} ago)`;
  }

  /* The candidate block: who, how many, what share. Shares are of all votes,
   * which is what a candidate actually got; only the margin is two-party. */
  function candidateTable(votes, race, names, call = null) {
    const rows = store.candidateRows(votes, race, names).filter((r) => r.votes > 0 || r.id !== "other");
    if (!rows.length) return "";
    const pct = d3.format(".1%");
    // The called winner: by name when the call names one, else the party's
    // first row (rows run by votes).
    let won = -1;
    if (call) {
      const sn = call.winner && surname(call.winner);
      if (sn) won = rows.findIndex((r) => (surname(r.name) || "").toLowerCase() === sn.toLowerCase());
      if (won < 0) won = rows.findIndex((r) => r.party === call.party);
    }
    const color = (r) => candColor(race, r.id, r.party);
    const check = (r) => ` <span class="mw-won" title="Called by ${esc(call.by)}" aria-label="winner, called by ${esc(call.by)}" ` +
      `style="color:${color(r)};font-weight:800">✓</span>`;
    return `<table class="cands" style="width:100%;border-collapse:collapse;margin:0 0 10px;font-variant-numeric:tabular-nums">${
      rows.map((r, i) => `<tr>
        <td style="padding:2px 0;width:10px"><span style="display:inline-block;width:8px;height:8px;border-radius:2px;background:${color(r)}"></span></td>
        <td style="padding:2px 6px${i === won ? ";font-weight:700" : ""}">${esc(r.name)}${r.incumbent ? ' <span title="Incumbent" style="color:var(--ink-soft);font-size:11px">(i)</span>' : ""}${i === won ? check(r) : ""}</td>
        <td style="padding:2px 0;text-align:right;font-weight:600">${r.share == null || r.votes === 0 ? "—" : pct(r.share)}</td>
        <td style="padding:2px 0 2px 8px;text-align:right;color:var(--ink-soft)">${fmt(r.votes)}</td></tr>`).join("")
    }</table>`;
  }

  /* No definition list in the readout (the user, November 9). Over the
   * candidates, in gray: how much is in at the left, the margin at the
   * right. Under them, the source and its age. What is left of the old
   * list -- a legislature's seat counts, a race with no votes yet -- is one
   * gray line. */
  const dl = (rows) => rows.length
    ? `<p class="hint mw-facts" style="margin:4px 0 8px;font-size:0.857rem">${
        rows.map(([k, v]) => `${k}: <span style="color:var(--ink);font-weight:600">${v}</span>`).join(" · ")}</p>` : "";

  function candHead(c, pvi = null) {
    const total = c.totals ? store.totalVotes(c.totals) : 0;
    let left = "";
    if (awaiting(c)) left = "Awaiting votes";
    else if (c.reporting != null) {
      const pc = `${d3.format(".0f")(c.reporting)}%`;
      left = c.basis === "expected vote" ? `${pc} of expected vote` : c.basis === "certified" ? "Certified"
        : `${pc} of precincts`;
    }
    const m = total > 0 ? cellValue(c, "margin") : null;
    const mText = m == null ? "" : m === 0 ? "tied" : marginLabel(m, topOf(c));
    // Color on Swing: the swing itself, against what it compares to, or why
    // there is none (the user, November 10: "it should show what the swing
    // is, ie D+12").
    const sw = swingText(c);
    // A district, or a county piece of one, has its PVI where the margin
    // was (the user, November 9); anything else keeps its margin.
    // (The swing is the readout's headline now, withSwing.)
    const lv = total > 0 ? cellValue(c, "lead") : null;
    // Under a ranked-choice count the first-round lead is only that.
    const rcv = rcvPending(c);
    // The margin in votes beside the points (the user, November 11: "it
    // should have the raw vote margin"). The points already name the side
    // ("D+0.5", "Colom +0.5" between two Democrats), so the votes are a count.
    const mVotes = m == null || m === 0 || !lv ? ""
      : ` · <span style="font-weight:700">${fmt(Math.abs(lv))}</span> ${rcv && rcv.rcv ? "first-choice " : ""}votes`;
    const right = pvi ? `<span title="${esc(PVI_NOTE)}">PVI <span style="font-weight:700">${esc(pvi)}</span></span>`
      : m != null ? `Margin <span style="font-weight:700">${mText}</span>${mVotes}` : "";
    const lead = lv == null ? "" : lv === 0 ? "tied" : `${sideLabel(lv, topOf(c))} +${fmt(Math.abs(lv))}${rcv && rcv.rcv ? " first-choice" : ""}`;
    // With the PVI there, the margin goes; the lead in votes says who is ahead.
    if (pvi && lead) left = left ? `${left} · ${lead} votes` : `${lead} votes`;
    if (!left && !right) return "";
    const inShort = awaiting(c) ? "Awaiting votes" : c.reporting != null && c.basis !== "certified"
      ? `${d3.format(".0f")(c.reporting)}% in` : c.basis === "certified" ? "Certified" : "";
    const data = ` data-in="${esc(inShort)}" data-lead="${esc(lead)}" data-margin="${esc(mText)}"${pvi ? ` data-pvi="${esc(pvi)}"` : ""}` +
      (sw ? ` data-swing="${esc(sw.value)}" data-swingvs="${esc(sw.vs)}"` : "");
    return `<div class="mw-chead"${data} style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:baseline;gap:0 8px;` +
      `margin:0 0 2px;font-size:0.857rem;color:var(--ink-soft);font-variant-numeric:tabular-nums"><span>${left}</span>` +
      `<span style="margin-left:auto;text-align:right">${right}</span></div>` +
      (rcv ? `<p class="hint mw-rcv" style="margin:2px 0 4px;font-size:0.857rem;color:var(--ink)">No candidate has a majority; ` +
        `${esc(rcv.rcv ? `${rcv.state} will tabulate ranked-choice rounds` : "the top two advance to a December runoff")} if that holds when counting ends.</p>` : "");
  }

  /* Alaska (every general election race here) and Maine (Congress) count
   * by ranked choice: under 50% of the first-choice vote, the leader is
   * only the first round's (the user, November 10). Louisiana's House races
   * are open first rounds: under 50%, the top two go to a runoff in
   * December (November 11; the day is not in any file here, so the note
   * names the month only). Null, or { state, rcv } while that holds and the
   * race is uncalled -- AP writes no call for a runoff advance. */
  const RCV = { AK: new Set(["house", "senate", "governor"]), ME: new Set(["house", "senate"]) };
  const RUNOFF = { LA: new Set(["house"]) };
  function rcvPending(c) {
    if (!c || !(c.kind === "district" || c.kind === "state") || !c.votes || !liveRaceKey(c)) return null;
    const race = c.race || store.race(c.subj);
    const st = c.st || (race && race.state);
    const rcv = !!(RCV[st] && RCV[st].has(race && race.office));
    if (!race || !(rcv || (RUNOFF[st] && RUNOFF[st].has(race.office))) || callFor(c)) return null;
    const t = topOf(c);
    // A majority of the ballots cast for someone: Maine's blank ballots
    // (and any over- or undervote line) are not in it; write-ins are.
    const total = d3.sum(Object.entries(c.votes), ([k, v]) => (/^(blank|void|over|under)/i.test(k) ? 0 : Number(v) || 0));
    if (!t || !t.leader || !total || t.leader.votes / total > 0.5) return null;
    return { state: stateName(st), rcv };
  }

  /** With Color on Swing: { value: "D+12.3" or "n/a", vs: "vs 2024 House"
   *  or why not }, else null. */
  function swingText(c) {
    if (variable !== "swing") return null;
    const legPres = presCdOn() && c.kind === "unit" && c.race && LEGISLATURE.has(c.race.office);
    const pres = presCdOn() && (c.kind === "district" || c.kind === "piece" || (c.kind === "unit" && store.baselineTier(c.subj) === "cd"));
    const label = legPres ? presVsLabel(c.race.state) : pres ? "2024 president" : store.baselineLabel(baselineKey);
    const v = cellValue(c, "swing");
    if (v != null) return { value: v === 0 ? "even" : marginLabel(v), vs: `vs ${label}` };
    const why = c.notUp ? "not on the ballot this year"
      : c.totals && store.totalVotes(c.totals) > 0 && !bothParties(c.totals) ? oneSided(c)
      : (c.redrawn || (c.kind === "piece" && redrawn.has(c.st))) ? "new lines" : c.kind === "piece" ? `no ${label} by county piece`
      : !c.baseTotals ? `no ${label} here` : !(c.totals && store.totalVotes(c.totals) > 0) ? "no votes yet"
      : !bothParties(c.baseTotals) ? `uncontested in ${label}` : "not comparable";
    return { value: "n/a", vs: `(${why})` };
  }

  const srcLine = (c) => {
    const r = sourceRows(c);
    return r.length ? `<p class="hint mw-src" style="margin:2px 0 0;font-size:0.786rem">${r.map(([k, v]) => `${k}: ${v}`).join(" · ")}</p>` : "";
  };

  /** The call on the race a readout's candidates are from, any map variable. */
  function callFor(c) {
    const S = seatsSrc();
    const id = S && S.call && liveRaceKey(c);
    return (id && S.call(id)) || null;
  }

  function sourceRows(c) {
    const rows = [];
    const data = c.data;
    // Every number carries the age of its source (DESIGN.md §10), and a
    // hand-entered one says whose hand.
    if (data && data.updated) {
      rows.push(data.override === "race"
        ? ["Override", `${esc((data.source && data.source.source) || "manual")} · ${asOf(data)}`]
        : ["As of", asOf(data)]);
    } else if (!data && c.subj && store.baseline(c.subj)) {
      rows.push(["Source", esc(store.baselineLabel(c.subj))]);
    }
    if (fromFallback(data) && data.override !== "race") {
      // AP is the primary source since the user's rule of November 6; the
      // Times is still the fallback.
      const prov = data.source.provider;
      rows.push(["Source", prov === "ap" ? FALLBACKS.ap : `${FALLBACKS[prov]} (fallback)`]);
    }
    if (c.unit && c.unit.override && data && data.override_source) {
      rows.push(["Override", `this ${tierWord(tierOf(focus))}: ${esc(data.override_source.source)}`]);
    }
    return rows;
  }

  function zoomHint(t) {
    return tierWord(t) === "district" ? "Tap it to zoom in" : "Tap twice to zoom in";
  }

  function tierWord(t) {
    return { town: "town", district: "district", "senate-district": "district", cd: "district" }[t] || "county";
  }

  function stateBlock(c, heading) {
    const parts = [];
    if (heading) parts.push(heading);
    if (c.noRace) {
      parts.push(`<p class="hint">${seatListFor(mode())
        ? `No ${esc(mode().label)} race here.`
        : `No ${esc(mode().label)} race harvested for this state.`}</p>`);
      return parts.join("");
    }
    if (c.waiting || c.certOnly || c.noLive) {
      const what = c.waiting ? "feed waiting for the state to publish its 2026 results."
        : c.certOnly ? "no live feed. Numbers arrive only as an override, from certified results."
        : "no live feed for this race.";
      const s = c.seat;
      const who = s && s.incumbent ? `<br>Seat held by ${esc(s.incumbent)} (${(s.held || "").slice(0, 1).toUpperCase()}), ${
        esc(String(s.incumbent_status || "").replace(/-/g, " "))}.` : "";
      parts.push(`<p class="hint">${esc(mode().label)}${c.expected && /special/.test(c.expected.seat_type || "") ? " (special)" : ""}: ${what}${
        c.expected && c.expected.why ? `<br><span style="font-size:12px">${esc(c.expected.why)}</span>` : ""}${who}</p>`);
      parts.push(compareDl(c));
      parts.push(ratingDl(c));
      parts.push(onBallot(cellRaceId(c)));
      return parts.join("");
    }
    if (c.noFeed) {
      const s = c.seat;
      const who = s.incumbent ? `${esc(s.incumbent)} (${(s.held || "").slice(0, 1).toUpperCase()}), ${
        esc(String(s.incumbent_status || "").replace(/-/g, " "))}` : "";
      parts.push(`<p class="hint">${esc(mode().label)}${s.special ? " (special)" : ""} is on the ballot here, but no results feed is on this wall.${
        who ? `<br>Seat held by ${who}.` : ""}</p>`);
      parts.push(onBallot(cellRaceId(c)));
      return parts.join("");
    }
    if (c.awaiting || !c.votes) {
      parts.push(`<p class="hint">${esc(raceLabel(c.subj))}: no results file yet.</p>`);
      if (!c.data) parts.push(onBallot(cellRaceId(c)));
      return parts.join("");
    }
    const names = BASELINE_NAMES[c.subj];
    // A partial feed's statewide line is not a statewide total, and the
    // readout says how much of the state it is.
    if (((c.expected && c.expected.partial) || selfPartial(c.data)) && c.data && !fromFallback(c.data)) {
      const have = (c.data.units || []).filter((u) => u.id != null).length;
      const of = (countiesByState.get(c.st) || []).length;
      const what = (c.data.source && c.data.source.coverage) || `${have}${of ? ` of ${of}` : ""} counties`;
      parts.push(`<p class="hint" style="color:var(--warn);font-weight:600">Partial: ${esc(what)}, not a statewide total.</p>`);
    }
    parts.push(flipHint(c));
    parts.push(candHead(c) + candidateTable(c.votes, c.race, names, callFor(c)));
    if (awaiting(c)) parts.push(compareDl(c));
    parts.push(srcLine(c));
    return parts.join("");
  }

  /* The readout as HTML, so a split panel's readout can be put under this
   * one's rather than fighting it for the same element. */
  /* Color on Swing: the swing as the headline of every readout and card, not
   * only the arrow or the shade (the user, November 11: "when Swing is
   * selected it should somewhere say what the swing is, beyond just the
   * arrow. In the tooltip, in the <aside> somewhere!"). A district, county
   * or county piece has its own; a state's aside the state's: the statewide
   * count against the baseline's for a statewide race, and for a map of
   * districts (the House, a legislature) the average of its districts'
   * swings, since uncontested seats and DRA's district shares make a summed
   * statewide margin a different question. Nothing while the bins are up. */
  function readoutHTML(f) {
    return withSwing(readoutCore(f), f);
  }
  function swingLabelNow() {
    const lr = legRaceNow();
    return lr && presCdOn() ? presVsLabel(lr.state) : presCdOn() && districtMode() ? "2024 president"
      : store.baselineLabel(baselineKey);
  }
  /** The mean of the cells' swings: { value, vs }, or n/a with why. */
  function avgSwing(cells, noun) {
    const v = cells.map((c) => cellValue(c, "swing")).filter((x) => x != null);
    if (!v.length) return { value: "n/a", vs: `(no ${noun} to compare with ${swingLabelNow()})`, avg: true };
    const m = d3.mean(v);
    return { value: Math.abs(m) < 0.05 ? "even" : marginLabel(m), avg: true,
             vs: `vs ${swingLabelNow()} · average of ${v.length} ${noun}${v.length === 1 ? "" : "s"}` };
  }
  function swingFor(f) {
    if (variable !== "swing" || (bins.on && !bins.out) || !variableAvailable("swing")) return null;
    const t = f && f.properties.tier;
    const st = f ? (t === "state" ? f.properties.id : null) : focus;
    if (f && t !== "state") return swingText(cellFor(f));
    // A state at national zoom: its own cell in a statewide mode; on a
    // county map it is only an outline (nationalStateHTML).
    if (f && !districtMode()) return stateLevel() ? swingText(cellFor(f)) : null;
    if (!st) return null;
    if (districtMode()) return avgSwing(districtCellsIn(st), "district");
    const lr = raceOf(raceId);
    if (!f && lr && LEGISLATURE.has(lr.office)) {
      const data = store.results(lr.race_id);
      return avgSwing(((data && data.units) || []).map((u) => unitCell(u.id)), "contested district");
    }
    if (f) return swingText(cellFor(f));
    const c = raceId ? statewideCellFor(raceId) : baselineStateCell(focus);
    return c ? swingText(c) : null;
  }
  function swingLineHTML(sw) {
    const side = /^D\+/.test(sw.value) ? "dem" : /^R\+/.test(sw.value) ? "rep" : null;
    return `<p class="mw-swingline" style="margin:-2px 0 8px;font-size:14px;font-weight:600;color:var(--ink);font-variant-numeric:tabular-nums">` +
      `${sw.avg ? "Avg. swing" : "Swing"} <span style="font-weight:800${side ? `;color:${partyColor(side)}` : ""}">${esc(sw.value)}</span> ` +
      `<span style="font-weight:400;font-size:12px;color:var(--ink-soft)">${esc(sw.vs)}</span></p>`;
  }
  function withSwing(html, f) {
    const sw = html && swingFor(f);
    if (!sw) return html;
    const t = document.createElement("template");
    t.innerHTML = html;
    const r = t.content;
    // Beside the state's vote line where there is one; else under the
    // heading and the short lines that name the place and the race.
    let at = r.querySelector(".mw-statepv");
    if (at && at.nextElementSibling && /^Other /.test(at.nextElementSibling.textContent)) at = at.nextElementSibling;
    if (!at) {
      at = r.querySelector("h2");
      for (let el = at && at.nextElementSibling; el && el.matches(".hint:not(.mw-facts):not(.mw-src)") && el.textContent.length < 120 &&
           !/^(Point|Tap|Click)/.test(el.textContent); el = el.nextElementSibling) at = el;
    }
    const line = document.createElement("template");
    line.innerHTML = swingLineHTML(sw);
    if (at) at.after(line.content); else r.prepend(line.content);
    return t.innerHTML;
  }

  function readoutCore(f) {
    const m = mode();
    if (f && f.properties.tier === "precinct") return precinctReadout(f);
    if (districtMode()) return districtReadoutHTML(f);
    if (!f) {
      if (focus) {
        const lr = raceOf(raceId);
        if (lr && LEGISLATURE.has(lr.office)) return legislatureHTML(lr);
        // Blank: the line above the bar says what is missing.
        if (blankState()) {
          return `<h2>${esc(stateName(focus))}</h2>` +
            `<p class="hint" style="margin:-6px 0 10px">${esc(m.label)} — no race</p>` +
            `<p class="hint">Pick another race above, or tap outside the state to go back.</p>`;
        }
        // Inside a state with nothing under the pointer: the statewide total
        // of whatever is on the map, so the headline number is always up.
        const c = raceId ? statewideCellFor(raceId) : baselineStateCell(focus);
        // A file with a statewide count and no units (a past race backfilled
        // from MEDSL where the county rows did not add up) says so, rather
        // than leaving a grey state unexplained.
        const noUnits = c && c.data && Array.isArray(c.data.units) && !c.data.units.length;
        return `<h2>${esc(stateName(focus))}</h2>` +
          `<p class="hint" style="margin:-6px 0 10px">${esc(raceLabel(subject()))} — statewide</p>` +
          (c ? stateBlock(c) + unmappedNote(c.data) : "") +
          (noUnits
            ? `<p class="hint">Statewide total only: no ${tierWord(tierOf(focus))} results on file for this race. Click the map background to go back.</p>`
            : `<p class="hint">Point at a ${tierWord(tierOf(focus))}. ${zoomHint(tierOf(focus))}; tap outside the state to go back.</p>`);
      }
      const counted = raceModes().find((x) => x.key === m.key) || m;
      const tail = m.statewide
        ? (counted.total
            ? `${counted.summary}. Point at a state; click to go in.`
            : `${counted.states} states on this wall, ${counted.reporting} reporting${
                counted.noFeed ? `; ${counted.noFeed} more on the ballot with no feed` : ""}. Point at a state; click to go in.`)
        : `Point at a state; click to go in.`;
      return `<h2>${esc(m.label)}</h2><div class="hint">${tail}</div>`;
    }
    const p = f.properties;

    if (stateLevel()) {
      const lr = LEGISLATURE.has(m.office) && primaryRace(p.id, m);
      if (lr) return legislatureHTML(lr);
      const c = stateCell(p.id);
      let html = `<h2>${esc(stateName(p.id))}</h2>`;
      if (c.race) html += `<p class="hint" style="margin:-6px 0 10px">${esc(raceLabel(c.subj))}</p>`;
      html += stateBlock(c);
      for (const r of c.others || []) {
        const oc = statewideCellFor(r.race_id);
        html += `<h3 style="margin:12px 0 6px;font-size:14px">${esc(raceLabel(r.race_id))}</h3>` +
          (oc ? stateBlock(oc) : `<p class="hint">No results file yet.</p>`);
      }
      return html;
    }
    if (!focus && p.tier === "state") return nationalStateHTML(p.id);

    const c = unitCell(p.id);
    const title = `${esc(p.name)}${p.state ? `, ${p.state}` : ""}`;
    let html = `<h2>${title}</h2><p class="hint" style="margin:-6px 0 10px">${esc(raceLabel(c.subj))}</p>`;
    // Where this shape's count comes from, when it is not this shape's own
    // line: a township counted with a town ("Weston/Bancroft Twp" on
    // Bancroft), or several townships summed onto one Census territory.
    if (c.unit && c.unit.id != null && String(c.unit.id) !== String(p.id)) {
      html += `<p class="hint" style="margin:-4px 0 10px">Counted with ${esc(c.unit.name)}</p>`;
    } else if (c.unit && / \+ /.test(c.unit.name || "")) {
      html += `<p class="hint" style="margin:-4px 0 10px">Townships reporting: ${esc(c.unit.name.split(" + ").join(", "))}</p>`;
    }
    if (c.noRace) {
      html += `<p class="hint">No ${esc(mode().label)} race here.</p>`;
    } else if (c.notUp) {
      html += `<p class="hint">Not on the ballot in ${esc(c.subj.slice(0, 4))}: this seat was elected in another year.</p>`;
    } else if (c.waiting || c.certOnly || c.noLive) {
      html += `<p class="hint">${c.waiting ? `Waiting for ${esc(stateName(c.race.state))} to publish its ${esc(c.subj.slice(0, 4))} results.`
        : "No live feed for this race."}</p>` + compareDl(c) + ratingDl(c);
    } else if (c.unopposed) {
      html += `<p class="hint">Unopposed (${c.unopposed === "dem" ? "Democratic" : c.unopposed === "rep" ? "Republican" : esc(c.unopposed)}): ` +
        `no votes printed for an unopposed seat.</p>` + srcLine(c);
    } else if (c.votes) {
      html += candHead(c) + candidateTable(c.votes, c.race, BASELINE_NAMES[c.subj], callFor(c));
      if (awaiting(c)) html += compareDl(c);
      html += srcLine(c);
    } else {
      html += `<p class="hint">No result in this file.</p>` + srcLine(c);
    }
    // At national zoom a county is read against its state: the statewide
    // total for the same baseline goes underneath.
    if (!focus && p.state) {
      const sc = baselineStateCell(p.state);
      if (sc) {
        html += `<h3 style="margin:14px 0 6px;font-size:14px">${esc(stateName(p.state))} statewide</h3>` +
          candHead(sc) + candidateTable(sc.votes, null, BASELINE_NAMES[sc.subj]);
      }
    }
    return html;
  }

  /** A state at national zoom over counties or districts: its total for
   *  what the map draws. */
  function nationalStateHTML(st) {
    const c = baselineStateCell(st);
    return `<h2>${esc(stateName(st))}</h2>` + (c
      ? `<p class="hint" style="margin:-6px 0 10px">${esc(raceLabel(c.subj))} — statewide</p>` + stateBlock(c)
      : "") + `<p class="hint">Click to go in.</p>`;
  }

  function districtReadoutHTML(f) {
    const m = mode();
    if (!f && !focus) {
      const n = raceModes().find((x) => x.key === m.key) || {};
      const moved = [...redrawn].sort();
      const drawn = moved.filter(newLines), hatched = moved.filter((st) => !newLines(st));
      return `<h2>${esc(m.label)}</h2><div class="hint">${esc(n.summary || "")}.` +
        (n.reporting ? ` Leading: D ${n.leading.dem} · R ${n.leading.rep}${n.leading.ind ? ` · other ${n.leading.ind}` : ""}.` : "") +
        ` Point at a state; click to go in.</div>` +
        (drawn.length ? `<p class="hint">New lines for 2026 in ${drawn.join(", ")}, drawn from the Census 120th Congress districts.${
          presCdOn() ? " Swing against 2024 presidential is on the new lines there." : " Swing against 2024 is off there."}</p>` : "") +
        (hatched.length ? `<p class="hint" style="color:var(--warn)">Crosshatched: new lines for 2026 (${hatched.join(", ")}). Their districts are listed, not drawn` +
          `${shapesNow() === "lines2024" ? "; the lines over them are 2024's" : ""}.</p>` : "");
    }
    const st = focus || (f && f.properties.tier === "state" ? f.properties.id : null);
    if (f && f.properties.tier === "cd") return districtReadout(f.properties.id);
    if (f && f.properties.tier === "cdpiece") return pieceReadout(f);
    if (!st) return "";
    // An at-large state is its one race: the race itself, not a one-row
    // list of districts (the user, November 10: "look at the <aside>").
    const only = cdsByState.get(st) || [];
    if (only.length === 1 && !redrawn.has(st)) {
      return districtReadout(only[0].properties.id) +
        // New England counts by town, which the pieces (counties) do not match.
        (focus ? `<p class="hint">${TOWN_STATES.has(st) ? "" : `Tap the district for ${st === "AK" ? "its state house districts" : "its counties"}, each with its own count. `}Tap outside the state to go back.</p>` : "");
    }
    return `<h2>${esc(stateName(st))}</h2><p class="hint" style="margin:-6px 0 10px">${esc(m.label)} — by district</p>` +
      (redrawn.has(st) ? (newLines(st)
        ? `<p class="hint">${presCdOn() ? "New district lines for 2026, drawn from the Census 120th Congress districts. Swing here compares with the 2024 presidential vote on the new lines (Dave's Redistricting App)." : NEW_LINES_NOTE}</p>`
        : `<p class="hint" style="color:var(--warn);font-weight:600">${shapesNow() === "lines2024" ? OLD_LINES_NOTE : REDRAWN_NOTE}</p>`) : "") +
      districtTable(st) +
      (focus ? `<p class="hint">${redrawn.has(st) && !newLines(st) ? "" : "Point at a district. Tap it to zoom in. "}Tap outside the state to go back.</p>` : "");
  }

  /* The hover card follows the pointer; the aside does not (the user,
   * November 9: "the aside shouldn't change on hover, only on click"). It
   * reads what was last clicked or tapped, and with nothing pinned the state
   * or national summary, whatever `f` the caller was pointing at. */
  function showReadout(f, id = undefined) {
    updateTip();
    if (!readout) return;
    const g = pinned;
    // Zeros before the first poll ("0 of 435 reporting · 311 staged") are
    // not news: the aside says it is loading instead.
    let html = !dataReady() ? `<h2>${esc(mode().label)}</h2><p class="hint">Loading results…</p>`
      : bins.on && !bins.out ? binsHTML() : withPlaces(readoutHTML(g), g);
    const at = g ? g.properties.id : pinnedAt;
    // In split screen the other panel's reading of the same place goes
    // underneath, headed by what that panel is showing.
    if (split) {
      html += `<hr style="border:0;border-top:1px solid var(--rule);margin:14px 0 10px">` +
        `<p class="hint" style="margin:0 0 6px;text-transform:uppercase;font-size:11px;letter-spacing:.04em">Right panel · ${esc(split.paneTitle())}</p>` +
        split.readoutFor(at);
    }
    // Rewritten only when it changes (or someone else wrote to it), so a
    // pointer moving over the map does not churn the aside.
    if (html !== lastAside || !lastAsideNode || readout.firstChild !== lastAsideNode) {
      readout.innerHTML = html;
      lastAside = html;
      lastAsideNode = readout.firstChild;
      fitPopularIn(readout);
    }
  }

  /** A district's readout names its largest places under its heading. */
  function withPlaces(html, f) {
    const line = !bins.on && f && DISTRICT_TIERS.has(f.properties.tier) ? placeLine(f) : "";
    if (!line) return html;
    const at = html.indexOf("</h2>");
    return at < 0 ? html : `${html.slice(0, at + 5)}<p class="hint" style="margin:-6px 0 8px">${esc(line)}</p>${html.slice(at + 5)}`;
  }

  /* ------------------------------------------------------------ the tooltip */

  /* A small card beside the pointer with the gist of what it is on (name,
   * where, the candidates), the user's ask after the Times's maps. A tapped
   * district docks it in the map's top-left corner, where it stays while
   * the pointer moves on; pointing at another place shows that one beside
   * the pointer instead, and leaving it brings the docked one back. The
   * readout beside the map keeps the whole story. A touch has no pointer to
   * follow, so a tap only docks. */
  const tip = document.createElement("div");
  tip.className = "map-tip";
  tip.style.cssText = "position:absolute;z-index:3;pointer-events:none;display:none;max-width:300px;" +
    "background:var(--paper);color:var(--ink);border:1px solid var(--rule);border-radius:4px;" +
    "box-shadow:0 2px 10px rgba(0,0,0,.2);padding:8px 10px 6px;font-size:13px;line-height:1.3;";
  pane.appendChild(tip);
  let pointer = null;               // { x, y } in the pane, from a mouse or pen
  canvas.addEventListener("pointermove", (ev) => {
    if (ev.pointerType === "touch") { pointer = null; return; }
    const r = pane.getBoundingClientRect();
    pointer = { x: ev.clientX - r.left, y: ev.clientY - r.top };
    if (tip.dataset.mode === "follow") placeTip();
    // The view's hover listener runs before this one, so the first move
    // onto a place found no pointer yet.
    else if (hovered && hovered !== pinned && tipOn && !bins.on) updateTip();
  });
  canvas.addEventListener("pointerleave", () => { pointer = null; updateTip(); });

  function placeTip() {
    tipAt(false);
    const W = pane.clientWidth, H = pane.clientHeight;
    const w = tip.offsetWidth, h = tip.offsetHeight;
    let x = pointer.x + 16, y = pointer.y + 16;
    if (x + w > W - 8) x = pointer.x - 16 - w;
    if (y + h > H - 8) y = pointer.y - 16 - h;
    tip.style.left = `${Math.max(8, x)}px`;
    tip.style.top = `${Math.max(8, y)}px`;
  }

  function updateTip() {
    // With an aside, even the clicked shape gets a card under the pointer:
    // there is no docked one for it any more.
    const follow = hovered && pointer && (readout || (hovered !== pinned &&
      !(pinned && String(hovered.properties.id) === String(pinned.properties.id))));
    // Never on a phone, the user's call (November 8): the card covered the
    // map and said what the readout under it says. A touch screen that is
    // not narrow (the wall itself) keeps it.
    const phone = narrow() && !!(window.matchMedia && window.matchMedia("(hover: none)").matches);
    // What was clicked is the aside's (the click-only aside), so no second
    // card stays docked over the map for it (the user, November 10: a clicked
    // Ashe County "gets locked in the top left" while the rest follow the
    // pointer). The card follows the pointer only. A panel with no aside
    // (a split screen's right) still docks its pick.
    const f = bins.on || !tipOn || phone ? null : follow ? hovered : readout ? null : pinned;
    const was = tip.dataset.mode;
    // The city names make room for the docked card, so its coming and
    // going redraws them (next frame: this runs from the view's own events).
    const redraw = () => { if ((was === "dock") !== (tip.dataset.mode === "dock")) requestAnimationFrame(() => view.render()); };
    if (!f) { tip.style.display = "none"; tip.dataset.mode = ""; redraw(); return; }
    tip.innerHTML = tipHTML(withPlaces(readoutHTML(f), f));
    tip.style.display = "block";
    tip.dataset.mode = follow ? "follow" : "dock";
    redraw();
    if (follow) placeTip();
    else dockTip();
  }

  /** The docked card at the top left, below the menus there (Shapes,
   *  Circles), which come and go with the zoom: syncButtons places it again. */
  /** The card at the pane's bottom edge, full width (a phone's dock), or
   *  placed by left and top. */
  function tipAt(bottom) {
    tip.style.right = bottom ? "8px" : "auto";
    tip.style.bottom = bottom ? "8px" : "auto";
    tip.style.maxWidth = bottom ? "none" : "300px";
    tip.style.maxHeight = bottom ? "45%" : "none";
    tip.style.overflowY = bottom ? "auto" : "visible";
    tip.style.pointerEvents = bottom ? "auto" : "none";
    if (bottom) { tip.style.left = "8px"; tip.style.top = "auto"; }
  }
  function dockTip() {
    if (tip.dataset.mode !== "dock") return;
    // On a phone the card covers the bottom of the map, the control bar
    // with it, rather than the corner the menus hold.
    if (narrow()) { tipAt(true); return; }
    tipAt(false);
    const k = theme().scale || 1;
    tip.style.left = "10px";
    tip.style.top = `${corner.offsetHeight ? corner.offsetTop + corner.offsetHeight + 6
      : titleOn ? 40 * k : 10}px`;
  }

  /** The card's content, cut from the readout's own: its heading, the line
   *  or two under it, the first candidates (four at most) and the first
   *  facts, so the card and the readout can never disagree. */
  function tipHTML(html) {
    const t = document.createElement("template");
    t.innerHTML = html;
    const root = t.content;
    const h2 = root.querySelector("h2");
    let out = h2 ? `<div style="font-weight:700;font-size:15px;margin:0 0 2px">${h2.innerHTML}</div>` : "";
    // The line under the heading, then any short ones after it ("38
    // districts, none reporting"); a paragraph of explanation stays in the readout.
    let n = 0;
    // The card has the PVI in its margin row; not twice.
    for (const x of root.querySelectorAll(".mw-pvi-tag")) x.remove();
    for (let el = h2 && h2.nextElementSibling; el && n < 3 && el.classList.contains("hint"); el = el.nextElementSibling) {
      if (n && el.textContent.length > 80) continue;
      out += `<div style="color:var(--ink-soft);font-size:12px;margin:0 0 4px">${el.innerHTML}</div>`;
      n += 1;
    }
    // Color on Swing: the swing, the card's headline (withSwing).
    const swl = root.querySelector(".mw-swingline");
    if (swl) out += `<div style="font-size:13.5px;font-weight:600;margin:2px 0 4px;font-variant-numeric:tabular-nums">${swl.innerHTML}</div>`;
    // Candidates only (a party chip in the first cell), not a state's list
    // of districts.
    const table = [...root.querySelectorAll("table.cands")]
      .find((x) => x.rows.length && x.rows[0].cells[0] && x.rows[0].cells[0].querySelector("span[style*=background]"));
    if (table) {
      const rows = [...table.rows];
      for (const r of rows.slice(4)) r.remove();
      table.style.margin = "4px 0";
      table.style.fontSize = "12.5px";
      // Over the candidates: how much is in and the lead in votes at the
      // left; at the right the district's PVI where there is one, else the
      // margin in points (the user, November 9).
      const head = root.querySelector(".mw-chead");
      if (head) {
        // The PVI (or margin) at the left, how much is in and the lead in
        // votes at the right (the user, November 10: "switch the pvi and %
        // in/vote margin"). The PVI's source note stays in the aside; here
        // it is only the PVI's title, so the card carries no footnote.
        const d = head.dataset;
        const tally = [d.in, d.lead && `${d.lead} votes`].filter(Boolean).join(" · ");
        const key = d.pvi ? `<span title="${esc(PVI_SHORT)}">PVI <span style="font-weight:700;color:var(--ink)">${esc(d.pvi)}</span></span>`
          : d.margin ? `Margin <span style="font-weight:700;color:var(--ink)">${esc(d.margin)}</span>` : "";
        out += `<div style="display:flex;flex-wrap:wrap;justify-content:space-between;gap:0 8px;font-size:11.5px;color:var(--ink-soft);` +
          `margin:4px 0 0;font-variant-numeric:tabular-nums"><span>${key}</span><span style="text-align:right;margin-left:auto">${esc(tally)}</span></div>`;
      }
      const rcv = root.querySelector(".mw-rcv");
      if (rcv) out += `<div style="font-size:11.5px;margin:4px 0 0">${rcv.innerHTML}</div>`;
      out += table.outerHTML;
      if (rows.length > 4) out += `<div style="color:var(--ink-soft);font-size:11px">+${rows.length - 4} more</div>`;
    }
    const facts = root.querySelector(".mw-facts");
    if (facts && !table) out += `<div style="color:var(--ink-soft);font-size:12px;margin:4px 0 2px">${facts.innerHTML}</div>`;
    // A race called with no count (an unopposed seat): the winner and why.
    const only = root.querySelector(".mw-calledonly");
    if (only && !table) {
      const [who, why] = only.querySelectorAll("p");
      out += `<div style="font-size:12.5px;font-weight:700;margin:4px 0 2px">${who ? who.innerHTML : ""}</div>` +
        (why ? `<div style="color:var(--ink-soft);font-size:11.5px">${why.innerHTML}</div>` : "");
    }
    // The Times is credited wherever its data shows.
    // (Results the Times supplied as a fallback source; the PVI's note is
    // the aside's.)
    const credit = [...root.querySelectorAll(".mw-src")].filter((x) => /New York Times/.test(x.textContent));
    for (const x of credit) out += `<div style="color:var(--ink-soft);font-size:11px;margin:2px 0 0">${x.innerHTML}</div>`;
    if (!table && !facts && !only) {
      const hint = root.querySelector(".hint:not(:first-of-type)") || null;
      if (hint && !out.includes(hint.innerHTML)) out += `<div style="color:var(--ink-soft);font-size:12px">${hint.innerHTML}</div>`;
    }
    return out;
  }

  /* A legislature's statewide vote total answers nothing -- uncontested
   * seats print one name and no opponent -- so its headline is seats: who
   * leads (or won, once the file is final) how many districts, and how many
   * were not on the ballot this year. */
  function legislatureHTML(race) {
    const data = store.results(race.race_id);
    const st = race.state;
    // By the race's own tier: at national zoom tierOf() has no race to go on.
    const drawn = ((tierUnits(race.unit_tier) || TIER_MAPS()[tierOf(st)]).get(st) || []).length;
    if (!data) {
      const up = race.up ? race.up.size : drawn;
      return `<h2>${esc(stateName(st))}</h2>` +
        `<p class="hint" style="margin:-6px 0 10px">${esc(raceLabel(race.race_id))} — by district</p>` +
        `<p class="hint">${race.feed === "waiting" ? `Waiting for ${esc(stateName(st))} to publish its ${esc(race.race_id.slice(0, 4))} results.`
          : "No results file yet."}</p>` +
        dl([["Seats on the ballot", fmt(up)], ...(drawn > up ? [["Not on the ballot this year", fmt(drawn - up)]] : []),
            ["Districts", fmt(drawn)]]) + legislatureHint();
    }
    const n = { dem: 0, rep: 0, other: 0, none: 0 };
    for (const u of (data && data.units) || []) {
      const t = store.partyTotals(u.votes, race);
      if (!store.totalVotes(t)) { n.none += 1; continue; }
      const top = t.dem > t.rep && t.dem > t.other ? "dem" : t.rep > t.dem && t.rep > t.other ? "rep"
        : t.other > t.dem && t.other > t.rep ? "other" : null;
      if (top) n[top] += 1; else n.none += 1;
    }
    const units = (data && data.units || []).length;
    const verb = data && data.final ? "won" : "leading";
    const rows = [[`Democrats ${verb}`, fmt(n.dem)], [`Republicans ${verb}`, fmt(n.rep)]];
    if (n.other) rows.push([`Others ${verb}`, fmt(n.other)]);
    if (n.none) rows.push(["No votes yet, or tied", fmt(n.none)]);
    if (drawn > units) rows.push(["Not on the ballot this year", fmt(drawn - units)]);
    rows.push(["Districts", fmt(drawn || units)]);
    return `<h2>${esc(stateName(st))}</h2>` +
      `<p class="hint" style="margin:-6px 0 10px">${esc(raceLabel(race.race_id))} — by district</p>` +
      // No statewide vote line here: the seat bar above is this same
      // chamber and already carries it (partyVoteRow is for the House,
      // whose bar is the nation's).
      dl([...rows, ...sourceRows({ data })]) + legislatureHint();
  }

  function legislatureHint() {
    return `<p class="hint">${focus ? "Point at a district. Tap it to zoom in; tap outside the state to go back." : "Click to go in."}</p>`;
  }

  /** A statewide cell for an explicit race, whatever the national mode. */
  function statewideCellFor(id) {
    const race = store.race(id);
    const data = store.results(id);
    if (!race || !data) return null;
    const votes = statewideVotes(data);
    const c = { kind: "state", st: race.state, race, data, subj: id, votes,
                totals: store.partyTotals(votes, race),
                reporting: store.reportingPct(data.statewide, data),
                basis: store.reportingBasis(data.statewide, data),
                precincts: data.statewide && data.statewide.precincts,
                expected: expectedFor(race.state, { cycle: id.slice(0, 4), office: race.office }, race) };
    const base = store.baseline(baselineKey)
      ? (store.baselineStateTotals(baselineKey, stateOf) || new Map()).get(race.state)
      : null;
    if (base && baselineKey !== id) c.baseTotals = base;
    // Against another race of the same state (Compare to on 2024 Senate):
    // its statewide count.
    const br = !base && baselineKey !== id && store.race(baselineKey);
    if (br && br.state === race.state && store.results(baselineKey)) {
      c.baseTotals = store.partyTotals(statewideVotes(store.results(baselineKey)), br);
    }
    return c;
  }

  /* ------------------------------------------------------- drill in / out */

  /* Only the state outlines and the destination state's units are morphed.
   * The explorer morphs all 435 districts because that is what it draws;
   * projecting 3,143 counties twice per transition costs about ten frames of
   * budget and buys nothing -- at national zoom a county is a few pixels and
   * the eye follows the state outline.
   *
   * In a statewide mode the national map is fifty state fills, so those are
   * morphed too: the other states fade with their outlines, and the chosen
   * state's units fade in over its own fill (or out, on the way back) so
   * that neither end of the move is a cut. */
  function morphItems(keep, fadeIn) {
    const T = theme();
    const items = [];
    // A state drawn by unit at national zoom morphs as President does: its
    // units stay, the outlines fade. Only a state drawn as one fill fades
    // its units in over that fill.
    const atState = mode().statewide && !unitRace(keep);
    for (const f of geo.nation) {
      items.push({ f, fill: T.basefill, a0: 1, a1: 1 });
    }
    if (atState) {
      for (const f of stateFeatures) {
        const mine = f.properties.id === keep;
        const fill = stateFill(f);
        // A canvas pattern is drawn in screen space by the morph; fine for a
        // flat fill, so a hatched state morphs as its base grey.
        items.push({ f, fill: typeof fill === "string" ? fill : T.nodata,
                     a0: mine ? 1 : (fadeIn ? 0 : 1), a1: mine ? 1 : (fadeIn ? 1 : 0) });
      }
    }
    for (const f of unitsIn(keep)) {
      const fill = fillFor(f);
      items.push({ f, fill: typeof fill === "string" ? fill : T.nodata,
                   a0: atState && !fadeIn ? 0 : 1, a1: atState && fadeIn ? 0 : 1 });
    }
    for (const f of stateFeatures) {
      const mine = f.properties.id === keep;
      items.push({ f, stroke: mine ? T.ink : T.baseline, lw: mine ? 1.4 : 0.7,
                   a0: mine ? 1 : (fadeIn ? 0 : 1),
                   a1: mine ? 1 : (fadeIn ? 1 : 0) });
    }
    return items;
  }

  /* Which race a state opens on when the national mode does not name one.
   * The newest cycle that has any votes in it, and otherwise the newest cycle
   * at all. Before polls close that is 2024, because the staged 2026 files
   * are all zeros and open as a grey state -- which is what Virginia, Ohio,
   * Nebraska and South Dakota did until this. Once the first county reports
   * on November 3, the same rule picks 2026 without anyone touching it. */
  function defaultRace(races) {
    if (!races.length) return null;
    const votes = (r) => {
      const d = store.results(r.race_id);
      if (!d || !d.statewide) return 0;
      return Object.values(d.statewide.votes || {}).reduce((a, b) => a + b, 0);
    };
    const byCycle = [...races].sort((a, b) => b.race_id.localeCompare(a.race_id));
    const live = byCycle.find((r) => votes(r) > 0);
    return (live || byCycle[0]).race_id;
  }

  /* The state's race follows the national choice when the state has it: a
   * click on Ohio from the Senate 2026 map opens Ohio's Senate race, staged
   * zeros and all, because that is the question being asked. The House mode
   * opens on districts from its baseline. Anything else falls back to the
   * newest statewide race with votes -- never a House race: "2026-house-ca-52"
   * sorts above "2026-gov-ca", and a click on California from the Senate map
   * should not open one district. With no statewide race the state draws
   * the baseline; House 2026 is a national mode of its own. */
  function raceFor(st) {
    const m = mode();
    const races = store.racesIn(st).filter((r) => store.hasResults(r.race_id));
    if (m.office === "house") return null;
    const own = store.racesFor(st, m.office, m.cycle).filter((r) => store.hasResults(r.race_id));
    if (own.length) return (own.find((r) => !r.special) || own[0]).race_id;
    if (LEGISLATURE.has(m.office)) {
      const p = primaryRace(st, m);
      if (p) return p.race_id;
    }
    // A presidential mode with no race file for the state draws the
    // baseline, which is the same election at county level.
    if (m.office === "president" && store.baseline(m.baseline)) return null;
    // A statewide office the state does not have (Pennsylvania from the
    // U.S. Senate tab): no race, and the state is drawn blank (blankState).
    if (m.statewide) return null;
    return defaultRace(races.filter((r) => r.office !== "house" && !LEGISLATURE.has(r.office)));
  }

  /* Pennsylvania from the U.S. Senate 2026 tab, by a click or a link: the tab
   * means its office, so a state with no race for it is drawn blank, every
   * county in the no-race gray, rather than another of its races (the user,
   * November 30: "It should show just a grayed map"). A statewide office
   * only: the presidency draws its baseline, the House its districts, and a
   * legislature its own fallback (primaryRace). Not when a reader picked
   * the baseline from the Race menu (raceAuto). A race listed but with no
   * file yet is blank until the file lands, then racePick takes it. */
  function blankState() {
    const m = mode();
    return !!focus && !raceId && raceAuto && m.statewide && m.office !== "president" &&
      m.office !== "house" && !LEGISLATURE.has(m.office);
  }

  /* raceFor asked again, for a race file that has come in since: on a
   * reload the state is asked for before its race file is in, and the file
   * lands during the morph, so #nc/senate opened on the 2024 baseline. The
   * new pick is taken while nobody has chosen a race, when there was none
   * or when it is the mode's own (Senate 2026 on the Senate 2026 map). */
  function racePick(cur) {
    if (!raceAuto || !focus) return cur;
    const next = raceFor(focus);
    const m = mode();
    const own = (id) => store.racesFor(focus, m.office, m.cycle).some((r) => r.race_id === id);
    return next && next !== cur && (!cur || (own(next) && !own(cur))) ? next : cur;
  }

  /* The morph into a state ends on that state's race, at that race's tier
   * (towns, for Connecticut's governor), so its items are built as if the
   * drill-in had already happened. Built from the national state, the
   * counties would sweep in wearing the presidential baseline and then
   * crossfade to the race -- a color change the eye reads as data moving. */
  function as(st, rid, fn) {
    const was = [focus, raceId];
    focus = st; raceId = rid;
    try { return fn(); } finally { [focus, raceId] = was; }
  }

  /* The destination projection is fitted when a transition starts. If the
   * stage changes size during the morph -- the back button appearing rewraps
   * the rail -- the view's resize refits the projection it then holds, which
   * is the old one, and nothing refits the new one after. So it is refitted
   * here, at settle, to the box the stage has now. */
  function refit() {
    const feats = focus ? countiesByState.get(focus) : nationalFrame();
    if (feats && feats.length) fitClear(view.projection, feats);
  }

  /* The fit, clear of what sits over the map's bottom corners -- the legend
   * or the rating bar (left), the control strip (right) -- the user's ask:
   * a state fitted edge to edge had its southwest under the legend and
   * Philadelphia under the strip. Fitted to the whole box first; if that
   * puts land under an overlay, the box is shortened from the bottom and
   * narrowed from either side, a few steps of each, and the biggest fit with
   * no land under an overlay wins (the least covered if none is clear).
   * A fit only scales and shifts the projection, so each try is worked from
   * the first fit's projected points rather than refitted. The boxes are the
   * last frame's; the overlay refits once they settle (see fitWatch). */
  let legendBox = null;               // the canvas legend's box in the last frame, pane px
  let fitSig = null;                  // the pane size and boxes the last fit kept clear of
  const fitSamples = new WeakMap();   // feature list -> up to 4,000 of its vertices
  function overlayBoxes() {
    const out = legendBox ? [legendBox] : [];
    for (const el of stripInPane ? [ratingBar, stripBox] : [ratingBar]) {
      if (!el.hidden && el.offsetWidth) out.push({ x: el.offsetLeft, y: el.offsetTop, w: el.offsetWidth, h: el.offsetHeight });
    }
    return out.map((b) => ({ x0: b.x - 6, y0: b.y - 6, x1: b.x + b.w + 6, y1: b.y + b.h + 6 }));
  }
  function boxesSig() {
    return [pane.clientWidth, pane.clientHeight, Math.round(topInset()),
            ...overlayBoxes().map((b) => [b.x0, b.y0, b.x1, b.y1].map(Math.round).join(","))].join("|");
  }
  /* What a fit measures: the vertices themselves, not the polygons.
   * Fitting to the polygons sent every vertex through d3's resampling and
   * polygon clipping, which buffers each ring, two or three times per drill
   * (the morph's target, the settle, the overlays): about half a gigabyte
   * allocated each time a viewer left a state, enough for Safari to reload
   * the page. A MultiPoint of up to 20,000 of the vertices, plus each
   * shape's own extremes so the edges land where they did, projects without
   * clipping, and is made once per feature list. */
  const fitProxies = new WeakMap();
  function fitProxy(feats) {
    let hit = fitProxies.get(feats);
    if (hit) return hit;
    const pts = [];
    let n = 0;
    const count = (c) => (typeof c[0] === "number" ? n++ : c.forEach(count));
    for (const f of feats) if (f.geometry) count(f.geometry.coordinates);
    const step = Math.max(1, Math.ceil(n / 20000));
    let i = 0;
    for (const f of feats) {
      if (!f.geometry) continue;
      let w = null, e = null, so = null, no = null;
      const walk = (c) => {
        if (typeof c[0] !== "number") { c.forEach(walk); return; }
        if (i++ % step === 0) pts.push(c);
        if (!w || c[0] < w[0]) w = c;
        if (!e || c[0] > e[0]) e = c;
        if (!so || c[1] < so[1]) so = c;
        if (!no || c[1] > no[1]) no = c;
      };
      walk(f.geometry.coordinates);
      if (w) pts.push(w, e, so, no);
    }
    hit = { type: "MultiPoint", coordinates: pts };
    fitProxies.set(feats, hit);
    return hit;
  }

  function samplesOf(feats) {
    if (fitSamples.has(feats)) return fitSamples.get(feats);
    const all = [];
    const walk = (c) => (typeof c[0] === "number" ? all.push(c) : c.forEach(walk));
    for (const f of feats) if (f.geometry) walk(f.geometry.coordinates);
    const step = Math.max(1, Math.ceil(all.length / 4000));
    const out = all.filter((_, i) => i % step === 0);
    fitSamples.set(feats, out);
    return out;
  }
  /** How far down the menus across the map's top reach (Shapes, Races,
   *  Map options), so the fit starts under them. */
  function topInset() {
    let y = 0;
    for (const el of [corner, calledBtn, optsBtn]) {
      if (el.hidden || !el.offsetHeight || el.parentNode !== pane) continue;
      y = Math.max(y, el.offsetTop + el.offsetHeight + 4);
    }
    return y;
  }
  /* On a phone the map is width-bound: fitted, it sits right under the
   * menus, as the redrawn-districts explorer's does under its controls,
   * and the room left over falls between it and the legend. */
  function fitClear(proj, feats) {
    fitClearAt(proj, feats);
    if (!narrow()) return proj;
    const top = Math.max(view.extentBox()[0][1], topInset());
    const by0 = d3.geoPath(proj).bounds(fitProxy(feats))[0][1];
    if (by0 > top + 1) {
      const [tx, ty] = proj.translate();
      proj.translate([tx, ty - (by0 - top)]);
    }
    return proj;
  }
  function fitClearAt(proj, feats) {
    const E0 = view.extentBox();
    const E = [[E0[0][0], Math.max(E0[0][1], topInset())], E0[1]];
    const proxy = fitProxy(feats);
    proj.fitExtent(E, proxy);
    fitSig = boxesSig();
    const boxes = overlayBoxes();
    if (!boxes.length) return proj;
    const [[bx0, by0], [bx1, by1]] = d3.geoPath(proj).bounds(proxy);
    if (!(bx1 > bx0 && by1 > by0)) return proj;
    const [[ex0, ey0], [ex1, ey1]] = E;
    // The same search for the same shapes, box and overlays gives the same
    // answer: a drill out ran it three times over (the morph's target, the
    // settle, the overlays settling).
    const memoKey = `${proj.scale().toFixed(4)},${proj.translate().map((v) => v.toFixed(3)).join(",")}|${E.flat().join(",")}|${boxes.map((b) => [b.x0, b.y0, b.x1, b.y1].map(Math.round).join(",")).join("|")}`;
    let memo = fitSearchMemo.get(feats);
    if (!memo) fitSearchMemo.set(feats, memo = new Map());
    let best = memo.get(memoKey);
    if (best === undefined) {
      // A flat array and indexed loops: destructuring each point allocated an
      // iterator per vertex per try (most of a fit's garbage).
      const raw = samplesOf(feats);
      const P = new Float64Array(raw.length * 2);
      let np = 0;
      for (let q = 0; q < raw.length; q++) {
        const xy = proj(raw[q]);
        if (xy) { P[2 * np] = xy[0]; P[2 * np + 1] = xy[1]; np++; }
      }
      const B = boxes.map((b) => [b.x0, b.y0, b.x1, b.y1]);
      const midX = (ex0 + ex1) / 2;
      const raise = Math.max(0, ...boxes.map((b) => ey1 - b.y0));
      const left = Math.max(0, ...boxes.filter((b) => b.x0 < midX).map((b) => b.x1 - ex0));
      const right = Math.max(0, ...boxes.filter((b) => b.x1 > midX).map((b) => ex1 - b.x0));
      const cbx = (bx0 + bx1) / 2, cby = (by0 + by1) / 2;
      best = null;
      for (let i = 0; i <= 8; i++) {
        for (let j = 0; j <= 4; j++) {
          for (let m = 0; m <= 4; m++) {
            const x0 = ex0 + left * j / 4, x1 = ex1 - right * m / 4, y1 = ey1 - raise * i / 8;
            if (x1 - x0 < 50 || y1 - ey0 < 50) continue;
            const sc = Math.min((x1 - x0) / (bx1 - bx0), (y1 - ey0) / (by1 - by0));
            // No better than the best already: not worth counting.
            if (best && best.hits === 0 && sc <= best.sc + 1e-9) continue;
            const cx = (x0 + x1) / 2, cy = (ey0 + y1) / 2;
            let hits = 0;
            const cap = best ? best.hits : Infinity;
            for (let q = 0; q < np && hits <= cap; q++) {
              const x = sc * (P[2 * q] - cbx) + cx, y = sc * (P[2 * q + 1] - cby) + cy;
              for (let r = 0; r < B.length; r++) {
                const b = B[r];
                if (x > b[0] && x < b[2] && y > b[1] && y < b[3]) { hits += 1; break; }
              }
            }
            if (!best || hits < best.hits || (hits === best.hits && sc > best.sc + 1e-9)) best = { hits, sc, cx, cy, cbx, cby };
          }
        }
      }
      memo.set(memoKey, best);
      if (memo.size > 24) memo.delete(memo.keys().next().value);
    }
    if (!best || best.sc === 1 && best.cx === (ex0 + ex1) / 2 && best.cy === (ey0 + ey1) / 2) return proj;
    const k0 = proj.scale(), [tx, ty] = proj.translate();
    proj.scale(k0 * best.sc);
    proj.translate([best.sc * (tx - best.cbx) + best.cx, best.sc * (ty - best.cby) + best.cy]);
    return proj;
  }
  const fitSearchMemo = new WeakMap();   // feature list -> overlay-clear search results

  /* After a frame: if the overlays or the pane changed since the last fit
   * (the bar appeared, the strip came or went, a resize the view fitted on
   * its own), refit -- but only while the map sits at its fit, never under
   * a zoom or pan someone made, and not mid-morph or under the bins. */
  let fitQueued = false;
  function fitWatch(transform) {
    if (fitQueued || morphing() || bins.on || !geo) return;
    if (transform.k !== 1 || transform.x !== 0 || transform.y !== 0) return;
    if (boxesSig() === fitSig) return;
    fitQueued = true;
    requestAnimationFrame(() => {
      fitQueued = false;
      const t = view.transform;
      if (morphing() || t.k !== 1 || t.x !== 0 || t.y !== 0 || boxesSig() === fitSig) return;
      refit();
      view.render();
    });
  }

  /* An at-large state on a House map is its one district: going in lands
   * on it pinned, pieces and all, and the way out is to the nation (the
   * user, November 10: "at large states should automatically show the
   * district after clicking the state"). Its id, or null. */
  function atLargeCd(st) {
    if (!st || !districtMode() || redrawn.has(st)) return null;
    const cds = cdsByState.get(st) || [];
    return cds.length === 1 ? cds[0].properties.id : null;
  }

  function focusState(st) {
    binsReset();
    // The frame is fitted to the state's counties, which bound the same
    // ground as its towns and its districts.
    const feats = countiesByState.get(st);
    if (!feats || !feats.length) return;
    const next = raceFor(st);
    const projB = fitClear(stateProjection(st, feats), feats);
    startMorph();
    view.transitionTo({
      projection: projB,
      transform: d3.zoomIdentity,
      // The cartogram's national cells are layout pixels, not ground, so
      // there is nothing to morph between: it crossfades.
      // Nor between the phone's two halves and a state: it crossfades too.
      items: cartoNational() || splitNational() ? [] : as(st, next, () => morphItems(st, false)),
      apply: () => {
        focus = st;
        hovered = null;
        pinned = null; pinnedAt = null; zoomedCd = null; zoomedUnit = null;
        zoomedAway = false;
        pressed = null;
        // Nothing else changes the variable: a reader who was looking at
        // swing stays on swing.
        raceId = next; raceAuto = true;
        raceId = racePick(raceId);
        refit();
        autoBaseline();
        wantDetail();
        syncButtons();
        view.setLayers(layers());
        showReadout(null);
        if (onState) onState(api.status());
        settled();
        // A link's district asked for before the map got here (#nc-05 on a
        // fresh load): pinned once the drill's crossfade is done.
        const want = pendingPin || atLargeCd(st);
        pendingPin = null;
        if (want && want.startsWith(`${st}-`)) setTimeout(() => { if (focus === st && !zoomedCd) api.pinDistrict(want); }, 250);
      },
    });
    // Same geography in both panels, always: the right one follows.
    if (split) split.focusState(st);
  }

  function unfocus() {
    binsReset();
    const from = focus;
    if (!from) return;
    // The view's first projection, refitted, rather than a new one: the view
    // caches every county's projected path against its projection, and the
    // same projection at the same fit finds all 3,144 still valid, where a
    // new one would rebuild them in the first frame after the morph.
    const toCarto = as(null, null, cartoNational);
    const toHalves = !toCarto && narrow() && stateFeatures.length > 0;
    const projB = toCarto ? fitClear(cartoProj, carto.states)
      : toHalves ? fitClear(halvesProj(), stateFeatures) : fitClear(nationalProj, geo.nation);
    startMorph();
    view.transitionTo({
      projection: projB,
      transform: d3.zoomIdentity,
      items: toCarto || toHalves ? [] : morphItems(from, true),
      apply: () => {
        focus = null;
        raceId = null; raceAuto = true;
        hovered = null;
        pinned = null; pinnedAt = null; zoomedCd = null; zoomedUnit = null;
        zoomedAway = false;
        pressed = null;
        refit();
        autoBaseline();
        syncButtons();
        view.setLayers(layers());
        showReadout(null);
        if (onState) onState(api.status());
        settled();
      },
    });
    if (split) split.unfocus();
  }

  /* ------------------------------------------------------------ labelling */

  /** What this panel shows, in a few words: its race, then its variable. */
  function paneTitle() {
    const v = VARIABLES.find((x) => x.key === variable) || VARIABLES[0];
    const what = districtMode() ? `${mode().label}${focus ? ` · ${focus}` : ""}`
      : focus ? raceLabel(subject()) : mode().label;
    return `${what} · ${v.label}`;
  }

  function drawTitle(ctx, dpr) {
    const T = theme();
    const text = paneTitle();
    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const k = theme().scale || 1;
    ctx.font = FONT(700, 14);
    ctx.textBaseline = "top";
    const w = ctx.measureText(text).width;
    ctx.globalAlpha = 0.9;
    ctx.fillStyle = T.paper;
    ctx.fillRect(8 * k, 8 * k, w + 12 * k, 24 * k);
    ctx.globalAlpha = 1;
    ctx.fillStyle = T.ink;
    ctx.fillText(text, 14 * k, 13 * k);
    ctx.restore();
  }

  /* The legend is drawn on the canvas, not in the page: it belongs to the
   * picture, and a screenshot or a split panel has to carry its own key. */
  /* Whether any shape on screen has someone other than a Democrat or a
   * Republican ahead, so the legend keys the independent ramp only when it
   * is drawn. The legend redraws every frame; the answer changes only with
   * what is drawn, so it is cached on the data layer's feature list and the
   * results it was read from. */
  let indMemo = { key: null, feats: null, shown: false };
  /** The parties with a same-party race among the shapes drawn, D first. */
  let sameMemo = { key: null, feats: null, shown: [] };
  function samePartiesShown() {
    const L = view.getLayers().find((x) => x.id === "data");
    const feats = (L && L.features) || [];
    const key = `${subject()}|${variable}|${store.results(raceId || "") ? store.results(raceId).updated : ""}|${feats.length}`;
    if (sameMemo.feats === feats && sameMemo.key === key) return sameMemo.shown;
    const atState = stateLevel();
    const found = new Set();
    for (const f of feats) {
      if (f.properties.tier === "state" && !atState) continue;
      const t = topOf(cellFor(f, atState));
      if (t && t.same) found.add(t.same);
    }
    sameMemo = { key, feats, shown: ["dem", "rep"].filter((p) => found.has(p)) };
    return sameMemo.shown;
  }

  function independentShown() {
    if (variable !== "margin" && variable !== "lead") return false;
    const L = view.getLayers().find((x) => x.id === "data");
    const feats = (L && L.features) || [];
    const d = raceId ? store.results(raceId) : null;
    const key = `${subject()}|${variable}|${d ? d.updated : ""}`;
    if (indMemo.feats === feats && indMemo.key === key) return indMemo.shown;
    const atState = stateLevel();
    const shown = feats.some((f) => f.properties.tier !== "state" || atState
      ? leadSide(cellFor(f, atState)) === "ind" : false);
    indMemo = { key, feats, shown };
    return shown;
  }

  function legendSpec() {
    const T = theme();
    const v = VARIABLES.find((x) => x.key === variable) || VARIABLES[0];
    const note = variableNote(variable);
    const presHouse = presCdHere();
    const presLeg = legPresHere() && legRaceNow().state;
    const title = note ? `${v.label}: ${note.toLowerCase()}` : v.label +
      (variable === "swing" || variable === "turnout"
        ? ` vs ${presLeg ? presVsLabel(presLeg) : presHouse ? "2024 president" : store.baselineLabel(baselineKey)}` : "");
    if (variable === "rating" || variable === "vsrating") return ratingLegend(note);
    let stops, ends;
    // A national Senate map is drawn by county, so its lead scale is the
    // county one -- unless no state has units to draw.
    const atState = stateLevel() && !natRaceOf.size;
    switch (variable) {
      case "swing": stops = (t) => diverge((t * 2 - 1) * SWING_CLAMP, SWING_CLAMP);
        ends = [`R+${SWING_CLAMP}`, "0", `D+${SWING_CLAMP}`]; break;
      case "lead": stops = (t) => T.election(t);
        ends = [`R +${d3.format("~s")(atState ? LEAD_CLAMP_STATE : LEAD_CLAMP_UNIT)}`, "0",
                `D +${d3.format("~s")(atState ? LEAD_CLAMP_STATE : LEAD_CLAMP_UNIT)}`]; break;
      case "reporting": stops = (t) => sequential(t, seqHue("reporting"));
        ends = ["0%", "50%", "100%"]; break;
      case "turnout": stops = (t) => sequential(t, seqHue("turnout"));
        ends = ["0%", "60%", `${TURNOUT_CLAMP * 100}%+`]; break;
      default: stops = (t) => diverge((t * 2 - 1) * MARGIN_CLAMP, MARGIN_CLAMP);
        ends = [`R+${MARGIN_CLAMP}`, "0", `D+${MARGIN_CLAMP}`];
    }
    const keys = [];
    // Without a seat list for the cycle, a blank state may be a race that
    // was never harvested, and the key says so rather than claim "no race".
    if (stateLevel()) keys.push([seatListFor(mode()) ? "No race" : "None on file", T.basefill]);
    keys.push(["Awaiting votes", "hatch"]);
    // Before votes the shapes carry the compare-to election (compareCell).
    const live = FIXED_MODES.find((m) => m.districts).cycle;
    // Only while some shape is in that state: a count that is all in has none.
    if (variable === "swing" && (store.baseline(baselineKey) || store.race(baselineKey)) &&
        (raceId ? raceId.slice(0, 4) : mode().cycle) === live &&
        legendData().some((f) => beforeVotes(cellFor(f)))) {
      keys.push([`No votes yet: ${store.baselineLabel(baselineKey)} margin shown`, "text"]);
    }
    if (presHouse && variable === "swing") {
      // Two short lines, so a phone's legend does not run off its edge.
      keys.push(["House margin − Harris–Trump margin", "text"],
                ["2024 by district: Dave's Redistricting App", "text"]);
    }
    const lr = focus && raceOf(raceId);
    if (lr && LEGISLATURE.has(lr.office)) {
      const d = store.results(raceId);
      const up = d ? (d.units || []).length : lr.up ? lr.up.size : Infinity;
      if (!d) keys.push(["Feed waiting", "dots"]);
      if ((TIER_MAPS()[tierOf(focus)].get(focus) || []).length > up) keys.push(["Not up this year", T.basefill]);
    }
    if (districtMode()) {
      const K = districtKinds();
      if (K.waiting) keys.push(["Feed waiting", "dots"]);
      if (K.certOnly) keys.push(["Override only", T.nodata]);
      if (K.noLive) keys.push(["No live feed", lightGrey()]);
      if (K.partial) keys.push(["Partial count", "partial"]);
      if (focus ? redrawn.has(focus) && !newLines(focus) : [...redrawn].some((st) => !newLines(st))) {
        keys.push(["New 2026 lines", "redrawn"]);
      }
    }
    if (stateLevel()) {
      const kinds = new Set(stateFeatures.map((f) => {
        const c = stateCell(f.properties.id);
        return c.waiting ? "waiting" : c.certOnly ? "certOnly" : c.noLive ? "noLive" : c.noFeed ? "noFeed" : null;
      }));
      if (kinds.has("waiting")) keys.push(["Feed waiting", "dots"]);
      if (kinds.has("certOnly")) keys.push(["Override only", T.nodata]);
      if (kinds.has("noLive")) keys.push(["No live feed", lightGrey()]);
      if (kinds.has("noFeed")) keys.push(["No feed", T.nodata]);
    }
    // A stepped theme keys the classes themselves, each break labeled.
    const breaks = breaksFor(variable, atState);
    const fmt = variable === "lead" ? d3.format("~s") : String;
    const P = !note && breaks ? partisanClasses(breaks.length + 1) : null;
    if (!note && independentShown()) {
      keys.push(["Independent ahead", P ? P.ind[Math.floor(P.ind.length / 2)] : T.ind]);
    }
    // A same-party race on screen: which color is which candidate.
    if (!note && (variable === "margin" || variable === "lead")) {
      for (const party of samePartiesShown()) {
        const L = PARTY_LETTER[party];
        const mid = (a) => a[Math.floor(a.length / 2)];
        keys.push([`${L} vs. ${L}: race leader`, P ? mid(P[party]) : T[party]],
                  [`${L} vs. ${L}: runner-up`, P ? mid(P[`alt-${party}`]) : altColor(party)]);
      }
    }
    if (variable === "swing" && !note) {
      const kinds = new Set(legendData().map((f) => oneSided(cellFor(f))).filter(Boolean));
      if (kinds.size) keys.push([[...kinds].every((x) => x === "uncontested") ? "Uncontested — no swing"
        : "Uncontested or no D-vs-R race — no swing", "uncont"]);
    }
    keys.push(["No data", T.nodata]);
    // Called races solid, the rest muted (callOf): on tonight's maps of
    // whole races -- states, House districts, legislature districts.
    const tonight = (raceId ? raceId.slice(0, 4) : mode().cycle) === live;
    if ((variable === "margin" || variable === "lead") && tonight && seatsSrc() &&
        (stateLevel() || districtMode() || (lr && LEGISLATURE.has(lr.office)))) {
      if (raceFilterNow() === "all") {
        // Swatches, not words: the muted color is the map's own (muteColor),
        // so the key shows what a not-yet-called race looks like on this palette.
        const full = colorFor(15, "margin", atState, "dem");
        if (typeof full === "string") keys.push(["Called", full], ["Not yet called", pendingColor(full)]);
        else keys.push(["Full color: called · muted: not yet called", "text"]);
      } else keys.push([raceFilterNow() === "called" ? "Called races only" : "Called flips only", "text"]);
      if (flipShapes(legendData()).some((f) => flipOf(cellFor(f)))) {
        keys.push(["Flip (called)", "flip"]);
      }
    }
    if (cartoOn()) keys.push(["Cartogram: every district the same size", "text"]);
    // Alaska's pieces are its state house districts, AP's units there.
    if (piecesShown) keys.push([focus === "AK" ? "Split by state house district: AP's count for each"
      : "Districts split by county: AP's count for each piece", "text"]);
    keys.push(...pctLegendKeys());
    if (circlesOn() && circleMax) keys.push([pctShown
      ? `Circle area: vote lead (full size ${d3.format(",")(Math.round(circleMax))}${circleCapped ? "; larger capped" : ""})`
      : `Circle area: vote lead (largest ${d3.format(",")(circleMax)})`, "text"]);
    const classes = P
      ? { colors: [...P.rep].reverse().concat([P.tie], P.dem), labels: breaks.map(fmt) } : null;
    if (!note && arrowsOn()) {
      // The arrows carry the swing; the shapes under them are plain.
      return { title: `${title} · arrows`, stops: null, classes: null, ends: null,
               keys: [["10 pts toward D", "arrow-dem"], ["10 pts toward R", "arrow-rep"],
                      [`Capped at ${SWING_ARROW_CAP} pts`, "text"], ...keys] };
    }
    return { title, stops: note ? null : stops, classes, ends, keys };
  }

  /* Rating and vs. Rating are categories, keyed swatch by swatch. */
  function ratingLegend(note) {
    const T = theme();
    const leg = raceId ? LEGISLATURE.has((raceOf(raceId) || {}).office) : LEGISLATURE.has(mode().office);
    const src = leg ? "StateNavigate" : "Cook";
    const v = VARIABLES.find((x) => x.key === variable);
    const title = note ? `${v.label}: ${note.toLowerCase()}` : `${v.label} · ${src}`;
    const keys = [];
    if (note) {
      keys.push(["No data", T.nodata]);
    } else if (variable === "rating" && chiclets()) {
      keys.push(["Lean D", ratingShade("dem", 0)], ["Toss-up", tossupColor()], ["Lean R", ratingShade("rep", 0)],
                ["Chiclets: Lean and Toss-up races only", "text"]);
    } else if (variable === "rating") {
      for (const [lab, side, lv] of [["Solid D", "dem", 2], ["Likely D", "dem", 1], ["Lean D", "dem", 0]]) keys.push([lab, ratingShade(side, lv)]);
      keys.push(["Toss-up", tossupColor()]);
      for (const [lab, side, lv] of [["Lean R", "rep", 0], ["Likely R", "rep", 1], ["Solid R", "rep", 2]]) keys.push([lab, ratingShade(side, lv)]);
      keys.push(["Not rated", T.nodata]);
    } else {
      keys.push(["D upset", ratingShade("dem", 2)], ["R upset", ratingShade("rep", 2)],
                ...(leg ? [] : [["Other upset", ratingShade("ind", 2)]]),
                ["Toss-up, D ahead", ratingShade("dem", 1)], ["Toss-up, R ahead", ratingShade("rep", 1)],
                ["As rated, D", ratingShade("dem", 0)], ["As rated, R", ratingShade("rep", 0)],
                ...(chiclets() ? [["Chiclets: Lean and Toss-up races, and upsets", "text"]]
                  : [["Awaiting votes", "hatch"], ["Feed waiting", "dots"], ["No data", T.nodata]]));
    }
    if (stateLevel() && !chiclets()) keys.unshift([seatListFor(mode()) ? "No race" : "None on file", T.basefill]);
    return { title, stops: null, classes: null, ends: null, keys };
  }

  function drawLegend(ctx, dpr, W, H) {
    const T = theme();
    const L = legendSpec();
    const k = theme().scale || 1;
    const w = 188 * k, barH = 8 * k, x = 12 * k, sw = 10 * k;
    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.font = FONT(600, 11);
    // How many rows the keys wrap to, the same rule as the drawing below,
    // so the backing box is sized before anything is drawn on it.
    const cw = 26 * k;   // one class swatch, wide enough for a "100k" under it
    // The tie swatch is a sliver: it is a color for one exact value, not a band.
    const tw = 8 * k;
    let rows = 1, rx = x, widest = L.classes ? Math.max(w, (L.classes.colors.length - 1) * cw + tw) : w;
    for (const [label, fill] of L.keys) {
      const kw = (fill === "text" ? 0 : sw + 4 * k) + ctx.measureText(label).width + 10 * k;
      if (rx > x && rx + kw > x + w * 1.6) { rows += 1; rx = x; }
      rx += kw;
      widest = Math.max(widest, rx - x);
    }
    const h = (20 + (L.stops ? 26 : 0) + 16 * rows) * k;
    // On a phone, above the full-width control bar.
    const y = (narrow() && stripOver() ? stripBox.offsetTop - 8 : H - 10 * k) - h;
    ctx.globalAlpha = 0.9;
    ctx.fillStyle = T.paper;
    ctx.fillRect(x - 6 * k, y - 4 * k, widest + 12 * k, h + 4 * k);
    legendBox = { x: x - 6 * k, y: y - 4 * k, w: widest + 12 * k, h: h + 4 * k };
    ctx.globalAlpha = 1;
    ctx.textBaseline = "top";
    ctx.fillStyle = T.ink;
    ctx.fillText(L.title.length > 34 ? L.title.slice(0, 33) + "…" : L.title, x, y);
    let cy = y + 18 * k;
    if (L.classes) {
      const { colors, labels } = L.classes;
      const n = labels.length;            // breaks a side; n + 1 classes a side
      const left = (i) => x + i * cw + (i > n + 1 ? tw - cw : 0);
      const width = (i) => i === n + 1 ? tw : cw;
      colors.forEach((c, i) => {
        ctx.fillStyle = c;
        ctx.fillRect(left(i), cy, width(i) + 0.5, barH);
      });
      const end = left(colors.length - 1) + cw;
      // White on a light paper needs an edge to be seen as a swatch.
      ctx.strokeStyle = T.baseedge;
      ctx.lineWidth = 1;
      ctx.strokeRect(x + 0.5, cy + 0.5, end - x - 1, barH - 1);
      ctx.font = FONT(600, 10);
      ctx.fillStyle = T.inkSoft;
      ctx.textAlign = "center";
      // Each break sits on the edge between two swatches, strongest outside;
      // the tie sliver in the middle is labeled 0.
      labels.forEach((t, i) => {
        ctx.fillText(t, left(n - i), cy + barH + 3 * k);
        ctx.fillText(t, left(n + 2 + i) + cw, cy + barH + 3 * k);
      });
      ctx.fillText("0", left(n + 1) + tw / 2, cy + barH + 3 * k);
      ctx.textAlign = "left";
      ctx.fillText("R", x, cy + barH + 3 * k);
      ctx.textAlign = "right";
      ctx.fillText("D", end, cy + barH + 3 * k);
      ctx.textAlign = "left";
      ctx.font = FONT(600, 11);
      cy += barH + 18 * k;
    } else if (L.stops) {
      const n = 48;
      for (let i = 0; i < n; i++) {
        ctx.fillStyle = L.stops(i / (n - 1));
        ctx.fillRect(x + (i * w) / n, cy, w / n + 0.5, barH);
      }
      ctx.fillStyle = T.inkSoft;
      ctx.textAlign = "left";
      ctx.fillText(L.ends[0], x, cy + barH + 3 * k);
      ctx.textAlign = "center";
      ctx.fillText(L.ends[1], x + w / 2, cy + barH + 3 * k);
      ctx.textAlign = "right";
      ctx.fillText(L.ends[2], x + w, cy + barH + 3 * k);
      ctx.textAlign = "left";
      cy += barH + 18 * k;
    }
    let kx = x;
    for (const [label, fill] of L.keys) {
      // Keys wrap to a second row rather than running off under the readout.
      const aw = fill === "arrow-dem" || fill === "arrow-rep" ? arrowLen(10) * Math.SQRT1_2 + 4 * k : 0;
      const kw = (fill === "text" ? 0 : aw || sw + 4 * k) + ctx.measureText(label).width + 10 * k;
      if (kx > x && kx + kw > x + w * 1.6) { kx = x; cy += 16 * k; }
      if (aw) {                              // a sample swing arrow, 10 points long
        const dem = fill === "arrow-dem";
        const ax = dem ? kx + 1 * k : kx + aw - 4 * k;
        arrow(ctx, ax, cy + sw + 1, arrowLen(10), dem ? "dem" : "rep", dem ? T.dem : T.rep, k);
        ctx.fillStyle = T.inkSoft;
        ctx.fillText(label, kx + aw, cy);
        kx += kw;
        continue;
      }
      if (fill === "text") {                 // a credit line, no swatch
        ctx.fillStyle = T.inkSoft;
        ctx.fillText(label, kx, cy);
        kx += kw;
        continue;
      }
      if (fill === "flip") {                 // stripes over a party-neutral grey
        ctx.fillStyle = T.inkSoft;
        ctx.fillRect(kx, cy + 1, sw, sw);
        const hp = flipHash();
        if (hp.setTransform) hp.setTransform(new DOMMatrix());
        ctx.fillStyle = hp;
        ctx.fillRect(kx, cy + 1, sw, sw);
        ctx.fillStyle = T.inkSoft;
        ctx.fillText(label, kx + sw + 4 * k, cy);
        kx += sw + 4 * k + ctx.measureText(label).width + 10 * k;
        continue;
      }
      const pat = fill === "hatch" ? hatchFill() : fill === "dots" ? dotFill() : fill === "uncont" ? uncontFill()
        : fill === "redrawn" ? redrawnFill() : fill === "partial" ? partialFill(T.inkSoft) : null;
      ctx.fillStyle = pat || fill;
      if (pat && pat.setTransform) pat.setTransform(new DOMMatrix());
      ctx.fillRect(kx, cy + 1, sw, sw);
      ctx.strokeStyle = T.baseedge;
      ctx.lineWidth = 1;
      ctx.strokeRect(kx + 0.5, cy + 1.5, sw - 1, sw - 1);
      ctx.fillStyle = T.inkSoft;
      ctx.fillText(label, kx + sw + 4 * k, cy);
      kx += sw + 4 * k + ctx.measureText(label).width + 10 * k;
    }
    ctx.restore();
  }

  /* ---------------------------------------------------------------- bins */

  /* Seats in bins: every seat of a chamber leaves its place on the map,
   * shrinks to one equal square and flies into one of three stacks --
   * Democrat, Toss-up (or not yet leading), Republican -- with a count
   * under each and the majority marked, so who holds the chamber reads at
   * a glance. The user's ask, for the U.S. House and Senate and
   * Pennsylvania's two chambers. Squares keep the color their place has on
   * the map; seats not on the ballot (65 senators, Pennsylvania's odd
   * Senate districts) sit at the bottom of their party's stack, muted, with
   * the closest races at the top (seatRank, resultBin).
   *
   * A 2026 chamber is counted by data/seats.js, the boards' own count
   * (a call, else the leader, else nothing), so the bins and the Boards and
   * Battle tabs agree; under Rating and vs. Rating it is the rating. A past
   * chamber is counted from its results on the map. */
  const bins = { on: false, items: [], spec: null, t0: 0, dur: 0, out: false, move: false, raf: 0,
                 hover: null, layout: null, mode: "bins" };
  const BIN_ORDER = ["dem", "mid", "rep"];

  function seatsSrc() {
    return seatsIn || (typeof window !== "undefined" && window.wall && window.wall.seats) || null;
  }
  const ratingVar = () => variable === "rating" || variable === "vsrating";

  /** What the bins would show here, or null: { key, title, chamber, cycle, st }. */
  function binsSpec() {
    const r = raceId ? raceOf(raceId) : null;
    const office = r ? r.office : mode().office;
    const cycle = r ? r.race_id.slice(0, 4) : mode().cycle;
    const S = seatsSrc();
    if (office === "house" && !r) {
      if (cycle === "2026" && !S) return null;
      return { key: `house-${cycle}-${focus || "US"}`, chamber: "house", cycle, st: focus,
               title: `${focus ? `${stateName(focus)} · ` : ""}U.S. House ${cycle}` };
    }
    if (office === "senate" && !focus && cycle === "2026" && S) {
      return { key: "senate-2026", chamber: "senate", cycle, st: null, title: "U.S. Senate 2026" };
    }
    if (LEGISLATURE.has(office)) {
      // Nationally, Pennsylvania's chamber; inside a state, that state's
      // (data/seats.js LEG_CHAMBERS: "wv-house").
      const st = focus || (r && r.state) || "PA";
      const word = office === "state-house" ? "House" : "Senate";
      const chamber = `${st.toLowerCase()}-${word.toLowerCase()}`;
      const rid = r ? r.race_id : (primaryRace(st, mode()) || {}).race_id || null;
      if (cycle === "2026" ? !S || !S.rules(chamber) : !rid) return null;
      return { key: `${chamber}-${cycle}`, chamber, cycle, st, rid,
               title: `${stateName(st)} ${word} ${cycle}` };
    }
    return null;
  }

  /** A Senate seat's own cell: the state's race, or its special. */
  function senateCell(seat) {
    const c = stateCell(seat.state);
    const race = store.race(seat.raceId);
    if (!race || cellRaceId(c) === seat.raceId) return c;
    const data = store.results(seat.raceId);
    const cell = { kind: "state", st: seat.state, race, data, subj: race.race_id };
    if (!data) { cell.awaiting = true; return cell; }
    cell.votes = statewideVotes(data);
    cell.totals = store.partyTotals(cell.votes, race);
    cell.reporting = store.reportingPct(data.statewide, data);
    cell.basis = store.reportingBasis(data.statewide, data);
    return cell;
  }

  /** Which stack a cell goes to by its rating: { bin, rank } (rank 0 sits lowest). */
  function ratingBin(c) {
    const R = ratingOf(c);
    if (!R) return { bin: "mid", rank: 9, how: "Not rated" };
    const p = R.parsed.party;
    return { bin: p === "dem" || p === "rep" ? p : "mid",
             rank: { Solid: 0, Likely: 1, Lean: 2 }[R.parsed.strength] ?? 3, how: R.label };
  }

  /** By who won or leads, from the cell's own count. */
  function resultBin(c) {
    const v = c ? cellValue(c, "margin") : null;
    // Unopposed (Florida's 20th, Oklahoma's 3rd in 2024): won, with no count.
    if (c && (c.unopposed === "dem" || c.unopposed === "rep")) {
      return { bin: c.unopposed, rank: 0, how: "Unopposed" };
    }
    if (v == null) return { bin: "mid", rank: 9, how: "No result" };
    const t = topOf(c);
    const p = t && t.leader && t.leader.party;
    return { bin: p === "dem" || p === "rep" ? p : "mid", rank: 100 - Math.min(99, Math.abs(v)),
             how: marginLabel(v, t) };
  }

  /* A live seat's place in its stack by its two-party margin, the user,
   * November 11: "order the 'bins' according to vote share, so the most
   * lopsided are near the bottom and most competitive near the top".
   * The margin is the leader's over the runner-up of another party, in
   * points of the two's vote (store.topTwo, the readouts' margin), so
   * Alaska's Begich against Bill Hill, an independent, reads as the close
   * race it is and not R+73 over the Democrat.
   * Bottom up: seats not up (rank -1), uncontested seats (0: called with
   * no count, or nobody of another party with a vote, a same-party pair
   * included), then 1 (100 points) to 101 (even). Margins go by whole
   * points with a little give, so a seat moves only when its margin
   * clearly crosses into another point, not on every poll. */
  const binMargins = new Map();
  function seatRank(s, S) {
    const v = S.seatVotes ? S.seatVotes(s) : null;
    const top = v ? store.topTwo(v, store.race(s.raceId)) : null;
    const opp = top && top.second && top.second.votes > 0 && top.second.party !== top.leader.party;
    if (!opp) { binMargins.delete(s.id); return v || s.status === "called" ? 0 : 1; }
    const m = top.pts;
    const was = binMargins.get(s.id);
    const b = was != null && Math.abs(m - was) < 0.8 ? was : Math.round(m);
    binMargins.set(s.id, b);
    return 1 + (100 - b);
  }

  /* Where a seat goes in the histogram: { share } its Democratic share of
   * the two-party vote in percent, or { end } "dem" or "rep" for a seat only
   * one of the two parties ran in (unopposed, or a same-party pair: CA-12,
   * two Democrats), or neither with no count yet. */
  function shareOfTotals(t, party = null) {
    if (t && t.dem > 0 && t.rep > 0) return { share: 100 * t.dem / (t.dem + t.rep), end: null };
    if (t && t.dem > 0) return { share: null, end: "dem" };
    if (t && t.rep > 0) return { share: null, end: "rep" };
    return { share: null, end: party === "dem" || party === "rep" ? party : null };
  }

  /** The chamber's seats as squares-to-be: { id, f, fill, bin, rank, muted, html, sort }. */
  /* The squares take each seat's own color. Under the Chiclets style a
   * shape's map fill is plain land (the chiclet carries the rating), and the
   * bins came out grey; so while they read fills, chiclets are off. */
  function binSeats(spec) {
    binsFilling = true;
    let items;
    try { items = binSeatsFrom(spec); } finally { binsFilling = false; }
    // A seat called before it has a vote (unopposed: scripts/call_unopposed.py)
    // is its party's, not a waiting pattern, once it is in the party's bin.
    for (const it of items) {
      if (/^Called/.test(it.how || "") && typeof it.fill !== "string" && (it.bin === "dem" || it.bin === "rep")) {
        it.fill = partyColor(it.bin);
      }
    }
    return items;
  }

  function binSeatsFrom(spec) {
    const T = theme();
    const fillOf = (x) => (x == null ? T.nodata : x);
    const out = [];
    const S = seatsSrc();
    const live = spec.cycle === "2026";
    // Under a rating or before a count, the rating; once a count is on, the boards' count.
    const fromSeat = (s, c) => {
      const tot = S.seatTotals ? S.seatTotals(s) : null;
      const sh = { ...shareOfTotals(tot, s.status === "called" ? s.party : null), tot };
      if (ratingVar()) return { ...ratingBin(c), ...sh };
      if (s.status === "called" || s.status === "leading") {
        const p = s.party === "dem" || s.party === "rep" ? s.party : "mid";
        return { bin: p, rank: seatRank(s, S), ...sh,
                 how: `${s.status === "called" ? "Called" : "Leading"}${p === "mid" ? ": other" : ""}` };
      }
      return { bin: "mid", rank: 9, how: "No leader yet", ...sh };
    };
    if (spec.chamber === "house") {
      if (live) {
        for (const s of S.seats("house")) {
          if (spec.st && s.state !== spec.st) continue;
          const c = districtCell(s.label);
          out.push({ id: s.label, key: s.label, st: s.state, fill: fillOf(cellFill(c, false)), ...fromSeat(s, c),
                     redrawn: redrawn.has(s.state) });
        }
      } else {
        const feats = spec.st ? unitsIn(spec.st) : (cartoNational() ? carto.cd2024 : geo.cds);
        for (const f of feats) {
          const c = cellFor(f, false);
          out.push({ id: f.properties.id, key: f.properties.id, st: f.properties.state,
                     fill: fillOf(cellFill(c, false)), ...resultBin(c), ...shareOfTotals(c.totals, c.unopposed), tot: c.totals });
        }
      }
    } else if (spec.chamber === "senate") {
      for (const s of S.seats("senate")) {
        const c = senateCell(s);
        out.push({ id: s.id, key: s.state, st: s.state, fill: fillOf(cellFill(c, true)), ...fromSeat(s, c),
                   special: s.special });
      }
      const h = S.holdovers && S.holdovers.senate;
      for (const x of (h && h.holdovers) || []) {
        const p = x.party === "dem" || x.party === "rep" ? x.party
          : x.caucus === "dem" || x.caucus === "rep" ? x.caucus : "other";
        out.push({ id: `hold-${x.state}-${x.class}`, st: x.state, bin: p === "other" ? "mid" : p, rank: -1,
                   muted: true, fill: partyColor(p === "other" ? "ind" : p),
                   html: `<h2>${esc(stateName(x.state))}</h2><p class="hint">${esc(x.senator)} (${esc(x.party === "dem" ? "D" : x.party === "rep" ? "R" : "I")})` +
                     ` is not up this year: next election ${esc(x.next_election)}.</p>` });
      }
    } else {
      const st = spec.st, rid = spec.rid;
      if (live) {
        // Each seat from its own race: West Virginia's unexpired terms
        // (2026-statesenate-wv-unexpired) share a district with the regular
        // seat, so a district can be two squares.
        for (const s of S.seats(spec.chamber)) {
          const [c, fill] = as(st, s.raceId || rid, () => { const x = unitCell(s.unitId); return [x, cellFill(x, false)]; });
          out.push({ id: s.id || s.unitId, key: s.unitId, st, fill: fillOf(fill), ...fromSeat(s, c) });
        }
        const n = S.tally(spec.chamber).notUp;
        for (const p of ["dem", "rep"]) {
          for (let i = 0; i < (n[p] || 0); i++) {
            out.push({ id: `hold-${p}-${i}`, st, bin: p, rank: -1, muted: true, fill: partyColor(p),
                       html: `<h2>${esc(spec.title)}</h2><p class="hint">A ${p === "dem" ? "Democratic" : "Republican"} seat not up this year (elected in 2024).</p>` });
          }
        }
      } else if (rid) {
        as(st, rid, () => {
          for (const f of unitsIn(st)) {
            const c = unitCell(f.properties.id);
            if (c.notUp) continue;
            out.push({ id: f.properties.id, key: f.properties.id, st,
                       fill: fillOf(cellFill(c, false)), ...resultBin(c), ...shareOfTotals(c.totals, c.unopposed), tot: c.totals });
          }
        });
      }
    }
    return out;
  }

  /** The majority mark per stack, or null where only part of the chamber is drawn. */
  function binsMajority(spec, items) {
    if (spec.st && spec.chamber === "house") return null;
    const S = seatsSrc();
    if (spec.cycle === "2026" && S) {
      const r = S.rules(spec.chamber);
      return r && r.need ? { dem: r.need.dem, rep: r.need.rep, seats: r.seats, tiebreak: r.tiebreak } : null;
    }
    const seats = { house: 435, "pa-house": 203, "wv-house": 100 }[spec.chamber];
    if (!seats || items.length !== seats) return null;
    const m = Math.floor(seats / 2) + 1;
    return { dem: m, rep: m, seats };
  }

  /** What the pane's own menus take at its top (Shapes, Races) and bottom
   *  (the control bar's box, Seats) edges, so the bins stay clear of them. */
  // While Download SVG draws the squares (exportBinsSVG): the file's own
  // insets, with no menus over it and the title and basis lines moved to
  // the file's header.
  let binsExportIns = null;
  function binsInsets() {
    if (binsExportIns) return binsExportIns;
    const top = [corner, calledBtn].reduce((m, el) => (el.offsetHeight ? Math.max(m, el.offsetTop + el.offsetHeight) : m), 0);
    return { top, bottom: stripOver() ? pane.clientHeight - stripBox.offsetTop : 0 };
  }

  /** Square size and columns for three stacks in the pane, from the biggest stack. */
  function binsLayout(W, H, items, maj) {
    const n = { dem: 0, mid: 0, rep: 0 };
    for (const it of items) n[it.bin] += 1;
    const k = theme().scale || 1;
    const ins = binsInsets();
    const x0 = 24, x1 = W - 24, y0 = ins.top + 104 * Math.min(k, 1.5), yb = H - 64 * k - ins.bottom;
    const gap = Math.max(24, (x1 - x0) * 0.05);
    const cw = (x1 - x0 - 2 * gap) / 3;
    const big = Math.max(n.dem, n.mid, n.rep, maj ? Math.max(maj.dem, maj.rep) : 0, 1);
    let best = { s: 0, per: 1 };
    for (let c = 1; c <= big; c++) {
      const s = Math.min(cw / c, (yb - y0) / Math.ceil(big / c), 28 * k);
      if (s > best.s) best = { s, per: c };
    }
    const cols = {};
    BIN_ORDER.forEach((b, i) => {
      const left = x0 + i * (cw + gap);
      cols[b] = { left, w: cw, x: left + (cw - best.per * best.s) / 2 };
    });
    return { ...best, yb, cols, n, W, H, ins };
  }

  /** Each item's square in its stack: lowest rank at the bottom. */
  function placeBins(items, L) {
    const by = { dem: [], mid: [], rep: [] };
    for (const it of items) by[it.bin].push(it);
    for (const b of BIN_ORDER) {
      by[b].sort((a, z) => a.rank - z.rank || String(a.st).localeCompare(String(z.st)) ||
                           String(a.id).localeCompare(String(z.id)));
      by[b].forEach((it, i) => {
        const col = L.cols[b];
        // Democrats fill from the center outward (right to left), Republicans
        // from the center too, so the two majorities face each other.
        const c = i % L.per, r = Math.floor(i / L.per);
        const cc = b === "dem" ? L.per - 1 - c : c;
        it.tx = col.x + cc * L.s;
        it.ty = L.yb - (r + 1) * L.s;
        it.ts = L.s;
      });
    }
  }

  /* The histogram (the user, November 11: "next to Seats: Map, Bins, can we
   * add a new one, which shows a histogram (using the bins squares) and
   * having vote share be the x-axis?"): the same squares in columns by the
   * seat's Democratic share of the two-party vote, Republicans' side at the
   * left and Democrats' at the right as on the legend, 2.5 points a column
   * (5 on a narrow pane), with a rule at 50%. A seat only one of the two
   * parties ran in -- unopposed, or a same-party pair -- has no share: it
   * goes in a stack of its own at that party's end. Seats not up this year
   * shrink away; so does a seat with no count and no call. */
  function histLayout(W, H, items) {
    const k = theme().scale || 1;
    const ins = binsInsets();
    const x0 = 24, x1 = W - 24, y0 = ins.top + 104 * Math.min(k, 1.5), yb = H - 78 * k - ins.bottom;
    const live = items.filter((it) => !it.muted);
    const shares = live.filter((it) => it.share != null).map((it) => it.share);
    const step = x1 - x0 >= 640 ? 2.5 : 5;
    // Symmetric about 50%, so the even line is the middle of the axis.
    const half = Math.min(50, Math.max(10, ...shares.map((v) => Math.abs(v - 50))));
    const span = Math.ceil(half / step) * step;
    const lo = 50 - span, hi = 50 + span, nb = Math.round((hi - lo) / step);
    const colOf = (v) => Math.max(0, Math.min(nb - 1, Math.floor((v - lo) / step)));
    const cols = new Array(nb).fill(0);
    const ends = { dem: 0, rep: 0 };
    for (const it of live) {
      if (it.share != null) cols[colOf(it.share)] += 1;
      else if (it.end) ends[it.end] += 1;
    }
    const endPer = 3;                       // squares a row in an end stack
    const gapCols = 1.5;                    // between an end stack and the axis
    const unit = (x1 - x0) / (nb + 2 * endPer + 2 * gapCols);
    const tall = Math.max(1, ...cols, Math.ceil(ends.dem / endPer), Math.ceil(ends.rep / endPer));
    const sz = Math.min(unit, (yb - y0) / tall, 28 * k);
    const ax0 = x0 + (endPer + gapCols) * unit;
    const xOf = (v) => ax0 + (v - lo) / step * unit;
    return { kind: "hist", s: sz, unit, yb, y0, x0, x1, ax0, lo, hi, step, nb, colOf, xOf, endPer, cols, ends,
             endX: { rep: x0, dem: x1 - endPer * unit }, W, H, ins,
             n: { dem: 0, mid: 0, rep: 0 } };
  }

  function placeHist(items, L) {
    const inCol = Array.from({ length: L.nb }, () => []);
    const inEnd = { dem: [], rep: [] };
    for (const it of items) {
      if (!it.muted && it.share != null) inCol[L.colOf(it.share)].push(it);
      else if (!it.muted && it.end) inEnd[it.end].push(it);
      else {                                // shrinks away where it is
        it.tx = (it.x ?? it.tx ?? L.W / 2) + (it.s || 0) / 2;
        it.ty = (it.y ?? it.ty ?? L.yb) + (it.s || 0) / 2;
        it.ts = 0;
      }
    }
    const pad = (L.unit - L.s) / 2;
    inCol.forEach((list, ci) => {
      list.sort((a, z) => a.share - z.share || String(a.id).localeCompare(String(z.id)));
      list.forEach((it, i) => {
        it.tx = L.ax0 + ci * L.unit + pad;
        it.ty = L.yb - (i + 1) * L.s;
        it.ts = L.s;
      });
    });
    for (const p of ["rep", "dem"]) {
      inEnd[p].sort((a, z) => String(a.st).localeCompare(String(z.st)) || String(a.id).localeCompare(String(z.id)));
      inEnd[p].forEach((it, i) => {
        const c = i % L.endPer, r = Math.floor(i / L.endPer);
        it.tx = L.endX[p] + c * L.unit + pad;
        it.ty = L.yb - (r + 1) * L.s;
        it.ts = L.s;
      });
    }
    // Who is ahead on each side of 50%, the end stacks with their party.
    // An end stack's seat counts for its party only where that party is
    // the one ahead (an independent can lead a seat with no Republican).
    L.side = { dem: 0, rep: 0, even: 0 };
    for (const it of items) {
      if (it.muted) continue;
      if (it.share == null) {
        const p = it.end && (it.how && /^(Called|Leading)/.test(it.how) ? it.bin : it.end);
        if (p === "dem" || p === "rep") L.side[p] += 1;
      } else if (it.share > 50) L.side.dem += 1; else if (it.share < 50) L.side.rep += 1; else L.side.even += 1;
    }
    L.median = histMedian(items);
    L.vote = histVote(items);
  }

  /* The median seat (the user, November 11: "maybe we can mark the median
   * in the histogram?"): every seat up ranked by its Democratic share of the
   * two-party vote, and the one a majority needs counted from the
   * Democratic side -- the 218th of 435, the 102nd of 203. A seat only one
   * party ran in is ranked at that party's end, a call with no count
   * (Florida's 10th) included, though it sits in an end stack; seats not up
   * are out of the count, and so is a seat with no count or call yet (it is
   * named in the aside). { it, need, n, none, partial }, or null. */
  function histMedian(items) {
    const live = items.filter((it) => !it.muted);
    const sideOf = (it) => {
      const p = it.how && /^(Called|Leading)/.test(it.how) ? it.bin : null;
      return p === "dem" || p === "rep" ? p : it.end;
    };
    const key = (it) => (it.share != null ? it.share : !it.end ? null : sideOf(it) === "dem" ? 1000 : -1000);
    const ranked = live.filter((it) => key(it) != null)
      .sort((a, z) => key(z) - key(a) || String(a.id).localeCompare(String(z.id)));
    const n = live.length;
    if (n < 3) return null;
    const need = Math.floor(n / 2) + 1;
    const it = ranked[need - 1];
    if (!it) return null;
    // Part of the chamber: seats not up (muted), or a past Senate's half.
    const size = { "pa-senate": 50, "wv-senate": 34 }[bins.spec && bins.spec.chamber];
    const partial = items.length > n || (!!size && n < size);
    return { it, need, n, none: n - ranked.length, partial, side: sideOf(it) };
  }

  /** The two-party vote over the seats drawn: { share, name }, or null. */
  function histVote(items) {
    let dem = 0, rep = 0;
    for (const it of items) {
      if (it.muted || !it.tot) continue;
      dem += it.tot.dem || 0;
      rep += it.tot.rep || 0;
    }
    if (!(dem > 0 && rep > 0)) return null;
    const S = bins.spec || {};
    const name = S.chamber === "house" && !S.st ? "Nation" : S.chamber === "senate" ? "All races" : "Statewide";
    // This year's House: the races with no Democrat-vs-Republican count estimated.
    const imp = S.chamber === "house" && S.cycle === "2026" ? imputedHouseVote(S.st) : null;
    if (imp) return { ...imp, name };
    return { share: 100 * dem / (dem + rep), name, dem, rep };
  }

  /* The two-party House vote with the races lacking a Democrat-vs-Republican
   * count estimated (the user, November 11: the raw sum counts an
   * uncontested seat's one-sided total in full and overstates the side that
   * ran). Contested seats -- a Democrat and a Republican both with votes --
   * count as they are. Every other seat (Florida's 10th, with no count,
   * included): the Democratic share is Harris's 2024 two-party share there
   * (Dave's Redistricting App) plus the median over contested seats of 2026
   * share minus Harris share, held to 0..1; the two-party total is the
   * district's 2024 presidential two-party vote (data/pres_2024_cd_votes.js)
   * times its state's median 2026/2024 ratio over its contested seats, or
   * the nation's where the state has none. The shift and the nation's ratio
   * come from every contested seat, inside a state too. Live, so it moves
   * with the count. Null where nothing is estimated (all contested): the
   * raw sum stands. Only the Histogram's line: the seat bar's totals stay
   * the raw count. */
  function imputedHouseVote(st) {
    const src = seatsSrc();
    if (!src || !src.seatTotals) return null;
    const med = (a) => {
      const b = [...a].sort((x, y) => x - y), n = b.length;
      return !n ? null : n % 2 ? b[(n - 1) / 2] : (b[n / 2 - 1] + b[n / 2]) / 2;
    };
    const rows = [];
    for (const s of src.seats("house")) {
      const t = src.seatTotals(s) || {};
      const v = DISTRICT_PRES_2024[s.label];
      const dem = t.dem || 0, rep = t.rep || 0;
      rows.push({ st: s.state, dem, rep, con: dem > 0 && rep > 0,
                  h: v && v[0] + v[1] > 0 ? v[0] / (v[0] + v[1]) : null, p24: PRES_2024_CD_TWOPARTY[s.label] || null });
    }
    const con = rows.filter((r) => r.con);
    const shift = med(con.filter((r) => r.h != null).map((r) => r.dem / (r.dem + r.rep) - r.h));
    const ratios = new Map();
    for (const r of con) {
      if (!r.p24) continue;
      if (!ratios.has(r.st)) ratios.set(r.st, []);
      ratios.get(r.st).push((r.dem + r.rep) / r.p24);
    }
    const all = med([...ratios.values()].flat());
    if (shift == null || all == null) return null;
    let dem = 0, rep = 0, est = 0, miss = 0;
    for (const r of rows) {
      if (st && r.st !== st) continue;
      if (r.con) { dem += r.dem; rep += r.rep; continue; }
      if (r.h == null || !r.p24) { dem += r.dem; rep += r.rep; miss += 1; continue; }
      const share = Math.max(0, Math.min(1, r.h + shift));
      const tv = r.p24 * (ratios.has(r.st) ? med(ratios.get(r.st)) : all);
      dem += share * tv;
      rep += (1 - share) * tv;
      est += 1;
    }
    if (!est || !(dem + rep > 0)) return null;
    return { share: 100 * dem / (dem + rep), dem, rep, est, miss, shift, ratio: all };
  }

  /** A seat's short name for the median's label: "OH-07", "HD 102", "SD 6". */
  function seatShort(it) {
    const id = String(it.key || it.id);
    const m = /^[A-Z]{2}-(S?)(\d+)$/.exec(id);
    if (m && bins.spec && bins.spec.chamber !== "house") return `${m[1] ? "SD" : "HD"} ${+m[2]}`;
    if (bins.spec && bins.spec.chamber === "senate") return it.st + (it.special ? " (sp.)" : "");
    return id;
  }
  const medianValue = (M) => (M.it.share != null ? marginLabel(2 * M.it.share - 100)
    : M.side === "dem" ? "no Republican" : "no Democrat");

  /** The median seat's rule and the chamber's vote: a solid rule at the
   *  median's share, a dotted lighter one at the vote's, each up to its
   *  label. Under the squares (behind) with under = true; the labels and the
   *  median's ring over them otherwise. */
  function drawHistMarks(ctx, L, T, k, under) {
    const M = L.median, V = L.vote;
    const marks = [];
    const clampV = (v) => Math.max(L.lo, Math.min(L.hi, v));
    const narrowPane = L.W < 600;
    if (M && M.it.share != null) {
      const word = M.partial ? "Median of seats up" : "Median seat";
      marks.push({ v: M.it.share, x: L.xOf(clampV(M.it.share)), median: true,
                   labels: [`${word}: ${seatShort(M.it)} ${medianValue(M)}`, `${M.partial ? "Median (up)" : "Median"} ${seatShort(M.it)} ${medianValue(M)}`] });
    }
    if (V) {
      marks.push({ v: V.share, x: L.xOf(clampV(V.share)), median: false,
                   labels: [`${V.name} ${marginLabel(2 * V.share - 100)}${V.est ? " (est.)" : ""}`] });
    }
    // The one farther from even gets the lower row, so the inner rule's
    // label passes over the outer rule's top and nothing crosses.
    marks.sort((a, z) => Math.abs(z.v - 50) - Math.abs(a.v - 50));
    const row = 17 * Math.min(k, 1.5);
    marks.forEach((m, i) => { m.y = L.y0 - 14 * Math.min(k, 1.5) - i * row; });
    if (under) {
      for (const m of marks) {
        ctx.strokeStyle = m.median ? T.ink : T.inkSoft;
        ctx.lineWidth = m.median ? 1.5 : 1.25;
        ctx.setLineDash(m.median ? [] : [2, 3]);
        ctx.beginPath();
        ctx.moveTo(Math.round(m.x) + 0.5, L.yb);
        ctx.lineTo(Math.round(m.x) + 0.5, m.y - row / 2 + 3);
        ctx.stroke();
      }
      ctx.setLineDash([]);
      return;
    }
    // The median's own square, ringed once it has landed.
    if (M && M.it.s >= 0.5 && binProgress(M.it) > 0.98) {
      const it = M.it, o = 2;
      ctx.strokeStyle = T.ink;
      ctx.lineWidth = 2;
      ctx.strokeRect(it.x - o, it.y - o, it.s + 2 * o, it.s + 2 * o);
    }
    ctx.textBaseline = "middle";
    for (const m of marks) {
      ctx.font = m.median ? FONT(700, 11.5) : FONT(600, 11);
      ctx.fillStyle = m.median ? T.ink : T.inkSoft;
      // Outward from even: to the right on the Democrats' side.
      const out = m.v >= 50 ? 1 : -1;
      let lab = m.labels[0], w = ctx.measureText(lab).width, dir = out;
      const fits = (d, ww) => (d > 0 ? m.x + 4 + ww <= L.x1 + 20 : m.x - 4 - ww >= L.x0 - 20);
      if (!fits(dir, w) && m.labels[1]) { lab = m.labels[1]; w = ctx.measureText(lab).width; }
      if (!fits(dir, w)) dir = -dir;
      ctx.textAlign = dir > 0 ? "left" : "right";
      ctx.fillText(lab, m.x + dir * 4, m.y);
    }
    ctx.textBaseline = "top";
    void narrowPane;
  }

  /** Lay the squares out for the mode in view, in a pane W x H. */
  function layoutBins(items, W = canvas.clientWidth, H = canvas.clientHeight) {
    if (bins.mode === "hist") {
      bins.layout = histLayout(W, H, items);
      placeHist(items, bins.layout);
    } else {
      bins.layout = binsLayout(W, H, items, bins.maj);
      placeBins(items, bins.layout);
    }
  }

  /** Where a seat starts and ends on the map: the square of its shape's own size. */
  function mapSquares(items) {
    const path = d3.geoPath(view.projection);
    const t = view.transform;
    const L = view.getLayers().find((x) => x.id === "data");
    const byId = new Map();
    for (const f of (L && L.features) || []) byId.set(String(f.properties.id), f);
    const states = new Map(natStates().map((f) => [f.properties.id, f]));
    if (focus) for (const f of focusOutline(focus)) states.set(focus, f);
    for (const it of items) {
      const f = (it.key && byId.get(String(it.key))) || (it.st && !it.muted && states.get(it.st)) || null;
      it.f = it.muted ? null : f;
      if (!f) { it.fx = it.tx; it.fy = it.ty; it.fs = 0; continue; }
      const [cx, cy] = path.centroid(f);
      const side = Math.max(3, Math.min(48, Math.sqrt(Math.max(0, path.area(f))) * t.k));
      // A state that sends two (a special) starts both from its middle.
      it.fs = it.special ? side * 0.7 : side;
      it.fx = t.applyX(cx) - it.fs / 2 + (it.special ? it.fs * 0.3 : 0);
      it.fy = t.applyY(cy) - it.fs / 2;
    }
  }

  const easeIO = (q) => (q < 0.5 ? 4 * q * q * q : 1 - Math.pow(-2 * q + 2, 3) / 2);

  /** Run the flight: out = back to the map. Each square starts in turn, west to east. */
  function flyBins(out) {
    cancelAnimationFrame(bins.raf);
    bins.out = out;
    bins.move = false;
    bins.dur = 1700;
    bins.t0 = performance.now();
    const order = [...bins.items].filter((it) => !it.muted)
      .sort((a, z) => (a.fx - z.fx) || (a.fy - z.fy));
    order.forEach((it, i) => { it.delay = order.length > 1 ? 0.4 * i / (order.length - 1) : 0; });
    for (const it of bins.items) if (it.muted) it.delay = out ? 0.5 : 0.05;
    const tick = () => {
      view.render();
      if (performance.now() - bins.t0 < bins.dur) { bins.raf = requestAnimationFrame(tick); return; }
      bins.raf = 0;
      if (bins.out) {
        bins.on = false;
        bins.items = [];
        bins.hover = null;
      }
      syncBinsButton();
      view.render();
      showReadout(hovered || pinned);
    };
    bins.raf = requestAnimationFrame(tick);
  }

  function binsOpen(how = "bins") {
    const spec = binsSpec();
    if (!spec) return;
    hovered = null;
    pressed = null;
    bins.mode = how === "hist" ? "hist" : "bins";
    bins.spec = spec;
    bins.items = binSeats(spec);
    bins.maj = binsMajority(spec, bins.items);
    for (const it of bins.items) { it.x = it.y = it.s = undefined; }
    layoutBins(bins.items);
    mapSquares(bins.items);
    bins.on = true;
    view.setLayers(layers());
    flyBins(false);
    syncBinsButton();
    showReadout(null);
  }

  /** Bins to histogram or back: each square from where it is to its new
   *  place, west to east, over the stacks (the map stays covered). */
  function binsSwitch(how) {
    if (!bins.on || bins.out) return;
    bins.mode = how === "hist" ? "hist" : "bins";
    bins.hover = null;
    for (const it of bins.items) {
      const q = binProgress(it);
      it.fx = it.x ?? lerp(it.fx, it.tx, q);
      it.fy = it.y ?? lerp(it.fy, it.ty, q);
      it.fs = it.s ?? lerp(it.fs, it.ts, q);
    }
    layoutBins(bins.items);
    const order = [...bins.items].sort((a, z) => (a.tx - z.tx) || (z.ty - a.ty));
    order.forEach((it, i) => { it.delay = order.length > 1 ? 0.35 * i / (order.length - 1) : 0; });
    cancelAnimationFrame(bins.raf);
    bins.out = false;
    bins.move = true;
    bins.dur = 1500;
    bins.t0 = performance.now();
    const tick = () => {
      view.render();
      if (performance.now() - bins.t0 < bins.dur) { bins.raf = requestAnimationFrame(tick); return; }
      bins.raf = 0;
      view.render();
      showReadout(null);
    };
    bins.raf = requestAnimationFrame(tick);
    syncBinsButton();
    showReadout(null);
  }

  function binsClose() {
    if (!bins.on || bins.out) return;
    mapSquares(bins.items);    // the map may have moved under them
    flyBins(true);
  }

  /** Off at once: a state entered or left, or a view with no bins. */
  function binsReset() {
    if (!bins.on) return;
    cancelAnimationFrame(bins.raf);
    bins.raf = 0;
    bins.on = false;
    bins.items = [];
    bins.hover = null;
    syncBinsButton();
  }

  /** New numbers, or a new variable, while the bins are up: the squares
   *  that change stacks move there; a new chamber comes in from the map. */
  function binsUpdate() {
    if (!bins.on || bins.out) return;
    const spec = binsSpec();
    if (!spec) { binsReset(); return; }
    const was = new Map(bins.items.map((it) => [it.id, it]));
    const same = bins.spec && bins.spec.key === spec.key;
    bins.spec = spec;
    const items = binSeats(spec);
    bins.maj = binsMajority(spec, items);
    // A square shrinking away in the histogram stays where it was.
    for (const it of items) { const o = was.get(it.id); if (o) { it.x = o.x; it.y = o.y; it.s = o.s; } }
    layoutBins(items);
    mapSquares(items);
    if (same) {
      let moved = false;
      for (const it of items) {
        const o = was.get(it.id);
        if (!o) continue;
        const q = binProgress(o);
        [it.fx, it.fy, it.fs] = [o.x ?? lerp(o.fx, o.tx, q), o.y ?? lerp(o.fy, o.ty, q), o.s ?? lerp(o.fs, o.ts, q)];
        if (it.fx !== it.tx || it.fy !== it.ty || it.fs !== it.ts) moved = true;
      }
      bins.items = items;
      if (!moved) { view.render(); return; }
      bins.out = false;
      bins.move = true;
      bins.dur = 900;
      bins.t0 = performance.now();
      for (const it of items) it.delay = 0;
      cancelAnimationFrame(bins.raf);
      const tick = () => {
        view.render();
        if (performance.now() - bins.t0 < bins.dur) bins.raf = requestAnimationFrame(tick);
        else { bins.raf = 0; view.render(); }
      };
      bins.raf = requestAnimationFrame(tick);
      return;
    }
    bins.items = items;
    flyBins(false);
  }

  const lerp = (a, b, q) => a + (b - a) * q;
  const FLY = 0.55;
  function binsP() {
    return bins.dur ? Math.min(1, (performance.now() - bins.t0) / bins.dur) : 1;
  }
  /** How far along its own flight an item is, 0 on the map to 1 in its stack. */
  function binProgress(it) {
    const q = easeIO(Math.max(0, Math.min(1, (binsP() - it.delay) / FLY)));
    return bins.out ? 1 - q : q;
  }
  /** How much of the map is covered: 1 with the bins up. */
  function binsCover() {
    if (!bins.on) return 0;
    const p = binsP();
    if (bins.move) return 1;
    return bins.out ? 1 - Math.max(0, Math.min(1, (p - 0.6) / 0.35)) : Math.min(1, p / 0.35);
  }

  /** The histogram's axis: ticks by the leading party's share, the 50%
   *  rule, the end stacks' names, and who leads on each side. */
  function drawHistAxis(ctx, L, T, k) {
    const narrowPane = L.W < 600;
    ctx.strokeStyle = T.inkSoft;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(L.ax0, L.yb + 0.5);
    ctx.lineTo(L.xOf(L.hi), L.yb + 0.5);
    for (const p of ["rep", "dem"]) {
      ctx.moveTo(L.endX[p], L.yb + 0.5);
      ctx.lineTo(L.endX[p] + L.endPer * L.unit, L.yb + 0.5);
    }
    ctx.stroke();
    // Ticks every 10 points (5 on a short axis), labeled with the share of
    // the side ahead there: "R 60%", "50%", "D 60%".
    const every = L.hi - L.lo > 40 ? 10 : 5;
    ctx.font = FONT(600, 11);
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    // The end stacks' names first; a tick label that would touch one is left out.
    const endName = { rep: narrowPane ? "No D" : "No Democrat", dem: narrowPane ? "No R" : "No Republican" };
    const endBox = {};
    for (const p of ["rep", "dem"]) {
      const cx = L.endX[p] + L.endPer * L.unit / 2;
      const lab = `${endName[p]} · ${L.ends[p]}`;
      const w = ctx.measureText(lab).width;
      endBox[p] = [cx - w / 2, cx + w / 2];
      ctx.fillStyle = p === "dem" ? T.dem : T.rep;
      ctx.fillText(lab, cx, L.yb + 7);
    }
    let lastRight = endBox.rep[1];
    for (let v = Math.ceil(L.lo / every) * every; v <= L.hi + 1e-9; v += every) {
      const x = L.xOf(v);
      ctx.strokeStyle = T.inkSoft;
      ctx.beginPath();
      ctx.moveTo(x + 0.5, L.yb);
      ctx.lineTo(x + 0.5, L.yb + 5);
      ctx.stroke();
      const lab = v === 50 ? "50%" : narrowPane ? `${Math.round(v > 50 ? v : 100 - v)}` : `${v > 50 ? "D" : "R"} ${Math.round(v > 50 ? v : 100 - v)}%`;
      const w = ctx.measureText(lab).width;
      if (x - w / 2 < lastRight + 4 || x + w / 2 > endBox.dem[0] - 4) continue;
      ctx.fillStyle = v === 50 ? T.ink : v > 50 ? T.dem : T.rep;
      ctx.fillText(lab, x, L.yb + 7);
      lastRight = x + w / 2;
    }
    // Even: a dashed rule up through the columns.
    const xm = L.xOf(50);
    ctx.strokeStyle = T.ink;
    ctx.lineWidth = 1.5;
    ctx.setLineDash([5, 4]);
    ctx.beginPath();
    ctx.moveTo(xm, L.yb);
    ctx.lineTo(xm, L.y0 - 6);
    ctx.stroke();
    ctx.setLineDash([]);
    // Who leads on each side of the rule, under the axis.
    const y2 = L.yb + 26 * Math.min(k, 1.5);
    ctx.font = FONT(800, 22);
    ctx.textBaseline = "top";
    ctx.textAlign = "right";
    ctx.fillStyle = T.rep;
    ctx.fillText(String(L.side.rep), xm - 10, y2);
    ctx.textAlign = "left";
    ctx.fillStyle = T.dem;
    ctx.fillText(String(L.side.dem), xm + 10, y2);
    ctx.font = FONT(600, 12);
    ctx.fillStyle = T.ink;
    ctx.textAlign = "right";
    ctx.fillText(narrowPane ? "R ahead" : "Republicans ahead", xm - 10, y2 + 26 * Math.min(k, 1.5));
    ctx.textAlign = "left";
    ctx.fillText(narrowPane ? "D ahead" : "Democrats ahead", xm + 10, y2 + 26 * Math.min(k, 1.5));
  }

  function drawBins(ctx, dpr, W, H) {
    const T = theme();
    const k = T.scale || 1;
    // A pane resized under the bins (a split, the rail rewrapping): the
    // stacks are laid out again for it, and the squares go to their new places.
    // Or the menus over it changed size (Seats alone once the count leaves).
    const ins = binsInsets();
    if (bins.layout.W !== W || bins.layout.H !== H || bins.layout.ins.top !== ins.top ||
        bins.layout.ins.bottom !== ins.bottom) {
      layoutBins(bins.items, W, H);
    }
    const L = bins.layout;
    const cover = binsCover();
    // In a file (Download SVG), each part in a named group.
    const G = (id) => { if (ctx.svgGroup) ctx.svgGroup(id); };
    const exporting = !!binsExportIns;
    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.globalAlpha = cover;
    if (!exporting) {
      ctx.fillStyle = T.paper;
      ctx.fillRect(0, 0, W, H);
    }
    const landed = { dem: 0, mid: 0, rep: 0 };
    // The squares fade with the map's return on the way back.
    const fade = bins.out ? Math.min(1, cover / 0.6) : 1;
    if (L.kind === "hist") { G("median-and-vote-rules"); drawHistMarks(ctx, L, T, k, true); }
    G("seats");
    for (const it of bins.items) {
      const q = binProgress(it);
      it.x = lerp(it.fx, it.tx, q);
      it.y = lerp(it.fy, it.ty, q);
      it.s = lerp(it.fs, it.ts, q);
      if (q >= 0.999) landed[it.bin] += 1;
      if (it.s < 0.5) continue;
      const pad = Math.max(0.5, it.s * 0.1);
      // A seat not up is its party's color mixed halfway to a mid grey: at
      // 38% opacity it went to navy and maroon on a dark screen.
      ctx.globalAlpha = fade;
      // Not up this year: muted, the same way as a race not yet called on a
      // dark paper (muteColor); toward a mid grey on a light one, as before.
      ctx.fillStyle = it.muted ? binMutedFill(it.fill, T) : it.fill;
      ctx.fillRect(it.x + pad / 2, it.y + pad / 2, it.s - pad, it.s - pad);
      if (it.redrawn && !it.muted) drawRedrawnMark(ctx, it.x + pad / 2, it.y + pad / 2, it.s - pad, T);
    }
    ctx.globalAlpha = cover;
    if (bins.hover) {
      const it = bins.hover;
      ctx.strokeStyle = T.ink;
      ctx.lineWidth = 2;
      ctx.strokeRect(it.x, it.y, it.s, it.s);
    }
    if (L.kind === "hist") {
      G("axis");
      drawHistAxis(ctx, L, T, k);
      G("median-and-vote-labels");
      drawHistMarks(ctx, L, T, k, false);
    } else {
      G("majority");
      // The majority: a rule across a party's stack at the seat that makes it.
      const maj = bins.maj;
      ctx.font = FONT(600, 12);
      ctx.textBaseline = "bottom";
      if (maj) {
        for (const p of ["dem", "rep"]) {
          const need = maj[p];
          if (!need) continue;
          const col = L.cols[p];
          const y = L.yb - Math.ceil(need / L.per) * L.s;
          ctx.strokeStyle = T.ink;
          ctx.lineWidth = 1.5;
          ctx.setLineDash([5, 4]);
          ctx.beginPath();
          ctx.moveTo(col.left, y);
          ctx.lineTo(col.left + col.w, y);
          ctx.stroke();
          ctx.setLineDash([]);
          ctx.fillStyle = T.ink;
          ctx.textAlign = p === "dem" ? "left" : "right";
          const vp = maj.tiebreak && maj.tiebreak.party === p ? " with the VP" : "";
          ctx.fillText(`${need} for majority${vp}`, p === "dem" ? col.left : col.left + col.w, y - 3);
        }
      }
      // Counts under each stack, counting up as the squares land.
      G("counts");
      const names = { dem: "Democrats", rep: "Republicans", mid: midName() };
      const color = { dem: T.dem, rep: T.rep, mid: ratingVar() ? tossupColor() : T.inkSoft };
      ctx.textAlign = "center";
      ctx.textBaseline = "top";
      for (const b of BIN_ORDER) {
        const col = L.cols[b];
        const cx = col.left + col.w / 2;
        ctx.fillStyle = color[b];
        ctx.font = FONT(800, 30);
        ctx.fillText(String(bins.out || bins.move ? L.n[b] : landed[b]), cx, L.yb + 6 * k);
        ctx.fillStyle = T.ink;
        ctx.font = FONT(600, 13);
        ctx.fillText(names[b], cx, L.yb + 40 * k);
      }
    }
    ctx.textAlign = "left";
    // A file carries these in its header instead (exportBinsSVG).
    if (!exporting) {
      ctx.font = FONT(700, 15);
      ctx.fillStyle = T.ink;
      ctx.fillText(bins.spec.title, 24, L.ins.top + 16);
      ctx.font = FONT(400, 12);
      ctx.fillStyle = T.inkSoft;
      ctx.fillText(binsBasis(), 24, L.ins.top + 38 * Math.min(k, 1.5));
    }
    // The key for the redrawn seats' mark, under the basis line.
    if (bins.items.some((it) => it.redrawn && !it.muted)) {
      G("redrawn-key");
      const kk = Math.min(k, 1.5), sw = 11 * kk, ky = L.ins.top + 60 * kk;
      const seat = bins.items.find((it) => it.redrawn && !it.muted);
      const real = Math.max(0, (seat.ts || seat.s || 0) * 0.9);
      ctx.fillStyle = d3.interpolateRgb(T.paper, T.ink)(0.35);
      ctx.fillRect(24, ky - sw / 2, sw, sw);
      // The same mark the squares carry: a dash, or the tick on small squares.
      drawRedrawnMark(ctx, 24, ky - sw / 2, sw, T, real < REDRAWN_DASH_MIN);
      ctx.font = FONT(600, 12);
      ctx.fillStyle = T.inkSoft;
      ctx.textBaseline = "middle";
      ctx.fillText("Redrawn for 2026", 24 + sw + 6 * kk, ky);
    }
    ctx.restore();
  }

  /** A seat not up this year: its party's color mixed halfway to a mid grey
   *  on a light paper; muted the way a race not yet called is on a dark one. */
  function binMutedFill(fill, T) {
    return d3.hcl(T.paper).l >= 50 ? d3.interpolateLab(fill, d3.interpolateRgb(T.paper, T.ink)(0.62))(0.5)
      : muteColor(fill, 0.5);
  }

  /* A seat in a state that redrew its House lines for 2026 (the user,
   * November 12: "the histogram and bins need to mark which districts were
   * drawn (maybe dashed stroke)"): a dashed outline just inside its square,
   * ink dashes over a paper underlay so it reads on either party's fill,
   * called or leading, on a light screen or a dark one. A square too small
   * for a dash to read (a phone's national histogram, about 4 px) carries an
   * ink tick in its top right corner instead. The median's ring and the
   * hover outline sit outside the square and are drawn after, so they win. */
  const REDRAWN_DASH_MIN = 7;
  function drawRedrawnMark(ctx, x, y, s, T, tick = s < REDRAWN_DASH_MIN) {
    if (s < 1) return;
    ctx.save();
    if (tick) {
      const t = Math.max(1.5, s * 0.6);
      ctx.fillStyle = T.ink;
      ctx.beginPath();
      ctx.moveTo(x + s - t, y);
      ctx.lineTo(x + s, y);
      ctx.lineTo(x + s, y + t);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
      return;
    }
    const lw = Math.max(1, Math.min(2, s * 0.11)), r = s - lw;
    // Dashes that bend round the corners: a whole number of periods a side.
    const m = Math.max(1, Math.round(r / 7)), a = r / (2 * m);
    ctx.lineWidth = lw;
    ctx.strokeStyle = T.paper;
    ctx.strokeRect(x + lw / 2, y + lw / 2, r, r);
    ctx.strokeStyle = T.ink;
    ctx.setLineDash([a, a]);
    ctx.lineDashOffset = a / 2;
    ctx.strokeRect(x + lw / 2, y + lw / 2, r, r);
    ctx.restore();
  }

  /** The middle stack's name: what its seats have in common. */
  function midName() {
    if (ratingVar()) {
      return bins.items.some((it) => it.bin === "mid" && it.how === "Not rated") ? "Toss-up or not rated" : "Toss-up";
    }
    return bins.spec.cycle === "2026" ? "No leader yet" : "Other or no result";
  }

  /** One line on what put each seat in its stack. */
  function binsBasis() {
    const S = bins.spec;
    if (bins.mode === "hist") {
      const L = bins.layout || {};
      const off = bins.items.filter((it) => it.muted).length;
      const none = bins.items.filter((it) => !it.muted && it.share == null && !it.end).length;
      if (L.W && L.W < 600) {
        return `${L.step || 5}-pt columns by D two-party share` + (off ? ` · ${off} not up` : "") + (none ? ` · ${none} no count` : "");
      }
      return `Each seat by the Democratic share of its two-party vote, ${L.step || 2.5} points a column` +
        (off ? ` · ${off} not up this year, left out` : "") + (none ? ` · ${none} with no count yet` : "");
    }
    const muted = bins.items.filter((it) => it.muted).length;
    const notUp = muted ? ` · ${muted} not up this year, muted at the bottom` : "";
    if (ratingVar()) return `By rating${notUp}`;
    if (S.cycle === "2026") return `Called, else leading (the Boards' count)${notUp}`;
    const size = { "pa-senate": 50, "wv-senate": 34 }[S.chamber];
    const left = size ? ` · ${size - bins.items.length} not up in ${S.cycle}` : "";
    return `By result${left}`;
  }

  function binsHTML() {
    const it = bins.hover;
    if (it) {
      const html = it.html || (it.f ? readoutHTML(it.f) : "");
      if (!it.redrawn || !html) return html;
      // On the readout's subtitle line, the way the map's key says it.
      const tag = `<span class="mw-redrawn-tag"> · <b style="color:var(--ink)">Redrawn for 2026</b></span>`;
      const at = html.indexOf("</p>");
      return at < 0 ? html + `<p class="hint">${tag.replace(" · ", "")}</p>` : html.slice(0, at) + tag + html.slice(at);
    }
    const L = bins.layout, n = L.n;
    if (L.kind === "hist") {
      const r = (name, v, p) => `<tr><td style="padding:2px 0">${name}</td><td style="text-align:right;font-weight:700${p ? `;color:${partyColor(p)}` : ""}">${v}</td></tr>`;
      return `<h2>${esc(bins.spec.title)}</h2><p class="hint" style="margin:-6px 0 10px">${esc(binsBasis())}</p>` +
        `<table class="cands" style="width:100%;border-collapse:collapse;margin:0 0 10px;font-variant-numeric:tabular-nums">` +
        r("Democrats ahead in the vote", L.side.dem, "dem") + r("Republicans ahead in the vote", L.side.rep, "rep") +
        (L.side.even ? r("Tied", L.side.even) : "") +
        r("No Republican running (in the Democrats' count)", L.ends.dem) + r("No Democrat running (in the Republicans' count)", L.ends.rep) +
        `</table>` + histMedianHTML(L) +
        `<p class="hint">Point at a square for its seat. Pick Seats: Map to put them back on the map.</p>`;
    }
    const muted = { dem: 0, mid: 0, rep: 0 };
    for (const x of bins.items) if (x.muted) muted[x.bin] += 1;
    const row = (b, name) => `<tr><td style="padding:2px 0">${name}</td><td style="text-align:right;font-weight:700">${n[b]}</td>` +
      `<td style="text-align:right;color:var(--ink-soft);padding-left:8px">${muted[b] ? `${muted[b]} not up` : ""}</td></tr>`;
    const maj = bins.maj;
    return `<h2>${esc(bins.spec.title)}</h2><p class="hint" style="margin:-6px 0 10px">${esc(binsBasis())}</p>` +
      `<table class="cands" style="width:100%;border-collapse:collapse;margin:0 0 10px;font-variant-numeric:tabular-nums">` +
      row("dem", "Democrats") + row("mid", midName()) +
      row("rep", "Republicans") + `</table>` +
      (maj ? `<p class="hint">Majority: ${maj.dem === maj.rep ? maj.dem : `${maj.dem} for Democrats, ${maj.rep} for Republicans (the vice president breaks ties)`} of ${maj.seats}.</p>` : "") +
      `<p class="hint">Point at a square for its seat. Pick Seats: Map to put them back on the map.</p>`;
  }

  /** The aside's lines on the median seat and the chamber's vote. */
  function histMedianHTML(L) {
    const M = L.median, V = L.vote;
    if (!M && !V) return "";
    const ord = (n) => `${fmt(n)}${n % 100 >= 11 && n % 100 <= 13 ? "th" : ["th", "st", "nd", "rd"][n % 10] || "th"}`;
    const S = bins.spec || {};
    const whole = S.chamber === "house" && S.st ? `${stateName(S.st)}'s ${fmt(M ? M.n : 0)} seats` : `${fmt(M ? M.n : 0)} seats${M && M.partial ? " up" : ""}`;
    let html = "";
    if (M) {
      const v = medianValue(M);
      const color = M.it.share != null ? partyColor(M.it.share >= 50 ? "dem" : "rep") : partyColor(M.side);
      html += `<p style="margin:0 0 4px"><span style="color:var(--ink-soft)">${M.partial ? "Median of the seats up" : "Median seat"}:</span> ` +
        `<b>${esc(seatShort(M.it))}</b> <b style="color:${color}">${esc(v)}</b></p>` +
        `<p class="hint" style="margin:0 0 6px">The ${ord(M.need)} of ${whole} counted from the Democratic side` +
        (M.partial ? `. With seats not up left out, it says little about control.`
          : S.chamber === "house" && S.st ? "." : `: the seat that makes a majority.`) +
        (M.none ? ` ${fmt(M.none)} with no count yet ${M.none === 1 ? "is" : "are"} not ranked.` : "") + `</p>`;
    }
    if (V) {
      const vm = 2 * V.share - 100;
      html += `<p style="margin:0 0 4px"><span style="color:var(--ink-soft)">${esc(V.name)}, two-party vote${V.est ? " (est.)" : ""}:</span> ` +
        `<b style="color:${partyColor(vm >= 0 ? "dem" : "rep")}">${esc(marginLabel(vm))}</b></p>`;
      if (M && M.it.share != null) {
        // From the shown values, so D+13.8 against D+9.9 reads 3.9, not 4.0.
        const r1 = (x) => Math.round(x * 10) / 10;
        const gap = r1(vm) - r1(2 * M.it.share - 100);
        html += `<p class="hint" style="margin:0 0 10px">${Math.abs(gap) < 0.05 ? "The median seat votes as the whole does."
          : `The median seat is ${d3.format(".1f")(Math.abs(gap))} points more ${gap > 0 ? "Republican" : "Democratic"} than the ${V.name === "Nation" ? "nation" : V.name === "All races" ? "races together" : "state"}.`}</p>`;
      }
      if (V.est) {
        html += `<p class="hint mw-src" style="margin:0 0 10px;font-size:0.857rem">Two-party House vote, with races lacking a D-vs-R contest ` +
          `estimated from 2024 presidential results: ${fmt(V.est)} ${V.est === 1 ? "seat" : "seats"} at Harris's share (Dave's Redistricting App) ` +
          `plus the median shift in contested seats (${V.shift >= 0 ? "D" : "R"}+${d3.format(".1f")(Math.abs(V.shift * 200))}), ` +
          `sized by the 2024 presidential vote (The New York Times's precinct results). The seat bar's totals are the raw count.</p>`;
      }
    }
    return html;
  }

  canvas.addEventListener("pointermove", (ev) => {
    if (!bins.on || bins.out) return;
    const r = canvas.getBoundingClientRect();
    const x = ev.clientX - r.left, y = ev.clientY - r.top;
    const it = bins.items.find((s) => s.s && x >= s.x && x < s.x + s.s && y >= s.y && y < s.y + s.s) || null;
    if (it === bins.hover) return;
    bins.hover = it;
    view.render();
    showReadout(null);
  });

  let stateLabelBoxes = [];         // this frame's state labels, for chiclets to avoid
  let numberBoxes = [];             // this frame's district numbers, for city names to avoid

  /* ------------------------------------------------------------- places */

  function adoptPlaces(d) {
    const ix = Object.fromEntries((d.fields || []).map((k, i) => [k, i]));
    const byState = new Map(), byDistrict = new Map();
    for (const r of d.places || []) {
      const p = { name: r[ix.name], st: r[ix.st], ll: [r[ix.lon], r[ix.lat]], pop: r[ix.pop] };
      (byState.get(p.st) || byState.set(p.st, []).get(p.st)).push(p);
      for (const k of ["cd24", "cd26", "sldl", "sldu"]) {
        const id = r[ix[k]];
        if (id) (byDistrict.get(`${k}:${id}`) || byDistrict.set(`${k}:${id}`, []).get(`${k}:${id}`)).push(p);
      }
    }
    places = { byState, byDistrict, source: d.source };
  }

  /** A district's largest places, as a reader would name it: "Pittsburgh,
   *  Bethel Park and North Huntingdon". Real geography, so the same on the
   *  cartogram's cell as on the district's lines. */
  function placeLine(f) {
    if (!places) need("places");
    if (!places || !f) return "";
    const p = f.properties;
    const key = p.tier === "cd" ? (Number(p.vintage) === 2026 ? "cd26" : "cd24")
      : p.tier === "district" ? "sldl" : p.tier === "senate-district" ? "sldu" : null;
    const list = key && places.byDistrict.get(`${key}:${p.id}`);
    if (!list || !list.length) return "";
    const n = list.slice(0, 3).map((x) => x.name);
    return n.length === 1 ? n[0] : `${n.slice(0, -1).join(", ")} and ${n[n.length - 1]}`;
  }

  /* City and town names inside a state, the user's ask: biggest first, each
   * a dot and a name, as many as fit without touching each other, the
   * district numbers or the edge. Zooming in makes room for smaller towns.
   * Not on the cartogram: its cells are not where the towns are, so a town
   * would sit in the wrong district. */
  function drawCities(ctx, dpr, W, H, transform, obstacles) {
    if (!places) need("places");
    if (!places || cartoOn()) return;
    const list = places.byState.get(focus);
    if (!list) return;
    const T = theme();
    const k = theme().scale || 1;
    const big = FONT(600, 12 * k), small = FONT(400, 11 * k);
    const numbers = obstacles.map((L) => [L.x - L.hw, L.y - L.hh, L.x + L.hw, L.y + L.hh]);
    // The legend's corner and the buttons over the map stay clear -- on the
    // page. A file has neither over its map.
    const exporting = !!exportOpts;
    const boxes = exporting ? [] : [[0, H - 150 * k, 240 * k, H]];
    const pr = pane.getBoundingClientRect();
    for (const el of exporting ? [] : pane.children) {
      if (el === canvas || el === tip || el.hidden || !el.offsetWidth) continue;
      const r = el.getBoundingClientRect();
      boxes.push([r.left - pr.left - 4, r.top - pr.top - 4, r.right - pr.left + 4, r.bottom - pr.top + 4]);
    }
    // The docked card covers its corner.
    if (!exporting && tip.dataset.mode === "dock") {
      const r = tip.getBoundingClientRect();
      boxes.push([r.left - pr.left - 4, r.top - pr.top - 4, r.right - pr.left + 4, r.bottom - pr.top + 4]);
    }
    const overlaps = (b, list) => list.some((o) => b[0] < o[2] && b[2] > o[0] && b[1] < o[3] && b[3] > o[1]);
    let hit = (b) => overlaps(b, boxes) || overlaps(b, numbers);
    // A dozen or so names at the size of the state, a few more zoomed in:
    // a map of towns, not a gazetteer.
    const cap = Math.round(Math.min(30, 8 + (W * H) / 50000) * Math.min(Math.sqrt(transform.k), 1.8));
    const pad = 6;
    const out = [];
    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    for (const [i, c] of list.entries()) {
      if (out.length >= cap) break;
      // The state's biggest city is always named, over a district number if
      // need be: Philadelphia sits among four of them.
      hit = i === 0 ? (b) => overlaps(b, boxes) : (b) => overlaps(b, boxes) || overlaps(b, numbers);
      // A file fitted to a district names only the towns in it.
      if (exporting && exportOpts.within && !exportOpts.within.some((f) => d3.geoContains(f, c.ll))) continue;
      const pt = view.projection(c.ll);
      if (!pt) continue;
      const x = transform.applyX(pt[0]), y = transform.applyY(pt[1]);
      if (x < 8 || y < 8 || x > W - 8 || y > H - 8) continue;
      const font = c.pop >= 100000 ? big : small;
      ctx.font = font;
      const w = ctx.measureText(c.name).width, h = 7 * k;
      const dot = [x - 3, y - 3, x + 3, y + 3];
      if (hit(dot)) continue;
      // Right of the dot, else left, above or below it.
      const spots = {
        right: [x + 4, y - h, x + 7 * k + w, y + h], left: [x - 7 * k - w, y - h, x - 4, y + h],
        above: [x - w / 2 - 2, y - 4 - 2 * h, x + w / 2 + 2, y - 4], below: [x - w / 2 - 2, y + 4, x + w / 2 + 2, y + 4 + 2 * h],
      };
      const side = Object.keys(spots).find((sd) => {
        const b = spots[sd];
        return !hit(b) && b[0] > 4 && b[2] < W - 4 && b[1] > 4 && b[3] < H - 4;
      });
      if (!side) continue;
      const b = spots[side];
      boxes.push(dot, [b[0] - pad, b[1] - pad, b[2] + pad, b[3] + pad]);
      out.push({ c, x, y, w, h, side, font });
    }
    ctx.lineJoin = "round";
    ctx.textBaseline = "middle";
    for (const L of out) {
      ctx.beginPath();
      ctx.arc(L.x, L.y, 2.2 * k, 0, 2 * Math.PI);
      ctx.fillStyle = T.ink;
      ctx.strokeStyle = T.paper;
      ctx.lineWidth = 1.5;
      ctx.fill();
      ctx.stroke();
      ctx.font = L.font;
      ctx.textAlign = L.side === "right" ? "left" : L.side === "left" ? "right" : "center";
      const tx = L.side === "right" ? L.x + 5 * k : L.side === "left" ? L.x - 5 * k : L.x;
      const ty = L.side === "above" ? L.y - 4 - L.h : L.side === "below" ? L.y + 4 + L.h : L.y;
      ctx.lineWidth = 3.5;
      ctx.strokeText(L.c.name, tx, ty);
      ctx.fillStyle = T.ink;
      ctx.fillText(L.c.name, tx, ty);
    }
    ctx.restore();
  }
  view.on("overlay", ({ ctx, dpr, W, H, transform, svg }) => {
    if (!geo) return;
    const T = theme();
    // Download SVG replays this into a recording context (svg): each part
    // in its own named group, and nothing here that changes the page.
    const G = (id) => { if (ctx.svgGroup) ctx.svgGroup(id); };
    if (!svg && applyNarrow()) requestAnimationFrame(() => { syncButtons(); syncStrip(); if (!focus) changed(); });
    if (!svg) sizeStage();
    circleMax = 0;
    // Seats as Bins or Histogram: the squares cover the map, so the file
    // is the squares alone.
    if (svg && bins.on) { drawBins(ctx, dpr, W, H); return; }
    G("circles");
    if (focus && circlesOn() && binsCover() < 0.5) drawLeadCircles(ctx, dpr, W, H, transform);
    G("arrows");
    if (arrowsOn() && binsCover() < 0.5) drawSwingArrows(ctx, dpr, W, H, transform);
    G("labels");
    stateLabelBoxes = [];
    if (!labelsOn) {
      // No labels: nothing to draw, nothing for chiclets or city names to avoid.
    } else if (!focus) {
      const items = [];
      // On the cartogram the cells are the data, so a state's label sits
      // beside it, in the gap (cartoLabelSpots), not on it -- the user's call.
      const spots = cartoNational() ? cartoLabelSpots(ctx, transform.k) : null;
      for (const f of natStates()) {
        if (stateLevel() && stateCell(f.properties.id).noRace) continue;   // no contest, no label
        let pt = spots && spots.get(f);
        if (!pt) {
          const ll = anchorOf(f);
          pt = ll && view.projection(ll);
        }
        if (!pt) continue;
        items.push({ text: f.properties.id, x: transform.applyX(pt[0]),
                     y: transform.applyY(pt[1]) });
      }
      const labels = layoutLabels(ctx, items, { x: 0, y: 0, w: W, h: H }, FONT(600, 12));
      stateLabelBoxes = labels;
      // A state with no contest in a statewide mode has no label (above).
      drawLabels(ctx, labels, dpr, FONT(600, 12), T.ink, T.paper);
    } else if (mode().office === "house" || LEGISLATURE.has(mode().office)) {
      // Inside a state each district carries its number, the user's call:
      // the House and the legislatures, on their lines or on the cartogram.
      const items = [];
      for (const f of unitsIn(focus) || []) {
        const m = DISTRICT_TIERS.has(f.properties.tier) && /-S?0*(\d+|AL)$/.exec(f.properties.id || "");
        if (!m || (soloCd && f.properties.id !== soloCd)) continue;
        // In a file the title names the one district: no "7" mid-map.
        if (svg && soloCd && exportOpts && exportOpts.title !== false) continue;
        const ll = anchorOf(f);
        const pt = ll && view.projection(ll);
        if (!pt) continue;
        const x = transform.applyX(pt[0]), y = transform.applyY(pt[1]);
        // A district zoomed off the screen has no number, rather than one
        // pinned to the edge.
        if (x < 0 || y < 0 || x > W || y > H) continue;
        items.push({ text: m[1], x, y });
      }
      numberBoxes = layoutLabels(ctx, items, { x: 0, y: 0, w: W, h: H }, FONT(600, 11));
      drawLabels(ctx, numberBoxes, dpr, FONT(600, 11), T.ink, T.paper);
    }
    G("city-labels");
    if (focus && labelsOn && binsCover() < 0.5) drawCities(ctx, dpr, W, H, transform, numberBoxes);
    numberBoxes = [];
    G("chiclets");
    if (chiclets()) drawChiclets(ctx, dpr, W, H, transform, focus ? [] : stateLabelBoxes);
    // The file draws its own legend, below the map (drawExportLegend).
    if (svg) return;
    if (bins.on) drawBins(ctx, dpr, W, H);
    syncRatingBar();
    legendBox = null;
    // On a phone a picked shape's card covers the bottom, where the legend
    // sits: the legend steps aside until the card goes.
    const cardDown = narrow() && tip.dataset.mode === "dock" && tip.style.display !== "none";
    if (legendOn && binsCover() < 0.5 && ratingBar.hidden && !cardDown) drawLegend(ctx, dpr, W, H);
    if (titleOn) drawTitle(ctx, dpr);
    fitWatch(transform);
  });

  /* ---------------------------------------------------------- Download SVG */

  /* The map on screen as an SVG file (the user, November 30: "download the
   * map extent as a svg with an option to include the legend"). The view
   * writes the layers and replays the overlay (core/view.js exportSVG); this
   * names the groups, adds a title band, and by default draws it in the
   * light palette whatever the page is in, so the file prints. */
  let exportOpts = null;
  function dataLayerName(cd) {
    if (focus) return { county: "counties", town: "towns", cd: "districts", district: "districts",
                        "senate-district": "districts" }[tierOf(focus)] || "units";
    if (cartoNational()) return "cartogram";
    return cd ? "districts" : stateLevel() ? "states" : "counties";
  }
  /** Why Download SVG cannot run now, or null. */
  function exportBlocked() {
    if (split) return "Download works on one map: turn off Split first.";
    // Bins and Histogram draw once their squares have landed.
    if (bins.on && (bins.raf || bins.out)) return "The squares are still moving: try again in a moment.";
    if (!geo) return "The map is still loading.";
    if (morphing()) return "The map is still moving: try again in a moment.";
    return null;
  }
  const plain = (h) => String(h).replace(/<[^>]*>/g, "").replace(/&amp;/g, "&").replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">").replace(/&quot;/g, '"');
  /** { title, note }: the place and race, then the as-of time and source. */
  function exportCaption() {
    const cdId = districtMode() ? pinnedCd() : null;
    const cdM = cdId && /^([A-Z]{2})-(\w+)$/.exec(cdId);
    const unit = !districtMode() && focus && zoomedUnit ? featureById(zoomedUnit) : null;
    const place = cdM ? `${stateName(cdM[1])} ${/^(AL|00)$/.test(cdM[2]) ? "at large" : `District ${Number(cdM[2])}`}`
      : unit && unit.properties.name ? `${unit.properties.name}${unit.properties.tier === "county" && !/County|Parish|Borough|city/i.test(unit.properties.name) ? " County" : ""}, ${stateName(focus)}`
      : focus ? stateName(focus) : "United States";
    const race = districtMode() || !focus ? mode().label : blankState() ? `${mode().label} (no race)` : raceLabel(subject());
    const v = VARIABLES.find((x) => x.key === variable);
    const title = [place, race, v && variable !== "margin" ? v.label : null].filter(Boolean).join(" · ");
    let c = null;
    try {
      const pin = cdId && featureById(cdId);
      if (pin) c = cellFor(pin, false);
      else if (focus && raceId) c = statewideCellFor(raceId);
      else if (focus && !districtMode() && !blankState()) c = baselineStateCell(focus);
    } catch (_) { c = null; }
    const rows = c ? sourceRows(c).map(([k, val]) => `${k}: ${plain(val).replace(/\s*\([^)]*\bago\)/, "")}`) : [];
    // A baseline map with nothing picked (President 2024 nationally): its source.
    if (!rows.length && !districtMode() && !raceId && !blankState() && store.baseline(subject())) {
      rows.push(`Source: ${plain(store.baselineLabel(subject()))}`);
    }
    const made = new Date().toLocaleString("en-US", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });
    return { title, note: [...rows, `Magic Wall, downloaded ${made}`].join(" · ") };
  }
  function exportName() {
    const cdId = districtMode() ? pinnedCd() : null;
    const st = bins.on ? (bins.spec && bins.spec.st) || focus : null;
    const place = bins.on ? (st ? st.toLowerCase() : "us") : cdId ? cdId.toLowerCase() : focus ? focus.toLowerCase() : "us";
    const race = (raceId && !raceAuto ? raceId : modeKey) + (bins.on ? (bins.mode === "hist" ? "_histogram" : "_bins") : "");
    const d = new Date();
    const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    return `magic-wall_${place}_${race}_${day}.svg`.replace(/[^a-z0-9_.-]/gi, "-");
  }

  /* Fit to selection (the user, November 30, on a file that was 60% empty
   * frame): the tapped district, else the county tapped twice, else the
   * state, cropped to its box plus 6% and drawn at a design width of 960 px,
   * so the type is a fair size against the shape. What it is: the shapes,
   * and whether the land around it needs drawing (a district alone on the
   * page otherwise floats, with stray state lines around it). */
  function exportSelection() {
    // Nationally, the country itself: the pane's empty bands go.
    if (!focus) { const n = nationalFrame(); return n && n.length ? { features: n, context: false, nation: true } : null; }
    if (districtMode() && pinnedCd()) {
      const f = featureById(pinnedCd());
      return f ? { features: [f], context: true } : null;
    }
    const lr = raceOf(raceId);
    if (pinned && lr && LEGISLATURE.has(lr.office) && DISTRICT_TIERS.has(pinned.properties.tier)) {
      return { features: [pinned], context: true };
    }
    if (zoomedUnit) {
      const f = featureById(zoomedUnit);
      if (f) return { features: [f], context: false };
    }
    if (pinned && pinned.properties.tier === "county") return { features: [pinned], context: false };
    const st = focusOutline(focus);
    return st && st.length ? { features: st, context: false } : null;
  }
  const FIT_W = 960;
  function fitFrame(features) {
    const b = d3.geoPath(view.projection).bounds({ type: "FeatureCollection", features });
    const bw = b[1][0] - b[0][0], bh = b[1][1] - b[0][1];
    if (!(bw > 0 && bh > 0)) return null;
    const pad = 1.12;    // 6% each side
    const W = FIT_W;
    const H = Math.round(Math.max(0.6 * W, Math.min(1.35 * W, W * bh / bw)));
    const k = Math.min(W / (bw * pad), H / (bh * pad));
    const cx = (b[0][0] + b[1][0]) / 2, cy = (b[0][1] + b[1][1]) / 2;
    return { W, H, transform: d3.zoomIdentity.translate(W / 2 - k * cx, H / 2 - k * cy).scale(k) };
  }

  /* The file's legend, in a band under the map, sized to the file: only
   * what the file shows. On Circles, the parties' leads and three nested
   * sample circles at the sizes drawn; on fill, the color scale; then the
   * swatches whose fills are in the file, and the notes. */
  function exportLegendSpec(seen, squares = false) {
    const T = theme();
    const L = legendSpec();
    const hex = (c) => { const d = typeof c === "string" && d3.color(c); return d ? d.formatHex() : null; };
    const circles = circlesOn() && circleMax > 0 && circleR > 0;
    const keys = [];
    for (const [label, fill] of L.keys) {
      if (/^Circle area/.test(label)) continue;
      // Called and not yet called are about whole races; a precinct or a
      // county piece is colored by its own count either way.
      if (!squares && (pctShown || piecesShown) && /^(Called|Not yet called|Full color: called)/.test(label)) continue;
      // On a map of whole races, both keys when any race in the file is
      // drawn muted (not yet called): matched against the muted colors the
      // map has made, not one sample swatch.
      if (label === "Called" || label === "Not yet called") {
        const muted = [...pendingMemo.values()].some((c) => seen.colors.has(hex(c)));
        if (muted) keys.push({ label, kind: "swatch", paint: fill });
        continue;
      }
      // The map's notes (precincts, zoom hints) are not about the squares.
      if (fill === "text") { if (!squares) keys.push({ label, kind: "text" }); continue; }
      if (fill === "arrow-dem" || fill === "arrow-rep") { if (arrowsOn()) keys.push({ label, kind: fill }); continue; }
      if (fill === "flip") { if (seen.flip) keys.push({ label, kind: "flip" }); continue; }
      const pat = fill === "hatch" ? hatchFill() : fill === "dots" ? dotFill() : fill === "uncont" ? uncontFill()
        : fill === "redrawn" ? redrawnFill() : null;
      if (pat) { if (seen.paints.has(pat)) keys.push({ label, kind: "swatch", paint: pat }); continue; }
      if (fill === "partial") {
        if ([...partialPats.values()].some((p) => seen.paints.has(p))) keys.push({ label, kind: "swatch", paint: partialFill(T.inkSoft) });
        continue;
      }
      const h = hex(fill);
      if (h && seen.colors.has(h)) keys.push({ label, kind: "swatch", paint: fill });
    }
    return {
      title: circles ? "Vote lead" : L.title,
      ramp: circles ? null : L.classes ? { classes: L.classes } : L.stops ? { stops: L.stops, ends: L.ends } : null,
      circles: circles ? { R: circleR, max: circleMax, capped: circleCapped, parties: [...circleParties] } : null,
      keys,
    };
  }
  /** Lays out (and, with draw, draws) the legend from y0; returns its height. */
  function drawExportLegend(ctx, spec, W, y0, s, draw) {
    const T = theme();
    const x0 = 16 * s, wmax = W - 32 * s;
    let y = y0 + 10 * s;
    const text = (t, x, yy, font, color, align = "left") => {
      if (!draw) return;
      ctx.font = font; ctx.fillStyle = color; ctx.textAlign = align; ctx.textBaseline = "alphabetic";
      ctx.fillText(t, x, yy);
    };
    const F = (w, px) => `${w} ${+(px * s).toFixed(2)}px "Libre Franklin", Helvetica, Arial, sans-serif`;
    const measure = (t, font) => { ctx.font = font; return ctx.measureText(t).width; };
    if (draw && ctx.svgGroup) ctx.svgGroup("legend");
    y += 13 * s;
    text(spec.title, x0, y, F(700, 13), T.ink);
    y += 10 * s;
    if (spec.ramp && spec.ramp.classes) {
      const { colors, labels } = spec.ramp.classes;
      const n = labels.length, cw = 34 * s, tw = 10 * s, bh = 11 * s;
      const left = (i) => x0 + i * cw + (i > n + 1 ? tw - cw : 0);
      const width = (i) => (i === n + 1 ? tw : cw);
      if (draw) {
        colors.forEach((c, i) => { ctx.fillStyle = c; ctx.fillRect(left(i), y, width(i), bh); });
        const end = left(colors.length - 1) + cw;
        ctx.strokeStyle = T.baseedge; ctx.lineWidth = 1; ctx.strokeRect(x0, y, end - x0, bh);
        labels.forEach((t, i) => {
          text(t, left(n - i), y + bh + 13 * s, F(600, 11), T.inkSoft, "center");
          text(t, left(n + 2 + i) + cw, y + bh + 13 * s, F(600, 11), T.inkSoft, "center");
        });
        text("0", left(n + 1) + tw / 2, y + bh + 13 * s, F(600, 11), T.inkSoft, "center");
        text("R", x0, y + bh + 13 * s, F(700, 11), T.ink, "left");
        text("D", end, y + bh + 13 * s, F(700, 11), T.ink, "right");
      }
      y += bh + 26 * s;
    } else if (spec.ramp && spec.ramp.stops) {
      const w = 240 * s, bh = 11 * s, nn = 48;
      if (draw) {
        for (let i = 0; i < nn; i++) { ctx.fillStyle = spec.ramp.stops(i / (nn - 1)); ctx.fillRect(x0 + (i * w) / nn, y, w / nn + 0.4, bh); }
        const e = spec.ramp.ends || ["", "", ""];
        text(e[0], x0, y + bh + 13 * s, F(600, 11), T.inkSoft, "left");
        text(e[1], x0 + w / 2, y + bh + 13 * s, F(600, 11), T.inkSoft, "center");
        text(e[2], x0 + w, y + bh + 13 * s, F(600, 11), T.inkSoft, "right");
      }
      y += bh + 26 * s;
    }
    if (spec.circles) {
      const C = spec.circles;
      // Party dots, then three nested circles sharing a bottom: full size
      // and two rounder values under it, each labeled at its top.
      let x = x0;
      const name = { dem: "Democrat ahead", rep: "Republican ahead", other: "Other ahead" };
      const order = ["dem", "rep", "other"];
      const parties = C.parties.sort((a, b) => order.indexOf(a[0]) - order.indexOf(b[0]));
      const dy = y + 8 * s;
      for (const [p, color] of parties) {
        if (draw) {
          ctx.beginPath(); ctx.arc(x + 6 * s, dy, 6 * s, 0, 2 * Math.PI);
          ctx.fillStyle = color; ctx.globalAlpha = 0.85; ctx.fill(); ctx.globalAlpha = 1;
          ctx.strokeStyle = T.paper; ctx.lineWidth = 1; ctx.stroke();
        }
        text(name[p], x + 16 * s, dy + 4 * s, F(600, 11.5), T.ink);
        x += 16 * s + measure(name[p], F(600, 11.5)) + 18 * s;
      }
      const nice = (v) => { const e = Math.pow(10, Math.floor(Math.log10(v))); return Math.max(1, Math.round(v / e) * e); };
      const full = Math.round(C.max);
      const vals = [...new Set([full, nice(full / 4), nice(full / 20)])].filter((v) => v > 0).sort((a, b) => b - a);
      const rOf = (v) => Math.max(1.5, C.R * Math.sqrt(v / C.max));
      // In a row, largest first, each with its value beside it: circles a
      // dozen pixels across are too small to nest and label legibly.
      const big = rOf(vals[0]);
      const base = y + Math.max(2 * big, 14 * s) + 4 * s;
      let cx = x + 4 * s;
      for (const v of vals) {
        const r = rOf(v);
        if (draw) {
          ctx.beginPath(); ctx.arc(cx + r, base - r, r, 0, 2 * Math.PI);
          ctx.fillStyle = T.inkSoft; ctx.globalAlpha = 0.25; ctx.fill(); ctx.globalAlpha = 1;
          ctx.strokeStyle = T.inkSoft; ctx.lineWidth = 1; ctx.stroke();
        }
        const lbl = d3.format(",")(v);
        text(lbl, cx + 2 * r + 5 * s, base - 2 * s, F(600, 11), T.inkSoft);
        cx += 2 * r + 5 * s + measure(lbl, F(600, 11)) + 14 * s;
      }
      const capTxt = `Circle area: votes the leader is ahead by${C.capped ? "; the largest are capped" : ""}`;
      text(capTxt, cx + 6 * s, base - 2 * s, F(400, 11), T.inkSoft);
      y = base + 12 * s;
    }
    // Swatches flow left to right; notes each on a line of their own.
    let x = x0;
    const sw = 12 * s;
    const swatches = spec.keys.filter((k) => k.kind !== "text");
    if (swatches.length) {
      y += 4 * s;
      for (const k of swatches) {
        const lw = measure(k.label, F(500, 11.5));
        const kw = sw + 6 * s + lw + 18 * s;
        if (x > x0 && x + kw > x0 + wmax) { x = x0; y += 20 * s; }
        if (draw) {
          if (k.kind === "flip") {
            ctx.fillStyle = T.inkSoft; ctx.fillRect(x, y, sw, sw);
            ctx.fillStyle = flipHash(); ctx.fillRect(x, y, sw, sw);
          } else if (k.kind === "arrow-dem" || k.kind === "arrow-rep") {
            const dem = k.kind === "arrow-dem";
            arrow(ctx, x + 2 * s, y + sw, arrowLen(10), dem ? "dem" : "rep", dem ? T.dem : T.rep, s);
          } else {
            ctx.fillStyle = k.paint; ctx.fillRect(x, y, sw, sw);
            ctx.strokeStyle = T.baseedge; ctx.lineWidth = 1; ctx.strokeRect(x, y, sw, sw);
          }
        }
        text(k.label, x + sw + 6 * s, y + sw - 1.5 * s, F(500, 11.5), T.ink);
        x += kw;
      }
      y += sw + 10 * s;
    }
    // A long note wraps to the file's width.
    for (const k of spec.keys.filter((k) => k.kind === "text")) {
      let line = "";
      const lines = [];
      for (const w of String(k.label).split(/\s+/)) {
        const next = line ? `${line} ${w}` : w;
        if (line && measure(next, F(400, 11)) > wmax) { lines.push(line); line = w; } else line = next;
      }
      if (line) lines.push(line);
      lines.forEach((t, i) => { y += (i ? 13.5 : 15) * s; text(t, x0, y, F(400, 11), T.inkSoft); });
    }
    return y - y0 + 14 * s;
  }
  function drawExportHeader(ctx, W, cap, s) {
    const T = theme();
    ctx.svgGroup("title");
    ctx.textBaseline = "alphabetic";
    ctx.textAlign = "left";
    ctx.fillStyle = T.ink;
    ctx.font = `700 ${+(19 * s).toFixed(2)}px "Libre Franklin", Helvetica, Arial, sans-serif`;
    ctx.fillText(cap.title, 16 * s, 30 * s);
    ctx.fillStyle = T.inkSoft;
    ctx.font = `400 ${+(11.5 * s).toFixed(2)}px "Libre Franklin", Helvetica, Arial, sans-serif`;
    // The squares' basis line (what put each seat where), then the note.
    if (cap.sub) ctx.fillText(cap.sub, 16 * s, 50 * s);
    ctx.fillText(cap.note, 16 * s, (cap.sub ? 67 : 50) * s);
  }
  /** { svg, name } or { error }. o: { legend, title, fit }. In the palette
   *  picked in Display, whatever it is (the user, November 30: "I downloaded
   *  under studio but the output is light mode"). */
  function exportSVG(o = {}) {
    const why = exportBlocked();
    if (why) return { error: why };
    if (bins.on) return exportBinsSVG(o);
    const T = theme();
    const cap = exportCaption();
    const sel = o.fit !== false ? exportSelection() : null;
    const frame = sel ? fitFrame(sel.features) : null;
    const FW = frame ? frame.W : view.size.W;
    const s = Math.max(1, Math.min(1.8, FW / 900));
    exportOpts = { ...o, within: frame && !sel.nation ? sel.features : null };
    try {
      // The land around a district, in a quiet neutral with its county
      // lines, so the district does not float on the paper.
      const before = frame && sel.context ? [{
        id: "context", svgId: "context-land", features: countiesByState.get(focus) || [],
        fill: () => d3.interpolateRgb(T.paper, T.ink)(0.07),
        stroke: () => d3.interpolateRgb(T.paper, T.ink)(0.24), lineWidth: 0.6,
      }] : [];
      const seen = { colors: new Set(), paints: new Set(), flip: false };
      const top = o.title === false ? 0 : Math.round(62 * s);
      const run = (bottom, footer) => view.exportSVG({
        background: T.paper, skip: new Set(["hover", "press"]), top, bottom, frame, before, title: cap.title,
        header: top ? (ctx, W) => drawExportHeader(ctx, W, cap, s) : null,
        footer,
        seen: footer ? null : (fill, f, L) => {
          if (L.id === "flip-hash") { if (fill) seen.flip = true; return; }
          if (L.id !== "data" || !fill) return;
          // Under precincts or pieces, the district's own fill is hidden.
          const t = f.properties.tier;
          if ((pctShown && t !== "precinct") || (piecesShown && t !== "cdpiece")) return;
          if (typeof fill === "string") { const d = d3.color(fill); if (d) seen.colors.add(d.formatHex()); }
          else seen.paints.add(fill);
        },
      });
      if (o.legend === false) return { svg: run(0, null), name: exportName() };
      // Once to see which fills the file has (and size the circles), then
      // with the legend sized for them.
      run(0, null);
      const spec = exportLegendSpec(seen);
      const mctx = document.createElement("canvas").getContext("2d");
      const bottom = Math.ceil(drawExportLegend(mctx, spec, FW, 0, s, false));
      const svg = run(bottom, (ctx, W, y0) => drawExportLegend(ctx, spec, W, y0, s, true));
      return { svg, name: exportName() };
    } finally {
      exportOpts = null;
      view.render();
    }
  }

  /* Seats as Bins or Histogram as a file (the user, December 1: "why can't
   * I download an SVG of a histogram?"): the squares as they sit, drawn by
   * drawBins into the recording context, at the pane's width and the
   * squares' own size. The title and basis lines move up into the file's
   * header (Title), the map's key below lists only the fills the squares
   * carry (Legend). Fit to selection has nothing to crop here. */
  function exportBinsSVG(o) {
    const T = theme();
    const kk = Math.min(T.scale || 1, 1.5);
    const ins = binsInsets();
    // The space the title and basis lines took on screen.
    const drop = Math.round(44 * kk);
    const W = view.size.W;
    const H = Math.max(240, Math.round(view.size.H - ins.top - ins.bottom - drop));
    const s = Math.max(1, Math.min(1.8, W / 900));
    const v = VARIABLES.find((x) => x.key === variable);
    const cap = {
      title: [bins.spec.title, bins.mode === "hist" ? "Histogram" : "Bins", v && variable !== "margin" ? v.label : null]
        .filter(Boolean).join(" · "),
      sub: binsBasis(),
      // The download line alone: the map's source rows are about the map
      // (a national baseline, a pinned race), not the squares.
      note: exportCaption().note.split(" · ").pop(),
    };
    // The fills the squares carry, for the key: seats not up apart.
    const seen = { colors: new Set(), paints: new Set(), flip: false };
    const muted = new Map();     // party -> a seat not up's drawn color
    for (const it of bins.items) {
      if (it.muted) {
        if (!muted.has(it.bin) && it.s >= 0.5 && typeof it.fill === "string") muted.set(it.bin, binMutedFill(it.fill, T));
        continue;
      }
      if (typeof it.fill === "string") { const d = d3.color(it.fill); if (d) seen.colors.add(d.formatHex()); }
      else if (it.fill) seen.paints.add(it.fill);
    }
    const hover = bins.hover;
    bins.hover = null;
    binsExportIns = { top: -drop, bottom: 0 };
    exportOpts = { ...o, bins: true };
    try {
      const top = o.title === false ? 0 : Math.round(80 * s);
      const frame = { W, H, transform: d3.zoomIdentity };
      const run = (bottom, footer) => view.exportSVG({
        background: T.paper, layers: false, top, bottom, frame, title: cap.title,
        header: top ? (ctx, FW) => drawExportHeader(ctx, FW, cap, s) : null, footer,
      });
      if (o.legend === false) return { svg: run(0, null), name: exportName() };
      const spec = exportLegendSpec(seen, true);
      // Called seats are their party's full color, not a step of the
      // margin scale: where every square is a party color or a race not
      // yet called, the key names the parties and drops the scale.
      const hex = (c) => { const d = typeof c === "string" && d3.color(c); return d ? d.formatHex() : null; };
      // A called seat's color: the scale's end, or the party's own (a dark
      // palette's party color is lighter than its scale's end).
      const cls = spec.ramp && spec.ramp.classes && spec.ramp.classes.colors;
      const party = { dem: [partyColor("dem"), cls && cls[cls.length - 1]], rep: [partyColor("rep"), cls && cls[0]] };
      const full = (p) => party[p].map(hex).find((h) => h && seen.colors.has(h)) || null;
      const ends = new Set([...party.dem, ...party.rep].map(hex));
      const pend = new Set([...pendingMemo.values()].map(hex));
      const onScale = [...seen.colors].some((h) => !ends.has(h) && !pend.has(h));
      if (!onScale) {
        spec.title = "Seats";
        spec.ramp = null;
        spec.keys = spec.keys.filter((k) => k.label !== "Called");
        const called = [["rep", "Republican"], ["dem", "Democrat"]].filter(([p]) => full(p))
          .map(([p, name]) => ({ label: name, kind: "swatch", paint: full(p) }));
        spec.keys.unshift(...called);
      }
      if (bins.mode !== "hist") {
        const both = muted.size > 1;
        for (const [p, name] of [["rep", "Republican"], ["dem", "Democrat"], ["mid", "Other"]]) {
          if (muted.has(p)) spec.keys.push({ label: both ? `${name}, not up this year` : "Not up this year", kind: "swatch", paint: muted.get(p) });
        }
      }
      const V = bins.mode === "hist" && bins.layout && bins.layout.vote;
      if (V && V.est) {
        spec.keys.push({ label: "Two-party vote (est.): races with no Democrat-vs-Republican contest estimated from 2024 presidential results " +
          "(Dave's Redistricting App; The New York Times).", kind: "text" });
      }
      const mctx = document.createElement("canvas").getContext("2d");
      const bottom = Math.ceil(drawExportLegend(mctx, spec, W, 0, s, false));
      const svg = run(bottom, (ctx, FW, y0) => drawExportLegend(ctx, spec, FW, y0, s, true));
      return { svg, name: exportName() };
    } finally {
      binsExportIns = null;
      exportOpts = null;
      bins.hover = hover;
      view.render();
    }
  }

  /* Where each state's label goes on the cartogram: just outside its box,
   * above first, then beside, below and at the corners, then the same a
   * label's height further out; the first spot whose label box touches no
   * state wins. A state boxed in on every side keeps its label inside, on
   * its own anchor. Worked in projected pixels (the label's size divided by
   * the zoom), and kept until the projection or the zoom changes. */
  let cartoSpots = null;
  function cartoLabelSpots(ctx, k) {
    const p = view.projection;
    const key = `${p.scale()} ${p.translate()} ${k}`;
    if (cartoSpots && cartoSpots.key === key) return cartoSpots.spots;
    const path = d3.geoPath(p);
    const shapes = carto.states.map((f) => new Path2D(path(f) || ""));
    const spots = new Map();
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);   // isPointInPath tests in the path's own space
    ctx.font = FONT(600, 12);
    for (const f of carto.states) {
      const [[x0, y0], [x1, y1]] = path.bounds(f);
      const w = (ctx.measureText(f.properties.id).width / 2 + 3) / k, h = 8 / k;
      const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
      const clear = ([x, y]) => {
        for (const [a, b] of [[x, y], [x - w, y - h], [x, y - h], [x + w, y - h], [x + w, y],
                              [x + w, y + h], [x, y + h], [x - w, y + h], [x - w, y]]) {
          for (const sh of shapes) if (ctx.isPointInPath(sh, a, b)) return false;
        }
        return true;
      };
      let spot = null;
      for (const g of [2 / k, 2 / k + 2 * h]) {
        const up = y0 - g - h, down = y1 + g + h, left = x0 - g - w, right = x1 + g + w;
        spot = [[cx, up], [right, cy], [left, cy], [cx, down],
                [right, up], [left, up], [right, down], [left, down]].find(clear);
        if (spot) break;
      }
      if (spot) spots.set(f, spot);
    }
    ctx.restore();
    cartoSpots = { key, spots };
    return spots;
  }

  /* ------------------------------------------------------------ chiclets */

  const anchors = new WeakMap();      // feature -> [lon, lat] inside it
  function anchorOf(f) {
    if (!anchors.has(f)) anchors.set(f, innerPoint(f));
    return anchors.get(f);
  }

  /** The races in play on this map: { f, color, text }. A district race (the
   *  House, a legislature) has one per district; a statewide race one per
   *  state, under its label. */
  function chicletItems() {
    const out = [];
    const add = (f, c, text) => {
      const R = ratingOf(c);
      if (!R || !ratingPicked(c)) return;
      const inPlay = R.parsed.strength === "Lean" || R.parsed.strength === "Toss-up";
      let color = null;
      if (variable === "vsrating") {
        const v = versus(c);
        if (v && v.kind) {
          if (!inPlay && v.kind !== "upset") return;
          color = versusFill(v);
        }
      }
      if (!inPlay && !color) return;
      if (!color) color = R.parsed.party ? ratingShade(R.parsed.party, 0) : tossupColor();
      out.push({ f, color, text });
    };
    const r = raceOf(raceId);
    const leg = r ? LEGISLATURE.has(r.office) : LEGISLATURE.has(mode().office);
    const L = view.getLayers().find((x) => x.id === "data");
    const feats = (L && L.features) || [];
    const num = (id) => { const m = /-S?0*(\d+|AL)$/.exec(String(id)); return m ? m[1] : ""; };
    if (districtMode() || leg) {
      for (const f of feats) {
        const t = f.properties.tier;
        if (t === "state") continue;
        add(f, cellFor(f), focus ? num(f.properties.id) : "");
      }
    } else {
      for (const f of stateFeatures) {
        if (focus && f.properties.id !== focus) continue;
        add(f, stateCell(f.properties.id), "");
      }
    }
    return out;
  }

  const CHIC = 17, CHIC_R = 5, CHIC_GAP = 2.5;   // px at type scale 1
  /** The vote lead on each county piece drawn, as a circle whose area is
   *  the lead, scaled to the biggest lead on the map; biggest first so a
   *  small one sits on top of a big neighbor. */
  let circleR = 0;                    // full-size radius of the last circles drawn
  let circleParties = new Map();      // party -> color of the last circles drawn
  let circleCapped = false;          // precinct leads past 1.5x full size, drawn capped
  let circleMax = 0;                // the biggest lead drawn, for the legend
  /** An arrow's length in pixels for a swing of `pts`, capped. */
  const arrowLen = (pts) => (34 * (theme().scale || 1)) * Math.min(Math.abs(pts), SWING_ARROW_CAP) / SWING_ARROW_CAP;
  /** One arrow, its tail at (x, y): up and to the right toward the
   *  Democrats, up and to the left toward the Republicans. */
  function arrow(ctx, x, y, len, toward, color, k) {
    const dx = (toward === "dem" ? 1 : -1) * Math.SQRT1_2 * len, dy = -Math.SQRT1_2 * len;
    const ux = dx / len, uy = dy / len, hx = x + dx, hy = y + dy, h = Math.min(7 * k, len * 0.6);
    const path = () => {
      ctx.beginPath();
      ctx.moveTo(x, y); ctx.lineTo(hx, hy);
      ctx.moveTo(hx - h * (ux - uy * 0.55), hy - h * (uy + ux * 0.55));
      ctx.lineTo(hx, hy);
      ctx.lineTo(hx - h * (ux + uy * 0.55), hy - h * (uy - ux * 0.55));
    };
    ctx.lineCap = "round"; ctx.lineJoin = "round";
    path(); ctx.strokeStyle = theme().paper; ctx.lineWidth = 4.2 * k; ctx.stroke();
    path(); ctx.strokeStyle = color; ctx.lineWidth = 2 * k; ctx.stroke();
  }
  function drawSwingArrows(ctx, dpr, W, H, transform) {
    const T = theme();
    const k = T.scale || 1;
    const L = view.getLayers().find((x) => x.id === "data");
    const atState = stateLevel();
    const items = [];
    const feats = (L && L.features) || [];
    // Where the county pieces are drawn and carry a swing of their own (2024
    // presidential by piece), they have the arrows and their district none.
    const piecesSwing = piecesShown && feats.some((f) => f.properties.tier === "cdpiece" && cellValue(cellFor(f, atState), "swing") != null);
    for (const f of feats) {
      if (f.properties.tier === "cdpiece" ? !piecesSwing : piecesSwing && f.properties.tier === "cd") continue;
      const c = cellFor(f, atState);
      const v = cellValue(c, "swing");
      if (v == null || Math.abs(v) < 0.05) continue;
      const ll = anchorOf(f);
      const pt = ll && view.projection(ll);
      if (!pt) continue;
      items.push({ x: transform.applyX(pt[0]), y: transform.applyY(pt[1]), v });
    }
    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    // Smallest last, so a short arrow is not lost under a long neighbor's.
    items.sort((a, b) => Math.abs(b.v) - Math.abs(a.v));
    for (const d of items) {
      // A swing of a point or two still shows: no shorter than a head and a
      // stem, and with the numbers on, long enough to clear the district's
      // number at its tail.
      const len = Math.max((labelsOn && focus ? 17 : 9) * k, arrowLen(d.v));
      if (d.x < -len || d.y < -len || d.x > W + len || d.y > H + len) continue;
      arrow(ctx, d.x, d.y, len, d.v > 0 ? "dem" : "rep", d.v > 0 ? T.dem : T.rep, k);
    }
    ctx.restore();
  }

  function drawLeadCircles(ctx, dpr, W, H, transform) {
    const T = theme();
    const k = T.scale || 1;
    const L = view.getLayers().find((x) => x.id === "data");
    const items = [];
    // One kind of unit: the precincts, else the county pieces, else the
    // counties (or towns); never the districts or counties under them.
    const want = pctShown ? (t) => t === "precinct" : piecesShown ? (t) => t === "cdpiece"
      : (t) => t === "county" || t === "town";
    for (const f of (L && L.features) || []) {
      if (!want(f.properties.tier)) continue;
      const c = cellFor(f);
      const v = cellValue(c, "lead");
      const t = v == null ? null : topOf(c);
      if (!t || !v) continue;
      const ll = anchorOf(f);
      const pt = ll && view.projection(ll);
      if (!pt) continue;
      items.push({ x: transform.applyX(pt[0]), y: transform.applyY(pt[1]), lead: Math.abs(v), party: t.leader.party,
                   color: t.same && t.leader.alt ? altColor(t.same) : partyColor(t.leader.party) });
    }
    // Scaled to what is on screen. Hundreds of precincts get smaller
    // circles, and full size is the 95th percentile of their leads, so one
    // big precinct does not shrink the rest to dots; the few past it are
    // capped at 1.5 times full size. Counties and pieces: the largest lead.
    const seen = items.filter((d) => d.x > -40 && d.y > -40 && d.x < W + 40 && d.y < H + 40);
    if (!seen.length) return;
    const leads = seen.map((d) => d.lead).sort(d3.ascending);
    circleMax = pctShown ? Math.max(1, d3.quantile(leads, 0.95)) : leads[leads.length - 1];
    circleCapped = pctShown && leads[leads.length - 1] > circleMax * 2.25;
    const R = (pctShown ? 13 : 30) * k;
    circleR = R;
    circleParties = new Map(seen.map((d) => [d.party === "dem" || d.party === "rep" ? d.party : "other", d.color]));
    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    seen.sort((a, b) => b.lead - a.lead);
    for (const d of seen) {
      const r = Math.max((pctShown ? 1.5 : 2) * k, Math.min(1.5 * R, R * Math.sqrt(d.lead / circleMax)));
      if (d.x < -r || d.y < -r || d.x > W + r || d.y > H + r) continue;
      ctx.beginPath();
      ctx.arc(d.x, d.y, r, 0, 2 * Math.PI);
      ctx.globalAlpha = 0.85;
      ctx.fillStyle = d.color;
      ctx.fill();
      ctx.globalAlpha = 1;
      ctx.lineWidth = pctShown ? 0.8 : 1.2;
      ctx.strokeStyle = T.paper;
      ctx.stroke();
    }
    ctx.restore();
  }

  function drawChiclets(ctx, dpr, W, H, transform, fixed) {
    const T = theme();
    const k = T.scale || 1;
    const items = [];
    const statewide = !districtMode() && !LEGISLATURE.has(((raceOf(raceId) || {}).office) || mode().office);
    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.font = FONT(700, 11);
    for (const it of chicletItems()) {
      const ll = anchorOf(it.f);
      const pt = ll && view.projection(ll);
      if (!pt) continue;
      const x = transform.applyX(pt[0]), y = transform.applyY(pt[1]) + (statewide && !focus ? 14 * k : 0);
      if (x < -20 || y < -20 || x > W + 20 || y > H + 20) continue;
      // 17 px squares with 5 px corners, as on the user's redrawn-districts
      // explorer (jonathancervas.com/maps/redrawn-districts-2026/), where the
      // old 14 x 10 read as specks. A numbered one widens to fit its number.
      const hw = Math.max(CHIC / 2, it.text ? ctx.measureText(it.text).width / 2 + 4 : 0) * k;
      items.push({ ...it, x, y, ax: x, ay: y, hw: hw + CHIC_GAP / 2 * k, hh: (CHIC + CHIC_GAP) / 2 * k });
    }
    relaxLabels(items, { x: 0, y: 0, w: W, h: H }, fixed || [], 40);
    // A connector where a square was pushed clear of its own district, so it
    // never reads as sitting somewhere it does not.
    ctx.strokeStyle = T.baseedge;
    ctx.lineWidth = 1;
    for (const c of items) {
      if (Math.hypot(c.x - c.ax, c.y - c.ay) < CHIC * 0.8 * k) continue;
      ctx.beginPath(); ctx.moveTo(c.ax, c.ay); ctx.lineTo(c.x, c.y); ctx.stroke();
    }
    for (const c of items) {
      const w = c.hw - CHIC_GAP / 2 * k, h = CHIC / 2 * k;
      ctx.beginPath();
      if (ctx.roundRect) ctx.roundRect(c.x - w, c.y - h, w * 2, h * 2, CHIC_R * k);
      else ctx.rect(c.x - w, c.y - h, w * 2, h * 2);
      ctx.fillStyle = c.color;
      ctx.fill();
      ctx.lineWidth = 1;
      ctx.strokeStyle = T.baseedge;
      ctx.stroke();
      if (c.text) {
        ctx.fillStyle = d3.lab(c.color).l > 62 ? "#111" : "#fff";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(c.text, c.x, c.y + 0.5);
      }
    }
    ctx.restore();
  }

  /* ------------------------------------------------------------- pointers */

  /* At national zoom the pointer is on a state, whatever the map draws: a
   * county or district is a few pixels there, and clicking goes into the
   * state, where its units can be pointed at one by one. */
  function stateUnder(f) {
    if (focus || !f || f.properties.tier === "state") return f;
    const st = f.properties.state || stateOf(f.properties.id);
    return natStates().find((x) => x.properties.id === st) || f;
  }

  /** A district with no election this year is drawn, but not a target: no
   *  outline, no readout of its own, no click. */
  function inert(f) {
    // A precinct is drawn only where its race has a count (a State Senate
    // district not up this year has none), and its id is no district's:
    // read as a seat not up, every Pennsylvania legislative precinct was
    // dropped on hover and on tap (the user, December 1).
    if (!focus || !f || f.properties.tier === "precinct") return false;
    const r = raceOf(raceId);
    return !!(r && LEGISLATURE.has(r.office) && unitCell(f.properties.id).notUp);
  }

  view.on("hover", (f) => {
    if (bins.on) return;          // the squares have their own pointer, see bins
    f = stateUnder(f);
    if (inert(f)) f = null;
    if (f === hovered) return;
    hovered = f;
    canvas.style.cursor = f && !focus ? "pointer" : "";
    view.setLayers(layers());
    view.render();
    // A split panel's pointer is the left panel's pointer: one readout, one
    // place, outlined in both.
    if (link) { link.hover(f ? f.properties.id : null); return; }
    if (split) split.highlight(f ? f.properties.id : null);
    // Leaving the map falls back to what was tapped, so a touch screen --
    // which has no hover -- keeps the unit it last pointed at.
    showReadout(f || pinned);
  });

  /** The drawn feature with this id, if this panel's layer has one. A town
   *  panel beside a county panel shares no ids, and that is fine. */
  function featureById(id) {
    if (id == null) return null;
    const L = view.getLayers().find((x) => x.id === "data");
    const f = ((L && L.features) || []).find((x) => x.properties.id === id);
    if (f || focus) return f || null;
    // At national zoom the pointer is on a state (stateUnder), whether this
    // panel draws states, counties or districts.
    const st = /^[A-Z]{2}$/.test(id) ? id : stateOf(id);
    return natStates().find((x) => x.properties.id === st) || null;
  }

  function highlight(id) {
    hovered = featureById(id);
    view.setLayers(layers());
    view.render();
  }

  view.on("click", (f, ev) => {
    if (bins.on) return;
    // A tap during a drill-in or -out morph picks from the layers being left
    // -- tap a state just after Back and it lands in the old state's empty
    // surround and is lost, so the second tap is the one that works. Hold it
    // and pick again where it landed once the map has settled.
    if (morphing() && ev) {
      pendingTap = { x: ev.clientX, y: ev.clientY };
      return;
    }
    if (link) { link.click(f); return; }
    clickOn(f);
  });

  // The morph runs 760 ms and its cross-fade 200; past 1.5 s it was
  // cancelled (a zoom, a new morph) without settling, and is not waited on.
  function morphing() {
    return moving && performance.now() - moving < 1500;
  }

  function startMorph() {
    moving = performance.now();
    pendingTap = null;
    /* The morph draws from its own plan, not the layers. And when it
     * settles, the view installs the new projection and resets its zoom
     * before the map's apply swaps the layers in, so the old layers would
     * be drawn once under the new projection: every national district and
     * state outline projected through Texas's conic on the way in, Texas's
     * detailed counties through the national one on the way out (about
     * 266,000 points clipped and thrown away per drill, and the good
     * cached paths overwritten so they had to be built again: most of the
     * memory spike leaving a state). So the layers are put away for the
     * morph; apply brings the new ones. */
    view.setLayers([]);
  }

  function settled() {
    moving = 0;
    const tap = pendingTap;
    pendingTap = null;
    if (!tap) return;
    setTimeout(() => {
      const f = view.featureAt(tap.x, tap.y);
      if (link) link.click(f);
      else clickOn(f);
    }, 0);
  }

  canvas.addEventListener("pointerdown", (ev) => {
    if (bins.on) return;
    if ((ev.pointerType === "mouse" && ev.button !== 0) || !ev.isPrimary || morphing()) return;
    const f = view.featureAt(ev.clientX, ev.clientY);
    pressed = f && !inert(f) ? stateUnder(f) : null;
    view.setLayers(layers());
    view.render();
  });
  const unpress = () => {
    if (!pressed) return;
    pressed = null;
    // On a tap that drills in, the morph has taken the canvas; the layers
    // are rebuilt when it settles.
    if (!morphing()) { view.setLayers(layers()); view.render(); }
  };
  for (const t of ["pointerup", "pointercancel", "pointerleave"]) canvas.addEventListener(t, unpress);

  function clickOn(f) {
    pendingPin = null;
    if (!focus) {
      if (f && f.properties.state) focusState(f.properties.state);
      return;
    }
    // A seat with no election this year sits inside the state: a click on
    // it is neither a district nor the way out.
    if (inert(f)) return;
    // Inside a state, the background is the way out -- once the view is back
    // at the whole state; zoomed in, it first returns to the whole state.
    if (!f) {
      const al = atLargeCd(focus);
      zoomedCd = null; zoomedUnit = null;
      noteDistrict();
      if (view.transform.k > 1.05 && !al) view.animateTo(d3.zoomIdentity);
      else unfocus();
      return;
    }
    // A tap on a district pins it in the readout and zooms to it:
    // Philadelphia's House districts are a few pixels each at the size of the
    // state. A county only pins -- a presenter reads county after county
    // without the map jumping -- and a second tap on it zooms.
    const again = tierWord(f.properties.tier) === "district" ||
      (pinned && String(pinned.properties.id) === String(f.properties.id));
    // From the right panel the feature is that panel's; pin this panel's
    // feature with the same id, and read the place out by id either way.
    pinned = featureById(f.properties.id);
    pinnedAt = f.properties.id;
    showReadout(pinned, f.properties.id);
    if (split) split.highlight(f.properties.id);
    if (again && pinned) {
      // A legislative district zoomed to is a link's district too
      // (wall-shell's #pa/state-house/105): its own id, "PA-105", "PA-S05".
      zoomedCd = pinnedCd() || (DISTRICT_TIERS.has(pinned.properties.tier) ? String(pinned.properties.id) : null);
      // In a statewide race, the unit zoomed to brings in the precincts
      // (pctNear): a county, or the precinct tapped twice inside one.
      zoomedUnit = String(pinned.properties.id);
      // A zoom in starts at the full frame: a flag left over from the last
      // state's zoom (the drill out runs while zoom events are ignored) read
      // that first frame as a return home and dropped the pin -- WV-012
      // after PA-S04 zoomed in with no district (November 11).
      zoomedAway = false;
      // The pieces (and the Circles row with them) come in now, not at the
      // end of the zoom. Settle the menus first and, at the state's own
      // frame, the fit they leave: otherwise fitWatch refits the projection
      // on the zoom's first frame, under a target worked from the old fit,
      // and the district lands off to one side (the user, November 9: "it
      // seems to be shrinking the map towards the left").
      view.setLayers(layers());
      syncButtons();
      const t = view.transform;
      if (t.k === 1 && t.x === 0 && t.y === 0 && !morphing() && boxesSig() !== fitSig) refit();
      zoomClear(pinned);
    }
    noteDistrict();
  }

  /** A shape zoomed to fills the room the menus (above) and the legend and
   *  control bar (below) leave, rather than the whole pane with its top
   *  under the menus and its foot under the legend. On a phone the legend
   *  sits over the bar; on a desktop they share the bottom edge, and the
   *  docked card at the top left is kept clear too. */
  function zoomClear(f, settle = true) {
    const W = pane.clientWidth, H = pane.clientHeight;
    const phone = narrow();
    // The Circles row, and the legend's line for the pieces, come in with the
    // pieces this zoom brings: their room too.
    const coming = !piecesShown && piecesWanted();
    const y0 = topInset() + 4 + (coming && circlesBtn.hidden ? shapesBtn.offsetHeight + 6 : 0);
    const legTop = legendBox ? legendBox.y - (coming ? 16 * (theme().scale || 1) : 0) : H;
    const barTop = !stripOver() || !stripBox.offsetHeight ? H : stripBox.offsetTop;
    const y1 = (phone ? (legendBox ? legTop : barTop) : Math.min(legTop, barTop)) - 4;
    let lx = 8;
    if (!phone && tip.style.display !== "none" && tip.dataset.mode === "dock" && tip.offsetWidth) {
      const r = tip.offsetLeft + tip.offsetWidth + 8;
      if (W - r - 8 >= 0.55 * W) lx = r;
    }
    const rx = W - 8;
    const [[x0, by0], [x1, by1]] = d3.geoPath(view.projection).bounds(f);
    if (!(x1 > x0 && by1 > by0 && y1 > y0)) return;
    const fill = phone ? 0.92 : 0.85;
    const k = Math.min(60, fill * Math.min((rx - lx) / (x1 - x0), (y1 - y0) / (by1 - by0)));
    const t = d3.zoomIdentity.translate((lx + rx) / 2, (y0 + y1) / 2).scale(k).translate(-(x0 + x1) / 2, -(by0 + by1) / 2);
    const cur = view.transform;
    if (!settle && Math.abs(cur.k - t.k) < 0.01 * t.k && Math.abs(cur.x - t.x) < 2 && Math.abs(cur.y - t.y) < 2) return;
    view.animateTo(t, settle ? 650 : 250);
    // Once there, the menus and the legend have what this zoom brought (the
    // Circles row, the pieces' legend line): fitted again to the room they
    // really leave, if that moved.
    if (settle) setTimeout(() => { if (pinned === f && focus) zoomClear(f, false); }, 720);
  }

  /* Back at the whole state from a zoom, by any road -- the shell's Esc
   * (home(): an animateTo the map is not told about), a wheel or pinch out,
   * a background tap -- the pick goes with it: every district drawn again,
   * the aside on the state, the link back to #nc (the user, November 10:
   * Esc from NC-03 left that district alone on the map and in the aside).
   * Only on arriving there from a zoom, so a zoom in, which starts at the
   * full frame, keeps the district it is going to. */
  let zoomedAway = false;           // zoomed in since the view was last at the full frame
  function unpinAtHome(t) {
    if (t.k > 1.05) zoomedAway = true;
    const home = t.k <= 1.001 && Math.abs(t.x) < 1 && Math.abs(t.y) < 1;
    if (!home) return;
    const was = zoomedAway;
    zoomedAway = false;
    if (!was || !focus || link || atLargeCd(focus)) return;
    if (!zoomedCd && !zoomedUnit && !(pinned && DISTRICT_TIERS.has(pinned.properties.tier))) return;
    pinned = null; pinnedAt = null; zoomedCd = null; zoomedUnit = null;
    if (split) split.highlight(null);
    view.setLayers(layers());
    syncButtons();
    showReadout(null);
    noteDistrict();
  }

  view.on("zoom", (t) => {
    // The zoom reset that lands while a drill settles is not a zoom: the
    // layers stay put away until apply (see startMorph).
    if (morphing()) return;
    unpinAtHome(t);
    // The county hairlines appear only once zoomed enough to tell them apart,
    // so the layer list changes with the transform.
    const wasPieces = piecesShown, wasPct = pctShown;
    const wasWhole = natWhole;
    natWhole = !focus && stateLevel() && view.transform.k < STATE_UNITS_K;
    view.setLayers(layers());
    // Districts give way to their county pieces (and back) at PIECE_K, and
    // a statewide map's whole states to their counties at STATE_UNITS_K.
    if (wasWhole !== natWhole || wasPieces !== piecesShown || wasPct !== pctShown) view.render();
    syncButtons();
    // Pan and zoom are shared: the panels are one map shown twice. Both are
    // fitted to the same features in panes of the same size, so a transform
    // means the same place in both.
    if (syncing) return;
    if (link) link.zoom(t);
    else if (split) split.followZoom(t);
  });

  function followZoom(t) {
    syncing = true;
    try { view.setZoomTransform(t); } finally { syncing = false; }
  }

  /* ----------------------------------------------------------------- boot */

  /* Compare to: the most recent other election that can be compared, until
   * someone picks one. President 2024 compared with itself left Swing and
   * Turnout greyed out until 2020 was chosen by hand; House 2026 compared
   * with a county file left them greyed out too. A choice made by hand
   * stands, unless it is the very thing on the map. */
  function autoBaseline() {
    const own = raceId || (stateLevel() || districtMode() ? modeKey : subject());
    if (!baselineAuto && baselineKey !== own) return;
    const year = (k) => Number((/(\d{4})/.exec(k) || [])[1] || 0);
    // Never a later election, nor one with no votes yet: Pennsylvania's
    // 2024 president beside its staged 2026 governor compares with zeros.
    // Asked without loading each candidate (votesIn); the pick loads when
    // it is drawn.
    const counted = (k) => !store.race(k) || votesIn(k, store.race(k));
    // A state's presidential file and the national one are one election.
    const r = raceOf(own);
    const same = (k) => k === own || (r && r.office === "president" && k === `pres-${year(own)}`);
    // A chamber compares with an election of the same seats: Pennsylvania's
    // 2026 Senate (the even districts) with 2022, not 2024's odd half.
    const seatsOf = (k) => {
      const d = store.results(k), x = raceOf(k);
      return new Set(d ? (d.units || []).map((u) => String(u.id)) : x && x.up ? x.up : []);
    };
    const mine = r && LEGISLATURE.has(r.office) ? seatsOf(own) : null;
    const overlaps = (k) => !mine || [...seatsOf(k)].some((id) => mine.has(id));
    const pick = baselineOptions().filter((o) => o.ok && !same(o.key) && overlaps(o.key) &&
        (!year(own) || year(o.key) <= year(own)) && counted(o.key))
      // Same year: the presidential file, the one every state has.
      .sort((a, b) => year(b.key) - year(a.key) || /^pres-/.test(b.key) - /^pres-/.test(a.key))[0];
    if (pick) baselineKey = pick.key;
  }

  function changed() {
    kindsMemo = null;
    cds2026 = null;
    autoBaseline();
    if (!reproject()) {
      view.setLayers(layers());
      view.render();
    }
    syncButtons();
    binsUpdate();
    syncStrip();
    showReadout(hovered || pinned);
    if (onState) onState(api.status());
  }

  /* At national zoom the House on the cartogram has a projection of its own
   * (cartoProj); everything else has the Albers composite. A change of mode
   * or shapes that crosses between them crossfades to the other, refitted. */
  function reproject() {
    if (focus || !geo || morphing()) return false;
    const want = cartoNational() ? cartoProj : natProj();
    if (view.projection === want) return false;
    const projB = fitClear(want, nationalFrame());
    view.transitionTo({ projection: projB, transform: d3.zoomIdentity, items: [],
                        apply: () => view.setLayers(layers()) });
    return true;
  }

  const api = {
    view,
    async load({ base = "." } = {}) {
      bundle = await loadBundle(base);
      api.adopt(bundle);
      return api;
    },
    /** Take geometry already loaded by another map app. */
    adopt(b) {
      bundle = b;
      if (!pollFirst) loadPollClose(b.base);
      const { counties, basemap, congress, congress26, house, holdovers } = b;
      ballots = new Map(Object.entries((b.candidates && b.candidates.races) || {}));
      pending = new Map();
      for (const r of (b.expected && b.expected.races) || []) {
        if (!LEGISLATURE.has(r.office)) continue;
        pending.set(r.race_id, { race_id: r.race_id, office: r.office, state: r.state, special: false,
                                 unit_tier: r.unit_tier || "district", candidates: [], pending: true,
                                 feed: r.feed, up: r.districts ? new Set(r.districts) : null });
      }
      expected = new Map();
      for (const r of (b.expected && b.expected.races) || []) {
        const k = `${String(r.race_id).slice(0, 4)} ${r.office} ${r.state}`;
        if (!expected.has(k)) expected.set(k, []);
        expected.get(k).push(r);
      }
      seatsUp = new Map();
      for (const s of (holdovers && holdovers.up) || []) {
        if (s.office && s.state) seatsUp.set(`${holdovers.cycle || "2026"} ${s.office} ${s.state}`, s);
      }
      redrawn = new Set(((holdovers && holdovers.house && holdovers.house.redrawn_for_2026) || {}).states || []);
      cds2026 = null;
      if (house && !store.baseline("house-2024")) store.setBaseline("house-2024", house);
      const name = Object.keys(counties).find((k) => k !== "__topo");
      geo = { counties: counties[name], towns: [], nation: basemap.nation,
              cds: congress.districts || [], cds26: (congress26 && congress26.districts) || [] };
      houseFeats = [];
      senateFeats = [];
      districtsByState = new Map();
      senatesByState = new Map();
      townsByState = new Map();
      cdsByState = groupByState(geo.cds);
      cds26ByState = groupByState(geo.cds26);
      // State outlines dissolved from the counties, not taken from the
      // basemap: the basemap's states carry no identity, and two files from
      // different Census releases do not agree on a shared border.
      const outlines = dissolveBy(counties, name, "state");
      stateFeatures = Object.values(outlines);
      countiesByState = groupByState(geo.counties);
      geo.countyIndex = indexBy(geo.counties);
      indexUnits();
      carto = null;
      cartoCells = { cd: null, cd26: null, house: null, senate: null };
      cartoFailed = false;
      places = null;
      // What this panel has asked for; what the other panel already loaded
      // is taken now.
      partsAsked = new Set();
      partsIn = new Set();
      for (const key of Object.keys(b.parts)) need(key);
      autoBaseline();
      view.setLayers(layers());
      /* The first frame is drawn after load() returns, not inside it. In
       * the default mode (President 2024) it builds every one of 3,144
       * county shapes, about a second, and the shell switches to House 2026
       * the moment load() returns, so that frame was thrown away -- and the
       * shell waited on it before fetching a single result (November 6).
       * A render from the shell meanwhile fits and draws on its own (the
       * view refits whenever its box or features are new). */
      setTimeout(() => {
        if (bundle !== b) return;
        view.resize();
        showReadout(hovered || pinned);
      }, 0);
      return api;
    },
    refresh,
    focusState,
    unfocus,
    /** Color variable: one of VARIABLES' keys. */
    setVariable(v) {
      if (!VARIABLES.some((x) => x.key === v)) return;
      variable = v;
      changed();
    },
    /** National race mode: one of status().raceModes' keys. Inside a state
     *  the state's race follows it, as a click from the national map would. */
    setRaceMode(key) {
      if (!raceModes().some((m) => m.key === key)) return;
      modeKey = key;
      hovered = null;
      pinned = null; pinnedAt = null; zoomedCd = null; zoomedUnit = null;
      if (focus) raceId = raceFor(focus);
      raceAuto = true;
      changed();
      // Onto the House inside an at-large state: its district, as going in does.
      const al = atLargeCd(focus);
      if (al) setTimeout(() => { if (atLargeCd(focus) === al && !zoomedCd) api.pinDistrict(al); }, 250);
    },
    // The shell's name for it.
    setNationalRace(key) { api.setRaceMode(key); },
    /** The national race mode's key, for presets. */
    nationalRace() { return modeKey; },
    exportSVG,
    exportBlocked,
    setRace(id) {
      raceId = id || null;
      raceAuto = false;
      pinned = null; pinnedAt = null; zoomedCd = null; zoomedUnit = null;
      // The tier can change with the race -- a Massachusetts presidential
      // file draws towns where the baseline drew counties -- so the layer
      // list is rebuilt, not just recolored.
      changed();
    },
    setBaseline(key) {
      baselineKey = key;
      baselineAuto = false;
      // Swing may have just become available or impossible, and the shell
      // owns that control.
      changed();
    },
    /** Shapes for the House and the legislatures: "cartogram", "lines" (the
     *  race's own lines) or "lines2024" (House 2026 on the 2024 lines). */
    setShapes(v) {
      if (v === "lines2024") v = "lines";           // no longer offered
      if (!["cartogram", "lines"].includes(v)) return;
      shapes = v;
      try { localStorage.setItem("mw.shapes", shapes); } catch (_) { /* private window */ }
      changed();
    },
    shapes() { return shapesNow(); },
    /** Seats in bins (true) or on the map (false), where the view has a chamber. */
    setTip(on) {
      tipOn = !!on;
      try { localStorage.setItem("mw.tip", tipOn ? "on" : "off"); } catch (_) { /* private window */ }
      updateTip();
      if (split) split.setTip(on);
    },
    tip() { return tipOn; },
    /** true or "bins": the bins; "hist": the histogram; false: the map. */
    setBins(on) {
      if (!on) { binsClose(); return; }
      const how = on === "hist" ? "hist" : "bins";
      if (!bins.on || bins.out) binsOpen(how); else if (bins.mode !== how) binsSwitch(how);
    },
    bins() { return bins.on && !bins.out; },
    /** The squares in the bins, for checks: { id, bin, rank, x, y, muted }. */
    binItems() {
      return bins.on ? bins.items.map((it) => ({ id: it.id, bin: it.bin, rank: it.rank, x: it.tx, y: it.ty, s: it.ts,
        share: it.share ?? null, end: it.end || null, muted: !!it.muted, mode: bins.mode,
        st: it.st || null, redrawn: !!it.redrawn })) : [];
    },
    /** The histogram's median seat and chamber vote, for checks. */
    binsMedian() {
      const L = bins.on && bins.layout;
      if (!L || L.kind !== "hist") return null;
      const M = L.median, V = L.vote;
      return { median: M && { id: M.it.id, short: seatShort(M.it), share: M.it.share ?? null, side: M.side, need: M.need, n: M.n,
                              none: M.none, partial: M.partial, value: medianValue(M) },
               vote: V && { name: V.name, share: V.share, label: marginLabel(2 * V.share - 100) } };
    },
    /** The boards' seat count (data/seats.js), for the bins. Optional: the
     *  shell's own is found at window.wall.seats without it. */
    useSeats(s) { seatsIn = s; changed(); },
    /** Map labels (state letters, district numbers, city names), remembered. */
    setLabels(on) {
      labelsOn = !!on;
      try { localStorage.setItem("mw.labels", labelsOn ? "on" : "off"); } catch (_) { /* private window */ }
      view.render();
      if (split) split.setLabels(on);
    },
    labels() { return labelsOn; },
    /** The canvas legend, on by default; a preset may want a clean map. */
    setLegend(on) { legendOn = !!on; view.render(); if (split) split.setLegend(on); },

    /* ---------------------------------------------------- split screen */

    /**
     * Split screen (DESIGN.md §2.1): a second map beside this one, same
     * geography, its own race mode, race, variable and baseline. On is
     * `setSplit(true)` or `setSplit({ raceMode, variable })`; off is
     * `setSplit(false)`. Focus, pan, zoom and the pointer are shared; the
     * readout shows this panel's reading with the right panel's under it.
     * The right panel's controls are the same methods on `app.pane("right")`.
     */
    setSplit(on) {
      if (!on) {
        if (!split) return;
        split.destroy();
        split = null;
        titleOn = false;
        pane.style.right = "0";
        pane.style.bottom = "0";
        view.render();
        showReadout(hovered || pinned);
        if (onState) onState(api.status());
        return;
      }
      if (!bundle) return;
      const opts = typeof on === "object" ? on : {};
      if (!split) {
        const c2 = document.createElement("canvas");
        c2.style.cssText = "position:absolute;inset:0;display:block;touch-action:none";
        pane.parentNode.appendChild(c2);
        const notify = () => { showReadout(hovered || pinned); if (onState) onState(api.status()); };
        split = createMapApp({
          stage, canvas: c2, readout: null, store, onState: notify,
          link: {
            hover: (id) => { highlight(id); showReadout(hovered || pinned, id ?? undefined); },
            click: (f) => clickOn(f),
            zoom: (t) => followZoom(t),
          },
        });
        titleOn = true;
        layoutSplit();
        split.adopt(bundle);
        split.setLegend(legendOn);
        // The right panel picks its own comparison unless one was chosen here.
        if (!baselineAuto) split.setBaseline(baselineKey);
        // Two races is the usual question, so the right panel opens on a
        // different one: 2024 president beside anything else, Senate 2024
        // beside the president.
        split.setRaceMode(modeKey === "pres-2024" ? "senate-2024" : "pres-2024");
        split.setVariable(variable);
        if (focus) split.focusState(focus);
      }
      if (opts.raceMode) split.setRaceMode(opts.raceMode);
      if (opts.variable) split.setVariable(opts.variable);
      if (opts.baseline) split.setBaseline(opts.baseline);
      view.render();
      showReadout(hovered || pinned);
      if (onState) onState(api.status());
    },
    /** "left" is this app, "right" the split panel (or null when unsplit). */
    pane(which) { return which === "right" ? split : api; },
    get split() { return split; },
    /** Removes a split panel's DOM; its owner calls it. */
    destroy() {
      view.cancelAnimations();
      pane.remove();
    },
    highlight,
    followZoom,
    paneTitle,
    /** This panel's readout for a unit id, for the other panel's readout. */
    /** Pin and zoom to a district of the state in focus, exactly as a tap
     *  on it does (wall-shell's #nc-05 links). False if it is not a
     *  district drawn here. */
    pinDistrict(id) {
      // null: no district (the hash back from #nc-05 to #nc). Unpinned and
      // zoomed back to the whole state, as a background tap does, but the
      // state stays in focus. True if there was one to clear.
      if (!id) {
        pendingPin = null;
        if (!focus) return false;
        // An at-large state has no view of its own to go back to.
        if (atLargeCd(focus)) { unfocus(); return true; }
        const had = !!(pinned || zoomedCd);
        pinned = null; pinnedAt = null; zoomedCd = null; zoomedUnit = null;
        if (split) split.highlight(null);
        view.setLayers(layers());
        syncButtons();
        showReadout(null);
        const t = view.transform;
        if (t.k !== 1 || t.x !== 0 || t.y !== 0) view.animateTo(d3.zoomIdentity);
        else view.render();
        noteDistrict();
        return had;
      }
      const want = String(id).toUpperCase();
      // Not in its state yet (a link opened on a fresh load, where the drill
      // lands after the caller's wait): held, and pinned when focus gets
      // there. False now; onState reports the district once it is pinned.
      // A House seat ("NC-05", "AK-AL") or a legislative one ("PA-105",
      // "PA-S05"; the shapes pad to "PA-005", so matched by number).
      if (!focus || !want.startsWith(`${focus}-`)) {
        pendingPin = /^[A-Z]{2}-(S?\d{1,3}|AL)$/.test(want) ? want : null;
        return false;
      }
      pendingPin = null;
      const norm = (x) => String(x).toUpperCase().replace(/^([A-Z]{2})-(S?)0*(\d+)$/, "$1-$2$3");
      const key = norm(want);
      const f = view.getLayers().flatMap((x) => x.features || [])
        .find((x) => x.properties && DISTRICT_TIERS.has(x.properties.tier) && norm(x.properties.id) === key);
      if (!f || inert(f)) return false;
      clickOn(f);
      return true;
    },
    readoutFor(id) {
      return readoutHTML(featureById(id))
        .replace(/<h2>/g, '<h3 style="margin:0 0 8px;font-size:16px">')
        .replace(/<\/h2>/g, "</h3>");
    },
    status() {
      const m = mode();
      return {
        focus, raceId, variable, baselineKey,
        // The district pinned and zoomed to ("NC-05"), or null (shareable links).
        district: districtNow(),
        raceMode: m.key,
        raceModeLabel: m.label,
        raceModes: raceModes().map((x) => ({
          key: x.key, label: x.label, office: x.office, cycle: x.cycle,
          statewide: x.statewide, districts: !!x.districts, states: x.states, reporting: x.reporting,
          noFeed: x.noFeed, total: x.total, staged: x.staged, waiting: x.waiting,
          noLive: x.noLive, summary: x.summary })),
        variables: VARIABLES.map((x) => ({
          key: x.key, label: x.label,
          available: variableAvailable(x.key), title: variableNote(x.key) })),
        // House 2026 draws each district's own race, not house-2024, which
        // it borrows only for its shapes.
        subject: districtMode() || blankState() ? null : subject(),
        // No race for the tab's office here (blankState): the Race menu says so.
        blank: blankState(),
        districts: districtMode(),
        tier: focus ? tierOf(focus) : stateLevel() ? "state" : (store.baselineTier(drawKey()) || "county"),
        swingAvailable: variableAvailable("swing"),
        baselineLabel: store.baselineLabel(baselineKey),
        baselineOptions: baselineOptions(),
        units: focus ? unitsIn(focus) : [],
        races: focus ? store.racesIn(focus).filter((r) => store.hasResults(r.race_id))
          .concat([...pending.values()].filter((r) => r.state === focus && !store.hasResults(r.race_id))) : [],
        legend: legendOn,
        title: paneTitle(),
        split: split ? { on: true, ...pick(split.status()) } : { on: false },
      };
    },
  };

  /* What this race can be compared against: every loaded baseline file, plus
   * every other loaded race in the same state. Tier mismatches are offered
   * but marked, because "no county baseline for a town" is worth seeing
   * rather than silently omitting. At national zoom in a statewide mode any
   * baseline file will do: it is summed to states. */
  function baselineOptions() {
    const subj = subject();
    // A pending legislature race has no file yet, so its tier is its own.
    const tier = store.baselineTier(subj) || (raceOf(subj) && raceOf(subj).unit_tier) || "county";
    const atState = stateLevel();
    const legSubj = raceOf(subj) && LEGISLATURE.has(raceOf(subj).office) ? raceOf(subj) : null;
    const out = store.baselineKeys().map((k) => ({
      key: k, label: store.baselineLabel(k),
      // 2024 presidential compares by district too (presCd), on the House maps.
      ok: atState || store.baselineTier(k) === tier || (k === "pres-2024" && (tier === "cd" || districtMode()) && presCd !== false) ||
        // And by legislative district where data/district_pres.js has the state.
        (k === "pres-2024" && !!legSubj && legPresState(legSubj.state)),
    }));
    if (focus) {
      for (const r of store.racesIn(focus)) {
        if (r.race_id === raceId || !store.hasResults(r.race_id)) continue;
        out.push({ key: r.race_id, label: store.baselineLabel(r.race_id),
                   ok: (r.unit_tier || "county") === tier });
      }
    }
    return out;
  }

  /* Side by side when the stage is wider than tall, stacked when it is not:
   * a portrait wall or a phone gets two maps it can still read. */
  function layoutSplit() {
    if (!split) return;
    const r = stage.getBoundingClientRect();
    const across = r.width >= r.height;
    pane.style.right = across ? "50%" : "0";
    pane.style.bottom = across ? "0" : "50%";
    const p2 = split.paneEl;
    p2.style.left = across ? "50%" : "0";
    p2.style.top = across ? "0" : "50%";
    p2.style.borderLeft = across ? "1px solid var(--rule)" : "0";
    p2.style.borderTop = across ? "0" : "1px solid var(--rule)";
  }
  if (!link && window.ResizeObserver) new ResizeObserver(() => layoutSplit()).observe(stage);

  api.paneEl = pane;
  return api;
}

/** What the shell needs of the right panel's status, without its unit list. */
function pick(st) {
  const { focus, raceId, variable, baselineKey, raceMode, raceModeLabel, variables,
          subject, tier, baselineOptions, races, title } = st;
  return { focus, raceId, variable, baselineKey, raceMode, raceModeLabel, variables,
           subject, tier, baselineOptions, races, title };
}
