/**
 * 창 목록(☰) — 게임 화면에서 띄울 수 있는 창을 한곳에 모았다.
 *
 * 여기서 연 창은 위쪽 바의 "← 뒤로"로 이 목록에 돌아온다(ModalNav).
 * 어떤 항목을 보일지는 지금 상황(체험실인지 교실인지)에 따라 main이 정한다.
 */

import { handleModalNav, modalBar, modalNav } from './ModalNav';

export interface WindowMenuItem {
  id: string;
  icon: string;
  name: string;
  desc: string;
}

export class WindowMenu {
  readonly element: HTMLElement;

  constructor(
    private readonly getItems: () => WindowMenuItem[],
    private readonly onPick: (id: string) => void,
  ) {
    this.element = document.createElement('div');
    this.element.className = 'overlay window-menu';
    this.element.hidden = true;
    this.element.addEventListener('click', (e) => {
      if (handleModalNav(e, this)) return;
      const target = e.target as HTMLElement;
      const item = target.closest<HTMLElement>('[data-window]');
      if (item !== null) {
        this.onPick(item.dataset['window'] ?? '');
        return;
      }
      if (target === this.element) modalNav.close(this);
    });
  }

  show(): void {
    this.render();
    this.element.hidden = false;
  }

  hide(): void {
    this.element.hidden = true;
  }

  private render(): void {
    const items = this.getItems()
      .map(
        (it) => `
        <button type="button" class="play-btn" data-window="${it.id}">
          <span class="play-icon" aria-hidden="true">${it.icon}</span>
          <span class="play-name">${it.name}</span>
          <span class="play-desc">${it.desc}</span>
        </button>`,
      )
      .join('');
    this.element.innerHTML = `
      <div class="panel window-panel">
        ${modalBar({ back: modalNav.canGoBack(this), close: true })}
        <h1>☰ 창 목록</h1>
        <div class="play-buttons">${items}</div>
      </div>
    `;
  }
}
