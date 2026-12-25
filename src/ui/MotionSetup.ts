/**
 * 동작 인식 설정 창 (교사용).
 *
 * 꼭 해야 할 일은 하나뿐이다: 카메라 켜기. 모델 링크는 없어도 된다 — 넣기 전에는
 * 카메라만으로 알아본다. 창을 열면 지난번에 하던 대로 저절로 켜므로 두 번째부터는
 * 할 일이 없다.
 *
 * 준비가 되면 카메라 앞에서 세 동작을 해 본다. 게임과 똑같은 기준으로 알아봤는지
 * 보여 주고, 준비 자세를 알아본 순간의 위치를 던지는 자리로 기억한다 — 그래서
 * 자리를 따로 재는 단계가 없다.
 */

import {
  CameraMissingError,
  CameraSupersededError,
  describeCameraError,
  findCamera,
  listCameras,
  type CameraChoice,
  type CameraInfo,
} from '../motion/CameraFeed';
import { isHomeXValid } from '../motion/geometry';
import {
  completeLabels,
  DEFAULT_LABELS,
  matchLabels,
  sameLabel,
  STAGES,
  type MotionStage,
} from '../motion/labels';
import { parseModelUrl } from '../motion/modelUrl';
import { loadMotionConfig, saveMotionConfig, type MotionConfig, type Sensitivity } from '../motion/MotionConfig';
import type { LiveReading, MonitorInfo, MotionController } from '../motion/MotionController';
import { Hold, topClass } from '../motion/MotionMachine';
import {
  ConnectionError,
  JointClassifier,
  SimClassifier,
  TeachableClassifier,
  type PoseClassifier,
} from '../motion/PoseClassifier';
import { handleModalNav, modalBar, modalNav } from './ModalNav';
import { MotionView } from './MotionView';

export type MotionSetupCallbacks = {
  /** 인식을 시작했다 */
  onStarted: () => void;
  /** 동작 인식을 껐다 */
  onStopped: () => void;
};

/**
 * ok = 됐다, warn = 되지만 한 번 볼 것이 있다, bad = 안 된다.
 * retry = 손대지 않아도 조금 뒤에 다시 하면 될 수 있는 bad
 */
type Item = { state: 'idle' | 'busy' | 'ok' | 'warn' | 'bad'; note: string; retry?: boolean };

const IDLE: Item = { state: 'idle', note: '' };
const CAMERA_ON: Item = { state: 'ok', note: '카메라가 켜졌어요' };

/** target과 loaded에 모델 주소 대신 넣는 값: 모델 없이 관절만 본다 */
const CAMERA_ONLY = 'camera-only';

/** 저절로 시작하려다 막히면 이만큼 뒤에 다시 해 본다 (ms) */
const RETRY_MS = 5000;

/** 이보다 느리면 빠른 스윙을 놓치기 쉽다 (초당 인식 횟수) */
const SLOW_FPS = 8;

const STAGE_TEXT: Record<MotionStage, { name: string; how: string }> = {
  ready: { name: '준비', how: '두 손을 모아 앞으로' },
  backswing: { name: '백스윙', how: '던지는 팔을 뒤로' },
  follow: { name: '팔로스루', how: '던지는 팔을 앞으로 높이' },
};

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

/** 위에서 내려다본 배치 그림 — 학생은 화면을 보고, 카메라는 던지는 팔 쪽 앞 대각선 */
const PLACEMENT_SVG = `
  <svg class="motion-place" viewBox="0 0 240 170" role="img"
    aria-label="위에서 본 배치. 학생은 큰 화면을 보고 서고, 카메라는 학생의 오른쪽 앞 대각선 3미터쯤에 놓아요">
    <rect x="52" y="8" width="104" height="13" rx="6" fill="#6c7bff"/>
    <text x="104" y="38" text-anchor="middle">큰 화면</text>
    <path d="M194 38 L64 116 L128 160 Z" fill="#ffc94d" opacity="0.35"/>
    <path d="M104 128 V64" stroke="#b9a8ff" stroke-width="3" stroke-dasharray="4 6"/>
    <path d="M104 78 A50 50 0 0 1 143 97" fill="none" stroke="#ff6b8b" stroke-width="3"/>
    <text x="126" y="72" class="motion-place-key">30~45°</text>
    <circle cx="104" cy="130" r="13" fill="#ff6b8b"/>
    <circle cx="104" cy="126" r="7" fill="#ffd9c7"/>
    <text x="88" y="150" text-anchor="end">학생</text>
    <g transform="translate(196 36) rotate(43)">
      <rect x="-13" y="-10" width="26" height="18" rx="5" fill="#4cc79a"/>
      <circle cx="0" cy="10" r="5" fill="#2a1f5c"/>
    </g>
    <text x="196" y="16" text-anchor="middle">카메라</text>
    <text x="172" y="104" class="motion-place-key">3m쯤</text>
  </svg>`;

