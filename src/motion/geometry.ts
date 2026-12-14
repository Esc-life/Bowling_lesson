/**
 * 관절 좌표 → 게임 값(서는 위치, 파워) 계산. 순수 함수만 둔다.
 */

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

/** 몸이 던지는 자리(가운데)에서 어느 쪽으로 벗어났는가 */
export type Zone = 'left' | 'center' | 'right';

/**
 * 몸 중심 x → 구역 (조이스틱처럼 쓴다).
 *
 * 카메라 영상은 거울로 뒤집어 넣으므로(CameraFeed), 학생이 자기 왼쪽으로
 * 가면 이미지에서도 왼쪽(x 감소)이다. 학생은 큰 화면을 바라보고 서 있으니
 * 학생의 왼쪽 = 게임 화면 왼쪽이다.
 *
 * 경계에서 구역이 깜빡이지 않게 히스테리시스를 둔다: 옆 구역에 들어갈 때는
 * deadzone을 넘어야 하고, 가운데로 돌아올 때는 그 70% 안으로 들어와야 한다.
 */
export function zoneOf(centerX: number, homeX: number, deadzone: number, prev: Zone | null): Zone {
  const offset = centerX - homeX;
  const back = deadzone * 0.7;
  if (prev === 'left' && offset < -back) return 'left';
  if (prev === 'right' && offset > back) return 'right';
  if (offset <= -deadzone) return 'left';
  if (offset >= deadzone) return 'right';
  return 'center';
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
