import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import source from './motion-sw.js?raw';

const HERE = 'https://game.test/lesson/';
const PAGE = HERE + 'motion.html';
const MODEL = 'https://teachablemachine.withgoogle.com/models/abc/metadata.json';
const FONT = 'https://fonts.gstatic.com/jua.woff2';

/** 빌드할 때 vite.config.ts가 적어 넣는 값 */
const BUILT = { PAGE_HTML: '보관한 화면 assets/main-1.js', FILES: ['assets/main-1.js'], VERSION: 'v2' };

type Answer = () => Promise<Response>;
const says =
  (text: string, status = 200): Answer =>
  async () =>
    new Response(text, { status });
const offline: Answer = () => Promise.reject(new TypeError('Failed to fetch'));
const silent: Answer = () => new Promise(() => undefined);

/** 주소 → 인터넷이 주는 답. 적지 않은 주소는 404 */
let net: Map<string, Answer>;
/** 보관함 이름 → 주소 → 보관한 것 */
let stores: Map<string, Map<string, Response>>;
let fetched: string[];
let update: ReturnType<typeof vi.fn>;
let handlers: Record<string, (event: unknown) => void>;
let later: Promise<unknown>[];

const absolute = (file: string): string => new URL(file, HERE).href;

function fakeFetch(target: string | { url: string }): Promise<Response> {
  const url = absolute(typeof target === 'string' ? target : target.url);
  fetched.push(url);
  return (net.get(url) ?? says('없음', 404))();
}

const fakeCaches = {
  async open(name: string) {
    const files = stores.get(name) ?? new Map<string, Response>();
    stores.set(name, files);
    return {
      put: async (request: { url: string }, res: Response) => void files.set(request.url, res),
      addAll: async (list: string[]) => {
        for (const file of list) {
          const res = await fakeFetch(file);
          if (!res.ok) throw new TypeError('Request failed');
          files.set(absolute(file), res);
        }
      },
    };
  },
  keys: async () => [...stores.keys()],
  delete: async (name: string) => stores.delete(name),
  async match(request: { url: string }) {
    for (const files of stores.values()) {
      const hit = files.get(request.url);
      if (hit !== undefined) return hit.clone();
    }
    return undefined;
  },
};

/** 이 주소를 달라고 하면 무엇을 주는가. 끼어들지 않으면 undefined */
function ask(url: string, { method = 'GET', mode = 'cors' } = {}): Promise<Response> | undefined {
  let answer: Promise<Response> | undefined;
  handlers['fetch']!({
    request: { url, method, mode },
    respondWith: (r: Promise<Response>) => (answer = r),
    waitUntil: (p: Promise<unknown>) => later.push(p),
  });
  return answer;
}
const openPage = (): Promise<Response> => ask(PAGE, { mode: 'navigate' })!;
const textOf = async (answer: Promise<Response> | undefined): Promise<string> => (await answer!).text();

/** 설치·교체처럼 끝날 때까지 기다려 주는 일 */
async function run(type: 'install' | 'activate'): Promise<void> {
  let done: Promise<unknown> = Promise.resolve();
  handlers[type]!({ waitUntil: (p: Promise<unknown>) => (done = p) });
  await done;
}

function keep(url: string, text: string): void {
  const kept = stores.get('bowling-motion-kept') ?? new Map<string, Response>();
  stores.set('bowling-motion-kept', kept.set(url, new Response(text)));
}
const keptText = (url: string): Promise<string> | undefined =>
  stores.get('bowling-motion-kept')?.get(url)?.clone().text();

beforeEach(async () => {
  vi.useFakeTimers();
  net = new Map([[absolute('assets/main-1.js'), says('게임 1')]]);
  stores = new Map();
  fetched = [];
  later = [];
  handlers = {};
  update = vi.fn(async () => undefined);
  const self = {
    addEventListener: (type: string, f: (event: unknown) => void) => (handlers[type] = f),
    location: new URL('motion-sw.js', HERE),
    clients: { claim: async () => undefined },
    registration: { update },
  };
  const names = ['self', 'caches', 'fetch', ...Object.keys(BUILT)];
  new Function(...names, source)(self, fakeCaches, fakeFetch, ...Object.values(BUILT));
  await run('install');
  fetched = [];
});
afterEach(() => vi.useRealTimers());