export class MotionSetup {
  readonly element: HTMLElement;
  private readonly view: MotionView;

  private readonly config: MotionConfig = loadMotionConfig();
  private camera: Item = IDLE;
  private model: Item = IDLE;
  /** 켜져 있던 카메라의 선이 빠졌다 */
  private cameraLost = false;
  private cameras: CameraInfo[] = [];
  private opened: CameraInfo | null = null;

  /** model이 무엇의 상태인가. 모델 주소이거나 CAMERA_ONLY, 링크가 틀렸으면 '' */
  private target = '';
  /** 지금 컨트롤러에 올라가 있는 것. 모델 주소이거나 CAMERA_ONLY, 없으면 '' */
  private loaded = '';
  private classNames: readonly string[] = [];
  private picks: Record<MotionStage, string | null> = matchLabels([]);
  /** 클래스 이름을 못 알아봐서 사람이 골라야 하는 모델인가 */
  private needPicks = false;

  /** 다 되면 저절로 시작한다 (체험실 모드로 들어올 때) */
  private autoStarting = false;
  private retryTimer = 0;
  private cameraTask = 0;
  private modelTask = 0;
  /** 마지막으로 불러오기를 시도한 입력칸의 글 — 같은 글로 두 번 받지 않는다 */
  private requestedText = '';
  private deviceTimer = 0;

  /** 던지는 자리를 막 기억했다는 말을 이 시각까지 보여 준다 */
  private homeSavedUntil = 0;
  private readonly holds: Record<MotionStage, Hold> = { ready: new Hold(), backswing: new Hold(), follow: new Hold() };
  private readonly checked = new Set<MotionStage>();

