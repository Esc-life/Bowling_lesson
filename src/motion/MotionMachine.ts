/**
 * 동작 인식 투구의 단계 판정기. 카메라·TF.js를 모르는 순수 상태 기계다.
 *
 * 흐름 (카메라 한 대로 처음부터 끝까지 본다)
 *
 *   off ──arm()──▶ aim ──준비 자세 유지──▶ swing ──백스윙 → 팔로스루──▶ thrown
 *                   ▲                       │
 *                   └── 시간 초과·옆으로 비켜섬 ─┘
 *
 *  - aim: 서는 위치를 조이스틱처럼 옮긴다 — 학생이 가운데(던지는 자리)에서
 *    한쪽으로 비켜서 있으면 그 방향으로 한 판씩 옮겨 가고, 가운데로 돌아오면
 *    멈춘다. 가운데에서 준비 자세(푸시어웨이 포함)를 잠깐 유지하면 swing으로
 *    넘어간다. 던지는 자리가 늘 가운데라 카메라에 비치는 크기와 각도가 매번
 *    같다 — Teachable Machine은 화면 속 위치까지 외우므로 이게 중요하다.
 *  - swing: 백스윙 → 팔로스루 순서를 모두 해야 공이 굴러간다. 백스윙 전에
 *    나온 팔로스루는 못 본 척한다. 팔을 앞으로 내미는 준비 자세와 닮아서,
 *    틀렸다고 되돌리면 겨누는 동안 자꾸 처음으로 돌아가 버린다.
 *  - thrown: 공이 굴러가는 동안 쉰다. 게임이 다음 투구를 준비하면 arm()으로
 *    다시 aim부터 시작한다.
 *
 * 회전은 없다(직구만) — 수업 결정 사항. 발사 각도도 0이다.
 */

import type { Handedness } from '../rules/pinLayout';
import {
  armPose,
  bodyCenterX,
  handsPose,
  isBehindBack,
  isHomeXValid,
  MAX_BACKSWING_DEG,
  swingPower,
  zoneOf,
  type ArmPose,
  type HandsPose,
  type Zone,
} from './geometry';
import { DEFAULT_LABELS, sameLabel, type MotionLabels, type MotionStage } from './labels';
import type { ClassScore, PoseFrame } from './types';

export type MotionTuning = {
  /** 이 확률 이상이어야 그 자세로 본다 */
  minProbability: number;
  /** 준비 자세를 이만큼 유지해야 던지기로 넘어간다 (ms) */
  readyHoldMs: number;
  /** 백스윙·팔로스루를 이만큼 유지해야 통과 (ms) */
  stageHoldMs: number;
  /** 준비 자세를 푼 뒤 이 시간 동안 진전이 없으면 처음부터 (ms) */
  swingTimeoutMs: number;
  /** 가운데에서 이만큼(이미지 폭 비율) 비켜서야 옆 구역으로 본다 */
  zoneDeadzone: number;
  /** 가운데에 이만큼 멈춰 서 있어야 자리를 잡은 것으로 본다 (ms) */
  settleMs: number;
  /** 옆 구역에 들어서고 이만큼 지나면 첫 칸을 옮긴다 (ms) */
  stepDelayMs: number;
  /** 관절로 잰 팔 위치도 함께 본다. 끄면 Teachable Machine이 본 것만 인정한다 */
  useJoints: boolean;
  /** 옆 구역에 서 있는 동안 이 간격마다 한 칸씩 옮긴다 (ms) */
  stepIntervalMs: number;
  /** 팔 높이를 못 쟀을 때 쓰는 파워 */
  fallbackPower: number;
};

export const DEFAULT_TUNING: MotionTuning = {
  minProbability: 0.75,
  readyHoldMs: 400,
  stageHoldMs: 100,
  useJoints: true,
  swingTimeoutMs: 5000,
  zoneDeadzone: 0.1,
  settleMs: 400,
  stepDelayMs: 300,
  stepIntervalMs: 600,
  fallbackPower: 0.6,
};

