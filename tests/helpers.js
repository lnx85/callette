import { vi } from 'vitest';

// Event of a WebExtension API.
export function fakeEvent() {
  const listeners = [];
  return { addListener: (f) => listeners.push(f), emit: (...args) => listeners.map((f) => f(...args)) };
}

// chrome.storage area kept in memory; values are copied like the real one.
function fakeArea(initial = {}) {
  let data = structuredClone(initial);
  return {
    get: vi.fn(async (key) => structuredClone(key in data ? { [key]: data[key] } : {})),
    set: vi.fn(async (values) => { data = { ...data, ...structuredClone(values) }; }),
  };
}

// The chrome.* API used by the extension. Messages are the key plus its substitutions.
export function fakeChrome({ session, local } = {}) {
  return {
    i18n: {
      getMessage: vi.fn((key, subs = []) => [key, ...subs].join('|')),
      getUILanguage: vi.fn(() => 'en'),
    },
    storage: { session: fakeArea(session), local: fakeArea(local), onChanged: fakeEvent() },
    runtime: {
      onMessage: fakeEvent(),
      onConnect: fakeEvent(),
      connect: vi.fn(),
      sendMessage: vi.fn(async () => ({ ok: true })),
      getManifest: () => ({ version: '1.2.3' }),
    },
    tabs: {
      get: vi.fn(async (id) => ({ id, url: 'https://example.com/' })),
      query: vi.fn(async () => [{ id: 7, url: 'https://example.com/' }]),
      sendMessage: vi.fn(async () => {}),
    },
    scripting: { executeScript: vi.fn(async () => [{ result: { usable: 1, total: 1 } }]) },
    downloads: {
      onChanged: fakeEvent(),
      download: vi.fn(async () => 42),
      search: vi.fn(async () => [{ id: 42, state: 'in_progress', filename: '/tmp/a.mkv' }]),
      cancel: vi.fn(async () => {}),
      show: vi.fn(),
    },
    offscreen: { hasDocument: vi.fn(async () => true), createDocument: vi.fn(async () => {}) },
  };
}

export function fakePort(name) {
  return { name, onMessage: fakeEvent(), onDisconnect: fakeEvent(), postMessage: vi.fn(), disconnect: vi.fn() };
}

// Same-window messages: jsdom leaves source and origin empty, so they are set here.
export function stubPostMessage() {
  const sent = [];
  const handlers = [];
  const add = window.addEventListener.bind(window);
  vi.spyOn(window, 'addEventListener').mockImplementation((type, f, o) => (type === 'message' ? handlers.push(f) : add(type, f, o)));
  vi.spyOn(window, 'postMessage').mockImplementation((data, origin) => { sent.push({ data, origin }); });
  const receive = (data, over = {}) => handlers.forEach((f) => f({ source: window, origin: window.origin, data, ...over }));
  return { sent, receive, ofType: (type) => sent.filter((x) => x.data.type === type).map((x) => x.data) };
}
