// ============================================================================
// Arboretum is the place the editor stores presets, local or online (arboretum.js). It lives in the editor and nowhere else: its
// code must never be in an engine module or a bundle a stranger embeds. And it asks the network for nothing it was not asked
// for: off komorebi.eljojo.net and arboretum's dev host it runs local-only, and the one thing that reaches out is a link the
// person opened. Each claim is a test, like maze.test.js's "nothing ships": a leak fails silently otherwise, because a bundle
// that carries dead code still renders.
// ============================================================================
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "../embed-build.mjs";
import { api } from "../editor/arboretum-api.js";
import { getStored, getState, getMirror, MIRROR_KEY, mount, setMirror, setState, setStored } from "../editor/arboretum.js";
import { emptyMirror, enqueue, parseHash, starValue } from "../editor/playlists.js";
import * as model from "../editor/playlists.js";

const HOME = ["morning 2", "afternoon 5b", "morning 3"];   // the three-look set the homepage loads
const engine = () => [...readdirSync("engine", { recursive: true }).filter((f) => f.endsWith(".js")).map((f) => `engine/${f}`), "komorebi.js", "komorebi.global.js", "presets.js", "macros.js"];

test("nothing ships: no engine module, bundle shim, preset or macro names arboretum", () => {
  for (const f of engine()) expect(/arboretum/i.test(readFileSync(f, "utf8")), f).toBe(false);
});

