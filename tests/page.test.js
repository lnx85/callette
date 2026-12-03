import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { stubPostMessage } from './helpers.js';

const KEY = Symbol.for('callette-recorder');
let page, root, recorders, supported;

class Track extends EventTarget {
  constructor(kind, id = kind, readyState = 'live') { super(); Object.assign(this, { kind, id, readyState }); }
}
class Stream {
  constructor(tracks = []) { this.tracks = tracks; }
  getTracks() { return this.tracks; }
  getVideoTracks() { return this.tracks.filter((x) => x.kind === 'video'); }
  getAudioTracks() { return this.tracks.filter((x) => x.kind === 'audio'); }
}
class Recorder {
  static isTypeSupported(type) { return supported(type); }
  constructor(stream, options) { Object.assign(this, { stream, options, state: 'inactive' }); recorders.push(this); }
  start() { this.state = 'recording'; }
  stop() { this.state = 'inactive'; this.onstop(); }
}

beforeEach(async () => {
  vi.resetModules();
  vi.useFakeTimers();
  document.body.innerHTML = '';
  document.title = 'Daily call - Meet';
  recorders = [];
  supported = () => true;
  const attach = Element.prototype.attachShadow;
  vi.spyOn(Element.prototype, 'attachShadow').mockImplementation(function (o) {
    const s = attach.call(this, o);
    if (this.localName === 'callette-ui') root = s;
    return s;
  });
  vi.stubGlobal('MediaStream', Stream);
  vi.stubGlobal('MediaRecorder', Recorder);
  vi.stubGlobal('AudioContext', class {
    createMediaStreamDestination() { return { stream: new Stream([new Track('audio', 'mix')]) }; }
    createMediaStreamSource() { return { connect() {} }; }
    async close() {}
  });
  page = stubPostMessage();
  await import('../extension/recorder/page.js');
});
afterEach(() => {
  window[KEY]?.pick({});
  key('Escape');
  vi.useRealTimers();
  delete window[KEY];
  document.querySelectorAll('callette-ui').forEach((e) => e.remove());
});

// Adds a media element; size 0 hides it.
function media({ tag = 'video', tracks = [new Track('video'), new Track('audio')], width = 640, height = 360, parent = document.body } = {}) {
  const v = document.createElement(tag);
  Object.defineProperty(v, 'srcObject', { value: tracks && new Stream(tracks), writable: true });
  Object.defineProperty(v, 'videoWidth', { value: width });
  Object.defineProperty(v, 'videoHeight', { value: height });
  v.getBoundingClientRect = () => ({ left: 1, top: 2, width, height });
  parent.append(v);
  return v;
}
const key = (k) => window.dispatchEvent(new KeyboardEvent('keydown', { key: k }));
const pick = () => window[KEY].pick({});
const $ = (s) => root.querySelector(s);
const all = (s) => [...root.querySelectorAll(s)];
const fromBridge = (type, extra) => page.receive({ 'callette-rec': 'in', type, rid: page.ofType('start').at(-1)?.rid, ...extra });
const flush = () => vi.advanceTimersByTimeAsync(0);

// Picks the first video and opens its panel.
function choose() {
  pick();
  $('.box').click();
}
// Goes on until the recorder is running.
function record(target = 'mkv') {
  choose();
  $('.primary').click();
  fromBridge('started', { jobId: 'j', target });
  return recorders.at(-1);
}
const data = (size) => ({ data: { size, arrayBuffer: async () => new ArrayBuffer(size) } });

test('iniettato due volte non si duplica', async () => {
  const first = window[KEY];
  vi.resetModules();
  await import('../extension/recorder/page.js');
  expect(window[KEY]).toBe(first);
});

test('evidenzia i video, anche nei shadow DOM, e ignora quelli troppo piccoli', () => {
  media();
  media({ width: 10 });
  media({ tracks: [new Track('video', 'v', 'ended')] });
  media({ tracks: null });
  const host = document.createElement('div');
  document.body.append(host);
  const capture = media({ tracks: null, parent: host.attachShadow({ mode: 'open' }) });
  capture.captureStream = () => new Stream([new Track('video')]);
  Object.defineProperty(capture, 'readyState', { value: 4 });
  expect(pick()).toEqual({ usable: 2, total: 4 });
  expect(all('.label').map((x) => x.textContent)).toEqual(['p_labelStream', 'p_labelOff', 'p_labelOff', 'p_labelCapture']);
  all('.box.off')[0].click();
  expect(page.ofType('chosen')).toEqual([]);
  all('.box').at(-1).click();
  expect($('.muted').textContent).toContain('p_capture');
  $('.primary').click();
  expect(page.ofType('start')).toHaveLength(1);
});

