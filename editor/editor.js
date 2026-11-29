import { create, DEG, PARAMS, DEFAULTS, CAMERAS, cameraFor, FIDELITY_KEYS, resolveSession } from '../komorebi.js';
import { mountSettings } from './editor-settings.js';
import { PRIORITY, TREE_SPECIES } from '../presets.js';
import { mount, getStored, getPreset, getState } from './arboretum.js';
import { entries, resolve, step, stepOn, starValue, starName, entryName, lookState, lookChanges, LOOK_KEYS, playlists, plays, timing, parseHash, lookHash, applyLookPatch, makePlayer, selectionAfter, styleOf, STORY } from './playlists.js';
import { MACROS, createBus, macroParams, macroUsable, macroValue, tweenGateStep } from '../macros.js';
import { makeLeafPreview } from './leaf-preview.js';
import { makeTreePane } from './tree-pane.js';
import { makePlaylistPane } from './playlist-pane.js';
import { senescing } from '../engine/season/komorebi-season.js';
import { LEAF_SHAPES } from '../engine/leaf/komorebi-leaf.js';
import { mountMidi } from './midi.js';
import { mountRemote } from './remote.js';
import { icon } from './icons.js';
import { makeAdvanced } from './advanced.js';
import { askText, askYes, tell } from './ask.js';
// ============================================================================
// Komorebi editor (editor.js, loaded by index.html) — the authoring shell around the shared engine
// (komorebi.js). The engine renders; this file is the MODE LADDER's three surfaces — the minimalist strip,
// the playful macro sidebar, and the advanced dev panel (three depths of one control tree) — plus the
// insets, preset management, sun-drag input and scene-transition stepping. Pure
// sub-concerns are split into siblings: arboretum.js (where every preset is kept: the ★ looks in localStorage, and arboretum online where the browser allows), playlists.js (the lists the dropdown shows and the arrows step), playlist-pane.js (the workspace's list of them), macros.js (the control-bus
// macro mappings the upper rungs drive). The
// viewer-only player (player.html) is a separate, UI-less consumer of the same engine. ES modules — must be
// SERVED over http(s) (`nix run .#dev`), not opened off the filesystem.
// ============================================================================
const canvas = document.getElementById('gl');
const dev = document.getElementById('dev');
const play = document.getElementById('play');
const strip = document.getElementById('strip');
const clamp = (x,a,b) => Math.min(b, Math.max(a, x));
const fmt = (v) => Number.isInteger(v) ? String(v)
  : Math.abs(v)>=100 ? String(Math.round(v))   // big non-integers (azimuth / wind dir, step 1°) round to whole, not a 17-digit float
  : (+v).toFixed(2);

// ---- presets: the editor only saves, loads and lists looks through arboretum.js (getPreset: built-ins + ★ looks) ----
const DEFAULT_PRESET = 'afternoon 7';   // the fallback look, when a list has nothing to land on (preset DATA lives in presets.js; where a visit lands is its PLAYLISTS)
const WELCOME_PRESET = 'afternoon 6';   // the look shown faint behind the intro, until "feel"

// ---- editor settings (mode ladder + the active playlist), persisted beside the ★ store. Two modes, two surfaces: min (the zen
// strip: a few dials) and play (the sidebar). The sidebar has DEPTHS: simple (the dials and the macro bus), advanced (every setting,
// area by area: advanced.js) and the workspace (desktop only: every knob docked in a band under the picture). First run boots the zen
// strip everywhere (the art stands alone; the sliders icon opens the sidebar when you want more); the choice sticks thereafter. ----
const SETTINGS_KEY = 'komorebi.editor';
const settings = (() => {
  const base = { mode: 'min', depth: 'simple', playlist: STORY, selected: {}, open: {}, sawTouchHint: false, workspace: false, wsPane: 'tree', remote: false, advArea: null };   // remote: this device takes the remote control (remote.js); playlist: 'ship:<key>' | 'local' | 'arb:<id>' (a first visit starts on the story); selected: the entry you were on, per playlist; open: the docked panel's areas, by name; advArea: the area the advanced depth has open, or null for its index; wsPane: the workspace's right-hand pane, 'tree' | 'playlist'
  let s = base;
  try { s = Object.assign(base, JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}')); }
  catch { /* unreadable: the defaults */ }
  if(typeof s.playlist !== 'string') s.playlist = STORY;
  if(s.mode === 'adv' || s.workspace) s.mode = 'play';   // the advanced panel was a mode of its own: the sidebar is where it went
  if(s.mode !== 'min' && s.mode !== 'play') s.mode = 'min';
  if(s.depth !== 'adv') s.depth = 'simple';
  if(!s.selected || typeof s.selected !== 'object') s.selected = {};
  if(!s.open || typeof s.open !== 'object') s.open = {};
  return s;
})();
function saveSettings(){ try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); } catch { /* storage disabled — the mode just doesn't stick */ } }
const sessionEnvironment = { userAgent: navigator.userAgent };
try { resolveSession(settings.session ?? {}, sessionEnvironment); } catch { delete settings.session; }
settings.session ??= { version: 1 };
let sessionSignature='';
function applySession(){
  const presentation=stateNow().playlists[activeList().slice(4)]?.presentation;
  const signature=JSON.stringify([settings.session,presentation]);
  if(signature===sessionSignature) return;
  sessionSignature=signature;
  eng.setSession(settings.session,{...sessionEnvironment,presentation});
}

// ---- boot the engine on the canvas ------------------------------------------
let eng;
try { eng = create(canvas, { params: getPreset(WELCOME_PRESET), session: settings.session, environment: sessionEnvironment }); }
catch(e){ document.body.innerHTML = `<div class="err">${e.message}</div>`; throw e; }
const params = eng.params;   // live params the panel edits in place
const perf = eng.perf;
// time-of-day is an editor-only INPUT method (it writes sun elevation/azimuth); not an engine param.
if(params.time_of_day===undefined) params.time_of_day = 9;
if(params.latitude===undefined) params.latitude = 45;   // ~Montreal, where this began
function applyScope(scope){ stopPlay(); chipSoon(); return eng.apply(scope); }   // slider/toggle rebuild — every edit of the look comes through here (or updateSunFromTime, a drag, species, paste, save), stops play and wakes the look's chip
function reseed(){ params.seed=Math.floor(Math.random()*1e9); applyScope('canopy'); }   // same grove, grown again
function applyParams(obj){ endTween(); tryFrameCancel(); eng.setParams(obj); syncAllControls(); chipSoon(); }  // load a whole preset (instant)
// The chip under the look select (lookChip, built with the presets UI) says "● edited" once the live params leave the entry's, so it is
// looked at again after each edit: at most every 200 ms, the last edit always read.
let lookChip=null, chipTimer=0;
let lookURLReady=false, lookURLTimer=0;
function chipSoon(){
  if(!chipTimer) chipTimer=setTimeout(()=>{ chipTimer=0; refreshChip(); }, 200);
  clearTimeout(lookURLTimer);
  lookURLTimer=setTimeout(syncLookURL, 300);
}
let adv=null;                    // the sidebar's advanced depth (advanced.js), made with the sidebar
let homeLook=null, homeStale=true;   // the saved look it measures changes from (savedLook), read again after a load or a save
let midi=null;                   // the MIDImix prototype (midi.js), mounted once everything it borrows exists
let remote=null;                 // the remote control (remote.js), mounted once arboretum is
let transDur=1.5;                // scene-transition seconds (editor-only — a performance setting, not stored in a look)
// How a standing camera moves between two looks (komorebi-transitions.js, THE GLIDE): the eye moving with the head turning, or ?walk=orbit in the
// page's address for the gauges tweened, the orbit about the middle, to compare.
const cameraWalk=new URLSearchParams(location.search).get('walk')==='orbit' ? 'orbit' : 'glide';
let transSet=null;               // the list the fade was set by hand on: there it overrides the list's own crossfade, until another list is chosen
const TRANS_MAX=6;
let transSync=()=>{};            // the panel's fade row follows a change made elsewhere (the remote)

// ===========================================================================
// Dev panel
// ===========================================================================
const controlEls={};   // key -> {input, valEl}
let dragSun=false;     // desktop canvas-drag mode: false = orbit the camera (the default — "make sense of things"), true = drag the sun (the novelty). Toggled by the Scene area's button.
// shape knobs the TREE_SPECIES bundles set — editing one means you've diverged from the picked species, so the
// dropdown drops back to "— custom" (the tree_species label clears). Scene knobs (light/camera/wind) aren't here:
// species is shape-only, so tweaking those keeps the species name (spec/model/canopy.md).
const SHAPE_KEYS = new Set(Object.values(TREE_SPECIES).flatMap(b => Object.keys(b)));
function maybeClearSpecies(key){
  if(SHAPE_KEYS.has(key) && params.tree_species){
    params.tree_species='';
    if(controlEls.tree_species) controlEls.tree_species.input.value='';   // select the empty "— custom" option
  }
}
// frame shadow (spec/model/camera.md / #56): one-time camera move that centres the view on where the tree's CROWN shadow lands,
// so the trunk foot sits up-sun (toward / off the frame edge) and the cast shadow fills the view — the "shadow-only"
// composition. Derived from params (the standing-scene bulk throw cot(elev)·anti-sun, × a representative crown height),
// NOT a per-frame auto-track (the spec records auto-centring on the crown as a dead end — the trunk foot doesn't
// shift while the crown does, so it tears the shadow). It's a STARTING frame to nudge, not the final composition.
function frameShadow(){
  if(!params.standing_scene){ params.standing_scene = true; applyScope('canopy'); syncControl('standing_scene'); }   // shadow framing only means anything with the bulk throw on
  const el=Math.max(params.sun_elevation_deg,6)*Math.PI/180, az=params.sun_azimuth_deg*Math.PI/180, k=Math.cos(el)/Math.sin(el);
  const hCrown = params.canopy_base_height_m + 0.5*params.canopy_thickness_m;   // representative crown height the shadow throws from
  // crown shadow lands at world = -hCrown·bulk (the occluder at height h casts at plan − h·bulk); centre the view there.
  params.view_center_x = clamp(-k*Math.cos(az)*hCrown, -25, 25);   // clamp to the pan slider range so the thumb stays in sync
  params.view_center_y = clamp(-k*Math.sin(az)*hCrown, -25, 25);
  params.view_extent_m = clamp(params.canopy_extent_m*2.2, 0.5, 40);            // show the whole cast + a margin of lit floor
  if(params.view_pitch_deg < 40) params.view_pitch_deg = 55;                    // a raking gaze reads the streak; keep an already-steeper tilt
  for(const key of ['view_center_x','view_center_y','view_extent_m','view_pitch_deg']) syncControl(key);
  applyScope('');
}

// THE PANEL'S LAYOUT: its areas ('hc'), the shelves inside them ('adv': the low-level settings, and those another setting computes, folded
// away under the ones you reach for, which lead each area), the buttons, and each parameter's row by name, in order. The row
// itself (kind, label, range or choices, rebuild scope) and its hover text are the parameter's, in PARAMS (komorebi-params.js); rowOf below
// turns a name into the row the builders take. The rebuild scopes: 'source' rebuilds the light; 'canopy' rebuilds+rebakes leaves;
// 'season' re-seasons cached leaves; 'density' reweights a fixed summer grove, or regrows outside its gate;
// 'textures' reallocates layer textures too; 'perf' resets auto-quality; '' just re-reads each frame.
const PANEL_LAYOUT = [
  ['hc','Sun'],
  'time_of_day',
  'cloud_thickness',
  'core_angular_radius_deg',
  'eclipse',
  'eclipse_amount',
  ['adv','the sun’s path'],
  'latitude',
  'sun_elevation_deg',
  'sun_azimuth_deg',
  'sun_cosine',
  'sun_extinction',
  ['adv','the sun’s disc'],
  'core_weight_fraction',
  'halo_angular_radius_deg',

  ['hc','Colour & light'],
  'exposure',
  'contrast',
  'ambient_skylight',
  'canopy_fill',
  'leaf_diffuse',
  'chromatic_aberration',
  'vignette',
  ['adv','tone and the frame'],
  'tone_map',
  'vignette_shape',
  'mesopic_strength',
  'sky_turbidity',
  ['adv','light in the shade'],
  'edge_area',
  'fill_scatter',
  'ground_bounce',
  ['adv','light through a leaf'],
  'trans_r',
  'trans_g',
  'trans_b',
  ['adv','the ground'],
  'ground_r',
  'ground_g',
  'ground_b',

  ['hc','Density'],
  'foliage_density',
  'tree_count',
  'leaves_per_cluster',
  'canopy_extent_m',
  ['btn','new leaves', reseed, 'dice-five'],
  ['adv','how the leaves gather'],
  'grove_reach_m',
  'leaf_years',
  'inner_leaves',
  'cluster_spread_m',
  'shoot_leaves',
  'shoots_on_twig',
  'shoot_length',
  'leaf_stalks',
  'tilt_light',
  'tilt_shadow',
  'canopy_thickness_m',

  ['hc','Season'],
  'phenology',
  'anthocyanin',
  'tannin',
  'leaf_drop',
  'litter',
  'leaf_wetness',
  ['adv','spring'],
  'leaf_out_end',
  'leaf_out_span',
  'leaf_out_spread',
  'leaf_green_span',
  'young_depth',
  'young_red',
  ['adv','the turn'],
  'turn_start',
  'turn_span',
  'turn_spread',
  'tree_clock_spread',
  'tree_pigment_spread',
  'wall_fraction',
  'turn_exposure',
  'exposure_absolute',
  ['adv','the fall'],
  'drop_exposure',
  'drop_start',
  'drop_span',
  'drop_lag',
  'drop_after_turn',
  'litter_age',
  'litter_drift_m',

  ['hc','Leaves'],
  'leaf_shape',
  'leaf_size_m',
  'leaf_aspect',
  'leaf_variety',
  'max_tilt',
  'edge_softness',

  ['hc','Tree shape'],
  ['species','species'],
  'growth_years',
  'droop',
  'crown_aspect',
  'faithful_canopy',
  ['adv','branching'],
  'branch_children',
  'branch_angle_deg',
  'branch_length_ratio',
  'branch_pitch_deg',
  'leader_strength',
  'taper_delta',
  'phyllotaxis',
  'branch_levels',
  ['adv','trunk and wood'],
  'branch_tau',
  'canopy_base_height_m',
  'trunk_radius_m',

  ['hc','Scene'],
  'sky_view',
  'standing_scene',
  'tree_view',
  'view_extent_m',
  'view_pitch_deg',
  'view_look_up_deg',
  'view_yaw_deg',
  ['btn','drag: camera', (e)=>{ dragSun=!dragSun; e.target.textContent=`drag: ${dragSun?'sun':'camera'}`; }],
  ['btn','frame shadow', ()=>frameShadow()],   // one-time camera framing onto the cast shadow (the off-frame-tree / shadow-only composition, spec/model/camera.md) — a starting point to nudge, NOT an auto-track
  ['adv','camera'],
  'view_center_x',
  'view_center_y',
  'view_fov_deg',
  'far_smear',
  'park_throw',
  ['adv','glow'],
  'sky_scatter',
  'glow_bleed',
  'glow_bleed_m',
  ['adv','bark'],
  'tree_tone',
  'leaf_neutral',
  'crown_light',
  'open_sky',
  'view_sky',
  'beam_march',
  'thin_twigs',
  'twig_haze',
  'twig_joints',
  'sympodial',
  'two_ranked',
  'trunk_split',
  'trunk_base',
  'bark_texture',
  'bark_r',
  'bark_g',
  'bark_b',

  ['hc','Wind'],
  'wind_pattern',
  'wind_strength',
  'wind_gustiness',
  'wind_direction_deg',
  'weather_variability',
  ['adv','gusts and weather'],
  'gust_frequency',
  'weather_speed',
  'gust_attack',
  'gust_decay',
  'gust_width_m',
  'gust_carry',
  'wind_shelter',
  ['adv','spring mechanics'],
  'sway_stiffness',
  'sway_ceiling',
  'damping_ratio',
  'backlash_gain',
  'sway_height_gain',
  'sway_pitch',
  'limb_count',
  'limb_flex',
  'twig_flex',
  'stem_length',
  'leaf_swing',
  'flutter_freq',
  'flutter_broadband',
  'flutter_gust',
  'wind_air',
  'branch_noise',
  'wind_depth',
  'sway_spread',
  ['adv','leaf drift'],
  'drift_amount',
  'drift_phase',
  'drift_auto',
  'drift_speed',

  ['hc','Quality requests'],
  'sample_count',
  'tex_resolution',
  'layer_count',
  'bake_resolution',
  'fill_directions',
  'fill_resolution',
  'litter_resolution',
  'adaptive_motion',
  'adaptive_idle_fps',
  'auto_quality',

  ['hc','Debug'],
  'show_source',
  'show_layer',
  'show_layer_index',

  ['hc','Lab'],
  'receiver',
  ['adv','cloth'],
  'fabric_tt',
  'fabric_tint_r',
  'fabric_tint_g',
  'fabric_tint_b',
  'cloth_distance_m',
  'fold_depth',
  'fabric_nap',
  'fold_scale',
  'fold_coarsen',
  'fold_warp',
  'velvet_sheen',
  'fabric_scatter',
  ['adv','window'],
  'mullion_tau',
  'mullion_pitch_m',
  'mullion_bar_m',
  'mullion_depth_m',
  'window_w_m',
  'window_h_m',
  'window_cx_m',
  'window_cy_m',
  'window_wall',
  ['adv','tent'],
  'tent_ridge_h_m',
  'tent_half_w_m',
  'tent_crown_w_m',
  'tent_shoulder_h_m',
  'tent_shoulder_w_m',
  'tent_len_m',
  'tent_end_lean',
  'tent_end_apex_h_m',
  'tent_hip_rake',
  'tent_eye_h_m',
  'tent_fade',
  'tent_seam',
  'tent_mesh',
];
// a parameter's row as the panel's builders, the Settings panel and the MIDImix take it: [kind, key, label, min, max, step, rebuild]
// for a slider, [kind, key, label, rebuild] for a toggle, [kind, key, label, choices, rebuild] for a select; the row is the registry's
function rowOf(key){
  const r=PARAMS[key]?.row;
  if(!r) throw new Error(`the panel names ${key}, which has no row in PARAMS (komorebi-params.js)`);
  return r.kind==='s' ? ['s',key,r.label,r.min,r.max,r.step,r.rebuild] : r.kind==='t' ? ['t',key,r.label,r.rebuild] : [r.kind,key,r.label,r.choices,r.rebuild];
}
const PANEL = PANEL_LAYOUT.map((item)=>typeof item==='string' ? rowOf(item) : item);
// Rows the panel does not build: the session's own, which Settings holds.
const PANEL_SKIP = ['auto_quality','adaptive_motion','adaptive_idle_fps','edge_area'];
// ONE ROW WRITTEN: the panel's slider, toggle and select land here, and so does the remote (remote.js). `v` is the row's own type:
// a number for a slider and a 'sel', a boolean for a toggle, a string for a 'sels'.
function panelWrite(item, v){
  const [kind,key]=item, scope=kind==='s' ? item[6] : kind==='t' ? item[3] : item[4];
  if(FIDELITY_KEYS.includes(key)){ stopPlay(); eng.setLookRequest(key,v,scope); syncAllControls(); chipSoon(); return; }
  params[key]=v;
  if(kind!=='t') maybeClearSpecies(key);
  syncControl(key);
  if(scope==='suntime') updateSunFromTime(); else applyScope(scope);
}
function panelInherit(key, scope){ stopPlay(); eng.setLookRequest(key,undefined,scope); syncAllControls(); chipSoon(); }   // "use session": the look gives up its own request
function speciesWrite(name){                       // TREE_SPECIES: the chosen shape bundle over the current look (shape ⟂ scene), the label stamped, rebuilt
  const b=TREE_SPECIES[name]; stopPlay();
  if(b) applyParams(Object.assign({}, eng.captureLook(), b, { tree_species:name }));   // bundle over the live params, keep the scene
  else { params.tree_species=''; chipSoon(); }
  syncControl('tree_species');
}