  constructor(
    private readonly controller: MotionController,
    private readonly callbacks: MotionSetupCallbacks,
  ) {
    this.element = document.createElement('div');
    this.element.className = 'overlay motion-setup';
    this.element.hidden = true;
    this.element.innerHTML = `
      <div class="panel motion-panel">
        <div data-part="bar"></div>
        <h1>📷 동작 인식 설정</h1>
        <p class="lead">카메라 한 대만 있으면 돼요. 한 번 맞춰 두면 다음부터는 저절로 켜져요.</p>

        <div class="motion-main">
          <div class="motion-live">
            <div data-part="view"></div>
            <p class="motion-note" data-part="live-note"></p>
          </div>
          <div class="motion-form">
            <section>
              <h2>1. 카메라</h2>
              <select data-field="camera" aria-label="쓸 카메라"></select>
              <p class="motion-note" data-part="camera-note" role="status"></p>
              <button type="button" class="chip-btn" data-act="open-camera">📷 카메라 다시 켜기</button>
            </section>
            <section>
              <h2>2. 모델 링크 <small>없어도 돼요</small></h2>
              <div class="motion-link">
                <input type="text" inputmode="url" autocomplete="off" spellcheck="false" data-field="model"
                  aria-label="Teachable Machine 모델 링크" placeholder="https://teachablemachine.withgoogle.com/models/…/">
                <button type="button" class="chip-btn" data-act="load">불러오기</button>
              </div>
              <p class="motion-note" data-part="model-note" role="status"></p>
              <button type="button" class="chip-btn" data-act="how-to">📖 모델 만드는 방법 보기</button>
              <div class="motion-picks" data-part="picks" hidden>
                ${STAGES.map((s) => `<label>${STAGE_TEXT[s].name}<select data-pick="${s}"></select></label>`).join('')}
              </div>
            </section>
            <section>
              <h2>3. 학생이 던지는 자리에서 한 번씩 해 보기</h2>
              <ul class="motion-checks">
                ${STAGES.map(
                  (s) => `<li data-check="${s}"><span class="motion-check-bar"></span>
                    <b>${STAGE_TEXT[s].name}</b><small>${STAGE_TEXT[s].how}</small><i aria-hidden="true"></i></li>`,
                ).join('')}
              </ul>
            </section>
          </div>
        </div>

        <details class="motion-more" data-part="place-help">
          <summary>카메라 놓는 곳</summary>
          <div class="motion-place-row">
            ${PLACEMENT_SVG}
            <ul>
              <li>학생이 큰 화면을 보고 설 때 <b>오른쪽 앞 대각선</b>이에요. 각도는 눈대중이면 돼요.</li>
              <li>높이는 허리~가슴, 거리는 3m쯤. <b>머리 위로 든 손부터 발끝까지</b> 네모 안에 다 보이면 돼요.</li>
              <li>던지는 자리가 네모 가운데쯤 오게 돌리고, 바닥에 테이프로 표시해요.</li>
              <li>한 사람만 비치게, 기다리는 줄은 카메라 밖에 세워요.</li>
              <li>영상은 이 컴퓨터 안에서만 쓰고, 저장하거나 어디로 보내지 않아요.</li>
            </ul>
          </div>
        </details>

        <details class="motion-more" data-part="model-help">
          <summary>모델 만드는 방법</summary>
          <p class="motion-help">모델은 컴퓨터에게 세 동작을 가르쳐 둔 것이에요. 처음 한 번만 만들면 돼요.</p>
          <ol>
            <li>카메라를 위 그림대로 놓고, 그대로 둔 채 <a href="https://teachablemachine.withgoogle.com/train/pose" target="_blank" rel="noopener">Teachable Machine 포즈 프로젝트</a>를 열어요. 카메라가 여러 대면 거기서도 같은 카메라를 골라요.</li>
            <li>클래스(동작 묶음) 4개를 만들고 이름을 그대로 붙여요: <b>준비</b> 두 손을 모아 앞으로 · <b>백스윙</b> 던지는 팔을 뒤로 · <b>팔로스루</b> 던지는 팔을 앞으로 높이 · <b>기타</b> 그 밖의 모습</li>
            <li><b>던질 학생들이 직접</b>, 여러 명이 번갈아 찍어요. 모델은 키까지 외워서 선생님 혼자 찍으면 아이들을 잘 못 알아봐요.</li>
            <li>던지는 자리에 서서 클래스마다 200장쯤 찍어요. 백스윙과 팔로스루는 한 걸음 내딛는 모습도 넣어요.</li>
            <li><b>기타</b>에는 그냥 서 있기, 옆으로 비켜서기, 걷기, 팔이 지나가는 중간 모습을 넣어요. 왼손잡이도 던질 거라면 왼손 동작을 같은 클래스에 함께 넣어요.</li>
            <li>학습시킨 뒤 <b>모델 내보내기</b>에서 업로드하고, 나온 공유 링크를 복사해 2번 칸에 붙여 넣어요.</li>
            <li>끝으로 Teachable Machine <b>프로젝트를 저장</b>해 둬요. 그래야 나중에 더 찍어 넣을 수 있어요.</li>
          </ol>
        </details>

        <details class="motion-more">
          <summary>잘 못 알아볼 때</summary>
          <label class="motion-sensitivity">알아보는 기준<select data-field="sensitivity">
            <option value="easy">쉽게 — 자세를 해도 안 넘어갈 때</option>
            <option value="normal">보통 — 처음에는 이걸로</option>
            <option value="strict">깐깐하게 — 안 했는데 넘어갈 때</option>
          </select></label>
          <p class="motion-help">카메라부터 보세요. 온몸이 네모 안에 다 들어오고, 다른 사람이 안 비쳐야 해요.</p>
          <p class="motion-help">모델을 쓸 때는 학습할 때와 카메라 자리가 같아야 해요. 그래도 안 되면 그 동작을 더 찍어 다시 학습하고, 업로드한 뒤 <b>불러오기</b>를 누르세요. 모델 없이 하는데 자주 놓치면 모델을 만들어 넣어 보세요.</p>
          <button type="button" class="chip-btn" data-act="drop-model">📷 모델 빼고 카메라만으로 해 보기</button>
        </details>

        <div class="modal-foot">
          <p class="modal-foot-hint" data-part="hint" role="status"></p>
          <div class="row-buttons">
            <button type="button" class="primary-btn" data-act="start"></button>
            <button type="button" class="primary-btn" data-act="camera-only"></button>
            <button type="button" class="chip-btn" data-act="sim">⌨️ 키보드로 시험</button>
            <button type="button" class="chip-btn chip-btn--danger" data-act="stop">■ 동작 인식 끄기</button>
          </div>
        </div>
      </div>
    `;
    this.view = new MotionView(controller.feed);
    this.part('view').append(this.view.element);

    this.element.addEventListener('click', (e) => this.handleClick(e));
    this.element.addEventListener('change', (e) => this.handleChange(e));
    this.field('model').addEventListener('paste', (e) => {
      const text = (e as ClipboardEvent).clipboardData?.getData('text') ?? '';
      if (text.trim() === '') return;
      // 이 칸에는 링크 하나만 들어간다. 커서 자리에 끼워 넣게 두면 옛 링크 뒤에 이어 붙어
      // 옛 모델을 다시 불러온다
      e.preventDefault();
      this.field('model').value = text;
      this.autoStarting = false;
      this.requestModel();
    });
    navigator.mediaDevices?.addEventListener('devicechange', () => this.checkDevicesSoon());
  }

  /** 이 PC에서 한 번이라도 맞춰 두었는가. 그러면 그대로 켜면 된다 */
  private get isSetUp(): boolean {
    return this.config.cameraOnly || this.config.modelUrl !== '';
  }

