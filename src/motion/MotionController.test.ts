import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Game } from '../core/Game';
import type { Handedness } from '../rules/pinLayout';
import { DEFAULT_LABELS } from './labels';
import { DEFAULT_MOTION_CONFIG } from './MotionConfig';
import { MotionController, type MotionStatus } from './MotionController';
import { simulatePose, type PoseClassifier, type PoseEstimate } from './PoseClassifier';

/** 컨트롤러가 게임에서 보는 것만 흉내 낸다 */
class FakeGame {
  hand: Handedness = 'right';
  readonly machine = { phase: 'aiming' };
  readonly input = { enabled: true, startX: 0 };
  readonly throws: number[] = [];

  get match(): unknown {
    return { active: { handedness: this.hand } };
  }

  setStartX(x: number): void {
    this.input.startX = x;
  }

  throwProgrammatically({ power }: { power: number }): void {
    this.throws.push(power);
    this.machine.phase = 'thrown';
    this.input.enabled = false;
  }
}

/** 카메라 없이, 정해 준 자세를 돌려주는 분류기 */
class FakeClassifier implements PoseClassifier {
  readonly needsCamera: boolean = false;
  readonly classNames = Object.values(DEFAULT_LABELS);
  next: () => Promise<PoseEstimate> = () => this.pose(null);
  dispose = vi.fn();

  constructor(private readonly game: FakeGame) {}

  private pose(key: '1' | '2' | '3' | null, heldMs = 900): Promise<PoseEstimate> {
    return new Promise((r) => setTimeout(() => r(simulatePose(key, heldMs, this.game.hand)), 50));
  }

  hold(key: '1' | '2' | '3' | null): void {
    this.next = () => this.pose(key);
  }

  estimate(): Promise<PoseEstimate> {
    return this.next();
  }
}

function fakeElement(): unknown {
  return { getContext: () => ({}), play: () => Promise.resolve() };
}

let game: FakeGame;
let classifier: FakeClassifier;
let status: MotionStatus;
let covered: boolean;
let motion: MotionController;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('window', globalThis);
  vi.stubGlobal('document', { createElement: fakeElement });
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  game = new FakeGame();
  classifier = new FakeClassifier(game);
  covered = false;
  motion = new MotionController(
    game as unknown as Game,
    { onStatus: (s) => (status = s), onReset: () => undefined },
    () => covered,
  );
  motion.setClassifier(classifier);
});