const MACHINE_FIRST='Quality requests';   // the renderer's own areas start here, set apart as the machine (advanced.js does the same)
// The areas open the way he left them (settings.open, by area name); until he has touched one, these three are open: the
// passes he makes most (colour and density for the projector, the season). The rest start closed.
const OPEN_AREAS = new Set(['Colour & light', 'Density', 'Season']);
function buildPanel(){
  let area = dev, container = dev;                            // rows append to `container`; an 'hc' area, or an 'adv' group inside one, redirects them into a <details>
  const group=(text,cls,parent)=>{ const d=document.createElement('details'); const s=document.createElement('summary');
    s.textContent=text; s.dataset.tipKey=text; s.className=cls; d.appendChild(s); parent.appendChild(d);
    s.addEventListener('click',(e)=>{                          // option-click: every area (or every shelf of this area) opens or closes with this one
      if(!e.altKey) return;
      e.preventDefault();
      const open=!d.open, peers=cls==='sec' ? dev.querySelectorAll(':scope > details') : parent.querySelectorAll(':scope > details');
      for(const p of peers) p.open=open;
    });
    return d; };
  for(const item of PANEL){
    if(PANEL_SKIP.includes(item[1])) continue;
    if(item[0]==='hc'){                                        // an area: a collapsible section whose state is remembered
      if(item[1]===MACHINE_FIRST){ const m=document.createElement('div'); m.className='machine'; m.textContent='the machine'; dev.appendChild(m); }
      const name=item[1], d=group(name,'sec',dev);
      d.open = settings.open[name] ?? OPEN_AREAS.has(name);
      d.addEventListener('toggle',()=>{ if(settings.open[name]!==d.open){ settings.open[name]=d.open; saveSettings(); } });
      area=container=d; continue;
    }
    if(item[0]==='adv'){ container=group(item[1],'adv',area); continue; }   // a collapsible sub-group inside the current area (closed by default, not remembered)
    const row=document.createElement('div'); row.className='ctl setting';
    if(item[0]==='s'){
      const [,key,label,min,max,step]=item;
      const lab=document.createElement('label'); lab.textContent=label;
      const inp=document.createElement('input'); inp.type='range'; inp.min=min; inp.max=max; inp.step=step; inp.value=params[key];
      const track=document.createElement('span'); track.className='track';
      const home=document.createElement('i'); home.className='home'; home.hidden=true;   // where the saved look has it (markPanel)
      track.append(inp,home);
      const val=document.createElement('span'); val.className='val'; val.textContent=fmt(params[key]);
      inp.addEventListener('input',()=>panelWrite(item, parseFloat(inp.value)));
      row.append(lab,track,val); controlEls[key]={input:inp,valEl:val,row,home,min,max}; row.dataset.tipKey=key;
    } else if(item[0]==='t'){
      const [,key,label]=item; row.classList.add('toggle');
      const lab=document.createElement('label'); lab.textContent=label;
      const inp=document.createElement('input'); inp.type='checkbox'; inp.checked=params[key];
      inp.addEventListener('change',()=>panelWrite(item, inp.checked));
      row.append(lab,inp); controlEls[key]={input:inp,row}; row.dataset.tipKey=key;
    } else if(item[0]==='sel' || item[0]==='sels'){    // 'sel' = integer value, 'sels' = string value (e.g. wind_pattern)
      const str=item[0]==='sels';
      const [,key,label,opts]=item; row.classList.add('select');
      const lab=document.createElement('label'); lab.textContent=label;
      const sel=document.createElement('select');
      for(const [t,v] of opts){ const o=document.createElement('option'); o.value=v; o.textContent=t; if(v===params[key]) o.selected=true; sel.appendChild(o); }
      sel.addEventListener('change',()=>panelWrite(item, str?sel.value:parseInt(sel.value,10)));
      row.append(lab,sel); controlEls[key]={input:sel,row}; row.dataset.tipKey=key;
    } else if(item[0]==='species'){    // TREE_SPECIES: merge the chosen shape bundle OVER the current look (shape ⟂ scene), stamp the label, rebuild
      const [,label]=item; row.classList.add('select');
      const lab=document.createElement('label'); lab.textContent=label;
      const sel=document.createElement('select');
      const o0=document.createElement('option'); o0.value=''; o0.textContent='— custom'; sel.appendChild(o0);
      for(const name of Object.keys(TREE_SPECIES)){ const o=document.createElement('option'); o.value=name; o.textContent=name; if(name===params.tree_species) o.selected=true; sel.appendChild(o); }
      sel.addEventListener('change',()=>speciesWrite(sel.value));
      row.append(lab,sel); controlEls.tree_species={input:sel,row}; row.dataset.tipKey='tree_species';
    } else if(item[0]==='btn'){
      const [,label,fn,glyph]=item;
      const b=document.createElement('button'); if(glyph) b.append(icon(glyph)); b.append(label); b.addEventListener('click',fn);
      row.classList.add('btn'); row.appendChild(b); row.dataset.tipKey=label;
    }
    const key=item[0]==='species' ? null : item[0]==='btn' ? null : item[1];
    if(key){                                                   // ↺ while the row differs from the saved look (markPanel)
      const rs=mkBtn('↺',()=>lookReset(key)); rs.className='rs'; rs.hidden=true; rs.title='back to the saved look';
      row.append(rs); controlEls[key].rs=rs;
    }
    if(FIDELITY_KEYS.includes(item[1])){
      const key=item[1],scope=item[0]==='s'?item[6]:item[4];
      const inherit=mkBtn('use session',()=>panelInherit(key,scope));
      inherit.dataset.inherit=key;
      row.append(inherit);
    }
    container.appendChild(row);
  }
}
// ===========================================================================
// INERT ROWS (spec/model/receivers.md). A knob the current look never reads is a slider that lies: you drag it and the frame does
// not move. Those rows go away instead. Two kinds of gate, and they compose.
//
// THE CAMERA GATE asks the transport registry rather than restating it. A camera speaks a fixed list of uniform
// GROUPS (CAMERAS[cam].groups); a knob whose group is not on that list is never uploaded, never declared, and
// cannot reach the frame — so the table below only has to say which group carries each knob, which is the same
// pairing GROUP_UPLOAD's bodies make. A camera that gains or loses a group re-gates the panel with it.
//
// THE LOCAL GATE is the handful of knobs a toggle or a zero switches off INSIDE a camera that does read them —
// the "gate" the params/GLSL comments already name (window w·h = 0, mullion tau 0, glow_bleed 0, eclipse off).
// Nothing here changes a param: hiding a row leaves its value in the look, exactly where a preset put it.
// ===========================================================================
const CAM_GROUP = {   // knob -> the transport uniform group that carries it to the shader
  view_pitch_deg:'rayView', view_yaw_deg:'rayView', view_fov_deg:'rayView',   // the curtain is seen head-on: no ray camera, so no tilt/orbit/lens
  view_look_up_deg:'floor',   // the floor camera's alone: the sky view's pitch is already its gaze
  far_smear:'floor', park_throw:'floor', ground_r:'floor', ground_g:'floor', ground_b:'floor',    // an albedo needs a floor to reflect off
  tree_view:'floor', tree_tone:'floor', bark_r:'floor', bark_g:'floor', bark_b:'floor',   // the tree is seen from the floor camera alone
  cloth_distance_m:'cloth',
  fabric_tt:'fabric', fabric_tint_r:'fabric', fabric_tint_g:'fabric', fabric_tint_b:'fabric',
  fold_depth:'fabric', fabric_nap:'fabric', fold_scale:'fabric', fold_coarsen:'fabric', fold_warp:'fabric',
  velvet_sheen:'fabric', fabric_scatter:'fabric',
  mullion_tau:'window', mullion_pitch_m:'window', mullion_bar_m:'window', mullion_depth_m:'window',
  window_w_m:'window', window_h_m:'window', window_cx_m:'window', window_cy_m:'window', window_wall:'window',
  tent_ridge_h_m:'tent', tent_half_w_m:'tent', tent_crown_w_m:'tent', tent_shoulder_h_m:'tent', tent_shoulder_w_m:'tent',
  tent_len_m:'tent', tent_end_lean:'tent', tent_end_apex_h_m:'tent', tent_hip_rake:'tent', tent_eye_h_m:'tent',
  tent_fade:'tent', tent_seam:'tent', tent_mesh:'tent',
  sky_scatter:'sky',
  sun_cosine:'transport',          // the uniform rides every camera's head group (the sky view's too, where the factor is always 1: radiance has no surface), so head cannot tell the sky view apart; 'transport' stands in for "has a cast": the floor, the cloth and the tent speak it and the sky view (head, not transport) does not, so the row is live where the beam lands on a receiver (spec/model/light.md)
  canopy_fill:'fill', fill_scatter:'fill', ground_bounce:'fill', fill_directions:'fill', fill_resolution:'fill',   // the sky view lights no surface, so it speaks no fill group (spec/model/fill.md)
  litter:'litter', litter_age:'litter', litter_drift_m:'litter', leaf_wetness:'litter', litter_resolution:'litter',   // only the floor reflects, so only the floor has fallen leaves to reflect off (spec/model/season.md): the cloth transmits and the sky view has no surface
  edge_area:['beam','sky'],        // the same two groups carry its uniform: the cast cameras' beam group and the sky view's own
  leaf_diffuse:['beam','sky'],     // the beam's k is read at the cast cameras' taps (their beam group) and, as the lantern's disk and glow (spec/model/sky-view.md), by the sky view's own group — any one of them
  chromatic_aberration:'ca',       // the sky view runs no cast, so there is no transport shift to split by wavelength
  faithful_canopy:'faith',         // the enclosure and the sky view force the layer tier and bake no faith texture
};
const faithLive = (cam) => params.faithful_canopy && !!CAMERAS[cam].faith;   // faithfulOn(), read off the registry
const apertureOn = () => params.window_w_m*params.window_h_m > 0;
const turning = () => senescing(params);                                     // the grove's own senescing gate (komorebi-season.js): past turn_start, or past the earliest tree's turn when tree_clock_spread opens it sooner
const dropping = () => turning() && params.leaf_drop > 0;                    // abscission's own gate (leaf_drop > 0, komorebi-grove.js), behind the season's
const carpeted = () => dropping() && params.litter > 0;                      // the litter carpet's own gate (spec/model/season.md): it lays the leaves leaf fall lets go of, so with none falling there is nothing to bake
const glowOn = (cam) => cam !== 'floor' && params.glow_bleed > 0;            // the diffusion tier's own gate (render.js drawFrameInto)
const fillOpen = () => params.canopy_fill > 0;                               // the sky fill's own gate (spec/model/fill.md): until it opens nothing bakes
const splitOn = () => params.leaf_diffuse > 0;                               // a leaf is not a window (spec/model/leaf.md): the P0b albedo is the proxy this replaces, and is off above 0
const LOCAL_GATE = {   // knob -> what else has to be true inside a camera that does carry it
  tilt_shadow: faithLive,                                 // the faithful cast's own: the layer bake stamps plan footprints
  tree_view: (cam) => params.standing_scene && faithLive(cam),   // a tree standing in the scene, cast faithfully: the overhead park's canopy is endless and above the frame
  tree_tone: (cam) => params.tree_view && params.standing_scene && faithLive(cam),
  bark_r: (cam) => params.tree_view && params.standing_scene && faithLive(cam), bark_g: (cam) => params.tree_view && params.standing_scene && faithLive(cam), bark_b: (cam) => params.tree_view && params.standing_scene && faithLive(cam),
  edge_area: () => !splitOn(),                            // above leaf diffuse 0 every texel is already a mixture (spec/model/leaf.md): the knob has nothing left to change
  receiver: () => !params.sky_view,                       // looking up overrides the receiver outright — there is no surface to pick
  eclipse_amount: () => params.eclipse,
  far_smear: () => params.view_pitch_deg > 0,             // the far-field footprint is exactly 0 at pitch 0 (spec/model/camera.md)
  park_throw: () => !params.standing_scene && !params.receiver,   // a standing scene and the cloth always throw: the knob is the overhead park's
  view_extent_m: (cam) => CAMERAS[cam].groups.includes('floor') || CAMERAS[cam].groups.includes('cloth') || glowOn(cam),   // elsewhere it survives only as the glare radius' divisor
  glow_bleed: (cam) => cam !== 'floor',
  glow_bleed_m: (cam) => glowOn(cam),
  mullion_pitch_m: () => params.mullion_tau > 0,
  mullion_bar_m: () => params.mullion_tau > 0,
  mullion_depth_m: () => params.mullion_tau > 0 || apertureOn(),   // the aperture is the window's outermost bar: it throws from the same plane
  window_cx_m: apertureOn, window_cy_m: apertureOn, window_wall: apertureOn,
  drift_speed: () => params.drift_auto && params.drift_amount > 0,
  adaptive_idle_fps: () => params.adaptive_motion,
  leaf_variety: () => !!LEAF_SHAPES[params.leaf_shape],      // only an outline has rows to vary (spec/model/leaf.md): the ellipse's leaf is one stamp, so the knob would act on nothing
  anthocyanin: turning, tannin: turning, wall_fraction: turning, turn_exposure: turning,   // senescence (spec/model/season.md): until a leaf has begun to turn (phenology past turn_start) its tau is the authored summer one, whatever these say
  turn_span: turning, turn_spread: turning,
  leaf_out_span: () => params.leaf_out_end > 0, leaf_out_spread: () => params.leaf_out_end > 0, leaf_green_span: () => params.leaf_out_end > 0,   // the spring (spec/model/season.md Leaf-out): its shape, shown while it is on
  young_depth: () => params.leaf_out_end > 0, young_red: () => params.leaf_out_end > 0,
  tree_clock_spread: turning, tree_pigment_spread: turning,   // spec/model/season.md: a tree's lead and depth act on a leaf that can be turning — the same gate the pigments sit behind, which opens by the lead's own reach
  leaf_drop: turning,                                     // abscission (spec/model/season.md): the same season gate the pigments sit behind — before a leaf can be turning, no leaf is about to fall
  drop_exposure: () => dropping() && !(params.drop_after_turn > 0), drop_start: () => dropping() && !(params.drop_after_turn > 0), drop_span: () => dropping() && !(params.drop_after_turn > 0),   // ride on leaf fall: with it at 0 nothing drops, so when and in what order are moot; after its turn the day is the turn's end plus the lag and these are not read
  drop_after_turn: dropping,                              // a leaf lets go after it has turned (spec/model/season.md): with nothing falling there is no day to bind to the turn
  drop_lag: () => dropping() && params.drop_after_turn > 0,
  litter: dropping,                                       // the carpet (spec/model/season.md): the leaves it lays are the ones leaf fall lets go of
  litter_age: carpeted, litter_drift_m: carpeted, leaf_wetness: carpeted, litter_resolution: carpeted,   // sliders on a bake that does not run until the gate is open and a leaf can have fallen
  exposure_absolute: () => (turning() && params.turn_exposure > 0) || (dropping() && !(params.drop_after_turn > 0) && params.drop_exposure > 0),   // it chooses what the exposure order is made of, and two read that order: sun first, and the fall while leaves let go by the light (the engine's ordered(), komorebi-season.js, read through this panel's own turning()/dropping() like the drop rows) — with neither there is no order for it to change
  sky_scatter: () => !splitOn(),                          // the sky view's twin of fill_scatter (spec/model/sky-view.md): above leaf_diffuse 0 the leaf is a lantern and its measured glow replaces this authored one — counting both would count it twice
  fill_scatter: (cam) => fillOpen() && !splitOn() && CAMERAS[cam].groups.includes('floor'),   // the floor alone reads the proxy's scattered light; the cloth and the tent take the skylight through the canopy and nothing else. Above leaf_diffuse 0 the measured diffuse light replaces it, so the slider would lie
  ground_bounce: fillOpen,                               // part of S, which only a fill bakes
  fill_directions: fillOpen, fill_resolution: fillOpen,   // sliders on a bake that does not run while canopy_fill is 0
  show_layer: (cam) => !faithLive(cam),                   // faithful mode taps one texture; the layer slices aren't baked
  show_layer_index: (cam) => params.show_layer && !faithLive(cam),
};
const GATED_KEYS = [...new Set([...Object.keys(CAM_GROUP), ...Object.keys(LOCAL_GATE)])];
function rowLive(key, cam){
  const g = CAM_GROUP[key];
  if(g && ![].concat(g).some(name => CAMERAS[cam].groups.includes(name))) return false;   // a knob carried by several groups is live where any one of them is spoken
  const gate = LOCAL_GATE[key];
  return gate ? !!gate(cam) : true;
}
// Everything the predicates above read, in one string — so the DOM pass below runs on a CHANGE and not on a
// frame. It is called per frame (params move under transitions and macros too, not just under these rows).
function gateSig(){
  const cam = cameraFor(params);
  return [cam, params.eclipse, params.view_pitch_deg>0, params.glow_bleed>0, params.mullion_tau>0, apertureOn(),
          params.drift_auto && params.drift_amount>0, params.adaptive_motion, params.show_layer, faithLive(cam), turning(), params.turn_exposure>0, params.leaf_drop>0, params.drop_after_turn>0, params.drop_exposure>0, params.litter>0, fillOpen(), splitOn(), params.leaf_shape].join('|');
}
let gateSigLast = null;
function refreshGates(){
  const sig = gateSig(); if(sig === gateSigLast) return;
  gateSigLast = sig;
  const cam = cameraFor(params);
  for(const key of GATED_KEYS) if(controlEls[key]) controlEls[key].row.hidden = !rowLive(key, cam);
  // an area, a sub-group or a heading with nothing left under it would dangle (the whole Lab, once you look up),
  // so they follow their rows — a sub-group's rows count toward its area too.
  for(const d of dev.querySelectorAll('details')) d.hidden = ![...d.querySelectorAll('.ctl')].some(r => !r.hidden);
  let head=null, any=false;
  for(const el of dev.children){
    if(el.tagName === 'H2'){ if(head) head.hidden = !any; head = el; any = false; continue; }
    if(!el.hidden) any = true;
  }
  if(head) head.hidden = !any;
  adv?.gates();
}

// THE DOCKED PANEL'S MARKS: a row that differs from the saved look shows ↺ and its value marked, an area and a shelf count theirs
// (data-changed, which the CSS draws, so a heading's text stays its name), the head line counts them all and offers undo all and
// save, and each track ticks where the saved look has it. Laid at most once a frame, and only while the workspace is up.
let markSoon=0, wsHead=null;   // wsHead(n): the head line's own update, once buildPresetUI has laid it
function markPanel(){
  if(markSoon || dev.classList.contains('hidden')) return;
  markSoon=requestAnimationFrame(()=>{
    markSoon=0;
    const changed=lookChanged();
    for(const [k,c] of Object.entries(controlEls)){
      const on=changed.has(k);
      c.row.classList.toggle('changed', on);
      if(c.rs) c.rs.hidden=!on;
      if(c.home){
        const h=lookHome(k);
        c.home.hidden=typeof h!=='number';
        if(typeof h==='number') c.home.style.left=`${clamp((h-c.min)/(c.max-c.min),0,1)*100}%`;
      }
    }
    for(const d of dev.querySelectorAll('details')){
      const n=d.querySelectorAll('.ctl.changed').length, s=d.querySelector(':scope > summary');
      if(n) s.dataset.changed=String(n); else delete s.dataset.changed;
    }
    wsHead?.(changed.size);
  });
}
function syncControl(key){ adv?.sync(key); markPanel(); syncDockedControl(key); }
function syncDockedControl(key){ const c=controlEls[key]; if(!c)return;
  if(FIDELITY_KEYS.includes(key)){
    const request=eng.authored[key];
    c.input.value=request??params[key];
    if(c.valEl)c.valEl.textContent=fmt(request??params[key]);
    const inherit=c.row.querySelector('[data-inherit]');
    inherit.textContent=request===undefined?'session':'use session';
    inherit.title=`effective ${params[key]} · ceiling ${eng.session.ceilings[key]}`;
    return;
  }
  if(c.input.type==='checkbox') c.input.checked=!!params[key]; else c.input.value=params[key];
  if(c.valEl) c.valEl.textContent=fmt(params[key]); }
function syncAllControls(){ homeStale=true; for(const k in controlEls) syncControl(k); adv?.syncAll(); tryCapture(); syncMacroControls(); midi?.look(); }   // every load of a look lands here: the try-out's home is the look's own values

