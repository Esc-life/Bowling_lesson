/**
 * 동작 인식 설정 화면 (교사용).
 *
 * 한 번 맞춰 두면 이 PC에 저장된다. 순서대로:
 *  1. 카메라 두 대 고르기 (정면 = 큰 화면 쪽, 측면 = 학생 옆)
 *  2. Teachable Machine 모델 링크 두 개 + 클래스 이름
 *  3. 불러오기 → 정면 카메라로 레인 왼쪽 끝·오른쪽 끝 위치 재기
 *  4. 시작
 *
 * 모델이 아직 없으면 "키보드로 시험하기"로 흐름만 먼저 볼 수 있다.
 */

import { listCameras, type CameraInfo } from '../motion/CameraFeed';
import { isCalibrationValid } from '../motion/geometry';
import { describeError, type MotionController } from '../motion/MotionController';
import {
  loadMotionConfig,
  normalizeModelUrl,
  saveMotionConfig,
  type MotionConfig,
} from '../motion/MotionConfig';
import { SimClassifier, TeachableClassifier, type PoseClassifier } from '../motion/PoseClassifier';
import type { CameraRole } from '../motion/types';

export type MotionSetupCallbacks = {
  /** 인식을 시작했다 (설정 화면을 닫고 게임으로) */
  onStarted: () => void;
  /** 동작 인식을 껐다 */
  onStopped: () => void;
  onClose: () => void;
};

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

export class MotionSetup {
  readonly element: HTMLElement;
  private config: MotionConfig = loadMotionConfig();
  private cameras: CameraInfo[] = [];
  private busy = false;
  private status = '';
  private error = '';
  /** 불러온 모델의 클래스 이름 — 설정한 이름과 맞는지 보여 준다 */
  private loadedClasses: Record<CameraRole, readonly string[]> | null = null;
  private countdown: number | null = null;

  constructor(
    private readonly controller: MotionController,
    private readonly callbacks: MotionSetupCallbacks,
  ) {
    this.element = document.createElement('div');
    this.element.className = 'overlay motion-setup';
    this.element.hidden = true;
    this.element.addEventListener('click', (e) => void this.handleClick(e));
    this.element.addEventListener('change', (e) => this.handleInput(e));
    this.element.addEventListener('input', (e) => this.handleInput(e));
  }

  show(): void {
    this.config = loadMotionConfig();
    this.controller.applyConfig(this.config);
    this.error = '';
    this.element.hidden = false;
    this.render();
  }

  hide(): void {
    this.element.hidden = true;
  }

  /**
   * 저장된 설정으로 바로 시작한다 (체험실 모드 진입).
   *
   * 체험실 PC는 한 번 맞춰 두면 매번 같은 카메라·모델이다. 링크가 저장돼
   * 있으면 설정 화면 없이 카메라를 켜고 모델을 불러와 시작한다. 이미 돌고
   * 있으면 그대로 둔다. 실패하면(링크 없음, 카메라 안 켜짐 등) 설정 화면을
   * 띄우고 false.
   */
  async tryAutoStart(): Promise<boolean> {
    if (this.controller.isRunning) return true;
    this.config = loadMotionConfig();
    if (this.config.frontModelUrl === '' || this.config.sideModelUrl === '') {
      this.show();
      return false;
    }
    this.show();
    await this.run('저장된 설정으로 카메라를 켜고 모델을 불러오는 중…', () => this.load());
    if (this.error !== '' || !this.controller.hasClassifiers) return false;
    this.controller.start();
    this.callbacks.onStarted();
    return true;
  }

