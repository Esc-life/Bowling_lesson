/**
 * 동작 인식 투구의 단계 판정기. 카메라·TF.js를 모르는 순수 상태 기계다.
 *
 * 흐름 (카메라 두 대를 번갈아 쓴다)
 *
 *   off ──arm()──▶ front ──준비 자세 유지──▶ side ──백스윙 → 팔로스루──▶ thrown
 *                    ▲                        │
 *                    └──── 시간 초과·순서 틀림 ─┘
 *
 *  - front: 정면 카메라. 조이스틱처럼 쓴다 — 학생이 가운데(던지는 자리)에서
 *    한쪽으로 비켜서 있으면 그 방향으로 서는 위치가 한 판씩 옮겨 가고,
 *    가운데로 돌아오면 멈춘다. 가운데에서 준비 자세(푸시어웨이 포함)를 잠깐
 *    유지하면 측면으로 넘긴다. 던지는 자리가 늘 가운데라 측면 카메라와의
 *    거리도 매번 같아 측면 인식이 안정된다.
 *  - side: 측면 카메라. 백스윙 → 팔로스루 순서를 모두 해야 공이 굴러간다.
 *    백스윙 동안 팔이 가장 높이 올라간 각도가 파워가 된다.
 *  - thrown: 공이 굴러가는 동안 쉰다. 게임이 다음 투구를 준비하면 arm()으로
 *    다시 front부터 시작한다.
 *
 * 회전은 없다(직구만) — 수업 결정 사항. 발사 각도도 0이다.
 */

import type { Handedness } from '../rules/pinLayout';
import { armRaiseDeg, backswingToPower, bodyCenterX, zoneOf, type Zone } from './geometry';
import type { CameraRole, PoseFrame } from './types';

/** Teachable Machine에서 만든 클래스 이름 */
export type MotionLabels = {
  /** 정면 모델: 준비 자세(푸시어웨이 포함) */
  ready: string;
  /** 측면 모델: 백스윙 */
  backswing: string;
  /** 측면 모델: 팔로스루 */
  follow: string;
};

export const DEFAULT_LABELS: MotionLabels = {
  ready: '준비',
  backswing: '백스윙',
  follow: '팔로스루',
};

export type MotionTuning = {
  /** 이 확률 이상이어야 그 자세로 본다 */
  minProbability: number;
  /** 준비 자세를 이만큼 유지해야 위치를 고정한다 (ms) */
  readyHoldMs: number;
  /** 백스윙·팔로스루를 이만큼 유지해야 통과 (ms) */
  stageHoldMs: number;
  /** 측면 단계에서 이 시간 동안 진전이 없으면 처음부터 (ms) */
  sideTimeoutMs: number;
  /** 가운데에서 이만큼(이미지 폭 비율) 비켜서야 옆 구역으로 본다 */
  zoneDeadzone: number;
  /** 옆 구역에 서 있는 동안 이 간격마다 한 칸씩 옮긴다 (ms) */
  stepIntervalMs: number;
  /** 백스윙 높이를 못 쟀을 때 쓰는 파워 */
  fallbackPower: number;
};

export const DEFAULT_TUNING: MotionTuning = {
  minProbability: 0.8,
  readyHoldMs: 600,
  stageHoldMs: 150,
  sideTimeoutMs: 5000,
  zoneDeadzone: 0.12,
  stepIntervalMs: 600,
  fallbackPower: 0.6,
};

/** 한 자세를 연속 몇 프레임 이상 봐야 하는가 — 한 프레임 튀는 오인식을 거른다 */
const MIN_HOLD_FRAMES = 2;

export type MotionPhase = 'off' | 'front' | 'side' | 'thrown';

export type MotionEvent =
  /** 서는 위치를 한 칸 옮겨라 (게임 화면 기준 왼쪽/오른쪽) */
  | { type: 'step'; direction: 'left' | 'right' }
  | { type: 'locked' }
  | { type: 'backswing' }
  | { type: 'throw'; power: number }
  | { type: 'reset'; reason: string };

