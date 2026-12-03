import { beforeEach, expect, test, vi } from 'vitest';
import { fakeChrome, fakePort } from './helpers.js';

vi.mock('../extension/engine/runner.js', () => ({
  cancelJob: vi.fn(), cleanupJob: vi.fn(async () => {}), cleanupOrphans: vi.fn(async () => {}),
  acceptRecording: vi.fn(), isRecordingPort: (p) => p.name.startsWith('callette-rec:'),
}));
let runner;
beforeEach(async () => {
  vi.resetModules();
  vi.stubGlobal('chrome', fakeChrome());
  runner = await import('../extension/engine/runner.js');
  for (const k of ['cancelJob', 'cleanupJob', 'cleanupOrphans', 'acceptRecording']) runner[k].mockReset();
  runner.cleanupJob.mockResolvedValue();
  runner.cleanupOrphans.mockResolvedValue();
  await import('../extension/offscreen.js');
});

test('esegue i comandi del background e ignora gli altri messaggi', () => {
  const reply = vi.fn();
  expect(runner.cleanupOrphans).toHaveBeenCalled();
  chrome.runtime.onMessage.emit({ type: 'cancel', jobId: 'a' }, {}, reply);
  expect(reply).not.toHaveBeenCalled();
  for (const type of ['cancel', 'cleanup', 'ping']) chrome.runtime.onMessage.emit({ target: 'offscreen', type, jobId: 'a' }, {}, reply);
  expect(runner.cancelJob).toHaveBeenCalledExactlyOnceWith('a');
  expect(runner.cleanupJob).toHaveBeenCalledWith('a');
  expect(reply).toHaveBeenCalledTimes(3);
});

test('una pulizia fallita finisce nella console', async () => {
  const error = vi.spyOn(console, 'error').mockReturnValue();
  runner.cleanupJob.mockRejectedValue(new Error('x'));
  chrome.runtime.onMessage.emit({ target: 'offscreen', type: 'cleanup' }, {}, () => {});
  await vi.waitFor(() => expect(error).toHaveBeenCalled());
});

test('riceve solo le porte di registrazione e inoltra gli avanzamenti', () => {
  chrome.runtime.onConnect.emit(fakePort('other'));
  expect(runner.acceptRecording).not.toHaveBeenCalled();
  const port = fakePort('callette-rec:a:mkv');
  chrome.runtime.onConnect.emit(port);
  expect(runner.acceptRecording.mock.calls[0][0]).toBe(port);
  runner.acceptRecording.mock.calls[0][1].emit('a', { size: 1 });
  expect(chrome.runtime.sendMessage).toHaveBeenCalledWith({ type: 'engineEvent', jobId: 'a', fields: { size: 1 } });
});