/** 사람이 이만큼 안 보이면 자리를 떠난 것으로 본다 (ms). 한두 장면 놓친 것은 넘어간다 */
const LOST_MS = 800;
/** 몸이 이 폭(이미지 폭 비율) 안에 머물러 있으면 발을 멈춘 것이다. 사람을 비춰도 좌표는 1~2%씩 흔들린다 */
const STILL = 0.04;
/**
 * 던지는 자리에서 이 안에 있으면 바닥 표시 위에 선 것이다. 한 걸음 내디디며 던지면
 * 6~14% 앞으로 나간다. 거기를 가운데로 삼으면, 바닥 표시로 돌아온 학생이 옆으로
 * 비켜선 것으로 보인다.
 */
const ON_MARK = 0.05;
/** 옆에 선 채 던지는 팔을 이만큼 들고 있으면 위치를 옮기려는 게 아니라 던지려는 것이다 (ms) */
const ARM_UP_MS = 200;
/**
 * 백스윙 전에 이만큼 옆에 서 있으면 던지기를 물리고 위치부터 다시 정한다 (ms).
 * 카메라가 비스듬해서 한 걸음 내디디며 던지는 학생도 옆으로 간 것처럼 보인다.
 * 그 학생이 걸리지 않게 백스윙까지 걸리는 시간보다 넉넉히 둔다.
 */
const UNLOCK_MS = 1500;
/** 가운데 밖이어도 준비 자세를 이만큼 하고 있으면 그 자리를 던지는 자리로 삼는다 (ms) */
const ADOPT_HOME_MS = 1500;
/**
 * 관절로 준비 자세를 알아보는 기준 (handsPose, 몸통 길이 대비): 두 손을 모아
 * 엉덩이보다 위, 어깨 언저리보다 아래에서 앞으로 내밀었다. 모형으로 재 보면 준비
 * 자세의 95%가 걸리고, 서 있기·걷기·옆걸음은 2%만 걸린다.
 */
const READY_HANDS = { lean: 0.2, gap: 0.6, low: 0.15, high: 1.25 };
/** 두 손이 이만큼은 한쪽으로 나가 있어야 그쪽을 '앞'으로 믿는다 */
const MIN_LEAN = 0.12;
/** 던지는 팔이 뒤로 이만큼 올라갔으면 백스윙이다 (도). 걸을 때 흔드는 팔은 여기까지 안 온다 */
const ARM_BACK_DEG = 40;
/** 백스윙 뒤에 던지는 팔이 앞으로 이만큼 올라갔으면 팔로스루다 (도) */
const ARM_FOLLOW_DEG = 60;
/**
 * 팔을 카메라 쪽으로 뻗으면 PoseNet이 두 팔을 바꿔 읽을 때가 있다. 반대 팔이 앞으로 이만큼
 * 올라가 있으면 바뀐 것으로 본다 (도). 던질 때 균형 잡는 팔은 어깨 높이(90°)쯤이다
 */
const SWAPPED_ARM_DEG = 110;
/** 준비 자세에서는 팔이 이만큼 올라가지 않는다 (도). 모형으로 잰 준비 자세는 가장 높아도 74°였다 */
const READY_ARM_DEG = 80;
/** 던질 때는 팔이 뒤에서 앞으로 이 안에 넘어온다 (ms). 백스윙만 해 보고 준비 자세로 돌아오는 팔은 이보다 느리다 */
const SWING_THROUGH_MS = 300;
/** 팔이 이보다 낮으면 아래로 내린 것이다 (도) */
const ARM_DOWN_DEG = 30;
/** 팔이 뒤로 이만큼 올라가 있다가 곧장 머리 위로 넘어갔으면 던진 게 아니라 옆으로 든 것이다 (도) */
const ARM_HIGH_BACK_DEG = 90;
/** 카메라 반대쪽 팔은 뒤로 가면 몸에 가려 안 보인다. 이만큼 내려가 있었으면 백스윙을 한 것으로 본다 (ms) */
const HIDDEN_BACK_MS = 300;
/** 그 짐작은 준비 자세를 푼 지 이만큼까지만 한다 (ms). 더 지났으면 그냥 팔을 내리고 서 있는 것이다 */
const GUESS_MS = 3000;
/** 장면 사이가 이만큼 벌어지는 느린 PC에서는, 팔이 또렷이 뒤에 있으면 한 장면만으로도 백스윙으로 본다 (ms) */
const SPARSE_MS = 120;
/** 팔로스루에서 팔이 아직 올라가는 중이면 꼭대기를 보려고 이만큼까지 기다린다 (ms) */
const PEAK_WAIT_MS = 300;
/** 백스윙을 본 뒤 다시 준비 자세로 이만큼 돌아와 있으면 백스윙부터 다시 (ms) */
const REDO_MS = 500;

