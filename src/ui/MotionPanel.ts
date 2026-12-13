/**
 * 동작 인식(카메라)으로 공 굴리기 — 켜고 끄는 패널과 인식 루프.
 *
 * 클릭·터치(드래그)와 키보드는 그대로 두고, 그 옆에 "카메라로도" 할 수 있는
 * 길을 하나 더 낸다. 카메라를 켜지 않으면 아무것도 내려받지 않고 아무것도
 * 바뀌지 않는다.
 *
 * 두 가지 방식
 *  - 자동 인식: 미리 학습된 자세 인식 모델(MediaPipe). 켜기만 하면 된다.
 *    팔 휘두르기 = 던지기, 휘두르는 빠르기 = 힘, 놓는 손 위치 = 방향,
 *    몸 기울이기 = 회전, 옆으로 걷기 = 서는 위치 (`motion/PoseGesture.ts`).
 *  - 티처블 머신: 직접 만든 포즈 모델의 링크를 붙여 넣는다. 클래스 이름으로
 *    명령을 고른다 (`motion/TmCommands.ts`).
 *
 * 게임에는 Game의 동작 인식 전용 메서드로만 손댄다(`canTakeMotion` 등). 그래서
 * 드래그와 똑같은 문(굴러가는 중·내 차례 아님·드래그 중이면 닫힘)을 지난다.
 */

import { MOTION } from '../config';
import type { Game } from '../core/Game';
import {
  loadPoseDetector,
  loadTeachableModel,
  openCamera,
  stopCamera,
  type PoseDetector,
  type TeachableModel,
} from '../motion/loaders';
import {
  gestureToThrow,
  PoseGesture,
  standDeltaToWorld,
  type GestureOutput,
  type PoseFrame,
} from '../motion/PoseGesture';
import {
  applyTmCommand,
  describeClasses,
  initialTmAim,
  normalizeTmUrl,
  TM_COMMAND_LABELS,
  TmCommandGate,
  tmAimToThrow,
  type TmAim,
  type TmPrediction,
} from '../motion/TmCommands';
import { settings } from '../settings';
import { escapeHtml } from '../util/html';

export type MotionMode = 'pose' | 'teachable';

type Prefs = { mode: MotionMode; tmUrl: string; followStand: boolean };

const PREFS_KEY = 'bowling3d.motion.v1';
const DEFAULT_PREFS: Prefs = { mode: 'pose', tmUrl: '', followStand: true };

/** 티처블 머신은 PoseNet + 분류를 매번 돌려 무겁다 — 초당 이만큼만 */
const TM_INTERVAL_MS = 100;
/** 잠깐 띄우는 안내(던졌어요! 등)를 보여 주는 시간 */
const FLASH_MS = 2200;

function readPrefs(): Prefs {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (raw === null) return { ...DEFAULT_PREFS };
    const o = JSON.parse(raw) as Record<string, unknown>;
    return {
      mode: o['mode'] === 'teachable' ? 'teachable' : 'pose',
      tmUrl: typeof o['tmUrl'] === 'string' ? o['tmUrl'] : '',
      followStand: o['followStand'] !== false,
    };
  } catch {
    return { ...DEFAULT_PREFS };
  }
}

function writePrefs(p: Prefs): void {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(p));
  } catch {
    /* 저장 못 해도 지금 화면은 그대로 동작한다 */
  }
}

/** 튜토리얼·설정 같은 전체 화면 창이 떠 있으면 그 뒤의 레인을 조종하면 안 된다 */
function overlayOpen(): boolean {
  return Array.from(document.querySelectorAll('#ui .overlay')).some((el) => el.getClientRects().length > 0);
}

const pct = (v: number): string => `${Math.round(Math.abs(v) * 100)}%`;
const sideWord = (v: number, left: string, right: string): string =>
  Math.abs(v) < 0.005 ? '가운데' : `${v < 0 ? left : right} ${pct(v)}`;

