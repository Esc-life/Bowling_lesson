import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CameraFeed,
  CameraMissingError,
  CameraSupersededError,
  describeCameraError,
  findCamera,
  type CameraInfo,
} from './CameraFeed';

const cams = [
  { deviceId: 'a', label: '내장 카메라' },
  { deviceId: 'b', label: 'USB 웹캠' },
];

describe('findCamera', () => {
  it('번호로 먼저 찾고, 번호가 바뀌었으면 이름으로 찾는다', () => {
    expect(findCamera(cams, { deviceId: 'b', label: '' })?.label).toBe('USB 웹캠');
    expect(findCamera(cams, { deviceId: '옛 번호', label: 'USB 웹캠' })?.deviceId).toBe('b');
  });

  it('둘 다 없으면 null — 다른 카메라로 몰래 바꾸지 않는다', () => {
    expect(findCamera(cams, { deviceId: 'z', label: '없는 카메라' })).toBeNull();
    expect(findCamera(cams, { deviceId: '', label: '' })).toBeNull();
    // 권한을 받기 전에는 번호가 비어 있다
    expect(findCamera([{ deviceId: '', label: '카메라 1' }], { deviceId: '', label: '' })).toBeNull();
  });
});

describe('describeCameraError', () => {
  /** 앱으로 설치해 연 창인가, 브라우저 탭인가 */
  const openedAs = (mode: 'browser' | 'standalone'): void => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === `(display-mode: ${mode})` }));
  };
  beforeEach(() => openedAs('browser'));
  afterEach(() => vi.unstubAllGlobals());

  it('앱 창에는 주소창이 없으니 앱 메뉴를 알려 준다', () => {
    const blocked = new DOMException('Permission denied', 'NotAllowedError');
    expect(describeCameraError(blocked)).toContain('주소창');
    openedAs('standalone');
    expect(describeCameraError(blocked)).toContain('앱 정보');
    expect(describeCameraError(blocked)).not.toContain('주소창');
  });

  it('할 일을 알려 준다', () => {
    expect(describeCameraError(new DOMException('Permission denied', 'NotAllowedError'))).toContain('허용');
    expect(describeCameraError(new DOMException('Permission denied by system', 'NotAllowedError'))).toContain('윈도우 설정');
    expect(describeCameraError(new DOMException('', 'NotFoundError'))).toContain('연결된 카메라가 없어요');
    expect(describeCameraError(new DOMException('', 'NotReadableError'))).toContain('다른 프로그램');
    expect(describeCameraError(new CameraMissingError('USB 웹캠'))).toContain('USB 웹캠');
  });
});

describe('CameraFeed.open', () => {
  /** 지금 꽂혀 있는 카메라 */
  let plugged: CameraInfo[];
  /** 켜진 채로 남아 있는 카메라 영상 */
  let running: Set<unknown>;
  /** 영상이 재생되기 시작하는가 */
  let givesPicture: boolean;
  let feed: CameraFeed;

  beforeEach(() => {
    vi.useFakeTimers();
    plugged = cams;
    running = new Set();
    givesPicture = true;
    vi.stubGlobal('window', globalThis);
    vi.stubGlobal('document', {
      createElement: () => ({
        getContext: () => ({}),
        play: () => (givesPicture ? Promise.resolve() : new Promise(() => undefined)),
      }),
    });
    vi.stubGlobal('navigator', {
      mediaDevices: {
        enumerateDevices: () => soon(plugged.map((c) => ({ ...c, kind: 'videoinput' }))),
        getUserMedia: async ({ video }: { video: { deviceId?: { exact: string } } }) => {
          const deviceId = video.deviceId?.exact ?? plugged[0]!.deviceId;
          const track = {
            readyState: 'live',
            getSettings: () => ({ deviceId }),
            stop() {
              this.readyState = 'ended';
              running.delete(track);
            },
          };
          await soon(null);
          running.add(track);
          return { getTracks: () => [track], getVideoTracks: () => [track] };
        },
      },
    });
    feed = new CameraFeed();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  function soon<T>(value: T): Promise<T> {
    return new Promise((r) => setTimeout(() => r(value), 100));
  }

  it('고른 카메라를 연다', async () => {
    const opening = feed.open(cams[1]!);
    await vi.runAllTimersAsync();
    expect(await opening).toEqual(cams[1]);
    expect(feed.isLive).toBe(true);
    feed.close();
    expect(running.size).toBe(0);
  });

  it.each([50, 150, 250, 350])('켜는 사이(%dms)에 닫으면 켜진 채로 남지 않는다', async (ms) => {
    for (const choice of [cams[1]!, { deviceId: '', label: '' }, { deviceId: 'z', label: '빠진 카메라' }]) {
      const opening = feed.open(choice).then(
        () => 'ok',
        (e: unknown) => e,
      );
      await vi.advanceTimersByTimeAsync(ms);
      const finished = feed.isLive || ms > 100;
      feed.close();
      await vi.runAllTimersAsync();
      const result = await opening;
      // 닫힌 뒤에 '카메라가 없다'고 하면 설정 창이 다른 카메라를 켜 버린다
      if (!finished) expect(result).toBeInstanceOf(CameraSupersededError);
      expect(running.size).toBe(0);
    }
  });

  it('쓰던 카메라가 안 보이면 다른 것을 몰래 켜지 않고 알린다', async () => {
    plugged = [cams[0]!];
    const opening = expect(feed.open(cams[1]!)).rejects.toBeInstanceOf(CameraMissingError);
    await vi.runAllTimersAsync();
    await opening;
    expect(running.size).toBe(0);
  });

  it('켜졌다고 하고 화면을 안 주면, 끝없이 기다리지 않고 알린다', async () => {
    givesPicture = false;
    const opening = expect(feed.open(cams[1]!)).rejects.toThrow('화면이 안 나와요');
    await vi.runAllTimersAsync();
    await opening;
    expect(running.size).toBe(0);
  });
});
