/**
 * 관절 좌표 → 게임 값(서는 위치, 파워) 계산. 순수 함수만 둔다.
 */

import { THROW } from '../config';
import type { Handedness } from '../rules/pinLayout';
import { clamp } from '../util/random';
import type { Keypoint, PoseFrame } from './types';

/** 이 점수보다 낮은 관절은 믿지 않는다 */
export const MIN_KEYPOINT_SCORE = 0.3;

export function findKeypoint(
  keypoints: readonly Keypoint[],
  part: string,
  minScore = MIN_KEYPOINT_SCORE,
): Keypoint | null {
  const kp = keypoints.find((k) => k.part === part);
  return kp !== undefined && kp.score >= minScore ? kp : null;
}

/**
 * 몸의 좌우 중심 (0~1, 이미지 폭 기준).
 *
 * 엉덩이 두 점의 가운데가 가장 안정적이다. 팔은 스윙하며 크게 움직이고,
 * 발목은 책상 등에 가려지기 쉽다. 엉덩이가 안 보이면 발목, 그다음 어깨로
 * 물러선다. 한쪽만 보이면 그 한 점을 쓴다.
 */
export function bodyCenterX(frame: PoseFrame): number | null {
  const pairs: [string, string][] = [
    ['leftHip', 'rightHip'],
    ['leftAnkle', 'rightAnkle'],
    ['leftShoulder', 'rightShoulder'],
  ];
  for (const [a, b] of pairs) {
    const pa = findKeypoint(frame.keypoints, a);
    const pb = findKeypoint(frame.keypoints, b);
    const xs = [pa, pb].filter((p): p is Keypoint => p !== null).map((p) => p.position.x);
    if (xs.length > 0 && frame.width > 0) {
      const mean = xs.reduce((s, x) => s + x, 0) / xs.length;
      return mean / frame.width;
    }
  }
  return null;
}

/**
 * 위치 보정값: 학생이 레인의 왼쪽 끝·오른쪽 끝에 섰을 때 잰 몸 중심 x.
 *
 * "레인 왼쪽"은 큰 화면을 바라보는 학생 기준의 왼쪽이다. 정면 카메라는
 * 학생을 마주 보므로 화면이 좌우로 뒤집혀 보이지만, 양 끝을 직접 재서
 * 보간하면 거울상인지 아닌지를 따질 필요가 없다.
 */
export type Calibration = { leftX: number; rightX: number };

/** 보정값이 쓸 만한가 — 두 끝이 너무 붙어 있으면 작은 흔들림이 큰 이동이 된다 */
export function isCalibrationValid(c: Calibration | null): c is Calibration {
  return c !== null && Number.isFinite(c.leftX) && Number.isFinite(c.rightX) && Math.abs(c.rightX - c.leftX) >= 0.1;
}

/**
 * 몸 중심 x → 파울라인 위 시작 위치(m).
 *
 * 왼쪽 끝 = +maxStartX (월드 +X가 화면 왼쪽), 오른쪽 끝 = -maxStartX.
 * 범위 밖에 서면 끝 값에 붙는다.
 */
export function centerToStartX(centerX: number, c: Calibration): number {
  const f = clamp((centerX - c.leftX) / (c.rightX - c.leftX), 0, 1);
  return THROW.maxStartX * (1 - 2 * f);
}

/**
 * 던지는 팔이 아래로 늘어진 상태에서 얼마나 올라갔는가 (도).
 *
 * 0° = 팔이 수직으로 늘어짐, 90° = 어깨 높이, 180° = 머리 위로 똑바로.
 * 앞뒤 방향은 따지지 않는다 — 측면 카메라가 학생의 어느 쪽에 있든,
 * 영상이 거울상이든 같은 값이 나온다.
 *
 * 던지는 손의 관절이 안 보이면 반대 팔을 쓴다. 측면에서는 PoseNet이
 * 왼쪽·오른쪽을 자주 바꿔 붙이기 때문이다.
 */
export function armRaiseDeg(frame: PoseFrame, hand: Handedness): number | null {
  const sides = hand === 'right' ? ['right', 'left'] : ['left', 'right'];
  for (const side of sides) {
    const shoulder = findKeypoint(frame.keypoints, `${side}Shoulder`);
    const wrist =
      findKeypoint(frame.keypoints, `${side}Wrist`) ?? findKeypoint(frame.keypoints, `${side}Elbow`);
    if (shoulder === null || wrist === null) continue;
    const dx = wrist.position.x - shoulder.position.x;
    const dy = wrist.position.y - shoulder.position.y; // 이미지 y는 아래가 +
    const len = Math.hypot(dx, dy);
    if (len < 1e-6) continue;
    // 아래 방향 (0, 1)과의 각도
    return (Math.acos(clamp(dy / len, -1, 1)) * 180) / Math.PI;
  }
  return null;
}

/** 백스윙 높이 → 파워 매핑 범위 */
export const BACKSWING_POWER = {
  /** 이 각도 이하로만 올리면 최저 파워 */
  lowDeg: 30,
  /** 이 각도 이상 올리면 최대 파워 (어깨보다 조금 위) */
  highDeg: 110,
  /** 아무리 작게 해도 공이 핀까지는 가게 하는 바닥 */
  minPower: 0.3,
} as const;

/**
 * 백스윙 최고 높이 → 파워 (0~1).
 *
 * 실제 볼링에서 공의 속도는 진자처럼 백스윙 높이에서 나온다. 어깨 높이(90°)면
 * 0.8 남짓, 그보다 높이 올려야 최대다.
 */
export function backswingToPower(deg: number): number {
  const { lowDeg, highDeg, minPower } = BACKSWING_POWER;
  const f = clamp((deg - lowDeg) / (highDeg - lowDeg), 0, 1);
  return minPower + (1 - minPower) * f;
}
