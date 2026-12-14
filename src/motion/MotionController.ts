/**
 * 동작 인식 ↔ 게임 연결.
 *
 * 카메라 두 대를 열어 두고, MotionMachine이 지금 필요하다고 하는 카메라
 * 한 대의 장면만 분류기에 넣는다. 추론은 항상 한 대분만 돌므로 교실 PC가
 * 느려도 버틴다. 카메라를 껐다 켜면 1초쯤 걸리므로 두 대 다 켜 둔 채
 * 입력만 바꾼다.
 *
 * 게임과는 '조준 중인가'를 매 장면 확인하는 식으로만 맞물린다. 자유 연습,
 * 같은 기기 대전, 온라인 대전(내 차례일 때만), 레슨 드릴 어디서든 그대로
 * 돌아간다 — 각 모드가 이미 input.enabled로 던져도 되는 순간을 정해 두었다.
 */

import { LANE } from '../config';
import type { Game } from '../core/Game';
import { CameraFeed } from './CameraFeed';
import { bodyCenterX } from './geometry';
import { MotionMachine, type MotionEvent, type MotionSnapshot } from './MotionMachine';
import type { MotionConfig } from './MotionConfig';
import type { PoseClassifier } from './PoseClassifier';
import type { CameraRole, PoseFrame } from './types';

export type MotionStatus = MotionSnapshot & {
  running: boolean;
  /** 지난 투구의 파워 (없으면 null) */
  lastPower: number | null;
  /** 초당 인식 횟수 */
  fps: number;
};

export type MotionListeners = {
  onStatus: (status: MotionStatus) => void;
  /** 순서가 틀렸거나 시간이 지나 처음으로 돌아갔을 때 */
  onReset: (reason: string) => void;
};

export class MotionController {
  readonly machine = new MotionMachine();
  readonly feeds: Record<CameraRole, CameraFeed> = {
    front: new CameraFeed(),
    side: new CameraFeed(),
  };
  private classifiers: Record<CameraRole, PoseClassifier> | null = null;

  private running = false;
  private loopToken = 0;
  private lastPower: number | null = null;
  private fps = 0;

  constructor(
    private readonly game: Game,
    private readonly listeners: MotionListeners,
  ) {}

  get isRunning(): boolean {
    return this.running;
  }

  applyConfig(config: MotionConfig): void {
    this.machine.labels = { ...config.labels };
    this.machine.homeX = config.homeX ?? 0.5;
  }

  /**
   * 카메라를 연다. 시뮬레이터로 시험할 때는 카메라가 없어도 되므로
   * 열기에 실패한 쪽은 그대로 두고 오류만 모아 돌려준다.
   */
  async openCameras(frontId: string, sideId: string): Promise<string[]> {
    const errors: string[] = [];
    for (const [role, id] of [
      ['front', frontId],
      ['side', sideId],
    ] as const) {
      try {
        await this.feeds[role].open(id);
      } catch (e) {
        errors.push(`${role === 'front' ? '정면' : '측면'} 카메라: ${describeError(e)}`);
      }
    }
    return errors;
  }

  setClassifiers(front: PoseClassifier, side: PoseClassifier): void {
    if (this.classifiers !== null) {
      this.classifiers.front.dispose();
      if (this.classifiers.side !== this.classifiers.front) this.classifiers.side.dispose();
    }
    this.classifiers = { front, side };
  }

  get hasClassifiers(): boolean {
    return this.classifiers !== null;
  }

  /**
   * 정면 카메라로 몸 중심 x를 잠깐 재서 중앙값을 돌려준다 (위치 보정용).
   * 관절을 한 번도 못 찾으면 null.
   */
  async measureFrontCenter(durationMs = 1000): Promise<number | null> {
    const classifier = this.classifiers?.front;
    const feed = this.feeds.front;
    if (classifier === undefined) return null;
    const samples: number[] = [];
    const end = performance.now() + durationMs;
    while (performance.now() < end) {
      if (!feed.grab()) {
        await sleep(50);
        continue;
      }
      const est = await classifier.estimate(feed.canvas);
      const x = bodyCenterX({ ...est, width: feed.canvas.width, height: feed.canvas.height, t: 0 });
      if (x !== null) samples.push(x);
    }
    if (samples.length === 0) return null;
    samples.sort((a, b) => a - b);
    return samples[Math.floor(samples.length / 2)]!;
  }

