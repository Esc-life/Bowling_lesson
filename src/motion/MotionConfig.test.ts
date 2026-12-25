import { describe, expect, it } from 'vitest';
import { DEFAULT_LABELS } from './labels';
import { DEFAULT_MOTION_CONFIG, sanitizeMotionConfig, tuningFor } from './MotionConfig';

describe('sanitizeMotionConfig', () => {
  it('엉뚱한 값은 기본값으로', () => {
    expect(sanitizeMotionConfig(null)).toEqual(DEFAULT_MOTION_CONFIG);
    const c = sanitizeMotionConfig({ modelUrl: 3, labels: { ready: '  ' }, homeX: 'a', sensitivity: '아무거나' });
    expect(c.modelUrl).toBe('');
    expect(c.labels).toEqual(DEFAULT_LABELS);
    expect(c.homeX).toBeNull();
    expect(c.sensitivity).toBe('normal');
  });

  it('올바른 값은 그대로 둔다', () => {
    const saved = {
      modelUrl: 'https://teachablemachine.withgoogle.com/models/abc/',
      cameraOnly: true,
      deviceId: 'cam1',
      deviceLabel: 'HD Webcam',
      homeX: 0.45,
      labels: { ready: '준비자세', backswing: 'back', follow: 'follow' },
      sensitivity: 'easy',
    };
    expect(sanitizeMotionConfig(saved)).toEqual(saved);
  });

  it('카메라만으로 하기 전에 저장한 설정도 읽는다', () => {
    expect(sanitizeMotionConfig({ modelUrl: 'https://a.example/m/' }).cameraOnly).toBe(false);
  });

  it('가장자리에 치우친 가운데 값은 버린다', () => {
    expect(sanitizeMotionConfig({ homeX: 0.05 }).homeX).toBeNull();
  });
});

describe('tuningFor', () => {
  it('쉽게일수록 낮은 확률도 받아 준다', () => {
    expect(tuningFor('easy').minProbability).toBeLessThan(tuningFor('normal').minProbability);
    expect(tuningFor('normal').minProbability).toBeLessThan(tuningFor('strict').minProbability);
    expect(tuningFor('easy').readyHoldMs).toBeLessThan(tuningFor('normal').readyHoldMs);
    expect(tuningFor('normal').readyHoldMs).toBeLessThan(tuningFor('strict').readyHoldMs);
  });

  it('깐깐하게는 관절 없이 모델이 본 것만 인정한다', () => {
    expect(tuningFor('easy').useJoints).toBe(true);
    expect(tuningFor('normal').useJoints).toBe(true);
    expect(tuningFor('strict').useJoints).toBe(false);
  });

  it('모델이 없으면 깐깐하게 해도 관절을 본다 — 볼 것이 그것뿐이다', () => {
    expect(tuningFor('strict', true)).toEqual({ ...tuningFor('strict'), useJoints: true });
  });
});
