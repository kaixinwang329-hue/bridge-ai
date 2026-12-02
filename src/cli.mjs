#!/usr/bin/env node
/**
 * bridge-ai CLI.
 *
 *   ai status
 *   ai draw examples/poster.json --out output/poster.png --scale 2
 *   ai trace --image photo.jpg --preset 高色 --palette "#0b1f33,#f2e9dc" --out output/vector.png
 *   ai export --out output/current.png --scale 2
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Bridge } from './bridge.mjs';
import * as ops from './ops.mjs';
import { voiceCommand } from './voice.mjs';

const USAGE = `bridge-ai ${process.env.npm_package_version || '0.3.2'}

Usage:
  ai status
  ai new --width 1080 --height 1080 [--unit px] [--background "#101820"] [--colorSpace rgb]
  ai draw <scene.json|inline-json> [--doc name] [--out output/x.png] [--scale 2] [--transparent] [--inline]
  ai place --image <path> [--x 0 --y 0 --width 800 --height 600] [--fit contain]
  ai trace --image <path> [--preset 高色 | --colors 6] [--palette "#111,#eee"] [--preserve "#fff"] [--preserveTolerance 12] [--out output/x.png]
  ai recolor --palette "#111,#eee" [--preserve "#ffffff"] [--preserveTolerance 12] [--target name] [--mode nearest] [--stroke]
  ai crop [--x 0 --y 0 --width 800 --height 600 | --to content]
  ai export --out <path> [--format png|jpeg|svg|pdf|ai] [--scale 2] [--width 1600] [--transparent]
  ai open <path>
  ai save --out <path.ai|path.pdf>
  ai select [--doc name] [--name item | --names "a,b" | --index 0] [--typename PathItem] [--deselect]
  ai modify [--doc name] [--name item | --index 0] [--newName x] [--visible true] [--locked false]
            [--fillColor "#f60"] [--strokeColor "#111"] [--strokeWeight 2] [--opacity 80]
            [--blendMode multiply] [--x 0 --y 0 --width 100 --height 100 --rotate 15] [--z front|back|forward|backward] [--unit px]
  ai delete [--doc name] [--name item | --index 0]
  ai duplicate [--doc name] [--name item | --index 0] [--dx 50 --dy 0] [--newName copy] [--unit px]
  ai transform [--doc name] [--name item | --index 0] [--rotate 15 --sx 1.2 --sy 1.2 --scale 1.2 --dx 50 --dy 0] [--unit px]
  ai layers [--doc name] [--mode full] [--name layer --newName new | --visible true | --locked false]
  ai group [--doc name] [--name item | --items "a,b,c"] [--groupName group1]
  ai ungroup [--doc name] [--name group | --index 0]
  ai effect [--doc name] [--name item | --index 0] [--type shadow|dropshadow|outline|outlinestroke]
            [--color "#000" --dx 4 --dy 4] [--unit px]
  ai pathfinder --operation unite|minus|intersect|exclude|divide|outline [--items "a,b"]
  ai gradient [--name item | --index 0] [--colors "#111,#eee"] [--type linear|radial] [--angle 45]
              [--gradient '{"name":"g1","stops":[...]}']
  ai mask [--name item] [--x 0 --y 0 --width 100 --height 100] [--unit px]
  ai text-style [--text "hi" | --name item | --index 0] [--font "Arial"] [--size 48]
                [--fillColor "#111"] [--strokeColor "#eee"] [--strokeWeight 1]
                [--leading 60] [--tracking 10] [--kerning 0] [--unit px]
  ai voice --audio <path> [--language zh-CN] [--provider auto|windows|openai|whisper]
             [--execute true] [--out output/x.png]
  ai voice --text "画一个红色的圆形" [--out output/x.png] [--execute true]
  ai jsx <file.jsx>
  ai close [--doc name | --all] [--save | --saveOpt save|dontSave]
  ai quit [--force]
  ai help

Environment:
  AI_BRIDGE_DEBUG=1   verbose worker logs on stderr
  AI_BRIDGE_LOG=...   write worker log file
  AI_BRIDGE_TIMEOUT=  request timeout ms (default 180000)
`;

export function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      if (eq > 0) {
        out[a.slice(2, eq)] = a.slice(eq + 1);
      } else {
        const key = a.slice(2);
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith('--')) { out[key] = next; i++; }
        else out[key] = true;
      }
    } else {
      out._.push(a);
    }
  }
  return out;
}

export function boolArg(value, name) {
  if (value === undefined) return undefined;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (normalized === 'true') return true;
    if (normalized === 'false') return false;
  }
  throw new Error(`--${name} expects true or false, got "${value}"`);
}

function listArg(v) {
  if (v === undefined || v === true) return undefined;
  if (Array.isArray(v)) return v;
  const s = String(v).trim();
  if (!s) return undefined;
  if (s.startsWith('[')) {
    try { return JSON.parse(s); } catch { /* fall through */ }
  }
  return s.split(',').map((x) => x.trim()).filter(Boolean);
}

