import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LIB = fs.readFileSync(path.join(ROOT, 'src', 'jsx', 'lib.jsx'), 'utf8');

function lit(value) {
  return JSON.stringify(value === undefined ? null : value)
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

/** Versioned $.global cache key: bump when lib.jsx changes so a running
 *  Illustrator re-bootstraps instead of using a stale cached library. */
const JSX_VERSION = '0.3.2';
const CACHE_KEY = '__aiBridge_' + JSX_VERSION.replace(/\./g, '_');

function dispatchBody(cmd, params) {
  return 'try{ return b.dispatch(' + JSON.stringify(cmd) + ', ' + lit(params) + '); }catch(e){ return b.err(e); }';
}

/** Tiny program used once the library is cached in Illustrator's persistent
 *  $.global (saves re-parsing ~51 KB of ExtendScript on every call). */
function cachedScript(cmd, params) {
  return '(function(){var b=$.global.' + CACHE_KEY + '; if(!b){ return \'{"error":"__cache_miss__"}\'; } '
    + dispatchBody(cmd, params) + ' })()';
}

/** Full program that defines the library, caches it in $.global, then dispatches. */
function bootstrapScript(cmd, params) {
  return '(function(){var b=$.global.' + CACHE_KEY + '; if(!b){ b=$.global.' + CACHE_KEY
    + '=(function(){\n' + LIB + '\nreturn {version:' + JSON.stringify(JSX_VERSION) + ', dispatch:__dispatch, err:__err};})(); } '
    + dispatchBody(cmd, params) + ' })()';
}

/** Build one self-contained ExtendScript program (ES3) for a command. */
export function buildScript(cmd, params = {}) {
  return bootstrapScript(cmd, params);
}

/** Resolve a filesystem path the way Codex/the CLI expects (relative to cwd). */
export function resolvePath(p) {
  if (p === undefined || p === null || p === '') return null;
  const s = String(p);
  const abs = path.isAbsolute(s) ? path.resolve(s) : path.resolve(process.cwd(), s);
  return abs.replace(/\\/g, '/');
}

export function defaultOutput(prefix, ext = 'png') {
  const dir = path.join(ROOT, 'output');
  fs.mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..+/, '').replace('T', '-');
  return path.join(dir, `${prefix}-${stamp}.${ext}`).replace(/\\/g, '/');
}

function absolutizeElement(el) {
  if (!el || typeof el !== 'object') return el;
  if (String(el.type || '').toLowerCase() === 'image') {
    const p = el.path || el.image || el.file;
    if (p) {
      el.path = resolvePath(p);
      delete el.image;
      delete el.file;
    }
  }
  return el;
}

export function absolutizeScene(scene) {
  if (!scene || typeof scene !== 'object') return scene;
  const s = { ...scene };
  if (Array.isArray(s.elements)) s.elements = s.elements.map(absolutizeElement);
  return s;
}

let libCached = false;

export async function run(bridge, cmd, params = {}, timeoutMs) {
  let raw = await bridge.evalJsx(
    libCached ? cachedScript(cmd, params) : bootstrapScript(cmd, params),
    timeoutMs,
  );
  if (raw.indexOf('__cache_miss__') >= 0) {
    // Illustrator was restarted (or cache never populated): re-bootstrap once.
    libCached = false;
    raw = await bridge.evalJsx(bootstrapScript(cmd, params), timeoutMs);
  }
  libCached = true;
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new Error(`Invalid response from Illustrator: ${raw.slice(0, 800)}`);
  }
  if (data && data.error) {
    const err = new Error(`Illustrator: ${data.error}${data.line ? ` (ExtendScript line ${data.line})` : ''}`);
    err.jsx = data;
    throw err;
  }
  return data;
}

/* ------------------------------ high level ops ------------------------------ */

export async function getStatus(bridge) {
  const st = await bridge.status();
  if (!st.running) return { ok: true, running: false, ...st };
  const info = await run(bridge, 'status', {});
  return {
    ok: true,
    running: true,
    attached: st.attached,
    processes: st.processes,
    launchedByBridge: st.launchedByBridge,
    ownedProcesses: st.ownedProcesses,
    ...info,
  };
}

export async function newDocument(bridge, params = {}) {
  return run(bridge, 'newDoc', {
    width: params.width ?? 800,
    height: params.height ?? 600,
    unit: params.unit || 'px',
    colorSpace: params.colorSpace || 'rgb',
    background: params.background,
  });
}

export async function draw(bridge, params = {}) {
  const scene = absolutizeScene(params.scene || {
    canvas: params.canvas,
    elements: params.elements,
  });
  const res = await run(bridge, 'draw', { scene, doc: params.doc, unit: params.unit }, params.timeout);
  if (params.export || params.out) {
    const target = resolvePath(params.export?.path || params.out || defaultOutput('draw', 'png'));
    const exported = await exportDoc(bridge, {
      doc: res.document.name,
      path: target,
      format: params.export?.format,
      scale: params.export?.scale ?? params.scale,
      width: params.export?.width,
      transparent: params.export?.transparent ?? params.transparent,
    });
    res.export = exported;
  }
  return res;
}

