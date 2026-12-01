import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { ROOT, resolvePath } from './ops.mjs';
import { findPwsh } from './bridge.mjs';

const WINDOWS_ASR = path.join(ROOT, 'src', 'asr-windows.ps1');

function commandExists(cmd) {
  if (!cmd) return false;
  const tool = process.platform === 'win32' ? 'where.exe' : 'which';
  const r = spawnSync(tool, [cmd], { encoding: 'utf8', windowsHide: true });
  return r.status === 0 && String(r.stdout || '').trim().length > 0;
}

function detectAudioExt(buf) {
  if (!buf || buf.length < 12) return 'wav';
  const ascii = (start, end) => buf.subarray(start, end).toString('latin1');
  if (ascii(0, 4) === 'RIFF') return 'wav';
  if (ascii(0, 3) === 'ID3') return 'mp3';
  if (ascii(0, 4) === 'OggS') return 'ogg';
  if (ascii(4, 8) === 'ftyp') return 'm4a';
  if (ascii(0, 4) === 'fLaC') return 'flac';
  if (buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) return 'webm';
  if (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0) return 'mp3';
  return 'wav';
}

function mimeFor(ext) {
  return {
    wav: 'audio/wav', mp3: 'audio/mpeg', m4a: 'audio/mp4', ogg: 'audio/ogg',
    webm: 'audio/webm', flac: 'audio/flac',
  }[ext] || 'application/octet-stream';
}

function parseJsonOutput(text) {
  const lines = String(text || '').trim().split(/\r?\n/).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    try {
      const o = JSON.parse(lines[i]);
      if (o && typeof o === 'object') return o;
    } catch { /* keep looking */ }
  }
  throw new Error(`ASR returned no JSON: ${String(text || '').slice(0, 500)}`);
}

function runWindowsAsr(file, language, timeoutMs) {
  const pwsh = findPwsh();
  const r = spawnSync(pwsh, [
    '-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
    '-File', WINDOWS_ASR, '-Path', file, '-Language', language,
  ], {
    encoding: 'utf8',
    timeout: timeoutMs,
    windowsHide: true,
    maxBuffer: 8 * 1024 * 1024,
  });
  if (r.error) throw r.error;
  const out = parseJsonOutput((r.stdout || '') + '\n' + (r.stderr || ''));
  if (out.ok !== true) throw new Error(out.error || 'Windows speech recognition failed');
  return out;
}

function findFfmpeg() {
  if (process.env.AI_BRIDGE_FFMPEG) return process.env.AI_BRIDGE_FFMPEG;
  if (commandExists('ffmpeg')) return 'ffmpeg';
  return null;
}

function convertToWav(file, tmpDir, timeoutMs) {
  const ffmpeg = findFfmpeg();
  if (!ffmpeg) return null;
  const out = path.join(tmpDir, 'converted.wav');
  const r = spawnSync(ffmpeg, ['-y', '-i', file, '-ar', '16000', '-ac', '1', '-c:a', 'pcm_s16le', out], {
    encoding: 'utf8', timeout: timeoutMs, windowsHide: true,
  });
  if (r.status !== 0 || !fs.existsSync(out)) {
    throw new Error(`ffmpeg conversion failed: ${String(r.stderr || '').slice(-800)}`);
  }
  return out;
}

async function runOpenAiAsr(file, options, ext) {
  const key = options.apiKey || process.env.AI_BRIDGE_ASR_API_KEY || process.env.OPENAI_API_KEY;
  if (!key) throw new Error('OpenAI-compatible ASR needs AI_BRIDGE_ASR_API_KEY or OPENAI_API_KEY');
  const base = (options.baseUrl || process.env.AI_BRIDGE_ASR_BASE_URL || 'https://api.openai.com/v1').replace(/\/+$/, '');
  const url = options.url || process.env.AI_BRIDGE_ASR_URL || `${base}/audio/transcriptions`;
  const model = options.model || process.env.AI_BRIDGE_ASR_MODEL || 'whisper-1';
  const buf = fs.readFileSync(file);
  const form = new FormData();
  form.append('file', new Blob([buf], { type: mimeFor(ext) }), path.basename(file));
  form.append('model', model);
  if (options.language) form.append('language', String(options.language).slice(0, 2));
  form.append('response_format', 'json');
  const res = await fetch(url, { method: 'POST', headers: { Authorization: `Bearer ${key}` }, body: form });
  const body = await res.text();
  if (!res.ok) throw new Error(`ASR API ${res.status}: ${body.slice(0, 800)}`);
  let data;
  try { data = JSON.parse(body); } catch { data = { text: body }; }
  if (!data.text) throw new Error(`ASR API returned no text: ${body.slice(0, 500)}`);
  return { ok: true, text: data.text, provider: 'openai', model };
}