// ===========================================================================
// The playful + minimalist surfaces (the mode ladder's upper rungs) and the
// CONTROL BUS they drive. Every high-level control writes bus keys; the bus
// (macros.js) turns one t into the authored param recipe and this applier
// lands it on the live engine. A future MIDI/audio source calls the same
// bus.set and needs nothing from this file.
// ===========================================================================
// THE TWEEN'S COST GATE (macros.js: a `tween` macro applies the recipe each tick, at scope 'season'). The apply is CPU, so it is timed
// where it happens: an EMA of what applyScope('season') costs. Over 12 ms the next live apply waits cost/0.30 ms of wall
// time (applies take at most ~30% of it) — the ease keeps running on the clock meanwhile (tickTween hands the bus the
// summed dt, which a one-pole composes exactly, until the bus's step clamp binds), so the catch-up is a bigger step, not a stall. Over 50 ms on the EMA
// the look falls back to the old behaviour: no live applies, one exact apply on release. The cost is the look's own, and the engine decides what an apply is:
// the fall half of the axis only moves the season set, so the engine re-runs the season arithmetic over the grove's cached leaves (spec/model/season.md "Re-seasoning");
// the spring half moves structure and regrows. Measured with bun at t 0.9 (median of 11), regrow -> re-season: afternoon 7 62 -> ~6 ms (summer's own regrow is
// 15), the void 154 -> ~14 (47), montebello 12 -> ~1 (3.3). Both big looks stay under the 50 ms line, which used to take them out of the live half. The first apply
// of a drag on a grove without the cache is a full build (the regrow's cost, plus the record): a one-off the next tick never pays again, so it is NOT measured —
// it would seed the EMA over the off line on a heavy fall look and latch the fallback for the whole drag (unless it follows another build: the spring half regrows
// every tick and stays gated). The thresholds and the EMA step live in macros.js, tweenGateStep.
let tweenCost = 0, tweenWaitUntil = 0, tweenOff = false, tweenPath = null, tweenAcc = 0, tweenLast = performance.now();
function endTween(){ bus.cancel(); tweenCost = 0; tweenWaitUntil = 0; tweenOff = false; tweenPath = null; tweenAcc = 0; }   // any route that loads a look: or the tween keeps writing CANOPY keys over it
function tickTween(){
  const now = performance.now(), dt = Math.min(0.1, (now - tweenLast) / 1000);   // a tab that slept must not jump the ease
  tweenLast = now;
  tweenAcc += dt;
  if(tweenOff || eng.trans.active || now < tweenWaitUntil) return;              // a look in transition owns the canopy keys
  const d = tweenAcc; tweenAcc = 0;
  bus.tick(d);
}
const bus = createBus(() => params, (dict, scope, _live) => {
  Object.assign(params, dict);
  for(const k in dict){ maybeClearSpecies(k); syncControl(k); }   // the advanced sliders track the macro underneath
  if(scope === 'season'){
    const t0 = performance.now();
    const path = applyScope(scope);
    const g = tweenGateStep({ cost: tweenCost, waitUntil: tweenWaitUntil, off: tweenOff, last: tweenPath }, performance.now() - t0, path, t0);
    tweenCost = g.cost; tweenWaitUntil = g.waitUntil; tweenOff = g.off; tweenPath = g.last;
  } else if(scope !== null) applyScope(scope);
});
const macroEls = {};      // bus key -> range input (play + strip surfaces; pad handled separately)
let padDot=null, padEl=null;
let padDown=false;        // module-level so a panel slide/mode switch can end an in-flight pad drag

function macroSlider(busKey, label){
  const m = MACROS[busKey];
  const row=document.createElement('div'); row.className='ctl';
  const lab=document.createElement('label'); lab.textContent=label ?? m.label;
  const inp=document.createElement('input'); inp.type='range'; inp.min=0; inp.max=1; inp.step=0.005;
  inp.value=bus.get(busKey);
  if(m.live || m.tween) inp.addEventListener('input', ()=>bus.set(busKey, parseFloat(inp.value)));   // a tween macro's slider is a TARGET: onFrame's tickTween eases to it
  else inp.addEventListener('change', ()=>bus.set(busKey, parseFloat(inp.value)));   // regrows the grove: on release only
  if(m.tween) inp.addEventListener('change', ()=>{ if(tweenOff){ bus.set(busKey, parseFloat(inp.value)); bus.tick(1e9); } });   // fallback look: one exact apply on release
  row.append(lab,inp);
  if(!macroEls[busKey]) macroEls[busKey]=[];
  macroEls[busKey].push(inp);
  return row;
}
function presetRow(arrows){                         // the sidebar's is the name alone, its title: the keys and a swipe step the look
  const row=document.createElement('div'); row.className='preset';
  const name=document.createElement('span'); name.className='name';
  if(arrows){
    const prev=document.createElement('button'); prev.textContent='‹';
    const next=document.createElement('button'); next.textContent='›';
    prev.addEventListener('click', ()=>stepPreset(-1));
    next.addEventListener('click', ()=>stepPreset(1));
    row.append(prev,next);   // both arrows together, title after — the buttons stay put however long the name runs
  }
  row.append(name);
  name.addEventListener('click', openStories);       // the look's name opens the stories
  presetNameEls.push(name);
  return row;
}
const presetNameEls=[];
function syncPlayPreset(){   // the stepper labels mirror the name, and the dials follow the look it names
  if(presetSel) for(const el of presetNameEls) el.textContent = entryName(stateNow(), getStored(), activeList(), presetSel.value);
  if(presetSel) syncStoryLines();
  tryArrange();
}

// ---- THE STORIES: a list is a story you are in. The look's name opens every story, the one you are in open on its looks, so a later
// look is one tap away; the story line (the look box's, and under the zen name) names the story and your place in it, and opens them
// too. They are the one place a list is picked. A <dialog> in the top layer, so it stays inside a fullscreen page. ----
const storyEls=[];
const storiesEl=document.createElement('dialog'); storiesEl.className='stories'; document.body.appendChild(storiesEl);
// EVERY MODAL (the stories, Settings, a question) closes on a click outside it, a question's as its cancel. Outside is off the dialog's
// box, where its backdrop is (the backdrop's clicks land on the dialog itself), and the press began there too, so a drag that starts
// in a field and is let go past the edge closes nothing.
const offDialog=(e)=>{ const d=e.target; if(!(d instanceof HTMLDialogElement) || !d.open) return null;
  const r=d.getBoundingClientRect(); return e.clientX<r.left || e.clientX>r.right || e.clientY<r.top || e.clientY>r.bottom ? d : null; };
let pressedOff=null;
document.addEventListener('pointerdown',(e)=>{ pressedOff=offDialog(e); }, true);
document.addEventListener('click',(e)=>{ const d=offDialog(e); if(d && d===pressedOff) d.close(); pressedOff=null; }, true);
const storyName = (list=activeList()) => listChoicesNow().find(l=>l.value===list)?.label ?? '';
function storyPlace(){
  const list=listEntries(), i=list.findIndex(e=>e.value===presetSel.value);
  return i<0 ? '' : `${i+1} of ${list.length}`;
}
function storyText(){ const at=storyPlace(); return at ? `${storyName()} · ${at}` : storyName(); }
function storyLine(){
  const b=document.createElement('button'); b.className='storyline'; b.title='the stories';
  b.addEventListener('click', openStories);
  storyEls.push(b);
  return b;
}
function syncStoryLines(){
  const text=storyText();
  for(const el of storyEls) el.textContent=text;
  if(coarse) fillLookName();
}
function openStories(){
  if(storiesEl.open) return;
  storiesEl.innerHTML='';
  const h=document.createElement('h2'); h.textContent='stories';
  const done=mkBtn('done',()=>storiesEl.close()); done.className='done';
  storiesEl.append(h, done);
  const active=activeList();
  let expanded, items;
  for(const l of listChoicesNow()){
    const here=l.value===active;
    const b=mkBtn(l.label,()=>{
      items?.remove();
      expanded?.setAttribute('aria-expanded','false');
      if(expanded===b){ expanded=null; return; }
      expanded=b;
      b.setAttribute('aria-expanded','true');
      const ol=document.createElement('ol'); ol.className='story-looks';
      items=ol;
      b.after(ol);
      const status=(message)=>{
        const li=document.createElement('li'); li.textContent=message;
        ol.replaceChildren(li);
      };
      const show=(available)=>{
        if(!ol.isConnected) return;
        ol.removeAttribute('aria-busy');
        const state=stateNow(), stored=getStored();
        const list=entries(state, stored, l.value, !!arb?.signedIn());
        if(!available || !list.length){ status(available ? 'no presets' : 'could not load presets'); return; }
        ol.replaceChildren();
        for(const e of list){
          const li=document.createElement('li');
          const lb=mkBtn(e.label,()=>{
            const value=selectionAfter(state, stateNow(), l.value, e.value, arb?.landings());
            if(!value) { show(true); return; }
            storiesEl.close();
            if(l.value!==activeList()) setActive(l.value, value);
            else if(value!==presetSel.value) goTo(value);
          });
          if(l.value===activeList() && e.value===presetSel.value) lb.className='on';
          li.appendChild(lb); ol.appendChild(li);
        }
      };
      if(l.value!==activeList() && arb?.online() && /^arb:\d+$/.test(l.value)){
        ol.setAttribute('aria-busy','true');
        status('loading presets…');
        arb.refreshList(l.value).then(show);
      } else show(true);
    });
    b.className=`story${here?' on':''}`; b.dataset.list=l.value;
    b.setAttribute('aria-expanded','false');
    storiesEl.appendChild(b);
    if(here) b.click();
  }
  if(arb?.info().offline){ const p=document.createElement('p'); p.className='offline'; p.textContent='offline: these are the copies kept here'; storiesEl.appendChild(p); }   // arboretum could not be reached
  storiesEl.showModal();
  storiesEl.querySelector('.story-looks .on')?.scrollIntoView({ block:'center' });
}
// An icon button: the glyph (icons.js), named for whoever cannot see it (title, aria-label).
function iconBtn(name, label, fn){
  const b=mkBtn('',fn); b.classList.add('ico'); b.append(icon(name)); b.title=label; b.setAttribute('aria-label',label);
  return b;
}
// THE SIDEBAR'S DEPTH: simple, advanced, or the workspace (a desktop's: a phone has no room beside the picture), one icon each,
// the one you are on lit. Every surface that shows it shows the same state.
const DEPTHS=[['simple','leaf','simple'],['adv','faders','advanced'],['ws','layout','workspace']];
const depthEls=[];
const depthNow = () => (settings.workspace ? 'ws' : settings.depth);
function depthControl(){
  const d=document.createElement('div'); d.className='depth';
  for(const [depth,glyph,label] of DEPTHS){
    if(depth==='ws' && coarse) continue;
    const b=iconBtn(glyph,label,()=>{
      if(depth==='ws'){ setWorkspace(true); return; }
      settings.depth=depth; saveSettings();
      if(settings.workspace) setWorkspace(false); else placeDev();
    });
    b.dataset.depth=depth; d.appendChild(b);
  }
  depthEls.push(d); syncDepth();
  return d;
}
function syncDepth(){ for(const d of depthEls) for(const b of d.children) b.classList.toggle('on', b.dataset.depth===depthNow()); }
// ▶/■ shows only while the active playlist carries dwell times (a shipped or cloud playlist); your looks have none. Playing
// (playlists.js makePlayer) holds each look for its dwell and then steps to the next, which fades in over its own
// crossfade; the dwell starts once that look has arrived (goTo). ▶ steps to the next look at once: pressing it never waits out the
// look it was pressed on.
const playBtns=[];
const player=makePlayer({ timing:(value)=>timing(stateNow(), activeList(), value), advance:playStep, onChange:()=>syncPlayButtons() });
// An edit of the look is yours to hear out: play never fights it, it stops.
const stopPlay=()=>player.stop();
function playButton(){
  const b=document.createElement('button'); b.className='playstop ico';
  b.addEventListener('click',()=>{ if(player.playing) player.stop(); else player.start(presetSel.value, { now:true }); });
  playBtns.push(b);
  return b;
}
function syncPlayButtons(){
  const on=plays(stateNow(), activeList()), p=player.playing;
  for(const b of playBtns){ b.hidden=!on; b.title=p?'stop':'play'; b.setAttribute('aria-label',b.title); b.replaceChildren(icon(p?'stop':'play')); }
}
function syncMacroControls(){
  trySeat();
  for(const key in macroEls){
    const t = bus.get(key);
    const usable = macroUsable(key, params);
    for(const inp of macroEls[key]){
      inp.value = t;
      inp.disabled = !usable;                       // a gated macro greys out rather than trampling a hand-tuned look
      inp.parentElement.classList.toggle('off', !usable);
      inp.parentElement.title = usable ? '' : 'tuned for the floor looks — no honest effect on this one';
    }
  }
  if(padDot && padEl){
    const x=bus.get('wind_x'), y=bus.get('wind_y');
    padDot.style.left=`${x*100}%`; padDot.style.top=`${(1-y)*100}%`;
  }
}
// ---- try-out: dials that each write only their own parameter(s), starting from the
// look's own value ("home", captured whenever a look has loaded — a drag never re-captures it), so touching one at rest
// changes nothing. The thumbs are derived from the live params, so a mode switch re-seats them where they were left.
// A dial can be built into any surface (tryDial): the playful sidebar and the zen strip each hold their own instances, and which
// dials a surface holds follows the look (tryArrange).
const TRY_FALL = { anthocyanin: 0.4, tannin: 0.2, wall_fraction: 0.2, turn_exposure: 1, leaf_drop: 1 };   // inert at phenology <= 0.6: the left end stays the look's own picture
// every parameter a dial writes, and the rebuild it needs: home is captured for each, and "as it was" re-applies the scopes of what moved
const TRY_SCOPE = { core_angular_radius_deg:'source', core_weight_fraction:'source', cloud_thickness:'source', foliage_density:'density',
  sun_azimuth_deg:'', sun_elevation_deg:'', phenology:'season', ...Object.fromEntries(Object.keys(TRY_FALL).map((k) => [k, 'season'])) };