export type MotionPhase = 'off' | 'aim' | 'swing' | 'thrown';

export type MotionEvent =
  /** 서는 위치를 한 칸 옮겨라 (게임 화면 기준 왼쪽/오른쪽) */
  | { type: 'step'; direction: 'left' | 'right' }
  | { type: 'locked' }
  | { type: 'backswing' }
  | { type: 'throw'; power: number }
  | { type: 'reset'; reason: string };

export type MotionSnapshot = {
  phase: MotionPhase;
  /** 몸 중심 x (0~1). 사람을 못 찾으면 null */
  bodyX: number | null;
  /** 던지는 자리의 몸 중심 x (0~1) */
  homeX: number;
  zone: Zone | null;
  /** 가운데에 자리를 잡았는가. 그 전에는 옆에 서 있어도 위치를 옮기지 않는다 */
  settled: boolean;
  /** 준비 자세 유지 진행률 0~1 */
  readyProgress: number;
  backswingDone: boolean;
  /** 이번 투구에서 팔이 올라간 최고 각도 (백스윙, 팔로스루). 못 쟀으면 null */
  backswingDeg: number | null;
  followDeg: number | null;
  /** 지금 가장 확률이 높은 클래스와 그 확률 */
  topLabel: string | null;
  topProbability: number;
};

/** 한 장면에서 알아본 것 */
export type MotionReading = {
  /** 이 장면이 각 동작으로 보이는가 */
  seen: Record<MotionStage, boolean>;
  /** 던지는 팔이 올라간 각도. 안 보이면 null */
  armDeg: number | null;
  /** 그 팔이 몸 앞에 있는가 뒤에 있는가. 모르면 null */
  armSide: 'front' | 'back' | null;
  /**
   * 관절로 본 던지는 팔: 뒤나 앞으로 또렷이 올라갔다 / 카메라 반대쪽 팔이라 뒤로 간 것이 가려졌을 수 있다 /
   * 앞으로 높이 올라갔는데 반대 팔로 읽혔다
   */
  arm: 'back' | 'front' | 'hidden' | 'swapped' | null;
};

/**
 * 한 자세가 이어진 시간을 잰다.
 *
 * 인식은 가끔 한두 장면씩 튄다. 튈 때마다 처음부터 다시 재면 준비 자세가
 * 좀처럼 안 끝나고, 튄 장면 하나로 통과시키면 하지 않은 동작이 넘어간다.
 * 그래서 짧은 끊김은 눈감아 주되, 잰 구간의 장면 중 60% 이상이 그 자세이고
 * 적어도 두 장면은 돼야 인정한다. 느린 PC(초당 몇 장면)에서도 두 장면이면 된다.
 * 반 넘게 다른 자세였으면 튄 장면에서 재기 시작한 것이니 버리고 새로 잰다 —
 * 안 그러면 앞서 깜빡인 장면들 때문에 진짜 자세를 해도 한참 60%를 못 채운다.
 */
export class Hold {
  private start = 0;
  private last = 0;
  private hits = 0;
  private total = 0;

  reset(): void {
    this.hits = 0;
    this.total = 0;
  }

  update(on: boolean, t: number): void {
    // 다른 자세가 이만큼 이어졌거나, 화면이 한참 멈췄다 돌아왔으면 새로 잰다
    if (this.hits > 0 && t - this.last > (on ? 1500 : 250)) this.reset();
    if (on) {
      if (this.hits * 2 < this.total) this.reset();
      if (this.hits === 0) this.start = t;
      this.last = t;
      this.hits += 1;
    }
    if (this.hits > 0) this.total += 1;
  }

  get ms(): number {
    return this.hits === 0 ? 0 : this.last - this.start;
  }

  /** 그 자세가 보이기 시작했는가 */
  get started(): boolean {
    return this.hits > 0;
  }

  passed(ms: number): boolean {
    return this.hits >= 2 && this.ms >= ms && this.hits / this.total >= 0.6;
  }
}

/**
 * 팔이 가장 높이 올라간 각도.
 *
 * 관절은 가끔 한 장면씩 엉뚱한 곳으로 튄다. 그 한 장면이 세기를 정하지 않게,
 * 잰 장면이 셋 이상이면 두 번째로 높은 값을 쓴다.
 */
