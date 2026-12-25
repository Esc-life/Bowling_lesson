/**
 * 카메라 미리보기 — 인식에 쓰는 정사각형을 그대로 보여 준다.
 *
 * 던지는 자리(가운데 띠)와 지금 몸 위치(점)를 겹쳐 그린다. 학생은 띠를 보고
 * 어디로 비켜서고 돌아와야 하는지, 선생님은 카메라가 제대로 놓였는지 안다.
 */

import type { CameraFeed } from '../motion/CameraFeed';

export class MotionView {
  readonly element: HTMLElement;
  private readonly band: HTMLElement;
  private readonly marker: HTMLElement;

  constructor(feed: CameraFeed) {
    this.element = document.createElement('div');
    this.element.className = 'motion-view';
    this.element.innerHTML = '<div class="motion-band"></div><div class="motion-marker" hidden></div>';
    this.element.prepend(feed.createPreview());
    this.band = this.element.querySelector<HTMLElement>('.motion-band')!;
    this.marker = this.element.querySelector<HTMLElement>('.motion-marker')!;
  }

  /**
   * @param homeX 던지는 자리의 몸 중심 (0~1)
   * @param deadzone 띠의 절반 폭 (0~1)
   * @param bodyX 지금 몸 중심. 사람이 안 보이면 null
   */
  update(homeX: number, deadzone: number, bodyX: number | null): void {
    this.band.style.left = `${(homeX - deadzone) * 100}%`;
    this.band.style.width = `${deadzone * 200}%`;
    this.marker.hidden = bodyX === null;
    if (bodyX === null) return;
    this.marker.style.left = `${bodyX * 100}%`;
    this.marker.classList.toggle('is-in', Math.abs(bodyX - homeX) < deadzone);
  }
}
