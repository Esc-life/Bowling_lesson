import { createTeachable } from '@teachablemachine/pose';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Handedness } from '../rules/pinLayout';
import { MotionMachine, type MotionEvent } from './MotionMachine';
import {
  ConnectionError,
  JointClassifier,
  readLabels,
  readWeightsPath,
  simulatePose,
  TeachableClassifier,
} from './PoseClassifier';

vi.mock('@teachablemachine/pose', () => ({ createTeachable: vi.fn() }));

describe('readLabels', () => {
  it('포즈 모델이면 클래스 이름을 돌려준다', () => {
    const meta = { packageName: '@teachablemachine/pose', labels: ['준비', '기타'] };
    expect(readLabels(JSON.stringify(meta))).toEqual(['준비', '기타']);
  });

  it('이미지·소리 프로젝트로 만든 모델은 포즈 프로젝트로 만들라고 알려 준다', () => {
    const image = { packageName: '@teachablemachine/image', labels: ['준비'] };
    expect(() => readLabels(JSON.stringify(image))).toThrow('포즈 프로젝트');
    expect(() => readLabels(JSON.stringify({ wordLabels: 3 }))).toThrow('포즈 프로젝트');
  });

  it('모델이 아닌 웹페이지면 링크를 확인하라고 알려 준다', () => {
    expect(() => readLabels('<!doctype html><html></html>')).toThrow('모델 링크가 아니에요');
  });
});

describe('readWeightsPath', () => {
  it('가중치 파일 이름을 찾는다', () => {
    expect(readWeightsPath(JSON.stringify({ weightsManifest: [{ paths: ['weights.bin'] }] }))).toBe('weights.bin');
  });

  it('모양이 다르면 거절한다', () => {
    expect(() => readWeightsPath('{}')).toThrow();
    expect(() => readWeightsPath(JSON.stringify({ weightsManifest: [{ paths: ['a', 'b'] }] }))).toThrow();
  });
});

describe('모델 받기에 실패했을 때', () => {
  afterEach(() => vi.unstubAllGlobals());

  /** 모델 서버가 이렇게 답할 때 나는 오류 */
  async function failure(answer: () => Promise<Response>): Promise<Error> {
    vi.stubGlobal('fetch', answer);
    return TeachableClassifier.load('https://teachablemachine.withgoogle.com/models/abc/').then(
      () => expect.unreachable(),
      (e: Error) => e,
    );
  }

  it('인터넷 탓이면 다시 해 볼 수 있다고 알린다', async () => {
    const offline = await failure(() => Promise.reject(new TypeError('Failed to fetch')));
    expect(offline).toBeInstanceOf(ConnectionError);
    expect(offline.message).toContain('인터넷 연결을 확인');

    const busy = await failure(async () => new Response('', { status: 503 }));
    expect(busy).toBeInstanceOf(ConnectionError);
    expect(busy.message).toContain('503');
  });

  it('받는 도중에 끊겨도 우리말로 알린다', async () => {
    const cut = new ReadableStream({ start: (c) => c.error(new TypeError('network error')) });
    const e = await failure(async () => new Response(cut));
    expect(e).toBeInstanceOf(ConnectionError);
    expect(e.message).toContain('인터넷 연결을 확인');
  });

  it('링크가 틀린 것은 다시 해도 소용없다', async () => {
    const e = await failure(async () => new Response('Not Found', { status: 404 }));
    expect(e).not.toBeInstanceOf(ConnectionError);
    expect(e.message).toContain('이 링크에 모델이 없어요');
  });
});

describe('모델 없이 카메라만으로 할 때', () => {
  const canvas = {} as HTMLCanvasElement;
  const net = { estimatePose: vi.fn(), dispose: vi.fn() };

  beforeEach(() => {
    vi.stubGlobal('document', { createElement: () => ({}) });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    net.estimatePose.mockReset().mockResolvedValue({ pose: undefined });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('관절만 돌려주고 확률은 없다', async () => {
    vi.mocked(createTeachable).mockResolvedValue(net as never);
    const classifier = await JointClassifier.load();
    // 첫 학생이 기다리지 않게 미리 한 번 돌려 둔다
    expect(net.estimatePose).toHaveBeenCalledTimes(1);
    expect(await classifier.estimate(canvas)).toEqual({ classes: [], keypoints: [] });

    const keypoints = [{ part: 'nose', score: 0.9, position: { x: 1, y: 2 } }];
    net.estimatePose.mockResolvedValue({ pose: { keypoints } });
    expect(await classifier.estimate(canvas)).toEqual({ classes: [], keypoints });
    classifier.dispose();
    expect(net.dispose).toHaveBeenCalledTimes(1);
  });

  it('관절 인식 부품을 못 받으면 다시 해 볼 수 있다고 알린다', async () => {
    vi.mocked(createTeachable).mockRejectedValue(new TypeError('Failed to fetch'));
    const e: unknown = await JointClassifier.load().catch((x: unknown) => x);
    expect(e).toBeInstanceOf(ConnectionError);
    expect((e as Error).message).toContain('관절 인식 부품');
  });
});

describe('키보드 시험', () => {
  /** 키를 차례로 누르고 있는다 (null = 손을 뗌). 초당 15장 */
  function press(hand: Handedness, ...keys: ['1' | '2' | '3' | null, number][]): MotionEvent[] {
    const m = new MotionMachine();
    m.hand = hand;
    m.arm();
    const events: MotionEvent[] = [];
    let t = 0;
    for (const [key, ms] of keys) {
      for (const from = t; t < from + ms; t += 66) {
        events.push(...m.push({ ...simulatePose(key, t - from, hand), width: 320, height: 320, t }));
      }
    }
    return events;
  }
  const powerOf = (events: MotionEvent[]): number | undefined =>
    events.flatMap((e) => (e.type === 'throw' ? [e.power] : []))[0];

  it.each(['right', 'left'] as const)('%s손: 1 → 2 → 3으로 던져지고, 2를 오래 누를수록 세다', (hand) => {
    const short = press(hand, [null, 600], ['1', 900], ['2', 300], ['3', 400]);
    expect(short.map((e) => e.type)).toEqual(['locked', 'backswing', 'throw']);
    const long = press(hand, [null, 600], ['1', 900], ['2', 1000], ['3', 400]);
    expect(powerOf(short)).toBeLessThan(0.7);
    expect(powerOf(long)).toBeGreaterThan(0.9);
  });

  it.each(['right', 'left'] as const)('%s손: 2를 건너뛰면 던져지지 않는다', (hand) => {
    const events = press(hand, [null, 600], ['1', 900], [null, 900], ['3', 900]);
    expect(events.map((e) => e.type)).toEqual(['locked']);
  });
});