  show(): void {
    // 키보드 시험은 접고 진짜 카메라로 돌아온다
    if (this.controller.isKeyboard) {
      this.stopRunning();
      this.controller.setClassifier(null);
    }
    // 노는 동안 맞춰진 던지는 자리를 이어받는다
    if (this.controller.isRunning) this.config.homeX = this.controller.machine.homeX;
    this.controller.applyConfig(this.config);

    this.element.hidden = false;
    this.part('bar').innerHTML = modalBar({ back: modalNav.canGoBack(this), close: true });
    this.field('sensitivity').value = this.config.sensitivity;
    // 처음 맞출 때는 카메라부터 놓아야 한다
    (this.part('place-help') as HTMLDetailsElement).open = !this.isSetUp;
    this.resetChecks();
    this.controller.setMonitor((info) => this.onInfo(info));
    // 닫혀 있는 사이에 끊겼거나 저절로 다시 이어졌으면 새로 열어 상태를 맞춘다
    if (!this.controller.feed.isLive || this.camera.state !== 'ok') void this.openCamera();
    if (this.model.state !== 'busy') this.restoreModel();
    this.refresh();
  }

  /** 저장된 대로 돌아온다. 지난번에 잘못 붙여 넣고 닫은 글과 오류는 잊는다 */
  private restoreModel(): void {
    this.field('model').value = this.config.modelUrl;
    if (this.config.cameraOnly || this.config.modelUrl === '') {
      this.requestJoints();
    } else if (this.loaded === this.config.modelUrl) {
      this.target = this.loaded;
      this.applyPicks();
    } else {
      this.requestModel();
    }
  }

  /** 어떤 길로 닫히든 여기를 지난다. 인식 중이 아니면 카메라도 끈다 */
  hide(): void {
    if (this.element.hidden) return;
    this.element.hidden = true;
    this.autoStarting = false;
    if (this.controller.isRunning) {
      this.controller.applyConfig(this.config);
      // 쓰던 카메라가 빠져 있었거나 다른 카메라를 구경만 했으면, 쓰던 것이 돌아오기를 기다린다
      if (!this.controller.isKeyboard && this.camera.state !== 'ok') {
        this.controller.waitForCamera({ deviceId: this.config.deviceId, label: this.config.deviceLabel });
      }
    } else {
      this.controller.closeCamera();
    }
    this.controller.setMonitor(null);
  }

  /**
   * 저장된 설정으로 카메라와 모델을 켜고 바로 시작한다 (체험실 모드로 들어올 때).
   * 모자라거나 이상한 것이 있으면 창에 남아 무엇을 하면 되는지 알려 준다.
   */
  autoStart(): void {
    if (this.controller.isRunning) return;
    modalNav.open(this);
    this.autoStarting = this.isSetUp;
    this.refresh();
    this.maybeAutoStart();
  }

  /** 카메라나 모델이 되거나 안 될 때마다 부른다 */
  private maybeAutoStart(): void {
    window.clearTimeout(this.retryTimer);
    if (!this.autoStarting) return;
    if (this.camera.state === 'ok' && isUsable(this.model)) {
      this.start();
      return;
    }
    // 컴퓨터를 막 켰으면 인터넷이나 카메라가 조금 늦게 잡힌다. 사람이 손대지 않아도 되게 다시 해 본다
    if (this.camera.retry !== true && this.model.retry !== true) return;
    this.retryTimer = window.setTimeout(() => {
      if (!this.autoStarting) return;
      if (this.camera.retry === true) void this.openCamera();
      if (this.model.retry === true) this.restoreModel();
    }, RETRY_MS);
  }

  private start(): void {
    this.controller.start();
    this.callbacks.onStarted();
    modalNav.close(this);
  }

  private stopRunning(): void {
    if (!this.controller.isRunning) return;
    this.controller.stop();
    this.callbacks.onStopped();
  }

  // ---- 카메라 ----

  private async openCamera(
    choice: CameraChoice = { deviceId: this.config.deviceId, label: this.config.deviceLabel },
  ): Promise<void> {
    const task = ++this.cameraTask;
    this.camera = { state: 'busy', note: '카메라를 켜는 중이에요. 브라우저가 물어보면 "허용"을 눌러 주세요' };
    this.cameraLost = false;
    this.refresh();
    let next: Item;
    try {
      next = await this.tryCamera(choice);
    } catch (e) {
      if (e instanceof CameraSupersededError) return;
      // 사람이 막아 둔 것은 다시 물어도 소용없다. 자꾸 물으면 브라우저가 아예 차단해 버린다
      const blocked = e instanceof DOMException && e.name === 'NotAllowedError';
      next = { state: 'bad', note: describeCameraError(e), retry: !blocked };
    }
    const cameras = await listCameras().catch(() => []);
    if (task !== this.cameraTask) return;
    this.cameras = cameras;
    this.camera = next;
    this.refresh();
    this.maybeAutoStart();
  }

  private async tryCamera(choice: CameraChoice): Promise<Item> {
    try {
      this.opened = await this.controller.openCamera(choice);
      this.rememberCamera(this.opened);
      return CAMERA_ON;
    } catch (e) {
      if (!(e instanceof CameraMissingError)) throw e;
      // 다른 카메라라도 켜서 보여 주되, 각도가 다를 수 있으니 저절로 시작하지는 않는다
      this.opened = await this.controller.openCamera({ deviceId: '', label: '' });
      return {
        state: 'warn',
        note: `전에 쓰던 카메라(${e.label})가 안 보여서 다른 카메라를 켰어요. 이걸 쓰려면 그대로 시작하고, 아니면 쓰던 카메라를 꽂아 주세요`,
      };
    }
  }

