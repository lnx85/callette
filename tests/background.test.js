import { beforeEach, expect, test, vi } from 'vitest';
import { fakeChrome, fakePort } from './helpers.js';

const runner = vi.hoisted(() => ({ acceptRecording: null, cancelJob: null, cleanupJob: null }));
vi.mock('../extension/engine/runner.js', () => ({
  acceptRecording: (...a) => runner.acceptRecording(...a),
  cancelJob: (...a) => runner.cancelJob(...a),
  cleanupJob: (...a) => runner.cleanupJob(...a),
}));

const FILES = [{ url: 'blob:1', ext: 'mkv', main: true }];
const job = (o) => ({ id: 'a', filename: 'call', container: 'mkv', state: 'running', tabId: 7, frameId: 0, ...o });

beforeEach(() => {
  vi.resetModules();
  vi.spyOn(console, 'error').mockReturnValue();
  Object.assign(runner, { acceptRecording: vi.fn(), cancelJob: vi.fn(), cleanupJob: vi.fn(async () => {}) });
});

// Loads the background with the given job already stored.
async function load({ stored, firefox = false, settings } = {}) {
  vi.stubGlobal('browser', firefox ? { runtime: { getBrowserInfo() {} } } : undefined);
  vi.stubGlobal('chrome', fakeChrome({ session: { jobs: stored ? { [stored.id]: stored } : {} }, local: settings ? { settings } : {} }));
  await import('../extension/background.js');
}
// Sends a message to the background and waits for its answer.
const ask = (msg, sender = {}) => new Promise((r) => chrome.runtime.onMessage.emit(msg, sender, r));
const jobs = async () => (await chrome.storage.session.get('jobs')).jobs;
const current = async () => (await jobs()).a;
const until = (f) => vi.waitFor(async () => expect(await f()).toBeTruthy());
const toEngine = (type) => chrome.runtime.sendMessage.mock.calls.map(([m]) => m).filter((m) => m.type === type);

test('i messaggi per il motore e quelli sconosciuti', async () => {
  await load();
  expect(chrome.runtime.onMessage.emit({ target: 'offscreen' }, {}, () => {})).toEqual([false]);
  expect(await ask({ type: 'nope' })).toEqual({ error: 'unknown' });
});

test.each([
  [undefined, 'mkv'],
  [{ container: 'mp4' }, 'mp4'],
  [{ recConvert: false }, 'webm'],
])('recStart crea il job (%j)', async (settings, target) => {
  await load({ settings });
  const r = await ask({ type: 'recStart', title: 'Call' }, { tab: { id: 7 }, frameId: 3 });
  expect(r.target).toBe(target);
  expect((await jobs())[r.jobId]).toMatchObject({ filename: 'Call', container: target, recording: true, tabId: 7, frameId: 3 });
  expect(toEngine('ping')).toHaveLength(1);
});

test('recStart senza scheda dà errore', async () => {
  await load();
  expect(await ask({ type: 'recStart' })).toEqual({ error: 'errUnknownTab' });
});

test('crea il documento offscreen una volta e chiude i job rimasti aperti', async () => {
  await load({ stored: job() });
  chrome.offscreen.hasDocument.mockResolvedValue(false);
  await Promise.all([1, 2].map(() => ask({ type: 'recStart' }, { tab: { id: 7 } })));
  expect(chrome.offscreen.createDocument).toHaveBeenCalledTimes(1);
  expect(await current()).toMatchObject({ state: 'error', error: 'errEngineRestarted' });
});

test('riprova finché il motore non risponde, poi rinuncia', async () => {
  await load();
  vi.useFakeTimers();
  try {
    chrome.runtime.sendMessage.mockRejectedValueOnce(new Error('not ready'));
    const first = ask({ type: 'recStart' }, { tab: { id: 7 } });
    await vi.runAllTimersAsync();
    expect(await first).toHaveProperty('jobId');
    chrome.runtime.sendMessage.mockRejectedValue(new Error('dead'));
    const second = ask({ type: 'recStart' }, { tab: { id: 7 } });
    await vi.runAllTimersAsync();
    expect(await second).toEqual({ error: 'dead' });
  } finally {
    vi.useRealTimers();
  }
});

test('recPick inietta i file e conta i video', async () => {
  await load();
  expect(await ask({ type: 'recPick', tabId: 7 })).toEqual({ usable: 1 });
  const calls = chrome.scripting.executeScript.mock.calls.map(([c]) => c);
  expect(calls.map((c) => c.files?.[0])).toEqual(['recorder/bridge.js', undefined, 'recorder/page.js', undefined]);

  const arm = vi.fn();
  vi.stubGlobal('__calletteBridge', { arm });
  calls[1].func();
  expect(arm).toHaveBeenCalled();
  const key = Symbol.for('callette-recorder');
  expect(calls[3].func({})).toEqual({ usable: 0, total: 0 });
  window[key] = { pick: () => ({ usable: 2, total: 2 }) };
  expect(calls[3].func({})).toEqual({ usable: 2, total: 2 });
  delete window[key];
});