test("the wire is reached through arboretum.js alone: only arboretum.js imports arboretum-api.js", () => {
  const files = [...readdirSync("."), ...["test", "editor", "engine"].flatMap((d) => readdirSync(d, { recursive: true }).map((f) => `${d}/${f}`))];
  for (const f of files.filter((f) => /\.(js|mjs)$/.test(f) && !/(^|\/)arboretum(-api)?(\.test)?\.js$/.test(f))) {
    for (const line of readFileSync(f, "utf8").split("\n"))
      if (/^\s*(import|export)\b/.test(line) && /['"]\.{1,2}\/(?:[\w-]+\/)*arboretum-api(\.js)?['"]/.test(line)) throw new Error(`${f} imports the wire: ${line.trim()}`);
  }
});

test("the editor's gate to the preset store is a module with mount(host)", () => {
  expect(typeof mount).toBe("function");
});

// ---- the tiers: local always, read from any origin on request, the session only where detect says yes ----
beforeEach(() => {
  let store = {};
  globalThis.localStorage = {
    getItem: (k) => (k in store ? store[k] : null),
    setItem: (k, v) => { store[k] = String(v); },
    removeItem: (k) => { delete store[k]; },
    clear: () => { store = {}; },
  };
});
const at = (hostname, pathname = "/index.html") => ({ hostname, pathname, origin: `https://${hostname}` });
const host = { params: {}, rows: {}, active: () => "local", value: () => "", sync() {}, select() {}, go() {}, reload() {}, activate() {}, show() {}, advancedShown: () => false };
const spy = (answer) => {
  const calls = [];
  return { calls, fetchImpl: async (url, init) => { calls.push({ url, init }); return new Response(JSON.stringify(answer), { status: 200 }); } };
};

const originalDocument = globalThis.document, originalWindow = globalThis.window;
afterEach(() => {
  globalThis.document = originalDocument;
  globalThis.window = originalWindow;
});
const json = (body) => new Response(JSON.stringify(body));
// Only the DOM boundary is stubbed: session checks, storage and upload plans run through the real controller.
async function session(fetchImpl, extra = {}) {
  const elements = [], events = {}, opened = [];
  const element = () => {
    const e = { style: {}, dataset: {}, listeners: {}, append() {}, after() {}, addEventListener(name, fn) { e.listeners[name] = fn; }, replaceChildren() {}, setAttribute() {} };
    elements.push(e);
    return e;
  };
  globalThis.document = { body: element(), createElement: element };
  globalThis.window = { addEventListener: (name, fn) => { events[name] = fn; }, open: (...args) => { opened.push(args); } };
  let synced;
  const h = { ...host, rows: { save: element(), tools: element() }, sync: () => synced?.(), ...extra };
  const a = mount(h, { loc: at("komorebi.eljojo.net"), fetchImpl });
  const origin = await a.ready;
  return { a, origin, elements, opened, start: () => new Promise((resolve) => { synced = resolve; a.advanced(); }), focus: () => events.focus() };
}

test("ready resolves to the origin detect named, which the page reads to show its arboretum links", async () => {
  const s = await session(async () => { throw new TypeError("Failed to fetch"); });
  expect(s.origin).toBe("https://komorebi.eljojo.net");
});

test("browsing a cloud playlist refreshes its presets without activating it", async () => {
  const activated = [];
  const s = await session(async () => json({ id: 7, name: "another list", owner: "ana", items: [playlistItem(2)] }),
    { activate: (list) => activated.push(list) });
  expect(await s.a.refreshList("arb:7")).toBe(true);
  expect(s.a.view().playlists[7].items[0].preset_id).toBe(2);
  expect(activated).toEqual([]);
});

test("a different account cannot upload the previous account's waiting saves", async () => {
  setState({ v: 1, me: { username: "alice" }, origin: {}, playlists: {} });
  setMirror(enqueue(emptyMirror(), { kind: "preset", path: "/api/presets", body: { name: "alice's look", params: { exposure: 99 } } }));
  let user = "bob";
  const writes = [];
  const s = await session(async (url, init) => {
    if (url.endsWith("/api/me")) return json({ username: user });
    if (init.method === "POST") { writes.push(user); return json({ id: 17, version: 1, owner: user }); }
    if (url.includes("/api/presets?")) return json({ presets: [] });
    if (url.includes("/api/playlists?")) return json({ playlists: [] });
    throw new Error(`unexpected ${url}`);
  });
  await s.start();
  expect(writes).toEqual([]);
  expect(getMirror().queue).toHaveLength(1);
  expect(s.a.view().playlists.unc.items).toEqual([]);
  user = "alice";
  await s.focus();
  expect(writes).toEqual(["alice"]);
  expect(getMirror().queue).toEqual([]);
});

test("the sign-in button opens arboretum's login page, under /arboretum", async () => {
  const s = await session(async () => { throw new TypeError("Failed to fetch"); });
  s.elements.find((e) => e.className === "arb-cta").listeners.click();
  expect(s.opened).toEqual([["https://komorebi.eljojo.net/arboretum/login", "_blank", "noopener"]]);
});

test("signing out preserves the owner of legacy waiting saves", async () => {
  setState({ v: 1, me: { username: "alice" }, origin: {}, playlists: {} });
  setMirror(enqueue(emptyMirror(), { kind: "preset", path: "/api/presets", body: { name: "waiting", params: {} } }));
  let user = null;
  const writes = [];
  const s = await session(async (url, init) => {
    if (url.endsWith("/api/me")) return user ? json({ username: user }) : new Response("{}", { status: 401 });
    if (init.method === "POST") { writes.push(user); return json({ id: 17, version: 1 }); }
    return json(url.includes("/api/presets?") ? { presets: [] } : { playlists: [] });
  });
  await s.start();
  expect(getMirror().queue[0].owner).toBe("alice");
  user = "bob";
  await s.focus();
  expect(writes).toEqual([]);
  expect(getMirror().queue).toHaveLength(1);
});

test("failed ownership persistence cannot reassign a legacy queue on the next check", async () => {
  setState({ v: 1, me: { username: "alice" }, origin: {}, playlists: {} });
  setMirror(enqueue(emptyMirror(), { kind: "preset", path: "/api/presets", body: { name: "waiting", params: {} } }));
  const set = localStorage.setItem;
  localStorage.setItem = (k, v) => { if (k === MIRROR_KEY) throw new Error("quota"); set(k, v); };
  const writes = [];
  const s = await session(async (url, init) => {
    if (url.endsWith("/api/me")) return json({ username: "bob" });
    if (init.method === "POST") { writes.push("bob"); return json({ id: 17, version: 1 }); }
    return json(url.includes("/api/presets?") ? { presets: [] } : { playlists: [] });
  });
  await s.start();
  expect(s.a.signedIn()).toBe(false);
  localStorage.setItem = set;
  await s.focus();
  expect(writes).toEqual([]);
  expect(getMirror().queue[0].owner).toBe("alice");
});

test("a legacy queue with no known owner stays unsent across repeated session checks", async () => {
  setMirror(enqueue(emptyMirror(), { kind: "preset", path: "/api/presets", body: { name: "unknown owner", params: {} } }));
  const writes = [];
  const s = await session(async (url, init) => {
    if (url.endsWith("/api/me")) return json({ username: "bob" });
    if (init.method === "POST") { writes.push("bob"); return json({ id: 17, version: 1 }); }
    return json(url.includes("/api/presets?") ? { presets: [] } : { playlists: [] });
  });
  await s.start();
  await s.focus();
  expect(writes).toEqual([]);
  expect(getMirror().queue).toHaveLength(1);
});

test("an offline save rejected by storage reports failure without selecting a nonexistent waiting save", async () => {
  setState({ v: 1, me: { username: "alice" }, origin: {}, playlists: {} });
  const shown = [];
  const s = await session(async () => { throw new Error("offline"); }, { showCloud: (...args) => shown.push(args) });
  const set = localStorage.setItem;
  localStorage.setItem = (k, v) => { if (k === MIRROR_KEY) throw new Error("quota"); set(k, v); };
  const live = { exposure: 99 };
  await s.a.saveCloud("waiting", live);
  expect(shown).toEqual([]);
  expect(getMirror().queue).toEqual([]);
  expect(s.elements.find((e) => e.className === "arb-status").textContent).toMatch(/could not save.*storage/i);
  expect(live).toEqual({ exposure: 99 });
});

test("a persisted offline save is selected and bound to the current account", async () => {
  setState({ v: 1, me: { username: "alice" }, origin: {}, playlists: {} });
  const shown = [];
  const s = await session(async () => { throw new Error("offline"); }, { showCloud: (...args) => shown.push(args) });
  await s.a.saveCloud("waiting", { exposure: 99 });
  expect(getMirror().queue[0]).toMatchObject({ owner: "alice", body: { name: "waiting", params: { exposure: 99 } } });
  expect(shown).toEqual([["arb:unc", { seq: 1 }]]);
});

test("the editor keeps the selected preset across a mirror reorder, so saving updates that preset", () => {
  const one = { id: 1, version: 1, owner: "alice", name: "one", params: { exposure: 11 } };
  const two = { id: 2, version: 1, owner: "alice", name: "two", params: { exposure: 22 } };
  const m = { ...emptyMirror(), order: [1, 2], presets: { 1: one, 2: two } };
  let state = model.viewState({ origin: {}, playlists: {} }, m, "alice");
  const select = { value: "", appendChild() {} };
  const settings = { selected: {} };
  const source = readFileSync("editor/editor.js", "utf8");
  const body = source.slice(source.indexOf("function refreshPresetSelect("), source.indexOf("function syncPlaylistUI("));
  const refresh = new Function("presetSel", "presetSelects", "listEntries", "document", "settings", "activeList", "stateNow", "selectionAfter", "saveSettings", "syncPlayPreset", "syncPlaylistUI", "syncLookURL", "arb",
    `let listedState=null, listedActive=null; ${body}; return refreshPresetSelect;`)(
    select, [select], () => model.entries(state, {}, "arb:unc"), { createElement: () => ({}) },
    settings, () => "arb:unc", () => state, model.selectionAfter, () => {}, () => {}, () => {}, () => {});
  refresh("0");
  state = model.viewState({ origin: {}, playlists: {} }, model.mirrorSync(m, [two, one], {}, [], [], 1), "alice");
  refresh();
  expect(select.value).toBe("1");
  const plan = model.savePlan(state, {}, "arb:unc", select.value, one.params, "alice", null, () => "floor", "one");
  expect(plan.path).toBe("/api/presets/1/versions");
  expect(plan.body.params).toEqual(one.params);
  state = model.viewState({ origin: {}, playlists: {} }, model.mirrorSync(m, [two], {}, [], [], 2), "alice");
  refresh();
  expect(select.value).toBe("");
  expect(model.savePlan(state, {}, "arb:unc", select.value, one.params, "alice", null, () => "floor", "one").kind).toBe("preset");
  expect(model.lookState(state, {}, "arb:unc", "", one.params, "alice")).toEqual({ text: "", title: "" });
});

const playlistItem = (id, owner = "alice", dwell_s = id * 10) => ({ preset_id: id, version: 1, owner, name: `look ${id}`, params: { exposure: id }, dwell_s, crossfade_s: 2 });
const folderMirror = (items) => ({ ...emptyMirror(), playlists: [{ id: 7, owner: "alice", name: "folder", items }] });
const wireItems = (items) => items.map(({ preset_id, dwell_s, crossfade_s }) => ({ preset_id, dwell_s, crossfade_s }));

for (const navigate of [false, true]) {
  test(`a style write preserves ${navigate ? 'a later selection in another list' : 'the selected item across a server reorder'}`, async () => {
    setState({ v: 1, me: { username: 'alice' }, origin: {}, playlists: {} });
    const one = playlistItem(1), two = playlistItem(2);
    setMirror(folderMirror([one, two]));
    let active = 'local', value = '0', listed, finish;
    const s = await session(async (_url, init) => {
      if (init.method === 'PUT') {
        const items = JSON.parse(init.body).items;
        await new Promise((resolve) => { finish = resolve; });
        return json({ id: 7, owner: 'alice', items });
      }
      return json({ id: 7, owner: 'alice', items: [two, one] });
    }, { active: () => active, value: () => value, select: (v) => { value = v; },
      sync: () => { if (listed) value = model.selectionAfter(listed, s.a.view(), active, value); } });
    active = 'arb:7'; listed = s.a.view();
    const writing = s.a.setStyle('fade');
    while (!finish) await Promise.resolve();
    if (navigate) { active = 'local'; value = 'afternoon 7'; }
    finish(); await writing;
    expect(s.a.view().playlists[7].items.map((it) => [it.preset_id, it.style])).toEqual([[2, undefined], [1, 'fade']]);
    expect(value).toBe(navigate ? 'afternoon 7' : '1');
  });
}

test("removing after a concurrent reorder removes the displayed item, preserving unavailable entries", async () => {
  setState({ v: 1, me: { username: "alice" }, origin: {}, playlists: {} });
  const one = playlistItem(1), two = playlistItem(2), unavailable = { preset_id: 9, dwell_s: 40, crossfade_s: 7, unavailable: true };
  setMirror(folderMirror([one, two]));
  let active = "local";
  const writes = [];
  const s = await session(async (_url, init) => {
    if (init.method === "PUT") { const body = JSON.parse(init.body); writes.push(body.items); return json({ id: 7, owner: "alice", items: body.items }); }
    return json({ id: 7, owner: "alice", items: [two, unavailable, one] });
  }, { active: () => active, value: () => "0" });
  active = "arb:7";
  await s.a.remove();
  expect(writes).toEqual([wireItems([two, unavailable])]);
});

test("a move from the workspace's pane reorders a fresh copy, keeps the unavailable item, and the selection follows its look", async () => {
  setState({ v: 1, me: { username: "alice" }, origin: {}, playlists: {} });
  const one = playlistItem(1), two = playlistItem(2), three = playlistItem(3), unavailable = { preset_id: 9, dwell_s: 40, crossfade_s: 7, unavailable: true };
  setMirror(folderMirror([one, two, three]));
  let active = "local", value = "1";
  const writes = [];
  const s = await session(async (_url, init) => {
    if (init.method === "PUT") { const body = JSON.parse(init.body); writes.push(body.items); return json({ id: 7, owner: "alice", items: body.items }); }
    return json({ id: 7, owner: "alice", items: [one, unavailable, two, three] });
  }, { active: () => active, value: () => value, select: (v) => { value = v; } });
  active = "arb:7";
  await s.a.move(0, 2);
  expect(writes).toEqual([wireItems([two, unavailable, three, one])]);
  expect(value).toBe("0");   // the look you were on (two) now stands first
  await s.a.move(1, 1);
  expect(writes.length).toBe(1);   // in place: nothing is written
});

test("a times change from the pane writes that item's dwell or crossfade alone; outside a folder of yours nothing is written", async () => {
  setState({ v: 1, me: { username: "alice" }, origin: {}, playlists: {} });
  const one = playlistItem(1), two = playlistItem(2);
  setMirror(folderMirror([one, two]));
  let active = "local";
  const writes = [];
  const s = await session(async (_url, init) => {
    if (init.method === "PUT") { const body = JSON.parse(init.body); writes.push(body.items); return json({ id: 7, owner: "alice", items: body.items }); }
    return json({ id: 7, owner: "alice", items: [one, two] });
  }, { active: () => active, value: () => "0" });
  await s.a.setTimes(1, { dwell_s: 90 });
  expect(writes).toEqual([]);                  // your looks is not a playlist of yours
  active = "arb:7";
  await s.a.setTimes(1, { dwell_s: 90 });
  await s.a.setTimes(0, { crossfade_s: 0 });
  expect(writes[0]).toEqual(wireItems([one, { ...two, dwell_s: 90 }]));
  expect(writes[1][0]).toEqual({ preset_id: 1, dwell_s: 10, crossfade_s: 0 });
});

test("save as new in a folder is a new preset parented on the item, placed right after it, and the editor goes to it there", async () => {
  setState({ v: 1, me: { username: "alice" }, origin: {}, playlists: {} });
  const one = playlistItem(1), two = playlistItem(2);
  setMirror(folderMirror([one, two]));
  let active = "local", shown = null;
  const posts = [], writes = [];
  const s = await session(async (url, init) => {
    if (url === "./commit.json") return new Response("{}", { status: 404 });
    if (init.method === "POST") { posts.push(JSON.parse(init.body)); return json({ id: 3, version: 1, owner: "alice" }); }
    if (init.method === "PUT") { const body = JSON.parse(init.body); writes.push(body.items); return json({ id: 7, owner: "alice", name: "folder", items: body.items }); }
    return json({ id: 7, owner: "alice", name: "folder", items: [one, two] });
  }, { active: () => active, value: () => "0", showCloud: (list, match) => { shown = [list, match]; } });
  active = "arb:7";
  await s.a.saveCloud("one, again", { exposure: 99 }, { asNew: true });
  expect(posts[0]).toMatchObject({ name: "one, again", parent: "preset:1@1", params: { exposure: 99 } });
  expect(writes).toEqual([[...wireItems([one]), { preset_id: 3 }, ...wireItems([two])]]);
  expect(shown).toEqual(["arb:7", { id: 3 }]);
});

test("taking out a row that is not the look on screen keeps you on yours; taking out yours goes on to the item in its place", async () => {
  setState({ v: 1, me: { username: "alice" }, origin: {}, playlists: {} });
  const items = [playlistItem(1), playlistItem(2), playlistItem(3)];
  setMirror(folderMirror(items));
  let active = "local", value = "2", went = null;
  const s = await session(async (_url, init) => {
    if (init.method === "PUT") { const body = JSON.parse(init.body); return json({ id: 7, owner: "alice", items: body.items.map((i) => items.find((x) => x.preset_id === i.preset_id)) }); }
    return json({ id: 7, owner: "alice", items: s.a.view().playlists[7].items });
  }, { active: () => active, value: () => value, select: (v) => { value = v; }, go: (v) => { went = v; value = v; } });
  active = "arb:7";
  await s.a.remove(0);
  expect(s.a.view().playlists[7].items.map((i) => i.preset_id)).toEqual([2, 3]);
  expect([value, went]).toEqual(["1", null]);   // look 3, now second
  await s.a.remove(1);
  expect(went).toBe("0");                        // look 3 is gone from the list: on to look 2
});

test("the picker offers your looks (marking those already in) and the ★ not yet up; adding a ★ sends it up first and appends it", async () => {
  setState({ v: 1, me: { username: "alice" }, origin: {}, playlists: {} });
  setStored({ mine: { exposure: 7 } });
  const one = playlistItem(1);
  setMirror({ ...folderMirror([one]), order: [1, 2], presets: { 1: { id: 1, version: 1, owner: "alice", name: "look 1", params: {} }, 2: { id: 2, version: 1, owner: "alice", name: "look 2", params: {} } } });
  let active = "local";
  const writes = [], posts = [];
  const s = await session(async (url, init) => {
    if (url === "./commit.json") return new Response("{}", { status: 404 });
    if (init.method === "POST") { posts.push(JSON.parse(init.body)); return json({ id: 4, version: 1, owner: "alice" }); }
    if (init.method === "PUT") { const body = JSON.parse(init.body); writes.push(body.items); return json({ id: 7, owner: "alice", items: [one] }); }
    return json({ id: 7, owner: "alice", items: [one] });
  }, { active: () => active, value: () => "0" });
  active = "arb:7";
  expect(s.a.addable()).toEqual([
    { label: "your looks", options: [{ value: "p:1", label: "look 1 · in it" }, { value: "p:2", label: "look 2" }] },
    { label: "on this browser", options: [{ value: "s:mine", label: "★ mine" }] },
  ]);
  await s.a.add("p:2");
  await s.a.add("s:mine");
  expect(writes.map((w) => w.at(-1).preset_id)).toEqual([2, 4]);
  expect(posts[0]).toMatchObject({ name: "mine", params: { exposure: 7 } });
  expect(getStored()).toEqual({});              // the ★ is a preset of yours now
  active = "ship:story";
  expect(s.a.addable().length).toBeGreaterThan(0);
  await s.a.add("p:2");
  expect(writes.length).toBe(2);                // not a playlist of yours: nothing is written
});

test("rename sends the playlist's new name alone, and only for a playlist of yours", async () => {
  setState({ v: 1, me: { username: "alice" }, origin: {}, playlists: {} });
  setMirror(folderMirror([playlistItem(1)]));
  let active = "local";
  const patches = [];
  const s = await session(async (_url, init) => {
    if (init.method === "PATCH") { patches.push(JSON.parse(init.body)); return json({ id: 7, owner: "alice", name: "dusk", items: [playlistItem(1)] }); }
    return json({ id: 7, owner: "alice", items: [] });
  }, { active: () => active, value: () => "0" });
  await s.a.rename("dusk");
  active = "arb:7";
  await s.a.rename("dusk");
  expect(patches).toEqual([{ name: "dusk" }]);
  expect(s.a.view().playlists[7].name).toBe("dusk");
});

test("a fork replaces its original playlist item after a concurrent reorder", async () => {
  setState({ v: 1, me: { username: "alice" }, origin: {}, playlists: {} });
  const one = playlistItem(1, "bob"), two = playlistItem(2);
  setMirror(folderMirror([one, two]));
  let active = "local";
  const writes = [];
  const s = await session(async (url, init) => {
    if (url === "./commit.json") return new Response("{}", { status: 404 });
    if (init.method === "POST") return json({ id: 3, version: 1, owner: "alice" });
    if (init.method === "PUT") { const body = JSON.parse(init.body); writes.push(body.items); return json({ id: 7, owner: "alice", items: body.items }); }
    return json({ id: 7, owner: "alice", items: [two, one] });
  }, { active: () => active, value: () => "0", showCloud() {} });
  active = "arb:7";
  await s.a.saveCloud("fork", { exposure: 99 });
  expect(writes).toEqual([wireItems([two, { ...one, preset_id: 3 }])]);
});

test("a playlist revision conflict keeps the uploaded fork uncategorized and does not retry", async () => {
  setState({ v: 1, me: { username: "alice" }, origin: {}, playlists: {} });
  setMirror(folderMirror([playlistItem(1, "bob")]));
  let active = "local";
  const writes = [], shown = [];
  const s = await session(async (url, init) => {
    if (url === "./commit.json") return new Response("{}", { status: 404 });
    if (init.method === "POST") return json({ id: 3, version: 1, owner: "alice" });
    if (init.method === "PUT") {
      writes.push(JSON.parse(init.body));
      return new Response(JSON.stringify({ error: "that playlist changed; reload it before saving the list" }), { status: 409 });
    }
    return json({ id: 7, revision: 4, owner: "alice", items: [playlistItem(1, "bob")] });
  }, { active: () => active, value: () => "0", showCloud: (...args) => shown.push(args) });
  active = "arb:7";
  await s.a.saveCloud("fork", { exposure: 99 });
  expect(writes).toHaveLength(1);
  expect(writes[0].revision).toBe(4);
  expect(getMirror().presets[3].params).toEqual({ exposure: 99 });
  expect(shown).toEqual([["arb:unc", { id: 3 }]]);
  expect(s.elements.find((e) => e.className === "arb-status").textContent).toMatch(/playlist changed/);
});

test("editing your public playlist forks a visible preset privately without changing the published playlist", async () => {
  setState({ v: 1, me: { username: "alice" }, origin: {}, playlists: {} });
  const m = folderMirror([playlistItem(1)]);
  m.presets[1] = { id: 1, version: 1, owner: "alice", name: "published", params: { exposure: 1 }, visibility: "public" };
  m.playlists[0].visibility = "public";
  setMirror(m);
  let active = "local";
  const writes = [], shown = [];
  const s = await session(async (url, init) => {
    if (url === "./commit.json") return new Response("{}", { status: 404 });
    if (init.method !== "POST") throw new Error(`unexpected ${init.method} ${url}`);
    writes.push({ url, body: JSON.parse(init.body) });
    return json({ id: 3, version: 1, owner: "alice", visibility: "private" });
  }, { active: () => active, value: () => "0", showCloud: (...args) => shown.push(args) });
  active = "arb:7";
  await s.a.saveCloud("private edit", { exposure: 99 });
  expect(writes).toEqual([{ url: "https://komorebi.eljojo.net/api/presets", body: { name: "private edit", params: { exposure: 99 }, parent: "preset:1@1" } }]);
  expect(getMirror().playlists[0].items).toEqual(m.playlists[0].items);
  expect(getMirror().presets[3].visibility).toBe("private");
  expect(shown).toEqual([["arb:unc", { id: 3 }]]);
});

test("a vanished playlist item cannot cause a write to another item", async () => {
  setState({ v: 1, me: { username: "alice" }, origin: {}, playlists: {} });
  const one = playlistItem(1), two = playlistItem(2);
  setMirror(folderMirror([one, two]));
  let active = "local";
  const writes = [];
  const s = await session(async (_url, init) => {
    if (init.method === "PUT") { const body = JSON.parse(init.body); writes.push(body.items); return json({ id: 7, owner: "alice", items: body.items }); }
    return json({ id: 7, owner: "alice", items: [two] });
  }, { active: () => active, value: () => "0" });
  active = "arb:7";
  await s.a.remove();
  expect(writes).toEqual([]);
  expect(s.elements.find((e) => e.className === "arb-status").textContent).toMatch(/item.*changed/i);
});

test("duplicate presets with different dwell times retain the intended playlist place", async () => {
  setState({ v: 1, me: { username: "alice" }, origin: {}, playlists: {} });
  const short = playlistItem(1), long = playlistItem(1, "alice", 100), two = playlistItem(2);
  setMirror(folderMirror([short, two, long]));
  let active = "local";
  const writes = [];
  const s = await session(async (_url, init) => {
    if (init.method === "PUT") { const body = JSON.parse(init.body); writes.push(body.items); return json({ id: 7, owner: "alice", items: body.items }); }
    return json({ id: 7, owner: "alice", items: [long, short, two] });
  }, { active: () => active, value: () => "2" });
  active = "arb:7";
  await s.a.remove();
  expect(writes).toEqual([wireItems([short, two])]);
});

test("a fork whose playlist target vanished remains uncategorized and keeps the refusal visible", async () => {
  setState({ v: 1, me: { username: "alice" }, origin: {}, playlists: {} });
  setMirror(folderMirror([playlistItem(1, "bob"), playlistItem(2)]));
  let active = "local";
  const writes = [], shown = [];
  const s = await session(async (url, init) => {
    if (url === "./commit.json") return new Response("{}", { status: 404 });
    if (init.method === "POST") return json({ id: 3, version: 1, owner: "alice" });
    if (init.method === "PUT") { writes.push(JSON.parse(init.body).items); return json({ id: 7, owner: "alice", items: [] }); }
    return json({ id: 7, owner: "alice", items: [playlistItem(2)] });
  }, { active: () => active, value: () => "0", showCloud: (...args) => shown.push(args) });
  active = "arb:7";
  await s.a.saveCloud("fork", { exposure: 99 });
  expect(writes).toEqual([]);
  expect(getMirror().presets[3].params).toEqual({ exposure: 99 });
  expect(s.elements.find((e) => e.className === "arb-status").textContent).toMatch(/item.*changed/i);
  expect(shown).toEqual([["arb:unc", { id: 3 }]]);
});

test("a signed-in shared preset link remains selectable on this browser", async () => {
  setState({ v: 1, me: { username: "alice" }, origin: {}, playlists: {} });
  const s = await session(async () => json({ id: 20, owner: "bob", version: 1, name: "shared", params: { exposure: 99 } }));
  const opened = await s.a.open(parseHash("#arboretum=20"));
  expect(s.a.lists("local").some((l) => l.value === "local")).toBe(true);
  expect(model.entries(s.a.view(), getStored(), "local", true)).toEqual([{ value: "shared", label: "★ shared" }]);
  expect(model.resolve(s.a.view(), getStored(), "local", opened.value)).toEqual({ exposure: 99 });
  expect(model.moveCandidates(s.a.view(), getStored())).toEqual([]);
});

test("a pinned version of an owned preset remains selectable beside its newer mirrored head", async () => {
  setState({ v: 1, me: { username: "alice" }, origin: {}, playlists: {} });
  const head = { id: 20, owner: "alice", version: 2, name: "mine", params: { exposure: 22 } };
  setMirror({ ...emptyMirror(), order: [20], presets: { 20: head } });
  const s = await session(async (url) => json(url.includes("/versions/") ? { preset_id: 20, n: 1, name: "old", params: { exposure: 11 } } : head));
  const opened = await s.a.open(parseHash("#arboretum=20@1"));
  expect(s.a.lists("local").some((l) => l.value === "local")).toBe(true);
  expect(model.entries(s.a.view(), getStored(), "local", true).map((e) => e.value)).toContain(opened.value);
  expect(model.resolve(s.a.view(), getStored(), "local", opened.value)).toEqual({ exposure: 11 });
});

test("opening the mirrored owned head lands on its cloud entry", async () => {
  setState({ v: 1, me: { username: "alice" }, origin: {}, playlists: {} });
  const head = { id: 20, owner: "alice", version: 2, name: "mine", params: { exposure: 22 } };
  setMirror({ ...emptyMirror(), order: [20], presets: { 20: head } });
  const s = await session(async () => json(head));
  const opened = await s.a.open(parseHash("#arboretum=20"));
  expect(opened).toEqual({ list: "arb:unc", value: "0" });
  expect(model.resolve(s.a.view(), getStored(), opened.list, opened.value)).toEqual(head.params);
});

function welcomeGate(hash, opened) {
  const classes = new Set(["intro"]), loaded = [], transitions = [], hints = [];
  const about = { addEventListener() {} };
  const welcome = { style: {}, classList: { add() {} }, querySelector: (selector) => selector === '.more a[href="about.html"]' ? about : null };
  let click;
  const feel = { addEventListener: (_event, fn) => { click = fn; }, click: () => click() };
  const scope = {
    document: { body: { classList: { remove: (c) => classes.delete(c) } }, getElementById: (id) => id === "feel" ? feel : welcome },
    performance: { now: () => 0 }, setTimeout() {}, addEventListener() {},
    location: { hash, pathname: "/", search: "" }, history: { replaceState() {} },
    eng: { trans: { active: false }, transitionTo: (p, opts) => { transitions.push({ p, duration: opts.duration }); opts.onEnd(); } },
    applyParams: (p) => loaded.push(p), resolveEntry: (value) => ({ value }), getPreset: () => ({}), DEFAULT_PRESET: "default",
    settings: {}, saveSettings() {}, landing: () => "default", showHint: (s) => hints.push(s),
    endTween() {}, refreshPresetSelect() {}, syncAllControls() {}, slideInPanel() {}, stripWake() {}, player: { start() {} }, coarse: false,
    parseHash, applyLookPatch: model.applyLookPatch, lookURLReady: false, mount: () => ({ open: () => opened, ready: Promise.resolve(null) }), params: {}, presetRows: {}, sessionPanel: { account: {} }, activeList: () => "local", idles: () => false,
    presetSel: { value: "" }, resumeAt() {}, setActive() {}, showCloud() {}, saveStar() {}, dev: { classList: { contains: () => true } }, syncPlaylistUI() {},
  };
  const source = readFileSync("editor/editor.js", "utf8");
  const start = source.indexOf("(()=> {", source.indexOf("// Welcome gate"));
  new Function(...Object.keys(scope), source.slice(start))(...Object.values(scope));
  return { classes, welcome, feel, loaded, transitions, hints };
}
const settleGate = async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); };