  /** 전에 쓰던 것이 아니어도, 화면을 보고 시작했으면 이제 이 카메라를 쓴다 */
  private acceptCamera(): void {
    if (this.opened !== null) this.rememberCamera(this.opened);
    this.camera = CAMERA_ON;
  }

  private rememberCamera(camera: CameraInfo): void {
    this.config.deviceId = camera.deviceId;
    this.config.deviceLabel = camera.label;
    saveMotionConfig(this.config);
  }

  /** 꽂고 뺄 때 신호가 여러 번 온다. 잠잠해진 뒤 한 번만 본다 */
  private checkDevicesSoon(): void {
    window.clearTimeout(this.deviceTimer);
    this.deviceTimer = window.setTimeout(() => void this.onDevicesChanged(), 600);
  }

  private async onDevicesChanged(): Promise<void> {
    if (this.element.hidden) return;
    if (this.camera.state === 'busy') {
      // 다른 카메라를 켜는 사이에 쓰던 것이 꽂혔을 수 있다. 다 켠 뒤에 다시 본다
      this.checkDevicesSoon();
      return;
    }
    this.cameras = await listCameras().catch(() => this.cameras);
    const saved = { deviceId: this.config.deviceId, label: this.config.deviceLabel };
    const savedIsBack = this.camera.state === 'warn' && findCamera(this.cameras, saved) !== null;
    if (this.camera.state === 'bad' || savedIsBack) void this.openCamera();
    else this.refresh();
  }

  // ---- 모델 ----

  /** 입력칸에 적힌 링크를 불러온다 */
  private requestModel(): void {
    const input = this.field('model');
    const parsed = parseModelUrl(input.value);
    if (parsed.ok) input.value = parsed.url;
    this.requestedText = input.value;
    this.needPicks = false;
    if (parsed.ok) {
      void this.loadModel(parsed.url);
    } else {
      this.modelTask++;
      this.target = '';
      this.model = { state: 'bad', note: parsed.reason };
      this.refresh();
    }
  }

  /** 붙여 넣었거나, 고치고 Enter를 눌렀거나 칸을 벗어났다 */
  private onLinkEdited(): void {
    const text = this.field('model').value;
    if (text === this.requestedText) return;
    this.autoStarting = false;
    if (text.trim() !== '') {
      this.requestModel();
      return;
    }
    // 쓰던 링크를 지웠다 — 이제 모델 없이 한다
    if (this.config.modelUrl !== '') {
      this.config.modelUrl = '';
      this.config.cameraOnly = true;
      saveMotionConfig(this.config);
    }
    this.requestJoints();
  }

  /** 모델이 있든 없든 카메라만으로 하기로 한다. 다음에 켤 때도 그렇게 한다 */
  private chooseCameraOnly(): void {
    this.config.cameraOnly = true;
    saveMotionConfig(this.config);
    this.requestJoints();
  }

  private loadModel(url: string): Promise<void> {
    return this.load(
      url,
      '모델을 불러오는 중이에요 (처음에는 10초 넘게 걸리기도 해요)',
      () => TeachableClassifier.load(url),
      (classifier) => {
        if (classifier.classNames.length < STAGES.length) {
          classifier.dispose();
          throw new Error(
            `이 모델에는 클래스가 ${classifier.classNames.join(' · ')}뿐이에요. 준비 · 백스윙 · 팔로스루 · 기타를 한 모델에 모두 넣어 다시 학습해 주세요`,
          );
        }
        this.useModel(classifier, url);
      },
    );
  }

  /** 모델 없이 관절만 본다. 이미 받고 있으면 마저 기다린다 */
  private requestJoints(): void {
    this.needPicks = false;
    this.requestedText = this.field('model').value;
    if (this.loaded === CAMERA_ONLY) {
      this.modelTask++;
      this.useJoints();
      this.maybeAutoStart();
    } else if (this.target === CAMERA_ONLY && this.model.state === 'busy') {
      this.refresh();
    } else {
      void this.load(
        CAMERA_ONLY,
        '카메라만으로 알아볼 준비를 하고 있어요 (처음에는 10초 넘게 걸리기도 해요)',
        () => JointClassifier.load(),
        (classifier) => {
          this.controller.setClassifier(classifier);
          this.useJoints();
        },
      );
    }
  }

