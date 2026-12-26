import { afterEach, describe, expect, it, vi } from 'vitest';
import { copyToClipboard } from '../utils/clipboard';

describe('clipboard fallback', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    Reflect.deleteProperty(document, 'execCommand');
  });

  it.each([true, false, 'throws'])('removes its temporary text area when copy returns %s', async result => {
    vi.stubGlobal('isSecureContext', false);
    document.execCommand = vi.fn(() => {
      expect(document.querySelector('textarea')?.value).toBe('논문 인용');
      if (result === 'throws') throw new Error('unavailable');
      return result === true;
    });
    const copying = copyToClipboard('논문 인용');
    if (result === true) await expect(copying).resolves.toBeUndefined();
    else await expect(copying).rejects.toBeDefined();
    expect(document.execCommand).toHaveBeenCalledWith('copy');
    expect(document.querySelector('textarea')).toBeNull();
  });
});
