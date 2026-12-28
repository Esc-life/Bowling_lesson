/**
 * 움직이는 배경 — 3D 캔버스 뒤에 깔리는 테마 영상.
 *
 * 렌더러가 투명하게 그리므로(SceneSetup.ts) 레인·핀만 영상 위에 떠 있게
 * 된다. 화면이 세로로 길면 세로용(1080×1920), 아니면 가로용(1920×1080)
 * 영상을 고르고, 화면을 꽉 채운다(가장자리는 비율에 따라 조금 잘린다).
 *
 *  - 영상이 내려오는 동안에는 같은 장면의 정지 이미지(poster)를 보여 준다.
 *  - 기기에서 '동작 줄이기'를 켰거나 화면 설정이 '가볍게'면 영상 없이 정지 이미지만 쓴다.
 *  - 탭이 가려지면 멈춘다(교실 PC 배터리·발열).
 *  - 모바일이 자동 재생을 막으면 정지 이미지로 남고, 첫 터치 때 다시 재생한다.
 *
 * 파일은 public/backgrounds/{landscape|portrait}/{mp4|posters}/ 에 있다.
 *
 * 빨리 뜨게 하는 장치:
 *  - index.html의 작은 스크립트가 JS 번들보다 먼저 저장된 테마의 정지
 *    이미지(30~80KB)를 깐다 — 링크를 여는 순간 배경이 보인다.
 *  - 영상은 한 번 받으면 브라우저 저장소(Cache Storage)에 넣어 두고, 다음
 *    부터는 네트워크 없이 바로 튼다. 학교 와이파이가 느려도 두 번째부터는 즉시.
 *  - 첫 영상이 뜬 뒤 쉬는 틈에 같은 방향의 나머지 테마 영상·정지 이미지를
 *    미리 받아 둔다 — 배경을 바꿔도 기다리지 않는다.
 */

/** 영상 파일을 바꾸면 이 이름을 올린다 — 예전 저장본은 지워진다 */
const CACHE_NAME = 'bowling-backdrops-v2';

function hasCacheStorage(): boolean {
  return typeof caches !== 'undefined' && window.isSecureContext;
}

/** 저장소에 있으면 그대로, 없으면 받아서 저장한 뒤 돌려준다. 실패하면 null */
async function cachedBlob(url: string): Promise<Blob | null> {
  if (!hasCacheStorage()) return null;
  try {
    const cache = await caches.open(CACHE_NAME);
    let res = await cache.match(url);
    if (res === undefined) {
      const net = await fetch(url);
      if (!net.ok) return null;
      await cache.put(url, net.clone());
      res = net;
    }
    return await res.blob();
  } catch {
    return null;
  }
}

async function dropOldCaches(): Promise<void> {
  if (!hasCacheStorage()) return;
  try {
    for (const name of await caches.keys()) {
      if (name.startsWith('bowling-backdrops-') && name !== CACHE_NAME) await caches.delete(name);
    }
  } catch {
    // 저장소를 못 쓰는 브라우저 — 그냥 네트워크로 튼다
  }
}

export const BACKDROP_THEMES = [
  { id: '01-arcade', name: '별빛 볼링장' },
  { id: '02-space', name: '우주 놀이터' },
  { id: '03-ocean', name: '산호초 바다' },
  { id: '04-forest', name: '반딧불 숲' },
  { id: '05-aurora', name: '오로라 마을' },
  { id: '06-sunset', name: '노을빛 해변' },
] as const;

export type BackdropThemeId = (typeof BACKDROP_THEMES)[number]['id'];

export function isBackdropTheme(v: unknown): v is BackdropThemeId {
  return typeof v === 'string' && BACKDROP_THEMES.some((t) => t.id === v);
}

type Orientation = 'landscape' | 'portrait';

/** public/ 안 경로 → 실제 URL. 배포 위치(GitHub Pages 하위 경로)와 무관하게 풀린다 */
export function backdropUrl(orientation: Orientation, kind: 'mp4' | 'posters', theme: BackdropThemeId): string {
  const ext = kind === 'mp4' ? 'mp4' : 'webp';
  return new URL(`backgrounds/${orientation}/${kind}/${theme}.${ext}`, document.baseURI).href;
}

export class Backdrop {
  readonly element: HTMLVideoElement;
  private theme: BackdropThemeId;
  private still = false;
  private key = '';
  private readonly motion = matchMedia('(prefers-reduced-motion: reduce)');
  private readonly observer: ResizeObserver;
  private blobUrl: string | null = null;
  private loadSeq = 0;
  private prefetched = new Set<string>();