  /** 내려받아서 쓴다. 받는 사이에 다른 것을 시켰으면 버린다 */
  private async load<T extends PoseClassifier>(
    target: string,
    note: string,
    download: () => Promise<T>,
    use: (classifier: T) => void,
  ): Promise<void> {
    const task = ++this.modelTask;
    this.target = target;
    this.model = { state: 'busy', note };
    this.refresh();
    try {
      const classifier = await download();
      if (task !== this.modelTask) {
        classifier.dispose();
        return;
      }
      use(classifier);
    } catch (e) {
      if (task !== this.modelTask) return;
      this.model = {
        state: 'bad',
        note: e instanceof Error ? e.message : String(e),
        retry: e instanceof ConnectionError,
      };
      this.refresh();
    }
    this.maybeAutoStart();
  }

  private useJoints(): void {
    this.loaded = this.target = CAMERA_ONLY;
    const next =
      this.config.modelUrl === '' ? '모델을 만들었으면 링크를 붙여 넣으세요' : '모델을 다시 쓰려면 불러오기를 누르세요';
    this.model = { state: 'ok', note: `모델 없이 카메라만으로 알아보고 있어요. ${next}` };
    this.resetChecks();
    this.refresh();
  }

  private useModel(classifier: TeachableClassifier, url: string): void {
    this.loaded = url;
    this.classNames = classifier.classNames;
    this.picks = matchLabels(this.classNames, this.config.labels);
    // 어느 클래스가 무슨 동작인지 모르는 채로 게임을 이어 갈 수는 없다
    if (completeLabels(this.picks) === null) this.stopRunning();
    this.controller.setClassifier(classifier);
    this.config.modelUrl = url;
    this.config.cameraOnly = false;
    // 불러오는 사이에 창을 닫았다 다시 열었으면 칸에는 옛 링크가 적혀 있다
    this.field('model').value = url;
    this.applyPicks();
  }

  private applyPicks(): void {
    // 지난번에 고른 것으로 다 채워졌어도 칸은 보여 준다. 잘못 골랐으면 고칠 수 있어야 한다
    this.needPicks = completeLabels(matchLabels(this.classNames)) === null;
    const labels = completeLabels(this.picks);
    if (labels === null) {
      const missing = STAGES.filter((s) => this.picks[s] === null).map((s) => `'${STAGE_TEXT[s].name}'`);
      this.model = {
        state: 'bad',
        note: `${missing.join(' · ')} 클래스를 못 찾았어요. 이름을 다르게 지었으면 아래에서 고르고, 안 만들었으면 더해서 다시 학습해 주세요`,
      };
    } else if (new Set(Object.values(labels)).size < STAGES.length) {
      this.model = { state: 'bad', note: '같은 클래스를 두 번 골랐어요. 동작마다 다른 것을 골라 주세요' };
    } else {
      this.config.labels = labels;
      this.controller.setLabels(labels);
      this.model =
        this.classNames.length > STAGES.length
          ? { state: 'ok', note: `모델을 불러왔어요 (${this.classNames.join(' · ')})` }
          : {
              state: 'warn',
              note: "모델은 불러왔는데 '기타' 클래스가 없어요. 가만히 서 있어도 던진 것으로 볼 수 있으니, 넣어서 다시 학습하는 게 좋아요",
            };
    }
    saveMotionConfig(this.config);
    this.resetChecks();
    this.refresh();
  }

  // ---- 해 보기 ----

  private resetChecks(): void {
    this.checked.clear();
    for (const s of STAGES) this.holds[s].reset();
  }

  private onInfo({ trouble, reading }: MonitorInfo): void {
    const lost = trouble === 'camera';
    if (lost !== this.cameraLost) {
      this.cameraLost = lost;
      this.refresh();
    }
    const { tuning } = this.controller.machine;
    this.view.update(this.config.homeX ?? 0.5, tuning.zoneDeadzone, reading?.bodyX ?? null);
    if (reading === null || !isUsable(this.model)) {
      this.setText('live-note', trouble === 'engine' ? '인식이 멈췄어요. 새로고침(F5)해 주세요' : '');
      return;
    }

    const labels = this.config.labels;
    for (const stage of STAGES) {
      const hold = this.holds[stage];
      // 게임이 알아보는 것과 똑같이 본다
      const now = reading.bodyX !== null && reading.seen[stage];
      hold.update(now, reading.t);
      if (hold.passed(stage === 'ready' ? tuning.readyHoldMs : tuning.stageHoldMs)) {
        hold.reset();
        this.onStageSeen(stage, reading);
      }
      const li = this.element.querySelector<HTMLElement>(`[data-check="${stage}"]`)!;
      // 모델이 없으면 확률도 없다. 알아봤는지만 보여 준다
      const seen = this.target === CAMERA_ONLY ? Number(now) : 0;
      const p = reading.classes.find((c) => sameLabel(c.className, labels[stage]))?.probability ?? seen;
      li.querySelector<HTMLElement>('.motion-check-bar')!.style.width = `${Math.round(p * 100)}%`;
      li.classList.toggle('is-now', now);
    }
    this.setText(
      'live-note',
      reading.t < this.homeSavedUntil ? '지금 선 곳을 던지는 자리로 기억했어요' : liveNote(reading),
    );
  }

