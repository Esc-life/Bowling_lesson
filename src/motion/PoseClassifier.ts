/**
 * 장면 하나 → 클래스 확률 + 관절 좌표.
 *
 *  - TeachableClassifier: Teachable Machine 포즈 모델로 분류까지 한다
 *  - JointClassifier: 모델 없이 관절만 본다. 확률은 없다
 *  - SimClassifier: 카메라 없이도 흐름을 시험할 수 있는 키보드 시뮬레이터
 */

import type { Handedness } from '../rules/pinLayout';
import { withTimeout } from '../util/timeout';
import { FEED_SIZE } from './CameraFeed';
import { DEFAULT_LABELS } from './labels';
import type { ClassScore, Keypoint } from './types';

export type PoseEstimate = { classes: ClassScore[]; keypoints: Keypoint[] };

export interface PoseClassifier {
  estimate(canvas: HTMLCanvasElement): Promise<PoseEstimate>;
  /** 모델이 아는 클래스 이름들 */
  readonly classNames: readonly string[];
  /** 카메라 장면이 있어야 하는가. 키보드 시뮬레이터는 없어도 된다 */
  readonly needsCamera: boolean;
  dispose(): void;
}

/** 라이브러리에서 관절을 찾는 부분 (PoseNet) */
type TmPoseNet = {
  estimatePose(sample: HTMLCanvasElement): Promise<{
    /** 점수가 높은 사람부터 고른 첫 번째. 아무도 없으면 undefined */
    pose: { keypoints: Keypoint[] } | undefined;
    posenetOutput: Float32Array;
  }>;
  dispose(): void;
};

type TmModel = TmPoseNet & {
  predict(posenetOutput: Float32Array): Promise<ClassScore[]>;
  /** 분류층. 라이브러리의 dispose()는 이걸 빼놓는다 */
  model: { dispose(): void };
};

/** 인터넷이 없거나 느려서 난 실패. 조금 뒤에 다시 하면 될 수 있다 */
export class ConnectionError extends Error {}

/** 관절 인식 부품(PoseNet)을 받는 데 기다려 줄 시간 (ms). 학교 와이파이를 생각해 넉넉히 */
const POSENET_TIMEOUT_MS = 60_000;
const FILE_TIMEOUT_MS = 30_000;

/**
 * Teachable Machine 포즈 모델.
 *
 * 라이브러리(TF.js 포함 약 1MB)는 동작 인식을 켤 때만 내려받는다 — 마우스로
 * 치는 대부분의 수업에서는 필요 없다.
 */
export class TeachableClassifier implements PoseClassifier {
  readonly needsCamera = true;

  private constructor(
    private readonly model: TmModel,
    readonly classNames: readonly string[],
  ) {}

  /**
   * 모델을 내려받아 바로 쓸 수 있게 데워 둔다. 실패하면 무엇을 하면 되는지
   * 적은 Error를 던진다.
   *
   * 라이브러리에 주소를 넘기는 대신 세 파일을 직접 받아 넘긴다. 그래야
   *  - 링크가 틀린 것인지, 인터넷이 막힌 것인지, 포즈 모델이 아닌지 가려 알려 줄 수 있고
   *  - 같은 링크에 다시 올린 모델을 브라우저가 묵은 파일로 대신하지 않는다.
   *
   * @param folderUrl parseModelUrl()을 거친, '/'로 끝나는 모델 폴더 주소
   */
  static async load(folderUrl: string): Promise<TeachableClassifier> {
    const [metadata, topology] = await Promise.all([
      fetchModelFile(new URL('metadata.json', folderUrl)),
      fetchModelFile(new URL('model.json', folderUrl)),
    ]);
    const labels = readLabels(await metadata.text());
    const weightsPath = readWeightsPath(await topology.text());
    const weights = await fetchModelFile(new URL(weightsPath, folderUrl));

    const tmPose = await importLibrary();
    const model = await withPoseNet<TmModel>(
      tmPose.loadFromFiles(
        new File([topology], 'model.json'),
        new File([weights], weightsPath.split('/').pop()!),
        new File([metadata], 'metadata.json'),
      ),
    );
    return warmUp(new TeachableClassifier(model, labels));
  }

  async estimate(canvas: HTMLCanvasElement): Promise<PoseEstimate> {
    const { pose, posenetOutput } = await this.model.estimatePose(canvas);
    const classes = await this.model.predict(posenetOutput);
    return { classes, keypoints: pose?.keypoints ?? [] };
  }

  dispose(): void {
    this.model.dispose();
    this.model.model.dispose();
  }
}

