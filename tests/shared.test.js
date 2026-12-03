import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { fakeChrome } from './helpers.js';

beforeEach(() => { vi.resetModules(); });
afterEach(() => { vi.doUnmock('../extension/build-flags.js'); });

test('le build store rifiutano YouTube, le altre no', async () => {
  vi.doMock('../extension/build-flags.js', () => ({ STORE_BUILD: true, DONATE_URL: '' }));
  const { isBlockedUrl } = await import('../extension/shared.js');
  expect(isBlockedUrl('https://www.youtube.com/watch?v=1')).toBe(true);
  expect(isBlockedUrl('https://youtu.be/1')).toBe(true);
  expect(isBlockedUrl('https://notyoutube.com/')).toBe(false);
  expect(isBlockedUrl(undefined)).toBe(false);

  vi.resetModules();
  vi.doMock('../extension/build-flags.js', () => ({ STORE_BUILD: false, DONATE_URL: '' }));
  const free = await import('../extension/shared.js');
  expect(free.isBlockedUrl('https://www.youtube.com/')).toBe(false);
});

test('i18n usa chrome.i18n, poi la tabella, poi la chiave', async () => {
  vi.stubGlobal('chrome', fakeChrome());
  const { m, setStrings, tableFor } = await import('../extension/engine/i18n.js');
  expect(m('hello', 3)).toBe('hello|3');
  expect(tableFor(['a'])).toEqual({ a: 'a|$1|$2|$3' });
  chrome.i18n.getMessage.mockReturnValue('');
  expect(m('hello')).toBe('hello');
  setStrings(null);
  setStrings({ size: '$1 of $2, $1' });
  expect(m('size', 1, 2)).toBe('1 of 2, 1');
  expect(m('missing')).toBe('missing');
});

test('le stringhe del motore e del pannello esistono in tutte le lingue', async () => {
  const { ENGINE_KEYS, PAGE_KEYS } = await import('../extension/engine/i18n-keys.js');
  const fs = await import('node:fs');
  for (const lang of ['en', 'it']) {
    const messages = JSON.parse(fs.readFileSync(`extension/_locales/${lang}/messages.json`, 'utf8'));
    for (const key of [...ENGINE_KEYS, ...PAGE_KEYS]) expect(messages[key]?.message, `${lang} ${key}`).toBeTruthy();
  }
});
