/**
 * 동작 인식 중 화면 구석에 뜨는 안내판.
 *
 * 학생은 큰 화면에서 몇 걸음 떨어져 있다. 그래서 글보다 "지금 몇 번째
 * 단계인가"를 크게 보여 준다. ① 준비 ② 백스윙 ③ 팔로스루에 차례로 불이
 * 켜지고, 옆의 카메라 화면에서 던지는 자리(띠)와 내 위치(점)를 볼 수 있다.
 */

import type { CameraFeed } from '../motion/CameraFeed';
import type { MotionStatus } from '../motion/MotionController';
import { MotionView } from './MotionView';

/** 지금 학생이 할 일 한 줄 */
export function motionMessage(s: MotionStatus): string {
  if (!s.running) return '동작 인식이 꺼져 있어요';
  if (s.trouble === 'camera') return '카메라가 끊겼어요. 선을 확인해 주세요';
  if (s.trouble === 'engine') return '인식이 멈췄어요. 새로고침(F5)해 주세요';
  switch (s.phase) {
    case 'aim':
      if (s.zone === null) return '바닥 표시에 서 주세요';
      if (s.zone === 'center') return '두 손을 모아 앞으로 — 준비!';
      if (!s.settled) return '바닥 표시로 돌아와 주세요';
      return s.zone === 'left' ? '◀ 왼쪽으로 옮기는 중' : '오른쪽으로 옮기는 중 ▶';
    case 'swing':
      return s.backswingDone ? '앞으로 높이 — 팔로스루!' : '팔을 뒤로 — 백스윙!';
    case 'thrown':
      return s.lastPower === null ? '공이 굴러가요!' : `공이 굴러가요! 세기 ${Math.round(s.lastPower * 100)}%`;
    case 'off':
      return '잠깐 기다려요';
  }
}

export class MotionHud {
  readonly element: HTMLElement;
  private readonly view: MotionView;
  private readonly steps: HTMLElement[];
  private readonly readyFill: HTMLElement;
  private readonly message: HTMLElement;
  private readonly keys: HTMLElement;

  constructor(feed: CameraFeed, onSettings: () => void) {
    this.element = document.createElement('div');
    this.element.className = 'motion-hud';
    this.element.hidden = true;
    this.element.innerHTML = `
      <div class="motion-hud-main">
        <ol class="motion-steps">
          <li><span class="motion-step-fill"></span><b>①</b> 준비</li>
          <li><b>②</b> 백스윙</li>
          <li><b>③</b> 팔로스루</li>
        </ol>
      </div>
      <div class="motion-message" role="status"></div>
      <div class="motion-keys" hidden>키보드 시험: 1 준비 · 2 백스윙 · 3 팔로스루 (누르고 있기)</div>
      <button type="button" class="text-btn motion-settings-btn">⚙ 동작 인식 설정</button>
    `;
    this.view = new MotionView(feed);
    this.element.querySelector('.motion-hud-main')!.prepend(this.view.element);
    this.steps = [...this.element.querySelectorAll<HTMLElement>('.motion-steps li')];
    this.readyFill = this.element.querySelector<HTMLElement>('.motion-step-fill')!;
    this.message = this.element.querySelector<HTMLElement>('.motion-message')!;
    this.keys = this.element.querySelector<HTMLElement>('.motion-keys')!;
    this.element.querySelector('.motion-settings-btn')!.addEventListener('click', onSettings);
  }

  show(): void {
    this.element.hidden = false;
  }

  hide(): void {
    this.element.hidden = true;
  }

  /** @param deadzone 던지는 자리로 치는 폭 (MotionTuning.zoneDeadzone) */
  update(s: MotionStatus, deadzone: number): void {
    this.view.element.hidden = s.keyboard;
    this.keys.hidden = !s.keyboard;
    this.view.update(s.homeX, deadzone, s.bodyX);

    // 0: 준비, 1: 백스윙, 2: 팔로스루, 3: 모두 끝남
    const current = s.phase === 'aim' ? 0 : s.phase === 'swing' ? (s.backswingDone ? 2 : 1) : s.phase === 'thrown' ? 3 : -1;
    this.steps.forEach((el, i) => {
      el.classList.toggle('is-done', i < current);
      el.classList.toggle('is-current', i === current);
    });
    this.readyFill.style.width = `${Math.round(s.readyProgress * 100)}%`;

    // 한 장면마다 불리므로 바뀔 때만 쓴다 (화면 낭독기가 같은 말을 되풀이하지 않게)
    const text = motionMessage(s);
    if (this.message.textContent !== text) this.message.textContent = text;
  }
}
