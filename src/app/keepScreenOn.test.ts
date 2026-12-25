import { afterEach, beforeEach, expect, it, vi } from 'vitest';

/** 브라우저가 내주는 "화면 켜 두기" */
class Lock {
  released = false;
  release = async (): Promise<void> => {
    this.released = true;
  };
}

let locks: Lock[];
let hidden: boolean;
let page: EventTarget;
let keepScreenOn: (on: boolean) => void;
const settle = (): Promise<void> => new Promise((r) => setTimeout(r));
const held = (): number => locks.filter((l) => !l.released).length;

beforeEach(async () => {
  locks = [];
  hidden = false;
  page = Object.defineProperty(new EventTarget(), 'hidden', { get: () => hidden });
  vi.stubGlobal('document', page);
  vi.stubGlobal('navigator', {
    wakeLock: {
      request: async () => {
        locks.push(new Lock());
        return locks.at(-1);
      },
    },
  });
  vi.resetModules();
  ({ keepScreenOn } = await import('./keepScreenOn'));
});
afterEach(() => vi.unstubAllGlobals());

it('켜져 있는 동안 한 번만 붙잡고, 끄면 놓는다', async () => {
  for (let i = 0; i < 5; i++) keepScreenOn(true);
  await settle();
  keepScreenOn(true);
  await settle();
  expect(locks).toHaveLength(1);
  expect(held()).toBe(1);

  keepScreenOn(false);
  expect(held()).toBe(0);
});

it('창을 내렸다 올리면 다시 붙잡는다', async () => {
  keepScreenOn(true);
  await settle();
  hidden = true;
  await locks[0]!.release(); // 창을 내리면 브라우저가 놓아 버린다
  page.dispatchEvent(new Event('visibilitychange'));
  await settle();
  expect(held()).toBe(0);

  hidden = false;
  page.dispatchEvent(new Event('visibilitychange'));
  await settle();
  expect(held()).toBe(1);
});

it('붙잡는 답을 기다리는 사이에 꺼도 붙잡은 채로 남지 않는다', async () => {
  keepScreenOn(true);
  keepScreenOn(false);
  await settle();
  expect(held()).toBe(0);
});

it('거절당하거나 이 기능이 없는 브라우저여도 게임은 이어진다', async () => {
  vi.stubGlobal('navigator', { wakeLock: { request: () => Promise.reject(new Error('배터리 부족')) } });
  keepScreenOn(true);
  await settle();
  vi.stubGlobal('navigator', {});
  expect(() => keepScreenOn(true)).not.toThrow();
});