class Peak {
  private first = 0;
  private second = 0;
  private count = 0;

  reset(): void {
    this.first = this.second = this.count = 0;
  }

  /** 지금까지보다 더 올라갔으면 true */
  add(deg: number): boolean {
    this.count++;
    const higher = deg > this.first + 2;
    if (deg > this.first) {
      this.second = this.first;
      this.first = deg;
    } else {
      this.second = Math.max(this.second, deg);
    }
    return higher;
  }

  get deg(): number | null {
    if (this.count === 0) return null;
    return this.count >= 3 ? this.second : this.first;
  }
}

export class MotionMachine {
  private _phase: MotionPhase = 'off';

  private bodyX: number | null = null;
  private seenAt = 0;
  private zone: Zone | null = null;
  private zoneSince = 0;
  private nextStepAt = 0;
  private settled = false;
  /** 몸이 멈춰 선 곳과 그때부터의 시각 */
  private stillX = 0;
  private stillSince = 0;

  private _homeX = 0.5;
  /** 이 근처에서 준비 자세를 해 본 적이 있는가 */
  private homeTried = false;
  /** 이번 준비 자세를 하기 전의 자리. 던지지 않고 끝나면 되돌린다 */
  private homeBefore = 0.5;

  private readonly armUp = new Hold();
  private readonly ready = new Hold();
  private readonly back = new Hold();
  private readonly hiddenBack = new Hold();
  private readonly follow = new Hold();

  private backswingDone = false;
  /** 백스윙을 직접 봤는가. 아니면 가려진 동안 했으리라고 짐작한 것이다 */
  private backswingSeen = false;
  private readonly backPeak = new Peak();
  private readonly followPeak = new Peak();
  private lastProgressAt = 0;
  private lastFrameAt = 0;
  /** 마지막으로 준비 자세를 본 시각, 팔이 뒤에 있는 것을 본 시각 */
  private readyAt = 0;
  private backAt = 0;
  /** 바로 앞 장면에서 팔이 뒤로 높이 올라가 있었는가 */
  private highBack = false;
  /** 팔을 옆으로 들어 머리 위로 넘겼는가. 다시 내릴 때까지 팔을 보지 않는다 */
  private overhead = false;
  /** 팔로스루에서 팔이 마지막으로 더 올라간 시각 */
  private risingAt = 0;

  /** 준비 자세에서 두 손이 나가 있던 쪽 (이동 평균). 카메라 자리가 그대로면 바뀌지 않는다 */
  private lean: number | null = null;

  private topLabel: string | null = null;
  private topProbability = 0;

  hand: Handedness = 'right';
  labels: MotionLabels = { ...DEFAULT_LABELS };
  tuning: MotionTuning = { ...DEFAULT_TUNING };

  /**
   * 던지는 자리에 섰을 때의 몸 중심 x (0~1). 처음에는 화면 가운데.
   *
   * 그 근처에 멈춰 서거나(trySettle) 준비 자세를 할 때마다(lock) 그 자리로
   * 맞춰진다. 둘 다 바닥에 표시한 자리에서 하는 일이라, 카메라가 조금 틀어져
   * 있거나 누가 건드려 돌아가도 따로 재지 않아도 된다.
   */
  get homeX(): number {
    return this._homeX;
  }

  /** 밖에서 정해 준 자리(저장된 값)는 오늘 카메라 위치와 다를 수 있으니 아직 믿지 않는다 */
  set homeX(x: number) {
    this._homeX = x;
    this.homeTried = false;
  }

  get phase(): MotionPhase {
    return this._phase;
  }

  /** 지금 카메라 장면이 필요한가. 아니면 추론을 쉰다 */
  get isWatching(): boolean {
    return this._phase === 'aim' || this._phase === 'swing';
  }

  /** 새 투구를 받을 준비 — 자리 잡기부터 */
  arm(): void {
    this._phase = 'aim';
    this.clear();
  }

  /** 인식을 멈춘다 (차례가 아니거나 게임이 끝났을 때) */
  disarm(): void {
    this._phase = 'off';
    this.clear();
  }

