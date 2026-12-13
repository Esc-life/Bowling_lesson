/**
 * 티처블 머신 동작 모델 → 게임 명령.
 *
 * 티처블 머신(https://teachablemachine.withgoogle.com)의 "포즈 프로젝트"로 만든
 * 모델은 "지금 자세가 어느 클래스인가"만 알려 준다. 그래서 클래스 이름에 정해진
 * 낱말을 넣어 두면 그 이름으로 명령을 고른다. 예: "왼쪽 회전", "세게", "던지기".
 * 학생이 직접 자세를 정하고 모델을 학습시켜 게임을 조종하게 하는 수업용이다.
 *
 * 카메라·TensorFlow를 모르는 순수한 계산이라 테스트로 고정해 둔다
 * (`TmCommands.test.ts`). 실제 모델 불러오기는 `motion/loaders.ts`가 한다.
 */

import { DIFFICULTY, MOTION, THROW, type DifficultyName } from '../config';
import { clamp } from '../util/random';

export type TmCommand =
  | 'standLeft'
  | 'standRight'
  | 'aimLeft'
  | 'aimRight'
  | 'spinLeft'
  | 'spinRight'
  | 'stronger'
  | 'weaker'
  | 'throw';

export type TmPrediction = { className: string; probability: number };

/** 화면 안내문에 쓰는 명령 설명 */
export const TM_COMMAND_LABELS: Record<TmCommand, string> = {
  standLeft: '서는 위치 왼쪽으로',
  standRight: '서는 위치 오른쪽으로',
  aimLeft: '방향 왼쪽으로',
  aimRight: '방향 오른쪽으로',
  spinLeft: '왼쪽으로 휘게',
  spinRight: '오른쪽으로 휘게',
  stronger: '더 세게',
  weaker: '더 약하게',
  throw: '던지기',
};

const has = (s: string, words: readonly string[]): boolean => words.some((w) => s.includes(w));

/**
 * 클래스 이름 → 명령. 알 수 없는 이름(예: "가만히", "Class 1")은 null — 아무것도
 * 안 하는 "쉬는 자세"로 쓰면 된다.
 *
 * 순서가 중요하다: "왼쪽 회전"은 "왼쪽"도 들어 있지만 회전이 먼저 걸려야 한다.
 */
export function parseClassName(name: string): TmCommand | null {
  const s = name.toLowerCase().replace(/[\s_\-·.,!?~()[\]]/g, '');
  if (s.length === 0) return null;

  if (has(s, ['던지', '던져', '굴려', '굴리', '휘두르', '휘둘러', 'throw', 'roll'])) return 'throw';
  if (has(s, ['약하게', '살살', '약한', 'weak', 'soft'])) return 'weaker';
  if (has(s, ['세게', '강하게', '강한', 'strong', 'hard'])) return 'stronger';

  const left = has(s, ['왼', 'left']);
  const right = has(s, ['오른', 'right']);
  if (left === right) return null; // 방향이 없거나 둘 다 있으면 헷갈린다

  if (has(s, ['회전', '휘', '커브', 'spin', 'curve', 'hook'])) return left ? 'spinLeft' : 'spinRight';
  if (has(s, ['조준', '방향', '겨냥', '겨눠', 'aim'])) return left ? 'aimLeft' : 'aimRight';
  // "왼쪽", "오른쪽으로 이동"처럼 방향만 있으면 서는 위치를 옮긴다
  return left ? 'standLeft' : 'standRight';
}

/** 모델의 클래스 목록 → 명령표 (화면에 "이 동작을 하면 이렇게 돼요"를 보여 줄 때) */
export function describeClasses(labels: readonly string[]): { label: string; command: TmCommand | null }[] {
  return labels.map((label) => ({ label, command: parseClassName(label) }));
}

/**
 * 예측이 흔들려도 명령이 마구 나가지 않게 거른다.
 *
 * - 가장 높은 클래스가 `tmMinProbability` 이상이어야 그 자세로 본다
 * - 같은 자세가 `tmHoldMs` 이어지면 한 번 실행
 * - 계속 그 자세면 `tmRepeatMs`마다 다시 실행 (서는 위치를 여러 칸 옮길 때 편하다)
 * - 단, 던지기는 반복하지 않는다 — 다른 자세로 바꿨다가 다시 해야 또 던진다
 */
export class TmCommandGate {
  private current: string | null = null;
  private since = 0;
  private lastFire: number | null = null;