let tryHome = null;
let tryAz = 0, tryTime = 0;   // the sun dial's offset (degrees) and the time dial's (hours) from home; both write the sun, so both live here (reset with home)
const tryDials = [];     // every instance: {name, inp, tick, row, seat(), home(), usable()?, surface}
function tryCapture(){
  tryHome = {}; for(const k in TRY_SCOPE) tryHome[k] = params[k] ?? 0;
  tryAz = 0; tryTime = 0;
  tryArrange();
  trySeat();
}
function trySeat(){
  if(!tryHome) return;
  for(const d of tryDials){
    d.inp.value = d.seat(); d.tick.style.left = `${d.home()*100}%`;
    const off = d.usable ? !d.usable() : false;    // a dial this look cannot use stays in place, dimmed, and says why when touched
    d.inp.disabled = off; d.row.classList.toggle('off', off);
  }
}
// A DIAL THAT REGROWS OR RE-SEASONS answers like the others: a move applies at once. An input event fires several times a frame and each apply is a regrow
// or a re-season (spec/model/season.md "Re-seasoning"), so a frame takes one: a move the frame has already spent its apply on is held, and that frame's clock (tryFrameTick,
// from onFrame) lands the latest, so the picture is never more than a frame behind the finger. A step is as wide as the finger moved. It waits while a
// transition runs (a route owns the grove); the release lands exactly where the thumb is. What a held move writes is made when it lands (`make`), so a
// move held across a route reads the arrived look's home. Two such dials held at once share the frame's apply: their writes merge, under a regrow if
// either regrows.
let tryWant = null, trySpent = false;
function tryFrameCancel(){ tryWant = null; trySpent = false; }
function tryFrameMove(make, scope){
  if(trySpent || eng.trans.active){
    const was = tryWant;
    tryWant = was ? { make:() => ({ ...was.make(), ...make() }), scope: was.scope === scope ? scope : 'canopy' } : { make, scope };
    return;
  }
  tryWant = null; trySpent = true;
  tryWrite(make(), scope);
}
function tryFrameTick(force){                      // each frame, and the release (force)
  if(tryWant !== null && !eng.trans.active){
    const w = tryWant; tryWant = null;
    tryWrite(w.make(), w.scope);
    trySpent = !force;                             // the frame's own landing spends the next frame's apply; a release spends nothing
    return;
  }
  trySpent = false;
}
function trySeasonDict(v){                         // the season's clock, and montebello's capacities wherever the look has none, so a summer look turns too
  const dict = { phenology:v };
  for(const k in TRY_FALL) if(!tryHome[k]) dict[k] = TRY_FALL[k];
  return dict;
}
function tryWrite(dict, scope){                    // the bus applier's own landing for one dict
  Object.assign(params, dict);
  for(const k in dict){ maybeClearSpecies(k); syncControl(k); }
  applyScope(scope);
}
// The time dial moves the sun along the editor's own clock model (updateSunFromTime's el(H), az(H)) from where the look's sun already is:
// the look's home sun fixes an hour angle H0 (afternoon when it sits west of south), d hours later H = H0 + 15°·d, and the sun moves by the
// model's change in elevation and azimuth between the two. d = 0 is the look's own sun exactly; time_of_day is never written.
function timeSunDelta(d){
  if(!d) return { el: tryHome.sun_elevation_deg, az: 0 };
  const lat = (params.latitude || 0) * DEG, cl = Math.cos(lat) || 1e-9;
  const el = (H) => Math.asin(clamp(cl * Math.cos(H), -1, 1)) / DEG;
  const az = (H) => 180 + Math.atan2(Math.sin(H), Math.cos(H) * Math.sin(lat)) / DEG;
  const a0 = tryHome.sun_azimuth_deg, e0 = tryHome.sun_elevation_deg;
  const H0 = Math.acos(clamp(Math.sin(e0 * DEG) / cl, -1, 1)) * (a0 >= 180 ? 1 : -1), H = H0 + 15 * DEG * d;
  return { el: clamp(e0 + (el(H) - el(H0)), 15, 90), az: az(H) - az(H0) };
}
function trySunWrite(){                            // the one place the two sun dials land: home + sun-dial offset + the time dial's azimuth delta
  const t = timeSunDelta(tryTime);
  tryWrite({ sun_azimuth_deg:(((tryHome.sun_azimuth_deg + tryAz + t.az) % 360) + 360) % 360, sun_elevation_deg:t.el }, '');
}
const tryFrac = (v, lo, hi) => clamp((v - lo) / (hi - lo), 0, 1);
// Keep the look's own light at home; either side follows the focus recipe toward its crisp or soft end.
function tryFocusWrite(v){
  const home = macroValue('focus', tryHome), dict = macroParams('focus', v);
  if(Math.abs(v - home) <= TRY_SPECS.focus.step/2){
    for(const k in dict) dict[k] = tryHome[k];
  } else {
    const from = macroParams('focus', home).core_weight_fraction;
    const end = macroParams('focus', v < home ? 0 : 1).core_weight_fraction;
    dict.core_weight_fraction = tryHome.core_weight_fraction + (end - tryHome.core_weight_fraction)*(dict.core_weight_fraction - from)/(end - from);
  }
  tryWrite(dict, 'source');
}
const TRY_SPECS = {
  focus: { ends:['crisp','soft'], min:0, max:1, step:0.005,
    means:"<b>How sharp the sun is.</b> A small, bright sun draws every dapple crisp; a wide, hazy one melts them soft.",          // the focus macro itself (the sun's core and its share of the light), with a home and a way back
    seat:() => bus.get('focus'), home:() => macroValue('focus', tryHome),
    write:tryFocusWrite },
  cloudiness: { tab:'clouds', ends:['clear','overcast'], min:0, max:0.6, step:0.005,
    means:"<b>Cloud over the sun.</b> Thin cloud softens the dapples; overcast spreads the light until the shade is even.",
    seat:() => clamp(params.cloud_thickness, 0, 0.6), home:() => tryFrac(tryHome.cloud_thickness, 0, 0.6),
    write:(v) => tryWrite({ cloud_thickness:v }, 'source') },
  density: { ends:['sparse','full'], min:0.6, max:1.4, step:0.01,
    means:"<b>How full the leaves are</b>, around this look's own canopy: fewer leaves let more of the sun through.",
    seat:() => tryHome.foliage_density ? params.foliage_density / tryHome.foliage_density : 1, home:() => 0.5,
    write:(m) => tryWrite({ foliage_density:tryHome.foliage_density * m }, 'density') },
  sun: { ends:['←','→'], min:-90, max:90, step:1,
    means:"<b>Where the light comes from.</b> Turns the sun round the sky, up to a quarter turn either way, and the dapples lean with it.",
    seat:() => tryAz, home:() => 0.5,
    write:(d) => { tryAz = d; trySunWrite(); } },
  time: { ends:['earlier','later'], min:-2, max:2, step:0.05,
    means:"<b>The hour.</b> Up to two hours earlier or later along the sun's own path: the light climbs or sinks, and the dapples gather or stretch.",
    seat:() => tryTime, home:() => 0.5,
    write:(d) => { tryTime = d; trySunWrite(); } },
  season: { ends:['green','fallen'], min:0.6, max:0.95, step:0.005,
    means:"<b>The year's turn.</b> From summer's green through autumn's colour to the leaves letting go.",
    seat:() => clamp(params.phenology, 0.6, 0.95), home:() => tryFrac(tryHome.phenology, 0.6, 0.95),
    usable:() => macroUsable('season', params), why:'this place is seen from below: its season is its own',
    write:(v) => tryFrameMove(() => trySeasonDict(v), 'season'),   // at once, one a frame (tryFrameMove)
    commit:() => tryFrameTick(true) },              // on release, exactly where the thumb is
  // the air's haze, the macro's own recipe (afternoon 4 → 4b), with the look's own air kept at home as the focus dial keeps its light
  haze: { ends:['clear','hazy'], min:0, max:1, step:0.005,
    means:"<b>The air between you and the light.</b> Clear, or a soft haze that lifts the shade and dulls the sun.",
    seat:() => macroValue('haze', params), home:() => macroValue('haze', tryHome),
    usable:() => macroUsable('haze', params), why:'this place keeps its own air',
    write:(v) => { const dict = macroParams('haze', v);
      if(Math.abs(v - macroValue('haze', tryHome)) <= 0.0025) for(const k in dict) dict[k] = tryHome[k];
      tryWrite(dict, MACROS.haze.scope); } },
};
for(const k in MACROS.haze.stops[0].set) TRY_SCOPE[k] = MACROS.haze.scope;
// THE DIALS OF ONE SETTING: the setting itself across a range of its own, the two ends in words, the rebuild it needs. A look leads with them where
// presets.js PRIORITY names them. The advanced panel's own gate for the row (rowLive) says whether this look can use one: a pigment before the
// leaves can turn, the wet with no carpet laid, the moon with no eclipse. A regrow or a re-season lands one a frame, as the season does.
const TRY_PARAM = {
  droop:       { key:'droop', ends:['reaching up','weeping'], min:-0.6, max:0.8, step:0.01, scope:'canopy' },
  leaves:      { key:'leaves_per_cluster', ends:['few','many'], min:4, max:60, step:1, scope:'canopy' },
  reach:       { key:'branch_length_ratio', ends:['compact','reaching'], min:0.45, max:0.88, step:0.01, scope:'canopy' },
  limbs:       { key:'branch_pitch_deg', ends:['flat','steep'], min:5, max:70, step:1, scope:'canopy' },
  red:         { key:'anthocyanin', ends:['gold','red'], min:0, max:1.5, step:0.01, scope:'season', why:'the leaves have not begun to turn' },
  russet:      { key:'tannin', ends:['bright','russet'], min:0, max:1.2, step:0.01, scope:'season', why:'the leaves have not begun to turn' },
  'leaf fall': { key:'leaf_drop', ends:['holding on','let go'], min:0, max:1, step:0.01, scope:'season', why:'the leaves have not begun to turn' },
  'each tree': { key:'tree_pigment_spread', ends:['alike','each its own'], min:0, max:1, step:0.01, scope:'season', why:'the leaves have not begun to turn' },
  wet:         { key:'leaf_wetness', ends:['dry','soaked'], min:0, max:1, step:0.01, scope:'', why:'no leaves lie on the ground here' },
  wind:        { key:'wind_strength', ends:['still','strong'], min:0, max:2, step:0.01, scope:'' },
  gusts:       { key:'wind_gustiness', ends:['steady','gusty'], min:0, max:0.6, step:0.01, scope:'' },
  sparkle:     { key:'chromatic_aberration', ends:['clean','split'], min:0, max:6, step:0.05, scope:'', why:'this place is seen from below: no edge splits the light' },
  eclipse:     { key:'eclipse_amount', ends:['a bite','a crescent'], min:0, max:1, step:0.01, scope:'source', why:'no moon crosses this sun' },
};
for(const [name, p] of Object.entries(TRY_PARAM)){
  TRY_SCOPE[p.key] = p.scope;
  const frame = p.scope === 'canopy' || p.scope === 'season';
  TRY_SPECS[name] = { ends:p.ends, min:p.min, max:p.max, step:p.step, why:p.why ?? 'this place cannot use it', param:p.key,
    seat:() => clamp(params[p.key], p.min, p.max), home:() => tryFrac(tryHome[p.key], p.min, p.max),
    usable:() => rowLive(p.key, cameraFor(params)),
    write: frame ? (v) => tryFrameMove(() => ({ [p.key]:v }), p.scope) : (v) => tryWrite({ [p.key]:v }, p.scope),
    ...(frame ? { commit:() => tryFrameTick(true) } : {}) };
}
// One sentence while a dial moves, in the world's words, on the surface's caption line (tryCap); it goes quiet a moment after the hand does.
const TRY_SAYS = {
  focus: [[.33,'a small, sharp sun: every gap is a crisp image of it'],[.66,'the edges soften'],[2,'out of focus, like an old lens']],
  cloudiness: [[.2,'a bare sun: crisp dapples'],[.6,'thin cloud: the dapples soften'],[2,'overcast: the pattern melts into glow']],
  sun: [[.42,'the light comes from further one way'],[.58,'the sun where this place has it'],[2,'the light comes from further the other way']],
  time: [[.42,'earlier in the day'],[.58,'this place\'s own hour'],[2,'later in the day']],
  season: [[.15,'the last green days'],[.6,'the crown is turning'],[2,'the leaves let go']],
  density: [[.42,'fewer leaves, wider openings'],[.58,'as full as this place is'],[2,'a fuller canopy, smaller gaps']],
  haze: [[.3,'clear air'],[.7,'the air thickens'],[2,'hazy: the light goes soft and pale']],
  droop: [[.38,'the branches sweep up toward the light'],[.48,'the branches grow straight'],[2,'the branches weep toward the ground']],
  leaves: [[.3,'a few leaves to a twig: the light pours through'],[.65,'the twigs fill out'],[2,'every twig crowded with leaves']],
  reach: [[.35,'short branches, a compact crown'],[.65,'the branches reach out'],[2,'long branches, the crown opens wide']],
  limbs: [[.33,'the limbs spread flat'],[.66,'the limbs climb'],[2,'the limbs stand steep, the crown narrows']],
  red: [[.15,'a plain gold turn'],[.5,'orange, then red'],[2,'deep red, almost maroon']],
  russet: [[.2,'clear, bright colour'],[.55,'a russet comes in under the colour'],[2,'brown, like a beech holding on']],
  'leaf fall': [[.2,'the leaves hold on'],[.7,'leaves let go, each on its own day'],[2,'the crown lets go, the carpet thickens']],
  'each tree': [[.2,'the trees turn alike'],[.6,'each tree a little its own'],[2,'neighbours turn as differently as they can']],
  wet: [[.2,'dry leaves on the ground'],[.6,'damp: the carpet darkens'],[2,'soaked after rain, the colours run deep']],
  wind: [[.05,'still air'],[.5,'a breeze: the light slides'],[2,'a strong wind: the branches fight it and spring back']],
  gusts: [[.25,'a steady push'],[.6,'the wind surges and drops'],[2,'squalls: the branches swing back through rest']],
  sparkle: [[.05,'clean edges'],[.5,'colour at the edges of the light'],[2,'every dapple split into red and blue']],
  eclipse: [[.3,'the moon takes a bite of the sun'],[.7,'every dapple becomes the same crescent'],[2,'a thin crescent, everywhere at once']],
};
// WHAT A CONTROL OF THE SIMPLE DEPTH DOES, as the advanced depth teaches its rows: with a mouse a hover tip (tipsOn reads row._means),
// on touch a tap on its name shows the words under it, and another tap folds them.
function teach(row, nameEl, text){
  if(!text) return;
  if(!coarse){ row.dataset.tipKey ||= 'means'; row._means=text; return; }
  const m=document.createElement('div'); m.className='means'; m.hidden=true; m.innerHTML=text;
  nameEl.classList.add('teach');
  nameEl.addEventListener('click',()=>{ m.hidden=!m.hidden; nameEl.classList.toggle('open', !m.hidden); });
  row.append(m);
}
function tryCap(container){ const c=document.createElement('div'); c.className='cap'; container.appendChild(c); container._cap=c; }
function trySay(container, text){
  const c=container._cap; if(!c) return;
  c.textContent=text; c.classList.add('on');
  clearTimeout(c._t); c._t=setTimeout(()=>c.classList.remove('on'), 2600);
}
function tryDial(name, container, before = null){
  const d = { name, ...TRY_SPECS[name] };
  const row=document.createElement('div'); row.className='ctl try';
  const nm=document.createElement('span'); nm.className='name'; nm.textContent=name;
  const ends=document.createElement('div'); ends.className='ends';
  const l=document.createElement('span'), r=document.createElement('span'); l.textContent=d.ends[0]; r.textContent=d.ends[1];
  ends.append(l,r);
  const track=document.createElement('div'); track.className='track';
  const inp=document.createElement('input'); inp.type='range'; inp.min=d.min; inp.max=d.max; inp.step=d.step;
  const tick=document.createElement('div'); tick.className='tick';
  row.addEventListener('pointerdown',()=>{ if(row.classList.contains('off')) trySay(container, d.why); });   // a dial this look cannot use says why
  inp.addEventListener('input',()=>{ stopPlay(); chipSoon(); d.write(parseFloat(inp.value));
    const f=(parseFloat(inp.value)-d.min)/(d.max-d.min); trySay(container, TRY_SAYS[name].find(([t])=>f<=t)[1]);
    for(const o of tryDials) if(o !== d && o.name === name) o.inp.value = inp.value; });   // the same dial on the other surface follows
  if(d.commit) inp.addEventListener('change',()=>d.commit());
  track.append(inp,tick); row.append(nm,ends,track);
  if(container.closest('#play')) teach(row, nm, d.means ?? PARAMS[d.param]?.means);   // the sidebar's dials say what they do (a setting's own dial, the registry's words); the strip's stay bare
  Object.assign(d, { inp, tick, row }); tryDials.push(d); container.insertBefore(row, before);
  return d;
}
function tryAsItWas(){                              // every dial's parameters back to the look's own values
  stopPlay(); chipSoon();
  tryFrameCancel();
  const moved = new Set(Object.keys(TRY_SCOPE).filter((k) => params[k] !== tryHome[k]).map((k) => TRY_SCOPE[k]));
  Object.assign(params, tryHome);
  tryAz = 0; tryTime = 0;
  for(const k in TRY_SCOPE){ maybeClearSpecies(k); syncControl(k); }
  for(const sc of ['source', 'density', 'canopy', 'season', '']) if(moved.has(sc)) applyScope(sc);   // a regrow before the re-season, which reads the regrown set
  trySeat();
}
// ---- WHICH DIALS A SURFACE HOLDS, in what order: the look's PRIORITY first (presets.js), then the surface's usual dials, up to the surface's
// count. A named dial the look cannot use is passed over; a usual one keeps its place and dims. The look is the one the stepper names, so a
// look reached by any route (the arrows, a swipe, the dropdown, a playlist, a link) leads with its own; a look PRIORITY does not name shows
// the usual dials alone. A surface is laid again only when what it would hold changes, so loading a look with the same dials moves nothing. ----
const trySurfaces = [];   // { el, at() — the node its dials go before, usual, n, after(names)? }
let tryLaid = null;
const tryLookName = () => presetSel ? entryName(stateNow(), getStored(), activeList(), presetSel.value) : DEFAULT_PRESET;
function tryNames(s){
  const lead = (PRIORITY[tryLookName()] ?? []).filter((n) => TRY_SPECS[n] && (TRY_SPECS[n].usable?.() ?? true));
  return [...lead, ...s.usual.filter((n) => !lead.includes(n))].slice(0, s.n);
}
function tryArrange(){
  const lay = trySurfaces.map(tryNames), key = JSON.stringify(lay);
  if(key === tryLaid) return;
  tryLaid = key;
  trySurfaces.forEach((s, i) => {
    for(const d of tryDials.filter((o) => o.surface === s)){ d.row.remove(); tryDials.splice(tryDials.indexOf(d), 1); }
    const at = s.at();
    for(const n of lay[i]) tryDial(n, s.el, at).surface = s;
    s.after?.(lay[i]);
  });
  if(tryHome) trySeat();
}
function trySurface(s){ trySurfaces.push(s); tryLaid = null; tryArrange(); }
// A held slider clears the rest of its panel so the picture shows: a finger at once, a mouse once the slider moves under the moving held
// button (a click on the track jumps the value without a move and leaves the panel be; arrow keys never clear it). The row being moved stays; the panel's own backdrop goes
// too (CSS, .holding / .held), and a hover tip with it. The strip's fade timer already waits out a hold (stripDragging). `touchOnly`:
// the docked panel, which in the workspace stands beside the picture, not over it.
function holdToSee(panel, touchOnly=false){
  if(touchOnly && !coarse) return;
  let pressed=null, moved=false;
  const hold=(inp)=>{ panel.classList.add('holding'); inp.closest('.ctl, .arow')?.classList.add('held'); tip.style.display='none'; };   // a dial's row, or an advanced row (advanced.js)
  panel.addEventListener('pointerdown',(e)=>{
    const inp = e.target.closest?.('input[type=range]');
    if(!inp) return;
    if(e.pointerType==='touch' || coarse) hold(inp); else { pressed=inp; moved=false; }
  });
  window.addEventListener('pointermove',()=>{ if(pressed) moved=true; });
  panel.addEventListener('input',(e)=>{ if(pressed && moved && e.target===pressed) hold(pressed); });
  const release = ()=>{ pressed=null; moved=false; panel.classList.remove('holding'); for(const r of panel.querySelectorAll('.held')) r.classList.remove('held'); };
  window.addEventListener('pointerup',release);
  window.addEventListener('pointercancel',release);
}
// What the advanced depth reads and writes: the panel's own rows and writers, the look on screen against the saved one.
function savedLook(){                              // the saved look the stepper names, or null where none is selected
  if(homeStale){ homeLook=presetSel?.value ? resolveEntry(presetSel.value) ?? null : null; homeStale=false; }
  return homeLook;
}
const lookKeys=new Set(LOOK_KEYS);
const panelItem=new Map(PANEL.filter((i)=>typeof i[1]==='string' && i[0]!=='hc' && i[0]!=='adv').map((i)=>[i[0]==='species' ? 'tree_species' : i[1], i]));
function lookHome(key){                            // the saved look's value of a row, or undefined where there is none to show
  const h=savedLook();
  if(!h) return undefined;
  if(FIDELITY_KEYS.includes(key)) return h[key];                         // undefined: the saved look leaves it to the session
  return lookKeys.has(key) ? h[key] ?? DEFAULTS[key] : undefined;
}
function lookChanged(){                            // the keys that differ from the saved look; a look fading in is not "edited"
  const h=savedLook(); if(!h || eng.trans.active) return new Set();
  const live={ ...params }, a=eng.authored;         // the authored look catches up with a write only on the next frame: the params are now, the quality requests the look's own
  for(const k of FIDELITY_KEYS) live[k]=a[k];
  return lookChanges(live, h);
}
function lookReset(key){                           // one row back to the saved look (a quality request to the session's, when the look makes none)
  const item=panelItem.get(key), h=lookHome(key);
  if(!item) return;
  if(h!==undefined) panelWrite(item, h);
  else if(FIDELITY_KEYS.includes(key)) panelInherit(key, item[0]==='s' ? item[6] : item[4]);
}
function lookAsItWas(){ const h=savedLook(); if(h){ stopPlay(); applyParams(h); } }   // every setting back to the saved look
function advHost(){
  const authoredOf=(key)=>FIDELITY_KEYS.includes(key) ? eng.authored[key] : params[key];
  return {
    layout: PANEL.filter((i)=>!PANEL_SKIP.includes(i[1])),
    label: (key)=>PARAMS[key]?.row?.label ?? key,
    means: (key)=>PARAMS[key]?.means ?? '',
    hover: !coarse,
    value: (key)=>authoredOf(key) ?? params[key],
    text: (key)=>{
      const v=authoredOf(key);
      if(v===undefined && FIDELITY_KEYS.includes(key)) return `session · ${fmt(params[key])}`;   // a quality request the look leaves to the session
      return typeof v==='number' ? fmt(v) : String(v ?? '');
    },
    home: lookHome,
    changed: lookChanged,
    look: lookKeys,
    write: panelWrite,
    reset: lookReset,
    live: (key)=>rowLive(key, cameraFor(params)),
    species: { names:Object.keys(TREE_SPECIES), value:()=>params.tree_species, write:speciesWrite },
    save: ()=>promptSave(),
    asItWas: lookAsItWas,
    stories: openStories,
    icon,
    fade: { max:TRANS_MAX, get:()=>transDur, set:(v)=>{ setFade(v); transSync(); } },
    area: { get:()=>settings.advArea, set:(name)=>{ settings.advArea=name; saveSettings(); } },
  };
}
function buildPlayPanel(){
  const modes=document.createElement('div'); modes.className='modes';
  modes.append(iconBtn('x','fewer controls',()=>setMode('min')), depthControl(), playButton(), settingsButton());   // ▶ at both depths
  play.appendChild(modes);
  play.appendChild(presetRow(false));                // its title opens the stories: no story line over it

  // the simple depth's body: the dials, the macro bus and the wind pad; the advanced depth's page stands in its place (placeDev)
  const simple=document.createElement('div'); simple.className='simple';
  play.appendChild(simple);
  adv=makeAdvanced(advHost());
  presetNameEls.push(adv.name);                      // the advanced title line names the look, as the stepper does
  play.appendChild(adv.el);
  if(!coarse){ tipsOn(adv.el, play); tipsOn(simple, play); }   // with a mouse a row says what it does on hover, at both depths; touch taps its name

  tryCap(simple);
  trySurface({ el:simple, at:() => simple._cap, usual:['focus','cloudiness','sun','season','density','time'], n:Infinity });
  tryCapture();
  const acts=document.createElement('div'); acts.className='ctl acts';
  const rb=document.createElement('button'); rb.className='tryreset'; rb.textContent='↺ as it was';
  rb.addEventListener('click',tryAsItWas);
  const db=document.createElement('button'); db.textContent='⚄ new leaves';
  db.addEventListener('click',reseed);
  rb.dataset.tipKey='as it was'; db.dataset.tipKey='new leaves';   // with a mouse, as the docked panel's buttons do
  acts.append(rb,db); simple.appendChild(acts);

  // "more": the controls that are a second idea each, one tap further
  const more=document.createElement('details'); more.className='more';
  const sum=document.createElement('summary'); sum.textContent='more'; more.appendChild(sum);
  for(const [key,label,means] of [['haze',undefined,TRY_SPECS.haze.means],['prism','sparkle',PARAMS.chromatic_aberration?.means],['grove','trees',PARAMS.tree_count?.means]]){
    const r=macroSlider(key,label); teach(r, r.querySelector('label'), means); more.appendChild(r);
  }
  padEl=document.createElement('div'); padEl.className='pad';
  padDot=document.createElement('div'); padDot.className='dot';
  const padlab=document.createElement('span'); padlab.className='padlab'; padlab.textContent='wind · calm ⌁ squally · still ↑ strong';
  padEl.append(padDot,padlab);
  if(!coarse){ padEl.dataset.tipKey='wind pad'; }                // on touch the pad is all target: its label says it
  const padWrite=(e)=>{
    const r=padEl.getBoundingClientRect();
    const x=clamp((e.clientX-r.left)/r.width,0,1), y=clamp(1-(e.clientY-r.top)/r.height,0,1);
    bus.set('wind_x',x); bus.set('wind_y',y);
    padDot.style.left=`${x*100}%`; padDot.style.top=`${(1-y)*100}%`;
  };
  padEl.addEventListener('pointerdown',(e)=>{ padDown=true; padWrite(e);
    try{ padEl.setPointerCapture(e.pointerId); }catch{ /* synthetic pointers (tests) have no active id — the write above already landed */ } });
  padEl.addEventListener('pointermove',(e)=>{ if(padDown) padWrite(e); });
  padEl.addEventListener('pointerup',()=>{ padDown=false; });
  padEl.addEventListener('pointercancel',()=>{ padDown=false; });
  more.appendChild(padEl);
  simple.appendChild(more);

  refreshPresetSelect(presetSel.value);              // name the look on this surface too (it was born after the first refresh)
  holdToSee(play);
}

