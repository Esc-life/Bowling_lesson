/**
 * 관절 좌표 → 게임 값(서는 위치, 파워) 계산. 순수 함수만 둔다.
 *
 * 카메라는 한 대다. 학생 앞쪽에서 던지는 팔 쪽으로 30~45° 비켜 놓는다.
 * 그 자리에서 좌우 이동·백스윙·팔로스루가 모두 보인다. 아래 값들은 사람 모형
 * (어린이·어른)을 20~60° 카메라로 찍어 PoseNet이 읽은 관절과 맞춰 보고 정했다.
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
  if (kp === undefined || !(kp.score >= minScore)) return null;
  // 그래픽 장치가 잠깐 이상해지면 좌표가 NaN으로 온다. 한 번 섞이면 평균이 영영 NaN이 된다
  return Number.isFinite(kp.position.x) && Number.isFinite(kp.position.y) ? kp : null;
}

/**
 * 몸의 좌우 중심 (0~1, 이미지 폭 기준). 사람이 안 보이면 null.
 *
 * 엉덩이 두 점의 가운데가 가장 안정적이다. 팔은 스윙하며 크게 움직이고,
 * 발목은 책상 등에 가려지기 쉽다. 두 점이 다 보이는 쌍을 먼저 찾는다 —
 * 한쪽 점만 쓰면 몸 폭의 절반만큼 옆으로 밀려, 가만히 서 있는데도 옆으로
 * 비켜선 것처럼 보인다.
 */
export function bodyCenterX(frame: PoseFrame): number | null {
  if (frame.width <= 0) return null;
  const pairs = (['Hip', 'Shoulder', 'Ankle'] as const).map((part) =>
    [findKeypoint(frame.keypoints, `left${part}`), findKeypoint(frame.keypoints, `right${part}`)].filter(
      (p): p is Keypoint => p !== null,
    ),
  );
  const best = pairs.find((p) => p.length === 2) ?? pairs.find((p) => p.length === 1);
  if (best === undefined) return null;
  return best.reduce((s, p) => s + p.position.x, 0) / best.length / frame.width;
}

/** 몸이 던지는 자리(가운데)에서 어느 쪽으로 벗어났는가 */
export type Zone = 'left' | 'center' | 'right';

/**
 * 몸 중심 x → 구역 (조이스틱처럼 쓴다).
 *
 * 카메라 영상은 거울로 뒤집어 넣으므로(CameraFeed), 학생이 자기 왼쪽으로
 * 가면 이미지에서도 왼쪽(x 감소)이다. 카메라가 비스듬히 있어도 앞쪽에 있는
 * 한 방향은 그대로다. 학생은 큰 화면을 바라보고 서 있으니 학생의 왼쪽 =
 * 게임 화면 왼쪽이다.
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
 * 던지는 자리로 쓸 수 있는 위치인가. 너무 가장자리면 한쪽으로 비켜설 자리가
 * 없고, 옆으로 비켜선 몸이 화면 밖으로 잘린다.
 */
export function isHomeXValid(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0.25 && v <= 0.75;
}

/**
 * 비스듬한 카메라에서 팔의 앞뒤 움직임이 화면 가로로 줄어 보이는 비율.
 *
 * 카메라가 정면에서 θ만큼 비켜 있으면 앞뒤 거리는 sin θ배로 보인다.
 * 30~45°의 가운데인 37°를 기준으로 되돌린다(sin 37° ≈ 0.6). 30°나 45°에
 * 놓아도 팔 각도 오차는 5° 안팎이라 카메라를 정확히 재서 놓을 필요가 없다.
 */
const DIAGONAL_SHRINK = 0.6;

/** 던지는 팔이 어디에 있는가 */
export type ArmPose = {
  /** 아래로 늘어진 상태에서 올라간 각도. 90 = 어깨 높이, 180 = 머리 위로 똑바로 */
  deg: number;
  /** 손이 어깨보다 화면의 어느 쪽에 있는가. -1 = 왼쪽, 1 = 오른쪽 */
  toward: -1 | 1;
};

/**
 * 던지는 팔의 각도. 안 보이면 null.
 *
 * 거울 영상이라 PoseNet은 학생의 오른팔을 'left…'로 부른다. 대각선에서는
 * 두 팔이 다 보이므로 이걸 뒤집지 않으면 균형 잡는 반대 팔을 재게 된다.
 * 같은 이유로, 던지는 팔이 안 보일 때 반대 팔로 때우지 않는다.
 */
export function armPose(frame: PoseFrame, hand: Handedness): ArmPose | null {
  const side = hand === 'right' ? 'left' : 'right';
  const shoulder = findKeypoint(frame.keypoints, `${side}Shoulder`);
  const tip = findKeypoint(frame.keypoints, `${side}Wrist`) ?? findKeypoint(frame.keypoints, `${side}Elbow`);
  if (shoulder === null || tip === null) return null;
  const dx = (tip.position.x - shoulder.position.x) / DIAGONAL_SHRINK;
  const dy = tip.position.y - shoulder.position.y; // 이미지 y는 아래가 +
  const len = Math.hypot(dx, dy);
  if (len < 1e-6) return null;
  // 아래 방향 (0, 1)과의 각도
  return { deg: (Math.acos(clamp(dy / len, -1, 1)) * 180) / Math.PI, toward: dx < 0 ? -1 : 1 };
}

