import { describe, expect, it } from 'vitest';
import {
  armRaiseDeg,
  backswingToPower,
  bodyCenterX,
  zoneOf,
} from './geometry';
import type { Keypoint, PoseFrame } from './types';

function kp(part: string, x: number, y: number, score = 0.9): Keypoint {
  return { part, score, position: { x, y } };
}

function frame(keypoints: Keypoint[]): PoseFrame {
  return { classes: [], keypoints, width: 200, height: 200, t: 0 };
}

describe('bodyCenterX', () => {
  it('엉덩이 두 점의 가운데를 이미지 폭으로 나눈다', () => {
    expect(bodyCenterX(frame([kp('leftHip', 80, 100), kp('rightHip', 120, 100)]))).toBeCloseTo(0.5);
  });

  it('엉덩이가 안 보이면 발목으로 물러선다', () => {
    const f = frame([kp('leftHip', 0, 0, 0.1), kp('leftAnkle', 40, 190), kp('rightAnkle', 60, 190)]);
    expect(bodyCenterX(f)).toBeCloseTo(0.25);
  });

  it('아무 관절도 없으면 null', () => {
    expect(bodyCenterX(frame([]))).toBeNull();
  });
});

describe('zoneOf', () => {
  it('가운데 근처는 center, 벗어나면 그쪽', () => {
    expect(zoneOf(0.5, 0.5, 0.12, null)).toBe('center');
    expect(zoneOf(0.3, 0.5, 0.12, null)).toBe('left');
    expect(zoneOf(0.7, 0.5, 0.12, null)).toBe('right');
  });

  it('경계에서는 직전 구역을 유지한다 (깜빡임 방지)', () => {
    // 0.4 = 가운데에서 0.10 — deadzone(0.12)보다 안쪽이지만 복귀 기준(0.084)보다는 바깥
    expect(zoneOf(0.4, 0.5, 0.12, 'left')).toBe('left');
    expect(zoneOf(0.4, 0.5, 0.12, 'center')).toBe('center');
    expect(zoneOf(0.45, 0.5, 0.12, 'left')).toBe('center');
  });
});

describe('armRaiseDeg', () => {
  it('늘어진 팔은 0°, 어깨 높이는 90°, 머리 위는 180°', () => {
    const sh = kp('rightShoulder', 100, 100);
    expect(armRaiseDeg(frame([sh, kp('rightWrist', 100, 160)]), 'right')).toBeCloseTo(0);
    expect(armRaiseDeg(frame([sh, kp('rightWrist', 40, 100)]), 'right')).toBeCloseTo(90);
    expect(armRaiseDeg(frame([sh, kp('rightWrist', 160, 100)]), 'right')).toBeCloseTo(90);
    expect(armRaiseDeg(frame([sh, kp('rightWrist', 100, 40)]), 'right')).toBeCloseTo(180);
  });

  it('던지는 팔이 안 보이면 반대 팔을 쓴다', () => {
    const f = frame([kp('leftShoulder', 100, 100), kp('leftWrist', 40, 100)]);
    expect(armRaiseDeg(f, 'right')).toBeCloseTo(90);
  });

  it('관절이 없으면 null', () => {
    expect(armRaiseDeg(frame([]), 'right')).toBeNull();
  });
});

describe('backswingToPower', () => {
  it('낮으면 최저 파워, 높으면 1, 그 사이는 단조 증가', () => {
    expect(backswingToPower(0)).toBeCloseTo(0.3);
    expect(backswingToPower(180)).toBeCloseTo(1);
    expect(backswingToPower(90)).toBeGreaterThan(backswingToPower(60));
    expect(backswingToPower(90)).toBeGreaterThan(0.7);
  });
});