// the minimalist strip. Two visibility models by pointer kind:
//  • fine (desktop): PROXIMITY — the strip is there when the cursor is near its patch of screen and gone
//    when it isn't. No timers to outwait; walking the cursor away IS the dismissal. A short hold after it
//    first arrives (or the mode lands) keeps it from vanishing before you've seen where it lives, and an
//    in-flight slider drag pins it even if the pointer strays.
//  • coarse (touch): no cursor to be near — the tap-to-wake / fade-after-stillness clock stays.
const STRIP_NEAR_PX=110, STRIP_HOLD_MS=2500;
let stripFadeTimer=0, stripHoldUntil=0, stripDragging=false;
function stripWake(){
  if(settings.mode!=='min' || strip.classList.contains('hidden')) return;
  strip.classList.remove('faded');
  if(coarse){
    clearTimeout(stripFadeTimer);
    stripFadeTimer=setTimeout(()=>{ if(stripDragging) stripWake(); else strip.classList.add('faded'); }, 5000);   // a finger held on a slider keeps it
  } else stripHoldUntil=performance.now()+STRIP_HOLD_MS;
}
// THE STRIP'S TWO LAYOUTS. One dial at a time, over a row of words that picks which (a touch screen's, and any window too narrow for
// the bar: under STRIP_NARROW_PX), or the bar (a mouse, a window wide enough for its three dials beside the look). The layout follows
// the window as it is resized; how the strip comes and goes (proximity with a mouse, the tap clock on touch) follows the pointer.
const STRIP_NARROW_PX=760;
let stripOne=null, stripBar=null, stripTouch=null;
function layStrip(){
  const one = coarse || innerWidth < STRIP_NARROW_PX;
  if(one===stripOne) return;
  stripOne=one;
  strip.classList.toggle('one', one); strip.classList.toggle('wide', !one);
  const off = one ? stripBar : stripTouch, on = one ? stripTouch : stripBar;
  const at = trySurfaces.indexOf(off);
  if(at>=0){
    trySurfaces.splice(at,1);
    for(const d of tryDials.filter((o) => o.surface===off)){ d.row.remove(); tryDials.splice(tryDials.indexOf(d), 1); }
  }
  trySurface(on);
  trySeat();
}
function buildStrip(){
  const pr=presetRow(true);                           // the strip keeps ‹ ›; no ▶/■ in zen: playing is the sidebar's
  const up=iconBtn('sliders-horizontal','more controls',()=>setMode('play')); up.classList.add('up'); pr.appendChild(up);   // the bar's way up rides the preset row's end, clear of the ‹ › stepper
  strip.appendChild(pr);
  // one dial at a time, so the picture keeps the screen. A row of words along the bottom picks which dial is out;
  // ↺ is "as it was" and the sliders icon the sidebar. The preset row stays in the DOM (the name's source) but is not shown:
  // a swipe changes the look and its name passes across the top.
  // Which five follow the look (tryArrange): its own lead first, and out front.
  tryCap(strip);
  const tabs=document.createElement('div'); tabs.className='tabs';
  const back=document.createElement('button'); back.className='sm'; back.textContent='↺'; back.title='as it was';
  back.addEventListener('click',tryAsItWas);
  const up2=iconBtn('sliders-horizontal','more controls',()=>setMode('play')); up2.classList.add('sm');
  tabs.append(back,up2); strip.appendChild(tabs);
  const pick=(name)=>{
    for(const d of tryDials) if(d.surface===stripTouch) d.row.classList.toggle('out', d.name!==name);
    for(const b of tabs.children) b.classList.toggle('on', b.dataset.dial===name); };
  stripTouch={ el:strip, at:() => tabs, usual:['focus','cloudiness','sun','season','time'], n:5, after:(names)=>{
    for(const b of [...tabs.children]) if(b.dataset.dial) b.remove();
    for(const n of names){
      const b=document.createElement('button'); b.textContent=TRY_SPECS[n].tab ?? n; b.dataset.dial=n;
      b.addEventListener('click',()=>pick(n)); tabs.insertBefore(b, back);
    }
    pick(names[0]);
  } };
  stripBar={ el:strip, at:() => null, usual:['focus','cloudiness','time'], n:3 };
  layStrip();
  if(!coarse) window.addEventListener('resize', layStrip);
  trySeat();
  holdToSee(strip);
  strip.addEventListener('pointerdown',()=>{ stripDragging=true; stripWake(); });
  window.addEventListener('pointerup',()=>{ stripDragging=false; });
  strip.addEventListener('input',stripWake);
  canvas.addEventListener('pointerdown',(e)=>{ if(e.pointerType!=='touch') stripWake(); });   // a click on the art keeps the strip (mouse); a touch tap goes through toggleControls alone, or it would re-wake what the tap hides
  if(!coarse){
    let lastMove=performance.now(), lastPos=null;
    window.addEventListener('pointermove',(e)=>{
      lastMove=performance.now(); lastPos={ x:e.clientX, y:e.clientY };
      if(settings.mode!=='min' || strip.classList.contains('hidden')) return;
      if(stripDragging || lastMove<stripHoldUntil){ strip.classList.remove('faded'); return; }
      const r=strip.getBoundingClientRect();
      const near = e.clientX > r.left-STRIP_NEAR_PX && e.clientX < r.right+STRIP_NEAR_PX
                && e.clientY > r.top-STRIP_NEAR_PX && e.clientY < r.bottom+STRIP_NEAR_PX;
      strip.classList.toggle('faded', !near);
    });
    // a STILL cursor is also a dismissal: parked anywhere off the strip itself (even inside the proximity
    // margin) for a few seconds, the strip retires. Resting ON it keeps it — that is just hovering.
    setInterval(()=>{
      if(settings.mode!=='min' || strip.classList.contains('hidden') || stripDragging) return;
      const now=performance.now();
      if(now<stripHoldUntil || now-lastMove<4000) return;
      const r=strip.getBoundingClientRect();
      const onIt = lastPos && lastPos.x>=r.left && lastPos.x<=r.right && lastPos.y>=r.top && lastPos.y<=r.bottom;
      if(!onIt) strip.classList.add('faded');
    }, 1000);
  }
}

// ---- tooltips: lead with a plain "this does that", then build up to the why. Hover any knob or
// heading. Different people think differently, so each starts simple and goes deeper underneath. A parameter's is its `means` in
// PARAMS (komorebi-params.js); these are the rest: the areas, the groups, the buttons and the other controls. ----
const TIPS = {
  'Quality requests':'Optional look requests below the session ceiling. Use session removes the request. Layers remain part of the look.',
  // area headings (and the nested groups); the row tips follow
  'Sun':"<b>Where the sun is, and how sharp it is.</b> Its place in the sky (by clock or by angle) and the cloud that softens it: a small sun is crisp, a big hazy one melts every dapple.",
  'Colour & light':"<b>How the light is shown and what it is made of.</b> Brightness, contrast, the sky that fills the shadows, the colour a leaf passes, the ground the light lands on, and the projector's edge fade — the passes you set for a screen.",
  'Density':"<b>How full the grove is.</b> Foliage density, trees and leaves, and the size of the patch they grow in; the dice roll a new arrangement.",
  'Season':"<b>The year, from spring to leaf-off.</b> The phenology slider and everything it sets going: when leaves turn, how red and brown they go, when they let go, and the litter they leave on the floor.",
  'Leaves':"<b>What one leaf is.</b> Its outline, size, aspect, tilt at rest and how soft its edge is.",
  'Tree shape':"<b>The tree's own form.</b> Species, how the branches fork, fan and droop, the crown, the wood's shadow and the trunk; the faithful tree casts it as it really stands.",
  'Scene':"<b>Where you stand and what you look at.</b> The camera (zoom, tilt, orbit, pan, lens), looking up, the standing tree, and the glow and haze that come with a view.",
  'Wind':"<b>The breeze.</b> The coherent wind that moves the whole canopy together, with the springs it moves through and the faint leaf drift folded away beneath it.",
  'Lab':"<b>Curtain, tent and window experiments.</b> The receiver, the cloth it is made of, the window and the tent — kept apart from the floor looks.",
  // the shelves: what each area folds away under the settings you reach for first
  'the sun’s path':"<b>The sun by angle, and what its height does.</b> Latitude, elevation and azimuth (time of day writes these), how the beam leans onto the floor, and how much the air takes from a low sun.",
  'the sun’s disc':"<b>The sun's own shape.</b> How much of its light is in the bright core, and how wide the halo around it reaches.",
  'tone and the frame':"<b>How the picture is developed.</b> The tone curve, the shape of the edge fade, the eye's dusk shift and the haze in the air.",
  'light in the shade':"<b>The light that is not the beam.</b> What the canopy scatters into the shade, and what bounces back up off the ground.",
  'light through a leaf':"<b>The colour a leaf lets through</b>, channel by channel.",
  'the ground':"<b>The colour of what the light lands on</b>, channel by channel.",
  'how the leaves gather':"<b>How leaves sit in the crown.</b> How far the grove reaches, how many leaves fill the inside, how they bunch on their shoots, and how they tilt to the light.",
  'spring':"<b>Leaf-out.</b> When the leaves come, how long it takes, how unevenly, and how red and pale the young ones are.",
  'the turn':"<b>Autumn's colour.</b> When leaves start to turn, over how long, how unevenly from tree to tree, and in what order the light sets.",
  'the fall':"<b>Letting go.</b> When leaves drop, in what order, how long after turning, and how the fallen ones age and drift on the floor.",
  'branching':"<b>How the tree forks.</b> Children per branch, their angle, length and pitch, the leader, the taper, the spiral and how many levels deep.",
  'trunk and wood':"<b>The wood's own shadow.</b> How dark the branches are, how high the crown starts and how thick the trunk is.",
  'camera':"<b>The camera, finely.</b> Pan, lens, the smear of the far floor and the park's throw.",
  'glow':"<b>The light around the light.</b> The sky's scatter and the bloom that bleeds out of bright patches.",
  'bark':"<b>The colour of the standing tree's bark</b>, channel by channel.",
  'gusts and weather':"<b>The shape of a gust.</b> How often they come, how fast the weather turns, how a gust rises and fades, how wide it is and how far it carries.",
  'cloth':"<b>What the curtain is made of.</b> Its weave, tint, folds, nap and sheen.",
  'window':"<b>The window the light comes through.</b> Its bars and their depth, the opening's size and place.",
  'tent':"<b>The tent's shape.</b> Ridge, shoulders, ends and seams, and where you stand inside it.",
  'spring mechanics':"<b>How the branches feel in the wind — tuned once.</b> The gust envelope, spring stiffness / ceiling / damping / backlash, and the per-level limb &amp; twig flex. Per scene you really only change strength and direction above.",
  'leaf drift':"<b>The faint, fidgety wind from all sides at once.</b> Each leaf jiggles on its own, so gaps reshuffle — merging and splitting like light on the floor of a pool — instead of sliding. (A preview of the second kind of wind.)",
  'Tune':"<b>Performance vs. quality — set once for the machine, not the look.</b> Sample count, texture &amp; bake resolution, depth layers, the auto-60fps governor, and the adaptive-fps idle saver. Two opt-in optimizations live here (bake res, adaptive fps) that trade a little fidelity for speed.",
  'Debug':"<b>Tools for peeking under the hood.</b> These don't change the art.",
  'Presets':"<b>Saved looks.</b> Built-in ones are marked •, your own ★ (saved in this browser). Copy/paste JSON to share a look with someone. Step between them live with the <b>← →</b> arrow keys.",
  'fade':"<b>How long a scene change takes.</b> Stepping presets with ← → cross-dissolves over this many seconds: the look morphs while a soft cloud drifts over to hide the trees and branches regrowing behind it. 0 = instant cut.",
  'as it was':"<b>Back to the look.</b> Every dial here returns to where the look has it.",
  'wind pad':"<b>The breeze.</b> Up for a stronger wind, across for gusts, from calm to squally.",
  'new leaves':"<b>Roll a new random tree layout.</b> Same kind of grove, freshly grown — a different arrangement of trees, branches and leaves.",
};
const tip = document.getElementById('tip');
function showTip(html, el, panel){
  tip.innerHTML = html; tip.style.display = 'block';
  const r = el.getBoundingClientRect();
  tip.style.left = `${panel.getBoundingClientRect().right + 8}px`;   // beside the panel, clear of its rows
  tip.style.top  = `${Math.min(Math.max(8, r.top), window.innerHeight - tip.offsetHeight - 8)}px`;
}
// A panel's hover tips: anything in it carrying data-tip-key says what it is, beside the panel, while the pointer is on it.
function tipsOn(panel, scroller = panel){
  panel.addEventListener('mouseover', e=>{ const el=e.target.closest('[data-tip-key]'); if(!el) return;
    const t=el._means ?? TIPS[el.dataset.tipKey] ?? PARAMS[el.dataset.tipKey]?.means; if(t) showTip(t, el, scroller); });   // a parameter's meaning is the registry's; the areas', the buttons' and the rest are TIPS'; a simple control's its own (teach)
  panel.addEventListener('mouseout', e=>{ const el=e.target.closest('[data-tip-key]'), to=e.relatedTarget;
    if(el && (!to || !el.contains(to))) tip.style.display='none'; });
  scroller.addEventListener('scroll', ()=>{ tip.style.display='none'; });
}
// THE DOCKED PANEL'S HELP, on a click: a band of rows under the pointer would pop a tip at every move, and the band is the screen's
// width, so there is no room beside it. A click on a setting's name says what it does, just over it; another click anywhere, Escape
// or a scroll puts it away. A click on an area's or a shelf's heading only folds it.
let tipFor=null;
function hideTip(){ tip.style.display='none'; tipFor=null; }
function tipOver(html, el){
  tip.innerHTML=html; tip.style.display='block';
  const r=el.getBoundingClientRect(), h=tip.offsetHeight, w=tip.offsetWidth;
  tip.style.left=`${Math.min(Math.max(8, r.left), innerWidth - w - 8)}px`;
  tip.style.top=`${r.top - h - 6 >= 8 ? r.top - h - 6 : Math.min(r.bottom + 6, innerHeight - h - 8)}px`;
}
const TITLE='.ctl.setting > label';
dev.addEventListener('click', (e)=>{
  const title=e.target.closest(TITLE), el=title?.closest('[data-tip-key]');
  if(!el) return;
  const t=TIPS[el.dataset.tipKey] ?? PARAMS[el.dataset.tipKey]?.means;
  if(!t || tipFor===el){ hideTip(); return; }
  tipOver(t, title); tipFor=el;
});
document.addEventListener('pointerdown', (e)=>{ if(tipFor && !e.target.closest?.(TITLE)) hideTip(); }, true);
document.addEventListener('keydown', (e)=>{ if(tipFor && e.key==='Escape') hideTip(); });
dev.addEventListener('scroll', hideTip);

// ---- time of day: an alternative to the raw sun angle. Works out the sun's elevation & azimuth for a
// SPRING day (equinox, so declination ≈ 0) at the chosen latitude, and writes them to the sun knobs. --
function updateSunFromTime(){
  stopPlay(); chipSoon();
  const lat=(params.latitude||0)*DEG, H=(params.time_of_day-12)*15*DEG;   // hour angle: 15°/hr, 0 at solar noon
  const el = Math.asin(clamp(Math.cos(lat)*Math.cos(H), -1, 1))/DEG;      // equinox: elevation = asin(cos lat · cos H)
  const az = (180 + Math.atan2(Math.sin(H), Math.cos(H)*Math.sin(lat))/DEG + 360) % 360;  // east → south → west
  params.sun_elevation_deg = clamp(el, 4, 90);                            // the engine floors elevation at 4°
  params.sun_azimuth_deg = az;
  syncControl('sun_elevation_deg'); syncControl('sun_azimuth_deg');       // colour + ellipse re-read next frame
}