  constructor(
    private readonly host: HTMLElement,
    theme: BackdropThemeId,
  ) {
    this.theme = theme;
    const v = document.createElement('video');
    v.className = 'backdrop';
    v.setAttribute('aria-hidden', 'true');
    v.muted = true;
    v.defaultMuted = true;
    v.loop = true;
    v.playsInline = true;
    v.disablePictureInPicture = true;
    v.preload = 'auto';
    this.element = v;
    host.prepend(v);

    this.observer = new ResizeObserver(() => this.refresh());
    this.observer.observe(host);
    document.addEventListener('visibilitychange', this.sync);
    this.motion.addEventListener('change', this.onMotionChange);
    // 자동 재생이 막힌 기기: 첫 터치(사용자 제스처) 때 다시 시도한다
    window.addEventListener('pointerdown', this.sync, { once: true });
    this.refresh();
  }

  setTheme(theme: BackdropThemeId): void {
    if (theme === this.theme) return;
    this.theme = theme;
    this.refresh();
  }

  /** 영상을 틀지 않고 정지 이미지만 보인다 */
  setStill(still: boolean): void {
    if (still === this.still) return;
    this.still = still;
    this.onMotionChange();
  }

  private get wantsStill(): boolean {
    return this.still || this.motion.matches;
  }

  private get orientation(): Orientation {
    return this.host.clientHeight > this.host.clientWidth ? 'portrait' : 'landscape';
  }

  private refresh(): void {
    if (this.host.clientWidth === 0 || this.host.clientHeight === 0) return;
    const o = this.orientation;
    const next = `${o}/${this.theme}`;
    if (next === this.key) return;
    this.key = next;
    document.documentElement.dataset['backdrop'] = this.theme;
    const v = this.element;
    v.pause();
    v.poster = backdropUrl(o, 'posters', this.theme);
    if (this.wantsStill) {
      // 정지 이미지만 — src를 비워 영상을 받지도 않는다
      this.loadSeq++;
      v.removeAttribute('src');
      v.load();
      return;
    }
    void this.loadVideo(o, this.theme);
  }

  private async loadVideo(o: Orientation, theme: BackdropThemeId): Promise<void> {
    const seq = ++this.loadSeq;
    const url = backdropUrl(o, 'mp4', theme);
    const blob = await cachedBlob(url);
    if (seq !== this.loadSeq) return; // 그새 테마·방향이 또 바뀌었다
    const v = this.element;
    if (this.blobUrl !== null) URL.revokeObjectURL(this.blobUrl);
    this.blobUrl = blob === null ? null : URL.createObjectURL(blob);
    v.src = this.blobUrl ?? url;
    v.load();
    this.sync();
    v.addEventListener('playing', () => this.prefetchOthers(o), { once: true });
  }

  /** 쉬는 틈에 같은 방향의 나머지 테마를 하나씩 미리 받아 둔다 */
  private prefetchOthers(o: Orientation): void {
    if (this.prefetched.has(o)) return;
    this.prefetched.add(o);
    const run = async (): Promise<void> => {
      await dropOldCaches();
      for (const t of BACKDROP_THEMES) {
        // 정지 이미지는 배경 고르기 카드에도 쓰인다 — HTTP 캐시에 데워 둔다
        await fetch(backdropUrl(o, 'posters', t.id)).catch(() => undefined);
        await fetch(backdropUrl('landscape', 'posters', t.id)).catch(() => undefined);
        if (t.id !== this.theme) await cachedBlob(backdropUrl(o, 'mp4', t.id));
      }
    };
    const idle = (cb: () => void): void => {
      if ('requestIdleCallback' in window) window.requestIdleCallback(cb, { timeout: 4000 });
      else setTimeout(cb, 2000);
    };
    idle(() => void run());
  }

  /** 움직임을 켜고 끄면 정지 이미지 ↔ 영상을 다시 고른다 */
  private readonly onMotionChange = (): void => {
    this.key = '';
    this.refresh();
  };

  private readonly sync = (): void => {
    const v = this.element;
    if (this.wantsStill) {
      if (v.getAttribute('src') !== null) {
        this.key = '';
        this.refresh();
      }
      return;
    }
    if (v.getAttribute('src') === null) {
      // 영상을 받는 중(loadVideo가 아직 src를 안 넣음)이면 기다린다
      return;
    }
    if (document.hidden) v.pause();
    else void v.play().catch(() => {});
  };

  dispose(): void {
    this.observer.disconnect();
    document.removeEventListener('visibilitychange', this.sync);
    this.motion.removeEventListener('change', this.onMotionChange);
    window.removeEventListener('pointerdown', this.sync);
    this.element.remove();
    if (this.blobUrl !== null) URL.revokeObjectURL(this.blobUrl);
  }
}
