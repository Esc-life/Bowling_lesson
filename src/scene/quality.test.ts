import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AutoQuality,
  FramePace,
  LIGHTEST,
  PIXEL_STEPS,
  pixelRatioFor,
  recallStep,
  rememberStep,
  RenderQuality,
  type Pace,
} from './quality';

describe('그림 크기', () => {
  /** 실제로 그리는 점의 수 (백만) */
  const drawn = (w: number, h: number, dpr: number, step: number | null): number =>
    (w * h * pixelRatioFor(w, h, dpr, step) ** 2) / 1e6;

  it('4K TV를 세워 300%로 써도 풀HD만큼만 그린다', () => {
    expect(pixelRatioFor(720, 1280, 3, 0)).toBeCloseTo(1.5);
    expect(drawn(720, 1280, 3, 0)).toBeCloseTo(2.07, 2);
  });

  it('풀HD 이하 화면은 화면의 점 그대로 그린다', () => {
    expect(pixelRatioFor(1536, 824, 1.25, 0)).toBe(1.25); // 노트북 125%
    expect(pixelRatioFor(1080, 1920, 1, 0)).toBe(1); // 세운 풀HD TV
    expect(pixelRatioFor(1366, 768, 1, 0)).toBe(1);
  });

  it('단계가 뒤로 갈수록 가볍고, 촘촘함을 다 쓰기로 하면 줄이지 않는다', () => {
    const sizes = PIXEL_STEPS.map((_, step) => drawn(720, 1280, 3, step));
    expect(sizes).toEqual([...sizes].sort((a, b) => b - a));
    expect(sizes[LIGHTEST]).toBeCloseTo(0.59, 2);
    expect(pixelRatioFor(720, 1280, 3, null)).toBe(2);
  });
});

describe('굴러가는 모습이 버거운지 가리기', () => {
  let pace: FramePace;
  let now: number;
  beforeEach(() => {
    pace = new FramePace();
    now = 1000;
    pace.add(now, false);
  });

  /** 간격들을 되풀이하며 seconds초를 흘려보내고, 그사이 나온 판정을 모은다 */
  function run(rolling: boolean, seconds: number, ...gaps: number[]): Pace[] {
    const out: Pace[] = [];
    const end = now + seconds * 1000;
    for (let i = 0; now < end; i++) {
      now += gaps[i % gaps.length]!;
      const p = pace.add(now, rolling);
      if (p !== null) out.push(p);
    }
    return out;
  }

  it('초당 60장이면 부드럽고, 30장이면 느리다', () => {
    run(false, 2, 16.7);
    expect(new Set(run(true, 3.1, 16.7))).toEqual(new Set(['smooth']));
    expect(pace.rollingFps).toBeCloseTo(60, 0);
    run(false, 1, 16.7);
    expect(new Set(run(true, 3.1, 33.3))).toEqual(new Set(['slow']));
    expect(pace.rollingFps).toBeCloseTo(30, 0);
  });

  it('두세 장에 한 장씩 늦으면 느린 것, 어쩌다 한 번 덜컥한 것은 아니다', () => {
    expect(run(true, 1.2, 16.7, 16.7, 33.3)).toEqual(['slow']);
    run(false, 0.5, 16.7);
    expect(run(true, 1.2, ...new Array(30).fill(16.7), 200)).toEqual(['smooth']);
  });

  it('아주 느려서 1초에 몇 장뿐이어도 알아챈다', () => {
    expect(run(true, 1.3, 300)).toEqual(['slow']);
  });

  it('1초에 30번만 바뀌는 TV에서는 30장이면 다 그린 것이다', () => {
    run(false, 3, 33.3);
    expect(pace.refreshMs).toBeCloseTo(33.3);
    expect(run(true, 1.2, 33.3)).toEqual(['smooth']);
    run(false, 1, 33.3);
    expect(run(true, 1.2, 33.3, 66.7)).toEqual(['slow']);
  });

  it('기다리는 동안 인식 때문에 장면이 자주 늦어도 화면이 바뀌는 간격은 제대로 안다', () => {
    run(false, 4, 33.3, 50, 16.7, 33.3);
    expect(pace.refreshMs).toBeCloseTo(16.7);
  });

  it('120Hz 화면이어도 60장이면 충분하다', () => {
    run(false, 1, 8.3);
    expect(run(true, 1.1, 16.7)).toEqual(['smooth']);
  });

  it('창을 내렸다 올린 동안은 재지 않는다', () => {
    run(true, 0.9, 16.7);
    now += 60_000;
    expect(pace.add(now, true)).toBeNull();
    expect(run(true, 0.9, 16.7)).toEqual([]);
  });

  it('공이 멈추면 재던 것을 버린다 — 짧게 끊긴 것들을 이어 붙이지 않는다', () => {
    for (let i = 0; i < 4; i++) {
      expect(run(true, 0.6, 33.3)).toEqual([]);
      run(false, 0.3, 16.7);
    }
  });

  it('다른 화면으로 옮기면 처음부터 다시 잰다', () => {
    run(false, 2, 33.3);
    run(true, 1.2, 33.3);
    pace.reset();
    expect(pace.refreshMs).toBeNull();
    expect(pace.rollingFps).toBeNull();
  });
});