test.each([
  [[{ result: { usable: 0, total: 2 } }], 'errNotPlaying'],
  [[{ result: null }], 'errNoVideos'],
])('recPick senza video utilizzabili', async (res, error) => {
  await load();
  chrome.scripting.executeScript.mockResolvedValue(res);
  expect(await ask({ type: 'recPick', tabId: 7 })).toEqual({ error });
  expect(chrome.tabs.sendMessage).toHaveBeenCalledWith(7, { callette: 'pickEnd' });
});

test.each([['Cannot access a chrome:// URL', 'errNoAccess'], ['boom', 'boom']])('recPick: errore "%s"', async (message, error) => {
  await load();
  chrome.tabs.get.mockRejectedValue(new Error('no tab'));
  chrome.scripting.executeScript.mockRejectedValue(new Error(message));
  expect(await ask({ type: 'recPick', tabId: 7 })).toEqual({ error });
});

test('recPick rifiuta YouTube nelle build store', async () => {
  vi.doMock('../extension/build-flags.js', () => ({ STORE_BUILD: true }));
  await load();
  vi.doUnmock('../extension/build-flags.js');
  chrome.tabs.get.mockResolvedValue({ url: 'https://youtube.com/' });
  expect(await ask({ type: 'recPick', tabId: 7 })).toEqual({ error: 'youtubeUnsupported' });
});

test('recPickDone e recStop avvisano la scheda', async () => {
  await load({ stored: job() });
  await ask({ type: 'recPickDone' });
  expect(chrome.tabs.sendMessage).not.toHaveBeenCalled();
  await ask({ type: 'recPickDone' }, { tab: { id: 9 } });
  expect(chrome.tabs.sendMessage).toHaveBeenLastCalledWith(9, { callette: 'pickEnd' });
  await ask({ type: 'recStop', jobId: 'a' });
  expect(chrome.tabs.sendMessage).toHaveBeenLastCalledWith(7, { callette: 'stop', jobId: 'a' }, { frameId: 0 });
  chrome.tabs.sendMessage.mockClear();
  await ask({ type: 'recStop', jobId: 'none' });
  expect(chrome.tabs.sendMessage).not.toHaveBeenCalled();
});

const saving = () => ask({ type: 'engineEvent', jobId: 'a', fields: { state: 'saving', files: FILES } });

test('salva il file e chiude il job a download completato', async () => {
  await load({ stored: job({ filename: '..a/b:c  d..' }) });
  await saving();
  await until(async () => (await current()).downloadId === 42);
  expect(chrome.downloads.download).toHaveBeenCalledWith(expect.objectContaining({ filename: 'a b c d.mkv', saveAs: true }));
  chrome.downloads.onChanged.emit({ id: 42 });
  chrome.downloads.onChanged.emit({ id: 99, state: { current: 'complete' } });
  chrome.downloads.onChanged.emit({ id: 42, state: { current: 'complete' } });
  await until(async () => (await current()).state === 'done');
  expect(await current()).toMatchObject({ output: '/tmp/a.mkv', progress: 1 });
  await until(() => toEngine('cleanup').length === 1);
});

test.each(['', '...'])('nome del file vuoto (%j)', async (filename) => {
  await load({ stored: job({ filename }) });
  await saving();
  await until(() => chrome.downloads.download.mock.calls.length);
  expect(chrome.downloads.download.mock.calls[0][0].filename).toBe('recording.mkv');
});

test('il download già finito viene riconosciuto', async () => {
  await load({ stored: job() });
  chrome.downloads.search.mockResolvedValueOnce([{ state: 'complete' }]);
  await saving();
  await until(async () => (await current()).state === 'done');
});

test('"Salva con nome" chiuso: la registrazione resta e si può salvare di nuovo', async () => {
  await load({ stored: job() });
  await saving();
  await until(async () => (await current()).downloadId === 42);
  chrome.downloads.onChanged.emit({ id: 42, state: { current: 'interrupted' }, error: { current: 'USER_CANCELED' } });
  await until(async () => (await current()).state === 'unsaved');
  chrome.downloads.download.mockResolvedValue(43);
  await ask({ type: 'recSave', jobId: 'a' });
  expect(await current()).toMatchObject({ state: 'saving', downloadId: 43 });
  await ask({ type: 'recSave', jobId: 'a' });
  expect(chrome.downloads.download).toHaveBeenCalledTimes(2);
});