describe('앱을 켤 때 여는 화면', () => {
  it('인터넷이 되면 새 화면을 연다', async () => {
    net.set(PAGE, says('새 화면 assets/main-1.js'));
    expect(await textOf(openPage())).toContain('새 화면');
  });

  it('인터넷이 없거나 서버가 고장이면 보관한 화면을 연다', async () => {
    for (const broken of [offline, says('고장', 500), says('와이파이 로그인 화면')]) {
      net.set(PAGE, broken);
      expect(await textOf(openPage())).toContain('보관한 화면');
    }
  });

  it('와이파이는 붙었는데 답이 없으면 3초만 기다린다', async () => {
    net.set(PAGE, silent);
    const opened = vi.fn();
    void openPage().then(opened);
    await vi.advanceTimersByTimeAsync(2900);
    expect(opened).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(200);
    expect(await textOf(Promise.resolve(opened.mock.calls[0]![0] as Response))).toContain('보관한 화면');
  });

  it('새 판의 파일이 다 있을 때만 새 화면을 연다 — 아니면 빈 화면이 된다', async () => {
    net.set(PAGE, says('새 화면 assets/main-2.js'));
    expect(await textOf(openPage())).toContain('보관한 화면');

    net.set(absolute('assets/main-2.js'), says('게임 2'));
    expect(await textOf(openPage())).toContain('새 화면');
  });

  it('켤 때마다 새 판이 나왔는지 찾아본다', () => {
    void openPage();
    expect(update).toHaveBeenCalledTimes(1);
    void ask(absolute('assets/main-1.js'));
    expect(update).toHaveBeenCalledTimes(1);
  });
});

describe('게임 파일', () => {
  it('보관한 것을 바로 쓰고, 없는 것만 받는다', async () => {
    expect(await textOf(ask(absolute('assets/main-1.js')))).toBe('게임 1');
    expect(fetched).toEqual([]);

    net.set(absolute('assets/main-2.js'), says('게임 2'));
    expect(await textOf(ask(absolute('assets/main-2.js')))).toBe('게임 2');
  });

  it('새 판으로 바뀌면 옛 게임 파일만 지운다', async () => {
    for (const name of ['bowling-motion-shell-v1', 'bowling-motion-kept', 'bowling-backdrops-v2']) {
      await fakeCaches.open(name);
    }
    await run('activate');
    expect([...stores.keys()].sort()).toEqual([
      'bowling-backdrops-v2',
      'bowling-motion-kept',
      'bowling-motion-shell-v2',
    ]);
  });
});

describe('티처블 머신 모델', () => {
  it('같은 링크에 다시 올린 새 모델을 쓴다', async () => {
    keep(MODEL, '어제 모델');
    net.set(MODEL, says('오늘 모델'));
    expect(await textOf(ask(MODEL))).toBe('오늘 모델');
    await Promise.all(later);
    expect(await keptText(MODEL)).toBe('오늘 모델');
  });

  it('인터넷이 없거나 모델이 지워졌으면 보관한 모델을 쓴다', async () => {
    keep(MODEL, '어제 모델');
    for (const broken of [offline, says('지워짐', 404)]) {
      net.set(MODEL, broken);
      expect(await textOf(ask(MODEL))).toBe('어제 모델');
    }
    await Promise.all(later);
    expect(await keptText(MODEL)).toBe('어제 모델');
  });

  it('느리면 3초 뒤 보관한 모델로 시작하고, 늦게 온 것은 다음에 쓴다', async () => {
    keep(MODEL, '어제 모델');
    net.set(MODEL, () => new Promise((r) => setTimeout(() => r(new Response('오늘 모델')), 10_000)));
    const answer = ask(MODEL);
    await vi.advanceTimersByTimeAsync(3000);
    expect(await textOf(answer)).toBe('어제 모델');

    await vi.advanceTimersByTimeAsync(7000);
    await Promise.all(later);
    expect(await keptText(MODEL)).toBe('오늘 모델');
  });

  it('보관한 것이 없으면 온 답을 그대로 준다 — 링크가 틀렸는지 게임이 알려 줘야 한다', async () => {
    net.set(MODEL, says('없음', 404));
    expect((await ask(MODEL))?.status).toBe(404);
    net.set(MODEL, offline);
    await expect(ask(MODEL)).rejects.toThrow('Failed to fetch');
  });
});

it('글꼴·관절 인식 부품·배경 그림은 보관한 것부터 쓰고, 뒤에서 새로 받아 둔다', async () => {
  const poster = absolute('backgrounds/landscape/posters/01-arcade.webp');
  for (const url of [FONT, 'https://storage.googleapis.com/tfjs-models/model.json', poster]) {
    keep(url, '보관');
    net.set(url, says('새것'));
    later = [];
    expect(await textOf(ask(url))).toBe('보관');
    // 다 받을 때까지 끄지 말라고 브라우저에 알려야 한다. 안 그러면 받다 말고 꺼진다
    expect(later).toHaveLength(1);
    await Promise.all(later);
    expect(await keptText(url)).toBe('새것');
  }
});

it('나머지에는 끼어들지 않는다', () => {
  expect(ask('https://abc.supabase.co/rest/v1/rooms')).toBeUndefined();
  expect(ask(absolute('backgrounds/landscape/mp4/01-arcade.mp4'))).toBeUndefined();
  expect(ask(MODEL, { method: 'POST' })).toBeUndefined();
});
