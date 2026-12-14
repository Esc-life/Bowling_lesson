/**
 * 체험실 순환 화면 두 가지.
 *
 *  - 결과: 한 사람의 경기가 끝나면 점수·오늘 순위를 크게 보여 주고, 몇 초 뒤
 *    저절로 다음 사람으로 넘어간다. 교사가 버튼을 누르지 않아도 줄이 돈다.
 *  - 다음 사람 안내: 화면 위쪽에 뜨는 카드. 화면을 가리지 않는다 — 다음
 *    사람은 버튼 없이 준비 자세만 하면 시작된다. 왼손잡이만 버튼을 누른다.
 */

import type { ExperienceSession } from '../motion/ExperienceSession';
import type { Handedness } from '../rules/pinLayout';

/** 결과 화면에서 다음 사람으로 넘어가기까지 (초) */
export const RESULT_SECONDS = 8;

export type ExperienceScreenCallbacks = {
  /** 결과 화면이 끝났다 (시간이 다 됐거나 버튼) */
  onNext: () => void;
  /** 다음 사람이 손을 바꿨다 */
  onHand: (hand: Handedness) => void;
};

export class ExperienceScreen {
  readonly result: HTMLElement;
  readonly nextCard: HTMLElement;
  private timer = 0;
  private hand: Handedness = 'right';

  constructor(private readonly callbacks: ExperienceScreenCallbacks) {
    this.result = document.createElement('div');
    this.result.className = 'overlay experience-result';
    this.result.hidden = true;
    this.result.addEventListener('click', (e) => {
      if ((e.target as HTMLElement).closest('[data-act="next"]') !== null) this.finishResult();
    });

    this.nextCard = document.createElement('div');
    this.nextCard.className = 'experience-next';
    this.nextCard.hidden = true;
    this.nextCard.addEventListener('click', (e) => {
      if ((e.target as HTMLElement).closest('[data-act="hand"]') === null) return;
      this.hand = this.hand === 'right' ? 'left' : 'right';
      this.callbacks.onHand(this.hand);
      this.renderHandButton();
    });
  }

  showResult(session: ExperienceSession, score: number, rank: number): void {
    const top = session.top
      .map(
        (s, i) =>
          `<li class="${s.visitor === session.visitor ? 'is-me' : ''}"><span>${i + 1}위</span><span>${s.visitor}번째 체험자</span><b>${s.score}점</b></li>`,
      )
      .join('');
    this.result.innerHTML = `
      <div class="panel experience-panel">
        <p class="lead">${session.visitorName} · ${session.frames}프레임</p>
        <div class="experience-score">${score}<small>점</small></div>
        <p class="experience-rank">오늘 ${rank}위!</p>
        <ol class="experience-top">${top}</ol>
        <p class="experience-count"><b>${RESULT_SECONDS}</b>초 뒤에 다음 사람 차례예요</p>
        <button type="button" class="primary-btn" data-act="next">바로 다음 사람</button>
      </div>
    `;
    this.result.hidden = false;
    let left = RESULT_SECONDS;
    window.clearInterval(this.timer);
    this.timer = window.setInterval(() => {
      left -= 1;
      const b = this.result.querySelector('.experience-count b');
      if (b !== null) b.textContent = String(left);
      if (left <= 0) this.finishResult();
    }, 1000);
  }

  private finishResult(): void {
    if (this.result.hidden) return;
    window.clearInterval(this.timer);
    this.result.hidden = true;
    this.callbacks.onNext();
  }

  /** 다음 사람 안내 카드. 손은 오른손으로 되돌린다 */
  showNext(session: ExperienceSession): void {
    this.hand = 'right';
    this.nextCard.innerHTML = `
      <div class="experience-next-title">🎳 ${session.visitorName} 차례!</div>
      <div class="experience-next-desc">옆으로 비켜서면 서는 곳이 옮겨 가요 · 가운데에서 <b>준비 자세</b>를 하면 던져요 · ${session.frames}프레임</div>
      <button type="button" class="text-btn" data-act="hand"></button>
    `;
    this.renderHandButton();
    this.nextCard.hidden = false;
  }

  hideNext(): void {
    this.nextCard.hidden = true;
  }

  get isNextVisible(): boolean {
    return !this.nextCard.hidden;
  }

  hideAll(): void {
    window.clearInterval(this.timer);
    this.result.hidden = true;
    this.nextCard.hidden = true;
  }

  private renderHandButton(): void {
    const btn = this.nextCard.querySelector('[data-act="hand"]');
    if (btn !== null) btn.textContent = this.hand === 'right' ? '✋ 왼손으로 던질래요' : '✋ 왼손 (오른손으로 바꾸기)';
  }
}
