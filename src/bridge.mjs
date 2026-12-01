import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WORKER = path.join(HERE, 'worker.ps1');

export function findPwsh() {
  const explicit = process.env.AI_BRIDGE_PWSH;
  if (explicit && (explicit.includes('\\') ? fs.existsSync(explicit) : true)) return explicit;
  const candidates = [
    'C:\\Program Files\\PowerShell\\7\\pwsh.exe',
    'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
  ];
  for (const c of candidates) if (fs.existsSync(c)) return c;
  return 'pwsh.exe';
}

/**
 * Persistent JSONL client for worker.ps1 (which owns the Illustrator COM object).
 */
export class Bridge {
  constructor(options = {}) {
    this.timeout = Number(process.env.AI_BRIDGE_TIMEOUT || options.timeout || 180000);
    this.debug = process.env.AI_BRIDGE_DEBUG === '1' || options.debug === true;
    this.ps = options.pwsh || findPwsh();
    this.proc = null;
    this.rl = null;
    this.seq = 0;
    this.pending = new Map();
    this.stderr = '';
    this._closeTimer = null;
  }

  log(...args) {
    if (this.debug) console.error('[bridge]', ...args);
  }

  start() {
    if (this._closeTimer) { clearTimeout(this._closeTimer); this._closeTimer = null; }
    if (this.proc) return;
    const args = [
      '-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-File', WORKER,
    ];
    if (process.env.AI_BRIDGE_LOG) args.push('-LogPath', process.env.AI_BRIDGE_LOG);
    this.log('spawn', this.ps, args.join(' '));
    this.proc = spawn(this.ps, args, {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env },
    });
    this.proc.stdout.setEncoding('utf8');
    this.proc.stderr.setEncoding('utf8');
    this.rl = readline.createInterface({ input: this.proc.stdout, crlfDelay: Infinity });
    this.rl.on('line', (line) => this.#onLine(line));
    this.proc.stderr.on('data', (chunk) => {
      this.stderr += chunk;
      if (this.stderr.length > 20000) this.stderr = this.stderr.slice(-20000);
      this.log('worker stderr:', chunk.trim());
    });
    this.proc.on('error', (err) => {
      this.#failAll(new Error(`cannot start PowerShell worker: ${err.message}`));
    });
    this.proc.on('exit', (code, signal) => {
      this.log('worker exit', code, signal);
      this.proc = null;
      if (this.rl) { try { this.rl.close(); } catch {} this.rl = null; }
      const detail = this.stderr.trim().split(/\r?\n/).slice(-5).join(' | ');
      this.#failAll(new Error(`PowerShell worker exited (code=${code}, signal=${signal})${detail ? ': ' + detail : ''}`));
    });
  }

  #onLine(line) {
    if (!line.trim()) return;
    let msg;
    try { msg = JSON.parse(line); }
    catch (err) { this.log('bad json from worker:', line); return; }
    const entry = this.pending.get(msg.id);
    if (!entry) { this.log('orphan worker message', msg); return; }
    this.pending.delete(msg.id);
    clearTimeout(entry.timer);
    if (msg.ok) entry.resolve(msg.result ?? {});
    else entry.reject(new Error(msg.error || 'worker error'));
  }

  #failAll(err) {
    for (const [, entry] of this.pending) {
      clearTimeout(entry.timer);
      entry.reject(err);
    }
    this.pending.clear();
  }

  kill() {
    if (this._closeTimer) { clearTimeout(this._closeTimer); this._closeTimer = null; }
    if (!this.proc) return;
    try { this.proc.kill(); } catch {}
    this.proc = null;
    if (this.rl) { try { this.rl.close(); } catch {} this.rl = null; }
  }

  request(cmd, params = {}, timeoutMs = this.timeout) {
    this.start();
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        this.kill();
        reject(new Error(`bridge timeout after ${timeoutMs}ms (cmd=${cmd}); worker was restarted`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      const payload = JSON.stringify({ id, cmd, params }) + '\n';
      try {
        this.proc.stdin.write(payload, 'utf8', (err) => {
          if (err) {
            this.pending.delete(id);
            clearTimeout(timer);
            reject(new Error(`cannot write to worker: ${err.message}`));
          }
        });
      } catch (err) {
        this.pending.delete(id);
        clearTimeout(timer);
        reject(new Error(`cannot write to worker: ${err.message}`));
      }
    });
  }

  async status() { return this.request('status', {}); }
  async ensure() { return this.request('ensure', {}, 300000); }

  async evalJsx(code, timeoutMs = this.timeout) {
    const res = await this.request('eval', { code }, timeoutMs);
    return String(res.value ?? 'null');
  }

  async quit(force = false) { return this.request('quit', { force: !!force }, 120000); }

  close() {
    if (!this.proc) return;
    try { this.proc.stdin.write(JSON.stringify({ id: 0, cmd: 'shutdown', params: {} }) + '\n'); } catch {}
    const proc = this.proc;
    this._closeTimer = setTimeout(() => {
      this._closeTimer = null;
      try { proc.kill(); } catch {}
    }, 500);
    this._closeTimer.unref?.();
  }
}