function num(v) {
  if (v === undefined || v === true || v === '') return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
}

function readScene(spec) {
  if (!spec) throw new Error('draw: scene file or inline JSON required');
  const s = String(spec);
  if (s.trim().startsWith('{')) return JSON.parse(s);
  const file = path.isAbsolute(s) ? s : path.resolve(process.cwd(), s);
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

const EXIT_DELAY_MS = 350;

async function main() {
  const argv = process.argv.slice(2);
  const cmd = (argv[0] || 'help').toLowerCase();
  const args = parseArgs(argv.slice(1));
  const bridge = new Bridge();

  try {
    let result;
    switch (cmd) {
      case 'status':
        result = await ops.getStatus(bridge);
        break;
      case 'new':
        result = await ops.newDocument(bridge, {
          width: num(args.width), height: num(args.height), unit: args.unit,
          background: args.background, colorSpace: args.colorSpace,
        });
        break;
      case 'draw': {
        const scene = readScene(args._[0] || args.scene);
        result = await ops.draw(bridge, {
          scene,
          doc: args.doc,
          out: args.out,
          scale: num(args.scale),
          transparent: boolArg(args.transparent, 'transparent') ?? false,
          inline: boolArg(args.inline, 'inline') ?? false,
        });
        break;
      }
      case 'place':
        result = await ops.placeImage(bridge, {
          image: args.image || args._[0],
          doc: args.doc,
          x: num(args.x), y: num(args.y),
          width: num(args.width), height: num(args.height),
          fit: args.fit, opacity: num(args.opacity), blendMode: args.blendMode,
          rotate: num(args.rotate), unit: args.unit,
        });
        break;
      case 'trace':
        result = await ops.traceImage(bridge, {
          image: args.image || args._[0],
          doc: args.doc,
          preset: args.preset,
          colors: num(args.colors),
          palette: listArg(args.palette),
          preserve: listArg(args.preserve),
          preserveTolerance: num(args.preserveTolerance),
          threshold: num(args.threshold),
          pathFidelity: num(args.pathFidelity),
          cornerFidelity: num(args.cornerFidelity),
          noiseFidelity: num(args.noiseFidelity),
          ignoreWhite: boolArg(args.ignoreWhite, 'ignoreWhite'),
          expand: boolArg(args.expand, 'expand'),
          x: num(args.x), y: num(args.y),
          width: num(args.width), height: num(args.height),
          out: args.out, scale: num(args.scale),
        });
        break;
      case 'recolor':
        result = await ops.recolor(bridge, {
          doc: args.doc,
          palette: listArg(args.palette),
          preserve: listArg(args.preserve),
          preserveTolerance: num(args.preserveTolerance),
          target: args.target,
          mode: args.mode,
          stroke: boolArg(args.stroke, 'stroke') ?? false,
        });
        break;
      case 'crop':
        result = await ops.crop(bridge, {
          doc: args.doc,
          x: num(args.x), y: num(args.y),
          width: num(args.width), height: num(args.height),
          to: args.to, unit: args.unit,
        });
        break;
      case 'export':
        result = await ops.exportDoc(bridge, {
          doc: args.doc,
          path: args.out || args.path,
          format: args.format,
          scale: num(args.scale),
          width: num(args.width),
          height: num(args.height),
          quality: num(args.quality),
          transparent: boolArg(args.transparent, 'transparent') ?? false,
        });
        break;
      case 'open':
        result = await ops.openFile(bridge, { path: args._[0] || args.path });
        break;
      case 'save':
        result = await ops.saveDoc(bridge, { doc: args.doc, path: args.out || args.path });
        break;
      case 'jsx':
        result = await ops.runJsx(bridge, { file: args._[0] || args.file, code: args.code });
        break;
      case 'close':
        result = await ops.closeDocs(bridge, {
          doc: args.doc, all: boolArg(args.all, 'all') ?? false,
          save: boolArg(args.save, 'save'),
          saveOpt: args.saveOpt,
        });
        break;
      case 'quit':
        result = await ops.quit(bridge, { force: boolArg(args.force, 'force') ?? false });
        break;
      case 'select':
        result = await ops.selectItem(bridge, {
          doc: args.doc, name: args.name, names: listArg(args.names), index: num(args.index), typename: args.typename,
          deselect: boolArg(args.deselect, 'deselect') ?? false,
        });
        break;
      case 'modify':
        result = await ops.modifyItem(bridge, {
          doc: args.doc, name: args.name, index: num(args.index),
          newName: args.newName,
          visible: boolArg(args.visible, 'visible'),
          locked: boolArg(args.locked, 'locked'),
          fillColor: args.fillColor || args.fill, strokeColor: args.strokeColor || args.stroke, strokeWeight: num(args.strokeWeight),
          opacity: num(args.opacity), blendMode: args.blendMode,
          x: num(args.x), y: num(args.y), width: num(args.width), height: num(args.height),
          rotate: num(args.rotate), z: args.z, unit: args.unit,
        });
        break;
      case 'delete':
        result = await ops.deleteItem(bridge, { doc: args.doc, name: args.name, index: num(args.index) });
        break;
      case 'duplicate':
        result = await ops.duplicateItem(bridge, {
          doc: args.doc, name: args.name, index: num(args.index),
          dx: num(args.dx), dy: num(args.dy),
          newName: args.newName, unit: args.unit,
        });
        break;
      case 'transform':
        result = await ops.transformItem(bridge, {
          doc: args.doc, name: args.name, index: num(args.index),
          rotate: num(args.rotate), sx: num(args.sx), sy: num(args.sy), scale: num(args.scale),
          dx: num(args.dx), dy: num(args.dy), unit: args.unit,
        });
        break;
      case 'layers':
        result = await ops.layersInfo(bridge, {
          doc: args.doc, name: args.name, newName: args.newName,
          visible: boolArg(args.visible, 'visible'),
          locked: boolArg(args.locked, 'locked'),
          mode: args.mode,
        });
        break;
      case 'group':
        result = await ops.groupItems(bridge, {
          doc: args.doc, name: args.name, items: listArg(args.items), groupName: args.groupName,
        });
        break;
      case 'ungroup':
        result = await ops.ungroupItem(bridge, { doc: args.doc, name: args.name, index: num(args.index) });
        break;
      case 'effect':
        result = await ops.applyEffect(bridge, {
          doc: args.doc, name: args.name, index: num(args.index), type: args.type,
          color: args.color, dx: num(args.dx), dy: num(args.dy), unit: args.unit,
        });
        break;
      case 'pathfinder':
        result = await ops.pathfinder(bridge, {
          doc: args.doc,
          operation: args.operation || args._[0], mode: args.mode, items: listArg(args.items),
        });
        break;
      case 'gradient':
        result = await ops.applyGradient(bridge, {
          doc: args.doc,
          name: args.name, index: num(args.index),
          colors: listArg(args.colors || args.stops), type: args.type, angle: num(args.angle),
        });
        break;
      case 'mask':
        result = await ops.applyMask(bridge, {
          doc: args.doc,
          name: args.name, index: num(args.index),
          x: num(args.x), y: num(args.y), width: num(args.width), height: num(args.height), unit: args.unit,
        });
        break;
      case 'text-style':
      case 'text_style':
        result = await ops.applyTextStyle(bridge, {
          doc: args.doc, name: args.name, index: num(args.index),
          text: args.text, font: args.font, size: num(args.size),
          fillColor: args.fillColor || args.fill, strokeColor: args.strokeColor || args.stroke, strokeWeight: num(args.strokeWeight),
          leading: num(args.leading), tracking: num(args.tracking), kerning: num(args.kerning),
          unit: args.unit,
        });
        break;
      case 'voice':
        result = await voiceCommand(bridge, {
          audio: args.audio || args._[0],
          audioBase64: args.audioBase64,
          text: args.text,
          format: args.format,
          provider: args.provider,
          apiKey: args.apiKey,
          baseUrl: args.baseUrl,
          model: args.model,
          language: args.language,
          execute: boolArg(args.execute, 'execute'),
          out: args.out,
          doc: args.doc,
          width: num(args.width),
          height: num(args.height),
          scale: num(args.scale),
          transparent: boolArg(args.transparent, 'transparent'),
          timeoutMs: num(args.timeoutMs),
          asrTimeoutMs: num(args.asrTimeoutMs),
        });
        break;
      case 'help':
      case '--help':
      case '-h':
        process.stdout.write(USAGE);
        return;
      default:
        throw new Error(`unknown command "${cmd}"\n\n${USAGE}`);
    }
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  } catch (err) {
    process.stderr.write(`Error: ${err.message}\n`);
    process.exitCode = 1;
  } finally {
    bridge.close();
    setTimeout(() => process.exit(process.exitCode || 0), EXIT_DELAY_MS).unref();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
