// What the browser tests share: the built files and the watch on what a page must never do (a request, a violation of
// its policy, a write to another app's IndexedDB; appkit-web/e2e).

import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { expect, type Page } from '@playwright/test';
import { idbWrites, spyOnIndexedDb, violations, watchPage as watchKitPage, type IdbWrite, type Watch } from 'appkit-web/e2e';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export type PageName = 'casedesk.html' | 'sla.html' | 'probe.html' | 'engine-check.html';

/** The address of a built page. */
export function pageUrl(name: PageName): string {
  const file = resolve(root, name);
  if (!existsSync(file)) throw new Error(`${file} is not there: run "pnpm build" first`);
  return pathToFileURL(file).href;
}

/** Watch the page from now on; the page itself is not a request. */
export function watchPage(page: Page, name: PageName): Promise<Watch> {
  return watchKitPage(page, { pageUrl: pageUrl(name) });
}

/**
 * Wait until the folder picked by `#pick` is read: `#where` names the case only then. The menus are built when they
 * open, so one opened before would show the items of no case, and stay so while it is open.
 */
export async function caseRead(page: Page): Promise<void> {
  await expect(page.locator('#where')).not.toBeEmpty({ timeout: 30_000 });
}

/** The one database casedesk-web may write to. */
export const OWN_DB = 'casedesk-web';

export { idbWrites, spyOnIndexedDb, violations, type IdbWrite, type Watch };

/**
 * A `showDirectoryPicker` that hands out an empty in-memory folder named `name`, writable like a real one (the probe's
 * write, read back, move, delete). `window.__probeFolder()` lists the names in it. Methods live on the prototypes, so
 * that the handle can be stored in IndexedDB (the structured clone keeps `kind` and `name`).
 */
export async function fakePicker(page: Page, name = 'empty-test-folder'): Promise<void> {
  await page.addInitScript((rootName: string) => {
    const files = new Map<string, string>();
    class FakeFile {
      kind = 'file' as const;
      constructor(public name: string) {}
      async getFile() {
        const text = files.get(this.name) ?? '';
        return new File([text], this.name);
      }
      async createWritable() {
        let text = '';
        const handle = this;
        return {
          async write(chunk: string) {
            text += chunk;
          },
          async close() {
            files.set(handle.name, text);
          },
        };
      }
      async move(to: string) {
        const text = files.get(this.name);
        if (text === undefined) throw Object.assign(new Error('gone'), { name: 'NotFoundError' });
        files.delete(this.name);
        files.set(to, text);
        this.name = to;
      }
    }
    class FakeDir {
      kind = 'directory' as const;
      constructor(public name: string) {}
      async queryPermission() {
        return 'granted';
      }
      async requestPermission() {
        return 'granted';
      }
      async getFileHandle(file: string, opts?: { create?: boolean }) {
        if (!files.has(file)) {
          if (!opts?.create) throw Object.assign(new Error(`${file} not found`), { name: 'NotFoundError' });
          files.set(file, '');
        }
        return new FakeFile(file);
      }
      async removeEntry(file: string) {
        if (!files.delete(file)) throw Object.assign(new Error(`${file} not found`), { name: 'NotFoundError' });
      }
      async *entries() {
        for (const file of [...files.keys()]) yield [file, new FakeFile(file)] as const;
      }
    }
    const w = window as unknown as Record<string, unknown>;
    w.showDirectoryPicker = async () => new FakeDir(rootName);
    w.__probeFolder = () => [...files.keys()];
  }, name);
}

/**
 * A case folder in memory, handed out by `showDirectoryPicker`, read only: `tree` maps `/`-separated paths to texts
 * (a text starting with `base64:` is the bytes of a binary file),
 * `times` (when given) a path to the time its file was last changed (ms; else the time it is read), `delayMs` how long
 * reading a file takes (a slow disk), `unreadable` the names of files and folders whose reading fails (a lock, a
 * permission taken away). `showOpenFilePicker` hands out the file `catalog` (name and text), when given.
 *
 * IndexedDB keeps a handle as a structured clone, which drops the methods of these fakes (Chrome keeps a real handle
 * whole). So that the folders used before and the catalog survive a reload as with real handles, a value read back from
 * IndexedDB that looks like one of these fakes (same kind and name) is given back as the fake again. The writes the
 * page makes are untouched (`spyOnIndexedDb` sees them as they are).
 */
