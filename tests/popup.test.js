import fs from 'node:fs';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { fakeChrome } from './helpers.js';

const html = fs.readFileSync('extension/popup.html', 'utf8');
const $ = (s) => document.querySelector(s);
const job = (o) => ({ id: 'a', filename: 'call', container: 'mkv', state: 'running', startedAt: 1, ...o });

beforeEach(() => {
  vi.resetModules();
  document.documentElement.innerHTML = html.replace(/<!doctype html>|<script.*<\/script>/g, '');
  vi.spyOn(window, 'close').mockReturnValue();
});
afterEach(() => {
  vi.doUnmock('../extension/build-flags.js');
  window.history.replaceState(null, '', '/');
});

// Opens the popup with the given jobs.
async function open(jobs = [], { lang = 'en', local, flags = { STORE_BUILD: false, DONATE_URL: 'https://donate.example/' }, url } = {}) {
  vi.doMock('../extension/build-flags.js', () => flags);
  vi.stubGlobal('chrome', fakeChrome({ session: { jobs: Object.fromEntries(jobs.map((j) => [j.id, j])) }, local }));
  chrome.i18n.getUILanguage.mockReturnValue(lang);
  if (url) chrome.tabs.query.mockResolvedValue([{ id: 7, url }]);
  await import('../extension/popup.js');
}
const buttons = () => [...document.querySelectorAll('.job button')].map((b) => b.textContent);

test('senza registrazioni', async () => {
  await open();
  expect($('#empty').hidden).toBe(false);
  expect($('#btn-clear-jobs').hidden).toBe(true);
  expect($('#credits').textContent).toBe('credits|v1.2.3');
  expect($('#donate').hidden).toBe(false);
  expect($('#donate').href).toBe('https://donate.example/');
  expect(document.documentElement.lang).toBe('en');
});

test('senza link per le donazioni', async () => {
  await open([], { flags: { STORE_BUILD: false, DONATE_URL: '' } });
  expect($('#donate').hidden).toBe(true);
});

test('registrazione in corso: tempo, dimensione e pulsanti', async () => {
  await open([job({ recording: true, elapsed: 3725, size: 1572864, describe: '720p' })]);
  expect($('.job').className).toBe('job running recording');
  expect($('.job-info').textContent).toBe('recClock|1:02:05 — 720p1.5 MB');
  expect(buttons()).toEqual(['stopAndSave', 'cancel']);
  document.querySelector('.stop-rec').click();
  expect(chrome.runtime.sendMessage).toHaveBeenCalledWith({ type: 'recStop', jobId: 'a' });
});

test('numeri in italiano e dimensioni grandi', async () => {
  await open([job({ recording: true, size: 1610612736 }), job({ id: 'b', recording: true })], { lang: 'it' });
  const infos = [...document.querySelectorAll('.job-info')].map((x) => x.textContent);
  expect(infos).toEqual(['recClock|0:001,50 GB', 'recClock|0:000 MB']);
});

test.each([
  [{ state: 'running', progress: 0.42, stage: 'converting' }, ['cancel'], 'converting42%'],
  [{ state: 'saving' }, ['cancel'], '0%'],
  [{ state: 'unsaved', stage: 'kept', size: 1048576 }, ['saveAs', 'discard'], 'kept1.0 MB'],
  [{ state: 'done', stage: 'saved', output: '/x' }, ['showFile', 'remove'], 'saved'],
  [{ state: 'error', error: 'boom' }, ['remove'], 'boom'],
  [{ state: 'error' }, ['remove'], 'stageError'],
])('stato %j', async (fields, expected, info) => {
  await open([job(fields)]);
  expect(buttons()).toEqual(expected);
  expect($('.job-info').textContent).toBe(info);
});

test('ordina per data, mostra le note e si aggiorna', async () => {
  await open([job({ id: 'old', filename: 'old', state: 'done', note: 'as is' }), job({ id: 'new', filename: 'new', startedAt: 2 })]);
  expect([...document.querySelectorAll('.job-name')].map((x) => x.textContent)).toEqual(['new.mkv', 'old.mkv']);
  expect($('.job-note').textContent).toBe('as is');
  $('#btn-clear-jobs').click();
  expect(chrome.runtime.sendMessage).toHaveBeenCalledWith({ type: 'clearFinished' });
  chrome.storage.onChanged.emit({ jobs: { newValue: {} } }, 'local');
  expect(document.querySelectorAll('.job')).toHaveLength(2);
  chrome.storage.onChanged.emit({ jobs: {} }, 'session');
  expect(document.querySelectorAll('.job')).toHaveLength(0);
});

test('impostazioni', async () => {
  await open([], { local: { settings: { container: 'mp4', recConvert: false } } });
  expect($('#set-container').value).toBe('mp4');
  expect($('#set-rec-convert').checked).toBe(false);
  $('#btn-settings').click();
  expect($('#settings').hidden).toBe(false);
  $('#set-container').value = 'mkv';
  $('#set-container').dispatchEvent(new Event('change'));
  expect(chrome.storage.local.set).toHaveBeenCalledWith({ settings: { container: 'mkv', recConvert: false } });
});

test('il pulsante avvia la scelta e chiude il popup', async () => {
  await open();
  $('#btn-rec').click();
  await vi.waitFor(() => expect(window.close).toHaveBeenCalled());
  expect(chrome.runtime.sendMessage).toHaveBeenCalledWith({ type: 'recPick', tabId: 7 });
});

test('un errore della scelta resta visibile', async () => {
  await open();
  chrome.runtime.sendMessage.mockResolvedValue({ error: 'no videos' });
  $('#btn-rec').click();
  await vi.waitFor(() => expect($('#rec-error').textContent).toBe('no videos'));
  expect($('#rec-error').hidden).toBe(false);
  expect($('#btn-rec').disabled).toBe(false);
  expect(window.close).not.toHaveBeenCalled();
});

test('nelle build store YouTube è bloccato', async () => {
  await open([], { flags: { STORE_BUILD: true, DONATE_URL: '' }, url: 'https://www.youtube.com/' });
  expect($('#btn-rec').disabled).toBe(true);
  expect($('#rec-error').textContent).toBe('youtubeUnsupported');
});

test('?tab= sceglie la scheda', async () => {
  window.history.replaceState(null, '', '/?tab=12');
  await open();
  expect(chrome.tabs.get).toHaveBeenCalledWith(12);
});
