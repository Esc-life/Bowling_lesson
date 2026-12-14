/**
 * 동작 인식 중 화면 구석에 뜨는 안내판.
 *
 * 학생은 큰 화면에서 몇 걸음 떨어져 있다. 그래서 글보다 "지금 몇 번째
 * 단계인가"를 크게 보여 준다. ① 준비 ② 백스윙 ③ 팔로스루에 차례로 불이
 * 켜지고, 지금 인식 중인 카메라 화면에 테두리가 들어온다.
 */

import type { MotionStatus } from '../motion/MotionController';
import type { CameraFeed } from '../motion/CameraFeed';
import type { CameraRole } from '../motion/types';

export class MotionHud {
  readonly element: HTMLElement;
  private readonly steps: HTMLElement[];
  private readonly readyFill: HTMLElement;
  private readonly message: HTMLElement;
  private readonly detail: HTMLElement;
  private readonly cams: Record<CameraRole, HTMLElement>;

  constructor(onSettings: () => void) {
    this.element = document.createElement('div');
    this.element.className = 'motion-hud';
    this.element.hidden = true;
    this.element.innerHTML = `
      <div class="motion-cams">
        <div class="motion-cam" data-cam="front"><span>정면</span></div>
        <div class="motion-cam" data-cam="side"><span>측면</span></div>
      </div>
      <ol class="motion-steps">
        <li data-step="0"><span class="motion-step-fill"></span><b>①</b> 준비</li>
        <li data-step="1"><b>②</b> 백스윙</li>
        <li data-step="2"><b>③</b> 팔로스루</li>
      </ol>
      <div class="motion-message"></div>
      <div class="motion-detail"></div>
      <button type="button" class="text-btn motion-settings-btn">⚙ 동작 인식 설정</button>
    `;
    this.steps = [...this.element.querySelectorAll<HTMLElement>('.motion-steps li')];
    this.readyFill = this.element.querySelector<HTMLElement>('.motion-step-fill')!;
    this.message = this.element.querySelector<HTMLElement>('.motion-message')!;
    this.detail = this.element.querySelector<HTMLElement>('.motion-detail')!;
    this.cams = {
      front: this.element.querySelector<HTMLElement>('[data-cam="front"]')!,
      side: this.element.querySelector<HTMLElement>('[data-cam="side"]')!,
    };
    this.element.querySelector('.motion-settings-btn')!.addEventListener('click', onSettings);
  }

  /** 카메라 영상을 미리보기 칸에 붙인다 */
  attachFeeds(feeds: Record<CameraRole, CameraFeed>): void {
    for (const role of ['front', 'side'] as const) {
      const box = this.cams[role];
      box.querySelector('video')?.remove();
      const v = feeds[role].video;
      v.classList.add('motion-video');
      box.prepend(v);
    }
  }

  show(): void {
    this.element.hidden = false;
  }

  hide(): void {
    this.element.hidden = true;
  }

  update(s: MotionStatus): void {
    for (const role of ['front', 'side'] as const) {
      this.cams[role].classList.toggle('is-active', s.camera === role);
    }

    // 0: 준비, 1: 백스윙, 2: 팔로스루
    const current = s.phase === 'front' ? 0 : s.phase === 'side' ? (s.backswingDone ? 2 : 1) : -1;
    this.steps.forEach((el, i) => {
      const done = s.phase === 'thrown' || (current >= 0 && i < current);
      el.classList.toggle('is-done', done);
      el.classList.toggle('is-current', i === current);
    });
    this.readyFill.style.width = `${Math.round((s.phase === 'front' ? s.readyProgress : s.phase === 'off' ? 0 : 1) * 100)}%`;

    let msg: string;
    if (!s.running) msg = '동작 인식이 꺼져 있어요';
    else if (s.phase === 'front' && s.zone === 'left') msg = '◀ 왼쪽으로 옮기는 중 · 가운데로 오면 멈춰요';
    else if (s.phase === 'front' && s.zone === 'right') msg = '오른쪽으로 옮기는 중 ▶ · 가운데로 오면 멈춰요';
    else if (s.phase === 'front') msg = '가운데에서 준비 자세로 잠깐 멈춰요';
    else if (s.phase === 'side') msg = s.backswingDone ? '앞으로 던지고 팔로스루!' : '팔을 뒤로 — 백스윙!';
    else if (s.phase === 'thrown') msg = '공이 굴러가요';
    else msg = '잠깐 기다려요';
    this.message.textContent = msg;

    const parts: string[] = [];
    if (s.topLabel !== null) parts.push(`${s.topLabel} ${Math.round(s.topProbability * 100)}%`);
    if (s.phase === 'side' && s.maxRaiseDeg > 0) parts.push(`팔 ${Math.round(s.maxRaiseDeg)}°`);
    if (s.lastPower !== null) parts.push(`지난 파워 ${Math.round(s.lastPower * 100)}%`);
    if (s.fps > 0) parts.push(`${s.fps.toFixed(0)}fps`);
    this.detail.textContent = parts.join(' · ');
  }
}
