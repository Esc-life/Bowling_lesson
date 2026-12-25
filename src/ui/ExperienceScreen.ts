/**
 * 체험실 순환 화면 두 가지.
 *
 *  - 결과: 한 사람의 경기가 끝나면 점수·오늘 순위를 크게 보여 주고, 몇 초 뒤
 *    저절로 다음 사람으로 넘어간다. 교사가 버튼을 누르지 않아도 줄이 돈다.
 *  - 안내 카드: 화면 위쪽에 뜬다. 화면을 가리지 않는다 — 다음 사람은 버튼 없이
 *    준비 자세만 하면 시작된다. 왼손잡이만 첫 공을 던지기 전에 버튼을 누른다.
 *    동작 인식이 꺼져 있으면 켜는 버튼을 대신 보여 준다. 안 그러면 카메라가 꺼진
 *    줄 모르고 자세만 되풀이하게 된다.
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
  /** 동작 인식 설정 창을 열어 달라 */
  onSetup: () => void;
};

/** 안내 카드가 알아야 하는 지금 상황 */
export type CardState = {
  hand: Handedness;
  /** 동작 인식이 켜져 있는가 */
  motionOn: boolean;
  /** 공을 던질 차례인가 (굴러가는 중이거나 경기가 끝났으면 false) */
  aiming: boolean;
  /** 이 사람이 아직 하나도 안 던졌는가 */
  fresh: boolean;
};

export class ExperienceScreen {
  readonly result: HTMLElement;
  readonly card: HTMLElement;
  private cardHtml = '';
  private timer = 0;

  constructor(private readonly callbacks: ExperienceScreenCallbacks) {
    this.result = document.createElement('div');
    this.result.className = 'overlay experience-result';
    this.result.hidden = true;
    this.result.addEventListener('click', (e) => {
      if ((e.target as HTMLElement).closest('[data-act="next"]') !== null) this.finishResult();
    });

    this.card = document.createElement('div');
    this.card.className = 'experience-next';
    this.card.hidden = true;
    this.card.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest<HTMLElement>('button');
      if (btn === null) return;
      if (btn.dataset['act'] === 'setup') this.callbacks.onSetup();
      else this.callbacks.onHand(btn.dataset['hand'] === 'left' ? 'left' : 'right');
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

  /** 안내 카드를 지금 상황에 맞춘다. 화면이 바뀔 때마다 불러도 달라졌을 때만 다시 그린다 */
  syncCard(session: ExperienceSession, { hand, motionOn, aiming, fresh }: CardState): void {
    this.card.hidden = !aiming || (motionOn && !fresh);
    if (this.card.hidden) return;
    const body = motionOn
      ? `<div class="experience-next-desc">두 손을 모아 앞으로 → 팔을 뒤로 → 앞으로 높이!<br>
           <small>옆으로 비켜서면 공이 그쪽으로 옮겨 가요</small></div>
         <button type="button" class="text-btn" data-hand="${hand === 'right' ? 'left' : 'right'}">${
           hand === 'right' ? '✋ 왼손으로 던질래요' : '✋ 왼손 (오른손으로 바꾸기)'
         }</button>`
      : `<div class="experience-next-desc">동작 인식이 꺼져 있어요</div>
         <button type="button" class="chip-btn" data-act="setup">📷 동작 인식 켜기</button>`;
    const html = `
      <div class="experience-next-title">🎳 ${session.visitorName} 차례! <small>${session.frames}프레임</small></div>
      ${body}
    `;
    if (html === this.cardHtml) return;
    this.cardHtml = html;
    this.card.innerHTML = html;
  }

  hideAll(): void {
    window.clearInterval(this.timer);
    this.result.hidden = true;
    this.card.hidden = true;
  }
}
