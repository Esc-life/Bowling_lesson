/**
 * 3D 그림을 얼마나 촘촘하게 그릴지 정한다.
 *
 * 큰 TV는 점이 노트북 화면의 네 배까지 촘촘하다(4K). 그 점을 다 채워 그리면 학교
 * 노트북의 그래픽 칩이 못 따라가 공이 뚝뚝 끊긴다. 3D만 조금 작게 그려 늘려 보여
 * 주면 몇 걸음 떨어져서는 티가 나지 않는다. 글자와 단추는 브라우저가 따로 그리므로
 * 그대로 또렷하다.
 *
 *  - 아무리 촘촘한 화면이어도 풀HD만큼까지만 그린다.
 *  - 그래도 버거우면 공이 굴러가는 모습을 재서 한 단계씩 가볍게 그린다(AutoQuality).
 */

/** 단계마다 그리는 점의 수. 앞이 선명하고 뒤로 갈수록 가볍다 */
export const PIXEL_STEPS = [1920 * 1080, 1600 * 900, 1280 * 720, 1024 * 576] as const;
export const LIGHTEST = PIXEL_STEPS.length - 1;

/** 사람이 고르는 방식. auto = 버거우면 저절로 가볍게, sharp = 늘 또렷하게, fast = 늘 가볍게 */
export type QualityMode = 'auto' | 'sharp' | 'fast';

export function isQualityMode(v: unknown): v is QualityMode {
  return v === 'auto' || v === 'sharp' || v === 'fast';
}

/**
 * CSS 1px을 3D 점 몇 개로 그릴지.
 * @param step PIXEL_STEPS의 몇 번째까지만 그릴지. null이면 화면이 촘촘한 만큼 다 그린다
 */
export function pixelRatioFor(width: number, height: number, dpr: number, step: number | null): number {
  const native = Math.min(dpr, 2);
  if (step === null) return native;
  return Math.min(native, Math.sqrt(PIXEL_STEPS[step]! / (width * height)));
}

/** 장면 사이가 이보다 벌어지면 느린 게 아니라 창이 가려졌거나 PC가 잠들었던 것이다 (ms) */
const PAUSE_MS = 1000;
/** 굴러가는 모습을 이만큼 볼 때마다 한 번 판정한다 (ms) */
const WINDOW_MS = 1000;
/** 화면이 바뀌는 간격을 어림할 때 보는 장면 수 */
const IDLE_SAMPLES = 120;
const MIN_IDLE_SAMPLES = 30;
/** 초당 60장이면 충분하다. 120Hz 화면이라고 두 배로 그리게 하지 않는다 */
const ENOUGH_MS = 1000 / 60;

export type Pace = 'slow' | 'ok' | 'smooth';

/**
 * 공이 굴러가는 동안의 장면 간격으로 이 PC가 버거워하는지 가린다.
 *
 * 화면 자체가 1초에 30번만 바뀌는 TV도 있다(4K를 오래된 HDMI로 이은 경우). 그때는
 * 가볍게 그려도 더 부드러워지지 않으므로, 아무것도 안 움직일 때의 간격과 견준다.
 */
export class FramePace {
  /** 마지막으로 잰, 공이 굴러갈 때의 초당 장면 수. 아직 안 쟀으면 null */
  rollingFps: number | null = null;

  private last = 0;
  private readonly idle: number[] = [];
  private rolling: number[] = [];

  /** 화면이 바뀌는 간격 (ms). 아직 모르면 null */
  get refreshMs(): number | null {
    if (this.idle.length < MIN_IDLE_SAMPLES) return null;
    // 인식이 그래픽 칩을 쓰느라 늦은 장면이 섞이므로 빠른 쪽을 본다
    return [...this.idle].sort((a, b) => a - b)[Math.floor(this.idle.length / 10)]!;
  }

  /**
   * 장면마다 한 번 부른다.
   * @param now 이번 장면의 시각 (ms, requestAnimationFrame이 준 것)
   * @param drewRolling 바로 앞 장면에서 굴러가는 공을 그렸는가
   * @returns 한 판정이 나왔으면 그 결과
   */
  add(now: number, drewRolling: boolean): Pace | null {
    const gap = now - this.last;
    this.last = now;

    if (gap <= 0 || gap > PAUSE_MS || !drewRolling) {
      this.rolling = [];
      if (gap > 0 && gap <= PAUSE_MS && this.idle.push(gap) > IDLE_SAMPLES) this.idle.shift();
      return null;
    }
    this.rolling.push(gap);
    const gaps = this.rolling;
    const total = gaps.reduce((a, b) => a + b, 0);
    if (total < WINDOW_MS) return null;

    this.rolling = [];
    this.rollingFps = (gaps.length * 1000) / total;
    // 어쩌다 한 번 덜컥한 장면은 빼고 본다
    const usual = gaps.sort((a, b) => a - b).slice(0, Math.max(1, Math.floor(gaps.length * 0.9)));
    const mean = usual.reduce((a, b) => a + b, 0) / usual.length;
    const target = Math.max(this.refreshMs ?? ENOUGH_MS, ENOUGH_MS);
    if (mean > target * 1.25) return 'slow';
    return mean < target * 1.08 ? 'smooth' : 'ok';
  }