  start(): void {
    if (this.running || this.classifiers === null) return;
    this.running = true;
    this.machine.hand = this.game.match.active.handedness;
    this.machine.disarm();
    const token = ++this.loopToken;
    void this.loop(token);
  }

  stop(): void {
    this.running = false;
    this.loopToken++;
    this.machine.disarm();
    this.emitStatus();
  }

  /** 카메라·모델까지 모두 내려놓는다 */
  dispose(): void {
    this.stop();
    this.feeds.front.close();
    this.feeds.side.close();
    if (this.classifiers !== null) {
      this.classifiers.front.dispose();
      if (this.classifiers.side !== this.classifiers.front) this.classifiers.side.dispose();
      this.classifiers = null;
    }
  }

  private canThrowNow(): boolean {
    return this.game.machine.phase === 'aiming' && this.game.input.enabled;
  }

  private async loop(token: number): Promise<void> {
    let frames = 0;
    let fpsSince = performance.now();

    while (this.running && token === this.loopToken) {
      this.syncWithGame();

      const role = this.machine.camera;
      const classifier = role === null ? null : this.classifiers?.[role];
      if (role === null || classifier === undefined || classifier === null) {
        this.emitStatus();
        await sleep(100);
        continue;
      }

      const feed = this.feeds[role];
      // 시뮬레이터는 카메라 없이도 돈다 — 빈 캔버스를 그대로 넘긴다
      feed.grab();

      let est;
      try {
        est = await classifier.estimate(feed.canvas);
      } catch (e) {
        console.error('[동작 인식] 추론 실패', e);
        await sleep(200);
        continue;
      }
      if (!this.running || token !== this.loopToken) break;
      // 추론하는 사이 게임이 바뀌었으면(차례가 넘어감 등) 이 장면은 버린다
      if (this.machine.camera !== role) continue;

      const frame: PoseFrame = {
        ...est,
        width: feed.canvas.width,
        height: feed.canvas.height,
        t: performance.now(),
      };
      this.handle(this.machine.push(frame));

      frames++;
      const now = performance.now();
      if (now - fpsSince >= 1000) {
        this.fps = (frames * 1000) / (now - fpsSince);
        frames = 0;
        fpsSince = now;
      }
      this.emitStatus();
      // 다른 일(렌더링)이 끼어들 틈을 준다
      await sleep(0);
    }
  }

  /** 게임이 던질 수 있는 상태인지에 맞춰 인식을 켜고 끈다 */
  private syncWithGame(): void {
    const canThrow = this.canThrowNow();
    const phase = this.machine.phase;
    if (canThrow && phase === 'off') {
      this.machine.hand = this.game.match.active.handedness;
      this.machine.arm();
    } else if (!canThrow && phase !== 'off') {
      this.machine.disarm();
    }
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
        case 'locked':
          break;
        case 'backswing':
          break;
        case 'throw': {
          this.lastPower = e.power;
          this.game.throwProgrammatically({ startX: this.game.input.startX, power: e.power, angle: 0, spin: 0 });
          // 게임이 받지 않았으면(그사이 조준 상태가 끝남) 처음부터 다시 받는다
          if (this.canThrowNow()) this.machine.arm();
          break;
        }
        case 'reset':
          this.listeners.onReset(e.reason);
          break;
      }
    }
  }

  private emitStatus(): void {
    this.listeners.onStatus({
      ...this.machine.snapshot,
      running: this.running,
      lastPower: this.lastPower,
      fps: this.fps,
    });
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => window.setTimeout(r, ms));
}

export function describeError(e: unknown): string {
  if (e instanceof DOMException) {
    if (e.name === 'NotAllowedError') return '카메라 사용을 허락해 주세요 (주소창 옆 카메라 아이콘)';
    if (e.name === 'NotFoundError' || e.name === 'OverconstrainedError') return '카메라를 찾을 수 없어요';
    if (e.name === 'NotReadableError') return '다른 프로그램이 카메라를 쓰고 있거나, USB 연결이 불안정해요';
  }
  return e instanceof Error ? e.message : String(e);
}