  get snapshot(): MotionSnapshot {
    return {
      phase: this._phase,
      bodyX: this.bodyX,
      homeX: this._homeX,
      zone: this.zone,
      settled: this.settled,
      readyProgress: this._phase === 'aim' ? Math.min(1, this.ready.ms / this.readyNeededMs) : 0,
      backswingDone: this.backswingDone,
      backswingDeg: this.backPeak.deg,
      followDeg: this.followPeak.deg,
      topLabel: this.topLabel,
      topProbability: this.topProbability,
    };
  }

  /** 준비 자세를 얼마나 유지해야 하는가. 가운데 밖이면 우연이 아닌지 더 오래 본다 */
  private get readyNeededMs(): number {
    return this.zone === 'center' ? this.tuning.readyHoldMs : ADOPT_HOME_MS;
  }

  /**
   * 한 장면이 어떤 동작으로 보이는지 읽는다. 단계는 넘기지 않는다.
   *
   * Teachable Machine은 키와 화면 속 위치까지 외운다. 그래서 학습할 때 찍은
   * 사람과 키가 다르거나, 던지면서 한 걸음 내디디기만 해도 확률이 뚝 떨어진다
   * (어른 혼자 찍은 모델은 아이들의 자세를 거의 하나도 못 알아봤다). 관절 사이의
   * 각도는 누구에게서나 비슷하므로 둘을 함께 본다: 팔이 어디 있는지 또렷하면
   * 팔을 믿고, 몸에 가리는 등 애매하면 분류를 믿는다. 준비 자세와 팔로스루는 둘 다
   * 팔이 앞으로 나와 있어 헷갈리기 쉬우므로, 한쪽만 보고 던진 것으로 치지 않는다.
   */
  read(frame: PoseFrame): MotionReading {
    const top = topClass(frame.classes);
    const label = top !== null && top.probability >= this.tuning.minProbability ? top.className : null;
    const is = (stage: MotionStage): boolean => label !== null && sameLabel(label, this.labels[stage]);

    const { useJoints } = this.tuning;
    const hands = handsPose(frame);
    const pose = armPose(frame, this.hand);
    const side = pose === null ? null : this.sideOf(pose);
    // 모델이 준비라고 보는 장면은 팔이 준비 자세보다 확실히 높아야 팔로스루로 친다
    const arm = useJoints ? this.placeArm(frame, pose, side, is('ready') ? READY_ARM_DEG : ARM_FOLLOW_DEG) : null;
    const hanging = useJoints && pose !== null && pose.deg <= ARM_DOWN_DEG;
    const ready = useJoints && hands !== null && isReadyHands(hands);
    const seen = {
      ready: ready || (is('ready') && (arm === null || arm === 'hidden')),
      backswing: arm === 'back' || (is('backswing') && !ready && arm !== 'front'),
      // 두 손을 모아 높이 내민 준비 자세도 팔 각도만 보면 팔로스루 같다
      follow: !ready && (arm === 'front' || arm === 'swapped' || (is('follow') && arm !== 'back' && !hanging)),
    };
    if (hands !== null && seen.ready && !isBehindBack(hands)) this.learnFront(hands);
    return { seen, armDeg: pose?.deg ?? null, armSide: side, arm };
  }

  private placeArm(
    frame: PoseFrame,
    pose: ArmPose | null,
    side: MotionReading['armSide'],
    frontDeg: number,
  ): MotionReading['arm'] {
    if (pose !== null && side === 'back' && pose.deg >= ARM_BACK_DEG) return 'back';
    if (pose !== null && side === 'front' && pose.deg >= frontDeg) return 'front';
    const down = pose === null || pose.deg <= ARM_DOWN_DEG;
    if (down && this.isFarArm) return 'hidden';
    const other = armPose(frame, this.hand === 'right' ? 'left' : 'right');
    const swapped = other !== null && other.deg >= SWAPPED_ARM_DEG && this.sideOf(other) === 'front';
    return swapped ? 'swapped' : null;
  }

  /** 던지는 팔이 카메라 반대쪽인가 (카메라가 오른쪽 앞일 때의 왼손잡이) */
  private get isFarArm(): boolean {
    if (this.lean === null || Math.abs(this.lean) < MIN_LEAN) return false;
    return (this.hand === 'left') === this.lean < 0;
  }

  /** 준비 자세에서 손이 나가 있는 쪽이 화면에서 '앞'이다 */
  private learnFront({ lean }: HandsPose): void {
    this.lean = this.lean === null ? lean : this.lean + (lean - this.lean) * 0.2;
  }