  private render(): void {
    const c = this.config;
    const camOptions = (selected: string): string =>
      this.cameras.length === 0
        ? `<option value="${esc(selected)}">${selected === '' ? '기본 카메라' : '저장된 카메라'}</option>`
        : this.cameras
            .map(
              (cam) =>
                `<option value="${esc(cam.deviceId)}"${cam.deviceId === selected ? ' selected' : ''}>${esc(cam.label)}</option>`,
            )
            .join('');

    const classCheck = (role: CameraRole, names: string[]): string => {
      if (this.loadedClasses === null) return '';
      const have = this.loadedClasses[role];
      const missing = names.filter((n) => !have.some((h) => h.trim().toLowerCase() === n.trim().toLowerCase()));
      return `<p class="motion-classes${missing.length > 0 ? ' is-bad' : ''}">모델의 클래스: ${esc(have.join(', '))}${
        missing.length > 0 ? ` — <b>${esc(missing.join(', '))}</b> 이(가) 없어요. 이름을 똑같이 맞춰 주세요` : ' ✓'
      }</p>`;
    };

    const calib = c.calibration;
    const calibText = isCalibrationValid(calib)
      ? `저장됨 (왼쪽 끝 ${Math.round(calib.leftX * 100)} · 오른쪽 끝 ${Math.round(calib.rightX * 100)})`
      : '아직 안 쟀어요 — 재지 않으면 서는 곳은 화면의 ◀ ▶ 버튼으로 정해요';

    const running = this.controller.isRunning;
    const dis = this.busy ? ' disabled' : '';
    const ready = this.controller.hasClassifiers && !this.busy;

    this.element.innerHTML = `
      <div class="panel motion-panel">
        <h1>📷 동작 인식</h1>
        <p class="lead">정면 카메라로 서는 곳과 준비 자세를, 측면 카메라로 백스윙·팔로스루를 봐요.
          세 동작을 순서대로 모두 해야 공이 굴러가요. (회전 없이 직구만)</p>

        <section class="motion-section">
          <h2>1. 카메라</h2>
          <div class="motion-grid">
            <label>정면 (큰 화면 쪽)<select data-field="frontDeviceId"${dis}>${camOptions(c.frontDeviceId)}</select></label>
            <label>측면 (학생 옆)<select data-field="sideDeviceId"${dis}>${camOptions(c.sideDeviceId)}</select></label>
          </div>
          <button type="button" class="text-btn" data-act="find-cams"${dis}>카메라 찾기</button>
          <div class="motion-preview">
            <div class="motion-cam" data-preview="front"><span>정면</span></div>
            <div class="motion-cam" data-preview="side"><span>측면</span></div>
          </div>
        </section>

        <section class="motion-section">
          <h2>2. Teachable Machine 모델</h2>
          <label>정면 모델 링크<input type="url" data-field="frontModelUrl" value="${esc(c.frontModelUrl)}"
            placeholder="https://teachablemachine.withgoogle.com/models/…/"${dis}></label>
          ${classCheck('front', [c.labels.ready])}
          <label>측면 모델 링크<input type="url" data-field="sideModelUrl" value="${esc(c.sideModelUrl)}"
            placeholder="https://teachablemachine.withgoogle.com/models/…/"${dis}></label>
          ${classCheck('side', [c.labels.backswing, c.labels.follow])}
          <div class="motion-grid motion-grid-3">
            <label>준비 클래스<input data-field="label-ready" value="${esc(c.labels.ready)}"${dis}></label>
            <label>백스윙 클래스<input data-field="label-backswing" value="${esc(c.labels.backswing)}"${dis}></label>
            <label>팔로스루 클래스<input data-field="label-follow" value="${esc(c.labels.follow)}"${dis}></label>
          </div>
          <button type="button" class="primary-btn" data-act="load"${dis}>카메라 켜고 모델 불러오기</button>
        </section>

        <section class="motion-section">
          <h2>3. 서는 곳 맞추기 (정면 카메라)</h2>
          <p class="lead">버튼을 누르고 5초 안에 레인의 그 끝에 서세요. 화면을 바라보는 학생 기준 왼쪽·오른쪽이에요.</p>
          <div class="row-buttons">
            <button type="button" class="text-btn" data-act="calib-left"${ready ? '' : ' disabled'}>왼쪽 끝 재기</button>
            <button type="button" class="text-btn" data-act="calib-right"${ready ? '' : ' disabled'}>오른쪽 끝 재기</button>
            <button type="button" class="text-btn" data-act="calib-clear"${dis}>지우기</button>
          </div>
          <p class="motion-calib">${this.countdown !== null ? `<b>${this.countdown}</b>초 뒤에 재요…` : esc(calibText)}</p>
        </section>

        <p class="motion-status" role="status">${esc(this.status)}</p>
        <p class="form-error" role="alert">${esc(this.error)}</p>

        <div class="row-buttons">
          <button type="button" class="primary-btn" data-act="start"${ready && !running ? '' : ' disabled'}>동작 인식 시작</button>
          <button type="button" class="text-btn" data-act="sim"${dis}>모델 없이 키보드로 시험하기</button>
          ${running ? `<button type="button" class="text-btn" data-act="stop"${dis}>동작 인식 끄기</button>` : ''}
          <button type="button" class="text-btn" data-act="close"${dis}>닫기</button>
        </div>
        <p class="motion-help">키보드 시험: <b>1</b> 준비 · <b>2</b> 백스윙(오래 누를수록 세게) · <b>3</b> 팔로스루 — 각각 누르고 있기</p>
      </div>
    `;

    // 미리보기 영상은 컨트롤러가 가진 video 요소를 그대로 옮겨 붙인다
    for (const role of ['front', 'side'] as const) {
      const box = this.element.querySelector<HTMLElement>(`[data-preview="${role}"]`);
      const v = this.controller.feeds[role].video;
      if (box !== null && this.controller.feeds[role].isOpen) {
        v.classList.add('motion-video');
        box.prepend(v);
      }
    }
  }

