/**
 * 몸 동작 → 투구 값 (자동 인식 모드).
 *
 * 카메라가 찾아 준 관절 좌표(어깨·손목)만 받아서 투구 값을 계산한다.
 * 카메라도 MediaPipe도 Three.js도 모르는 순수한 계산이라 테스트로 고정해 둘 수
 * 있다 (`PoseGesture.test.ts`). 실제 카메라 연결은 `ui/MotionPanel.ts`가 한다.
 *
 * 동작 약속 (초등학생 기준 — 한 번 보여 주면 따라 할 수 있어야 한다)
 *  1. 팔을 아래로 내리고 잠깐 기다린다 → "준비"
 *  2. 그 팔을 어깨 높이까지 휘둘러 올린다 → 공을 놓은 것 (던지기)
 *     - 빨리 휘두를수록 세게 (내린 팔 → 어깨까지 걸린 시간)
 *     - 놓는 순간 손이 같은 쪽 어깨보다 오른쪽이면 오른쪽으로, 왼쪽이면 왼쪽으로 (방향)
 *  3. 휘두르기 전에 몸(어깨선)을 기울여 두면 그쪽으로 휜다 (회전)
 *  4. 옆으로 걸어가면 파울라인 위 서는 위치(공을 놓는 지점)가 따라 움직인다
 *
 * 좌표 약속: x는 "거울 화면" 기준 (사람 자신의 오른쪽 = 화면 오른쪽), y는 위→아래,
 * 둘 다 0~1로 정규화. left/right는 사람 몸 기준(해부학적 좌우)이다.
 * 결과 값도 전부 "화면 오른쪽이 +"로 낸다 — 게임 좌표(월드 +X = 화면 왼쪽)로
 * 바꾸는 것은 `gestureToThrow()`/`standDeltaToWorld()` 한 곳에서만 한다.
 */

import { DIFFICULTY, MOTION, THROW, type DifficultyName } from '../config';
import { clamp } from '../util/random';

export type PosePoint = { x: number; y: number; visibility: number };

export type PoseFrame = {
  /** ms (performance.now 기준) */
  t: number;
  leftShoulder: PosePoint;
  rightShoulder: PosePoint;
  leftWrist: PosePoint;
  rightWrist: PosePoint;
};

export type GestureStatus =
  /** 사람이 안 보인다 (어깨가 안 잡힘) */
  | 'noPerson'
  /** 너무 멀다 */
  | 'tooFar'
  /** 팔을 내려야 준비가 된다 */
  | 'armUp'
  /** 준비 완료 — 휘두르면 던져진다 */
  | 'ready'
  /** 휘두르는 중 */
  | 'swinging';

export type GestureThrow = {
  /** 0~1 */
  power: number;
  /** -1~1, + = 화면 오른쪽으로 */
  aim: number;
  /** -1~1, + = 화면 오른쪽으로 휜다 */
  lean: number;
  side: 'left' | 'right';
  swingMs: number;
};

/** 화면에 안내선을 그릴 때 쓰는 높이 (0~1, 화면 위→아래) */
export type GestureGuide = {
  shoulderY: number;
  /** 손목이 이 선보다 아래면 "팔을 내렸다" */
  readyY: number;
  /** 손목이 이 선까지 올라오면 던진다 */
  releaseY: number;
};

export type GestureOutput = {
  status: GestureStatus;
  /** 지금 몸 기울기 (-1~1, + = 화면 오른쪽으로 기울임) */
  lean: number;
  /**
   * 이번 프레임에 서는 위치를 옮길 양. + = 화면 오른쪽.
   * 1이면 가운데→끝(THROW.maxStartX)만큼. 대부분의 프레임은 0이다.
   */
  standDelta: number;
  /** 이번 프레임에 던졌으면 그 값 */
  throw: GestureThrow | null;
  /** 팔을 올리긴 했는데 너무 느려서 던지기로 치지 않았다 (안내용, 한 번만 true) */
  tooSlow: boolean;
  guide: GestureGuide | null;
};

export type GestureTuning = { [K in keyof typeof MOTION]: number };

