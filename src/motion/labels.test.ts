import { describe, expect, it } from 'vitest';
import { completeLabels, matchLabels, sameLabel } from './labels';

describe('sameLabel', () => {
  it('띄어쓰기·대소문자·한글 저장 방식(NFC/NFD)을 따지지 않는다', () => {
    expect(sameLabel('팔로 스루', '팔로스루')).toBe(true);
    expect(sameLabel('Back Swing', 'backswing')).toBe(true);
    expect(sameLabel('준비'.normalize('NFD'), '준비')).toBe(true);
    expect(sameLabel('준비', '백스윙')).toBe(false);
  });
});

describe('matchLabels', () => {
  it('안내한 이름은 순서와 상관없이 찾는다', () => {
    expect(matchLabels(['기타', '팔로스루', '백스윙', '준비'])).toEqual({
      ready: '준비',
      backswing: '백스윙',
      follow: '팔로스루',
    });
  });

  it('흔한 다른 표기와 영어 이름도 알아본다', () => {
    expect(completeLabels(matchLabels(['준비 자세', '백 스윙', '팔로우 스루', '배경']))).toEqual({
      ready: '준비 자세',
      backswing: '백 스윙',
      follow: '팔로우 스루',
    });
    expect(completeLabels(matchLabels(['Ready', 'Back', 'Follow Through', 'background']))).toEqual({
      ready: 'Ready',
      backswing: 'Back',
      follow: 'Follow Through',
    });
  });

  it('못 알아보거나 후보가 둘이면 비워 둔다 — 사람이 고르게', () => {
    expect(matchLabels(['Class 1', 'Class 2', 'Class 3', 'Class 4'])).toEqual({
      ready: null,
      backswing: null,
      follow: null,
    });
    const two = matchLabels(['준비1', '준비2', '백스윙', '팔로스루']);
    expect(two.ready).toBeNull();
    expect(two.backswing).toBe('백스윙');
    expect(completeLabels(two)).toBeNull();
  });

  it('지난번에 고른 이름이 모델에 있으면 그대로 쓴다', () => {
    const saved = { ready: 'Class 1', backswing: 'Class 3', follow: 'Class 2' };
    expect(completeLabels(matchLabels(['Class 1', 'Class 2', 'Class 3', 'Class 4'], saved))).toEqual(saved);
    // 다른 모델로 바꿨으면 저장된 이름은 버리고 새로 찾는다
    expect(completeLabels(matchLabels(['준비', '백스윙', '팔로스루', '기타'], saved))?.ready).toBe('준비');
  });
});
