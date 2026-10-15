// Turbo daemon helpers (pure Node, no vscode import).
import { spawn } from 'node:child_process';
import { stripAnsi, toCommandLine } from '../../core/process';

export interface DaemonStatus {
  running: boolean;
  /** Uptime in ms, if reported. */
  uptimeMs?: number;
  pid?: number;
  logFile?: string;
  pidFile?: string;
  sockFile?: string;
  /** Message when not running / unavailable. */
  message?: string;
  /** True when the CLI could not determine the status (e.g. old turbo without `daemon status`). */
  unknown?: boolean;
}

function pick(obj: Record<string, unknown>, ...keys: string[]): unknown {
  for (const k of keys) if (obj[k] !== undefined && obj[k] !== null) return obj[k];
  return undefined;
}

/** Parse the output of `turbo daemon status --json` (falls back to the human format). */
export function parseDaemonStatus(stdout: string, stderr = ''): DaemonStatus {
  const out = stripAnsi(stdout);
  const err = stripAnsi(stderr);
  const start = out.indexOf('{');
  if (start >= 0) {
    try {
      const end = out.lastIndexOf('}');
      const json = JSON.parse(out.slice(start, end + 1)) as Record<string, unknown>;
      if (typeof json.error === 'string') return { running: false, message: json.error };
      const uptime = pick(json, 'uptime_ms', 'uptimeMs', 'uptime');
      const pid = pick(json, 'pid');
      return {
        running: true,
        uptimeMs: typeof uptime === 'number' ? uptime : undefined,
        pid: typeof pid === 'number' ? pid : undefined,
        logFile: pick(json, 'log_file', 'logFile') as string | undefined,
        pidFile: pick(json, 'pid_file', 'pidFile') as string | undefined,
        sockFile: pick(json, 'sock_file', 'sockFile') as string | undefined,
      };
    } catch {
      /* fall through */
    }
  }
  const text = `${out}\n${err}`;
  if (/not running|unable to connect|could not connect|no daemon/i.test(text)) {
    const line = text
      .split(/\r?\n/)
      .map((l) => l.replace(/^[\s•x`|>-]+/, '').trim())
      .find((l) => /not running|unable to connect|could not connect|no daemon/i.test(l));
    return { running: false, message: line };
  }
  const uptime = text.match(/uptime:\s*(.+)/i)?.[1]?.trim();
  if (/daemon (log file|uptime|pid)/i.test(text)) {
    return { running: true, logFile: text.match(/log file:\s*(.+)/i)?.[1]?.trim(), message: uptime ? `Uptime ${uptime}` : undefined };
  }
  if (/unrecognized|unexpected argument|unknown command/i.test(text)) {
    return { running: false, unknown: true, message: 'This turbo version does not support `turbo daemon status`.' };
  }
  return { running: false, unknown: true, message: text.trim().split(/\r?\n/).pop()?.trim() || 'Unknown daemon status' };
}

export interface DetachedResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

/**
 * Like spawnProcess but resolves on the child's `exit` (not `close`). `turbo daemon start|restart`
 * spawns a long-lived daemon that inherits stdio pipes, so waiting for `close` would hang until the
 * daemon exits. On timeout only the direct child is killed (never the process tree / daemon).
 */
export function execUntilExit(command: string, args: string[], cwd: string, timeoutMs = 60_000): Promise<DetachedResult> {
  return new Promise((resolve) => {
    const child = spawn(toCommandLine(command, args), {
      cwd,
      env: { ...process.env, FORCE_COLOR: '0', NO_COLOR: '1', TURBO_NO_UPDATE_NOTIFIER: '1' },
      shell: true,
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    let done = false;
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (d: string) => (stdout += d));
    child.stderr.on('data', (d: string) => (stderr += d));
    child.stdin.end();
    const finish = (code: number | null, timedOut: boolean) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      // Give buffered output a moment to arrive, then detach from the pipes.
      setTimeout(() => {
        child.stdout.destroy();
        child.stderr.destroy();
        resolve({ code, stdout, stderr, timedOut });
      }, 150);
    };
    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {
        /* ignore */
      }
      finish(null, true);
    }, timeoutMs);
    child.on('error', (e) => {
      stderr += String(e);
      finish(-1, false);
    });
    child.on('exit', (code) => finish(code, false));
  });
}