  private onStageSeen(stage: MotionStage, reading: LiveReading): void {
    // 준비 자세는 늘 던지는 자리에서 한다 — 그 위치를 가운데로 기억한다
    if (stage === 'ready' && isHomeXValid(reading.bodyX)) {
      this.config.homeX = reading.bodyX;
      saveMotionConfig(this.config);
      this.homeSavedUntil = reading.t + 2500;
    }
    if (this.checked.has(stage)) return;
    this.checked.add(stage);
    this.refresh();
  }

  // ---- 화면 ----

  private refresh(): void {
    const { camera, model, cameraLost } = this;
    const running = this.controller.isRunning;
    const cameraReady = isUsable(camera) && !cameraLost;
    const ready = cameraReady && isUsable(model);
    const busy = model.state === 'busy';
    /** 모델을 쓰고 있거나 받고 있는가. 아니면 카메라만으로 시작할 수 있다 */
    const withModel = this.target !== CAMERA_ONLY && (busy || isUsable(model));

    const select = this.field('camera');
    const selected = isUsable(camera) ? this.opened?.deviceId : '';
    const placeholder = isUsable(camera) ? '' : '<option value="">카메라를 켜면 여기서 고를 수 있어요</option>';
    select.innerHTML =
      placeholder +
      this.cameras
        .filter((c) => c.deviceId !== '')
        .map((c) => `<option value="${esc(c.deviceId)}">${esc(c.label)}</option>`)
        .join('');
    select.value = selected ?? '';
    select.disabled = camera.state === 'busy';
    this.act('open-camera').hidden = camera.state !== 'bad';
    this.view.element.classList.toggle('is-off', !cameraReady);
    this.setNote('camera-note', this.cameraNote());

    (this.act('load') as HTMLButtonElement).disabled = busy && withModel;
    this.act('how-to').hidden = this.config.modelUrl !== '' || withModel;
    this.setNote('model-note', model);
    this.part('picks').hidden = !this.needPicks || busy;
    if (this.needPicks) {
      for (const stage of STAGES) {
        const el = this.element.querySelector<HTMLSelectElement>(`[data-pick="${stage}"]`)!;
        el.innerHTML =
          '<option value="">골라 주세요</option>' +
          this.classNames.map((n) => `<option value="${esc(n)}">${esc(n)}</option>`).join('');
        el.value = this.picks[stage] ?? '';
      }
    }

    for (const stage of STAGES) {
      this.element.querySelector(`[data-check="${stage}"]`)!.classList.toggle('is-done', this.checked.has(stage));
    }

    // 단추를 둘로 나눈다. 하나의 글만 바꾸면, 링크를 고치고 바로 누를 때 누르는 사이에
    // 뜻이 바뀌어 원하지 않은 쪽으로 시작한다
    const resume = running && isUsable(model) ? '▶ 이어서 하기' : null;
    const startBtn = this.act('start') as HTMLButtonElement;
    startBtn.hidden = !withModel;
    startBtn.disabled = !ready;
    startBtn.textContent = resume ?? '▶ 동작 인식 시작';
    const cameraOnlyBtn = this.act('camera-only') as HTMLButtonElement;
    cameraOnlyBtn.hidden = withModel;
    cameraOnlyBtn.disabled = !cameraReady || (busy && this.autoStarting);
    cameraOnlyBtn.textContent = resume ?? '▶ 카메라만으로 시작';
    this.act('drop-model').hidden = !withModel || busy;
    this.act('stop').hidden = !running;
    this.act('sim').hidden = running || withModel;
    this.setText('hint', this.hint(ready, cameraReady));
  }

  private cameraNote(): Item {
    if (!isUsable(this.camera)) return this.camera;
    if (this.cameraLost) return { state: 'bad', note: '카메라가 끊겼어요. 선을 다시 꽂으면 저절로 이어져요' };
    // 노트북에 웹캠을 꽂아 쓰면 브라우저가 노트북 카메라부터 켠다
    if (this.camera.state === 'ok' && this.cameras.length > 1) {
      return {
        state: 'ok',
        note: `카메라가 켜졌어요. ${this.cameras.length}대가 있으니, 던지는 자리가 안 비치면 위 칸에서 다른 것을 고르세요`,
      };
    }
    return this.camera;
  }

