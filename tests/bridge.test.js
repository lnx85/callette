import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { fakeChrome, fakePort, stubPostMessage } from './helpers.js';

let page, port;
const out = (type, extra) => page.receive({ 'callette-rec': 'out', type, rid: 'r1', ...extra });
const flush = () => new Promise((r) => setTimeout(r));

beforeEach(async () => {
  vi.resetModules();
  vi.stubGlobal('chrome', fakeChrome());
  port = fakePort('p');
  chrome.runtime.connect.mockReturnValue(port);
  chrome.runtime.sendMessage.mockImplementation(async (msg) => (msg.type === 'recStart' ? { jobId: 'j1', target: 'mkv' } : {}));
  page = stubPostMessage();
  await import('../extension/recorder/bridge.js');
});
afterEach(() => { delete globalThis.__calletteBridge; });

// The user picks a video and starts recording it.
async function record() {
  globalThis.__calletteBridge.arm();
  out('chosen');
  out('start', { title: 'T', describe: 'D' });
  await flush();
}

test('avvia la registrazione e inoltra i pezzi fino allo stop', async () => {
  await record();
  expect(chrome.runtime.connect).toHaveBeenCalledWith({ name: 'callette-rec:j1:mkv' });
  expect(page.ofType('started')[0]).toMatchObject({ rid: 'r1', jobId: 'j1', target: 'mkv' });
  expect(page.sent[0].origin).toBe(window.origin);
  out('chunk', { buf: new Uint8Array([65, 66, 255]).buffer });
  expect(port.postMessage).toHaveBeenLastCalledWith({ type: 'chunk', data: 'QUL/' });
  out('stop');
  expect(port.postMessage).toHaveBeenLastCalledWith({ type: 'end' });
  port.postMessage.mockClear();
  out('chunk', { buf: new ArrayBuffer(1) });
  out('stop');
  expect(port.postMessage).not.toHaveBeenCalled();
  port.onDisconnect.emit();
  expect(page.ofType('aborted')).toEqual([]);
});

test('ignora messaggi di altre origini, finestre o formati', async () => {
  globalThis.__calletteBridge.arm();
  const msg = { 'callette-rec': 'out', type: 'chosen' };
  page.receive(msg, { origin: 'https://evil.example' });
  page.receive(msg, { source: {} });
  page.receive({ ...msg, 'callette-rec': 'in' });
  page.receive(null);
  expect(chrome.runtime.sendMessage).not.toHaveBeenCalled();
});

test('una pagina non può avviare registrazioni senza la scelta di un utente', async () => {
  out('chosen');
  out('start');
  await flush();
  expect(chrome.runtime.sendMessage).not.toHaveBeenCalled();
  expect(page.ofType('failed')[0].error).toBe('recPickAgain');
});

test('ogni scelta vale per una sola registrazione', async () => {
  await record();
  out('start', { rid: 'r2' });
  await flush();
  expect(page.ofType('failed')[0]).toMatchObject({ rid: 'r2', error: 'recPickAgain' });
});

test.each([
  [async () => ({ error: 'boom' }), 'boom'],
  [async () => undefined, 'recNoResponse'],
  [async () => { throw new Error('gone'); }, 'gone'],
])("riporta alla pagina il mancato avvio", async (answer, error) => {
  chrome.runtime.sendMessage.mockImplementation(async (msg) => (msg.type === 'recStart' ? answer() : {}));
  await record();
  expect(page.ofType('failed')[0].error).toBe(error);
});

test('riporta un errore imprevisto di connessione', async () => {
  chrome.runtime.connect.mockImplementation(() => { throw new Error('no port'); });
  await record();
  expect(page.ofType('failed')[0].error).toBe('no port');
});

test('riporta gli errori del motore e la perdita della porta', async () => {
  await record();
  port.onMessage.emit({ type: 'other' });
  port.onMessage.emit({ type: 'error', error: 'disk' });
  expect(page.ofType('aborted')[0].error).toBe('disk');
  await record();
  port.onDisconnect.emit();
  expect(page.ofType('aborted').length).toBeGreaterThan(1);
});

test('scarto e annullamento della scelta', async () => {
  out('discard');
  await record();
  out('discard');
  expect(chrome.runtime.sendMessage).toHaveBeenLastCalledWith({ type: 'cancel', jobId: 'j1' });
  out('cancelPick');
  expect(chrome.runtime.sendMessage).toHaveBeenLastCalledWith({ type: 'recPickDone' });
});

test('comandi dal background', async () => {
  await record();
  const reply = vi.fn();
  chrome.runtime.onMessage.emit({}, {}, reply);
  expect(reply).not.toHaveBeenCalled();
  chrome.runtime.onMessage.emit({ callette: 'pickEnd' }, {}, reply);
  expect(page.ofType('pickEnd')).toHaveLength(1);
  chrome.runtime.onMessage.emit({ callette: 'stop', jobId: 'other' }, {}, reply);
  expect(page.ofType('stopReq')).toHaveLength(0);
  chrome.runtime.onMessage.emit({ callette: 'stop', jobId: 'j1' }, {}, reply);
  expect(page.ofType('stopReq')[0].rid).toBe('r1');
});

test('iniettato due volte non si duplica', async () => {
  const first = globalThis.__calletteBridge;
  vi.resetModules();
  await import('../extension/recorder/bridge.js');
  expect(globalThis.__calletteBridge).toBe(first);
});
