/**
 * 배경 고르기 — 테마 6종을 그림 카드로 보여 준다.
 * 고른 테마는 이 기기에 저장된다(settings.theme).
 */

import { BACKDROP_THEMES, backdropUrl } from '../scene/Backdrop';
import { settings } from '../settings';
import { handleModalNav, modalBar, modalNav } from './ModalNav';

export class ThemePicker {
  readonly element: HTMLElement;

  constructor() {
    this.element = document.createElement('div');
    this.element.className = 'overlay theme-picker';
    this.element.hidden = true;
    this.element.addEventListener('click', (e) => {
      if (handleModalNav(e, this)) return;
      const target = e.target as HTMLElement;
      const card = target.closest<HTMLElement>('.theme-card[data-theme]');
      if (card !== null) {
        const id = BACKDROP_THEMES.find((t) => t.id === card.dataset['theme'])?.id;
        if (id !== undefined) settings.update({ theme: id });
        this.render();
        return;
      }
      // 바깥(어두운 막)이나 닫기 버튼
      if (target === this.element || target.closest('[data-close]') !== null) modalNav.close(this);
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
    const current = settings.value.theme;
    const cards = BACKDROP_THEMES.map(
      (t) => `
        <button type="button" class="theme-card${t.id === current ? ' is-on' : ''}" data-theme="${t.id}"
          aria-pressed="${t.id === current}">
          <img src="${backdropUrl('landscape', 'posters', t.id)}" alt="" loading="lazy">
          <span>${t.name}</span>
        </button>`,
    ).join('');
    this.element.innerHTML = `
      <div class="panel theme-panel">
        ${modalBar({ back: modalNav.canGoBack(this), close: true })}
        <h1>🎨 배경 고르기</h1>
        <div class="theme-grid">${cards}</div>
        <button type="button" class="primary-btn" data-close="1">다 골랐어요</button>
      </div>
    `;
  }
}
