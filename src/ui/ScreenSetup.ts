/**
 * 화면 설정 — 큰 TV에서 공이 끊겨 보일 때 여는 창 (선생님용).
 *
 * 3D를 얼마나 또렷하게 그릴지 고르고, 지금 이 화면에서 잰 값을 보여 준다.
 * 끊기는 까닭은 게임보다 TV 연결에 있을 때가 많은데(4K를 1초에 30번만 바꾸는
 * 선, 꺼진 그래픽 가속), 그건 숫자를 봐야 안다. 짚이는 것이 있으면 무엇을
 * 바꾸면 되는지도 적어 준다.
 */

import type { QualityMode, ScreenInfo } from '../scene/quality';
import { settings } from '../settings';
import { handleModalNav, modalBar, modalNav } from './ModalNav';

const MODES: readonly { id: QualityMode; icon: string; name: string; desc: string }[] = [
  { id: 'auto', icon: '👍', name: '저절로 맞추기', desc: '끊기면 3D를 조금씩 가볍게 그려요 (권장)' },
  { id: 'sharp', icon: '✨', name: '또렷하게', desc: '성능 좋은 컴퓨터에서 3D를 가장 선명하게 그려요' },
  { id: 'fast', icon: '🍃', name: '가볍게', desc: '3D를 작게 그리고 배경 움직임을 멈춰요' },
];

/** 이보다 점이 많으면 4K 화면이다 (창 위쪽 막대와 작업 표시줄만큼 덜 잡힌다) */
const DENSE = 7_000_000;
/** 공이 굴러갈 때 1초에 이보다 적게 그리면 끊겨 보인다 */
const CHOPPY_FPS = 45;

const isSoftware = (gpu: string): boolean => /swiftshader|llvmpipe|basic render/i.test(gpu);

/** 브라우저가 알려 주는 긴 이름에서 그래픽 칩 이름만 */
export function gpuName(raw: string): string {
  if (isSoftware(raw)) return '안 쓰는 중 (그래픽 가속 꺼짐)';
  return raw.replace(/^ANGLE \([^,]*, /, '').replace(/ \(0x.*$| Direct3D.*$|, [^,]*\)$/, '');
}

/** 잰 값을 보고 가장 먼저 바꿔 볼 것 하나. 짚이는 것이 없으면 null */
export function screenAdvice({ window: [w, h], refreshHz, rollingFps, gpu }: ScreenInfo): string | null {
  const choppy = rollingFps !== null && rollingFps < CHOPPY_FPS;
  if (isSoftware(gpu)) {
    return '크롬의 그래픽 가속이 꺼져 있어서 느려요. 크롬 설정 → 시스템에서 그래픽 가속을 켜고 크롬을 다시 여세요.';
  }
  // 오래된 HDMI로 이은 4K이거나, 배터리로 쓰는 크롬이 전기를 아끼는 중이다
  if (refreshHz !== null && refreshHz < 40) {
    return `이 화면은 1초에 ${Math.round(refreshHz)}번만 바뀌어서 끊겨 보여요. 노트북 전원 선부터 꽂아 보세요. 그대로면 윈도우 설정 → 시스템 → 디스플레이에서 이 화면의 해상도를 풀HD(1920×1080)로 낮추고, 고급 디스플레이에서 60Hz를 고르세요.`;
  }
  if (w * h > DENSE && (choppy || rollingFps === null)) {
    return '이 화면은 점이 풀HD의 네 배나 되는 4K예요. 끊기면 윈도우 설정 → 시스템 → 디스플레이에서 이 화면의 해상도를 풀HD(1920×1080)로 낮춰 보세요.';
  }
  if (choppy) {
    return '전원 선을 꽂고 다른 프로그램을 닫아 보세요. 윈도우 키 + P에서 "두 번째 화면만"을 고르면 노트북 화면을 그리는 힘까지 이 화면에 써요.';
  }
  return null;
}

export class ScreenSetup {
  readonly element: HTMLElement;
  private timer = 0;

  constructor(private readonly getInfo: () => ScreenInfo) {
    this.element = document.createElement('div');
    this.element.className = 'overlay screen-setup';
    this.element.hidden = true;
    this.element.addEventListener('click', (e) => {
      if (handleModalNav(e, this)) return;
      const target = e.target as HTMLElement;
      const mode = target.closest<HTMLElement>('[data-quality]')?.dataset['quality'];
      if (mode !== undefined) {
        settings.update({ quality: mode as QualityMode });
        this.render();
      } else if (target === this.element) {
        modalNav.close(this);
      }
    });
  }

  show(): void {
    this.render();
    this.element.hidden = false;
    window.clearInterval(this.timer);
    this.timer = window.setInterval(() => this.update(), 500);
  }

  hide(): void {
    this.element.hidden = true;
    window.clearInterval(this.timer);
  }

  private render(): void {
    const current = settings.value.quality;
    const modes = MODES.map(
      (m) => `
        <button type="button" class="play-btn${m.id === current ? ' is-on' : ''}" data-quality="${m.id}"
          aria-pressed="${m.id === current}">
          <span class="play-icon" aria-hidden="true">${m.icon}</span>
          <span class="play-name">${m.name}</span>
          <span class="play-desc">${m.desc}</span>
        </button>`,
    ).join('');
    this.element.innerHTML = `
      <div class="panel screen-panel">
        ${modalBar({ back: modalNav.canGoBack(this), close: true })}
        <h1>🖥️ 화면 설정</h1>
        <div class="play-buttons">${modes}</div>
        <p class="screen-advice" data-part="advice" hidden></p>
        <dl class="screen-facts">
          <dt>공이 구를 때</dt><dd data-part="fps"></dd>
          <dt>화면</dt><dd data-part="window"></dd>
          <dt>3D 그림</dt><dd data-part="picture"></dd>
          <dt>그래픽</dt><dd data-part="gpu"></dd>
        </dl>
      </div>
    `;
    this.update();
  }

  private update(): void {
    const info = this.getInfo();
    const { refreshHz, rollingFps } = info;
    const set = (part: string, text: string): void => {
      const el = this.element.querySelector<HTMLElement>(`[data-part="${part}"]`)!;
      if (el.textContent !== text) el.textContent = text;
      el.hidden = text === '';
    };
    set('advice', screenAdvice(info) ?? '');
    set('fps', rollingFps === null ? '공을 한 번 굴리면 나와요' : `1초에 ${Math.round(rollingFps)}장`);
    set('window', info.window.join('×') + (refreshHz === null ? '' : ` · 1초에 ${Math.round(refreshHz)}번 바뀜`));
    set('picture', info.picture.join('×'));
    set('gpu', gpuName(info.gpu));
  }
}