/**
 * 모델 없이 카메라만으로 할 때. 관절만 찾아 주고, 무슨 동작인지는 판정기가 팔 각도로
 * 알아본다 (MotionMachine.read).
 *
 * 모델을 쓸 때와 똑같은 관절이 나오도록 같은 라이브러리에서 PoseNet만 꺼내 쓴다.
 */
export class JointClassifier implements PoseClassifier {
  readonly needsCamera = true;
  readonly classNames: readonly string[] = [];

  private constructor(private readonly net: TmPoseNet) {}

  static async load(): Promise<JointClassifier> {
    const tmPose = await importLibrary();
    // 아직 아무것도 가르치지 않은 빈 모델 — PoseNet만 들어 있다
    const net = await withPoseNet<TmPoseNet>(tmPose.createTeachable({ labels: [] }));
    return warmUp(new JointClassifier(net));
  }

  async estimate(canvas: HTMLCanvasElement): Promise<PoseEstimate> {
    const { pose } = await this.net.estimatePose(canvas);
    return { classes: [], keypoints: pose?.keypoints ?? [] };
  }

  dispose(): void {
    this.net.dispose();
  }
}

function importLibrary(): Promise<typeof import('@teachablemachine/pose')> {
  return import('@teachablemachine/pose').catch(() => {
    throw new ConnectionError('게임 파일을 다 받지 못했어요. 인터넷을 확인하고 새로고침(Ctrl+Shift+R)해 주세요');
  });
}

/** 라이브러리가 PoseNet까지 받아 오기를 기다린다. 라이브러리의 타입은 실제와 조금 달라 여기서 맞춘다 */
async function withPoseNet<T extends TmPoseNet>(loading: Promise<unknown>): Promise<T> {
  return (await withTimeout(loading, POSENET_TIMEOUT_MS).catch((e: unknown) => {
    console.error('[동작 인식] 관절 인식 준비 실패', e);
    throw new ConnectionError(
      '관절 인식 부품을 받지 못했어요. 인터넷이 느리거나 storage.googleapis.com이 막혀 있을 수 있어요. 잠시 뒤 다시 시도해 주세요',
    );
  })) as T;
}

/** 첫 추론은 그래픽 프로그램을 짜느라 몇 초 걸린다. 첫 학생이 기다리지 않게 미리 돌린다 */
async function warmUp<T extends PoseClassifier>(classifier: T): Promise<T> {
  const blank = document.createElement('canvas');
  blank.width = blank.height = FEED_SIZE;
  await classifier.estimate(blank);
  return classifier;
}

async function fetchModelFile(url: URL): Promise<Blob> {
  let res: Response;
  let body: Blob;
  try {
    // no-cache = 바뀌었는지 서버에 꼭 물어본다. 안 바뀌었으면 저장된 파일을 쓴다
    res = await fetch(url, { cache: 'no-cache', signal: AbortSignal.timeout(FILE_TIMEOUT_MS) });
    body = await res.blob();
  } catch {
    throw new ConnectionError(
      `모델 파일을 받지 못했어요. 인터넷 연결을 확인하고, 학교에서 ${url.host}이(가) 막혀 있지 않은지 봐 주세요`,
    );
  }
  if (res.status === 404) {
    throw new Error('이 링크에 모델이 없어요. Teachable Machine에서 모델을 업로드하고 나온 공유 링크가 맞는지 확인해 주세요');
  }
  if (!res.ok) {
    throw new ConnectionError(`모델 파일을 받지 못했어요 (서버 응답 ${res.status}). 잠시 뒤 다시 시도해 주세요`);
  }
  return body;
}

const NOT_POSE_MODEL =
  '포즈 모델이 아니에요. Teachable Machine에서 이미지가 아니라 "포즈 프로젝트"로 만들어 주세요';

/** metadata.json에서 클래스 이름을 읽는다. 이미지·소리 프로젝트로 만든 모델은 여기서 걸러진다 */
export function readLabels(metadataText: string): string[] {
  const meta = parseObject(metadataText);
  const pkg = meta['packageName'];
  const labels = meta['labels'] ?? meta['wordLabels'];
  if (typeof pkg === 'string' && pkg !== '' && !pkg.includes('pose')) throw new Error(NOT_POSE_MODEL);
  if (!Array.isArray(labels) || !labels.every((l) => typeof l === 'string')) throw new Error(NOT_POSE_MODEL);
  return labels;
}

/** model.json이 가리키는 가중치 파일 이름 */
export function readWeightsPath(topologyText: string): string {
  const manifest = parseObject(topologyText)['weightsManifest'];
  const paths = (Array.isArray(manifest) ? manifest : []).flatMap((g: { paths?: unknown }) =>
    Array.isArray(g.paths) ? g.paths : [],
  );
  if (paths.length !== 1 || typeof paths[0] !== 'string') throw new Error(NOT_POSE_MODEL);
  return paths[0];
}