test('Firefox segnala il dialogo chiuso come errore del download', async () => {
  await load({ stored: job() });
  chrome.downloads.download.mockRejectedValue(new Error('Download canceled by the user'));
  await saving();
  await until(async () => (await current()).state === 'unsaved');
});

test('errori di salvataggio', async () => {
  await load({ stored: job() });
  chrome.downloads.download.mockRejectedValue(new Error('bad name'));
  await saving();
  await until(async () => (await current()).state === 'error');
  expect((await current()).error).toBe('errSaveFailed|bad name');
});

test.each([[{ current: 'FILE_NO_SPACE' }, 'FILE_NO_SPACE'], [undefined, 'interrupted']])('download interrotto', async (error, code) => {
  await load({ stored: job({ state: 'saving', downloadId: 42 }) });
  chrome.downloads.onChanged.emit({ id: 42, state: { current: 'interrupted' }, error });
  await until(async () => (await current()).state === 'error');
  expect((await current()).error).toBe(`errSaveFailedCode|${code}`);
});

test('una pulizia fallita finisce nella console', async () => {
  await load({ stored: job({ state: 'unsaved' }) });
  chrome.offscreen.hasDocument.mockRejectedValue(new Error('x'));
  await ask({ type: 'removeJob', jobId: 'a' });
  await until(() => console.error.mock.calls.length);
  expect(await current()).toBeUndefined();
});

test('eventi per job inesistenti', async () => {
  await load();
  await saving();
  for (const type of ['cancel', 'reveal', 'removeJob', 'recSave']) expect(await ask({ type, jobId: 'a' })).toEqual({});
  expect(chrome.downloads.download).not.toHaveBeenCalled();
  expect(await jobs()).toEqual({});
});

test('annulla durante la registrazione e durante il salvataggio', async () => {
  await load({ stored: job() });
  await ask({ type: 'cancel', jobId: 'a' });
  expect(toEngine('cancel')).toHaveLength(1);
  await ask({ type: 'engineEvent', jobId: 'a', fields: { state: 'saving', files: FILES } });
  await until(async () => (await current()).downloadId === 42);
  await ask({ type: 'cancel', jobId: 'a' });
  expect(chrome.downloads.cancel).toHaveBeenCalledWith(42);
  expect((await current()).state).toBe('cancelled');
});

test('mostra il file e svuota le registrazioni finite', async () => {
  await load({ stored: job({ state: 'done', downloadId: 42 }) });
  await ask({ type: 'reveal', jobId: 'a' });
  expect(chrome.downloads.show).toHaveBeenCalledWith(42);
  await ask({ type: 'clearFinished' });
  expect(await jobs()).toEqual({});
});

test('un errore dello storage non blocca le operazioni successive', async () => {
  await load({ stored: job({ state: 'done' }) });
  chrome.storage.session.set.mockRejectedValueOnce(new Error('quota'));
  await ask({ type: 'removeJob', jobId: 'a' });
  expect(console.error).toHaveBeenCalled();
  await ask({ type: 'removeJob', jobId: 'a' });
  expect(await jobs()).toEqual({});
});

test('Firefox: il motore gira nel background', async () => {
  vi.useFakeTimers();
  try {
    await load({ stored: job(), firefox: true });
    await vi.waitFor(async () => expect((await current()).error).toBe('errSuspended'));
    chrome.runtime.onConnect.emit(fakePort('other'));
    chrome.runtime.onConnect.emit(fakePort('callette-rec:a:mkv'));
    await vi.waitFor(() => expect(runner.acceptRecording).toHaveBeenCalledTimes(1));
    chrome.runtime.onConnect.emit(fakePort('callette-rec:b:mkv'));
    expect(runner.acceptRecording).toHaveBeenCalledTimes(2);
    runner.acceptRecording.mock.calls[0][1].emit('a', { state: 'running', size: 3 });
    await vi.waitFor(async () => expect((await current()).size).toBe(3));
    await ask({ type: 'cancel', jobId: 'a' });
    expect(runner.cancelJob).toHaveBeenCalledWith('a');

    // the timer stops once nothing is active
    await vi.advanceTimersByTimeAsync(10_000);
    expect(vi.getTimerCount()).toBe(1);
    await ask({ type: 'engineEvent', jobId: 'a', fields: { state: 'unsaved' } });
    await ask({ type: 'removeJob', jobId: 'a' });
    expect(runner.cleanupJob).toHaveBeenCalledWith('a');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});