  private hint(ready: boolean, cameraReady: boolean): string {
    if (this.autoStarting && this.model.retry === true) return '인터넷이 연결되면 저절로 시작해요';
    if (this.autoStarting && this.camera.state !== 'warn' && this.model.state !== 'bad') {
      return cameraReady || this.camera.state === 'busy'
        ? '준비하고 있어요. 다 되면 저절로 시작해요'
        : '카메라가 켜지면 저절로 시작해요';
    }
    if (ready) {
      return this.checked.size === STAGES.length
        ? '세 동작을 모두 알아봤어요! 이제 시작하면 돼요'
        : '시작할 수 있어요. 3번을 먼저 해 보면 더 확실해요';
    }
    if (!cameraReady) return this.camera.state === 'busy' ? '카메라를 켜고 있어요' : '1번 카메라를 먼저 켜 주세요';
    const cameraOnly = this.target === CAMERA_ONLY;
    if (this.model.state === 'busy') {
      return cameraOnly ? '준비하고 있어요. 지금 시작을 눌러 두어도 돼요' : '모델을 불러오고 있어요';
    }
    if (this.needPicks) return '2번에서 동작마다 맞는 클래스를 골라 주세요';
    return cameraOnly
      ? '인터넷을 확인해 주세요. 시작을 눌러 두면 연결되는 대로 시작해요'
      : '2번의 빨간 글을 보고 링크를 고치거나, 카메라만으로 시작하세요';
  }

  private setNote(name: string, item: Item): void {
    const el = this.part(name);
    el.dataset['state'] = item.state;
    this.setText(name, item.note);
  }

  private setText(name: string, text: string): void {
    const el = this.part(name);
    if (el.textContent !== text) el.textContent = text;
  }

  private part(name: string): HTMLElement {
    return this.element.querySelector<HTMLElement>(`[data-part="${name}"]`)!;
  }

  private act(name: string): HTMLElement {
    return this.element.querySelector<HTMLElement>(`[data-act="${name}"]`)!;
  }

  private field(name: string): HTMLInputElement | HTMLSelectElement {
    return this.element.querySelector<HTMLInputElement | HTMLSelectElement>(`[data-field="${name}"]`)!;
  }

  private handleChange(e: Event): void {
    const el = e.target as HTMLInputElement | HTMLSelectElement;
    const pick = el.dataset['pick'] as MotionStage | undefined;
    if (pick !== undefined) {
      this.autoStarting = false;
      this.picks[pick] = el.value === '' ? null : el.value;
      this.applyPicks();
      return;
    }
    switch (el.dataset['field']) {
      case 'camera': {
        const chosen = this.cameras.find((c) => c.deviceId === el.value);
        this.autoStarting = false;
        if (chosen !== undefined) void this.openCamera(chosen);
        break;
      }
      case 'model':
        this.onLinkEdited();
        break;
      case 'sensitivity':
        this.config.sensitivity = el.value as Sensitivity;
        saveMotionConfig(this.config);
        this.controller.applyConfig(this.config);
        this.resetChecks();
        this.refresh();
        break;
    }
  }

  private handleClick(e: Event): void {
    if (handleModalNav(e, this)) return;
    const el = (e.target as HTMLElement).closest<HTMLElement>('[data-act]');
    switch (el?.dataset['act']) {
      case 'open-camera':
        void this.openCamera();
        break;
      case 'load':
        this.autoStarting = false;
        this.requestModel();
        break;
      case 'how-to': {
        const help = this.part('model-help') as HTMLDetailsElement;
        help.open = true;
        help.scrollIntoView({ behavior: 'smooth', block: 'start' });
        break;
      }
      case 'start':
        this.acceptCamera();
        this.start();
        break;
      case 'camera-only':
        this.acceptCamera();
        this.autoStarting = true;
        this.chooseCameraOnly();
        break;
      case 'drop-model':
        this.autoStarting = false;
        this.chooseCameraOnly();
        break;
      case 'sim':
        this.modelTask++;
        this.model = IDLE;
        this.loaded = this.target = '';
        this.controller.closeCamera();
        this.controller.setClassifier(new SimClassifier(() => this.controller.machine.hand));
        this.controller.setLabels(DEFAULT_LABELS);
        this.start();
        // 시뮬레이터는 늘 화면 한가운데에 서 있다
        this.controller.machine.homeX = 0.5;
        break;
      case 'stop':
        this.stopRunning();
        this.refresh();
        break;
    }
  }
}

function isUsable(item: Item): boolean {
  return item.state === 'ok' || item.state === 'warn';
}

/** 카메라 앞에 선 선생님이 고칠 수 있는 것부터 말한다 */
function liveNote(r: LiveReading): string {
  if (r.bodyX === null) return '사람이 안 보여요. 온몸이 네모 안에 들어오게 서 주세요';
  if (!isHomeXValid(r.bodyX)) return '화면 가장자리에 서 있어요. 던지는 자리가 네모 가운데쯤 오게 카메라를 돌려 주세요';
  if (r.fps > 0 && r.fps < SLOW_FPS) {
    return `인식이 느려요 (초당 ${r.fps.toFixed(0)}번). 다른 프로그램과 탭을 닫으면 빨라져요`;
  }
  const top = topClass(r.classes);
  return ['잘 보여요', top && `모델 ${top.className} ${Math.round(top.probability * 100)}%`, r.fps > 0 && `초당 ${r.fps.toFixed(0)}번`]
    .filter(Boolean)
    .join(' · ');
}
