import { beforeEach, expect, test, vi } from 'vitest';

const mb = vi.hoisted(() => ({ init: null, video: null, audio: null, canVideo: true, canAudio: true, dispose: null, formats: [] }));
vi.mock('../extension/engine/mediabunny.min.mjs', () => {
  const format = (name) => class { constructor() { mb.formats.push(name); } };
  return {
    Input: class {
      getPrimaryVideoTrack() { return mb.video; }
      getPrimaryAudioTrack() { return mb.audio; }
      dispose() { mb.dispose(); }
    },
    Output: class {}, BlobSource: class {}, StreamTarget: class {},
    MkvOutputFormat: format('mkv'), Mp4OutputFormat: format('mp4'), WebMOutputFormat: format('webm'),
    Conversion: { init: (o) => mb.init(o) },
    ALL_FORMATS: [], QUALITY_HIGH: 'high',
    getFirstEncodableVideoCodec: async () => (mb.canVideo ? 'avc' : null),
    getFirstEncodableAudioCodec: async () => (mb.canAudio ? 'aac' : null),
  };
});
import { CancelledError, convertRecording } from '../extension/engine/engine.js';

let conversion, writable, outHandle;
beforeEach(() => {
  conversion = { isValid: true, execute: vi.fn(async () => conversion.onProgress(0.5)), cancel: vi.fn(async () => {}), discardedTracks: [] };
  writable = { abort: vi.fn(async () => {}) };
  outHandle = { createWritable: async () => writable, getFile: () => 'FILE' };
  Object.assign(mb, {
    init: vi.fn(async () => conversion), dispose: vi.fn(), formats: [], canVideo: true, canAudio: true,
    video: { codec: 'vp8', codedWidth: 640, codedHeight: 360 }, audio: { codec: 'opus' },
  });
});
const run = (o) => convertRecording({ file: {}, outHandle, ...o });

test.each(['mkv', 'webm'])('%s copia le tracce senza ricodificare', async (container) => {
  const onProgress = vi.fn();
  expect(await run({ container, onProgress })).toBe('FILE');
  expect(mb.init.mock.calls[0][0]).not.toHaveProperty('video');
  expect(mb.formats).toEqual([container]);
  expect(onProgress).toHaveBeenCalledWith(0.5);
  expect(mb.dispose).toHaveBeenCalled();
});

test('MP4 ricodifica VP8 e Opus', async () => {
  const onStage = vi.fn();
  await run({ container: 'mp4', onStage });
  expect(mb.init.mock.calls[0][0]).toMatchObject({ video: { codec: 'avc' }, audio: { codec: 'aac' } });
  expect(onStage).toHaveBeenCalledWith('eng_stageConverting');
});

test('MP4 tiene le tracce già adatte e quelle non codificabili', async () => {
  mb.video.codec = 'avc';
  mb.canAudio = false;
  const onStage = vi.fn();
  await run({ container: 'mp4', onStage });
  expect(mb.init.mock.calls[0][0]).not.toHaveProperty('video');
  expect(mb.init.mock.calls[0][0]).not.toHaveProperty('audio');
  expect(onStage).toHaveBeenCalledWith('eng_stagePreparing');
});

test('una conversione impossibile chiude il file e dà errore', async () => {
  conversion.isValid = false;
  conversion.discardedTracks = [{ track: { type: 'video', codec: null }, reason: 'x' }];
  await expect(run({ container: 'mkv' })).rejects.toThrow('eng_convertImpossible');
  expect(writable.abort).toHaveBeenCalled();
  expect(mb.dispose).toHaveBeenCalled();
});

test("l'annullamento ferma la conversione", async () => {
  const ctrl = new AbortController();
  conversion.execute = async () => ctrl.abort();
  await expect(run({ container: 'mkv', signal: ctrl.signal })).rejects.toBeInstanceOf(CancelledError);
  expect(conversion.cancel).toHaveBeenCalled();
});
