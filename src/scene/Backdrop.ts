/**
 * 움직이는 배경 — 3D 캔버스 뒤에 깔리는 테마 영상.
 *
 * 렌더러가 투명하게 그리므로(SceneSetup.ts) 레인·핀만 영상 위에 떠 있게
 * 된다. 화면이 세로로 길면 세로용(1080×1920), 아니면 가로용(1920×1080)
 * 영상을 고르고, 화면을 꽉 채운다(가장자리는 비율에 따라 조금 잘린다).
 *
 *  - 영상이 내려오는 동안에는 같은 장면의 정지 이미지(poster)를 보여 준다.
 *  - 기기에서 '동작 줄이기'를 켰으면 영상 없이 정지 이미지만 쓴다.
 *  - 탭이 가려지면 멈춘다(교실 PC 배터리·발열).
 *  - 모바일이 자동 재생을 막으면 정지 이미지로 남고, 첫 터치 때 다시 재생한다.
 *
 * 파일은 public/backgrounds/{landscape|portrait}/{mp4|posters}/ 에 있다.
 */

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
  private key = '';
  private readonly motion = matchMedia('(prefers-reduced-motion: reduce)');
  private readonly observer: ResizeObserver;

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
    this.motion.addEventListener('change', this.sync);
    // 자동 재생이 막힌 기기: 첫 터치(사용자 제스처) 때 다시 시도한다
    window.addEventListener('pointerdown', this.sync, { once: true });
    this.refresh();
  }

  setTheme(theme: BackdropThemeId): void {
    if (theme === this.theme) return;
    this.theme = theme;
    this.refresh();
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
    document.documentElement.dataset['theme'] = this.theme;
    const v = this.element;
    v.pause();
    v.poster = backdropUrl(o, 'posters', this.theme);
    if (this.motion.matches) {
      // 정지 이미지만 — src를 비워 영상을 받지도 않는다
      v.removeAttribute('src');
      v.load();
      return;
    }
    v.src = backdropUrl(o, 'mp4', this.theme);
    v.load();
    this.sync();
  }

  private readonly sync = (): void => {
    const v = this.element;
    if (this.motion.matches) {
      if (v.getAttribute('src') !== null) {
        this.key = '';
        this.refresh();
      }
      return;
    }
    if (v.getAttribute('src') === null) {
      this.key = '';
      this.refresh();
      return;
    }
    if (document.hidden) v.pause();
    else void v.play().catch(() => {});
  };

  dispose(): void {
    this.observer.disconnect();
    document.removeEventListener('visibilitychange', this.sync);
    this.motion.removeEventListener('change', this.sync);
    window.removeEventListener('pointerdown', this.sync);
    this.element.remove();
  }
}
