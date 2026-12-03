import { beforeEach, expect, test, vi } from 'vitest';
import { fakePort } from './helpers.js';

vi.mock('../extension/engine/engine.js', () => ({ convertRecording: vi.fn() }));
let runner, convertRecording, root, store, failWrite, bridge, states;

// Minimal OPFS: folder -> file -> bytes.
function fakeRoot() {
  const dirHandle = (dir) => ({
    getFileHandle: async (name) => {
      dir.files[name] ??= [];
      return {
        createWritable: async () => ({
          write: async (data) => { if (failWrite) throw new Error('disk full'); dir.files[name].push(...data); },
          close: async () => {},
          abort: async () => {},
        }),
        getFile: async () => {
          const bytes = Uint8Array.from(dir.files[name]);
          return { size: bytes.length, slice: (a, b) => ({ arrayBuffer: async () => bytes.slice(a, b).buffer }) };
        },
      };
    },
    removeEntry: async (name) => { delete dir.files[name]; },
  });
  return {
    entries: async function* () { for (const k of Object.keys(store)) yield [k, {}]; },
    getDirectoryHandle: async (name) => dirHandle(store[name] ??= { files: {} }),
    removeEntry: vi.fn(async (name) => { if (!store[name]) throw new Error('not found'); delete store[name]; }),
  };
}

const b64 = (s) => btoa(s);
const WEBM = '\x1aEßmatroska-data';
const chunk = (port, s = WEBM) => port.onMessage.emit({ type: 'chunk', data: b64(s) });
const until = (f) => vi.waitFor(() => expect(f()).toBeTruthy());

beforeEach(async () => {
  vi.resetModules();
  store = {};
  failWrite = false;
  root = fakeRoot();
  vi.stubGlobal('navigator', { storage: { getDirectory: async () => root } });
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:1');
  vi.spyOn(URL, 'revokeObjectURL').mockReturnValue();
  vi.spyOn(console, 'error').mockReturnValue();
  vi.spyOn(console, 'warn').mockReturnValue();
  ({ convertRecording } = await import('../extension/engine/engine.js'));
  convertRecording.mockReset();
  convertRecording.mockImplementation(async ({ onStage, onProgress }) => { onStage('s'); onProgress(0.5); return { size: 5 }; });
  runner = await import('../extension/engine/runner.js');
  states = [];
  bridge = { emit: (id, f) => states.push({ id, ...f }) };
});
// Starts a recording on a new port.
function open(target = ':mkv') {
  const port = fakePort(`callette-rec:job1${target}`);
  runner.acceptRecording(port, bridge);
  return port;
}
const state = (s) => states.find((x) => x.state === s);

test('riconosce le proprie porte', () => {
  expect(runner.isRecordingPort({ name: 'callette-rec:x' })).toBe(true);
  expect(runner.isRecordingPort({ name: 'other' })).toBe(false);
});

test.each([true, false])('registra, converte e consegna il file (fromBase64 nativo: %s)', async (native) => {
  const original = Uint8Array.fromBase64;
  Uint8Array.fromBase64 = native ? (s) => Uint8Array.from(atob(s), (c) => c.codePointAt(0)) : undefined;
  try {
    store['callette-job-old'] = { files: {} };
    store.other = { files: {} };
    const port = open();
    chunk(port);
    port.onMessage.emit({ type: 'end' });
    chunk(port);   // ignored after the end
    await until(() => state('saving'));
    expect(state('saving')).toMatchObject({ id: 'job1', container: 'mkv', size: 5, files: [{ url: 'blob:1', ext: 'mkv', main: true }] });
    expect(states.find((x) => x.recording)).toMatchObject({ state: 'running', size: WEBM.length });
    expect(Object.keys(store).sort()).toEqual(['callette-job-job1', 'other']);
    expect(store['callette-job-job1'].files).not.toHaveProperty('rec.raw');
    await runner.cleanupJob('job1');
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:1');
    expect(store).not.toHaveProperty('callette-job-job1');
  } finally {
    if (original) Uint8Array.fromBase64 = original; else delete Uint8Array.fromBase64;
  }
});

test.each([[WEBM, 'webm'], ['\0\0\0\x18ftypisom', 'mp4']])('se la conversione fallisce salva il file originale', async (data, ext) => {
  convertRecording.mockRejectedValue(new Error('no codec'));
  const port = open();
  chunk(port, data);
  port.onMessage.emit({ type: 'end' });
  await until(() => state('saving'));
  expect(state('saving')).toMatchObject({ container: ext, size: data.length, note: 'eng_convertFailed' });
});

test('se la scheda si chiude salva quanto ricevuto', async () => {
  const port = open('');
  chunk(port);
  port.onDisconnect.emit();
  await until(() => state('saving'));
  expect(state('saving').container).toBe('webm');
});

test('una registrazione vuota è un errore e viene ripulita', async () => {
  const port = open();
  port.onMessage.emit({ type: 'end' });
  await until(() => state('error'));
  expect(state('error').error).toBe('eng_noData');
  await until(() => !store['callette-job-job1']);
  expect(port.postMessage).toHaveBeenCalledWith({ type: 'error', error: 'eng_noData' });
});

test('un errore di scrittura ferma la registrazione', async () => {
  failWrite = true;
  const port = open();
  chunk(port);
  await until(() => state('error'));
  expect(state('error').error).toBe('eng_writeFailed');
  await until(() => !store['callette-job-job1']);
});

test("l'annullamento elimina la registrazione", async () => {
  const port = open();
  chunk(port);
  runner.cancelJob('job1');
  await until(() => state('cancelled') && !store['callette-job-job1']);
  expect(port.disconnect).toHaveBeenCalled();
  runner.cancelJob('unknown');
});

test("l'annullamento durante la conversione non salva nulla", async () => {
  convertRecording.mockImplementation(async () => { runner.cancelJob('job1'); throw new Error('cancelled'); });
  const port = open();
  chunk(port);
  port.onMessage.emit({ type: 'end' });
  await until(() => state('cancelled'));
  expect(state('saving')).toBeUndefined();
  expect(state('error')).toBeUndefined();
});