function parseObject(text: string): Record<string, unknown> {
  try {
    const v: unknown = JSON.parse(text);
    if (typeof v === 'object' && v !== null) return v as Record<string, unknown>;
  } catch {
    // 아래에서 함께 알린다
  }
  throw new Error('모델 링크가 아니에요. Teachable Machine에서 모델을 업로드하면 나오는 공유 링크를 넣어 주세요');
}

/**
 * 키보드 시뮬레이터 — 카메라도 모델도 없이 흐름·화면을 시험한다.
 *
 *  1 누르고 있기 = 준비 자세
 *  2 누르고 있기 = 백스윙. 오래 누를수록 팔이 높이 올라간다 (1초면 최대)
 *  3 누르고 있기 = 팔로스루
 *
 * 분류만이 아니라 관절도 실제처럼 만들어 준다. 그래야 판정 규칙이 진짜 카메라로
 * 볼 때와 똑같이 돈다. 늘 던지는 자리에 서 있고, 서는 위치는 화면의 ◀ ▶로 옮긴다.
 */
export class SimClassifier implements PoseClassifier {
  readonly needsCamera = false;
  readonly classNames: readonly string[] = SIM_CLASSES;
  private held: SimKey | null = null;
  private heldSince = 0;

  private readonly onDown = (e: KeyboardEvent): void => {
    if ((e.key !== '1' && e.key !== '2' && e.key !== '3') || this.held === e.key) return;
    this.held = e.key;
    this.heldSince = performance.now();
  };

  private readonly onUp = (e: KeyboardEvent): void => {
    if (e.key === this.held) this.held = null;
  };

  /** @param hand 지금 던지는 사람의 손 */
  constructor(private readonly hand: () => Handedness) {
    window.addEventListener('keydown', this.onDown);
    window.addEventListener('keyup', this.onUp);
  }

  estimate(): Promise<PoseEstimate> {
    const pose = simulatePose(this.held, performance.now() - this.heldSince, this.hand());
    // 실제 모델처럼 한 장면에 시간이 걸린다 (약 15fps)
    return new Promise((resolve) => setTimeout(() => resolve(pose), 66));
  }

  dispose(): void {
    window.removeEventListener('keydown', this.onDown);
    window.removeEventListener('keyup', this.onUp);
  }
}

type SimKey = '1' | '2' | '3';

const SIM_CLASSES = [DEFAULT_LABELS.ready, DEFAULT_LABELS.backswing, DEFAULT_LABELS.follow, '기타'];

/**
 * 키를 누르고 있는 사람을 카메라가 본 모습. 화면 가운데에 서 있고, 카메라는
 * 던지는 팔 쪽 앞 대각선에 있다.
 *
 * @param heldMs 그 키를 누르고 있은 시간
 */
export function simulatePose(held: SimKey | null, heldMs: number, hand: Handedness): PoseEstimate {
  const index = held === null ? 3 : Number(held) - 1;
  const classes = SIM_CLASSES.map((className, i) => ({ className, probability: i === index ? 0.95 : 0.05 / 3 }));

  // 거울 영상이라 오른팔이 'left…'이고 화면 오른쪽에 있다 (geometry의 armPose).
  // 던지는 팔 쪽 앞에서 보면 몸 앞은 화면에서 그 반대편이다
  const near = hand === 'right' ? 'left' : 'right';
  const front = hand === 'right' ? -1 : 1;
  const center = FEED_SIZE / 2;
  // 백스윙은 30°에서 시작해 1초 동안 110°까지. 팔로스루는 세기에 끼어들지 않을 만큼만 든다
  const back = 30 + 80 * Math.min(1, heldMs / 1000);
  const armDeg = held === '2' ? back : held === '3' ? 80 : 0;
  const toward = held === '2' ? -front : front;

  const keypoints = (['left', 'right'] as const).flatMap((side) => {
    const x = center + (side === 'left' ? 20 : -20);
    const r = ((side === near ? armDeg : 0) * Math.PI) / 180;
    const wrist =
      held === '1'
        ? { x: center + front * 45, y: 130 }
        : // 대각선 카메라에서는 앞뒤 움직임이 가로로 60%만 보인다
          { x: x + toward * 0.6 * 80 * Math.sin(r), y: 100 + 80 * Math.cos(r) };
    return [
      { part: `${side}Shoulder`, score: 0.9, position: { x, y: 100 } },
      { part: `${side}Wrist`, score: 0.9, position: wrist },
      { part: `${side}Hip`, score: 0.9, position: { x, y: 190 } },
    ];
  });
  return { classes, keypoints };
}