type WristTrack = {
  /** 팔을 내린 상태가 시작된 시각 (내린 상태가 아니면 null) */
  downSince: number | null;
  /** 마지막으로 팔이 내려가 있던 시각 */
  lastDownT: number | null;
  /** 준비 완료 (팔을 충분히 오래 내렸다) */
  armed: boolean;
  /** 내린 영역을 벗어나 휘두르는 중 */
  swinging: boolean;
  /** 팔이 마지막으로 내려가 있던 순간의 몸 기울기 — 휘두르면서 생기는 기울기는 무시한다 */
  leanAtDown: number;
};

const freshTrack = (): WristTrack => ({
  downSince: null,
  lastDownT: null,
  armed: false,
  swinging: false,
  leanAtDown: 0,
});

/** 데드존을 뺀 나머지를 0~1로 다시 편다 (부호 유지) */
export function applyDeadZone(value: number, deadZone: number): number {
  const mag = Math.abs(value);
  if (mag <= deadZone) return 0;
  return Math.sign(value) * clamp((mag - deadZone) / (1 - deadZone), 0, 1);
}

export class PoseGesture {
  private readonly tune: GestureTuning;
  private readonly tracks: Record<'left' | 'right', WristTrack> = {
    left: freshTrack(),
    right: freshTrack(),
  };
  private smoothedLean = 0;
  private smoothedMidX: number | null = null;
  private standAnchor: number | null = null;

  constructor(tuning: Partial<GestureTuning> = {}) {
    this.tune = { ...MOTION, ...tuning };
  }

  /** 진행 중이던 준비·휘두르기를 버린다 (다시 팔을 내려야 던질 수 있다) */
  reset(): void {
    this.tracks.left = freshTrack();
    this.tracks.right = freshTrack();
    this.standAnchor = this.smoothedMidX;
  }