export type FakeCaseOpts = {
  name: string;
  tree: Record<string, string>;
  catalog?: { name: string; text: string };
  times?: Record<string, number>;
  delayMs?: number;
  unreadable?: string[];
  /**
   * The folder can be written: folders and files are made, written (`createWritable`), moved (`move`, unless
   * `noMove`: then the page copies and removes) and removed, all in memory; `window.__caseFiles()` lists every file as
   * `path -> text` (a binary file as `bytes:<length>`), `window.__caseBytes(path)` gives a file's bytes.
   */
  writable?: boolean;
  noMove?: boolean;
  /** `move` exists but throws (a browser that cannot move in a local folder): the page copies instead. */
  moveFails?: boolean;
  /**
   * Writing is not yet allowed: `queryPermission({ mode: 'readwrite' })` is `prompt`, and `requestPermission` grants it
   * only while the page has a user activation (a click), as Chrome does; without one it throws.
   */
  askWrite?: boolean;
  /** After a reload of the tab, reading asks again (as after a restart of Chrome): granted only within a click. */
  askReadAfterReload?: boolean;
};

export async function fakeCase(page: Page, opts: FakeCaseOpts): Promise<void> {
  await page.addInitScript((o: FakeCaseOpts) => {
    type Node = { kind: 'file'; name: string; text: string; time?: number; bytes?: Uint8Array } | { kind: 'directory'; name: string; children: Map<string, Node> };
    type Dir = Extract<Node, { kind: 'directory' }>;
    const root: Node = { kind: 'directory', name: o.name, children: new Map() };
    const parent = new WeakMap<Node, Dir>();
    for (const [path, text] of Object.entries(o.tree)) {
      const parts = path.split('/');
      let at = root as Dir;
      for (const part of parts.slice(0, -1)) {
        let next = at.children.get(part);
        if (!next) {
          next = { kind: 'directory', name: part, children: new Map() };
          at.children.set(part, next);
          parent.set(next, at);
        }
        at = next as Dir;
      }
      const file: Node = { kind: 'file', name: parts.at(-1)!, text, time: o.times?.[path] };
      at.children.set(parts.at(-1)!, file);
      parent.set(file, at);
    }
    // Classes, so that the methods live on the prototypes and a handle can be stored (a structured clone keeps `kind`
    // and `name`); what a handle stands for is kept in a WeakMap, never on the handle, so no text reaches IndexedDB.
    const of = new WeakMap<object, Node>();
    // what the page opened: a folder walked (`path/`) or a file read (`path`), from the folder picked;
    // `window.__opened()` lists them
    const opened: string[] = [];
    const pathOf = (n: Node) => {
      const parts: string[] = [];
      for (let x: Node | undefined = n; x && x !== root; x = parent.get(x)) parts.unshift(x.name);
      return parts.join('/');
    };
    class FakeFile {
      kind = 'file' as const;
      constructor(public name: string) {}
      async queryPermission() {
        return 'granted';
      }
      async requestPermission() {
        return 'granted';
      }
      async getFile() {
        const n = of.get(this) as Extract<Node, { kind: 'file' }>;
        opened.push(pathOf(n));
        if (o.delayMs) await new Promise((r) => setTimeout(r, o.delayMs));
        if (o.unreadable?.includes(n.name)) throw Object.assign(new Error(`${n.name} cannot be read`), { name: 'NotReadableError' });
        // `base64:...` is a binary file (a docx, a picture), anything else its text; a file the page wrote has bytes
        const content = n.bytes ?? (n.text.startsWith('base64:') ? Uint8Array.from(atob(n.text.slice(7)), (ch) => ch.charCodeAt(0)) : n.text);
        // on a disk a file keeps its time until it is written: in a folder that can be written, one without a time
        // gets the time of its first read and keeps it
        if (o.writable) n.time ??= Date.now();
        return new File([content], n.name, n.time === undefined ? undefined : { lastModified: n.time });
      }
    }
    class FakeDir {
      kind = 'directory' as const;
      constructor(public name: string) {}
      async queryPermission() {
        return 'granted';
      }
      async requestPermission() {
        return 'granted';
      }
      async isSameEntry(other: { name?: string; kind?: string }) {
        return other?.kind === 'directory' && other?.name === this.name;
      }
      async *values() {
        const n = of.get(this) as Extract<Node, { kind: 'directory' }>;
        opened.push(`${pathOf(n)}/`);
        if (o.unreadable?.includes(n.name)) throw Object.assign(new Error(`${n.name} cannot be read`), { name: 'NotReadableError' });
        for (const c of n.children.values()) yield c.kind === 'directory' ? dirHandle(c) : fileHandle(c);
      }
    }
    const fileHandle = (n: Extract<Node, { kind: 'file' }>) => {
      const f = new FakeFile(n.name);
      of.set(f, n);
      return f;
    };
    const dirHandle = (n: Extract<Node, { kind: 'directory' }>) => {
      const d = new FakeDir(n.name);
      of.set(d, n);
      return d;
    };
    const rootHandle = dirHandle(root);
    const catalogHandle = o.catalog ? fileHandle({ kind: 'file', ...o.catalog }) : null;
    const w = window as unknown as Record<string, unknown>;
    w.__opened = () => opened.slice();
    if (o.askReadAfterReload) {
      // the first load of the tab may read; after a reload reading is `prompt` until a click grants it again
      const reloaded = sessionStorage.getItem('e2e-loaded') === '1';
      sessionStorage.setItem('e2e-loaded', '1');
      if (reloaded) {
        const dirProto = FakeDir.prototype as unknown as Record<string, unknown>;
        let granted = false;
        dirProto.queryPermission = async function () {
          return granted ? 'granted' : 'prompt';
        };
        dirProto.requestPermission = async function () {
          if (granted) return 'granted';
          if (!navigator.userActivation?.isActive) throw Object.assign(new Error('needs a user gesture'), { name: 'SecurityError' });
          granted = true;
          return 'granted';
        };
      }
    }
    if (o.writable) {
      const notFound = (name: string) => Object.assign(new Error(`${name} not found`), { name: 'NotFoundError' });
      const dirProto = FakeDir.prototype as unknown as Record<string, unknown>;
      dirProto.getDirectoryHandle = async function (this: FakeDir, name: string, opt?: { create?: boolean }) {
        const n = of.get(this) as Dir;
        let c = n.children.get(name);
        if (!c) {
          if (!opt?.create) throw notFound(name);
          c = { kind: 'directory', name, children: new Map() };
          n.children.set(name, c);
          parent.set(c, n);
        }
        if (c.kind !== 'directory') throw Object.assign(new Error(`${name} is a file`), { name: 'TypeMismatchError' });
        return dirHandle(c);
      };
      dirProto.getFileHandle = async function (this: FakeDir, name: string, opt?: { create?: boolean }) {
        const n = of.get(this) as Dir;
        let c = n.children.get(name);
        if (!c) {
          if (!opt?.create) throw notFound(name);
          c = { kind: 'file', name, text: '' };
          n.children.set(name, c);
          parent.set(c, n);
        }
        if (c.kind !== 'file') throw Object.assign(new Error(`${name} is a folder`), { name: 'TypeMismatchError' });
        return fileHandle(c);
      };
      dirProto.removeEntry = async function (this: FakeDir, name: string) {
        const n = of.get(this) as Dir;
        if (!n.children.delete(name)) throw notFound(name);
      };
      const fileProto = FakeFile.prototype as unknown as Record<string, unknown>;
      fileProto.createWritable = async function (this: FakeFile) {
        const n = of.get(this) as Extract<Node, { kind: 'file' }>;
        const chunks: BlobPart[] = [];
        return {
          async write(chunk: BlobPart) {
            chunks.push(chunk);
          },
          async close() {
            // a test may hold a write back (`__writeGate`) to act while the page waits on it
            await (window as unknown as { __writeGate?: () => Promise<void> }).__writeGate?.();
            n.bytes = new Uint8Array(await new Blob(chunks).arrayBuffer());
            n.text = '';
            n.time = Date.now();
          },
        };
      };
      if (o.askWrite) {
        let granted = false;
        dirProto.queryPermission = async function (opt?: { mode?: string }) {
          return opt?.mode === 'readwrite' && !granted ? 'prompt' : 'granted';
        };
        dirProto.requestPermission = async function (opt?: { mode?: string }) {
          if (opt?.mode !== 'readwrite' || granted) return 'granted';
          if (!navigator.userActivation?.isActive) throw Object.assign(new Error('needs a user gesture'), { name: 'SecurityError' });
          granted = true;
          return 'granted';
        };
      }
      if (o.moveFails) {
        fileProto.move = async function () {
          throw Object.assign(new Error('cannot move here'), { name: 'NotSupportedError' });
        };
      } else if (!o.noMove) {
        fileProto.move = async function (this: FakeFile, dir: FakeDir, name: string) {
          const n = of.get(this) as Extract<Node, { kind: 'file' }>;
          const to = of.get(dir) as Dir;
          if (to.children.has(name)) throw Object.assign(new Error(`${name} is there`), { name: 'InvalidModificationError' });
          parent.get(n)?.children.delete(n.name);
          n.name = name;
          to.children.set(name, n);
          parent.set(n, to);
          this.name = name;
        };
      }
      const bytesOf = (n: Extract<Node, { kind: 'file' }>) =>
        n.bytes ?? (n.text.startsWith('base64:') ? Uint8Array.from(atob(n.text.slice(7)), (ch) => ch.charCodeAt(0)) : new TextEncoder().encode(n.text));
      const find = (path: string): Node | undefined => {
        let at: Node | undefined = root;
        for (const part of path.split('/')) at = at?.kind === 'directory' ? at.children.get(part) : undefined;
        return at;
      };
      w.__caseFiles = () => {
        const out: Record<string, string> = {};
        const walk = (d: Dir, prefix: string) => {
          for (const c of d.children.values()) {
            const p = prefix ? `${prefix}/${c.name}` : c.name;
            if (c.kind === 'directory') walk(c, p);
            else out[p] = c.bytes ? (() => {
              try {
                return new TextDecoder('utf-8', { fatal: true }).decode(c.bytes);
              } catch {
                return `bytes:${c.bytes.length}`;
              }
            })() : c.text;
          }
        };
        walk(root, '');
        return out;
      };
      w.__caseBytes = (path: string) => {
        const n = find(path);
        return n && n.kind === 'file' ? Array.from(bytesOf(n)) : null;
      };
    }
    w.showDirectoryPicker = async () => rootHandle;
    if (catalogHandle) w.showOpenFilePicker = async () => [catalogHandle];
    const revive = (v: unknown): unknown => {
      if (Array.isArray(v)) return v.map(revive);
      if (v && typeof v === 'object') {
        const r = v as Record<string, unknown>;
        if (r.kind === 'directory' && r.name === o.name) return rootHandle;
        if (catalogHandle && r.kind === 'file' && r.name === catalogHandle.name) return catalogHandle;
        return Object.fromEntries(Object.entries(r).map(([k, x]) => [k, revive(x)]));
      }
      return v;
    };
    const get = IDBObjectStore.prototype.get;
    IDBObjectStore.prototype.get = function (this: IDBObjectStore, key: IDBValidKey | IDBKeyRange) {
      const request = get.call(this, key);
      const desc = Object.getOwnPropertyDescriptor(IDBRequest.prototype, 'result')!;
      Object.defineProperty(request, 'result', { get: () => revive(desc.get!.call(request)) });
      return request;
    };
  }, opts);
}
