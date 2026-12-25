import { describe, expect, it } from 'vitest';
import type { Handedness } from '../rules/pinLayout';
import { MotionMachine, type MotionEvent } from './MotionMachine';
import { readLabels, readWeightsPath, simulatePose } from './PoseClassifier';

describe('readLabels', () => {
  it('포즈 모델이면 클래스 이름을 돌려준다', () => {
    const meta = { packageName: '@teachablemachine/pose', labels: ['준비', '기타'] };
    expect(readLabels(JSON.stringify(meta))).toEqual(['준비', '기타']);
  });

  it('이미지·소리 프로젝트로 만든 모델은 포즈 프로젝트로 만들라고 알려 준다', () => {
    const image = { packageName: '@teachablemachine/image', labels: ['준비'] };
    expect(() => readLabels(JSON.stringify(image))).toThrow('포즈 프로젝트');
    expect(() => readLabels(JSON.stringify({ wordLabels: 3 }))).toThrow('포즈 프로젝트');
  });

  it('모델이 아닌 웹페이지면 링크를 확인하라고 알려 준다', () => {
    expect(() => readLabels('<!doctype html><html></html>')).toThrow('모델 링크가 아니에요');
  });
});

describe('readWeightsPath', () => {
  it('가중치 파일 이름을 찾는다', () => {
    expect(readWeightsPath(JSON.stringify({ weightsManifest: [{ paths: ['weights.bin'] }] }))).toBe('weights.bin');
  });

  it('모양이 다르면 거절한다', () => {
    expect(() => readWeightsPath('{}')).toThrow();
    expect(() => readWeightsPath(JSON.stringify({ weightsManifest: [{ paths: ['a', 'b'] }] }))).toThrow();
  });
});

describe('키보드 시험', () => {
  /** 키를 차례로 누르고 있는다 (null = 손을 뗌). 초당 15장 */
  function press(hand: Handedness, ...keys: ['1' | '2' | '3' | null, number][]): MotionEvent[] {
    const m = new MotionMachine();
    m.hand = hand;
    m.arm();
    const events: MotionEvent[] = [];
    let t = 0;
    for (const [key, ms] of keys) {
      for (const from = t; t < from + ms; t += 66) {
        events.push(...m.push({ ...simulatePose(key, t - from, hand), width: 320, height: 320, t }));
      }
    }
    return events;
  }
  const powerOf = (events: MotionEvent[]): number | undefined =>
    events.flatMap((e) => (e.type === 'throw' ? [e.power] : []))[0];

  it.each(['right', 'left'] as const)('%s손: 1 → 2 → 3으로 던져지고, 2를 오래 누를수록 세다', (hand) => {
    const short = press(hand, [null, 600], ['1', 900], ['2', 300], ['3', 400]);
    expect(short.map((e) => e.type)).toEqual(['locked', 'backswing', 'throw']);
    const long = press(hand, [null, 600], ['1', 900], ['2', 1000], ['3', 400]);
    expect(powerOf(short)).toBeLessThan(0.7);
    expect(powerOf(long)).toBeGreaterThan(0.9);
  });

  it.each(['right', 'left'] as const)('%s손: 2를 건너뛰면 던져지지 않는다', (hand) => {
    const events = press(hand, [null, 600], ['1', 900], [null, 900], ['3', 900]);
    expect(events.map((e) => e.type)).toEqual(['locked']);
  });
});
