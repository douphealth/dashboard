/**
 * Vitest runs in Node, where `localStorage` / `sessionStorage` exist only on
 * newer Node releases. GitHub's runners (Node 20/22) have neither, so tests
 * that touch device storage failed in CI while passing on newer local Node.
 * Install a spec-shaped in-memory Storage only when the runtime lacks one.
 */
class MemoryStorage implements Storage {
  private map = new Map<string, string>();
  get length() {
    return this.map.size;
  }
  clear() {
    this.map.clear();
  }
  getItem(key: string) {
    return this.map.has(String(key)) ? (this.map.get(String(key)) as string) : null;
  }
  key(index: number) {
    return [...this.map.keys()][index] ?? null;
  }
  removeItem(key: string) {
    this.map.delete(String(key));
  }
  setItem(key: string, value: string) {
    this.map.set(String(key), String(value));
  }
}

for (const name of ["localStorage", "sessionStorage"] as const) {
  if (typeof (globalThis as Record<string, unknown>)[name] === "undefined") {
    Object.defineProperty(globalThis, name, {
      value: new MemoryStorage(),
      configurable: true,
      writable: true,
    });
  }
}
