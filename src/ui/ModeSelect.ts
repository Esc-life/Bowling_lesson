/**
 * 맨 처음 화면 — 어떻게 칠지 고른다.
 *
 *  - 동작 인식 (체험실): 몸으로 던진다. 로그인 없이 한 사람이 2~3프레임을
 *    치고 다음 사람에게 넘긴다. 줄 서서 돌아가며 하는 자리라 짧게 끊는다.
 *  - 마우스 (교실): 지금까지의 흐름. 학생을 고르고 배우기·퀴즈·자유 연습.
 */

import type { ExperienceFrames } from '../motion/ExperienceSession';
import { handleModalNav, modalBar, modalNav } from './ModalNav';

const FRAMES_KEY = 'bowling3d.experience.frames';

function loadFrames(): ExperienceFrames {
  try {
    return localStorage.getItem(FRAMES_KEY) === '2' ? 2 : 3;
  } catch {
    return 3;
  }
}

export type ModeChoice = { mode: 'motion'; frames: ExperienceFrames } | { mode: 'mouse' };

export class ModeSelect {
  readonly element: HTMLElement;
  private frames: ExperienceFrames = loadFrames();

  constructor(private readonly onChoose: (choice: ModeChoice) => void) {
    this.element = document.createElement('div');
    this.element.className = 'overlay mode-select';
    this.element.hidden = true;
    this.element.addEventListener('click', (e) => this.handleClick(e));
    this.render();
  }

  show(): void {
    this.element.hidden = false;
    this.render();
  }

  hide(): void {
    this.element.hidden = true;
  }

  /** 이 PC에서 마지막으로 고른 한 사람당 프레임 수 */
  get chosenFrames(): ExperienceFrames {
    return this.frames;
  }

  /** 주소(?frames=2)로 정해 들어온 프레임 수를 다음에 이 창을 열 때도 골라 둔다 */
  setFrames(frames: ExperienceFrames): void {
    this.frames = frames;
  }

  private render(): void {
    const frameBtn = (n: ExperienceFrames): string =>
      `<button type="button" class="pin-toggle mode-frames${this.frames === n ? ' is-on' : ''}"
         data-frames="${n}" aria-pressed="${this.frames === n}">${n}프레임</button>`;
    this.element.innerHTML = `
      <div class="panel">
        ${
          // 처음 켰을 때는 고르기 전엔 나갈 곳이 없다. 창 목록에서 다시 열었을 때만 바가 붙는다
          modalNav.canGoBack(this) ? modalBar({ back: true, close: true }) : ''
        }
        <h1>어떻게 볼링을 칠까요?</h1>
        <div class="play-buttons">
          <button type="button" class="play-btn" data-mode="motion">
            <span class="play-icon" aria-hidden="true">🧍</span>
            <span class="play-name">동작 인식 · 체험실</span>
            <span class="play-desc">카메라 앞에서 몸으로 던져요. 한 사람이 ${this.frames}프레임을 치면 다음 사람 차례예요</span>
          </button>
          <div class="row-buttons mode-frames-row" role="group" aria-label="한 사람당 프레임 수">
            <span class="mode-frames-label">체험실 한 사람당</span>${frameBtn(2)}${frameBtn(3)}
          </div>
          <button type="button" class="play-btn" data-mode="mouse">
            <span class="play-icon" aria-hidden="true">🖱️</span>
            <span class="play-name">마우스 · 교실</span>
            <span class="play-desc">이름을 고르고 배우기·퀴즈·자유 연습을 해요. 배운 기록이 남아요</span>
          </button>
        </div>
      </div>
    `;
  }

  private handleClick(e: Event): void {
    if (handleModalNav(e, this)) return;
    const el = (e.target as HTMLElement).closest<HTMLElement>('[data-mode],[data-frames]');
    if (el === null) return;
    const d = el.dataset;
    if (d['frames'] !== undefined) {
      this.frames = d['frames'] === '2' ? 2 : 3;
      try {
        localStorage.setItem(FRAMES_KEY, String(this.frames));
      } catch {
        // 저장 못 해도 이번엔 고른 값으로 간다
      }
      this.render();
      return;
    }
    if (d['mode'] === 'motion') this.onChoose({ mode: 'motion', frames: this.frames });
    else if (d['mode'] === 'mouse') this.onChoose({ mode: 'mouse' });
  }
}
