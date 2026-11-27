// The route ledger: which route each pair of looks the shipped playlists walk takes, recorded in test/route-ledger.json so no
// route changes for a shipped pair unreviewed, and so every route the chooser can take is one some shipped pair takes or is named
// below as reached by none. A route no shipped pair takes is code nothing shipped shows: it gets a look that takes it, or it goes.
//
// The chooser is the engine's own transitionTo, run over a hub with no GPU: the outgoing look's grove is grown and uploaded through
// a GL that stores nothing (its leaf counts, carpet and faithful leaves are the ones the engine holds), and each long route's begin
// accepts, so the first route the chooser starts is the one it takes. The kind is named as the pixel harness names it
// (test-gl/harness.html), with the litter rise's flavour. Pairs are adopt's (test-gl/adopt-lib.mjs, playlistPairs): each once,
// the last item back to the first. Fidelity and playback keys are not resolved for a device (the engine's resolveTarget).
//
// Run: `nix run .#test -- test/route-ledger.test.js`. After a reviewed change, rewrite the record:
// `RECORD_ROUTES=1 nix run .#test -- test/route-ledger.test.js`.
import { test, expect } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { DEFAULTS, migrateLegacy } from "../engine/komorebi-params.js";
import { makeTransitions } from "../engine/transitions/komorebi-transitions.js";
import { restTrans } from "../engine/transitions/komorebi-routes.js";
import { makeGrove } from "../engine/canopy/komorebi-grove.js";
import { PLAYLISTS, PRESETS } from "../presets.js";
import { styleOf } from "../editor/playlists.js";
import { playlistPairs } from "../test-gl/adopt-lib.mjs";

const RECORD_FILE = "test/route-ledger.json";
const LONG_ROUTES = ["sceneFade", "leafTravel", "seasonTravel", "litterRise", "groveTravel"];

// Every kind the chooser can name, as the harness names them, the litter rise split by its flavour.
const KINDS = ["groveTravel", "litterRise", "litterFall", "shadowRise", "shadowFall", "seasonTravel", "leafTravel", "sceneFade",
  "viewpoint", "grove crossfade", "background fade", "dissolve", "season morph", "density morph", "grove morph", "live morph"];
// The kinds no shipped pair takes, and what reaches them instead.
const UNSERVED = {
  groveTravel: "test/grove-travel.test.js: the fall fixture (test-gl/fixtures/fall-look-up.json) and park 2",
  litterRise: "test/transitions.test.js: the fall fixture (test-gl/fixtures/fall-look-up.json) rising to look up",
  litterFall: "test/transitions.test.js: the descent fixture (test-gl/fixtures/look-up-fall.json), look up down to the fall",
  viewpoint: "test/transitions.test.js: one woodless layered grove turned between its floor and its sky",
};

// A GL that stores nothing: a buffer keeps its data, everything else is an empty object (test/spring.test.js grows a grove the same way).
const gl = new Proxy({}, { get(t, name) {
  if (typeof name !== "string") return undefined;
  return (...a) => {
    if (name === "createBuffer") return { data: null };
    if (name === "bindBuffer") { t.cur = a[1]; return undefined; }
    if (name === "bufferData") { if (t.cur) t.cur.data = a[1]; return undefined; }
    return {};
  };
} });

const lookOf = (name) => ({ ...DEFAULTS, ...migrateLegacy(PRESETS[name]) });

// The kind transitionTo starts from `from` toward `to`, as the harness reads it off the transition state.
function routeKind(from, to, style) {
  const noop = () => {};
  const params = lookOf(from);
  const faithfulOn = () => params.faithful_canopy && (params.receiver | 0) !== 2 && !params.sky_view;
  const hub = { gl, params, MAX_TEX: 16384, quadBuf: {}, faithfulOn, occ: {}, faith: {}, sky: { start: [], count: [] },
    trans: { ...restTrans(), dur: 1 }, groveIn: null, crossW: 0,
    warnCut: noop, regenSource: noop, resetPerf: noop, bake: noop, regenCanopy: noop, rebuildAll: noop, sizeLayers: noop,
    installGrove: noop, freeGrove: noop, buildTargetGrove: () => ({}), motionActive: () => false };
  const g = makeGrove(hub).buildGrove(null, {});
  hub.grove = g; hub.hier = g.hier; hub.layerVAO = g.layerVAO;   // the engine's setViews
  hub.routes = Object.fromEntries(LONG_ROUTES.map((name) => [name, { name, begin: noop, end: noop, retarget: noop }]));
  makeTransitions(hub).transitionTo(PRESETS[to], { duration: 1, style });
  const t = hub.trans;
  if (t.route?.name === "litterRise") return t.shadowRise ? "shadowRise" : t.litterFall ? "litterFall" : t.shadowFall ? "shadowFall" : "litterRise";
  return t.route?.name ?? (t.viewpoint ? "viewpoint" : t.crossfade ? "grove crossfade" : t.backgroundFade ? "background fade"
    : t.structDiff ? "dissolve" : t.seasonMorph ? "season morph" : t.densityMorph ? "density morph" : t.canopyMorph ? "grove morph" : "live morph");
}

// The arriving item's style, from the first playlist that walks the pair.
function styleFor(from, to) {
  for (const pl of Object.values(PLAYLISTS)) {
    const names = pl.items.map((it) => (typeof it === "string" ? it : it.look));
    const i = names.findIndex((n, k) => n === from && names[(k + 1) % names.length] === to);
    if (i >= 0) { const it = pl.items[(i + 1) % names.length]; return styleOf(typeof it === "string" ? {} : it); }
  }
  return "morph";
}

const ledger = Object.fromEntries(KINDS.map((k) => [k, []]));
for (const [from, to] of playlistPairs(PLAYLISTS, PRESETS)) {
  const kind = routeKind(from, to, styleFor(from, to));
  if (!ledger[kind]) ledger[kind] = [];
  ledger[kind].push(`${from} → ${to}`);
}
if (process.env.RECORD_ROUTES) writeFileSync(RECORD_FILE, `${JSON.stringify(ledger, null, 2)}\n`);
const RECORD = JSON.parse(readFileSync(RECORD_FILE, "utf8"));

test("every shipped pair takes the route the ledger records for it", () => {
  expect(ledger).toEqual(RECORD);
});

test("the chooser names no kind the ledger does not list", () => {
  expect(Object.keys(ledger).filter((k) => !KINDS.includes(k))).toEqual([]);
});

test("every kind is taken by a shipped pair, or is named as reached by none", () => {
  const unserved = KINDS.filter((k) => ledger[k].length === 0);
  expect(unserved.filter((k) => !(k in UNSERVED)), "a kind no shipped pair takes: give it a look, or remove it").toEqual([]);
  expect(Object.keys(UNSERVED).filter((k) => !unserved.includes(k)), "named as reached by none, but a shipped pair takes it").toEqual([]);
});