  private handleInput(e: Event): void {
    const el = e.target as HTMLInputElement | HTMLSelectElement;
    const field = el.dataset['field'];
    if (field === undefined) return;
    const v = el.value;
    switch (field) {
      case 'frontDeviceId':
      case 'sideDeviceId':
      case 'frontModelUrl':
      case 'sideModelUrl':
        this.config[field] = v;
        break;
      case 'label-ready':
        this.config.labels.ready = v;
        break;
      case 'label-backswing':
        this.config.labels.backswing = v;
        break;
      case 'label-follow':
        this.config.labels.follow = v;
        break;
      default:
        return;
    }
    // 입력 중에는 다시 그리지 않는다 (커서가 튄다). 저장만 한다
    saveMotionConfig(this.config);
    this.controller.applyConfig(this.config);
  }

  private async handleClick(e: Event): Promise<void> {
    const el = (e.target as HTMLElement).closest<HTMLElement>('[data-act]');
    if (el === null || this.busy) return;
    this.error = '';

    switch (el.dataset['act']) {
      case 'find-cams':
        await this.run('카메라를 찾는 중…', async () => {
          this.cameras = await listCameras();
          if (this.cameras.length === 0) throw new Error('연결된 카메라가 없어요');
          const ids = this.cameras.map((c) => c.deviceId);
          if (!ids.includes(this.config.frontDeviceId)) this.config.frontDeviceId = ids[0]!;
          if (!ids.includes(this.config.sideDeviceId)) this.config.sideDeviceId = ids[1] ?? ids[0]!;
          saveMotionConfig(this.config);
          return `카메라 ${this.cameras.length}대를 찾았어요`;
        });
        return;
      case 'load':
        await this.run('카메라를 켜고 모델을 불러오는 중… (처음엔 10초쯤 걸려요)', () => this.load());
        return;
      case 'calib-left':
      case 'calib-right':
        await this.calibrate(el.dataset['act'] === 'calib-left' ? 'leftX' : 'rightX');
        return;
      case 'calib-clear':
        this.config.calibration = null;
        this.pendingCalib = {};
        saveMotionConfig(this.config);
        this.controller.applyConfig(this.config);
        this.render();
        return;
      case 'start':
        this.controller.applyConfig(this.config);
        this.controller.start();
        this.callbacks.onStarted();
        return;
      case 'sim': {
        const l = this.config.labels;
        const sim: PoseClassifier = new SimClassifier([l.ready, l.backswing, l.follow]);
        this.controller.setClassifiers(sim, sim);
        this.loadedClasses = null;
        this.controller.applyConfig({ ...this.config, calibration: null });
        this.controller.start();
        this.callbacks.onStarted();
        return;
      }
      case 'stop':
        this.controller.dispose();
        this.loadedClasses = null;
        this.status = '동작 인식을 껐어요';
        this.callbacks.onStopped();
        this.render();
        return;
      case 'close':
        this.callbacks.onClose();
        return;
      default:
        return;
    }
  }