export async function placeImage(bridge, params = {}) {
  const p = { ...params };
  p.image = resolvePath(params.image || params.path);
  delete p.path;
  delete p.out;
  delete p.export;
  delete p.inline;
  const res = await run(bridge, 'place', p, params.timeout);
  if (params.export || params.out) {
    const target = resolvePath(params.export?.path || params.out || defaultOutput('place', 'png'));
    res.export = await exportDoc(bridge, {
      doc: res.document?.name || params.doc,
      path: target,
      format: params.export?.format,
      scale: params.export?.scale,
      width: params.export?.width,
      transparent: params.export?.transparent,
    });
  }
  return res;
}

export async function traceImage(bridge, params = {}) {
  const p = { ...params };
  p.image = resolvePath(params.image || params.path);
  delete p.path;
  const res = await run(bridge, 'trace', p, params.timeout);
  if (params.export || params.out) {
    const target = resolvePath(params.export?.path || params.out || defaultOutput('trace', 'png'));
    res.export = await exportDoc(bridge, {
      doc: res.document.name,
      path: target,
      format: params.export?.format,
      scale: params.export?.scale ?? params.scale,
      transparent: params.export?.transparent ?? true,
    });
  }
  return res;
}

export async function recolor(bridge, params = {}) {
  return run(bridge, 'recolor', {
    doc: params.doc,
    target: params.target,
    palette: params.palette,
    preserve: params.preserve,
    preserveTolerance: params.preserveTolerance,
    mode: params.mode || 'nearest',
    stroke: params.stroke,
  });
}

export async function crop(bridge, params = {}) {
  return run(bridge, 'crop', {
    doc: params.doc,
    x: params.x,
    y: params.y,
    width: params.width,
    height: params.height,
    to: params.to,
    unit: params.unit || 'px',
  });
}

export async function exportDoc(bridge, params = {}) {
  const p = { ...params, unit: params.unit || 'px' };
  p.path = resolvePath(params.path || params.out);
  delete p.out;
  if (!p.path) throw new Error('export requires path/out');
  return run(bridge, 'export', p, params.timeout);
}

export async function saveDoc(bridge, params = {}) {
  const p = { ...params };
  p.path = resolvePath(params.path || params.out);
  delete p.out;
  if (!p.path) throw new Error('save requires path/out');
  return run(bridge, 'save', p);
}

export async function openFile(bridge, params = {}) {
  return run(bridge, 'open', { path: resolvePath(params.path || params.file) });
}

export async function closeDocs(bridge, params = {}) {
  return run(bridge, 'close', {
    doc: params.doc,
    all: !!params.all,
    save: params.save,
    saveOpt: params.saveOpt,
  });
}

export async function quit(bridge, params = {}) {
  return bridge.quit(params.force === true);
}

export async function runJsx(bridge, params = {}) {
  const code = params.code || (params.file ? fs.readFileSync(resolvePath(params.file), 'utf8') : '');
  if (!code) throw new Error('run_jsx requires code or file');
  const value = await bridge.evalJsx(code, params.timeout);
  return { ok: true, value };
}

// ---- item editing / AI feature passthroughs (v0.2.0) ----
// These map 1:1 onto the JSX commands in src/jsx/lib.jsx. doc/name/index select
// the target item; params.timeout is honored by run() for slow operations.

export async function selectItem(bridge, params = {}) {
  return run(bridge, 'select', params, params.timeout);
}

export async function modifyItem(bridge, params = {}) {
  return run(bridge, 'modify', params, params.timeout);
}

export async function deleteItem(bridge, params = {}) {
  return run(bridge, 'delete', {
    doc: params.doc,
    name: params.name,
    index: params.index,
  }, params.timeout);
}

export async function duplicateItem(bridge, params = {}) {
  return run(bridge, 'duplicate', {
    doc: params.doc,
    name: params.name,
    index: params.index,
    dx: params.dx,
    dy: params.dy,
    newName: params.newName,
    unit: params.unit,
  }, params.timeout);
}

export async function transformItem(bridge, params = {}) {
  return run(bridge, 'transform', params, params.timeout);
}

export async function layersInfo(bridge, params = {}) {
  return run(bridge, 'layers', params, params.timeout);
}

export async function groupItems(bridge, params = {}) {
  return run(bridge, 'group', params, params.timeout);
}

export async function ungroupItem(bridge, params = {}) {
  return run(bridge, 'ungroup', params, params.timeout);
}

export async function applyEffect(bridge, params = {}) {
  return run(bridge, 'effect', params, params.timeout);
}

export async function pathfinder(bridge, params = {}) {
  return run(bridge, 'pathfinder', params, params.timeout);
}

export async function applyGradient(bridge, params = {}) {
  return run(bridge, 'gradient', params, params.timeout);
}

export async function applyMask(bridge, params = {}) {
  return run(bridge, 'mask', params, params.timeout);
}

export async function applyTextStyle(bridge, params = {}) {
  return run(bridge, 'textStyle', params, params.timeout);
}

export { lit };