  /** 다른 화면으로 옮겼다. 앞 화면에서 잰 것은 버린다 */
  reset(): void {
    this.rollingFps = null;
    this.idle.length = 0;
    this.rolling = [];
  }
}

/** 굴러가는 모습이 이만큼(초) 내리 부드러우면 한 단계 또렷하게 해 본다. 공 서너 번쯤 */
const CLIMB_AFTER = 10;

/**
 * 버거우면 한 단계 가볍게, 한참 부드러우면 한 단계 또렷하게.
 *
 * 다시 또렷하게 해 보는 것은, PC를 막 켰을 때처럼 잠깐 느렸던 탓에 흐린 그림으로 굳지
 * 않게 하려는 것이다. 해 봤다가 또 느리면 다음에는 네 배를 기다리므로 오락가락하지 않는다.
 */
export class AutoQuality {
  private calm = 0;
  private fails: number[] = PIXEL_STEPS.map(() => 0);

  constructor(private current = 0) {}

  get step(): number {
    return this.current;
  }

  /** @returns 단계가 바뀌었으면 true */
  judge(pace: Pace): boolean {
    this.calm = pace === 'smooth' ? this.calm + 1 : 0;
    if (pace === 'slow' && this.current < LIGHTEST) {
      this.fails[this.current]!++;
      this.current++;
      return true;
    }
    if (this.current > 0 && this.calm >= CLIMB_AFTER * 4 ** this.fails[this.current - 1]!) {
      this.calm = 0;
      this.current--;
      return true;
    }
    return false;
  }
}

/** 화면 설정 창에 보여 줄 지금 상태 */
export type ScreenInfo = {
  /** 창이 차지한 화면의 점 [가로, 세로] */
  window: readonly [number, number];
  /** 3D를 그리는 점 [가로, 세로] */
  picture: readonly [number, number];
  /** 화면이 1초에 바뀌는 횟수. 아직 모르면 null */
  refreshHz: number | null;
  /** 공이 굴러갈 때 1초에 그린 장면 수. 아직 안 굴렸으면 null */
  rollingFps: number | null;
  /** 그래픽 칩 이름. 브라우저가 알려 주는 그대로 */
  gpu: string;
};

/** 규칙을 렌더러에 잇는다. 화면마다 맞춘 단계를 기억해 다음에 켤 때는 처음부터 그 단계로 그린다 */
export class RenderQuality {
  private readonly pace = new FramePace();
  private auto = new AutoQuality();
  private mode: QualityMode = 'auto';
  private screen = '';

  /** @param target 3D를 그리는 쪽. screen은 창이 지금 어느 화면에 있는지 */
  constructor(private readonly target: { readonly screen: string; setDetail(step: number | null): void }) {}

  get rollingFps(): number | null {
    return this.pace.rollingFps;
  }

  get refreshHz(): number | null {
    const ms = this.pace.refreshMs;
    return ms === null ? null : 1000 / ms;
  }

  setMode(mode: QualityMode): void {
    this.mode = mode;
    this.apply();
  }

  /** 장면을 그리기 직전마다 부른다 (FramePace.add 참고) */
  frame(now: number, drewRolling: boolean): void {
    if (this.target.screen !== this.screen) {
      this.screen = this.target.screen;
      this.pace.reset();
      this.auto = new AutoQuality(recallStep(this.screen));
      this.apply();
    }
    const pace = this.pace.add(now, drewRolling);
    if (pace === null || this.mode !== 'auto' || !this.auto.judge(pace)) return;
    rememberStep(this.screen, this.auto.step);
    this.apply();
  }

  private apply(): void {
    this.target.setDetail(this.mode === 'sharp' ? null : this.mode === 'fast' ? LIGHTEST : this.auto.step);
  }
}

const STORAGE_KEY = 'bowling3d.quality.v1';

/** 이 화면에서 지난번에 맞춘 단계. 처음 보는 화면이면 0 */
export function recallStep(screen: string): number {
  const v = readSteps()[screen];
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= LIGHTEST ? v : 0;
}

export function rememberStep(screen: string, step: number): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...readSteps(), [screen]: step }));
  } catch {
    /* 저장하지 못하면 다음에 켤 때 다시 맞추면 된다 */
  }
}

function readSteps(): Record<string, unknown> {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}');
    return typeof v === 'object' && v !== null ? { ...v } : {};
  } catch {
    return {};
  }
}