  private sideOf(arm: ArmPose): 'front' | 'back' | null {
    if (arm.deg > MAX_BACKSWING_DEG) return 'front';
    if (this.lean === null || Math.abs(this.lean) < MIN_LEAN) return null;
    return arm.toward === Math.sign(this.lean) ? 'front' : 'back';
  }

  /** 카메라에서 들어온 한 장면을 처리한다 */
  push(frame: PoseFrame): MotionEvent[] {
    if (!this.isWatching) return [];

    const top = topClass(frame.classes);
    this.topLabel = top?.className ?? null;
    this.topProbability = top?.probability ?? 0;
    this.trackBody(frame);
    // 사람이 안 보이면 자세도 세지 않는다. 빈 화면을 '준비'라고 우기는 모델이 있다
    const reading = this.bodyX === null ? NOBODY : this.read(frame);
    return this._phase === 'aim' ? this.pushAim(reading, frame.t) : this.pushSwing(reading, frame.t);
  }

  private trackBody(frame: PoseFrame): void {
    const t = frame.t;
    const x = bodyCenterX(frame);
    if (x === null) {
      if (t - this.seenAt > LOST_MS) {
        this.bodyX = null;
        this.zone = null;
        this.settled = false;
      }
      return;
    }
    this.seenAt = t;
    this.bodyX = x;
    if (Math.abs(x - this.stillX) > STILL) {
      this.stillX = x;
      this.stillSince = t;
    }

    const zone = zoneOf(x, this._homeX, this.tuning.zoneDeadzone, this.zone);
    if (zone !== this.zone) {
      this.zone = zone;
      this.zoneSince = t;
      this.nextStepAt = t + this.tuning.stepDelayMs;
    }
    if (this._phase === 'aim' && !this.settled) this.trySettle(x, t);
  }

  /**
   * 던지는 자리 근처에 멈춰 섰으면 자리를 잡은 것이다. 선 곳을 가운데로 삼는다 —
   * 바닥 표시가 가운데에서 7~9% 벗어나 있으면, 가만히 서 있어도 몸이 조금만 흔들릴
   * 때마다 옆으로 비켜선 것으로 보이기 때문이다.
   * 화면을 가로질러 걸어가는 사람이 가운데를 스쳤다고 자리를 잡은 것은 아니다.
   */
  private trySettle(x: number, t: number): void {
    if (this.zone !== 'center' || t - Math.max(this.zoneSince, this.stillSince) < this.tuning.settleMs) return;
    if (this.homeTried && Math.abs(x - this._homeX) > ON_MARK) return;
    this.settled = true;
    if (isHomeXValid(x)) this._homeX = x;
  }

  private pushAim({ seen, armDeg }: MotionReading, t: number): MotionEvent[] {
    // 던지는 자리를 조금 벗어나 섰거나, 던진 것을 못 알아본 채 앞에 서 있는 학생이다.
    // 공을 그만 옮기고, 가운데로 돌아오거나 그 자리에서 준비 자세를 하기를 기다린다
    this.armUp.update(armDeg !== null && armDeg >= ARM_FOLLOW_DEG, t);
    if (this.zone !== 'center' && this.armUp.passed(ARM_UP_MS)) this.settled = false;

    if (this.settled && this.zone !== 'center') {
      // 가운데에서 옆으로 비켜섰다: 잠깐 뒤 한 칸, 머무는 동안 일정 간격마다 한 칸.
      // 옆에서 취한 준비 자세는 세지 않는다 — 가운데로 돌아와서 던진다
      this.ready.reset();
      // 몸이 보인 장면에서만 옮긴다. 화면 밖으로 나간 사람이 계속 밀면 안 된다
      if (this.zone === null || this.seenAt !== t || t < this.nextStepAt) return [];
      this.nextStepAt = t + this.tuning.stepIntervalMs;
      return [{ type: 'step', direction: this.zone }];
    }

    // 가운데에 서 있거나, 아직 가운데에 선 적이 없다. 뒤쪽은 던지고 앞으로 나와
    // 있거나, 막 걸어 들어오는 중이거나, 카메라가 틀어져 바닥 표시가 가운데를
    // 벗어난 경우다. 위치는 옮기지 않고, 그 자리에서 준비 자세를 계속하면 받아 준다
    this.ready.update(seen.ready, t);
    if (!this.ready.passed(this.readyNeededMs)) return [];
    if (this.zone !== 'center' && !isHomeXValid(this.bodyX)) return [];
    return [this.lock(t)];
  }

