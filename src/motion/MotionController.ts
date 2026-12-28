/**
 * 동작 인식 ↔ 게임 연결.
 *
 * 카메라 한 대의 장면을 분류기에 넣고, MotionMachine이 내놓는 사건(한 칸 이동,
 * 던지기)을 게임에 전한다. 던질 수 없는 동안(공이 굴러가거나 남의 차례)은
 * 추론을 쉬어 교실 PC의 부담을 던다.
 *
 * 게임과는 '조준 중인가'를 매 장면 확인하는 식으로만 맞물린다. 자유 연습,
 * 같은 기기 대전, 온라인 대전(내 차례일 때만), 레슨 드릴 어디서든 그대로
 * 돌아간다 — 각 모드가 이미 input.enabled로 던져도 되는 순간을 정해 두었다.
 *
 * 설정 창이 열려 있는 동안은 '살펴보기'로 바뀐다. 인식 결과를 창에 보여 주기만
 * 하고 게임은 건드리지 않는다 — 자세를 시험하다 공이 굴러가면 안 된다.
 */

import { LANE } from '../config';
import type { Game } from '../core/Game';
import { TimeoutError, withTimeout } from '../util/timeout';
import { CameraFeed, type CameraChoice, type CameraInfo } from './CameraFeed';
import { bodyCenterX } from './geometry';
import type { MotionLabels } from './labels';
import { MotionMachine, type MotionEvent, type MotionReading, type MotionSnapshot } from './MotionMachine';
import { tuningFor, type MotionConfig, type Sensitivity } from './MotionConfig';
import type { PoseClassifier, PoseEstimate } from './PoseClassifier';
import type { ClassScore, PoseFrame } from './types';

/** 끊긴 카메라를 다시 이어 보는 간격 (ms) */
const RECONNECT_MS = 2000;
/** 추론이 이만큼 거푸 실패하면 그래픽 장치가 멈춘 것이다 (노트북 절전에서 깨어난 뒤 등) */
const MAX_FAILURES = 5;
/**
 * 준비 자세를 기다리는 동안 장면을 보는 간격 (ms). 가만히 선 자세라 1초에 15번이면 된다.
 * 같은 그래픽 칩을 쓰는 배경이 그만큼 부드럽다. 스윙은 빨라서 쉬지 않고 본다 —
 * 늘 15번만 보면 1.6배 빠른 스윙을 카메라만으로 알아보는 비율이 96%에서 85%로 떨어진다.
 */
const WAITING_FRAME_MS = 1000 / 15;
/** 추론 하나가 이만큼 지나도 안 끝나면 한 번으로도 멈춘 것으로 본다 (ms) */
const STUCK_MS = 10_000;

/** 사람이 손봐야 하는 문제. camera = 선이 빠짐, engine = 새로고침이 필요함 */
export type MotionTrouble = 'camera' | 'engine' | null;

export type MotionStatus = MotionSnapshot & {
  running: boolean;
  /** 카메라 대신 키보드로 시험하는 중인가 */
  keyboard: boolean;
  trouble: MotionTrouble;
  /** 지난 투구의 파워 (없으면 null) */
  lastPower: number | null;
};

/** 지금 장면 하나의 인식 결과 */
export type LiveReading = MotionReading & {
  classes: readonly ClassScore[];
  /** 몸 중심 x (0~1). 사람이 안 보이면 null */
  bodyX: number | null;
  /** 초당 인식 횟수 */
  fps: number;
  t: number;
};

/** 설정 창에 보내는 소식. 모델이 아직 없거나 카메라가 끊겼으면 reading은 null */
export type MonitorInfo = { trouble: MotionTrouble; reading: LiveReading | null };

export type MotionListeners = {
  onStatus: (status: MotionStatus) => void;
  /** 시간이 지나 처음으로 돌아갔을 때 */
  onReset: (reason: string) => void;
};

export class MotionController {
  readonly machine = new MotionMachine();
  readonly feed = new CameraFeed();
  private classifier: PoseClassifier | null = null;
  private sensitivity: Sensitivity = 'normal';

  private running = false;
  private looping = false;
  private monitor: ((info: MonitorInfo) => void) | null = null;

  /** 마지막으로 열린 카메라 — 선이 빠졌다 돌아오면 이걸 다시 연다 */
  private camera: CameraInfo | null = null;
  private opening = false;
  private nextReconnectAt = 0;
  private cameraLost = false;
  private failures = 0;

