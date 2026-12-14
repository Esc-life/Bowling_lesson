/**
 * 장면 하나 → 클래스 확률 + 관절 좌표.
 *
 * 실제 구현은 Teachable Machine 포즈 모델이다. 수업 장소에서 모델을 만들기
 * 전에도 흐름을 시험할 수 있게 키보드 시뮬레이터도 같은 모양으로 둔다.
 */

import type { ClassScore, Keypoint } from './types';

export type PoseEstimate = { classes: ClassScore[]; keypoints: Keypoint[] };

export interface PoseClassifier {
  estimate(canvas: HTMLCanvasElement): Promise<PoseEstimate>;
  /** 모델이 아는 클래스 이름들 (설정 화면에서 이름이 맞는지 보여 준다) */
  readonly classNames: readonly string[];
  dispose(): void;
}

type TmModel = {
  getClassLabels(): string[];
  estimatePose(
    sample: HTMLCanvasElement,
    flipHorizontal?: boolean,
  ): Promise<{ pose: { keypoints: Keypoint[] } | undefined; posenetOutput: Float32Array }>;
  predict(posenetOutput: Float32Array): Promise<ClassScore[]>;
  dispose(): void;
};

/**
 * Teachable Machine 포즈 모델.
 *
 * 라이브러리(TF.js 포함 약 1MB)는 동작 인식을 켤 때만 내려받는다 — 마우스로
 * 치는 대부분의 수업에서는 필요 없다.
 */
export class TeachableClassifier implements PoseClassifier {
  private constructor(
    private readonly model: TmModel,
    readonly classNames: readonly string[],
  ) {}

  /** @param folderUrl normalizeModelUrl()을 거친, '/'로 끝나는 모델 폴더 주소 */
  static async load(folderUrl: string): Promise<TeachableClassifier> {
    const tmPose = await import('@teachablemachine/pose');
    const model = (await tmPose.load(`${folderUrl}model.json`, `${folderUrl}metadata.json`)) as unknown as TmModel;
    return new TeachableClassifier(model, model.getClassLabels());
  }

  async estimate(canvas: HTMLCanvasElement): Promise<PoseEstimate> {
    const { pose, posenetOutput } = await this.model.estimatePose(canvas);
    const classes = await this.model.predict(posenetOutput);
    return { classes, keypoints: pose?.keypoints ?? [] };
  }

  dispose(): void {
    this.model.dispose();
  }
}

/**
 * 키보드 시뮬레이터 — 모델 없이 흐름·화면을 시험한다.
 *
 *  1 누르고 있기 = 준비 자세 (정면)
 *  2 누르고 있기 = 백스윙. 오래 누를수록 팔이 높이 올라간다 (1초면 최대)
 *  3 누르고 있기 = 팔로스루
 *
 * 관절은 측면 팔(어깨·손목)만 흉내 낸다. 서는 위치는 화면의 ◀ ▶로 정한다.
 */
export class SimClassifier implements PoseClassifier {
  private held: string | null = null;
  private heldSince = 0;

  private readonly onDown = (e: KeyboardEvent): void => {
    const map: Record<string, string> = { '1': this.names[0], '2': this.names[1], '3': this.names[2] };
    const label = map[e.key];
    if (label === undefined || this.held === label) return;
    this.held = label;
    this.heldSince = performance.now();
  };

  private readonly onUp = (e: KeyboardEvent): void => {
    if (['1', '2', '3'].includes(e.key)) this.held = null;
  };

  constructor(private readonly names: [string, string, string]) {
    window.addEventListener('keydown', this.onDown);
    window.addEventListener('keyup', this.onUp);
  }

  get classNames(): readonly string[] {
    return [...this.names, '기타'];
  }

  estimate(): Promise<PoseEstimate> {
    const label = this.held ?? '기타';
    const classes: ClassScore[] = this.classNames.map((c) => ({
      className: c,
      probability: c === label ? 0.95 : 0.05 / 3,
    }));

    // 백스윙: 30°에서 시작해 1초 동안 130°까지 올라간다
    const holding = (performance.now() - this.heldSince) / 1000;
    const deg = label === this.names[1] ? 30 + 100 * Math.min(1, holding) : 10;
    const r = (deg * Math.PI) / 180;
    const keypoints: Keypoint[] = [
      { part: 'rightShoulder', score: 0.9, position: { x: 160, y: 120 } },
      { part: 'rightWrist', score: 0.9, position: { x: 160 + 70 * Math.sin(r), y: 120 + 70 * Math.cos(r) } },
    ];
    // 실제 모델처럼 한 장면에 시간이 걸린다 (약 15fps)
    return new Promise((resolve) => window.setTimeout(() => resolve({ classes, keypoints }), 66));
  }

  dispose(): void {
    window.removeEventListener('keydown', this.onDown);
    window.removeEventListener('keyup', this.onUp);
  }
}