  private lock(t: number): MotionEvent {
    this._phase = 'swing';
    this.homeBefore = this._homeX;
    this.homeTried = true;
    if (isHomeXValid(this.bodyX)) this._homeX = this.bodyX;
    this.zone = 'center';
    this.zoneSince = t;
    this.settled = true;
    this.clearSwing();
    this.overhead = false;
    this.lastProgressAt = t;
    this.lastFrameAt = t;
    this.readyAt = t;
    return { type: 'locked' };
  }

  /**
   * 던지지 않고 끝났다 — 위치부터 다시 정한다.
   *
   * 바닥 표시 옆에서 손을 모으고 차례를 기다리던 것일 수 있으니 던지는 자리도
   * 되돌린다. 던졌는데 못 알아본 채 앞에 서 있는 학생일 수도 있어서, 던지는 자리로
   * 돌아왔다가 다시 비켜설 때까지는 공을 옮기지 않는다.
   */
  private backToAim(): void {
    this._phase = 'aim';
    this.clearSwing();
    this.settled = false;
    this._homeX = this.homeBefore;
  }

  private pushSwing(raw: MotionReading, t: number): MotionEvent[] {
    this.trackOverhead(raw);
    const reading = this.overhead ? withoutArm(raw) : raw;
    const { seen, arm, armDeg } = reading;

    this.ready.update(seen.ready, t);
    if (seen.ready) this.readyAt = t;
    if (arm === 'back') this.backAt = t;
    if (!this.backswingDone) {
      // 공을 들고 겨누는 동안은 재촉하지 않는다
      if (seen.ready) this.lastProgressAt = t;
      // 던지려다 마음을 바꿔 옆으로 비켜섰다 — 위치부터 다시 정한다
      if ((this.zone === 'left' || this.zone === 'right') && t - this.zoneSince >= UNLOCK_MS) {
        this.backToAim();
        return [];
      }
    } else if (this.ready.passed(REDO_MS)) {
      // 던지지 않고 준비 자세로 돌아왔다 — 백스윙부터 다시 봐야 순서가 맞는다
      this.clearSwing();
      this.lastProgressAt = t;
    }

    if (t - this.lastProgressAt > this.tuning.swingTimeoutMs) {
      this.backToAim();
      return [{ type: 'reset', reason: '시간이 지났어요. 준비부터 다시!' }];
    }

    const canGuess = t - this.readyAt <= GUESS_MS;
    if (this.backswingDone && !this.backswingSeen && !canGuess && !this.follow.started) this.clearSwing();

    this.measureArm(reading, t);

    const sparse = t - this.lastFrameAt >= SPARSE_MS;
    this.lastFrameAt = t;
    if (!this.backswingDone) {
      this.back.update(seen.backswing, t);
      this.hiddenBack.update(arm === 'hidden' && canGuess && !seen.ready, t);
      this.backswingSeen = this.back.passed(this.tuning.stageHoldMs) || (sparse && arm === 'back');
      if (!this.backswingSeen && !this.hiddenBack.passed(HIDDEN_BACK_MS)) return [];
      this.backswingDone = true;
      this.lastProgressAt = t;
      this.ready.reset();
      return [{ type: 'backswing' }];
    }

    this.follow.update(seen.follow || (this.backswingSeen && arm === 'front' && this.isThrowing(armDeg, t)), t);
    if (!this.follow.passed(this.tuning.stageHoldMs)) return [];
    // 팔이 아직 올라가는 중이면 꼭대기까지 잠깐 기다려야 세기가 제대로 나온다
    if (this.risingAt === t && this.follow.ms < PEAK_WAIT_MS) return [];
    this._phase = 'thrown';
    return [{ type: 'throw', power: this.power(armDeg !== null) }];
  }

