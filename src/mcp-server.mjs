#!/usr/bin/env node
/**
 * bridge-ai - MCP stdio server for Adobe Illustrator 2022.
 *
 * Codex talks JSON-RPC over stdin/stdout; this process talks newline JSON to
 * worker.ps1, which owns the Illustrator COM automation object.
 */
import fs from 'node:fs';
import readline from 'node:readline';
import { Bridge } from './bridge.mjs';
import {
  ROOT, getStatus, newDocument, draw, placeImage, traceImage, recolor,
  crop, exportDoc, saveDoc, openFile, closeDocs, quit, runJsx,
  selectItem, modifyItem, deleteItem, duplicateItem, transformItem,
  layersInfo, groupItems, ungroupItem, applyEffect, pathfinder,
  applyGradient, applyMask, applyTextStyle,
} from './ops.mjs';
import { voiceCommand } from './voice.mjs';

const VERSION = '0.3.2';
const bridge = new Bridge();

const sceneSchema = {
  type: 'object',
  description: 'Drawing scene. canvas {width,height,unit,background} only when creating a new document; omit canvas to append to an existing doc (pass doc). elements[] top-left origin (y down). Element types: rect, ellipse, line, path, polygon, star, text, image.',
  properties: {
    canvas: {
      type: 'object',
      properties: {
        width: { type: 'number' }, height: { type: 'number' },
        unit: { type: 'string', enum: ['px', 'pt', 'mm', 'cm', 'in'] },
        colorSpace: { type: 'string', enum: ['rgb', 'cmyk'] },
        background: { description: '#rrggbb, [r,g,b], or null for transparent' },
      },
      required: ['width', 'height'],
    },
    elements: { type: 'array', items: { type: 'object' } },
  },
  required: ['elements'],
};