// ---- presets UI: dropdown + save/delete + copy/paste JSON -------------------
// What the dropdown shows and the arrows walk is the ACTIVE PLAYLIST's entries (playlists.js): a shipped playlist (presets.js
// PLAYLISTS, the only way to the built-in looks), your ★ looks, or an arboretum playlist.
let presetSel, playlistRow, plusBtn, deleteBtn;
const presetRows={};                               // where arboretum.js puts its controls: the save row and the copy/paste row
let arb=null;                                      // arboretum.js's hooks, set at the end of the file; null only while the panel is being built
const presetSelects=[];                            // every surface's preset dropdown; presetSel (the dev one) is the canonical value
// A playlist that is no longer offered falls back to the story.
const stateNow = () => arb ? arb.view() : getState();   // arboretum's view of the state: signed in, your folders and uncategorized join it
const listChoicesNow = () => (arb ? arb.lists(settings.playlist) : playlists(getState(), [], null, { stored:getStored(), active:settings.playlist }));
function activeList(){
  const a=settings.playlist;
  return listChoicesNow().some(l=>l.value===a) ? a : STORY;   // a folder that is gone, your looks once there are none, a list of a build that had one
}
const listEntries = () => entries(stateNow(), getStored(), activeList(), !!arb?.signedIn());
const resolveEntry = (value) => resolve(stateNow(), getStored(), activeList(), value);
// The entry you were last on in the active playlist, else its first.
function resumeAt(){
  const was=settings.selected[activeList()];
  const list=listEntries();
  return list.some(e=>e.value===was) ? was : list[0]?.value;
}
// A visit opens where you left off: the look you were last on, in the list you were last in ("feel" fades into it from the
// welcome's own look). A first visit, or a look that is gone, lands on the list's first: a first visit on the story's beginning.
function landing(){ return resumeAt(); }
let listedState=null, listedActive=null;
function syncLookURL(target){
  if(!lookURLReady || (eng.trans.active && target===undefined)) return;
  const hash=lookHash(stateNow(), getStored(), activeList(), presetSel.value, target ?? eng.captureLook());
  if(hash!==location.hash) history.replaceState(history.state, '', location.pathname+location.search+hash);
}
function refreshPresetSelect(selected, target){
  const active=activeList(), state=stateNow();
  let keep=selected ?? presetSel.value;
  if(selected===undefined && listedState)
    keep=listedActive===active ? selectionAfter(listedState, state, active, keep, arb?.landings()) : '';
  const list=listEntries();
  for(const sel of presetSelects){
    sel.innerHTML='';
    for(const e of list){ const o=document.createElement('option'); o.value=e.value; o.textContent=e.label; sel.appendChild(o); }
    sel.value=keep;                                             // every surface shows the same selection
  }
  listedState=state; listedActive=active;
  if(keep && settings.selected[activeList()]!==keep){ settings.selected[activeList()]=keep; saveSettings(); }
  syncPlayPreset();                                             // the stepper labels mirror the name
  syncPlaylistUI();
  if(presetSel.value) syncLookURL(target);
}
// a list is picked from the stories; the docked panel's playlist row holds + (signed in to arboretum) and ✎ (a playlist of yours),
// there only while one is
function syncPlaylistUI(){
  applySession();
  if(playlistRow){
    const signedIn=!!arb?.signedIn();
    plusBtn.hidden = !signedIn;
    renameBtn.hidden = !arb?.canRemove();
    playlistRow.hidden = plusBtn.hidden && renameBtn.hidden;
  }
  if(deleteBtn){
    const a=activeList(), cloud=a.startsWith('arb:');
    deleteBtn.textContent = cloud ? 'remove' : 'delete';   // in a folder of yours it takes the item out of the playlist
    deleteBtn.hidden = a.startsWith('ship:') || (cloud && !arb?.canRemove());   // nothing is removed from a shipped playlist, from uncategorized, or from someone else's playlist (design §3.5)
  }
  if(styleRow){
    const st=arb?.styleNow() ?? null;
    styleRow.hidden = st===null;
    for(const b of styleRow.querySelectorAll('button')) b.classList.toggle('on', b.dataset.style===st);
  }
  if(playlistPresentationRow){
    const list=stateNow().playlists[activeList().slice(4)];
    playlistPresentationRow.hidden=!arb?.canRemove();
    playlistPresentation.value=list?.presentation??'';
  }
  syncPlayButtons();
  arb?.changed();
  refreshChip();
  renderListPane();
}
// The chip under the look select: where this look lives, in a few words (playlists.js lookState). Live params stand aside while a
// transition carries them, so a look fading in is not "edited".
function refreshChip(){
  if(!lookChip) return;
  const i=arb?.info() ?? {};
  const c=lookState(stateNow(), getStored(), activeList(), presetSel.value, eng.trans.active ? null : eng.authored, i.me ?? null, i);
  lookChip.textContent=c.text; lookChip.title=c.title; lookChip.hidden=c.text==='';
  homeStale=true; adv?.counts(); markPanel();
}
// Select an entry and ease to it: the arrows, the swipe, and a playlist swap. A cloud entry brings its own crossfade.
// While playing, a look's dwell starts when it has arrived (onEnd), and nothing waits while it fades in; a step by hand
// is the same, so it restarts the dwell.
function goTo(value){
  const target=resolveEntry(value);
  applySession();
  const t=timing(stateNow(), activeList(), value);
  // The fade set by hand holds on the list it was set on; elsewhere a list's own crossfade is used, and the fade shows it.
  if(transSet!==activeList()) transSet=null;
  if(t && transSet===null && transDur!==t.crossfade_s){ transDur=t.crossfade_s; transSync(); }
  endTween();
  tryFrameCancel();
  player.leaving();
  eng.transitionTo(target, { duration: t && transSet===null ? t.crossfade_s : transDur, style: t ? t.style : 'morph', camera: cameraWalk,
    onEnd:()=>{ endTween(); refreshPresetSelect(value); syncAllControls(); player.arrived(value); } });   // morph from the current live look to the target
  refreshPresetSelect(value, target);                                        // reflect target in the dropdown and URL while it arrives
}
function loadEntry(value){                          // the dropdown: an instant load
  const p=resolveEntry(value);
  if(p) applyParams(p);
  refreshPresetSelect(value);
  player.arrived(value);                            // an instant load has arrived at once
}
function setActive(list, selected){
  if(list===activeList()) return;
  settings.playlist=list; saveSettings(); player.stop();
  const value=selected ?? resumeAt();
  if(value===undefined) refreshPresetSelect('');
  else goTo(value);
}
// A ★ is written to your looks whatever playlist you were on; the list then shows it.
function saveStar(name, p){
  const from=activeList();
  arb.writeStar(name, p);                            // before the selection moves: it is where this ★ came from
  settings.playlist='local'; saveSettings(); player.stop();
  refreshPresetSelect(starValue(name));
  // the editor has moved to your looks, where the ★ is: say so, and why it is not in the playlist you were in
  const why = !from.startsWith('arb:') ? '' : arb.online() ? ' — sign in to arboretum to add looks to a playlist' : ' — playlists live in arboretum, where a look can be added to one';
  const here=(arb.lists('local')).find(l=>l.value==='local')?.label ?? 'your looks';   // "your looks" signed out, "on this browser" signed in
  note(`kept as ★ ${name} in this browser, in ${here}${why}`);
}
let noteTimer=0;
function note(text){
  if(!lookNote) return;
  clearTimeout(noteTimer);
  lookNote.textContent=text; lookNote.hidden=!text;
  if(text) noteTimer=setTimeout(()=>{ lookNote.hidden=true; }, 8000);
}
// Save is the one way to keep a look. Signed in to arboretum, every save goes to arboretum, private, and never asks where: into
// the folder you are in, else uncategorized (arboretum.js). Otherwise it is a ★ in this browser, whatever list you were on.
function saveLook(name, p){
  stopPlay();
  if(arb?.signedIn()){ arb.saveCloud(name, p); return; }   // signed in, every save goes to arboretum (private) and none is kept here
  saveStar(name, p);
}
// Save as new (the remote's): always a new look, under a name of its own. Signed in, a new preset placed after this item in a
// playlist of yours, else in uncategorized (arboretum.js); otherwise a new ★, which never quietly replaces one already here.
async function saveNewLook(n){
  stopPlay();
  const p=eng.captureLook();                          // the look as it was asked to be kept, whatever moves while the question is up
  if(arb?.signedIn()){ arb.saveCloud(n, p, { asNew:true }); return; }
  if(Object.hasOwn(getStored(), n) && !(await askYes(`A look named ${n} is already kept in this browser. Replace it?`, { yes:'replace' }))) return;
  saveStar(n, p);
}
// The save button and ⌘S / Ctrl+S: ask for a name, then keep the look.
// The question is the page's own (ask.js): the browser's prompt() over a fullscreen picture takes Safari out of fullscreen.
async function promptSave(){
  const here=entryName(stateNow(), getStored(), activeList(), presetSel.value);
  const p=eng.captureLook();                          // the look on screen when save was pressed
  const n=((await askText('Save preset as:', here, { ok:'save' }))||'').trim(); if(!n) return;   // offers the look's own name, a built-in's too (kept as yours under it, the built-in untouched): another name is typed over it
  saveLook(n, p);
}
// Arboretum has filed a look in a list (or queued it there): go to that list, on that look, without loading it — it is already on screen.
function showCloud(list, match){
  settings.playlist=list; saveSettings(); player.stop();
  const items=stateNow().playlists[list.slice(4)]?.items ?? [];
  const at=items.findIndex(i=>match.seq!==undefined ? i.seq===match.seq : i.preset_id===match.id);
  refreshPresetSelect(at<0 ? '' : String(at));      // the look has left this list (it joined a folder): nothing selected
}
function mkBtn(label,fn){ const b=document.createElement('button'); b.textContent=label; b.addEventListener('click',fn); return b; }
let styleRow=null, playlistPresentationRow=null, playlistPresentation=null, renameBtn=null, looks=null, looksHome=null, lookNote=null;
function buildPresetUI(){
  const modes=document.createElement('div'); modes.className='ctl modes';
  const r3=document.createElement('div'); r3.className='ctl tools'; r3.hidden=true;   // the rare ones (delete, the JSON pair), folded behind ···, opening under it
  const rare=mkBtn('···',()=>{ r3.hidden=!r3.hidden; }); rare.className='rare'; rare.title='delete, copy JSON, paste JSON';
  modes.append(depthControl(),playButton(),rare,settingsButton());      // the docked panel's own row, in the workspace: the depths, ▶ and ···, the cog
  dev.append(modes,r3);
  // THE HEAD LINE: how many settings differ from the saved look, with undo all and save, while any does (the advanced depth's foot,
  // here at the top, the band being short and wide); and every area opened or closed at once
  {
  const head=document.createElement('div'); head.className='ctl ws-head';
  const count=document.createElement('span'); count.className='ws-count';
  const undo=mkBtn('undo all',lookAsItWas); undo.title='every setting back to the saved look';
  const save=mkBtn('save',promptSave); save.className='on'; save.title='keep the look: a new version of it when it is yours, else a new look (⌘S)';
  const areas=()=>[...dev.querySelectorAll(':scope > details')];
  const allLabel=()=>{                                // written only when it changes: wsHead runs every frame a look drifts, and a text node
    const t=areas().some((d)=>d.open) ? 'close all' : 'open all';   // replaced under a pressed pointer loses the click in Safari and Firefox
    if(all.textContent!==t) all.textContent=t;
  };
  const all=mkBtn('close all',()=>{ const open=!areas().some((d)=>d.open); for(const d of areas()) d.open=open; allLabel(); });   // the label now: the toggles land a task later
  all.className='ws-all'; all.title='open or close every area (an option-click on any one does the same)';
  dev.addEventListener('toggle', allLabel, true);     // a <details> toggle does not bubble: caught on the way down
  head.append(count,undo,save,all); dev.appendChild(head);
  wsHead=(n)=>{
    for(const e of [count,undo,save]) e.hidden=!n;
    const dot=document.createElement('span'); dot.className='dot'; dot.textContent='●';
    count.replaceChildren(dot, ` ${n} ${n===1 ? 'change' : 'changes'}`);
    allLabel();
  };
  }
  // THE LOOKS: every look and playlist control, in one box, which the workspace's playlist pane takes while it is up (setWsPane) so
  // that none is left below and none is a copy; it comes back here, to its own place, when the pane goes.
  looks=document.createElement('div'); looks.className='looks';
  looksHome=document.createComment('looks');
  dev.append(looks, looksHome);
  // THE LOOK, as the panel's heading: ‹ name ›. The name is the dropdown: the select lies over it, transparent, so a click on the
  // name opens the full list (and the select stays the first one in #dev, the single source of the stepping origin).
  const head=document.createElement('div'); head.className='lookhead'; head.dataset.tipKey='Presets';
  const prev=mkBtn('‹',()=>stepPreset(-1)), next=mkBtn('›',()=>stepPreset(1));
  const pick=document.createElement('div'); pick.className='pick';
  const name=document.createElement('span'); name.className='name'; presetNameEls.push(name);
  presetSel=document.createElement('select');
  presetSel.addEventListener('change',()=>loadEntry(presetSel.value));
  presetSelects.push(presetSel);
  pick.append(name,presetSel); head.append(prev,pick,next); looks.append(storyLine(), head);
  lookChip=document.createElement('div'); lookChip.className='look-chip';   // directly under the look's name, in every editor
  looks.appendChild(lookChip);
  lookNote=document.createElement('div'); lookNote.className='look-note'; lookNote.hidden=true;   // the editor's own word on where a save went, when arboretum's status line is not there to say it
  looks.appendChild(lookNote);

  presetRows.save=lookNote;                          // arboretum's rows go under the look (▶ and ··· are the top row's; save is the head line's, ⌘S anywhere)
  deleteBtn=mkBtn('delete',()=>{
    if(activeList().startsWith('arb:')){ arb?.remove(); return; }     // taking a look out of an arboretum playlist is written to arboretum
    const n=starName(getStored(), 'local', presetSel.value);
    if(n===null){ tell("Built-in presets can't be deleted."); return; }
    arb.deleteStar(n); const next=resumeAt(); if(next===undefined) setActive(STORY); else goTo(next); });   // on to the list's first, or the story once no ★ is left, so what is shown is what is selected
  r3.append(
    deleteBtn,
    mkBtn('copy JSON',()=>{ const txt=JSON.stringify(eng.captureLook(),null,2);
      const show=()=>askText('Copy JSON:', txt, { long:true, ok:'done', cancel:null });
      if(navigator.clipboard?.writeText) navigator.clipboard.writeText(txt).catch(show);
      else show(); }),
    mkBtn('paste JSON',async ()=>{ const txt=await askText('Paste preset JSON:', '', { long:true, ok:'load' }); if(!txt) return;
      try{ const o=JSON.parse(txt); stopPlay(); applyParams(o.params||o); refreshPresetSelect(); }catch(_e){ tell('Invalid JSON'); } }));
  presetRows.tools=document.createComment('tools'); looks.appendChild(presetRows.tools);   // where arboretum's move prompt and sign-in line go

  // the playlist row comes after the look select in the DOM: the first select in #dev stays the look's
  // the active playlist is picked from the stories (the story line over the look's name); this row keeps what is done to one
  playlistRow=document.createElement('div'); playlistRow.className='ctl playlist-row'; playlistRow.hidden=true;
  plusBtn=mkBtn('+',()=>arb?.create()); plusBtn.title='new playlist'; plusBtn.hidden=true;   // signed in to arboretum only
  renameBtn=mkBtn('✎',()=>arb?.rename()); renameBtn.title='rename this playlist'; renameBtn.hidden=true;   // a playlist of yours only
  playlistRow.append(renameBtn, plusBtn); looks.appendChild(playlistRow);
  playlistPresentationRow=document.createElement('div');playlistPresentationRow.className='ctl select presentation-row';
  const presentationLabel=document.createElement('label');presentationLabel.textContent='playlist display';
  playlistPresentation=document.createElement('select');
  for(const [value,label] of [['','no preference'],['screen','screen / TV'],['projector','projector']]){
    const option=document.createElement('option');option.value=value;option.textContent=label;playlistPresentation.append(option);
  }
  playlistPresentation.onchange=async()=>{ await arb?.setPresentation(playlistPresentation.value || null); syncPlaylistUI(); };   // a refused save shows the stored value again
  playlistPresentationRow.append(presentationLabel,playlistPresentation);looks.append(playlistPresentationRow);
  // how the playlist item you are on arrives: morph (the automatic route) or fade. The playlist item's, so it shows only on an item of a playlist of yours.
  styleRow=document.createElement('div'); styleRow.className='ctl stylerow'; styleRow.hidden=true;
  const slab=document.createElement('label'); slab.textContent='arrives by';
  styleRow.appendChild(slab);
  for(const st of ['morph','fade']){ const b=mkBtn(st,()=>{ if(arb?.styleNow()!==st) arb?.setStyle(st); }); b.dataset.style=st; styleRow.appendChild(b); }
  looks.appendChild(styleRow);
  refreshPresetSelect(landing());
}

// ---- dev panel reveal / dismiss ---------------------------
// On desktop the panel slides in after "feel" and D toggles it. On TOUCH there's no keyboard, so it
// arrives hidden (the art stands alone) and a tap on the canvas toggles it (the zen strip fades and wakes instead,
// as with D). The slide uses the #dev.offscreen transform transition.
const coarse = !!(window.matchMedia && matchMedia('(pointer: coarse)').matches);   // touch / phone
holdToSee(dev, true);                              // the docked panel clears for a held finger; with a mouse it is the workspace's, beside the picture
const hint = document.getElementById('hint');
// the mode ladder's two surfaces; everything below drives whichever one the mode says is active. The advanced rows (#dev) are
// not a surface of their own: placeDev puts them in the sidebar or the workspace's band.
const MODE_ELS = { play, min: strip };
function panelEl(){ return MODE_ELS[settings.mode] || play; }
let panelTimer=0;
function slideInPanel(){
  if(document.body.classList.contains('intro')) return;   // the welcome owns the screen — no surface (D key included) until "feel"
  const el = panelEl();
  if(!el.classList.contains('hidden')) return;    // first reveal only (idempotent vs. the welcome fallback timer)
  clearTimeout(panelTimer);
  el.classList.add('offscreen');                  // park it off its edge (left for the sidebars, below for the strip)...
  el.classList.remove('hidden');                  // ...reveal it there...
  void el.offsetWidth;                             // ...reflow so the next change animates...
  el.classList.remove('offscreen');               // ...and slide it in
  if(el===strip) stripWake();                     // the strip starts its fade clock the moment it arrives
  if(el===play) sideArrived();                    // and the sidebar waits for the cursor before it steps aside
}
// the key hints stay HIDDEN unless summoned — the canvas is the point, not the legend. H (mapped to
// nothing else) shows them for ten seconds.
// With a `text` it says that for the same ten seconds (the welcome has nowhere else to put a reason); after, or on the next plain
// showHint, the key hints are back.
let hintTimer=0, keyHints=null;
function showHint(text){
  hint.classList.remove('gone');
  clearTimeout(hintTimer);
  if(text===undefined && keyHints!==null){ hint.innerHTML=keyHints; keyHints=null; }
  if(text!==undefined){ keyHints??=hint.innerHTML; hint.textContent=text; }
  hintTimer=setTimeout(()=>{ hint.classList.add('gone'); if(keyHints!==null){ hint.innerHTML=keyHints; keyHints=null; } }, 10000);
}
function slideOutPanel(){
  const el = panelEl();
  if(el.classList.contains('hidden')) return;
  padDown=false;                                                    // a wind-pad drag must not keep writing off a sliding panel's rect
  el.classList.add('offscreen');                                    // slide it out...
  panelTimer=setTimeout(()=>{ el.classList.add('hidden'); }, 600);  // ...then drop it once the .6s slide ends
}
function togglePanel(){ panelEl().classList.contains('hidden') ? slideInPanel() : slideOutPanel(); }
// D and a touch tap: in zen the strip lives by proximity, so toggling speaks that language: show = wake (as if hovered, with
// the same short hold), hide = fade. Toggling `hidden` there would gate out the proximity/tap machinery (stripWake ignores
// a hidden strip) and leave the strip unreachable by pointer.
function toggleControls(){
  if(settings.mode==='min' && !strip.classList.contains('hidden')){
    if(strip.classList.contains('faded')) stripWake(); else strip.classList.add('faded');
  } else togglePanel();
}
// step the ladder: hide whatever is up, swap the mode, slide the new surface in
function setMode(mode){
  if(!(mode in MODE_ELS) || mode === settings.mode) return;
  if(settings.workspace) setWorkspace(false);       // the workspace is the sidebar's: the zen strip leaves it
  padDown=false;                                   // a drag can't outlive the surface it started on
  const from = panelEl();
  clearTimeout(panelTimer);
  from.classList.add('hidden'); from.classList.remove('offscreen');
  settings.mode = mode; saveSettings();
  syncMacroControls(); syncPlayPreset(); placeDev();
  slideInPanel();
}
// The docked rows (#dev) are shown only in the workspace's band.
// The sidebar shows the depth it was left on: the advanced one lays its page (advanced.js) in place of the dials.
function placeDev(){
  const shown = document.body.classList.contains('workspace');   // a workspace a reload left on waits for the arrival (setWorkspace)
  dev.classList.remove('offscreen');
  dev.classList.toggle('hidden', !shown);
  const deep = settings.depth==='adv';
  play.classList.toggle('deep', deep);
  adv?.show(deep);
  markPanel();
  if(shown || deep) arb?.advanced();              // arboretum first asks who is signed in when every setting is first shown
  syncDepth();
}
const devUp = () => !dev.classList.contains('hidden') && !dev.classList.contains('offscreen');
const deepUp = () => play.classList.contains('deep') && !play.classList.contains('hidden') && !play.classList.contains('offscreen');   // the sidebar at its advanced depth
// THE SIDEBAR STEPS ASIDE (a mouse only; touch has no cursor to read): at either depth it fades as the cursor moves away from its
// edge, to nothing SIDE_FADE_PX out, and comes back as it nears, whole once the cursor is over it, so the picture behind it is a
// flick of the wrist away. A drag begun on the sidebar keeps it whole until the button is let go, wherever the cursor strays.
// It arrives whole and stays so (sideArmed false) until the cursor first goes over it: brought up from zen, by D or by a click on
// the picture, the cursor is out on the picture, and fading at once would take back what was just asked for.
const SIDE_FADE_PX=160;
let sideDrag=false, sideArmed=false;
function sideFade(x){
  if(coarse || play.classList.contains('hidden')) return;
  const d = x===null ? Infinity : x - play.getBoundingClientRect().right;   // null: the cursor has left the window
  if(d<=0) sideArmed=true;
  play.style.opacity = !sideArmed || sideDrag || d<=0 ? '' : String(clamp(1 - d/SIDE_FADE_PX, 0, 1));
}
function sideArrived(){ sideArmed=false; play.style.opacity=''; }   // slideInPanel: whole until the cursor has been over it
play.addEventListener('pointerdown',(e)=>{ if(e.pointerType!=='touch') sideDrag=true; });
window.addEventListener('pointerup',(e)=>{ if(sideDrag){ sideDrag=false; sideFade(e.clientX); } });
window.addEventListener('pointermove',(e)=>{ if(e.pointerType!=='touch') sideFade(e.clientX); });
document.documentElement.addEventListener('mouseleave',()=>sideFade(null));

// THE WORKSPACE (W, or the sidebar's workspace icon; desktop only): the picture becomes a viewer with nothing over it, the tree pane
// (tree-pane.js) stands beside it, and the advanced panel docks in the band below, opening its Tree shape area. The layout is index.html's (body.workspace); the engine sizes its backing store from the canvas's box every frame,
// so a smaller box is all the viewer needs. Leaving puts everything back. It sticks across reloads like the mode.
let treePane=null;
// the workspace's counter: the frame rate and the resolution auto-quality is drawing at, always, quietly, four times a second
const wsStat=document.getElementById('wsStat');
let wsStatAt=0;
function wsStatTick(){
  const now=performance.now(); if(now-wsStatAt<250) return; wsStatAt=now;
  wsStat.textContent=`${eng.fps>0 ? eng.fps.toFixed(0) : '–'} fps · res ${perf.resScale.toFixed(2)}×`;
}
const paneOf = () => (treePane ??= makeTreePane(params, { hier: () => eng.grove().hier, leaves: () => eng.treeLeaves() }));
// The right-hand pane is the tree or the active list (playlist-pane.js), one tab each over its top; which one sticks across reloads.
// While the list pane is up it holds the panel's look and playlist controls (the `looks` box, moved, not copied) over the list as
// the dropdown has it; on a playlist of yours its rows write through arboretum.js.
const wsTabs=document.getElementById('wsTabs'), plistEl=document.getElementById('plist');
let listPane=null;
const listPaneOf = () => (listPane ??= makePlaylistPane(plistEl, {
  go: (value) => { if(value!==presetSel.value) goTo(value); },
  move: (at, to) => arb.move(at, to),
  times: (at, t) => arb.setTimes(at, t),
  style: (at, st) => arb.setStyle(st, at),
  remove: (at) => arb.remove(at),
  add: (pick) => arb.add(pick),
}));
function listModel(){
  const a=activeList(), cloud=a.startsWith('arb:') ? stateNow().playlists[a.slice(4)] : null, editable=!!arb?.canRemove();
  return {
    editable, current: presetSel.value, addable: editable ? arb.addable() : [],
    rows: listEntries().map(e=>{
      const it=cloud?.items[Number(e.value)];
      if(!it) return { value:e.value, label:e.label };
      if(it.pending) return { value:e.value, label:e.label, pending:true };
      return { value:e.value, label:e.label, dwell_s:it.dwell_s, crossfade_s:it.crossfade_s, style:styleOf(it) };
    }),
  };
}
function renderListPane(){ if(settings.workspace && settings.wsPane==='playlist' && presetSel) listPaneOf().render(listModel()); }
function setWsPane(which){
  settings.wsPane=which; saveSettings();
  const list=which==='playlist';
  document.body.classList.toggle('ws-playlist', list);
  for(const b of wsTabs.children) b.classList.toggle('on', b.dataset.pane===which);
  const tree=settings.workspace && !list;
  if(tree || treePane) paneOf().show(tree);
  if(looks){
    if(settings.workspace && list) listPaneOf().slot.append(looks);
    else if(looks.parentElement!==dev) looksHome.before(looks);
  }
  renderListPane();
}
for(const [which,label] of [['tree','tree'],['playlist','playlist']]){
  const b=mkBtn(label,()=>setWsPane(which)); b.dataset.pane=which; wsTabs.appendChild(b);
}
function setWorkspace(on){
  if(coarse || document.body.classList.contains('intro')) return;
  if(on && settings.mode!=='play') setMode('play');
  settings.workspace=on; saveSettings();
  document.body.classList.toggle('workspace', on);
  placeDev();
  if(on){
    const shape=[...dev.querySelectorAll('summary.sec')].find(h=>h.textContent==='Tree shape')?.parentElement;   // an area is a <details> under its summary.sec heading
    if(shape) shape.open=true;
  } else { slideInPanel(); sideArrived(); }       // back to the sidebar, at the depth it was left on, whole until the cursor has been over it
  setWsPane(settings.wsPane==='playlist' ? 'playlist' : 'tree');   // the pane it was left on; shows the tree pane, or not, with it
}