  /**
   * 두 손이 모여 보여도 던지는 중인가. 카메라 쪽으로 곧게 뻗은 손을 가슴 앞에 있다고
   * 잘못 읽을 때가 있어서, 손만 보면 백스윙만 해 보고 준비 자세로 돌아온 것과 구별이
   * 안 된다. 그래서 팔이 뒤에서 곧장 넘어왔거나, 준비 자세보다 높이 올라왔거나, 한 걸음
   * 앞으로 나갔을 때만 던진 것으로 본다 — 안 그러면 연습 스윙을 할 때마다 공이 나간다.
   */
  private isThrowing(armDeg: number | null, t: number): boolean {
    const stepped =
      this.bodyX !== null && this.lean !== null && (this.bodyX - this._homeX) * Math.sign(this.lean) >= ON_MARK;
    return stepped || t - this.backAt <= SWING_THROUGH_MS || (armDeg ?? 0) >= READY_ARM_DEG;
  }

  private power(armVisible: boolean): number {
    const { fallbackPower } = this.tuning;
    const measured = swingPower(this.backPeak.deg, this.followPeak.deg);
    if (measured === null) return fallbackPower;
    // 팔로스루에서 팔이 머리 뒤로 올라가 안 보이면 높이를 모른다. 잘 던지고도 약하게
    // 나오면 억울하므로 적어도 중간은 준다
    return armVisible ? measured : Math.max(measured, fallbackPower);
  }

  /**
   * 팔을 옆으로 들어 머리 위로 넘기면, 화면에서는 '뒤로 높이 → 앞으로 높이'라 아주
   * 세게 던진 것처럼 보인다. 던지는 팔은 뒤로 갔다가 아래를 지나 앞으로 올라간다.
   */
  private trackOverhead({ arm, armDeg }: MotionReading): void {
    if (armDeg === null) return;
    if (armDeg <= ARM_BACK_DEG) {
      this.overhead = false;
    } else if (armDeg > MAX_BACKSWING_DEG && !this.overhead && (this.highBack || !this.backswingDone)) {
      this.overhead = true;
      if (this.backswingSeen) this.clearSwing();
    }
    this.highBack = arm === 'back' && armDeg >= ARM_HIGH_BACK_DEG && !this.follow.started;
  }

  /** 파워를 위해 팔이 가장 높이 올라간 각도를 기억한다 */
  private measureArm({ seen, armDeg, armSide }: MotionReading, t: number): void {
    if (armDeg === null) return;
    // 관절만으로 앞뒤를 모르면(정면에 놓은 카메라 등) 어느 동작으로 보였는지를 따른다
    const side = armSide ?? (seen.backswing ? 'back' : seen.follow ? 'front' : null);
    if (side === 'back') this.backPeak.add(armDeg);
    // 앞으로 올라오는 길의 낮은 팔까지 재면, 꼭대기를 한 장면만 봤을 때 약하게 나온다
    else if (side === 'front' && this.backswingDone && armDeg >= ARM_FOLLOW_DEG && this.followPeak.add(armDeg)) {
      this.risingAt = t;
    }
  }

  private clearSwing(): void {
    this.ready.reset();
    this.back.reset();
    this.hiddenBack.reset();
    this.follow.reset();
    this.backswingDone = false;
    this.backswingSeen = false;
    this.highBack = false;
    this.backPeak.reset();
    this.followPeak.reset();
  }

  private clear(): void {
    this.clearSwing();
    this.armUp.reset();
    this.bodyX = null;
    this.zone = null;
    this.settled = false;
    this.topLabel = null;
    this.topProbability = 0;
  }
}

function isReadyHands(h: HandsPose): boolean {
  return (
    !isBehindBack(h) &&
    Math.abs(h.lean) >= READY_HANDS.lean &&
    h.gap <= READY_HANDS.gap &&
    h.low >= READY_HANDS.low &&
    h.high <= READY_HANDS.high
  );
}

const NOBODY: MotionReading = {
  seen: { ready: false, backswing: false, follow: false },
  armDeg: null,
  armSide: null,
  arm: null,
};

/** 팔은 못 본 셈 친다. 모델이 알아본 것만 남긴다 */
function withoutArm(r: MotionReading): MotionReading {
  const { ready, backswing, follow } = r.seen;
  const byArm = r.arm === 'front' || r.arm === 'swapped';
  const seen = { ready, backswing: backswing && r.arm !== 'back', follow: follow && !byArm };
  return { seen, armDeg: null, armSide: null, arm: null };
}

export function topClass(classes: readonly ClassScore[]): ClassScore | null {
  let best: ClassScore | null = null;
  for (const c of classes) {
    if (best === null || c.probability > best.probability) best = c;
  }
  return best;
}