test('nessun video utilizzabile: niente banner', () => {
  expect(pick()).toEqual({ usable: 0, total: 0 });
  expect($('.banner')).toBeNull();
});

test('segue i video che cambiano, spariscono o si spostano', async () => {
  const v = media();
  media();
  pick();
  await vi.advanceTimersByTimeAsync(50);
  expect($('.box').style.width).toBe('640px');
  v.srcObject = null;
  await vi.advanceTimersByTimeAsync(1000);
  expect(all('.box.off')).toHaveLength(1);
  v.remove();
  await vi.advanceTimersByTimeAsync(50);
  expect(all('.box')[0].hidden || all('.box')[1].hidden).toBe(true);
  await vi.advanceTimersByTimeAsync(1000);
  expect(all('.box')).toHaveLength(1);
});

test('la scelta si annulla con Esc, col pulsante o dal background', () => {
  media();
  pick();
  key('a');
  expect(page.ofType('cancelPick')).toHaveLength(0);
  key('Escape');
  pick();
  $('.banner .ghost').click();
  expect(page.ofType('cancelPick')).toHaveLength(2);
  pick();
  page.receive({ 'callette-rec': 'in', type: 'pickEnd' });
  expect(document.querySelector('callette-ui')).toBeNull();
});

test('usa i testi del background e segue lo schermo intero', () => {
  const box = document.createElement('div');
  document.body.append(box);
  media();
  window[KEY].pick({ p_banner: 'Pick one' });
  expect($('.banner span').textContent).toBe('Pick one');
  Object.defineProperty(document, 'fullscreenElement', { value: box, configurable: true });
  document.dispatchEvent(new Event('fullscreenchange'));
  expect(box.querySelector('callette-ui')).not.toBeNull();
  delete document.fullscreenElement;
});

test('usa un foglio di stile adottato quando il browser lo permette', () => {
  const replaceSync = vi.fn();
  vi.stubGlobal('CSSStyleSheet', class { replaceSync(css) { replaceSync(css); } });
  media();
  pick();
  expect(replaceSync).toHaveBeenCalledWith(expect.stringContaining('.panel'));
});

test('registra, manda i pezzi e si chiude dopo lo stop', async () => {
  media();
  const mr = record();
  expect(page.ofType('start')[0]).toMatchObject({ describe: '360p · p_audioCount', title: expect.stringMatching(/^Daily call \d{4}-\d\d-\d\d \d\d\.\d\d$/) });
  expect(mr.options).toMatchObject({ mimeType: 'video/webm;codecs=vp9,opus', videoBitsPerSecond: 2.5e6 });
  mr.ondataavailable(data(0));
  mr.ondataavailable(data(1048576));
  await vi.advanceTimersByTimeAsync(500);
  expect(page.ofType('chunk')).toHaveLength(1);
  expect($('.row .grow').textContent).toBe('1,0 MB');
  $('.stop').click();
  expect($('.panel').textContent).toContain('p_stopping');
  await flush();
  expect(page.ofType('stop')).toHaveLength(1);
  expect($('.panel').textContent).toContain('p_stopped');
  await vi.advanceTimersByTimeAsync(6000);
  expect(document.querySelector('callette-ui')).toBeNull();
});

test('orologio oltre un\'ora e dimensioni in GB', async () => {
  media();
  const mr = record();
  mr.ondataavailable({ data: { size: 2147483648, arrayBuffer: async () => new ArrayBuffer(1) } });
  const now = performance.now();
  vi.spyOn(performance, 'now').mockReturnValue(now + 3_661_000);
  await vi.advanceTimersByTimeAsync(500);
  expect($('.clock').textContent).toBe('1:01:01');
  expect($('.row .grow').textContent).toBe('2,00 GB');
});