export class MotionPanel {
  readonly element: HTMLElement;

  private readonly chip: HTMLButtonElement;
  private readonly panel: HTMLElement;
  private readonly video: HTMLVideoElement;
  private readonly overlay: HTMLCanvasElement;
  private readonly statusEl: HTMLElement;
  private readonly readoutEl: HTMLElement;
  private readonly startBtn: HTMLButtonElement;
  private readonly tmBox: HTMLElement;
  private readonly tmInput: HTMLInputElement;
  private readonly tmClassesEl: HTMLElement;
  private readonly followBox: HTMLInputElement;

  private prefs = readPrefs();
  private expanded = false;
  private state: 'off' | 'starting' | 'on' = 'off';
  /** 켜는 도중에 끄면 늦게 끝난 불러오기를 버리려고 쓴다 */
  private session = 0;

  private stream: MediaStream | null = null;
  private detector: PoseDetector | null = null;
  private tmModel: TeachableModel | null = null;

  private readonly gesture = new PoseGesture();
  private readonly gate = new TmCommandGate();
  private tmAim: TmAim = initialTmAim();

  private raf = 0;
  private lastVideoTime = -1;
  private tmBusy = false;
  private lastTmAt = 0;
  private lastStatusKey = '';

  private flashText: string | null = null;
  private flashUntil = 0;
  private lastThrowText = '';

