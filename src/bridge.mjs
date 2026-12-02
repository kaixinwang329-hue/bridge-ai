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
    this.spawnWorker = options.spawnWorker || ((command, args, spawnOptions) => (
      spawn(command, args, spawnOptions)
    ));
    this.worker = null;
    this.seq = 0;
    this.workerSeq = 0;
    this.pending = new Map();
    this._closeTimer = null;
  }

  log(...args) {
    if (this.debug) console.error('[bridge]', ...args);
  }

  start() {
    if (this._closeTimer) { clearTimeout(this._closeTimer); this._closeTimer = null; }
    if (this.worker && !this.worker.closing) return;
    if (this.worker) this.#stopWorker(this.worker, new Error('PowerShell worker is closing'));

    const args = [
      '-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-File', WORKER,
    ];
    if (process.env.AI_BRIDGE_LOG) args.push('-LogPath', process.env.AI_BRIDGE_LOG);
    this.log('spawn', this.ps, args.join(' '));
    const worker = {
      id: ++this.workerSeq,
      proc: null,
      rl: null,
      stderr: '',
      exited: false,
      closing: false,
    };
    this.worker = worker;
    worker.proc = this.spawnWorker(this.ps, args, {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env },
    });
    worker.proc.stdout.setEncoding('utf8');
    worker.proc.stderr.setEncoding('utf8');
    worker.rl = readline.createInterface({ input: worker.proc.stdout, crlfDelay: Infinity });
    worker.rl.on('line', (line) => this.#onLine(worker, line));
    worker.proc.stderr.on('data', (chunk) => {
      worker.stderr += chunk;
      if (worker.stderr.length > 20000) worker.stderr = worker.stderr.slice(-20000);
      this.log('worker stderr:', chunk.trim());
    });
    worker.proc.on('error', (err) => {
      worker.exited = true;
      this.#detachWorker(worker);
      this.#failWorker(worker, new Error(`cannot start PowerShell worker: ${err.message}`));
    });
    worker.proc.on('exit', (code, signal) => {
      this.log(`worker ${worker.id} exit`, code, signal);
      worker.exited = true;
      this.#detachWorker(worker);
      const detail = worker.stderr.trim().split(/\r?\n/).slice(-5).join(' | ');
      this.#failWorker(
        worker,
        new Error(`PowerShell worker exited (code=${code}, signal=${signal})${detail ? ': ' + detail : ''}`),
      );
    });
  }

  #onLine(worker, line) {
    if (!line.trim()) return;
    let msg;
    try { msg = JSON.parse(line); }
    catch (err) { this.log('bad json from worker:', line); return; }
    const entry = this.pending.get(msg.id);
    if (!entry) { this.log('orphan worker message', msg); return; }
    if (entry.worker !== worker) {
      this.log(`ignored late message from worker ${worker.id} for worker ${entry.worker.id}`);
      return;
    }
    this.pending.delete(msg.id);
    clearTimeout(entry.timer);
    if (msg.ok) entry.resolve(msg.result ?? {});
    else entry.reject(new Error(msg.error || 'worker error'));
  }

  #detachWorker(worker) {
    if (worker.rl) {
      try { worker.rl.close(); } catch {}
      worker.rl = null;
    }
    if (this.worker === worker) this.worker = null;
  }

  #failWorker(worker, err) {
    for (const [id, entry] of this.pending) {
      if (entry.worker !== worker) continue;
      clearTimeout(entry.timer);
      entry.reject(err);
      this.pending.delete(id);
    }
  }

  #stopWorker(worker, err) {
    if (worker.exited) {
      this.#failWorker(worker, err);
      return;
    }
    worker.exited = true;
    this.#detachWorker(worker);
    try { worker.proc.kill(); } catch {}
    this.#failWorker(worker, err);
  }

  kill() {
    if (this._closeTimer) { clearTimeout(this._closeTimer); this._closeTimer = null; }
    if (!this.worker) return;
    this.#stopWorker(this.worker, new Error('PowerShell worker stopped'));
  }

  request(cmd, params = {}, timeoutMs = this.timeout) {
    this.start();
    const worker = this.worker;
    if (!worker || worker.exited || !worker.proc || !worker.proc.stdin) {
      return Promise.reject(new Error('PowerShell worker is not running'));
    }
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const entry = this.pending.get(id);
        if (!entry || entry.worker !== worker) return;
        this.pending.delete(id);
        clearTimeout(entry.timer);
        this.#stopWorker(worker, new Error(`bridge timeout after ${timeoutMs}ms (cmd=${cmd}); worker was restarted`));
        reject(new Error(`bridge timeout after ${timeoutMs}ms (cmd=${cmd}); worker was restarted`));
      }, timeoutMs);
      this.pending.set(id, { worker, resolve, reject, timer });
      const payload = JSON.stringify({ id, cmd, params }) + '\n';
      try {
        worker.proc.stdin.write(payload, 'utf8', (err) => {
          if (err) {
            const entry = this.pending.get(id);
            if (!entry || entry.worker !== worker) return;
            this.pending.delete(id);
            clearTimeout(entry.timer);
            this.#stopWorker(worker, new Error(`cannot write to worker: ${err.message}`));
            reject(new Error(`cannot write to worker: ${err.message}`));
          }
        });
      } catch (err) {
        const entry = this.pending.get(id);
        if (entry && entry.worker === worker) {
          this.pending.delete(id);
          clearTimeout(entry.timer);
        }
        this.#stopWorker(worker, new Error(`cannot write to worker: ${err.message}`));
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

  async quit(force = false) { return this.request('quit', { force: force === true }, 120000); }

  close() {
    const worker = this.worker;
    if (!worker || worker.exited) return;
    worker.closing = true;
    try { worker.proc.stdin.write(JSON.stringify({ id: 0, cmd: 'shutdown', params: {} }) + '\n'); } catch {}
    this._closeTimer = setTimeout(() => {
      this._closeTimer = null;
      try { worker.proc.kill(); } catch {}
    }, 500);
    this._closeTimer.unref?.();
  }
}
