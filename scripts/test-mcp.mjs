#!/usr/bin/env node
/**
 * Smoke-test the MCP server over stdio: initialize, list tools, draw a small
 * scene, export it inline, and quit. Run with:
 *   node scripts/test-mcp.mjs
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import readline from 'node:readline';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
const REQUIRED_TOOLS = [
  'ai_status', 'ai_new_document', 'ai_draw', 'ai_place_image',
  'ai_trace_image', 'ai_recolor', 'ai_crop', 'ai_export',
  'ai_open', 'ai_save', 'ai_run_jsx', 'ai_close', 'ai_quit',
  'ai_voice', 'ai_select', 'ai_modify', 'ai_delete',
  'ai_duplicate', 'ai_transform', 'ai_layers', 'ai_group',
  'ai_ungroup', 'ai_effect', 'ai_pathfinder', 'ai_gradient',
  'ai_mask', 'ai_text_style',
];
const child = spawn(process.execPath, [path.join(ROOT, 'src', 'mcp-server.mjs')], {
  cwd: ROOT,
  stdio: ['pipe', 'pipe', 'inherit'],
});

const rl = readline.createInterface({ input: child.stdout });
let seq = 0;
const pending = new Map();

rl.on('line', (line) => {
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  if (msg.id !== undefined && pending.has(msg.id)) {
    const { resolve, reject, timer } = pending.get(msg.id);
    clearTimeout(timer);
    pending.delete(msg.id);
    if (msg.error) reject(new Error(JSON.stringify(msg.error)));
    else resolve(msg.result);
  }
});

function rpc(method, params, timeoutMs = 240000) {
  const id = ++seq;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timeout: ${method}`)), timeoutMs);
    pending.set(id, { resolve, reject, timer });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
}

function tool(name, args, timeoutMs) {
  return rpc('tools/call', { name, arguments: args }, timeoutMs);
}

function textOf(result) {
  const item = (result.content || []).find((c) => c.type === 'text');
  return item ? JSON.parse(item.text) : null;
}

try {
  const init = await rpc('initialize', {
    protocolVersion: '2024-11-05',
    capabilities: {},
    clientInfo: { name: 'bridge-ai-smoke', version: '1.0.0' },
  });
  console.log('initialize:', JSON.stringify(init));
  if (!init || !init.serverInfo || init.serverInfo.version !== VERSION) {
    throw new Error(`unexpected serverInfo.version: ${init && init.serverInfo && init.serverInfo.version} (expected ${VERSION})`);
  }

  const list = await rpc('tools/list', {});
  if (!list || !Array.isArray(list.tools)) {
    throw new Error('tools/list did not return a tools array');
  }
  const names = list.tools.map((t) => t && t.name);
  console.log('tools:', names.join(', '));
  if (names.some((name) => typeof name !== 'string' || !name.trim())) {
    throw new Error('every tool must have a non-empty name');
  }
  if (new Set(names).size !== names.length) {
    throw new Error(`tool names must be unique; got ${names.join(', ')}`);
  }
  if (names.some((name) => !name.startsWith('ai_'))) {
    throw new Error(`every tool name must start with ai_; got ${names.join(', ')}`);
  }
  const missing = REQUIRED_TOOLS.filter((name) => !names.includes(name));
  if (missing.length) {
    throw new Error(`missing required tools: ${missing.join(', ')}`);
  }

  const status = textOf(await tool('ai_status', {}));
  console.log('status:', JSON.stringify(status));

  const draw = textOf(await tool('ai_draw', {
    scene: {
      canvas: { width: 640, height: 360, unit: 'px', background: '#0b1f33' },
      elements: [
        { type: 'ellipse', x: 40, y: 40, width: 180, height: 180, fill: '#ff4d6d' },
        { type: 'text', text: 'Codex → AI', x: 260, y: 80, size: 54, font: 'MicrosoftYaHei-Bold', color: '#ffffff' },
        { type: 'star', cx: 480, cy: 220, points: 5, outer: 70, inner: 28, rotation: 0, fill: '#ffd166' },
      ],
    },
    out: 'output/mcp-smoke.png',
    inline: true,
  }));
  console.log('draw ok:', draw.ok, 'file:', draw.export && draw.export.file, 'elements:', draw.elements);
  if (draw.ok !== true) {
    throw new Error(`ai_draw failed: ${JSON.stringify(draw)}`);
  }

  const docName = draw.document && draw.document.name;
  if (docName) {
    const closed = textOf(await tool('ai_close', { doc: docName, save: false }));
    console.log('close:', JSON.stringify(closed));
  }

  // Never force-quit: if Illustrator was already running for the user, this
  // just detaches and leaves their documents untouched.
  const quit = await tool('ai_quit', {});
  console.log('quit:', JSON.stringify(quit));
  child.stdin.end();
  setTimeout(() => process.exit(0), 1500);
} catch (err) {
  console.error('TEST FAILED:', err.message);
  child.kill();
  process.exit(1);
}
