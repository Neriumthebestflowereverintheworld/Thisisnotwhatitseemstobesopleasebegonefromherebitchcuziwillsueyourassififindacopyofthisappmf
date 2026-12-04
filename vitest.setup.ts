// jsdom defines `localStorage` on `window`, but Vitest does not always copy it
// onto `globalThis`, so code that touches the bare global (auth session, zustand
// persist, storage helpers) crashed with "Cannot read properties of undefined".
// Tests run under a real origin now (see vitest.config.ts), but keep a memory
// fallback for environments where the DOM storage object is unavailable.

const memory = new Map<string, string>();

const fallbackStorage: Storage = {
  get length() {
    return memory.size;
  },
  clear: () => memory.clear(),
  getItem: (key) => (memory.has(key) ? memory.get(key)! : null),
  key: (index) => Array.from(memory.keys())[index] ?? null,
  removeItem: (key) => {
    memory.delete(key);
  },
  setItem: (key, value) => {
    memory.set(key, String(value));
  },
};

if (typeof globalThis.localStorage === "undefined") {
  const fromWindow = typeof window === "undefined" ? undefined : window.localStorage;
  Object.defineProperty(globalThis, "localStorage", {
    value: fromWindow ?? fallbackStorage,
    configurable: true,
    writable: true,
  });
}
