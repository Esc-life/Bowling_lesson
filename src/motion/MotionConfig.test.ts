import { describe, expect, it } from 'vitest';
import { DEFAULT_LABELS } from './MotionMachine';
import { normalizeModelUrl, sanitizeMotionConfig } from './MotionConfig';

describe('normalizeModelUrl', () => {
  it('끝에 / 를 붙이고, model.json·metadata.json은 떼어 낸다', () => {
    const base = 'https://teachablemachine.withgoogle.com/models/abc123/';
    expect(normalizeModelUrl('https://teachablemachine.withgoogle.com/models/abc123')).toBe(base);
    expect(normalizeModelUrl(base)).toBe(base);
    expect(normalizeModelUrl(`${base}model.json`)).toBe(base);
    expect(normalizeModelUrl(` ${base}metadata.json `)).toBe(base);
    expect(normalizeModelUrl('  ')).toBe('');
  });
});

describe('sanitizeMotionConfig', () => {
  it('엉뚱한 값은 기본값으로', () => {
    const c = sanitizeMotionConfig({ frontModelUrl: 3, labels: { ready: '  ' }, homeX: 'a' });
    expect(c.frontModelUrl).toBe('');
    expect(c.labels).toEqual(DEFAULT_LABELS);
    expect(c.homeX).toBeNull();
    expect(sanitizeMotionConfig(null).labels).toEqual(DEFAULT_LABELS);
  });

  it('올바른 값은 그대로 둔다', () => {
    const c = sanitizeMotionConfig({
      frontModelUrl: 'u1',
      sideModelUrl: 'u2',
      homeX: 0.45,
      labels: { ready: '준비자세', backswing: 'back', follow: 'follow' },
    });
    expect(c.homeX).toBe(0.45);
    expect(c.labels.ready).toBe('준비자세');
  });

  it('가장자리에 치우친 가운데 값은 버린다', () => {
    expect(sanitizeMotionConfig({ homeX: 0.05 }).homeX).toBeNull();
  });
});
