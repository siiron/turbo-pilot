// Pure helpers to locate script / task keys in package.json and turbo.json text (no vscode import).
import { findNodeAtLocation, Node, parseTree } from 'jsonc-parser';

export interface KeyLocation {
  /** Property name, e.g. "build" or "web#build". */
  name: string;
  /** Offset of the key (including its opening quote). */
  offset: number;
  /** Length of the key (including quotes). */
  length: number;
}

function propertyKeys(text: string, path: string[]): KeyLocation[] {
  let root: Node | undefined;
  try {
    root = parseTree(text, [], { allowTrailingComma: true, disallowComments: false });
  } catch {
    return [];
  }
  if (!root) return [];
  const obj = findNodeAtLocation(root, path);
  if (!obj || obj.type !== 'object' || !obj.children) return [];
  const out: KeyLocation[] = [];
  for (const prop of obj.children) {
    const key = prop.children?.[0];
    if (prop.type === 'property' && key && typeof key.value === 'string') {
      out.push({ name: key.value, offset: key.offset, length: key.length });
    }
  }
  return out;
}

/** `"scripts"` entries of a package.json. */
export function findScriptKeys(packageJsonText: string): KeyLocation[] {
  return propertyKeys(packageJsonText, ['scripts']);
}

/** Task keys of a turbo.json (`tasks`, or legacy `pipeline`). */
export function findTurboTaskKeys(turboJsonText: string): KeyLocation[] {
  const tasks = propertyKeys(turboJsonText, ['tasks']);
  return tasks.length ? tasks : propertyKeys(turboJsonText, ['pipeline']);
}

export function findScriptKey(packageJsonText: string, script: string): KeyLocation | undefined {
  return findScriptKeys(packageJsonText).find((k) => k.name === script);
}

export function findTurboTaskKey(turboJsonText: string, key: string): KeyLocation | undefined {
  return findTurboTaskKeys(turboJsonText).find((k) => k.name === key);
}

/** Zero-based line/character of an offset. */
export function offsetToPosition(text: string, offset: number): { line: number; character: number } {
  let line = 0;
  let lineStart = 0;
  for (let i = 0; i < offset && i < text.length; i++) {
    if (text.charCodeAt(i) === 10) {
      line++;
      lineStart = i + 1;
    }
  }
  return { line, character: offset - lineStart };
}
