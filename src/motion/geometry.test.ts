import { describe, expect, it } from 'vitest';
import { armPose, bodyCenterX, handsPose, isBehindBack, isHomeXValid, swingPower, zoneOf } from './geometry';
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

  it('엉덩이가 한쪽만 보이면 두 점이 다 보이는 어깨·발목을 먼저 쓴다', () => {
    const f = frame([
      kp('leftHip', 120, 100),
      kp('rightHip', 80, 100, 0.1),
      kp('leftShoulder', 118, 50),
      kp('rightShoulder', 82, 50),
    ]);
    expect(bodyCenterX(f)).toBeCloseTo(0.5);
    const ankles = frame([kp('leftHip', 0, 0, 0.1), kp('leftAnkle', 40, 190), kp('rightAnkle', 60, 190)]);
    expect(bodyCenterX(ankles)).toBeCloseTo(0.25);
  });

  it('쌍이 하나도 없으면 한 점이라도 쓴다', () => {
    expect(bodyCenterX(frame([kp('leftHip', 120, 100)]))).toBeCloseTo(0.6);
  });

  it('아무 관절도 없으면 null', () => {
    expect(bodyCenterX(frame([]))).toBeNull();
  });

  it('좌표나 점수가 숫자가 아닌 관절은 안 보이는 것으로 친다', () => {
    const shoulders = [kp('leftShoulder', 80, 50), kp('rightShoulder', 120, 50)];
    expect(bodyCenterX(frame([kp('leftHip', NaN, 100), kp('rightHip', 20, 100), ...shoulders]))).toBeCloseTo(0.5);
    expect(bodyCenterX(frame([kp('leftHip', 20, 100, NaN), kp('rightHip', 20, 100), ...shoulders]))).toBeCloseTo(0.5);
    expect(bodyCenterX(frame([kp('leftHip', NaN, NaN)]))).toBeNull();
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

describe('isHomeXValid', () => {
  it('화면 가장자리와 엉뚱한 값은 받지 않는다', () => {
    expect(isHomeXValid(0.5)).toBe(true);
    expect(isHomeXValid(0.1)).toBe(false);
    expect(isHomeXValid(0.9)).toBe(false);
    expect(isHomeXValid(null)).toBe(false);
    expect(isHomeXValid(Number.NaN)).toBe(false);
  });
});

describe('armPose', () => {
  const shoulder = kp('leftShoulder', 100, 100);

  it('늘어진 팔은 0°, 어깨 높이는 90°, 머리 위는 180°', () => {
    expect(armPose(frame([shoulder, kp('leftWrist', 100, 160)]), 'right')?.deg).toBeCloseTo(0);
    expect(armPose(frame([shoulder, kp('leftWrist', 60, 100)]), 'right')?.deg).toBeCloseTo(90);
    expect(armPose(frame([shoulder, kp('leftWrist', 140, 100)]), 'right')?.deg).toBeCloseTo(90);
    expect(armPose(frame([shoulder, kp('leftWrist', 100, 40)]), 'right')?.deg).toBeCloseTo(180);
  });

  it('대각선 카메라에서 줄어 보이는 앞뒤 움직임을 되돌린다', () => {
    // 실제로 45° 든 팔은 가로가 60%만 보인다
    const wrist = kp('leftWrist', 100 + 0.6 * 40, 140);
    expect(armPose(frame([shoulder, wrist]), 'right')?.deg).toBeCloseTo(45);
  });

  it('거울 영상이라 오른손잡이의 팔은 left…, 왼손잡이의 팔은 right…로 온다', () => {
    const f = frame([
      shoulder,
      kp('leftWrist', 100, 160), // 오른팔은 늘어뜨리고
      kp('rightShoulder', 60, 100),
      kp('rightWrist', 60, 40), // 왼팔은 머리 위로
    ]);
    expect(armPose(f, 'right')?.deg).toBeCloseTo(0);
    expect(armPose(f, 'left')?.deg).toBeCloseTo(180);
  });

  it('손목이 가려지면 팔꿈치로 재고, 던지는 팔이 안 보이면 반대 팔로 때우지 않는다', () => {
    const elbowOnly = frame([shoulder, kp('leftWrist', 0, 0, 0.1), kp('leftElbow', 100, 60)]);
    expect(armPose(elbowOnly, 'right')?.deg).toBeCloseTo(180);
    const otherArm = frame([kp('rightShoulder', 60, 100), kp('rightWrist', 60, 40)]);
    expect(armPose(otherArm, 'right')).toBeNull();
    expect(armPose(frame([]), 'right')).toBeNull();
  });
});

describe('handsPose', () => {
  /** 어깨 두 점 아래로 몸통 100px. 두 손은 어깨에서 (왼쪽 점, 오른쪽 점)만큼 옆, 높이 y에 있다 */
  const body = (left: number, right: number, y = 90): PoseFrame =>
    frame([
      kp('leftShoulder', 120, 50),
      kp('rightShoulder', 80, 50),
      kp('leftHip', 115, 150),
      kp('rightHip', 85, 150),
      kp('leftWrist', 120 + left, y),
      kp('rightWrist', 80 + right, y),
    ]);

  it('두 손이 나가 있는 쪽을 몸통 길이 대비로 알려 준다', () => {
    expect(handsPose(body(-40, -40))!.lean).toBeCloseTo(-0.4);
    expect(handsPose(body(40, 40))!.lean).toBeCloseTo(0.4);
  });

  it('손을 가운데로 모은 만큼은 지워진다 — 정면에서는 0에 가깝다', () => {
    expect(handsPose(body(-20, 20))!.lean).toBeCloseTo(0);
    expect(handsPose(body(-20 - 30, 20 - 30))!.lean).toBeCloseTo(-0.3);
  });

  it('손 사이의 거리와 높이(엉덩이 0, 어깨 1)를 잰다', () => {
    const h = handsPose(body(-20, 10, 100))!;
    expect(h.gap).toBeCloseTo(0.1);
    expect(h.low).toBeCloseTo(0.5);
    expect(h.high).toBeCloseTo(0.5);
  });

  it('몸통이 거의 안 보여도 터무니없이 큰 값이 되지 않는다', () => {
    const flat = frame([
      kp('leftShoulder', 120, 149),
      kp('rightShoulder', 80, 149),
      kp('leftHip', 115, 150),
      kp('rightHip', 85, 150),
      kp('leftWrist', 60, 120),
      kp('rightWrist', 20, 120),
    ]);
    expect(handsPose(flat)!.lean).toBe(-1.5);
  });

  it('손이 얼굴이 보는 쪽과 반대에 있으면 뒷짐이다', () => {
    const withNose = (hands: number, nose: number): PoseFrame => {
      const f = body(hands, hands);
      return { ...f, keypoints: [...f.keypoints, kp('nose', 100 + nose, 30)] };
    };
    expect(isBehindBack(handsPose(withNose(40, -15))!)).toBe(true);
    expect(isBehindBack(handsPose(withNose(-40, 15))!)).toBe(true);
    expect(isBehindBack(handsPose(withNose(-40, -15))!)).toBe(false);
    // 카메라를 마주 보고 있거나 코가 안 보이면 어느 쪽인지 모른다
    expect(isBehindBack(handsPose(withNose(40, -2))!)).toBe(false);
    expect(isBehindBack(handsPose(body(40, 40))!)).toBe(false);
  });

  it('한 손이라도 안 보이면 null', () => {
    const f = body(-40, -40);
    expect(handsPose({ ...f, keypoints: f.keypoints.filter((k) => k.part !== 'rightWrist') })).toBeNull();
  });
});

describe('swingPower', () => {
  it('높이 들수록 세고, 0.3과 1 사이에 머문다', () => {
    expect(swingPower(0, null)).toBeCloseTo(0.3);
    expect(swingPower(120, null)).toBeCloseTo(1);
    expect(swingPower(80, null)!).toBeGreaterThan(swingPower(50, null)!);
    expect(swingPower(null, 60)).toBeCloseTo(0.3);
    expect(swingPower(null, 180)).toBeCloseTo(1);
  });

  it('둘 중 세게 나온 쪽을 쓴다. 팔로스루는 눈금이 따로라 어깨 높이여도 약하다', () => {
    expect(swingPower(95, 90)).toBeCloseTo(1);
    expect(swingPower(10, 90)!).toBeLessThan(0.4);
    expect(swingPower(10, 160)!).toBeGreaterThan(0.9);
  });

  it('둘 다 못 쟀으면 null', () => {
    expect(swingPower(null, null)).toBeNull();
  });
});