test("a preset permalink skips feel and loads the requested look without the welcome crossfade", async () => {
  let resolve;
  const opened = new Promise((done) => { resolve = done; });
  const gate = welcomeGate("#arboretum=22", opened);
  expect(gate.classes.has("intro")).toBe(false);
  expect(gate.welcome.style.display).toBe("none");
  resolve({ value: "requested" });
  await settleGate();
  expect(gate.loaded).toEqual([{ value: "requested" }]);
  expect(gate.transitions).toEqual([]);
});

test("a customized link applies its patch over the linked preset and a snapshot uses defaults", () => {
  const builtIn = welcomeGate("#shadows/morning-3?cloud=0.42");
  expect(builtIn.loaded).toEqual([{ value: "morning 3", cloud_thickness: 0.42 }]);
  expect(builtIn.transitions).toEqual([]);
  const snapshot = welcomeGate("#custom?cloud=0.42");
  expect(snapshot.loaded).toEqual([{ cloud_thickness: 0.42 }]);
  expect(snapshot.transitions).toEqual([]);
});

test("ordinary visits and playlist links still wait for feel", async () => {
  for (const hash of ["", "#arboretum-playlist=7", "#arboretum=invalid"]) {
    const gate = welcomeGate(hash, Promise.resolve({ list: "arb:7", value: "0", play: true }));
    await settleGate();
    expect(gate.classes.has("intro")).toBe(true);
    expect(gate.loaded).toEqual([]);
    expect(gate.transitions).toEqual([]);
    gate.feel.click();
    await settleGate();
    expect(gate.classes.has("intro")).toBe(false);
    expect(gate.transitions[0].duration).toBe(4);
  }
});