  constructor(
    private readonly game: Game,
    /** 켜짐/꺼짐이 바뀌면 (HUD 안내문을 다시 쓰라고) */
    private readonly onChange: () => void,
  ) {
    this.element = document.createElement('div');
    this.element.className = 'motion';
    this.element.innerHTML = `
      <button type="button" class="text-btn motion-chip" data-act="toggle" aria-expanded="false">
        <span aria-hidden="true">📷</span><span class="btn-label"> 동작 인식</span>
      </button>
      <section class="motion-panel" hidden aria-label="동작 인식으로 공 굴리기">
        <div class="motion-head">
          <b>📷 몸으로 공 굴리기</b>
          <button type="button" class="text-btn motion-close" data-act="collapse" aria-label="작게 접기">접기</button>
        </div>
        <div class="motion-video">
          <video muted playsinline></video>
          <canvas aria-hidden="true"></canvas>
          <div class="motion-video-empty">카메라가 꺼져 있어요</div>
        </div>
        <div class="motion-status" aria-live="polite"></div>
        <div class="motion-readout"></div>
        <div class="motion-settings">
          <div class="motion-modes" role="radiogroup" aria-label="인식 방식">
            <label><input type="radio" name="motion-mode" value="pose" /> 자동 인식 (바로 쓰기)</label>
            <label><input type="radio" name="motion-mode" value="teachable" /> 내가 만든 티처블 머신 모델</label>
          </div>
          <div class="motion-tm">
            <input type="url" class="motion-tm-url" inputmode="url" autocomplete="off" spellcheck="false"
              placeholder="https://teachablemachine.withgoogle.com/models/…/" aria-label="티처블 머신 모델 링크" />
            <div class="motion-tm-classes"></div>
            <details class="motion-help">
              <summary>클래스 이름은 이렇게 지어요</summary>
              <p>티처블 머신 <b>포즈 프로젝트</b>로 만들고, 클래스 이름에 아래 낱말을 넣어요.
              모델을 <b>업로드(클라우드)</b>한 뒤 나오는 링크를 붙여 넣어요.</p>
              <ul>
                <li><b>던지기</b> — 지금 맞춘 대로 공을 굴려요</li>
                <li><b>세게</b> / <b>약하게</b> — 힘을 한 단계씩</li>
                <li><b>왼쪽 조준</b> / <b>오른쪽 조준</b> — 방향을 한 단계씩</li>
                <li><b>왼쪽 회전</b> / <b>오른쪽 회전</b> — 휘는 정도를 한 단계씩</li>
                <li><b>왼쪽</b> / <b>오른쪽</b> (또는 왼쪽 이동) — 서는 위치를 한 칸씩</li>
                <li><b>가만히</b> 같은 다른 이름 — 아무것도 안 해요 (꼭 하나 만들어 두세요)</li>
              </ul>
              <p>같은 자세를 0.5초 유지하면 한 번 실행되고, 계속 유지하면 반복돼요. 던지기는 한 번만 돼요.</p>
            </details>
          </div>
          <div class="motion-pose-help">
            <label class="motion-follow"><input type="checkbox" class="motion-follow-box" /> 옆으로 걸으면 서는 위치도 옮기기</label>
            <details class="motion-help">
              <summary>어떻게 하나요?</summary>
              <ul>
                <li>카메라에 <b>어깨와 두 팔</b>이 보이게 서요.</li>
                <li><b>팔을 아래로 내리고</b> 잠깐 기다리면 "준비!"가 떠요.</li>
                <li>그 팔을 <b>어깨 높이까지 휘둘러 올리면</b> 공이 굴러가요. 빠를수록 세게!</li>
                <li>놓을 때 손이 어깨보다 <b>오른쪽</b>이면 오른쪽으로, <b>왼쪽</b>이면 왼쪽으로 가요.</li>
                <li>휘두르기 전에 <b>몸을 옆으로 기울이면</b> 그쪽으로 휘어요.</li>
              </ul>
              <p>영상은 이 컴퓨터 안에서만 처리돼요. 어디로도 보내지 않아요.</p>
            </details>
          </div>
        </div>
        <button type="button" class="motion-start" data-act="start">카메라 켜기</button>
      </section>
    `;

    this.chip = this.must<HTMLButtonElement>('.motion-chip');
    this.panel = this.must('.motion-panel');
    this.video = this.must<HTMLVideoElement>('video');
    this.overlay = this.must<HTMLCanvasElement>('canvas');
    this.statusEl = this.must('.motion-status');
    this.readoutEl = this.must('.motion-readout');
    this.startBtn = this.must<HTMLButtonElement>('.motion-start');
    this.tmBox = this.must('.motion-tm');
    this.tmInput = this.must<HTMLInputElement>('.motion-tm-url');
    this.tmClassesEl = this.must('.motion-tm-classes');
    this.followBox = this.must<HTMLInputElement>('.motion-follow-box');

    this.tmInput.value = this.prefs.tmUrl;
    this.followBox.checked = this.prefs.followStand;
    for (const radio of this.element.querySelectorAll<HTMLInputElement>('input[name="motion-mode"]')) {
      radio.checked = radio.value === this.prefs.mode;
    }

    this.element.addEventListener('click', (e) => {
      const act = (e.target as HTMLElement).closest<HTMLElement>('[data-act]')?.dataset['act'];
      if (act === 'toggle') this.setExpanded(!this.expanded);
      else if (act === 'collapse') this.setExpanded(false);
      else if (act === 'start') void this.toggleCamera();
    });
    this.element.addEventListener('change', (e) => {
      const target = e.target as HTMLInputElement;
      if (target.name === 'motion-mode') {
        this.updatePrefs({ mode: target.value === 'teachable' ? 'teachable' : 'pose' });
        // 켜져 있으면 새 방식으로 다시 켠다
        if (this.state !== 'off') {
          this.stop();
          void this.start();
        }
      } else if (target === this.followBox) {
        this.updatePrefs({ followStand: this.followBox.checked });
      } else if (target === this.tmInput) {
        this.updatePrefs({ tmUrl: this.tmInput.value.trim() });
      }
    });
    // 링크를 붙여 넣고 바로 Enter — 키보드 입력이 게임 단축키(A/D/R)로 새지 않게 막는다
    this.tmInput.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') {
        this.updatePrefs({ tmUrl: this.tmInput.value.trim() });
        if (this.state !== 'off') this.stop();
        void this.start();
      }
    });

    this.render();
  }

  private must<T extends HTMLElement = HTMLElement>(selector: string): T {
    const el = this.element.querySelector<T>(selector);
    if (el === null) throw new Error(`동작 인식 요소를 찾을 수 없습니다: ${selector}`);
    return el;
  }

  /** 카메라가 켜져서 인식하고 있는가 */
  get isOn(): boolean {
    return this.state === 'on';
  }

  /** HUD 아래 안내문 — 켜져 있을 때만 (꺼져 있으면 null, 원래 문구를 쓴다) */
  get hint(): string | null {
    if (this.state !== 'on') return null;
    return this.prefs.mode === 'teachable'
      ? '동작으로 맞추고 "던지기" 자세를 하면 굴러가요 (드래그도 돼요)'
      : '팔을 내렸다가 어깨까지 휘두르면 굴러가요 (드래그도 돼요)';
  }

  private updatePrefs(patch: Partial<Prefs>): void {
    this.prefs = { ...this.prefs, ...patch };
    writePrefs(this.prefs);
    this.render();
  }

  private setExpanded(expanded: boolean): void {
    this.expanded = expanded;
    this.render();
  }

  private async toggleCamera(): Promise<void> {
    if (this.state === 'off') await this.start();
    else this.stop();
  }

  // -------------------------------------------------------------------------
  // 켜기 / 끄기
  // -------------------------------------------------------------------------

  private async start(): Promise<void> {
    const session = ++this.session;
    const mode = this.prefs.mode;

    let tmUrl: string | null = null;
    if (mode === 'teachable') {
      tmUrl = normalizeTmUrl(this.tmInput.value);
      if (tmUrl === null) {
        this.expanded = true;
        this.setStatus(
          '티처블 머신 모델 링크를 붙여 넣어 주세요. https://teachablemachine.withgoogle.com/models/… 모양이에요.',
          'warn',
        );
        this.render();
        this.tmInput.focus();
        return;
      }
      this.tmInput.value = tmUrl;
      this.updatePrefs({ tmUrl });
    }

    this.state = 'starting';
    this.expanded = true;
    this.setStatus('카메라를 켜는 중… 허용을 묻는 창이 뜨면 "허용"을 눌러 주세요.');
    this.render();

    try {
      const stream = await openCamera(this.video);
      if (session !== this.session) {
        stopCamera(stream, this.video);
        return;
      }
      this.stream = stream;

      this.setStatus('동작 인식 프로그램을 불러오는 중… 처음 한 번은 조금 걸려요.');
      if (mode === 'pose') {
        const detector = await loadPoseDetector();
        if (session !== this.session) {
          detector.close();
          return;
        }
        this.detector = detector;
      } else if (tmUrl !== null) {
        const model = await loadTeachableModel(tmUrl);
        if (session !== this.session) {
          model.dispose();
          return;
        }
        this.tmModel = model;
        this.renderTmClasses(model.labels);
      }
    } catch (error) {
      if (session !== this.session) return;
      const message =
        error instanceof Error && this.stream === null
          ? error.message // openCamera가 이미 읽기 좋은 문장으로 만들어 둔다
          : mode === 'teachable'
            ? '티처블 머신 모델을 불러오지 못했어요. 링크가 맞는지, 모델을 "업로드"했는지, 포즈 프로젝트인지 확인해 주세요.'
            : '동작 인식 프로그램을 불러오지 못했어요. 인터넷 연결을 확인해 주세요.';
      console.error('[동작 인식]', error);
      this.stop();
      this.setStatus(`${message} 클릭·터치로는 그대로 할 수 있어요.`, 'warn');
      return;
    }

    this.state = 'on';
    this.gesture.reset();
    this.gate.reset();
    this.tmAim = initialTmAim();
    this.lastVideoTime = -1;
    this.lastStatusKey = '';
    this.raf = requestAnimationFrame(this.loop);
    this.render();
    this.onChange();
  }

  stop(): void {
    this.session++;
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    stopCamera(this.stream, this.video);
    this.stream = null;
    this.detector?.close();
    this.detector = null;
    this.tmModel?.dispose();
    this.tmModel = null;
    this.tmBusy = false;
    this.gesture.reset();
    this.gate.reset();
    this.game.showMotionPreview(null);
    this.clearOverlay();
    const wasOn = this.state !== 'off';
    this.state = 'off';
    this.readoutEl.textContent = '';
    this.setStatus('');
    this.render();
    if (wasOn) this.onChange();
  }

  // -------------------------------------------------------------------------
  // 인식 루프
  // -------------------------------------------------------------------------

  private readonly loop = (now: number): void => {
    this.raf = requestAnimationFrame(this.loop);
    const video = this.video;
    if (document.hidden || video.readyState < 2) return;

    if (this.detector !== null) {
      // 같은 프레임을 두 번 넣지 않는다 (화면 주사율 > 카메라 프레임 수)
      if (video.currentTime === this.lastVideoTime) return;
      this.lastVideoTime = video.currentTime;
      let frame: PoseFrame | null = null;
      try {
        frame = this.detector.detect(video, now);
      } catch (error) {
        console.error('[동작 인식]', error);
        return;
      }
      this.handlePose(this.gesture.update(frame), frame);
    } else if (this.tmModel !== null && !this.tmBusy && now - this.lastTmAt >= TM_INTERVAL_MS) {
      const model = this.tmModel;
      const session = this.session;
      this.tmBusy = true;
      this.lastTmAt = now;
      model
        .classify(video)
        .then((predictions) => {
          if (session === this.session) this.handleTeachable(predictions, performance.now());
        })
        .catch((error: unknown) => console.error('[동작 인식]', error))
        .finally(() => {
          if (session === this.session) this.tmBusy = false;
        });
    }
  };

  private accepts(): boolean {
    return this.game.canTakeMotion && !overlayOpen();
  }

  private handlePose(out: GestureOutput, frame: PoseFrame | null): void {
    const accepts = this.accepts();
    const difficulty = settings.value.difficulty;

    if (out.standDelta !== 0 && this.prefs.followStand && accepts) {
      this.game.setMotionStand(this.game.input.startX + standDeltaToWorld(out.standDelta));
    }

    if (out.throw !== null) {
      const values = gestureToThrow(out.throw, difficulty);
      if (accepts && this.game.throwFromMotion(values)) {
        this.lastThrowText = `방금: 힘 ${pct(values.power)} · 방향 ${sideWord(out.throw.aim, '왼쪽', '오른쪽')} · 회전 ${
          Math.abs(out.throw.lean) < 0.005 ? '없음' : sideWord(out.throw.lean, '왼쪽', '오른쪽')
        }`;
        this.flash('🎳 던졌어요!');
      } else {
        this.flash('아직 던질 수 없어요. 공이 준비되면 다시 휘둘러요.');
      }
    } else if (out.tooSlow) {
      this.flash('조금 더 빠르게 휘둘러야 공이 굴러가요.');
    }

    // 준비 중에는 몸 기울기(회전)를 레인 위 조준선으로 미리 보여 준다.
    // 5% 단위로 끊어야 매 프레임 화면을 다시 그리지 않는다.
    const ready = out.status === 'ready' || out.status === 'swinging';
    if (accepts && ready) {
      const lean = Math.round(out.lean * 20) / 20;
      this.game.showMotionPreview({ ...gestureToThrow({ power: 0.6, aim: 0, lean }, difficulty), active: false });
    } else {
      this.game.showMotionPreview(null);
    }

    this.drawPose(frame, out);

    const statusText: Record<GestureOutput['status'], string> = {
      noPerson: '카메라 앞에 서 주세요. 어깨와 두 팔이 보여야 해요.',
      tooFar: '조금 더 가까이 와 주세요.',
      armUp: '팔을 아래로 내리고 잠깐 기다려요.',
      ready: '준비! 팔을 어깨 높이까지 빠르게 휘둘러요.',
      swinging: '휘두르는 중…',
    };
    const base = accepts
      ? statusText[out.status]
      : overlayOpen()
        ? '창을 닫으면 다시 인식해요.'
        : '공이 준비될 때까지 기다려요.';
    const lean = Math.abs(out.lean) < 0.05 ? '똑바로' : sideWord(out.lean, '왼쪽으로', '오른쪽으로');
    this.updateStatus(base, `몸 기울기(회전): ${lean}${this.lastThrowText ? `\n${this.lastThrowText}` : ''}`);
  }

  private handleTeachable(predictions: TmPrediction[], now: number): void {
    let top: TmPrediction | null = null;
    for (const p of predictions) if (top === null || p.probability > top.probability) top = p;

    const accepts = this.accepts();
    const command = this.gate.update(predictions, now);
    const difficulty = settings.value.difficulty;

    if (command !== null) {
      if (!accepts) {
        this.flash('공이 준비되면 다시 해요.');
      } else if (command === 'standLeft' || command === 'standRight') {
        this.game.nudge(command === 'standLeft' ? 'left' : 'right');
        this.flash(TM_COMMAND_LABELS[command]);
      } else if (command === 'throw') {
        if (this.game.throwFromMotion(tmAimToThrow(this.tmAim, difficulty))) this.flash('🎳 던졌어요!');
      } else {
        this.tmAim = applyTmCommand(this.tmAim, command);
        this.flash(TM_COMMAND_LABELS[command]);
      }
    }

    if (accepts) {
      this.game.showMotionPreview({ ...tmAimToThrow(this.tmAim, difficulty), active: true });
    } else {
      this.game.showMotionPreview(null);
    }

    const steps = MOTION.tmSteps;
    const recognized =
      top === null || top.probability < MOTION.tmMinProbability
        ? '잘 모르겠어요'
        : `${top.className} (${pct(top.probability)})`;
    const base = accepts
      ? '자세를 0.5초 유지하면 실행돼요.'
      : overlayOpen()
        ? '창을 닫으면 다시 인식해요.'
        : '공이 준비될 때까지 기다려요.';
    this.updateStatus(
      base,
      `지금 자세: ${recognized}\n힘 ${pct(this.tmAim.power)} · 방향 ${sideWord(this.tmAim.aimStep / steps, '왼쪽', '오른쪽')} · 회전 ${sideWord(
        this.tmAim.spinStep / steps,
        '왼쪽',
        '오른쪽',
      )}`,
    );
  }

  // -------------------------------------------------------------------------
  // 그리기
  // -------------------------------------------------------------------------

  private flash(text: string): void {
    this.flashText = text;
    this.flashUntil = performance.now() + FLASH_MS;
    this.lastStatusKey = '';
  }

  private updateStatus(base: string, readout: string): void {
    const flashing = this.flashText !== null && performance.now() < this.flashUntil;
    const status = flashing ? this.flashText! : base;
    const key = `${status}|${readout}`;
    // 매 프레임 DOM을 다시 쓰면 화면 읽기 프로그램이 같은 말을 계속 읽는다
    if (key === this.lastStatusKey) return;
    this.lastStatusKey = key;
    this.setStatus(status, flashing ? 'good' : undefined);
    this.readoutEl.textContent = readout;
  }

  private setStatus(text: string, tone?: 'warn' | 'good'): void {
    this.statusEl.textContent = text;
    this.statusEl.classList.toggle('is-warn', tone === 'warn');
    this.statusEl.classList.toggle('is-good', tone === 'good');
  }

  private clearOverlay(): void {
    const ctx = this.overlay.getContext('2d');
    ctx?.clearRect(0, 0, this.overlay.width, this.overlay.height);
  }

  /** 어깨·손목 점과 "여기까지 올리면 던져져요" 선을 영상 위에 그린다 */
  private drawPose(frame: PoseFrame | null, out: GestureOutput): void {
    const canvas = this.overlay;
    const w = this.video.videoWidth;
    const h = this.video.videoHeight;
    if (w === 0 || h === 0) return;
    if (canvas.width !== w) canvas.width = w;
    if (canvas.height !== h) canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (ctx === null) return;
    ctx.clearRect(0, 0, w, h);
    if (frame === null || out.guide === null) return;

    const line = (y: number, color: string): void => {
      ctx.strokeStyle = color;
      ctx.lineWidth = Math.max(2, w / 160);
      ctx.setLineDash([w / 40, w / 60]);
      ctx.beginPath();
      ctx.moveTo(0, y * h);
      ctx.lineTo(w, y * h);
      ctx.stroke();
      ctx.setLineDash([]);
    };
    // 던지는 선 (어깨 높이) — 준비가 되면 초록으로 바뀐다
    line(out.guide.releaseY, out.status === 'ready' || out.status === 'swinging' ? '#4a9b5e' : '#e0a94c');
    line(out.guide.readyY, 'rgba(244, 237, 224, 0.5)');

    const dot = (x: number, y: number, r: number, color: string): void => {
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(x * w, y * h, r, 0, Math.PI * 2);
      ctx.fill();
    };
    const r = Math.max(5, w / 60);
    ctx.strokeStyle = '#f4ede0';
    ctx.lineWidth = Math.max(2, w / 200);
    ctx.beginPath();
    ctx.moveTo(frame.leftShoulder.x * w, frame.leftShoulder.y * h);
    ctx.lineTo(frame.rightShoulder.x * w, frame.rightShoulder.y * h);
    ctx.stroke();
    dot(frame.leftShoulder.x, frame.leftShoulder.y, r, '#f4ede0');
    dot(frame.rightShoulder.x, frame.rightShoulder.y, r, '#f4ede0');
    for (const wrist of [frame.leftWrist, frame.rightWrist]) {
      if (wrist.visibility >= MOTION.minVisibility) dot(wrist.x, wrist.y, r * 1.3, '#d8342c');
    }
  }

  private renderTmClasses(labels: readonly string[]): void {
    const rows = describeClasses(labels)
      .map(
        ({ label, command }) =>
          `<li><b>${escapeHtml(label)}</b> → ${command === null ? '쉬는 자세 (아무것도 안 해요)' : TM_COMMAND_LABELS[command]}</li>`,
      )
      .join('');
    const usable = describeClasses(labels).some((c) => c.command !== null);
    this.tmClassesEl.innerHTML = `
      <div class="motion-tm-title">불러온 모델의 클래스</div>
      <ul>${rows}</ul>
      ${usable ? '' : '<p class="is-warn">알아들을 수 있는 이름이 없어요. 아래 "클래스 이름은 이렇게 지어요"를 봐 주세요.</p>'}
    `;
  }

  private render(): void {
    const on = this.state !== 'off';
    this.chip.setAttribute('aria-expanded', String(this.expanded));
    this.chip.classList.toggle('is-on', on);
    this.chip.innerHTML = `<span aria-hidden="true">📷</span><span class="btn-label"> ${on ? '동작 인식 켜짐' : '동작 인식'}</span>`;

    // 켜져 있으면 접어도 영상과 안내는 작게 남겨 둔다 — 자기 모습이 보여야 동작을 맞춘다
    this.panel.hidden = !this.expanded && !on;
    this.panel.classList.toggle('is-compact', !this.expanded && on);

    this.startBtn.textContent =
      this.state === 'off' ? '카메라 켜기' : this.state === 'starting' ? '켜는 중… (누르면 취소)' : '카메라 끄기';
    this.startBtn.classList.toggle('is-on', on);

    const teachable = this.prefs.mode === 'teachable';
    this.tmBox.hidden = !teachable;
    this.must('.motion-pose-help').hidden = teachable;
    this.element.classList.toggle('is-running', on);
    if (!teachable || this.tmModel === null) this.tmClassesEl.innerHTML = '';
  }
}
