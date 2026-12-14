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
    const c = sanitizeMotionConfig({ frontModelUrl: 3, labels: { ready: '  ' }, calibration: { leftX: 'a' } });
    expect(c.frontModelUrl).toBe('');
    expect(c.labels).toEqual(DEFAULT_LABELS);
    expect(c.calibration).toBeNull();
    expect(sanitizeMotionConfig(null).labels).toEqual(DEFAULT_LABELS);
  });

  it('올바른 값은 그대로 둔다', () => {
    const c = sanitizeMotionConfig({
      frontModelUrl: 'u1',
      sideModelUrl: 'u2',
      calibration: { leftX: 0.8, rightX: 0.2 },
      labels: { ready: '준비자세', backswing: 'back', follow: 'follow' },
    });
    expect(c.calibration).toEqual({ leftX: 0.8, rightX: 0.2 });
    expect(c.labels.ready).toBe('준비자세');
  });

  it('너무 좁은 보정값은 버린다', () => {
    expect(sanitizeMotionConfig({ calibration: { leftX: 0.5, rightX: 0.52 } }).calibration).toBeNull();
  });
});