test("a failed preset permalink still shows its reason and opens the default look", async () => {
  const gate = welcomeGate("#arboretum=22", Promise.resolve({ failed: "not found" }));
  await settleGate();
  expect(gate.hints).toEqual(["arboretum: not found"]);
  expect(gate.loaded).toEqual([{ value: "default" }]);
});

test("with detect null, mounting makes no fetch and builds nothing", async () => {
  for (const loc of [at("example.org"), at("fork.github.io"), at("localhost", "/index.html"), at("localhost", "/")]) {
    const f = spy({});
    const a = mount(host, { loc, fetchImpl: f.fetchImpl });
    expect(await a.ready, loc.hostname).toBeNull();
    expect(f.calls, loc.hostname).toEqual([]);
  }
});

test("opening a link on any origin is one GET to arboretum, credentials omitted, and lands as a ★", async () => {
  const f = spy({ id: 12, owner: "ana", name: "dusk", version: 2, params: { exposure: 2 } });
  const a = mount(host, { loc: at("example.org"), fetchImpl: f.fetchImpl });
  const out = await a.open(parseHash("#arboretum=12"));
  expect(f.calls.length).toBe(1);
  expect(f.calls[0].url).toBe("https://komorebi.eljojo.net/api/presets/12");
  expect(f.calls[0].init.method).toBe("GET");
  expect(f.calls[0].init.credentials).toBe("omit");
  expect(out).toEqual({ value: starValue("dusk") });
  expect(getStored()).toEqual({ dusk: { exposure: 2 } });
  expect(getState().origin.dusk.visibility).toBe("public");
});

