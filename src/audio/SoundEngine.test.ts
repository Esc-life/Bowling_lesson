import { afterEach, beforeEach, expect, it, vi } from 'vitest';

/** 무엇을 불러도 받아 주는 소리 부품. 재생을 시작하면 센다 */
let started: number;
function node(): unknown {
  const self: unknown = new Proxy(() => self, {
    get: (_t, key) => {
      if (key === 'start') return () => started++;
      if (key === 'getChannelData') return () => new Float32Array(8);
      return key === Symbol.toPrimitive ? () => 0 : self;
    },
    set: () => true,
  });
  return self;
}

let context: { state: string; resume: ReturnType<typeof vi.fn> };
let Sound: (typeof import('./SoundEngine'))['Sound'];

beforeEach(async () => {
  started = 0;
  const parts = node();
  class FakeAudioContext {
    state = 'suspended';
    currentTime = 0;
    sampleRate = 8;
    resume = vi.fn(async () => undefined);
    createGain = (): unknown => parts;
    createBuffer = (): unknown => parts;
    createBufferSource = (): unknown => parts;
    createBiquadFilter = (): unknown => parts;
    createOscillator = (): unknown => parts;
    constructor() {
      context = this;
    }
  }
  vi.stubGlobal('window', { AudioContext: FakeAudioContext });
  vi.resetModules();
  ({ Sound } = await import('./SoundEngine'));
});
afterEach(() => vi.unstubAllGlobals());

it('브라우저가 막은 동안의 소리는 쌓아 두지 않는다 — 풀릴 때 한꺼번에 터진다', () => {
  for (let i = 0; i < 20; i++) Sound.pinHit(1);
  expect(started).toBe(0);

  context.state = 'running'; // 화면을 눌러 풀렸다
  Sound.pinHit(1);
  expect(started).toBeGreaterThan(0);
});

it('막혀 있으면 소리를 낼 때마다 풀어 달라고 다시 청한다', () => {
  Sound.unlock();
  const asked = context.resume.mock.calls.length;
  Sound.pinHit(1);
  expect(context.resume.mock.calls.length).toBe(asked + 1);

  context.state = 'running';
  Sound.pinHit(1);
  expect(context.resume.mock.calls.length).toBe(asked + 1);
});