  private lastPower: number | null = null;
  private fps = 0;
  private frames = 0;
  private fpsSince = 0;

  /** @param isCovered 다른 창이 레인을 덮고 있는가. 그동안은 던지지 않는다 */
  constructor(
    private readonly game: Game,
    private readonly listeners: MotionListeners,
    private readonly isCovered: () => boolean,
  ) {}

  get isRunning(): boolean {
    return this.running;
  }

  /** 키보드 시뮬레이터로 돌고 있는가 */
  get isKeyboard(): boolean {
    return this.classifier !== null && !this.classifier.needsCamera;
  }

  applyConfig(config: MotionConfig): void {
    this.sensitivity = config.sensitivity;
    this.tune();
    this.machine.homeX = config.homeX ?? 0.5;
  }

  private tune(): void {
    // 아는 클래스가 없는 부품은 관절만 본다 (JointClassifier)
    this.machine.tuning = tuningFor(this.sensitivity, this.classifier?.classNames.length === 0);
  }

  async openCamera(choice: CameraChoice): Promise<CameraInfo> {
    this.opening = true;
    this.camera = null;
    try {
      this.camera = await this.feed.open(choice);
      this.cameraLost = false;
      return this.camera;
    } finally {
      this.opening = false;
    }
  }

  closeCamera(): void {
    this.camera = null;
    this.feed.close();
  }

  /** 지금 영상을 닫고 이 카메라를 기다린다. 꽂혀 있으면 곧, 아니면 꽂히는 대로 이어진다 */
  waitForCamera(camera: CameraInfo): void {
    this.feed.close();
    this.camera = camera;
    this.nextReconnectAt = 0;
  }

  /** 분류기를 갈아 끼운다. 쓰던 것은 버린다 */
  setClassifier(classifier: PoseClassifier | null): void {
    this.classifier?.dispose();
    this.classifier = classifier;
    this.failures = 0;
    this.tune();
  }

  /** 이 모델에서 준비·백스윙·팔로스루에 해당하는 클래스 이름을 알려 준다 */
  setLabels(labels: MotionLabels): void {
    this.machine.labels = { ...labels };
  }

  /** 살펴보기를 켠다(소식을 받을 함수) 또는 끈다(null) */
  setMonitor(monitor: ((info: MonitorInfo) => void) | null): void {
    this.monitor = monitor;
    this.machine.disarm();
    this.kick();
  }

  start(): void {
    if (this.classifier === null) return;
    this.running = true;
    this.machine.disarm();
    this.kick();
  }

  stop(): void {
    this.running = false;
    this.machine.disarm();
    this.emitStatus();
  }

  /** 도는 고리는 늘 하나다. 켜고 끄기를 빠르게 되풀이해도 추론이 겹치지 않는다 */
  private kick(): void {
    if (this.looping) return;
    this.looping = true;
    void (async () => {
      try {
        while (this.running || this.monitor !== null) await this.tick();
      } finally {
        this.looping = false;
      }
    })();
  }

  private async tick(): Promise<void> {
    // 체험실에서는 경기를 세운 뒤에도 왼손·오른손을 바꿀 수 있다
    const hand = this.game.match.active.handedness;
    if (hand !== this.machine.hand) {
      this.machine.hand = hand;
      // 앞 손으로 하던 동작은 물린다
      if (this.machine.isWatching) this.machine.arm();
    }
    if (this.monitor === null) this.syncWithGame();
    const classifier = this.classifier;
    const watching = this.monitor !== null || this.machine.isWatching;

    // 공이 굴러가는 동안에도 끊긴 카메라는 미리 이어 둔다
    const needsCamera = classifier?.needsCamera ?? true;
    if (needsCamera && !this.feed.isLive) return this.reconnect();
    if (classifier === null || !watching) {
      this.cameraLost = false;
      this.report(null);
      return sleep(100);
    }

    if (needsCamera) {
      const grabbed = this.feed.grab();
      if (grabbed === 'none') return this.reconnect();
      if (grabbed === 'same') return sleep(8);
      this.cameraLost = false;
    }
    const t = performance.now();

    let est: PoseEstimate;
    try {
      // 그래픽 장치를 잃으면(절전, 드라이버 재시작) 실패도 없이 영영 안 끝나기도 한다
      est = await withTimeout(classifier.estimate(this.feed.canvas), STUCK_MS);
      this.failures = 0;
    } catch (e) {
      // 모델을 바꾸는 사이에 돌던 추론이면 실패해도 괜찮다
      if (this.classifier === classifier) {
        console.error('[동작 인식] 추론 실패', e);
        this.failures = e instanceof TimeoutError ? MAX_FAILURES : this.failures + 1;
        this.report(null);
      }
      return sleep(200);
    }
    if (this.classifier !== classifier) return;
    this.countFrame();

    const frame: PoseFrame = { ...est, width: this.feed.canvas.width, height: this.feed.canvas.height, t };
    if (this.monitor !== null) {
      this.report({
        ...this.machine.read(frame),
        classes: est.classes,
        bodyX: bodyCenterX(frame),
        fps: this.fps,
        t,
      });
    } else if (this.running) {
      // 추론하는 사이 던질 수 없게 됐으면(차례가 넘어감 등) 이 장면은 버린다
      this.syncWithGame();
      this.handle(this.machine.push(frame));
      this.emitStatus();
    }
    // 적어도 다른 일(렌더링)이 끼어들 틈은 준다
    const waiting = this.monitor === null && this.machine.phase === 'aim';
    return sleep(waiting ? Math.max(0, t + WAITING_FRAME_MS - performance.now()) : 0);
  }