test("a link the browser blocks is a quiet failure: the reason, no ★, nothing thrown", async () => {
  const a = mount(host, { loc: at("example.org"), fetchImpl: async () => { throw new TypeError("Failed to fetch"); } });
  const out = await a.open(parseHash("#arboretum=12"));
  expect(out.failed).toBe("arboretum unreachable");
  expect(getStored()).toEqual({});
});

let dir, player, embed;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "komorebi-arboretum-leak-"));
  player = build({ out: join(dir, "player.js"), quiet: true });
  embed = build({ looks: HOME, out: join(dir, "embed.js"), quiet: true });
}, 120000);
afterAll(() => rmSync(dir, { recursive: true, force: true }));

test("no player or embed bundle contains arboretum code", () => {
  for (const [name, b] of [["player", player], ["embed", embed]]) {
    const text = readFileSync(b.out, "utf8");
    expect(text.length, `${name} bundle was built`).toBeGreaterThan(10000);
    expect(/arboretum/i.test(text), `${name} bundle`).toBe(false);
  }
});

// ---- commit.json (design §4.3): written by the deploy, read by arboretum-api.js --------------------------------------------
const PAGES = readFileSync(".github/workflows/pages.yml", "utf8");

test("pages.yml writes commit.json from $GITHUB_SHA into the site, after the site is assembled", () => {
  const steps = PAGES.split("\n").filter((l) => /^\s*(- )?run:/.test(l));
  const at = steps.findIndex((l) => l.includes("_site/commit.json"));
  expect(at, "a step writes _site/commit.json").toBeGreaterThan(-1);
  expect(steps[at]).toContain("$GITHUB_SHA");
  expect(PAGES.indexOf("_site/commit.json")).toBeGreaterThan(PAGES.indexOf("Assemble the site"));
});

test("and what that step writes is a commit.json the editor's api reads", async () => {
  const cmd = PAGES.split("\n").find((l) => l.includes("_site/commit.json")).replace(/^\s*(- )?run:\s*/, "");
  const sha = "0123456789abcdef0123456789abcdef01234567";
  const tmp = mkdtempSync(join(tmpdir(), "komorebi-commit-"));
  try {
    const run = Bun.spawnSync(["sh", "-c", `mkdir -p _site && ${cmd}`], { cwd: tmp, env: { ...process.env, GITHUB_SHA: sha } });
    expect(run.exitCode, new TextDecoder().decode(run.stderr)).toBe(0);
    const text = readFileSync(join(tmp, "_site", "commit.json"), "utf8");
    expect(await api("https://x", async () => new Response(text)).commit()).toBe(sha);
  } finally { rmSync(tmp, { recursive: true, force: true }); }
});

test("a local checkout has no commit.json, so komorebi_commit is left out", () => {
  expect(readdirSync(".")).not.toContain("commit.json");
});
