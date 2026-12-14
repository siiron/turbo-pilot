// Browser-side helpers shared by all webviews. Import from each src/webviews/<name>/main.ts.
import './base.css';

interface VsCodeApi {
  postMessage(msg: unknown): void;
  getState<T = unknown>(): T | undefined;
  setState<T>(state: T): void;
}

declare function acquireVsCodeApi(): VsCodeApi;
declare global {
  interface Window {
    __INITIAL_STATE__: any;
  }
}

export const vscode: VsCodeApi = acquireVsCodeApi();

export function post<T extends { type: string }>(msg: T) {
  vscode.postMessage(msg);
}

/** Subscribe to messages from the extension host. Returns an unsubscribe function. */
export function onMessage<T extends { type: string }>(handler: (msg: T) => void): () => void {
  const fn = (e: MessageEvent) => handler(e.data as T);
  window.addEventListener('message', fn);
  return () => window.removeEventListener('message', fn);
}

/** Tell the host the webview is ready (call after registering onMessage handlers). */
export function ready() {
  post({ type: 'ready' });
}

export const initialState = <T>() => window.__INITIAL_STATE__ as T;

export function executeCommand(command: string, ...args: unknown[]) {
  post({ type: 'executeCommand', command, args });
}

export function openFile(path: string, line?: number) {
  post({ type: 'openFile', path, line });
}

export function openExternal(url: string) {
  post({ type: 'openExternal', url });
}

type HChild = Node | string | number | null | undefined | false;
type HChildren = Array<HChild | HChild[]>;

/** Tiny hyperscript helper: h('div', { class: 'x', onclick: fn }, child, 'text') */
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K | string,
  props: Record<string, any> | null = null,
  ...children: HChildren
): HTMLElement {
  const el = document.createElement(tag);
  if (props) applyProps(el, props);
  appendChildren(el, children);
  return el;
}

function applyProps(el: HTMLElement, props: Record<string, any>): void {
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    applyProp(el, k, v);
  }
}

function applyProp(el: HTMLElement, k: string, v: any): void {
  if (k.startsWith('on') && typeof v === 'function') {
    el.addEventListener(k.slice(2).toLowerCase(), v);
    return;
  }
  if (applySpecialProp(el, k, v)) return;
  if (k in el && typeof v !== 'string') {
    (el as any)[k] = v;
    return;
  }
  el.setAttribute(k, v === true ? '' : String(v));
}

function applySpecialProp(el: HTMLElement, k: string, v: any): boolean {
  if (k === 'class' || k === 'className') {
    el.className = v;
    return true;
  }
  if (k === 'style' && typeof v === 'object') {
    Object.assign(el.style, v);
    return true;
  }
  if (k === 'html') {
    el.innerHTML = v;
    return true;
  }
  return false;
}

function appendChildren(el: HTMLElement, children: HChildren): void {
  for (const c of children.flat()) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}

/** Codicon element, e.g. icon('play'). */
export function icon(name: string, extraClass = ''): HTMLElement {
  return h('span', { class: `codicon codicon-${name} ${extraClass}`.trim(), 'aria-hidden': 'true' });
}