/** 두 손이 어디에 있는가. 길이는 모두 몸통(어깨~엉덩이) 길이 대비라 키나 거리와 상관없다 */
export type HandsPose = {
  /**
   * 두 손이 어깨보다 화면의 어느 쪽으로 나가 있는가 (- 왼쪽, + 오른쪽).
   *
   * 준비 자세에서는 두 손이 몸 앞에 있으므로 이 부호가 화면에서 '앞'이 어느
   * 쪽인지 알려 준다. 카메라가 학생의 오른쪽 앞이면 -, 왼쪽 앞이면 +이고 정면이면
   * 0에 가깝다. 두 팔을 평균하면 손을 가운데로 모은 만큼은 서로 지워진다.
   */
  lean: number;
  /** 두 손 사이의 거리 */
  gap: number;
  /** 더 낮은 손, 더 높은 손의 높이. 0 = 엉덩이, 1 = 어깨 */
  low: number;
  high: number;
  /** 코가 두 어깨 가운데보다 화면의 어느 쪽에 있는가 = 얼굴이 보는 쪽. 안 보이면 null */
  face: number | null;
};

/** 몸통이 거의 안 보일 만큼 작게 잡힌 장면에서 lean이 터무니없이 커지지 않게 한다 */
const MAX_LEAN = 1.5;

/** 두 손과 몸통이 다 보일 때만 잰다. 아니면 null */
export function handsPose(frame: PoseFrame): HandsPose | null {
  const [ls, rs, lw, rw, lh, rh] = [
    'leftShoulder',
    'rightShoulder',
    'leftWrist',
    'rightWrist',
    'leftHip',
    'rightHip',
  ].map((part) => findKeypoint(frame.keypoints, part)?.position);
  if (!ls || !rs || !lw || !rw || !lh || !rh) return null;
  const hipY = (lh.y + rh.y) / 2;
  const torso = hipY - (ls.y + rs.y) / 2;
  if (torso <= 0) return null;
  const heights = [(hipY - lw.y) / torso, (hipY - rw.y) / torso];
  const nose = findKeypoint(frame.keypoints, 'nose');
  return {
    lean: clamp((lw.x - ls.x + rw.x - rs.x) / 2 / torso, -MAX_LEAN, MAX_LEAN),
    gap: Math.hypot(lw.x - rw.x, lw.y - rw.y) / torso,
    low: Math.min(...heights),
    high: Math.max(...heights),
    face: nose === null ? null : (nose.position.x - (ls.x + rs.x) / 2) / torso,
  };
}

/** 코가 이만큼은 비켜 있어야 얼굴이 그쪽을 본다고 믿는다. 카메라를 마주 보면 0에 가깝다 */
const FACE_TURN = 0.05;

/**
 * 두 손이 얼굴이 보는 쪽과 반대로 나가 있는가 = 뒷짐을 지고 섰는가(열중쉬어).
 *
 * 손만 보면 준비 자세와 똑같다 — 두 손이 모여 몸 한쪽으로 나가 있다. 이걸 준비
 * 자세로 치면 앞뒤를 거꾸로 배워서 제대로 던져도 못 알아본다.
 */
export function isBehindBack({ lean, face }: HandsPose): boolean {
  return face !== null && face * Math.sign(lean) < -FACE_TURN;
}

/** 팔 높이 → 파워 매핑 범위. low 이하면 최저 파워, high 이상이면 최대 파워 */
export const SWING_POWER = {
  /** 아무리 작게 해도 공이 핀까지는 가게 하는 바닥 */
  minPower: 0.3,
  /** 백스윙: 어깨 높이(90°)까지 들면 거의 최대 */
  backswing: { lowDeg: 25, highDeg: 95 },
  /** 팔로스루: 가슴 앞(80°)이면 최저, 머리 위로 똑바로(170°)면 최대 */
  follow: { lowDeg: 80, highDeg: 170 },
} as const;

/** 사람 어깨로는 팔을 뒤로 이보다 높이 들 수 없다 */
export const MAX_BACKSWING_DEG = 130;

function raiseToPower(deg: number, range: { lowDeg: number; highDeg: number }): number {
  const f = clamp((deg - range.lowDeg) / (range.highDeg - range.lowDeg), 0, 1);
  return SWING_POWER.minPower + (1 - SWING_POWER.minPower) * f;
}

/**
 * 백스윙·팔로스루에서 팔이 올라간 최고 높이 → 파워 (0~1). 둘 다 못 쟀으면 null.
 *
 * 두 동작 중 더 세게 나온 쪽을 쓴다. 카메라 반대쪽 팔로 던지는 왼손잡이는
 * 백스윙이 몸에 가려 낮게 읽히는데, 팔로스루는 잘 보인다. 팔로스루는 원래
 * 백스윙보다 팔이 높이 올라가는 동작이라 눈금을 따로 둔다 — 각도만 놓고
 * 비교하면 누구나 센 공이 돼 버린다.
 */
export function swingPower(backswingDeg: number | null, followDeg: number | null): number | null {
  const powers: number[] = [];
  if (backswingDeg !== null) powers.push(raiseToPower(backswingDeg, SWING_POWER.backswing));
  if (followDeg !== null) powers.push(raiseToPower(followDeg, SWING_POWER.follow));
  return powers.length === 0 ? null : Math.max(...powers);
}