function runWhisperCli(file, options, timeoutMs) {
  const cmd = options.whisperCmd || process.env.AI_BRIDGE_WHISPER_CMD || 'whisper';
  if (!commandExists(cmd)) throw new Error(`whisper CLI not found: ${cmd}`);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-whisper-'));
  try {
    const args = ['--model', options.model || process.env.AI_BRIDGE_WHISPER_MODEL || 'small',
      '--output_format', 'json', '--output_dir', tmp];
    if (options.language) args.push('--language', String(options.language).slice(0, 2));
    args.push(file);
    const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: timeoutMs, windowsHide: true, maxBuffer: 16 * 1024 * 1024 });
    if (r.error) throw r.error;
    if (r.status !== 0) throw new Error(`whisper failed: ${String(r.stderr || '').slice(-800)}`);
    const jsonFile = path.join(tmp, path.basename(file).replace(/\.[^.]+$/, '') + '.json');
    if (!fs.existsSync(jsonFile)) throw new Error('whisper produced no JSON output');
    const data = JSON.parse(fs.readFileSync(jsonFile, 'utf8'));
    return { ok: true, text: data.text || '', provider: 'whisper', model: options.model || 'small' };
  } finally {
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

/**
 * Transcribe an audio file. Returns { ok, text, provider, alternatives?, ... }.
 * Audio may be a local path, or base64 via options.audioBase64.
 */
export async function transcribe(options = {}) {
  const started = Date.now();
  let tmpDir = null;
  let file = null;
  try {
    if (options.audioBase64) {
      const buf = Buffer.from(String(options.audioBase64).replace(/^data:[^,]+,/, ''), 'base64');
      if (!buf.length) throw new Error('audioBase64 is empty');
      if (buf.length > 30 * 1024 * 1024) throw new Error('audioBase64 is too large (max 30 MB)');
      tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-voice-'));
      const ext = String(options.format || detectAudioExt(buf)).replace(/^\./, '').toLowerCase();
      file = path.join(tmpDir, `input.${ext}`);
      fs.writeFileSync(file, buf);
    } else {
      const input = options.audio || options.file || options.path;
      if (!input) throw new Error('voice requires an audio file path (or audioBase64)');
      file = resolvePath(input);
      if (!fs.existsSync(file)) throw new Error(`audio file not found: ${file}`);
    }

    const ext = path.extname(file).replace(/^\./, '').toLowerCase() || 'wav';
    let provider = String(options.provider || process.env.AI_BRIDGE_ASR_PROVIDER || 'auto').toLowerCase();
    const language = options.language || process.env.AI_BRIDGE_ASR_LANGUAGE || 'zh-CN';
    const timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : 120000;

    if (provider === 'auto') {
      const hasApi = !!(options.apiKey || process.env.AI_BRIDGE_ASR_API_KEY || process.env.OPENAI_API_KEY);
      if (ext === 'wav' && process.platform === 'win32') provider = 'windows';
      else if (hasApi) provider = 'openai';
      else if (commandExists(options.whisperCmd || process.env.AI_BRIDGE_WHISPER_CMD || 'whisper')) provider = 'whisper';
      else if (findFfmpeg() && process.platform === 'win32') provider = 'windows';
      else {
        throw new Error('No ASR backend. Provide a WAV file for the built-in Windows recognizer, or set AI_BRIDGE_ASR_API_KEY, or install ffmpeg/whisper.');
      }
    }

    let result;
    if (provider === 'windows') {
      if (process.platform !== 'win32') throw new Error('windows ASR provider requires Windows');
      let wavFile = file;
      if (ext !== 'wav') {
        tmpDir = tmpDir || fs.mkdtempSync(path.join(os.tmpdir(), 'ai-voice-'));
        wavFile = convertToWav(file, tmpDir, timeoutMs);
        if (!wavFile) throw new Error(`Windows ASR supports WAV only; install ffmpeg to convert .${ext}`);
      }
      result = runWindowsAsr(wavFile, language, timeoutMs);
    } else if (provider === 'openai') {
      result = await runOpenAiAsr(file, { ...options, language }, ext);
    } else if (provider === 'whisper') {
      result = runWhisperCli(file, { ...options, language }, timeoutMs);
    } else {
      throw new Error(`unknown ASR provider: ${provider} (use auto|windows|openai|whisper)`);
    }

    return {
      ...result,
      language,
      durationMs: Date.now() - started,
      audio: { name: path.basename(file), bytes: fs.statSync(file).size },
    };
  } finally {
    if (tmpDir) {
      try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
    }
  }
}