const tools = [
  {
    name: 'ai_status',
    description: 'Check whether Adobe Illustrator 2022 is reachable and list open documents. Does not launch Illustrator.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'ai_new_document',
    description: 'Create a new RGB or CMYK Illustrator document. Units: px|pt|mm|cm|in. Optional solid background.',
    inputSchema: {
      type: 'object',
      properties: {
        width: { type: 'number', description: 'Document width, default 800' },
        height: { type: 'number', description: 'Document height, default 600' },
        unit: { type: 'string', enum: ['px', 'pt', 'mm', 'cm', 'in'] },
        colorSpace: { type: 'string', enum: ['rgb', 'cmyk'] },
        background: { description: 'Background color, e.g. #ffffff; omit for none' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'ai_draw',
    description: 'Create an Illustrator document and draw a vector scene (shapes, gradients, paths, stars, Chinese text, images). Coordinates are top-left origin with y growing downward. Best tool for posters, logos, illustrations, social images, diagrams. Can export a PNG/JPEG/SVG/PDF in the same call via out/export.',
    inputSchema: {
      type: 'object',
      properties: {
        scene: sceneSchema,
        doc: { type: 'string', description: 'Existing document name; omit to create a new document from scene.canvas' },
        out: { type: 'string', description: 'Auto-export path (.png/.jpg/.svg/.pdf/.ai)' },
        export: {
          type: 'object',
          properties: {
            path: { type: 'string' },
            format: { type: 'string', enum: ['png', 'jpeg', 'svg', 'pdf', 'ai'] },
            scale: { type: 'number', description: 'Export scale, 2 = 2x' },
            width: { type: 'number', description: 'Target pixel width (alternative to scale)' },
            transparent: { type: 'boolean' },
          },
        },
        scale: { type: 'number' },
        transparent: { type: 'boolean' },
        inline: { type: 'boolean', description: 'Return the exported PNG/JPEG as inline image content' },
      },
      required: ['scene'],
      additionalProperties: false,
    },
  },
  {
    name: 'ai_place_image',
    description: 'Place a raster image (PNG/JPG) into an Illustrator document and embed it. fit: stretch (default) | contain | cover. Use ai_trace_image to vectorize it instead.',
    inputSchema: {
      type: 'object',
      properties: {
        image: { type: 'string', description: 'Absolute or cwd-relative image path' },
        doc: { type: 'string' },
        x: { type: 'number', default: 0 },
        y: { type: 'number', default: 0 },
        width: { type: 'number' },
        height: { type: 'number' },
        fit: { type: 'string', enum: ['stretch', 'contain', 'cover'] },
        opacity: { type: 'number', description: '0-100' },
        blendMode: { type: 'string' },
        rotate: { type: 'number' },
        embed: { type: 'boolean', default: true },
        unit: { type: 'string', enum: ['px', 'pt', 'mm', 'cm', 'in'] },
        inline: { type: 'boolean', description: 'Return the exported PNG/JPEG as inline image content when out/export is set' },
      },
      required: ['image'],
      additionalProperties: false,
    },
  },
  {
    name: 'ai_trace_image',
    description: 'Vectorize a raster image with Illustrator Image Trace, expand to editable paths, and optionally recolor with a flat palette. Presets include 高色, 低色, 黑白, 灰度, 轮廓, 3 色, 6 色, 16 色, 剪影, 线稿图, 技术绘图. Great for converting a photo/logo into vector art with a custom color scheme.',
    inputSchema: {
      type: 'object',
      properties: {
        image: { type: 'string' },
        doc: { type: 'string' },
        x: { type: 'number', default: 0 },
        y: { type: 'number', default: 0 },
        width: { type: 'number' },
        height: { type: 'number' },
        unit: { type: 'string', enum: ['px', 'pt', 'mm', 'cm', 'in'] },
        preset: { type: 'string', description: 'Image Trace preset name, e.g. 高色' },
        colors: { type: 'number', description: 'Approximate color count; chooses a preset when preset is omitted' },
        palette: { type: 'array', items: { type: 'string' }, description: 'Optional recolor palette, e.g. ["#0b1f33","#f2e9dc","#e4572e"]' },
        preserve: { type: 'array', items: { type: 'string' }, description: 'Original colors to keep unchanged during palette recolor' },
        preserveTolerance: { type: 'number', description: 'RGB distance tolerance for preserve, default 12' },
        threshold: { type: 'number' },
        pathFidelity: { type: 'number' },
        cornerFidelity: { type: 'number' },
        noiseFidelity: { type: 'number' },
        ignoreWhite: { type: 'boolean' },
        expand: { type: 'boolean', default: true },
        export: {
          type: 'object',
          properties: {
            path: { type: 'string' },
            format: { type: 'string' },
            scale: { type: 'number' },
            transparent: { type: 'boolean' },
          },
        },
        out: { type: 'string' },
        inline: { type: 'boolean' },
      },
      required: ['image'],
      additionalProperties: false,
    },
  },
  {
    name: 'ai_recolor',
    description: 'Recolor vector artwork in a document (all artwork, or one named group/path) using a flat palette. mode nearest maps each existing color to the closest palette color; index ranks brightness.',
    inputSchema: {
      type: 'object',
      properties: {
        doc: { type: 'string' },
        target: { type: 'string', description: 'Optional item name; omit for whole document' },
        palette: { type: 'array', items: { type: 'string' } },
        preserve: { type: 'array', items: { type: 'string' }, description: 'Original colors to leave unchanged, e.g. ["#f2efe6"] to keep a background' },
        preserveTolerance: { type: 'number', description: 'RGB distance tolerance for preserve, default 12' },
        mode: { type: 'string', enum: ['nearest', 'index'] },
        stroke: { type: 'boolean', description: 'Also recolor strokes' },
      },
      required: ['palette'],
      additionalProperties: false,
    },
  },
  {
    name: 'ai_crop',
    description: 'Crop a document by resizing artboard 1 to a rectangle (top-left coordinates). to:"content" crops tightly around all artwork.',
    inputSchema: {
      type: 'object',
      properties: {
        doc: { type: 'string' },
        x: { type: 'number' }, y: { type: 'number' },
        width: { type: 'number' }, height: { type: 'number' },
        unit: { type: 'string', enum: ['px', 'pt', 'mm', 'cm', 'in'] },
        to: { type: 'string', enum: ['content'] },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'ai_export',
    description: 'Export the current document as PNG (PNG-24), JPEG, SVG, PDF, or AI. Use scale 2-3 for crisp screenshots, or width to target exact pixels. artBoardClipping is on for PNG/JPEG/SVG so crop/artboard is honored.',
    inputSchema: {
      type: 'object',
      properties: {
        doc: { type: 'string' },
        path: { type: 'string' },
        format: { type: 'string', enum: ['png', 'jpeg', 'svg', 'pdf', 'ai'] },
        scale: { type: 'number' },
        width: { type: 'number' },
        height: { type: 'number' },
        quality: { type: 'number', description: 'JPEG quality 0-100' },
        transparent: { type: 'boolean' },
        inline: { type: 'boolean', description: 'Return PNG/JPEG as inline image content' },
      },
      required: ['path'],
      additionalProperties: false,
    },
  },
  {
    name: 'ai_open',
    description: 'Open an existing image, AI, PDF, or SVG file in Illustrator and return its document info.',
    inputSchema: {
      type: 'object',
      properties: { path: { type: 'string' } },
      required: ['path'],
      additionalProperties: false,
    },
  },
  {
    name: 'ai_save',
    description: 'Save the current document as .ai or .pdf (native Illustrator file).',
    inputSchema: {
      type: 'object',
      properties: { doc: { type: 'string' }, path: { type: 'string' } },
      required: ['path'],
      additionalProperties: false,
    },
  },
  {
    name: 'ai_run_jsx',
    description: 'Escape hatch: run raw ExtendScript (ES3) inside Illustrator and return the last expression. Use only when the high-level tools cannot express the operation.',
    inputSchema: {
      type: 'object',
      properties: {
        code: { type: 'string' },
        file: { type: 'string', description: 'Read JSX from a file instead of code' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'ai_close',
    description: 'Close one document by name (doc) or all documents (all). save=true saves before closing; saveOpt=save|dontSave controls whether to save (default: do not save).',
    inputSchema: {
      type: 'object',
      properties: {
        doc: { type: 'string' },
        all: { type: 'boolean' },
        save: { type: 'boolean', description: 'Save before closing' },
        saveOpt: { type: 'string', enum: ['save', 'dontSave'], description: 'Explicit save behavior; overrides save when set' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'ai_quit',
    description: 'Quit Illustrator if this bridge launched it; otherwise detach and leave a user-opened Illustrator running. force=true quits regardless (closes all documents).',
    inputSchema: {
      type: 'object',
      properties: { force: { type: 'boolean' } },
      additionalProperties: false,
    },
  },
  {
    name: 'ai_select',
    description: 'Select one artwork item by name/index, or by typename across the whole document. deselect=true clears the current selection.',
    inputSchema: {
      type: 'object',
      properties: {
        doc: { type: 'string' },
        name: { type: 'string' },
        names: { type: 'array', items: { type: 'string' }, description: 'Select multiple items by name' },
        index: { type: 'number' },
        typename: { type: 'string', description: 'e.g. PathItem, TextFrame, GroupItem' },
        deselect: { type: 'boolean' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'ai_modify',
    description: 'Modify an existing item: rename, visibility, lock, fill/stroke colors, stroke weight, opacity, blend mode, position/size, rotation, stacking order.',
    inputSchema: {
      type: 'object',
      properties: {
        doc: { type: 'string' },
        name: { type: 'string' },
        index: { type: 'number' },
        newName: { type: 'string' },
        visible: { type: 'boolean' },
        locked: { type: 'boolean' },
        fillColor: { description: '#rrggbb, [r,g,b], or null to clear fill' },
        strokeColor: { description: '#rrggbb or [r,g,b]' },
        strokeWeight: { type: 'number' },
        opacity: { type: 'number', minimum: 0, maximum: 100 },
        blendMode: { type: 'string' },
        x: { type: 'number' }, y: { type: 'number' },
        width: { type: 'number' }, height: { type: 'number' },
        rotate: { type: 'number' },
        z: { type: 'string', description: 'front | back | forward | backward' },
        unit: { type: 'string', enum: ['px', 'pt', 'mm', 'cm', 'in'] },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'ai_delete',
    description: 'Delete an existing artwork item by name or index.',
    inputSchema: {
      type: 'object',
      properties: {
        doc: { type: 'string' },
        name: { type: 'string' }, index: { type: 'number' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'ai_duplicate',
    description: 'Duplicate an existing artwork item with optional offset and new name.',
    inputSchema: {
      type: 'object',
      properties: {
        doc: { type: 'string' },
        name: { type: 'string' }, index: { type: 'number' },
        dx: { type: 'number' }, dy: { type: 'number' },
        newName: { type: 'string' },
        unit: { type: 'string', enum: ['px', 'pt', 'mm', 'cm', 'in'] },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'ai_transform',
    description: 'Transform an existing item: rotate, scale (sx/sy or uniform scale), and/or move (dx/dy).',
    inputSchema: {
      type: 'object',
      properties: {
        doc: { type: 'string' },
        name: { type: 'string' }, index: { type: 'number' },
        rotate: { type: 'number' },
        sx: { type: 'number' }, sy: { type: 'number' },
        scale: { type: 'number' },
        dx: { type: 'number' }, dy: { type: 'number' },
        unit: { type: 'string', enum: ['px', 'pt', 'mm', 'cm', 'in'] },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'ai_layers',
    description: 'List document layers, or set visible/locked/name on one layer by name.',
    inputSchema: {
      type: 'object',
      properties: {
        doc: { type: 'string' },
        name: { type: 'string' },
        newName: { type: 'string' },
        visible: { type: 'boolean' },
        locked: { type: 'boolean' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'ai_group',
    description: 'Group existing items by a names array, or group one item named by "name".',
    inputSchema: {
      type: 'object',
      properties: {
        doc: { type: 'string' },
        name: { type: 'string' },
        items: { type: 'array', items: { type: 'string' }, description: 'Item names to group' },
        groupName: { type: 'string' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'ai_ungroup',
    description: 'Ungroup a GroupItem by name or index.',
    inputSchema: {
      type: 'object',
      properties: {
        doc: { type: 'string' },
        name: { type: 'string' }, index: { type: 'number' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'ai_effect',
    description: 'Apply an effect to an existing item: simulated drop shadow (color/dx/dy) or outline stroke.',
    inputSchema: {
      type: 'object',
      properties: {
        doc: { type: 'string' },
        name: { type: 'string' }, index: { type: 'number' },
        type: { type: 'string', description: 'shadow | dropshadow | outline | outlinestroke' },
        effect: { type: 'string', description: 'alias of type' },
        color: { description: '#rrggbb or [r,g,b]' },
        dx: { type: 'number' }, dy: { type: 'number' },
        unit: { type: 'string', enum: ['px', 'pt', 'mm', 'cm', 'in'] },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'ai_pathfinder',
    description: 'Pathfinder on selected items (or an items names array): unite/minus/intersect/exclude/divide/outline. Applies a live effect, expands it, and leaves editable paths.',
    inputSchema: {
      type: 'object',
      properties: {
        doc: { type: 'string' },
        operation: { type: 'string', enum: ['unite', 'add', 'minus', 'minusFront', 'minusfront', 'subtract', 'intersect', 'exclude', 'divide', 'outline'] },
        mode: { type: 'string', enum: ['add', 'subtract', 'intersect', 'overlap'] },
        items: { type: 'array', items: { type: 'string' }, description: 'Item names, first is base; or use current selection when omitted' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'ai_gradient',
    description: 'Apply a gradient fill to an existing item. Pass colors array and optional type/angle, or a gradient spec {type,colorStops}.',
    inputSchema: {
      type: 'object',
      properties: {
        doc: { type: 'string' },
        name: { type: 'string' }, index: { type: 'number' },
        gradient: { type: 'object', description: '{type: linear|radial, colorStops: [{offset, color}], angle}' },
        colors: { type: 'array', items: { description: '#rrggbb or [r,g,b]' } },
        type: { type: 'string', enum: ['linear', 'radial'] },
        angle: { type: 'number' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'ai_mask',
    description: 'Clip-mask an existing item with a generated rectangle (x/y/width/height).',
    inputSchema: {
      type: 'object',
      properties: {
        doc: { type: 'string' },
        name: { type: 'string' }, index: { type: 'number' },
        x: { type: 'number' }, y: { type: 'number' },
        width: { type: 'number' }, height: { type: 'number' },
        unit: { type: 'string', enum: ['px', 'pt', 'mm', 'cm', 'in'] },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'ai_text_style',
    description: 'Restyle an existing text frame: font, size, fill/stroke colors, stroke weight, leading, tracking, kerning.',
    inputSchema: {
      type: 'object',
      properties: {
        doc: { type: 'string' },
        name: { type: 'string' }, index: { type: 'number' },
        text: { type: 'string', description: 'Replace the text content' },
        font: { type: 'string' }, size: { type: 'number' },
        fillColor: { description: '#rrggbb or [r,g,b]' },
        strokeColor: { description: '#rrggbb or [r,g,b]' },
        strokeWeight: { type: 'number' },
        leading: { type: 'number' }, tracking: { type: 'number' }, kerning: { type: 'number' },
        unit: { type: 'string', enum: ['px', 'pt', 'mm', 'cm', 'in'] },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'ai_voice',
    description: 'Voice-driven drawing/editing: transcribe a Chinese/English voice command from an audio file (or pass text directly), parse it, and execute it in Illustrator. Understands commands like 画一个红色圆形, 把背景改成蓝色, 把标题字号改成72, 放大20%, 向右移动100, 导出一张图片. Use text to bypass speech recognition.',
    inputSchema: {
      type: 'object',
      properties: {
        audio: { type: 'string', description: 'Audio file path (WAV works with the built-in Windows recognizer; mp3/m4a need ffmpeg or an API)' },
        audioBase64: { type: 'string', description: 'Inline base64-encoded audio (with format)' },
        format: { type: 'string', description: 'Audio container when using audioBase64: wav|mp3|m4a|ogg|webm|flac' },
        text: { type: 'string', description: 'Skip speech recognition: parse and execute this command text directly' },
        language: { type: 'string', description: 'Speech language, default zh-CN' },
        provider: { type: 'string', enum: ['auto', 'windows', 'openai', 'whisper'], description: 'ASR backend, default auto' },
        apiKey: { type: 'string', description: 'OpenAI-compatible ASR API key (or set AI_BRIDGE_ASR_API_KEY)' },
        baseUrl: { type: 'string', description: 'OpenAI-compatible API base URL, default https://api.openai.com/v1' },
        model: { type: 'string', description: 'ASR model, default whisper-1' },
        execute: { type: 'boolean', description: 'Execute the parsed command (default true). Set false to only transcribe + parse.' },
        doc: { type: 'string', description: 'Target document name for edit commands' },
        out: { type: 'string', description: 'Export output path for draw/export commands' },
        width: { type: 'number' }, height: { type: 'number' },
        scale: { type: 'number', description: 'Export scale when the command says 导出' },
        transparent: { type: 'boolean', description: 'Transparent background for draw/export commands' },
        asrTimeoutMs: { type: 'number' },
      },
      additionalProperties: false,
    },
  },
];

function send(obj) {
  try {
    process.stdout.write(JSON.stringify(obj) + '\n');
  } catch (e) {
    // stdout closed
  }
}

function reply(id, result) { send({ jsonrpc: '2.0', id, result }); }
function fail(id, code, message) { send({ jsonrpc: '2.0', id, error: { code, message } }); }

async function callTool(name, args = {}) {
  switch (name) {
    case 'ai_status': return getStatus(bridge);
    case 'ai_new_document': return newDocument(bridge, args);
    case 'ai_draw': return draw(bridge, args);
    case 'ai_place_image': return placeImage(bridge, args);
    case 'ai_trace_image': return traceImage(bridge, args);
    case 'ai_recolor': return recolor(bridge, args);
    case 'ai_crop': return crop(bridge, args);
    case 'ai_export': return exportDoc(bridge, args);
    case 'ai_open': return openFile(bridge, args);
    case 'ai_save': return saveDoc(bridge, args);
    case 'ai_run_jsx': return runJsx(bridge, args);
    case 'ai_close': return closeDocs(bridge, args);
    case 'ai_quit': return quit(bridge, args);
    case 'ai_select': return selectItem(bridge, args);
    case 'ai_modify': return modifyItem(bridge, args);
    case 'ai_delete': return deleteItem(bridge, args);
    case 'ai_duplicate': return duplicateItem(bridge, args);
    case 'ai_transform': return transformItem(bridge, args);
    case 'ai_layers': return layersInfo(bridge, args);
    case 'ai_group': return groupItems(bridge, args);
    case 'ai_ungroup': return ungroupItem(bridge, args);
    case 'ai_effect': return applyEffect(bridge, args);
    case 'ai_pathfinder': return pathfinder(bridge, args);
    case 'ai_gradient': return applyGradient(bridge, args);
    case 'ai_mask': return applyMask(bridge, args);
    case 'ai_text_style': return applyTextStyle(bridge, args);
    case 'ai_voice': return voiceCommand(bridge, args);
    default: throw new Error(`unknown tool: ${name}`);
  }
}

function imageContentFor(result, args) {
  if (!args.inline || !result) return null;
  const file = result.file || (result.export && result.export.file);
  if (!file) return null;
  if (!/\.(png|jpe?g)$/i.test(file)) return null;
  try {
    const data = fs.readFileSync(file);
    const mimeType = /\.png$/i.test(file) ? 'image/png' : 'image/jpeg';
    return { type: 'image', data: data.toString('base64'), mimeType };
  } catch {
    return null;
  }
}

async function handleToolCall(id, params) {
  const name = params?.name;
  const args = params?.arguments || {};
  try {
    const result = await callTool(name, args);
    const content = [{ type: 'text', text: JSON.stringify(result, null, 2) }];
    const img = imageContentFor(result, args);
    if (img) content.push(img);
    reply(id, { content, isError: false });
  } catch (err) {
    reply(id, {
      content: [{ type: 'text', text: `Error: ${err.message}` }],
      isError: true,
    });
  }
}

/** Serialize tool calls so one COM/JSX operation runs at a time. */
let queue = Promise.resolve();
function enqueue(fn) {
  const p = queue.then(fn, fn);
  queue = p.catch(() => {});
  return p;
}

async function handleMessage(msg) {
  const { id, method, params } = msg;
  const isNotification = id === undefined || id === null;

  if (method === 'initialize') {
    reply(id, {
      protocolVersion: params?.protocolVersion || '2024-11-05',
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: 'bridge-ai', version: VERSION },
      instructions: 'Adobe Illustrator 2022 automation. Use ai_draw for new artwork, ai_place_image/ai_trace_image for image editing, ai_export to produce a PNG. Use ai_open then ai_layers/ai_select/ai_modify/ai_transform/ai_gradient/ai_mask/ai_text_style/ai_pathfinder/ai_effect to edit existing artwork. To append to an existing document pass {doc, scene:{elements}} with no canvas. ai_voice transcribes a spoken Chinese command (or takes text) and draws/edits automatically; for precise edits prefer ai_select + ai_modify. Coordinates are top-left, y-down. Do not open Illustrator manually.',
    });
    return;
  }
  if (method === 'notifications/initialized' || method === 'initialized') return;
  if (method === 'ping') { if (!isNotification) reply(id, {}); return; }

  if (method === 'tools/list') {
    reply(id, { tools });
    return;
  }

  if (method === 'tools/call') {
    if (isNotification) return;
    await enqueue(() => handleToolCall(id, params));
    return;
  }

  if (method === 'resources/list') { reply(id, { resources: [] }); return; }
  if (method === 'prompts/list') { reply(id, { prompts: [] }); return; }

  if (!isNotification) fail(id, -32601, `Method not found: ${method}`);
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  if (!line.trim()) return;
  let msg;
  try { msg = JSON.parse(line); }
  catch {
    fail(null, -32700, 'Parse error');
    return;
  }
  if (Array.isArray(msg)) {
    msg.forEach((m) => handleMessage(m).catch((e) => {
      if (m && m.id !== undefined) fail(m.id, -32603, e.message);
    }));
    return;
  }
  handleMessage(msg).catch((err) => {
    if (msg && msg.id !== undefined && msg.id !== null) fail(msg.id, -32603, err.message);
    else console.error('[mcp] error:', err.message);
  });
});

rl.on('close', () => {
  bridge.close();
  setTimeout(() => process.exit(0), 400);
});

process.on('SIGINT', () => { bridge.kill(); process.exit(0); });
process.on('SIGTERM', () => { bridge.kill(); process.exit(0); });
process.on('uncaughtException', (err) => {
  console.error('[mcp] uncaught:', err.stack || err.message);
});
process.on('unhandledRejection', (err) => {
  console.error('[mcp] unhandled rejection:', err?.message || err);
});

console.error(`[bridge-ai] MCP server v${VERSION} ready; root=${ROOT}`);