  update(frame: PoseFrame | null): GestureOutput {
    const tune = this.tune;
    const idle = (status: GestureStatus): GestureOutput => {
      // 사람을 놓치면 처음부터 — 다시 나타났을 때 위치가 튀지 않게 기준점도 버린다
      this.tracks.left = freshTrack();
      this.tracks.right = freshTrack();
      this.smoothedMidX = null;
      this.standAnchor = null;
      return { status, lean: 0, standDelta: 0, throw: null, tooSlow: false, guide: null };
    };

    if (frame === null) return idle('noPerson');
    const ls = frame.leftShoulder;
    const rs = frame.rightShoulder;
    if (ls.visibility < tune.minVisibility || rs.visibility < tune.minVisibility) {
      return idle('noPerson');
    }

    const shoulderWidth = Math.hypot(rs.x - ls.x, rs.y - ls.y);
    if (shoulderWidth < tune.minShoulderWidth) return idle('tooFar');

    const shoulderY = (ls.y + rs.y) / 2;
    const midX = (ls.x + rs.x) / 2;
    const t = frame.t;
    const a = tune.smoothing;

    // ---- 몸 기울기 (회전) ----
    // 화면 오른쪽 어깨가 내려가면(y가 커지면) 오른쪽으로 기울인 것 → +
    const screenLeft = ls.x <= rs.x ? ls : rs;
    const screenRight = ls.x <= rs.x ? rs : ls;
    const tiltDeg =
      (Math.atan2(screenRight.y - screenLeft.y, screenRight.x - screenLeft.x) * 180) / Math.PI;
    const leanRaw =
      Math.sign(tiltDeg) *
      clamp(
        (Math.abs(tiltDeg) - tune.leanDeadZoneDeg) / (tune.fullLeanDeg - tune.leanDeadZoneDeg),
        0,
        1,
      );
    this.smoothedLean += (leanRaw - this.smoothedLean) * a;

    // ---- 서는 위치 ----
    this.smoothedMidX = this.smoothedMidX === null ? midX : this.smoothedMidX + (midX - this.smoothedMidX) * a;

    const guide: GestureGuide = {
      shoulderY,
      readyY: shoulderY + tune.armDownDepth * shoulderWidth,
      releaseY: shoulderY - tune.releaseHeight * shoulderWidth,
    };

    // ---- 손목 (준비 → 휘두르기 → 놓기) ----
    let thrown: GestureThrow | null = null;
    let tooSlow = false;

    for (const side of ['left', 'right'] as const) {
      const track = this.tracks[side];
      const wrist = side === 'left' ? frame.leftWrist : frame.rightWrist;
      const shoulder = side === 'left' ? ls : rs;
      const visible = wrist.visibility >= tune.minVisibility;
      // 팔을 내리면 손이 화면 밖으로 나가는 일이 많다(노트북 웹캠). 어깨는 보이는데
      // 손목이 안 보이면 내린 것으로 친다.
      const isDown = !visible || wrist.y >= guide.readyY;

      if (isDown) {
        if (track.downSince === null) track.downSince = t;
        track.lastDownT = t;
        track.swinging = false;
        track.leanAtDown = this.smoothedLean;
        if (t - track.downSince >= tune.readyHoldMs) track.armed = true;
        continue;
      }

      track.downSince = null;
      if (!track.armed || track.lastDownT === null) continue;
      track.swinging = true;

      const swingMs = t - track.lastDownT;
      if (wrist.y <= guide.releaseY) {
        // 어깨 높이까지 올라왔다 = 공을 놓았다
        track.armed = false;
        track.swinging = false;
        if (swingMs > tune.maxSwingMs) {
          tooSlow = true;
          continue;
        }
        const speed = clamp(
          (tune.slowSwingMs - swingMs) / (tune.slowSwingMs - tune.fastSwingMs),
          0,
          1,
        );
        const power = tune.minPower + (1 - tune.minPower) * speed;
        const offset = (wrist.x - shoulder.x) / shoulderWidth;
        const aim = applyDeadZone(clamp(offset / tune.fullAimOffset, -1, 1), tune.aimDeadZone);
        const candidate: GestureThrow = { power, aim, lean: track.leanAtDown, side, swingMs };
        // 두 손이 같은 프레임에 올라오면 더 빨리 휘두른 쪽
        if (thrown === null || candidate.swingMs < thrown.swingMs) thrown = candidate;
      } else if (swingMs > tune.maxSwingMs) {
        // 어깨까지 오지 못하고 시간이 지났다 — 그냥 손을 든 것
        track.armed = false;
        track.swinging = false;
        tooSlow = true;
      }
    }

    let standDelta = 0;
    if (thrown !== null) {
      // 한 번 던지면 두 팔 모두 다시 내려야 한다. 던지면서 몸이 움직인 만큼
      // 서는 위치가 따라가지 않게 기준점도 지금 위치로 옮긴다.
      this.tracks.left = freshTrack();
      this.tracks.right = freshTrack();
      this.standAnchor = this.smoothedMidX;
      tooSlow = false;
    } else if (!this.tracks.left.swinging && !this.tracks.right.swinging) {
      if (this.standAnchor === null) {
        this.standAnchor = this.smoothedMidX;
      } else {
        const diff = this.smoothedMidX - this.standAnchor;
        if (Math.abs(diff) >= tune.standStepFraction) {
          standDelta = diff / tune.standFullFraction;
          this.standAnchor = this.smoothedMidX;
        }
      }
    }

    const left = this.tracks.left;
    const right = this.tracks.right;
    const status: GestureStatus =
      left.swinging || right.swinging ? 'swinging' : left.armed || right.armed ? 'ready' : 'armUp';

    return { status, lean: this.smoothedLean, standDelta, throw: thrown, tooSlow, guide };
  }
}

/** 동작 결과 → 게임이 쓰는 투구 값 (서는 위치는 게임이 들고 있다) */
export function gestureToThrow(
  g: Pick<GestureThrow, 'power' | 'aim' | 'lean'>,
  difficulty: DifficultyName,
): { power: number; angle: number; spin: number } {
  const scale = DIFFICULTY[difficulty];
  const maxAngle = ((THROW.maxAngleDeg * Math.PI) / 180) * scale.angle;
  return {
    power: clamp(g.power, 0, 1),
    // 게임 각도는 + = 화면 왼쪽 (Input.ts 참고) — 화면 오른쪽 조준은 음수
    angle: -clamp(g.aim, -1, 1) * maxAngle,
    // 게임 회전은 + = 화면 오른쪽으로 휜다 — 몸 기울기와 부호가 같다
    spin: clamp(g.lean, -1, 1) * THROW.maxSpin * scale.spin,
  };
}

/** 서는 위치 변화량(화면 기준, 1 = 가운데→끝) → 월드 x 변화량 (m) */
export function standDeltaToWorld(delta: number): number {
  // 화면 오른쪽 = 월드 -X (Game.nudge 참고)
  return -delta * THROW.maxStartX;
}