  constructor(
    private readonly minProbability: number = MOTION.tmMinProbability,
    private readonly holdMs: number = MOTION.tmHoldMs,
    private readonly repeatMs: number = MOTION.tmRepeatMs,
  ) {}

  /** 지금 확실하다고 보는 클래스 (없으면 null) */
  get currentClass(): string | null {
    return this.current;
  }

  reset(): void {
    this.current = null;
    this.lastFire = null;
  }

  update(predictions: readonly TmPrediction[], t: number): TmCommand | null {
    let top: TmPrediction | null = null;
    for (const p of predictions) {
      if (top === null || p.probability > top.probability) top = p;
    }

    if (top === null || top.probability < this.minProbability) {
      this.current = null;
      this.lastFire = null;
      return null;
    }

    if (top.className !== this.current) {
      this.current = top.className;
      this.since = t;
      this.lastFire = null;
      return null;
    }

    const command = parseClassName(this.current);
    if (command === null) return null;

    if (this.lastFire === null) {
      if (t - this.since < this.holdMs) return null;
      this.lastFire = t;
      return command;
    }

    if (command === 'throw') return null;
    if (t - this.lastFire < this.repeatMs) return null;
    this.lastFire = t;
    return command;
  }
}

/** 티처블 머신 모드에서 동작으로 맞춰 둔 투구 값 */
export type TmAim = {
  /** 0~1 */
  power: number;
  /** -tmSteps ~ +tmSteps, + = 화면 오른쪽 */
  aimStep: number;
  /** -tmSteps ~ +tmSteps, + = 화면 오른쪽으로 휜다 */
  spinStep: number;
};

export function initialTmAim(): TmAim {
  return { power: MOTION.tmStartPower, aimStep: 0, spinStep: 0 };
}

/** 명령 하나를 반영한 새 값 (서는 위치·던지기는 게임이 처리하므로 그대로 돌려준다) */
export function applyTmCommand(aim: TmAim, command: TmCommand): TmAim {
  const steps = MOTION.tmSteps;
  const roundPower = (p: number): number => Math.round(clamp(p, MOTION.minPower, 1) * 100) / 100;
  switch (command) {
    case 'stronger':
      return { ...aim, power: roundPower(aim.power + MOTION.tmPowerStep) };
    case 'weaker':
      return { ...aim, power: roundPower(aim.power - MOTION.tmPowerStep) };
    case 'aimLeft':
      return { ...aim, aimStep: clamp(aim.aimStep - 1, -steps, steps) };
    case 'aimRight':
      return { ...aim, aimStep: clamp(aim.aimStep + 1, -steps, steps) };
    case 'spinLeft':
      return { ...aim, spinStep: clamp(aim.spinStep - 1, -steps, steps) };
    case 'spinRight':
      return { ...aim, spinStep: clamp(aim.spinStep + 1, -steps, steps) };
    case 'standLeft':
    case 'standRight':
    case 'throw':
      return aim;
  }
}

/** 맞춰 둔 값 → 게임이 쓰는 투구 값 */
export function tmAimToThrow(
  aim: TmAim,
  difficulty: DifficultyName,
): { power: number; angle: number; spin: number } {
  const scale = DIFFICULTY[difficulty];
  const steps = MOTION.tmSteps;
  const maxAngle = ((THROW.maxAngleDeg * Math.PI) / 180) * scale.angle;
  return {
    power: clamp(aim.power, 0, 1),
    // 게임 각도는 + = 화면 왼쪽 — 화면 오른쪽 조준(aimStep > 0)은 음수
    angle: -(aim.aimStep / steps) * maxAngle,
    spin: (aim.spinStep / steps) * THROW.maxSpin * scale.spin,
  };
}

/**
 * 붙여 넣은 티처블 머신 링크를 정리한다. 모델 공유 링크 모양이 아니면 null.
 *
 * 정해진 주소만 받는 이유: 이 주소에서 모델 파일(model.json, metadata.json)을
 * 내려받아 실행하기 때문이다. 아무 주소나 받으면 학생이 엉뚱한 링크를 붙여 넣었을
 * 때 알 수 없는 오류가 난다.
 */
export function normalizeTmUrl(input: string): string | null {
  const trimmed = input.trim();
  const m = /^https:\/\/teachablemachine\.withgoogle\.com\/models\/([A-Za-z0-9_-]+)\/?(?:[?#].*)?$/.exec(
    trimmed,
  );
  if (m === null) return null;
  return `https://teachablemachine.withgoogle.com/models/${m[1]}/`;
}