test.each([[1080, 8e6], [720, 5e6]])('bitrate a %ip', (height, bitrate) => {
  media({ height });
  expect(record().options.videoBitsPerSecond).toBe(bitrate);
});

test('formati: H.264 per MP4, WebM se non è possibile, solo audio', () => {
  const v = media();
  expect(record('mp4').options.mimeType).toBe('video/mp4;codecs=avc1.640028,mp4a.40.2');
  supported = (x) => x.includes('webm');
  expect(record('mp4').options.mimeType).toBe('video/webm;codecs=vp9,opus');
  supported = () => false;
  expect(record('mp4').options.mimeType).toBe('');
  supported = () => true;
  v.srcObject = new Stream([new Track('audio')]);
  expect(record('mp4').options.mimeType).toBe('audio/mp4;codecs=mp4a.40.2');
  expect(record('mkv').options.mimeType).toBe('audio/webm;codecs=opus');
});

test('unisce l\'audio degli altri elementi della pagina', () => {
  media({ tracks: [new Track('video')] });
  media({ tag: 'audio', tracks: [new Track('audio', 'x')] });
  media({ tag: 'audio', tracks: [new Track('audio', 'x'), new Track('audio', 'y')] });
  choose();
  expect($('input').checked).toBe(true);
  $('.primary').click();
  fromBridge('started', { target: 'mkv' });
  expect(recorders[0].stream.getAudioTracks().map((x) => x.id)).toEqual(['mix']);
  recorders[0].stop();
});

test('l\'audio degli altri elementi si può escludere', () => {
  media({ tracks: [new Track('video')] });
  media({ tag: 'audio', tracks: [new Track('audio', 'x')] });
  choose();
  $('input').click();
  $('.primary').click();
  expect(page.ofType('start')[0].describe).toBe('360p · p_noAudio');
});

test('un video senza tracce attive non si può registrare', () => {
  const v = media();
  choose();
  v.srcObject = new Stream([]);
  $('.primary').click();
  expect($('.err').textContent).toBe('p_cantRecord');
  $('.x').click();
  expect(document.querySelector('callette-ui')).toBeNull();
});

test('scartare elimina la registrazione', async () => {
  media();
  const mr = record();
  $('.link').click();
  mr.ondataavailable(data(5));
  await flush();
  expect(page.ofType('discard')).toHaveLength(1);
  expect(page.ofType('stop')).toHaveLength(0);
  expect(page.ofType('chunk')).toHaveLength(0);
  expect($('.panel').textContent).toContain('p_aborted');
});

test('si ferma da popup, a fine traccia o per un errore', () => {
  const v = media();
  const first = record();
  fromBridge('stopReq');
  expect(first.state).toBe('inactive');
  const second = record();
  v.srcObject.getVideoTracks()[0].dispatchEvent(new Event('ended'));
  expect(second.state).toBe('inactive');
  const third = record();
  third.onerror({ error: { message: 'x' } });
  third.onerror({});
  expect(third.state).toBe('inactive');
});

test('mostra gli errori del motore e del registratore', async () => {
  media();
  record();
  fromBridge('aborted', { error: 'disk full' });
  expect($('.err').textContent).toBe('disk full');
  $('.x').click();
  record();
  fromBridge('aborted');
  expect($('.panel').textContent).toContain('p_aborted');
  await vi.advanceTimersByTimeAsync(6000);
  choose();
  $('.primary').click();
  fromBridge('failed', { error: 'denied' });
  expect($('.err').textContent).toBe('denied');
  $('.x').click();
  choose();
  $('.primary').click();
  vi.stubGlobal('MediaRecorder', class { static isTypeSupported() { return true; } constructor() { throw new Error('nope'); } });
  fromBridge('started', { target: 'mkv' });
  expect($('.err').textContent).toBe('p_cantStart');
  expect(page.ofType('discard')).toHaveLength(1);
});

test('ignora messaggi di altre origini o registrazioni sconosciute', () => {
  media();
  pick();
  page.receive({ 'callette-rec': 'in', type: 'pickEnd' }, { origin: 'https://evil.example' });
  page.receive({ 'callette-rec': 'out', type: 'pickEnd' });
  fromBridge('started', { rid: 'unknown' });
  expect($('.banner')).not.toBeNull();
  expect(recorders).toEqual([]);
});