afterEach(async () => {
  motion.stop();
  await vi.advanceTimersByTimeAsync(20_000);
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);

async function act(...steps: ['1' | '2' | '3' | null, number][]): Promise<void> {
  for (const [key, ms] of steps) {
    classifier.hold(key);
    await wait(ms);
  }
}

describe('던지기', () => {
  it('준비 → 백스윙 → 팔로스루로 던지고, 다 구르고 나면 기다리라고 한다', async () => {
    motion.start();
    await act([null, 800], ['1', 1000], ['2', 500], ['3', 400]);
    expect(game.throws).toHaveLength(1);
    expect(status.phase).toBe('thrown');
    expect(status.lastPower).toBeCloseTo(game.throws[0]!);

    // 온라인 대전에서 남이 던질 차례이거나, 핀을 다시 세우는 중이다
    game.machine.phase = 'aiming';
    await act([null, 300]);
    expect(status.phase).toBe('off');

    game.input.enabled = true;
    await wait(300);
    expect(status.phase).toBe('aim');
  });

  it('다른 창이 레인을 덮고 있으면 던지지 않는다', async () => {
    motion.start();
    covered = true;
    await act([null, 800], ['1', 1000], ['2', 500], ['3', 500]);
    expect(game.throws).toHaveLength(0);
    covered = false;
    await act([null, 800], ['1', 1000], ['2', 500], ['3', 500]);
    expect(game.throws).toHaveLength(1);
  });

  it('모델 없이 관절만 보는 부품을 끼우면 깐깐하게 해도 관절을 본다', () => {
    motion.applyConfig({ ...DEFAULT_MOTION_CONFIG, sensitivity: 'strict' });
    expect(motion.machine.tuning.useJoints).toBe(false);
    // 노는 도중에 바꿔도 맞춰진 던지는 자리는 그대로 둔다
    motion.machine.homeX = 0.42;
    motion.setClassifier(Object.assign(new FakeClassifier(game), { classNames: [] }));
    expect(motion.machine.tuning.useJoints).toBe(true);
    expect(motion.machine.homeX).toBe(0.42);
    motion.setClassifier(new FakeClassifier(game));
    expect(motion.machine.tuning.useJoints).toBe(false);
  });

  it('던지는 사이에 손을 바꾸면 처음부터 다시 본다', async () => {
    motion.start();
    await act([null, 800], ['1', 1000]);
    expect(status.phase).toBe('swing');
    game.hand = 'left';
    await act([null, 200]);
    expect(status.phase).toBe('aim');
  });
});

describe('인식하는 간격', () => {
  /** 이 자세를 1초 동안 몇 번 보는가. 추론 한 번에 ms가 걸리는 PC에서 */
  async function looks(key: '1' | null, ms: number): Promise<number> {
    let n = 0;
    classifier.next = () =>
      new Promise((r) => {
        n++;
        setTimeout(() => r(simulatePose(key, 900, 'right')), ms);
      });
    await wait(1000);
    return n;
  }

  it('기다리는 동안은 1초에 15번만 보고, 준비를 알아본 뒤 스윙은 쉬지 않고 본다', async () => {
    motion.start();
    await act([null, 800]);
    expect(await looks(null, 10)).toBeLessThanOrEqual(16);
    await act(['1', 1000]);
    expect(status.phase).toBe('swing');
    expect(await looks('1', 10)).toBeGreaterThanOrEqual(80);
  });

  it('느린 PC에서는 기다리는 동안에도 쉬지 않는다', async () => {
    motion.start();
    await act([null, 800]);
    expect(await looks(null, 100)).toBeGreaterThanOrEqual(9);
  });

  it('설정 창에서 살펴볼 때는 이 PC가 낼 수 있는 만큼 본다', async () => {
    motion.setMonitor(() => undefined);
    expect(await looks(null, 10)).toBeGreaterThanOrEqual(80);
    motion.setMonitor(null);
  });
});

describe('인식이 멈췄을 때', () => {
  it('추론이 영영 안 끝나면 알리고, 되살아나면 이어 간다', async () => {
    motion.start();
    await wait(500);
    expect(status.trouble).toBeNull();
    // 그래픽 장치를 잃으면 실패도 성공도 하지 않는다
    classifier.next = () => new Promise(() => undefined);
    await wait(5000);
    expect(status.trouble).toBeNull();
    await wait(6000);
    expect(status.trouble).toBe('engine');
    classifier.hold(null);
    await wait(11_000);
    expect(status.trouble).toBeNull();
  });

  it('거푸 실패해도 알린다. 한두 번 실패한 것은 넘어간다', async () => {
    motion.start();
    classifier.next = () => Promise.reject(new Error('context lost'));
    await wait(450);
    expect(status.trouble).toBeNull();
    await wait(1500);
    expect(status.trouble).toBe('engine');
  });
});

describe('카메라가 끊겼을 때', () => {
  it('쓰던 카메라를 기다렸다가, 꽂히면 저절로 이어 본다', async () => {
    let plugged = false;
    let live = false;
    const saved = { deviceId: 'usb', label: 'USB 웹캠' };
    const open = vi.spyOn(motion.feed, 'open').mockImplementation((c) => {
      if (!plugged) return Promise.reject(new Error('없음'));
      live = true;
      return Promise.resolve(c);
    });
    vi.spyOn(motion.feed, 'isLive', 'get').mockImplementation(() => live);
    vi.spyOn(motion.feed, 'grab').mockReturnValue('ok');
    Object.assign(classifier, { needsCamera: true });

    motion.start();
    motion.waitForCamera(saved);
    await wait(5000);
    expect(status.trouble).toBe('camera');
    expect(open.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(open).toHaveBeenLastCalledWith(saved);

    plugged = true;
    await wait(2500);
    expect(status.trouble).toBeNull();
    expect(status.phase).toBe('aim');
  });
});