describe('저절로 맞추기', () => {
  const feed = (q: AutoQuality, pace: Pace, times: number): number => {
    let changes = 0;
    for (let i = 0; i < times; i++) if (q.judge(pace)) changes++;
    return changes;
  };

  it('느리면 곧바로 한 단계씩, 가장 가벼운 단계까지만 내려간다', () => {
    const q = new AutoQuality();
    expect(q.judge('slow')).toBe(true);
    expect(q.step).toBe(1);
    expect(feed(q, 'slow', 10)).toBe(LIGHTEST - 1);
    expect(q.step).toBe(LIGHTEST);
  });

  it('그럭저럭이면 그대로 둔다', () => {
    const q = new AutoQuality(1);
    expect(feed(q, 'ok', 100)).toBe(0);
    expect(q.step).toBe(1);
  });

  it('지난번에 낮춰 둔 PC도 한참 부드러우면 다시 또렷해진다', () => {
    const q = new AutoQuality(2);
    feed(q, 'smooth', 9);
    expect(q.step).toBe(2);
    feed(q, 'smooth', 1);
    expect(q.step).toBe(1);
    feed(q, 'smooth', 10);
    expect(q.step).toBe(0);
    expect(feed(q, 'smooth', 100)).toBe(0);
  });

  it('올렸다가 또 느리면 갈수록 뜸하게 해 본다 — 오락가락하지 않는다', () => {
    const q = new AutoQuality(0);
    const waits: number[] = [];
    let calm = 0;
    // 1단계는 부드럽고 0단계는 느린 PC로 굴림 1000초
    for (let s = 0; s < 1000; s++) {
      const was = q.step;
      if (!q.judge(q.step === 0 ? 'slow' : 'smooth')) calm++;
      else if (was === 1) {
        waits.push(calm + 1);
        calm = 0;
      }
    }
    expect(waits).toEqual([40, 160, 640]);
    expect(q.step).toBe(1);
  });
});

let saved: Map<string, string>;
beforeEach(() => {
  saved = new Map();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => saved.get(k) ?? null,
    setItem: (k: string, v: string) => void saved.set(k, v),
  });
});
afterEach(() => vi.unstubAllGlobals());

describe('렌더러에 잇기', () => {
  const laptop = '1536x864@1.25';
  const tv = '720x1280@3.00';
  const target = { screen: laptop, detail: 0 as number | null, setDetail: (d: number | null) => void (target.detail = d) };
  let quality: RenderQuality;
  let now: number;
  const start = (): void => {
    quality = new RenderQuality(target);
    now = 0;
  };
  const roll = (seconds: number, fps: number): void => {
    for (let i = 0; i < seconds * fps; i++) quality.frame((now += 1000 / fps), true);
  };
  beforeEach(() => {
    target.screen = laptop;
    target.detail = 0;
    start();
  });

  it('TV로 옮겨 느려지면 가볍게 그리고, 노트북으로 돌아오면 다시 또렷하다', () => {
    roll(3, 60);
    expect(target.detail).toBe(0);
    target.screen = tv;
    roll(2.5, 25);
    expect(target.detail).toBe(2);
    target.screen = laptop;
    roll(0.1, 60);
    expect(target.detail).toBe(0);
  });

  it('다음에 켤 때는 처음부터 지난번에 맞춘 대로 그린다', () => {
    target.screen = tv;
    roll(1.3, 25);
    expect(target.detail).toBe(1);
    target.detail = 0;
    start();
    quality.frame(1, false);
    expect(target.detail).toBe(1);
  });

  it('사람이 고른 대로면 저절로 바뀌지 않는다. 저절로로 되돌리면 다시 맞춘다', () => {
    quality.setMode('sharp');
    roll(5, 25);
    expect(target.detail).toBeNull();
    expect(quality.rollingFps).toBeCloseTo(25);
    quality.setMode('fast');
    roll(15, 60);
    expect(target.detail).toBe(LIGHTEST);
    quality.setMode('auto');
    expect(target.detail).toBe(0);
    roll(1.3, 25);
    expect(target.detail).toBe(1);
  });
});

describe('화면마다 기억하기', () => {
  it('노트북 화면과 TV를 따로 기억한다', () => {
    rememberStep('720x1280@3', 2);
    rememberStep('1536x864@1.25', 1);
    expect(recallStep('720x1280@3')).toBe(2);
    expect(recallStep('1536x864@1.25')).toBe(1);
    expect(recallStep('처음 보는 화면')).toBe(0);
  });

  it('저장된 것이 망가졌거나 저장소가 막혀 있어도 게임은 시작된다', () => {
    for (const bad of ['{', 'null', '3', '{"tv":9}', '{"tv":"2"}', '{"tv":1.5}', '{"tv":-1}']) {
      saved.set('bowling3d.quality.v1', bad);
      expect(recallStep('tv')).toBe(0);
    }
    vi.stubGlobal('localStorage', undefined);
    expect(recallStep('tv')).toBe(0);
    expect(() => rememberStep('tv', 1)).not.toThrow();
  });
});