// Canvas pointer input. A MOUSE drags the sun (azimuth from x, elevation from y). A finger can't do that
// and swipe, so TOUCH is swipe-nav instead: a swipe on either axis steps presets on release (up/left = next,
// down/right = previous, like ↑/↓ ← →) and a clean tap toggles the controls (the D key's own toggle). Axis locks
// once the gesture clears a deadzone. TWO fingers move the camera, and their first movement decides how. Side by side
// and sliding up or down together, they tilt it (up = more side-on, like a mouse drag), the way a map tilts. Anything
// else moves it the way a map moves: pinch zooms, twist orbits, and dragging both pans, with the floor point under the
// fingers held under them. A second finger cancels the swipe, and nothing that touch ends steps the look or toggles
// the controls until every finger is off.
const SWIPE_DEAD=12, SWIPE_STEP=45;                            // px: ignore taps; min throw on the locked axis to count as a preset step
let dragging=false, px=0, py=0;
let swipe=null;                                                // touch gesture in progress: {sx, sy, axis:null|'x'|'y'}
const touches=new Map();                                       // fingers on the picture: pointerId -> {x, y}
let pinch=null;                                                // two fingers down: their last frame (pinchFrame) and the gesture's mode
let multi=false;                                               // a second finger joined this touch; cleared when the last one lifts
function pinchFrame(){
  const [p,q]=touches.values();
  return { p, q, x:(p.x+q.x)/2, y:(p.y+q.y)/2, d:Math.max(1,Math.hypot(q.x-p.x,q.y-p.y)), a:Math.atan2(q.y-p.y,q.x-p.x), mode:null };
}
// 'tilt' when both fingers, side by side, slid the same way up or down; 'map' otherwise; null until it can tell. Each
// finger reports its own move, so one that has barely moved may only be behind: the call waits for it, and gives up on
// it (a twist or pinch about a still finger) once the other is three deadzones out.
function pinchMode(f){
  const dp=[f.p.x-pinch.p.x, f.p.y-pinch.p.y], dq=[f.q.x-pinch.q.x, f.q.y-pinch.q.y];
  const lp=Math.hypot(dp[0],dp[1]), lq=Math.hypot(dq[0],dq[1]), big=Math.max(lp,lq);
  if(big < SWIPE_DEAD) return null;
  if(Math.min(lp,lq) < SWIPE_DEAD/2) return big < 3*SWIPE_DEAD ? null : 'map';
  const upright=(d)=>Math.abs(d[1]) > 2*Math.abs(d[0]);
  const sideBySide=Math.abs(Math.cos(pinch.a)) > Math.SQRT1_2;   // the line between the fingers is nearer level than upright
  return sideBySide && upright(dp) && upright(dq) && dp[1]*dq[1] > 0 ? 'tilt' : 'map';
}
// The camera follows the fingers. The floor point under their old midpoint is found through the floor shader's own
// map (world = R(yaw)·screen·extent/height + view_center), zoom and orbit change, and the pan is solved to put that
// point under the new midpoint. Exact top-down (pitch 0); with a tilt the pan is the top-down one, near enough.
function pinchMove(){
  const f=pinchFrame();
  f.mode = pinch.mode ?? pinchMode(f);
  if(!f.mode) return;                                          // undecided: the frame stays where the gesture began
  if(f.mode==='tilt'){
    params.view_pitch_deg = clamp(params.view_pitch_deg + (pinch.y-f.y)*0.3, 0, 80);   // the mouse drag's rate and range
    pinch=f; stopPlay(); chipSoon(); syncControl('view_pitch_deg');
    return;
  }
  const r=canvas.getBoundingClientRect(), H=Math.max(1,r.height), mx=r.left+r.width/2, my=r.top+r.height/2;
  const ground=(x,y)=>{ const k=params.view_extent_m/H, sx=(x-mx)*k, sy=(my-y)*k, a=params.view_yaw_deg*Math.PI/180, c=Math.cos(a), s=Math.sin(a);
    return [c*sx+s*sy, -s*sx+c*sy]; };
  const w=ground(pinch.x,pinch.y), wx=w[0]+params.view_center_x, wy=w[1]+params.view_center_y;
  const turn=Math.atan2(Math.sin(f.a-pinch.a),Math.cos(f.a-pinch.a));   // clockwise on screen is positive (y points down)
  params.view_extent_m = clamp(params.view_extent_m*pinch.d/f.d, 0.5, 40);
  params.view_yaw_deg = ((params.view_yaw_deg - turn*180/Math.PI + 180)%360+360)%360 - 180;   // the floor turns with the fingers
  const v=ground(f.x,f.y);
  params.view_center_x = clamp(wx-v[0], -25, 25);              // the pan slider's range, so its thumb stays in sync
  params.view_center_y = clamp(wy-v[1], -25, 25);
  pinch=f;
  stopPlay(); chipSoon();
  for(const key of ['view_extent_m','view_yaw_deg','view_center_x','view_center_y']) syncControl(key);
}
// A CLICK ON THE PICTURE, with a mouse, brings the editor back wherever it has gone: the zen strip wakes on the press itself, and
// the sidebar, slid away or faded from the cursor (sideFade), comes back at either depth, whole, and stays so until the cursor has been over it.
// With the sidebar whole, a click is D and sends it away, at either depth, as a tap does on touch. It is a click only while the pointer stays within CLICK_SLOP of where it went down (past that it is a drag, and the camera
// moves from there), and it waits out CLICK_WAIT so a double-click is fullscreen alone, never the editor shown or sent on the way.
const CLICK_SLOP=4, CLICK_WAIT=260;
let clickAt=null, clickSoon=0;
function pictureClick(){
  if(coarse || settings.workspace || document.body.classList.contains('intro')) return;
  if(settings.mode==='min') return;               // zen: the press has woken the strip already (stripWake, on the picture's pointerdown)
  if(play.classList.contains('hidden')){ slideInPanel(); return; }
  if(play.style.opacity!==''){ sideArrived(); return; }
  toggleControls();                               // whole: it goes, as D, and the next click brings it back
}
// Safari's own pinch would zoom the page: the picture takes the gesture whole
canvas.addEventListener('gesturestart',e=>e.preventDefault());
canvas.addEventListener('pointerdown',e=>{
  // tap the tree preview to PIN it big (tap again to unpin); otherwise begin a gesture
  if(showTree){ const r=canvas.getBoundingClientRect();
    if(eng.treeInsetHit({ x:(e.clientX-r.left)/r.width, y:(e.clientY-r.top)/r.height })){ treePinned=!treePinned; return; } }
  if(e.pointerType==='touch'){
    touches.set(e.pointerId,{ x:e.clientX, y:e.clientY });
    if(touches.size===1){ swipe={ sx:e.clientX, sy:e.clientY, axis:null }; multi=false; }
    else { swipe=null; multi=true; pinch=pinchFrame(); }
  }
  else { dragging=true; clickAt = e.button===0 ? { x:e.clientX, y:e.clientY } : null; }
  px=e.clientX; py=e.clientY;
  try{ canvas.setPointerCapture(e.pointerId); }catch{ /* synthetic pointers (tests) have no active id — the gesture state above is already set */ } });
// a finger off: with two still down the pinch goes on from them, with one left it rests until that one lifts too
function liftFinger(id){
  touches.delete(id);
  pinch = touches.size>=2 ? pinchFrame() : null;
  if(!touches.size) multi=false;
}
canvas.addEventListener('pointerup',e=>{
  if(multi){ liftFinger(e.pointerId); return; }
  touches.delete(e.pointerId);
  if(swipe){
    if(swipe.axis){ const d = swipe.axis==='x' ? e.clientX-swipe.sx : e.clientY-swipe.sy;
      if(Math.abs(d)>SWIPE_STEP){ stepPreset(d<0 ? 1 : -1); showLookName(); } }   // up/left = next, down/right = previous
    else toggleControls();                                     // a clean tap
    swipe=null;
  }
  if(clickAt){ clearTimeout(clickSoon); clickSoon=setTimeout(pictureClick, CLICK_WAIT); }   // a clean click, unless a second makes it a double
  clickAt=null; dragging=false; });
canvas.addEventListener('pointercancel',e=>{ liftFinger(e.pointerId); swipe=null; dragging=false; clickAt=null; });
canvas.addEventListener('pointermove',e=>{
  if(touches.has(e.pointerId)){
    touches.set(e.pointerId,{ x:e.clientX, y:e.clientY });
    if(pinch){ pinchMove(); return; }
    if(multi) return;                                          // the one finger left of a pinch moves nothing
  }
  if(swipe){
    if(!swipe.axis){ const dx=e.clientX-swipe.sx, dy=e.clientY-swipe.sy;
      if(Math.hypot(dx,dy)>=SWIPE_DEAD) swipe.axis = Math.abs(dx)>Math.abs(dy) ? 'x' : 'y'; }
    return;                                                    // the step is committed on release
  }
  if(!dragging) return;
  if(clickAt && Math.hypot(e.clientX-clickAt.x, e.clientY-clickAt.y) < CLICK_SLOP) return;   // still a click: the camera has not moved yet
  clickAt=null;
  stopPlay(); chipSoon();
  if(dragSun){                                                   // novelty mode: drag positions the sun (as before)
    params.sun_azimuth_deg = (params.sun_azimuth_deg + (e.clientX-px)*0.3 + 360)%360;
    params.sun_elevation_deg = clamp(params.sun_elevation_deg - (e.clientY-py)*0.3, 4, 90);
    syncControl('sun_azimuth_deg'); syncControl('sun_elevation_deg');
  } else if(e.shiftKey){                                         // SHIFT-drag = pan (walk the view across the floor)
    const k = params.view_extent_m / Math.max(1, canvas.clientHeight);
    params.view_center_x -= (e.clientX-px)*k;
    params.view_center_y += (e.clientY-py)*k;
    syncControl('view_center_x'); syncControl('view_center_y');
  } else {                                                       // default: orbit the camera — drag ↔ to spin, ↕ to tilt
    params.view_yaw_deg = ((params.view_yaw_deg + (e.clientX-px)*0.3 + 180)%360+360)%360 - 180;   // wrap to [-180,180]
    params.view_pitch_deg = clamp(params.view_pitch_deg + (py-e.clientY)*0.3, 0, 80);             // drag up = more side-on
    syncControl('view_yaw_deg'); syncControl('view_pitch_deg');
  }
  px=e.clientX; py=e.clientY;
});
// mouse wheel = zoom the camera (view extent), in both drag modes; preventDefault so the page doesn't scroll
canvas.addEventListener('wheel', e=>{
  e.preventDefault();
  stopPlay(); chipSoon();
  params.view_extent_m = clamp(params.view_extent_m * Math.exp(e.deltaY*0.0015), 0.5, 40);
  syncControl('view_extent_m');
}, { passive:false });
// browser fullscreen, on and off (webkit fallback for Safari): F, and a double-click on the picture. On touch a tap is the
// controls' toggle, so there the double-click (which a double-tap also fires) is left alone.
function toggleFullscreen(){
  const el=document.documentElement, fsEl=document.fullscreenElement||document.webkitFullscreenElement;
  if(fsEl){ (document.exitFullscreen||document.webkitExitFullscreen).call(document); }
  else { const p=(el.requestFullscreen||el.webkitRequestFullscreen).call(el); if(p?.catch) p.catch(()=>{}); }
}
canvas.addEventListener('dblclick', ()=>{ clearTimeout(clickSoon); if(!coarse && !document.body.classList.contains('intro')) toggleFullscreen(); });
// a pointer resting on the picture hides after a few seconds (#gl.still) and comes back the moment it moves; over a panel it never hides
const STILL_MS = 3000;
let stillTimer = 0;
function pointerMoved(){ canvas.classList.remove('still'); clearTimeout(stillTimer); stillTimer = setTimeout(() => canvas.classList.add('still'), STILL_MS); }
canvas.addEventListener('pointermove', pointerMoved);
canvas.addEventListener('pointerdown', pointerMoved);
canvas.addEventListener('pointerleave', () => { clearTimeout(stillTimer); canvas.classList.remove('still'); });
// on a touch device the keyboard / drag hints don't apply — the legend is the two gestures (shown once, on the first arrival: arrive())
if(coarse)
  hint.innerHTML = 'swipe · another place &nbsp;·&nbsp; tap · the light';
// the name of the look a swipe landed on passes across the top (touch has no preset row in sight)
const lookNameEl = document.getElementById('lookName');
let lookNameTimer=0;
// the story rides under the name, and a tap on either opens the stories; while the zen strip is awake the name stays (index.html)
function fillLookName(){
  if(!lookNameEl) return;
  const look=document.createElement('span'); look.textContent=entryName(stateNow(), getStored(), activeList(), presetSel.value);
  const story=document.createElement('small'); story.textContent=storyText();
  lookNameEl.replaceChildren(look, story);
}
lookNameEl?.addEventListener('click', openStories);
function showLookName(){
  if(!coarse || !lookNameEl) return;
  fillLookName();
  lookNameEl.classList.add('show');
  clearTimeout(lookNameTimer); lookNameTimer=setTimeout(()=>lookNameEl.classList.remove('show'), 2500);
}
// ---- arrow-key scene stepping: prev/next preset with a cloud-bloom transition (spec/model/transitions.md). The dropdown
// selection (presetSel.value) is the single source of truth for the stepping origin — save/delete/paste/
// change all keep it current — so the arrows always step from the look the dropdown shows. ----
function stepPreset(dir){
  const next=stepOn(stateNow(), getStored(), activeList(), presetSel.value, dir, !!arb?.signedIn(), listChoicesNow());   // past a list's end, on into the next list of the walk
  const changedList=next.active!==activeList();
  if(changedList){ settings.playlist=next.active; saveSettings(); }   // playing, it keeps playing, round the list it stepped into
  if(next.value!==undefined && (changedList || next.value!==presetSel.value)) goTo(next.value);   // at either end of the walk the look stays
}
// Play's step: the active list's next look, round to its first after its last; play never leaves its list
function playStep(){
  const value=step(listEntries(), presetSel.value, 1);
  if(value!==undefined) goTo(value);
}

// T = toggle the 3D tree-grove preview inset (independent of the dev panel)
let showTree=false;
// L = toggle the held-leaf inset (leaf-preview.js); [ / ] step to the next leaf while it is up. Built on the first L and never before.
let showLeaf=false, leaf=null;
window.addEventListener('keydown',e=>{
  if(document.querySelector('dialog[open]')) return;   // a dialog (the stories, a question) takes the keys while it is open; Escape closes it
  if(e.target instanceof HTMLInputElement && e.target.type==='search') return;   // a letter typed into the advanced depth's find field is the search's
  const k=e.key;
  if(k==='d'||k==='D'){
    if(settings.workspace){ showHint('the panel is docked in the workspace: W leaves it'); return; }
    toggleControls();
    return;
  }
  if((k==='w'||k==='W') && !e.metaKey && !e.ctrlKey){ setWorkspace(!settings.workspace); return; }
  if((e.metaKey||e.ctrlKey) && (k==='s'||k==='S')){                         // ⌘S / Ctrl+S: save, not the browser's save-page
    e.preventDefault();
    if(!document.body.classList.contains('intro')) promptSave();
    return;
  }
  if(k==='r'||k==='R'){ reseed(); return; }
  if(k==='t'||k==='T'){ showTree=!showTree; document.getElementById('hint').style.display = showTree?'none':''; return; }
  if(k==='l'||k==='L'){ showLeaf=!showLeaf; leaf??=makeLeafPreview(params, () => eng.grove().hier); leaf.show(showLeaf); return; }
  if(showLeaf && (k==='['||k===']')){ leaf.step(k===']'?1:-1); return; }
  if(k==='f'||k==='F'){ toggleFullscreen(); return; }
  if(k==='m'||k==='M'){ midi?.toggle(); return; }
  if(k==='ArrowLeft'||k==='ArrowRight'||k==='ArrowUp'||k==='ArrowDown'){
    const tag=(document.activeElement?.tagName)||'';
    if(tag==='INPUT'||tag==='SELECT') return;                               // let a focused panel control use the arrows
    e.preventDefault();
    stepPreset((k==='ArrowRight'||k==='ArrowDown') ? 1 : -1);
    return;
  }
  // any OTHER bare key — H included, but also whatever someone tries when lost — surfaces the key hints
  if(k.length===1 && !e.metaKey && !e.ctrlKey && !e.altKey){
    const tag=(document.activeElement?.tagName)||'';
    if(tag!=='INPUT' && tag!=='SELECT') showHint();
  }
});
// track the pointer (normalised canvas coords) so the tree preview can grow when hovered
let treePointer=null, treePinned=false;
window.addEventListener('pointermove',e=>{ const r=canvas.getBoundingClientRect();
  treePointer={ x:(e.clientX-r.left)/r.width, y:(e.clientY-r.top)/r.height }; });
document.addEventListener('mouseleave',()=>{ treePointer=null; });

// ---- per-frame overlays: reflect the engine's drift phase, and draw the source inset (when the panel is open). ----
eng.onFrame = ()=> {
  sessionPanel.refresh();
  tickTween(); tryFrameTick(); midi?.frame();
  const docked = devUp(), deep = deepUp();
  if(params.drift_auto){
    if(docked) syncDockedControl('drift_phase');
    if(deep) adv?.sync('drift_phase');
  }
  refreshGates();               // a transition, a macro or a preset can flip a mode as readily as the row itself; the signature check makes the miss cheap
  if(params.show_source && (docked || deep) && !settings.workspace) eng.drawSourceInset();   // the sun's inset is the advanced depth's, not the workspace's
  if(showTree) eng.drawTreeInset(treePointer, treePinned);
  if(showLeaf) leaf.draw();
  if(settings.workspace){ treePane?.draw(); wsStatTick(); }
};

// ---- boot the panel UI (the engine is already running) ----
buildPresetUI();
buildPanel();
refreshGates();
buildPlayPanel();
buildStrip();
placeDev();                                        // the advanced rows where the depth a reload left on puts them
const sessionPanel=mountSettings({
  settings, engine:eng, rows:PANEL, save:()=>{saveSettings();applySession();syncAllControls();},
  account:()=>arb?.settings(),
  remote:{ get:()=>settings.remote, set:(on)=>{ settings.remote=on; remote?.poke(); }, status:()=>remote?.status() ?? 'off' },
});
function settingsButton(){ const button=iconBtn('gear-six','settings',()=>sessionPanel.open());button.dataset.openSettings='';return button; }
syncMacroControls();

