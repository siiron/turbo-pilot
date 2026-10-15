// Shell-like argument splitting (pure).

/**
 * Split a command line into arguments, honoring single/double quotes and backslash escapes
 * inside double quotes. `turbo run build --filter="web app"` -> ["turbo","run","build","--filter=web app"].
 */
export function splitArgs(input: string): string[] {
  const out: string[] = [];
  let cur = '';
  let has = false;
  let quote: '"' | "'" | undefined;
  for (let i = 0; i < input.length; i++) {
    const c = input[i];
    if (quote) {
      if (c === quote) quote = undefined;
      else if (c === '\\' && quote === '"' && (input[i + 1] === '"' || input[i + 1] === '\\')) cur += input[++i];
      else cur += c;
      continue;
    }
    if (c === '"' || c === "'") {
      quote = c;
      has = true;
    } else if (/\s/.test(c)) {
      if (has) out.push(cur);
      cur = '';
      has = false;
    } else {
      cur += c;
      has = true;
    }
  }
  if (has) out.push(cur);
  return out;
}

/** Strip a leading `turbo` / `npx turbo` / `pnpm turbo` etc. from user input. */
export function stripTurboPrefix(args: string[]): string[] {
  let i = 0;
  if (['npx', 'pnpm', 'yarn', 'bunx', 'bun', 'pnpx'].includes(args[0] ?? '')) {
    i = 1;
    while (args[i]?.startsWith('-') || args[i] === 'exec' || args[i] === 'dlx' || args[i] === 'x') i++;
  }
  if (/^turbo(\.exe|\.cmd)?$/.test(args[i] ?? '')) return args.slice(i + 1);
  return args;
}
