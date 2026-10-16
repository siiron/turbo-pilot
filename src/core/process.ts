// Pure Node process helpers (no vscode import).
import { ChildProcess, spawn } from 'node:child_process';

export interface SpawnOptions {
  cwd: string;
  env?: NodeJS.ProcessEnv;
  onStdout?: (chunk: string) => void;
  onStderr?: (chunk: string) => void;
  /** Abort signal to kill the process. */
  signal?: AbortSignal;
  timeoutMs?: number;
  /** Text written to stdin (then stdin is closed). */
  input?: string;
  /**
   * Max characters kept per stream in the result. When exceeded only the tail is kept;
   * streaming callbacks still receive everything. Default: unlimited.
   */
  maxBuffer?: number;
}

export interface SpawnResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

const isWindows = process.platform === 'win32';

/** Quote one argument for the platform shell (cmd.exe on Windows, sh elsewhere). */
export function quoteArg(arg: string): string {
  if (arg === '') return '""';
  if (/^[\w@%+=:,./#^\-*!~]+$/.test(arg)) return arg;
  if (isWindows) return `"${arg.replace(/"/g, '\\"')}"`;
  return `'${arg.replace(/'/g, `'\\''`)}'`;
}

export function toCommandLine(command: string, args: string[]): string {
  return [quoteArg(command), ...args.map(quoteArg)].join(' ');
}

const live = new Set<ChildProcess>();

/** Kill a spawned shell and everything it started (escalates to SIGKILL on POSIX). */
function killTree(child: ChildProcess): void {
  if (child.exitCode !== null || child.signalCode !== null || !child.pid) return;
  if (isWindows) {
    spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }).on('error', () => undefined);
    return;
  }
  const signal = (sig: NodeJS.Signals) => {
    try {
      // Negative pid = the whole process group (the child is spawned detached).
      process.kill(-child.pid!, sig);
    } catch {
      child.kill(sig);
    }
  };
  signal('SIGTERM');
  setTimeout(() => {
    if (child.exitCode === null && child.signalCode === null) signal('SIGKILL');
  }, 3_000).unref();
}

/** Kill every child process that is still running (extension deactivate / MCP server shutdown). */
export function killAllProcesses(): void {
  for (const child of live) killTree(child);
  live.clear();
}

/**
 * Run a command and capture output. Uses a shell so `.cmd` shims (npx, pnpm, turbo) work on
 * Windows; arguments are quoted with {@link quoteArg}.
 */
export function spawnProcess(command: string, args: string[], opts: SpawnOptions): Promise<SpawnResult> {
  return new Promise((resolve) => {
    const child = spawn(toCommandLine(command, args), {
      cwd: opts.cwd,
      env: { ...process.env, FORCE_COLOR: '0', NO_COLOR: '1', TURBO_NO_UPDATE_NOTIFIER: '1', ...opts.env },
      shell: true,
      windowsHide: true,
      // Own process group on POSIX, so a kill reaches turbo/npx and not just the `sh` wrapper.
      detached: !isWindows,
    });
    live.add(child);
    const max = opts.maxBuffer;
    // Trim lazily (at 2x) so appending stays amortized O(n).
    const cap = (buf: string) => (max && buf.length > max * 2 ? buf.slice(-max) : buf);
    let stdout = '';
    let stderr = '';
    let timer: NodeJS.Timeout | undefined;
    let settled = false;
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (d: string) => {
      stdout = cap(stdout + d);
      opts.onStdout?.(d);
    });
    child.stderr.on('data', (d: string) => {
      stderr = cap(stderr + d);
      opts.onStderr?.(d);
    });
    const kill = () => killTree(child);
    const finish = (code: number | null) => {
      if (settled) return;
      settled = true;
      live.delete(child);
      if (timer) clearTimeout(timer);
      opts.signal?.removeEventListener('abort', kill);
      resolve({ code, stdout: max ? stdout.slice(-max) : stdout, stderr: max ? stderr.slice(-max) : stderr });
    };
    if (opts.signal?.aborted) kill();
    else opts.signal?.addEventListener('abort', kill, { once: true });
    if (opts.timeoutMs) timer = setTimeout(kill, opts.timeoutMs);
    if (opts.input !== undefined) {
      child.stdin.write(opts.input);
    }
    child.stdin.end();
    child.on('error', (err) => {
      stderr += String(err);
      // Spawn failure: no 'close' is guaranteed.
      if (child.pid === undefined) finish(null);
    });
    child.on('close', (code) => finish(code));
  });
}

/** Strip ANSI escape codes. */
export function stripAnsi(s: string): string {
  // eslint-disable-next-line no-control-regex
  return s.replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '').replace(/\u001b\][^\u0007]*\u0007/g, '');
}

/** Extract the first top-level JSON value (object or array) from mixed CLI output. */
export function extractJson<T = any>(text: string): T {
  const clean = stripAnsi(text);
  const start = clean.search(/^[[{]/m);
  if (start < 0) throw new Error('No JSON found in output:\n' + clean.slice(0, 500));
  const open = clean[start];
  const close = open === '{' ? '}' : ']';
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = start; i < clean.length; i++) {
    const c = clean[i];
    if (inStr) {
      if (esc) esc = false;
      else if (c === '\\') esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') inStr = true;
    else if (c === open) depth++;
    else if (c === close) {
      depth--;
      if (depth === 0) return JSON.parse(clean.slice(start, i + 1));
    }
  }
  return JSON.parse(clean.slice(start));
}