export type MotionSnapshot = {
  phase: MotionPhase;
  /** 지금 인식 중인 카메라. off·thrown이면 null */
  camera: CameraRole | null;
  /** 정면에서 본 구역 (사람을 못 찾으면 null) */
  zone: Zone | null;
  /** 준비 자세 유지 진행률 0~1 */
  readyProgress: number;
  backswingDone: boolean;
  /** 이번 백스윙에서 팔이 올라간 최고 각도 */
  maxRaiseDeg: number;
  /** 지금 가장 확률이 높은 클래스와 그 확률 */
  topLabel: string | null;
  topProbability: number;
};

export function sameLabel(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

export class MotionMachine {
  private _phase: MotionPhase = 'off';
  private zone: Zone | null = null;
  private lastStepAt = 0;

  private holdLabel: string | null = null;
  private holdStart = 0;
  private holdFrames = 0;

  private backswingDone = false;
  private maxRaiseDeg = 0;
  private lastProgressAt = 0;
  private sideEntered = false;

  private topLabel: string | null = null;
  private topProbability = 0;
  private lastFrameT = 0;

  /** 가운데(던지는 자리)에 섰을 때의 몸 중심 x (0~1). 재지 않았으면 화면 가운데 */
  homeX = 0.5;
  hand: Handedness = 'right';
  labels: MotionLabels = { ...DEFAULT_LABELS };
  tuning: MotionTuning = { ...DEFAULT_TUNING };

  get phase(): MotionPhase {
    return this._phase;
  }

  get camera(): CameraRole | null {
    if (this._phase === 'front') return 'front';
    if (this._phase === 'side') return 'side';
    return null;
  }

  /** 새 투구를 받을 준비 — 정면부터 */
  arm(): void {
    this._phase = 'front';
    this.clearAttempt();
  }

  /** 인식을 멈춘다 (차례가 아니거나 게임이 끝났을 때) */
  disarm(): void {
    this._phase = 'off';
    this.clearAttempt();
  }

  get snapshot(): MotionSnapshot {
    const readyHeld =
      this._phase === 'front' && this.holdLabel !== null && sameLabel(this.holdLabel, this.labels.ready)
        ? this.heldMs
        : 0;
    return {
      phase: this._phase,
      camera: this.camera,
      zone: this.zone,
      readyProgress: Math.min(1, readyHeld / this.tuning.readyHoldMs),
      backswingDone: this.backswingDone,
      maxRaiseDeg: this.maxRaiseDeg,
      topLabel: this.topLabel,
      topProbability: this.topProbability,
    };
  }

  /** 지금 카메라(camera)에서 들어온 한 장면을 처리한다 */
  push(frame: PoseFrame): MotionEvent[] {
    if (this._phase === 'off' || this._phase === 'thrown') return [];

    const top = topClass(frame);
    this.topLabel = top?.className ?? null;
    this.topProbability = top?.probability ?? 0;
    const recognized = top !== null && top.probability >= this.tuning.minProbability ? top.className : null;
    this.trackHold(recognized, frame.t);

    return this._phase === 'front' ? this.pushFront(frame) : this.pushSide(frame);
  }

  private pushFront(frame: PoseFrame): MotionEvent[] {
    const events: MotionEvent[] = [];

    const center = bodyCenterX(frame);
    const prev = this.zone;
    this.zone = center === null ? null : zoneOf(center, this.homeX, this.tuning.zoneDeadzone, prev);

    // 옆 구역: 들어선 순간 한 칸, 그 뒤로 머무는 동안 일정 간격마다 한 칸
    if (this.zone === 'left' || this.zone === 'right') {
      const entered = prev !== this.zone;
      if (entered || frame.t - this.lastStepAt >= this.tuning.stepIntervalMs) {
        this.lastStepAt = frame.t;
        events.push({ type: 'step', direction: this.zone });
      }
      // 옆에서 취한 준비 자세는 세지 않는다 — 가운데로 돌아와서 던진다
      return events;
    }

    if (this.isHolding(this.labels.ready, this.tuning.readyHoldMs)) {
      events.push({ type: 'locked' });
      this._phase = 'side';
      this.clearAttempt();
      this.lastProgressAt = frame.t;
      this.sideEntered = true;
    }
    return events;
  }

  private pushSide(frame: PoseFrame): MotionEvent[] {
    // 카메라를 바꾼 직후 첫 장면의 시각으로 시간 초과 기준을 다시 잡는다.
    // 정면에서 넘어온 시각과 측면 첫 추론 사이에 모델 지연이 끼어 있기 때문이다.
    if (this.sideEntered) {
      this.sideEntered = false;
      this.lastProgressAt = frame.t;
    }

    if (frame.t - this.lastProgressAt > this.tuning.sideTimeoutMs) {
      return [this.resetToFront('시간이 지났어요. 준비 자세부터 다시 해요')];
    }

    // 파워는 '백스윙'으로 분류된 장면에서만 잰다. 팔로스루도 팔이 높이
    // 올라가는 자세라, 가리지 않고 재면 팔로스루 높이가 파워가 돼 버린다.
    // 백스윙을 통과한 뒤에도 백스윙 자세가 이어지면 더 올라간 것까지 센다.
    if (this.topLabel !== null && sameLabel(this.topLabel, this.labels.backswing)) {
      const deg = armRaiseDeg(frame, this.hand);
      if (deg !== null) this.maxRaiseDeg = Math.max(this.maxRaiseDeg, deg);
    }

    if (!this.backswingDone && this.isHolding(this.labels.backswing, this.tuning.stageHoldMs)) {
      this.backswingDone = true;
      this.lastProgressAt = frame.t;
      return [{ type: 'backswing' }];
    }

    if (this.isHolding(this.labels.follow, this.tuning.stageHoldMs)) {
      if (!this.backswingDone) {
        return [this.resetToFront('백스윙을 먼저 해야 해요. 준비 자세부터 다시 해요')];
      }
      const power = this.maxRaiseDeg > 0 ? backswingToPower(this.maxRaiseDeg) : this.tuning.fallbackPower;
      this._phase = 'thrown';
      return [{ type: 'throw', power }];
    }

    return [];
  }

  private resetToFront(reason: string): MotionEvent {
    this._phase = 'front';
    this.clearAttempt();
    return { type: 'reset', reason };
  }

  private clearAttempt(): void {
    this.zone = null;
    this.holdLabel = null;
    this.holdStart = 0;
    this.holdFrames = 0;
    this.backswingDone = false;
    this.maxRaiseDeg = 0;
    this.sideEntered = false;
  }

  private trackHold(label: string | null, t: number): void {
    this.lastFrameT = t;
    if (label !== null && this.holdLabel !== null && sameLabel(label, this.holdLabel)) {
      this.holdFrames += 1;
      return;
    }
    this.holdLabel = label;
    this.holdStart = t;
    this.holdFrames = label === null ? 0 : 1;
  }

  private get heldMs(): number {
    return this.holdLabel === null ? 0 : this.lastFrameT - this.holdStart;
  }

  private isHolding(label: string, ms: number): boolean {
    return (
      this.holdLabel !== null &&
      sameLabel(this.holdLabel, label) &&
      this.holdFrames >= MIN_HOLD_FRAMES &&
      this.heldMs >= ms
    );
  }
}

function topClass(frame: PoseFrame): { className: string; probability: number } | null {
  let best: { className: string; probability: number } | null = null;
  for (const c of frame.classes) {
    if (best === null || c.probability > best.probability) best = c;
  }
  return best;
}