// ---- transition fade: its own row at the very bottom of the panel ----
// Set by hand (the row, the advanced depth's, the MIDImix, the remote), the fade overrides the active list's crossfade.
function setFade(v){ transDur=v; transSet=activeList(); }
(()=> {
  const h=document.createElement('h2'); h.textContent='Transition'; h.dataset.tipKey='fade'; dev.appendChild(h);
  const r=document.createElement('div'); r.className='ctl setting'; r.dataset.tipKey='fade';
  const lab=document.createElement('label'); lab.textContent='fade (s)';
  const inp=document.createElement('input'); inp.type='range'; inp.min=0; inp.max=TRANS_MAX; inp.step=0.1; inp.value=transDur;
  const track=document.createElement('span'); track.className='track'; track.append(inp);
  const val=document.createElement('span'); val.className='val'; val.textContent=transDur.toFixed(1);
  inp.addEventListener('input',()=>{ setFade(parseFloat(inp.value)); val.textContent=transDur.toFixed(1); adv?.syncFade(); });
  transSync=()=>{ inp.value=transDur; val.textContent=transDur.toFixed(1); adv?.syncFade(); };   // the advanced depth's fade row follows too
  r.append(lab,track,val); dev.appendChild(r);
})();

// ===========================================================================
midi = mountMidi({
  params, PANEL, MACROS, TRY_SPECS, bus, macroUsable, tryWrite, stepPreset, reseed, stopPlay,
  toggleControls: () => { if(document.body.classList.contains('intro')) document.getElementById('feel').click(); else toggleControls(); },   // on the welcome, the panel button is "feel"
  tryReady: () => tryHome !== null,
  syncUI: () => syncMacroControls(),                           // the sliders and dials follow the hand (syncMacroControls seats the dials too)
  transActive: () => eng.trans.active,
  getTransDur: () => transDur, setTransDur: (v) => setFade(v),
  playing: () => player.playing,
  togglePlay: () => { if(!plays(stateNow(), activeList())) return; if(player.playing) player.stop(); else player.start(presetSel.value, { now:true }); },
});

// ---- the remote control (remote.js): a phone signed in as you drives this editor through what it lends here, and nothing else.
// The board it is shown is the advanced panel's rows, the dials, the "more" macros, the look, the list and its items; what it sends
// lands on the function the matching control here calls. A playlist write waits for the one before it, as the playlist pane's do. ----
const REMOTE_MACROS = ['haze','prism','grove','wind_x','wind_y'];
const REMOTE_DIALS = { usual:['focus','cloudiness','sun','season','density','time'], n:Infinity };   // the playful sidebar's, the look's own lead first
let remoteListWrite = Promise.resolve();
const listWrite = (fn) => { remoteListWrite = remoteListWrite.then(fn).catch((e)=>console.error(e)); };
function remoteSchema(){
  const panel=[];
  PANEL.forEach((item, id)=>{
    const [kind]=item;
    if(PANEL_SKIP.includes(item[1])) return;
    if(kind==='hc') panel.push({ kind:'area', name:item[1] });
    else if(kind==='adv') panel.push({ kind:'group', name:item[1] });
    else if(kind==='s') panel.push({ kind:'slider', key:item[1], label:item[2], min:item[3], max:item[4], step:item[5], fidelity:FIDELITY_KEYS.includes(item[1]) });
    else if(kind==='t') panel.push({ kind:'toggle', key:item[1], label:item[2] });
    else if(kind==='sel' || kind==='sels') panel.push({ kind:'select', key:item[1], label:item[2], options:item[3].map(([t,v])=>[t,String(v)]), fidelity:FIDELITY_KEYS.includes(item[1]) });
    else if(kind==='species') panel.push({ kind:'select', key:'tree_species', label:item[1], options:[['— custom',''], ...Object.keys(TREE_SPECIES).map((n)=>[n,n])] });
    else if(kind==='btn' && item[2].length===0) panel.push({ kind:'button', id, label:item[1] });   // a button that reads its own element (the drag mode) is the pointer's, not the phone's
  });
  return {
    panel, transMax:TRANS_MAX,
    dials:Object.fromEntries(Object.entries(TRY_SPECS).map(([n,d])=>[n,{ ends:d.ends, min:d.min, max:d.max, step:d.step, why:d.why ?? '' }])),
    macros:Object.fromEntries(REMOTE_MACROS.map((k)=>[k,{ label:MACROS[k].label }])),
  };
}
function remoteState(){
  const a=activeList(), m=listModel(), cam=cameraFor(params), ready=tryHome!==null;
  const dials=tryNames(REMOTE_DIALS);
  for(const n in TRY_SPECS) if(!dials.includes(n)) dials.push(n);
  const values={}, authored={};
  for(const item of PANEL){
    const key=item[0]==='species' ? 'tree_species' : item[1];
    if(['hc','adv','btn'].includes(item[0]) || PANEL_SKIP.includes(key)) continue;
    if(FIDELITY_KEYS.includes(key)){ authored[key]=eng.authored[key] ?? null; values[key]=eng.authored[key] ?? params[key]; }
    else values[key]=key==='tree_species' ? params.tree_species ?? '' : params[key];
  }
  return {
    look:{ value:presetSel.value, name:tryLookName(), chip:lookChip && !lookChip.hidden ? lookChip.textContent : '' },
    say:[lookNote && !lookNote.hidden ? lookNote.textContent : '', arb?.statusText() ?? ''].filter(Boolean).join(' · '),
    lists:listChoicesNow().map(({ value, label })=>({ value, label })),
    list:a, signedIn:!!arb?.signedIn(), mine:!!arb?.canRemove(),
    entries:m.rows, editable:m.editable, addable:m.addable, style:arb?.styleNow() ?? null,
    presentation:stateNow().playlists[a.slice(4)]?.presentation ?? '',
    playing:player.playing, plays:plays(stateNow(), a), moving:eng.trans.active, trans:transDur,
    dials:dials.map((n)=>{ const d=TRY_SPECS[n]; return [n, ready ? d.seat() : null, ready ? d.home() : null, ready && (d.usable?.() ?? true)]; }),
    macros:Object.fromEntries(REMOTE_MACROS.map((k)=>[k,[bus.get(k), macroUsable(k, params)]])),
    params:values, authored,
    hidden:GATED_KEYS.filter((k)=>controlEls[k] && !rowLive(k, cam)),
  };
}
function remoteRun(c){
  const listed=(v)=>listEntries().some((e)=>e.value===v);
  switch(c.t){
    case 'dial': {                                  // as the dial's own input: at once, the season's and the regrows' one a frame, the release exact
      const d=TRY_SPECS[c.name];
      if(tryHome===null || (d.usable && !d.usable())) return;
      stopPlay(); chipSoon(); d.write(c.v);
      if(c.end) d.commit?.();
      trySeat(); return;
    }
    case 'macro': {                                 // as macroSlider: a live or tween macro follows the thumb, a regrow lands on release
      const mc=MACROS[c.key];
      if(!macroUsable(c.key, params)) return;
      if(mc.live || mc.tween || c.end) bus.set(c.key, c.v);
      if(mc.tween && c.end && tweenOff) bus.tick(1e9);
      syncMacroControls(); return;
    }
    case 'param': {
      const item=PANEL.find((r)=>r[0]!=='hc' && r[0]!=='adv' && (r[0]==='species' ? 'tree_species' : r[1])===c.key);
      if(item[0]==='species') speciesWrite(c.v);
      else panelWrite(item, item[0]==='sel' ? parseInt(c.v,10) : c.v);
      return;
    }
    case 'inherit': { const item=PANEL.find((r)=>r[1]===c.key); panelInherit(c.key, item[0]==='s' ? item[6] : item[4]); return; }
    case 'button': PANEL[c.id][2](); return;
    case 'step': stepPreset(c.dir); return;
    case 'go': if(listed(c.value) && c.value!==presetSel.value) goTo(c.value); return;
    case 'list': if(c.value!==activeList() && listChoicesNow().some((l)=>l.value===c.value)){ if(arb) arb.activate(c.value); else setActive(c.value); } return;
    case 'play': if(!plays(stateNow(), activeList())) return; if(c.on && !player.playing) player.start(presetSel.value, { now:true }); else if(!c.on) player.stop(); return;
    case 'trans': setFade(c.v); transSync(); return;
    case 'asItWas': tryAsItWas(); return;
    case 'reseed': reseed(); return;
    case 'save': saveLook(c.name, eng.captureLook()); return;
    case 'saveNew': saveNewLook(c.name); return;
    case 'newList': listWrite(()=>arb?.create(c.name)); return;
    case 'renameList': listWrite(()=>arb?.rename(c.name)); return;
    case 'presentation': listWrite(async()=>{ await arb?.setPresentation(c.v || null); syncPlaylistUI(); }); return;
    case 'times': listWrite(()=>arb?.setTimes(c.at, c.times)); return;
    case 'style': listWrite(()=>arb?.setStyle(c.style, c.at)); return;
    case 'move': listWrite(()=>arb?.move(c.at, c.to)); return;
    case 'remove': listWrite(()=>arb?.remove(c.at)); return;
    case 'add': listWrite(()=>arb?.add(c.pick)); return;
  }
}
remote = mountRemote({
  enabled: () => settings.remote, signedIn: () => !!arb?.signedIn(),   // arboretum is mounted further down; until then, signed out
  connect: (query) => arb.remote(query), page: () => arb.remotePage(),
  schema: remoteSchema, state: remoteState, run: remoteRun,
  hint: (text) => showHint(text), changed: () => sessionPanel.refresh(),
});
// Welcome gate — the page opens on a faint 'memories' background (the north-star
// look of spec/experience.md) under an intro overlay. "feel" un-dims the canvas and cloud-bloom
// crossfades to the editor's default look. On desktop the dev panel then slides
// in (D toggles it thereafter); on TOUCH it stays hidden — the art stands alone
// until a tap brings it up (spec/implementation.md).
// An arboretum link (#arboretum=…, #arboretum-playlist=…) changes where it lands: on the look the link brought in, or on
// the first item of the playlist it opened, which then plays (editor-integration-design §5). The link's fetch starts as
// soon as arboretum mounts, so it is usually done by "feel"; if not, the crossfade waits for it, five seconds at most.
// Preset permalinks bypass "feel" and the welcome crossfade: the requested look is applied as soon as it arrives.
// ===========================================================================
(()=> {
  const welcome=document.getElementById('welcome'), feel=document.getElementById('feel');
  let started=false;
  const arriveBy = performance.now()+20000;          // ...but a machine slow enough to stretch the crossfade still gets its UI
  function arrive(){                                 // reveal the mode's surface — only once the welcome crossfade has SETTLED
    if(eng.trans.active && performance.now()<arriveBy){ setTimeout(arrive, 500); return; }   // the tier clock is frame-clamped, so wall time can stretch; wait it out, don't guess it
    slideInPanel(); stripWake();
    if(settings.workspace) setWorkspace(true);       // the workspace a reload left on
    if(coarse && !settings.sawTouchHint){ settings.sawTouchHint=true; saveSettings(); showHint(); }   // the touch legend, once ever
  }
  // A preset link lands at its list and value, an arboretum playlist can also request play, and a snapshot needs no entry.
  function land(opened){
    lookURLReady=true;
    if(devKept){ applyParams(devKept.look); refreshPresetSelect(devKept.value); syncAllControls(); arrive(); return; }   // a live reload's kept look (dev-server.js), on the entry it was on
    let at, playOnce=false;
    if(opened?.failed) showHint(`arboretum: ${opened.failed}`);    // a first-run visitor is in zen and would see nothing else; the look is the usual landing
    else if(opened){
      settings.playlist=opened.list ?? 'local'; saveSettings();
      at=opened.value; playOnce=!!opened.play;
    }
    const target=link?.snapshot ? '' : at ?? landing();
    const base=link?.snapshot ? {} : resolveEntry(target) ?? getPreset(DEFAULT_PRESET);
    let settled=false;
    const landed=()=>{ refreshPresetSelect(target); syncAllControls(); if(playOnce){ playOnce=false; player.start(target); } };   // the first look has no fade in: its dwell starts here
    if(permalink){ applyParams(applyLookPatch(base, opened?.failed ? null : link.patch)); landed(); arrive(); return; }
    eng.transitionTo(base, { duration:4,           // memories → editor default (spec/model/transitions.md)
      onEnd:()=>{ settled=true; endTween(); landed(); setTimeout(arrive,300); } });
    setTimeout(()=>{ if(!settled) landed(); arrive(); }, 5500);  // fallback if onEnd never fires
  }
  // "about", in place. The column is about.html's own (#aboutCol, with the stylesheet it links), fetched and parsed once and never
  // copied into this page's source; the welcome breathes out and the column breathes in over the same canvas, still under
  // body.intro. A failed fetch, or a click that asks for a tab (middle, cmd/ctrl, shift), goes to the page itself.
  const aboutLink=welcome.querySelector('.more a[href="about.html"]');
  let aboutLoad=null, aboutOpen=false, aboutView=null;
  const plain=(e)=> !e.button && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey;
  function loadAbout(){
    if(aboutLoad) return aboutLoad;
    aboutLoad=(async()=>{
      const url=aboutLink.href, res=await fetch(url);
      if(!res.ok) throw new Error(`about: ${res.status}`);
      const doc=new DOMParser().parseFromString(await res.text(),'text/html');
      const column=doc.getElementById('aboutCol');
      if(!column) throw new Error('about: no column');
      await Promise.all([...doc.querySelectorAll('link[rel="stylesheet"]')].map((l)=> new Promise((ok,no)=>{
        const css=document.createElement('link'); css.rel='stylesheet'; css.href=new URL(l.getAttribute('href'),url).href;
        css.onload=ok; css.onerror=()=>no(new Error('about: stylesheet')); document.head.appendChild(css);
      })));
      return document.importNode(column,true);
    })();
    return aboutLoad;
  }
  const prefetch=()=>{ loadAbout().catch(()=>{}); };   // quietly, as the pointer or focus arrives
  aboutLink.addEventListener('pointerenter', prefetch);
  aboutLink.addEventListener('focus', prefetch);
  // The address follows what is showing: opening pushes the about link's own href, so Back is the reverse breath (`closeAbout`) and
  // Forward opens it again; "feel" from about puts the index's path back (replaceState), so a reload lands in the editor, not on about.
  // A reload at /about is the standalone about.html, which is the same page. `gen` lets whichever came last win a breath still running.
  const home=location.pathname+location.search;
  let gen=0;
  function openAbout(column){
    if(started) return;
    const g=++gen;
    if(aboutView){ aboutView.classList.remove('out'); return; }   // Forward while the column was still breathing out: it simply turns back in
    welcome.classList.add('out');                   // the welcome's own breath out, .9s
    arb.ready.then((origin)=>{ if(origin) for(const id of ['arbHead','arbText']) column.querySelector(`#${id}`).hidden=false; });   // as #arbLink: only where arboretum is served
    setTimeout(()=>{
      if(started || g!==gen) return;                // "feel" was pressed during the breath out, or Back came
      welcome.style.visibility='hidden';
      const view=document.createElement('div'); view.id='aboutView'; view.className='out'; view.tabIndex=-1;
      view.append(column);
      view.addEventListener('click',(e)=>{          // the column's "feel" is this feel, not a second one
        const a=e.target.closest('a.feel');
        if(a && plain(e)){ e.preventDefault(); feel.click(); }
      });
      document.body.append(view); aboutView=view;
      void view.offsetWidth;                        // commit the 'out' state so removing it is a transition: the reverse breath
      view.classList.remove('out'); view.focus({ preventScroll:true });
    }, 900);
  }
  function closeAbout(){                            // the reverse of opening: the column breathes out, then the welcome breathes back in
    const g=++gen, view=aboutView;
    aboutOpen=false;
    if(!view){ welcome.style.visibility=''; welcome.classList.remove('out'); return; }   // Back before the column came: the welcome turns back
    view.classList.add('out');
    setTimeout(()=>{
      if(started || g!==gen) return;                // "feel" was pressed, or Forward came
      view.remove(); aboutView=null;
      welcome.style.visibility=''; welcome.classList.remove('out');
    }, 900);
  }
  aboutLink.addEventListener('click',(e)=>{
    if(e.defaultPrevented || !plain(e) || started) return;
    e.preventDefault();
    if(aboutOpen) return; aboutOpen=true;
    loadAbout().then((column)=>{
      if(!aboutOpen || started) return;             // Back, or "feel", came while it loaded
      history.pushState({ about:true }, '', aboutLink.href);
      openAbout(column);
    }, ()=>{ location.href=aboutLink.href; });
  });
  addEventListener('popstate',(e)=>{
    const about=!!e.state?.about;
    if(started){ if(about) history.replaceState(null, '', home); return; }   // Forward onto about after "feel": the editor is what shows, so the address says so
    if(about && !aboutOpen){ aboutOpen=true; loadAbout().then(openAbout, ()=>{ location.reload(); }); }
    else if(!about && aboutOpen) closeAbout();
  });
  feel.addEventListener('click',()=>{
    if(started) return; started=true;
    if(aboutOpen) history.replaceState(null, '', home);   // the editor arrives at the index's own address
    gen++;
    document.body.classList.remove('intro');        // un-dim the canvas to full strength
    welcome.classList.add('out');                   // dissolve the intro text
    if(aboutView){ const v=aboutView; v.classList.add('out'); setTimeout(()=>v.remove(), 1000); aboutView=null; }   // ...and the about column, if it is what is showing
    if(permalink || devKept) welcome.style.display='none';
    else setTimeout(()=>{ welcome.style.display='none'; }, 1000);
    endTween();
    if(!linkReady || devKept){ land(link?.builtin ?? null); return; }
    Promise.race([linkReady, new Promise((ok)=>setTimeout(()=>ok({ failed:'no answer in time' }), 5000))])
      .catch((e)=>{ console.error(e); return null; }).then(land);
  });
})();

// ---- arboretum: the place the presets are kept, whether online or not (arboretum.js). It runs everywhere: the ★ looks are its
// local tier; on a fork it asks the network for nothing but a link the person opened (any origin may read), and only where
// `detect` names its origin (komorebi.eljojo.net, or arboretum's own dev server) does it add the session: sign-in, the cloud
// playlists and the controls for them. ----
const link = parseHash(location.hash);
const permalink = link?.preset || link?.builtin || link?.snapshot;
const devKept = globalThis.__komorebiDev?.kept ?? null;   // the look a live reload kept (dev-server.js); null anywhere but its dev server
// What the editor lends arboretum.js, and nothing else of itself.
const arbHost = {
  get params(){ return eng.authored; }, rows: {...presetRows,account:sessionPanel.account},
  active: activeList, value: () => presetSel.value,
  sync: () => refreshPresetSelect(),                            // re-list (your looks follow the mirror), then the playlist select, the chip and the buttons that follow the active list
  select: refreshPresetSelect,                                  // re-list the active playlist, on this entry
  go: (value) => { if(value==='') refreshPresetSelect(''); else goTo(value); },   // ...or go to it, when the look on screen has left the list
  reload: () => refreshPresetSelect(resumeAt()),                // ...after its items changed under it
  activate: setActive,
  showCloud,
  keepLocal: saveStar,                                          // the session ended under a save: the look is kept here, as a ★, until you sign in
  advancedShown: () => !dev.classList.contains('hidden'),
};
arb = mount(arbHost);
arb.ready.then((origin)=>{ if(origin) document.getElementById('arbLink').hidden=false; });   // the welcome's "arboretum" link shows only where arboretum is served
syncPlaylistUI();
// A link is opened as soon as arboretum is up; `linkReady` is what the welcome gate waits on (null without a link).
const linkReady = link?.preset || link?.playlist ? arb.open(link) : null;
if(permalink || devKept) document.getElementById('feel').click();   // a kept look skips the welcome, as a permalink does
// `/#feel` ("open komorebi" on arboretum's pages) is the welcome's own feel, pressed for you: the same arrival, without the intro text.
else if(location.hash==='#feel'){ history.replaceState(null, '', location.pathname+location.search); document.getElementById('feel').click(); }
// The dev server's bridge (dev-server.js): a tool outside the browser reads and sets this tab's look and sees its frame. Only that
// server defines __komorebiDev, so anywhere else this line does nothing. A set loads the merged look the way a pasted one loads.
globalThis.__komorebiDev?.attach({ eng, look: () => eng.captureLook(), set: (patch) => applyParams({ ...eng.captureLook(), ...patch }), value: () => presetSel.value,
  tree: (on) => { const was = [showTree, treePinned]; showTree = treePinned = on; return was; }, untree: ([s, p]) => { showTree = s; treePinned = p; },
  pane: (size) => paneOf().png(size?.w, size?.h) });   // the workspace's tree pane, drawn now at w×h whether or not the workspace is up   // the tree preview (T), shown pinned for a capture and put back after