  private async load(): Promise<string> {
    const c = this.config;
    c.frontModelUrl = normalizeModelUrl(c.frontModelUrl);
    c.sideModelUrl = normalizeModelUrl(c.sideModelUrl);
    saveMotionConfig(c);
    if (c.frontModelUrl === '' || c.sideModelUrl === '') {
      throw new Error('정면·측면 모델 링크를 모두 넣어 주세요');
    }

    this.controller.stop();
    const camErrors = await this.controller.openCameras(c.frontDeviceId, c.sideDeviceId);
    if (camErrors.length > 0) throw new Error(camErrors.join(' / '));

    let front: PoseClassifier;
    let side: PoseClassifier;
    try {
      front = await TeachableClassifier.load(c.frontModelUrl);
      side = c.sideModelUrl === c.frontModelUrl ? front : await TeachableClassifier.load(c.sideModelUrl);
    } catch (e) {
      throw new Error(`모델을 불러오지 못했어요. 링크와 인터넷 연결을 확인해 주세요 (${describeError(e)})`);
    }
    this.controller.setClassifiers(front, side);
    this.controller.applyConfig(c);
    this.loadedClasses = { front: front.classNames, side: side.classNames };
    return '준비됐어요. 서는 곳을 재거나 바로 시작하세요';
  }

  /** 보정 중 아직 반대쪽 끝을 안 잰 값 */
  private pendingCalib: { leftX?: number; rightX?: number } = {};

  private async calibrate(side: 'leftX' | 'rightX'): Promise<void> {
    this.busy = true;
    for (let s = 5; s > 0; s--) {
      this.countdown = s;
      this.render();
      await new Promise((r) => window.setTimeout(r, 1000));
    }
    this.countdown = null;
    this.status = '재는 중… 가만히 서 있어요';
    this.render();

    const x = await this.controller.measureFrontCenter(1200);
    this.busy = false;
    if (x === null) {
      this.status = '';
      this.error = '사람을 찾지 못했어요. 정면 카메라에 온몸이 보이게 서 주세요';
      this.render();
      return;
    }

    const prev = this.config.calibration;
    this.pendingCalib[side] = x;
    const left = this.pendingCalib.leftX ?? prev?.leftX;
    const right = this.pendingCalib.rightX ?? prev?.rightX;
    if (left !== undefined && right !== undefined) {
      const next = { leftX: left, rightX: right };
      if (isCalibrationValid(next)) {
        this.config.calibration = next;
        this.status = '서는 곳을 맞췄어요';
      } else {
        this.error = '왼쪽 끝과 오른쪽 끝이 너무 가까워요. 카메라를 더 멀리 두거나 더 넓게 서 주세요';
      }
    } else {
      this.status = `${side === 'leftX' ? '왼쪽' : '오른쪽'} 끝을 쟀어요. 반대쪽 끝도 재 주세요`;
    }
    saveMotionConfig(this.config);
    this.controller.applyConfig(this.config);
    this.render();
  }

  private async run(progress: string, task: () => Promise<string>): Promise<void> {
    this.busy = true;
    this.status = progress;
    this.render();
    try {
      this.status = await task();
    } catch (e) {
      this.status = '';
      this.error = describeError(e);
    } finally {
      this.busy = false;
      this.render();
    }
  }
}
