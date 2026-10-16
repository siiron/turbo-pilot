// Minimal MCP (Model Context Protocol) server over stdio exposing Turborepo tools.
// Usage: node dist/mcp.js --root <monorepo root> [--turbo <path to turbo>]
import path from 'node:path';
import { killAllProcesses } from '../core/process';
import { TurboCli } from '../core/turboCli';
import { createTools } from './tools';

const PROTOCOL_VERSION = '2025-06-18';

function argValue(flag: string): string | undefined {
  const i = process.argv.indexOf(flag);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const root = path.resolve(argValue('--root') ?? process.env.TURBO_CONSOLE_ROOT ?? process.cwd());
const turboPath = argValue('--turbo') ?? '';
const cli = new TurboCli(() => turboPath, (m) => process.stderr.write(`[turbo-mcp] ${m}\n`));
const tools = createTools(root, cli);

type JsonRpcId = string | number | null;

function send(msg: unknown) {
  process.stdout.write(JSON.stringify(msg) + '\n');
}

function reply(id: JsonRpcId, result: unknown) {
  send({ jsonrpc: '2.0', id, result });
}

function fail(id: JsonRpcId, code: number, message: string) {
  send({ jsonrpc: '2.0', id, error: { code, message } });
}

async function handle(msg: any) {
  const { id, method, params } = msg;
  const isRequest = id !== undefined && id !== null;
  switch (method) {
    case 'initialize':
      return reply(id, {
        protocolVersion: typeof params?.protocolVersion === 'string' ? params.protocolVersion : PROTOCOL_VERSION,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'turbo-pilot', version: '0.1.0' },
        instructions:
          'Tools for understanding and operating a Turborepo monorepo. Start with turbo_workspace, use turbo_package_details / turbo_task_graph before changing turbo.json or package scripts.',
      });
    case 'ping':
      return reply(id, {});
    case 'tools/list':
      return reply(id, { tools: tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) });
    case 'tools/call': {
      const tool = tools.find((t) => t.name === params?.name);
      if (!tool) return fail(id, -32602, `Unknown tool: ${params?.name}`);
      try {
        const result = await tool.run(params?.arguments ?? {});
        const text = typeof result === 'string' ? result : JSON.stringify(result, null, 2);
        return reply(id, { content: [{ type: 'text', text }] });
      } catch (e) {
        return reply(id, { content: [{ type: 'text', text: e instanceof Error ? e.message : String(e) }], isError: true });
      }
    }
    default:
      if (isRequest) return fail(id, -32601, `Method not found: ${method}`);
  }
}

let buffer = '';
const pending = new Set<Promise<unknown>>();
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk: string) => {
  buffer += chunk;
  let nl: number;
  while ((nl = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, nl).trim();
    buffer = buffer.slice(nl + 1);
    if (!line) continue;
    let msg: any;
    try {
      msg = JSON.parse(line);
    } catch {
      fail(null, -32700, 'Parse error');
      continue;
    }
    const p = handle(msg).finally(() => pending.delete(p));
    pending.add(p);
  }
});
process.stdin.on('end', async () => {
  await Promise.allSettled([...pending]);
  process.exit(0);
});
// Don't leave turbo builds running when the client goes away.
for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) {
  process.on(sig, () => {
    killAllProcesses();
    process.exit(0);
  });
}
process.on('exit', () => killAllProcesses());