  /** 영상이 끊겼다. 판정을 물리고, 쓰던 카메라가 돌아왔는지 가끔 열어 본다 */
  private async reconnect(): Promise<void> {
    if (this.machine.isWatching) this.machine.disarm();
    const now = performance.now();
    if (this.camera !== null && !this.opening) {
      this.cameraLost = true;
      if (now >= this.nextReconnectAt) {
        this.nextReconnectAt = now + RECONNECT_MS;
        await this.feed.open(this.camera).then(
          () => {
            this.cameraLost = false;
          },
          () => undefined,
        );
      }
    }
    this.report(null);
    return sleep(200);
  }

  private countFrame(): void {
    const now = performance.now();
    // 쉬었다 돌아온 뒤의 첫 장면부터 다시 센다
    if (now - this.fpsSince > 3000) {
      this.fpsSince = now;
      this.frames = 0;
      return;
    }
    this.frames++;
    if (now - this.fpsSince >= 1000) {
      this.fps = (this.frames * 1000) / (now - this.fpsSince);
      this.frames = 0;
      this.fpsSince = now;
    }
  }

  private canThrowNow(): boolean {
    return this.game.machine.phase === 'aiming' && this.game.input.enabled && !this.isCovered();
  }

  /** 게임이 던질 수 있는 상태인지에 맞춰 인식을 켜고 끈다 */
  private syncWithGame(): void {
    if (this.canThrowNow()) {
      if (!this.machine.isWatching) this.machine.arm();
      return;
    }
    // 공이 굴러가는 동안은 그대로 둔다 — 세 단계가 다 켜진 채로 보인다.
    // 다 구른 뒤(핀을 세우거나, 온라인에서 남이 던질 차례)에는 "공이 굴러가요"를 거둔다
    const rolling = this.game.machine.phase === 'thrown' || this.game.machine.phase === 'settling';
    if (this.machine.isWatching || !rolling) this.machine.disarm();
  }

  private handle(events: MotionEvent[]): void {
    for (const e of events) {
      switch (e.type) {
        case 'step': {
          // 화면 왼쪽 = 월드 +X (Game.nudge와 같은 부호 규칙). 한 번에 한 판
          const sign = e.direction === 'left' ? 1 : -1;
          this.game.setStartX(this.game.input.startX + sign * LANE.boardWidth);
          break;
        }
        case 'throw':
          this.lastPower = e.power;
          this.game.throwProgrammatically({ startX: this.game.input.startX, power: e.power, angle: 0, spin: 0 });
          break;
        case 'reset':
          this.listeners.onReset(e.reason);
          break;
        case 'locked':
        case 'backswing':
          break;
      }
    }
  }

  /** 설정 창이 열려 있으면 그쪽에, 아니면 게임 화면 안내판에 알린다 */
  private report(reading: LiveReading | null): void {
    if (this.monitor !== null) this.monitor({ trouble: this.trouble, reading });
    else this.emitStatus();
  }

  private get trouble(): MotionTrouble {
    if (this.failures >= MAX_FAILURES) return 'engine';
    return this.cameraLost ? 'camera' : null;
  }

  private emitStatus(): void {
    this.listeners.onStatus({
      ...this.machine.snapshot,
      running: this.running,
      keyboard: this.isKeyboard,
      trouble: this.trouble,
      lastPower: this.lastPower,
    });
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => window.setTimeout(r, ms));
}
