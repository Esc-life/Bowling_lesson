/**
 * 카메라와 동작 인식 모델 불러오기 (브라우저 전용).
 *
 * 두 가지 인식기를 쓴다.
 *  - 자동 인식: Google MediaPipe Pose Landmarker. 미리 학습된 모델이라 계정도
 *    모델 만들기도 필요 없다. 어깨·손목 좌표를 `PoseFrame`으로 바꿔 준다.
 *  - 티처블 머신: 학생·교사가 teachablemachine.withgoogle.com에서 만든 포즈 모델.
 *    클래스별 확률만 돌려준다 (`TmCommands.ts`가 명령으로 바꾼다).
 *
 * 두 라이브러리 모두 npm 의존성으로 넣지 않고 쓸 때만 CDN에서 내려받는다.
 * 동작 인식을 켜지 않는 학생은 한 바이트도 더 받지 않고, package.json도
 * 그대로다. 버전은 주소에 고정해 두어 어느 날 갑자기 바뀌지 않는다.
 *
 * 영상은 기기 안에서만 처리된다 — 두 라이브러리 모두 카메라 화면을 서버로
 * 보내지 않는다(모델 파일만 내려받는다).
 */

import type { PoseFrame, PosePoint } from './PoseGesture';
import type { TmPrediction } from './TmCommands';

const MEDIAPIPE_VERSION = '1.4.0';
const MEDIAPIPE_BASE = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${MEDIAPIPE_VERSION}`;
const MEDIAPIPE_MODEL =
  'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task';

/** 티처블 머신 포즈 라이브러리는 TensorFlow.js 1.3.1을 요구한다 (라이브러리 peerDependency) */
const TFJS_SCRIPT = 'https://cdn.jsdelivr.net/npm/@tensorflow/tfjs@1.3.1/dist/tf.min.js';
const TM_POSE_SCRIPT = 'https://cdn.jsdelivr.net/npm/@teachablemachine/pose@0.8.6/dist/teachablemachine-pose.min.js';

// ---------------------------------------------------------------------------
// 카메라
// ---------------------------------------------------------------------------

/** 카메라를 켜서 video에 붙인다. 실패하면 사람이 읽을 문장을 담은 Error를 던진다 */
export async function openCamera(video: HTMLVideoElement): Promise<MediaStream> {
  if (!window.isSecureContext || navigator.mediaDevices?.getUserMedia === undefined) {
    throw new Error(cameraErrorMessage({ name: 'InsecureContext' }));
  }
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } },
      audio: false,
    });
  } catch (error) {
    throw new Error(cameraErrorMessage(error));
  }
  video.srcObject = stream;
  video.muted = true;
  video.playsInline = true;
  await video.play();
  return stream;
}

export function stopCamera(stream: MediaStream | null, video: HTMLVideoElement): void {
  stream?.getTracks().forEach((track) => track.stop());
  video.srcObject = null;
}

/** getUserMedia 오류 → 교실에서 바로 해결할 수 있는 안내 문장 */
export function cameraErrorMessage(error: unknown): string {
  const name =
    typeof error === 'object' && error !== null && 'name' in error ? String((error as { name: unknown }).name) : '';
  switch (name) {
    case 'InsecureContext':
      return '이 주소에서는 카메라를 쓸 수 없어요. https:// 로 시작하는 주소로 열어 주세요.';
    case 'NotAllowedError':
    case 'SecurityError':
      return '카메라 사용이 막혀 있어요. 주소창 왼쪽의 카메라(자물쇠) 아이콘에서 "허용"을 눌러 주세요.';
    case 'NotFoundError':
    case 'OverconstrainedError':
      return '카메라를 찾지 못했어요. 카메라가 연결돼 있는지 확인해 주세요.';
    case 'NotReadableError':
    case 'AbortError':
      return '다른 프로그램이 카메라를 쓰고 있어요. 그 프로그램(화상 수업 등)을 끄고 다시 켜 주세요.';
    default:
      return '카메라를 켜지 못했어요. 클릭·터치로는 그대로 할 수 있어요.';
  }
}

// ---------------------------------------------------------------------------
// 자동 인식 (MediaPipe)
// ---------------------------------------------------------------------------

export type PoseDetector = {
  /** 지금 비디오 프레임에서 자세를 찾는다. 사람이 없으면 null */
  detect(video: HTMLVideoElement, t: number): PoseFrame | null;
  close(): void;
};

type MpLandmark = { x: number; y: number; z: number; visibility?: number };
type MpPoseLandmarker = {
  detectForVideo(video: HTMLVideoElement, timestamp: number): { landmarks: MpLandmark[][] };
  close(): void;
};
type MpVisionModule = {
  FilesetResolver: { forVisionTasks(basePath: string): Promise<unknown> };
  PoseLandmarker: {
    createFromOptions(fileset: unknown, options: Record<string, unknown>): Promise<MpPoseLandmarker>;
  };
};

/** MediaPipe 포즈 랜드마크 번호 (사람 몸 기준 좌우) */
const LM = { leftShoulder: 11, rightShoulder: 12, leftWrist: 15, rightWrist: 16 } as const;

export async function loadPoseDetector(): Promise<PoseDetector> {
  // Vite가 이 주소를 번들에 넣으려 하지 않게 @vite-ignore — 런타임에 CDN에서 받는다
  const vision = (await import(/* @vite-ignore */ `${MEDIAPIPE_BASE}/vision_bundle.mjs`)) as MpVisionModule;
  const fileset = await vision.FilesetResolver.forVisionTasks(`${MEDIAPIPE_BASE}/wasm`);
  const create = (delegate: 'GPU' | 'CPU'): Promise<MpPoseLandmarker> =>
    vision.PoseLandmarker.createFromOptions(fileset, {
      baseOptions: { modelAssetPath: MEDIAPIPE_MODEL, delegate },
      runningMode: 'VIDEO',
      numPoses: 1,
    });

  let landmarker: MpPoseLandmarker;
  try {
    landmarker = await create('GPU');
  } catch {
    // 그래픽 가속을 못 쓰는 교실 PC — 조금 느리지만 CPU로 돈다
    landmarker = await create('CPU');
  }

  let lastTimestamp = 0;
  return {
    detect(video, t) {
      // detectForVideo는 시각이 계속 커져야 한다
      const timestamp = Math.max(Math.round(t), lastTimestamp + 1);
      lastTimestamp = timestamp;
      const result = landmarker.detectForVideo(video, timestamp);
      const pose = result.landmarks[0];
      if (pose === undefined) return null;
      return landmarksToFrame(pose, t);
    },
    close() {
      landmarker.close();
    },
  };
}

/** 카메라 원본 좌표 → 거울 화면 좌표의 PoseFrame */
export function landmarksToFrame(pose: readonly MpLandmark[], t: number): PoseFrame | null {
  const point = (index: number): PosePoint | null => {
    const lm = pose[index];
    if (lm === undefined) return null;
    // 원본 영상은 좌우가 거울과 반대다. 학생이 보는 화면(거울)에 맞춰 뒤집는다.
    return { x: 1 - lm.x, y: lm.y, visibility: lm.visibility ?? 1 };
  };
  const leftShoulder = point(LM.leftShoulder);
  const rightShoulder = point(LM.rightShoulder);
  const leftWrist = point(LM.leftWrist);
  const rightWrist = point(LM.rightWrist);
  if (leftShoulder === null || rightShoulder === null || leftWrist === null || rightWrist === null) {
    return null;
  }
  return { t, leftShoulder, rightShoulder, leftWrist, rightWrist };
}

// ---------------------------------------------------------------------------
// 티처블 머신
// ---------------------------------------------------------------------------

export type TeachableModel = {
  labels: string[];
  classify(video: HTMLVideoElement): Promise<TmPrediction[]>;
  dispose(): void;
};

type TmPoseModel = {
  estimatePose(sample: HTMLCanvasElement, flipHorizontal?: boolean): Promise<{ posenetOutput: Float32Array }>;
  predict(posenetOutput: Float32Array): Promise<TmPrediction[]>;
  getClassLabels(): string[];
  dispose(): void;
};
type TmPoseGlobal = { load(modelUrl: string, metadataUrl: string): Promise<TmPoseModel> };

const scriptLoads = new Map<string, Promise<void>>();

function loadScript(src: string): Promise<void> {
  const existing = scriptLoads.get(src);
  if (existing !== undefined) return existing;
  const promise = new Promise<void>((resolve, reject) => {
    const el = document.createElement('script');
    el.src = src;
    el.async = true;
    el.crossOrigin = 'anonymous';
    el.onload = () => resolve();
    el.onerror = () => {
      scriptLoads.delete(src);
      el.remove();
      reject(new Error(`스크립트를 불러오지 못했어요: ${src}`));
    };
    document.head.appendChild(el);
  });
  scriptLoads.set(src, promise);
  return promise;
}

/** 크기 — 티처블 머신 웹캠 기본값(200×200, 가운데 정사각형, 좌우 반전)과 같게 맞춘다 */
const TM_SIZE = 200;

/** @param modelUrl `normalizeTmUrl()`을 거친 주소 (끝이 /) */
export async function loadTeachableModel(modelUrl: string): Promise<TeachableModel> {
  // 순서가 중요하다: 포즈 라이브러리가 전역 tf를 찾는다
  await loadScript(TFJS_SCRIPT);
  await loadScript(TM_POSE_SCRIPT);
  const tmPose = (window as unknown as { tmPose?: TmPoseGlobal }).tmPose;
  if (tmPose === undefined) throw new Error('티처블 머신 라이브러리를 찾지 못했어요.');

  const model = await tmPose.load(`${modelUrl}model.json`, `${modelUrl}metadata.json`);

  const canvas = document.createElement('canvas');
  canvas.width = TM_SIZE;
  canvas.height = TM_SIZE;
  const ctx = canvas.getContext('2d');
  if (ctx === null) throw new Error('그림판(canvas)을 만들지 못했어요.');

  return {
    labels: model.getClassLabels(),
    async classify(video) {
      // 티처블 머신에서 학습할 때와 같은 모양으로 넣어야 결과가 맞는다:
      // 가운데 정사각형을 잘라 거울처럼 뒤집는다.
      const vw = video.videoWidth;
      const vh = video.videoHeight;
      const side = Math.min(vw, vh);
      ctx.save();
      ctx.translate(TM_SIZE, 0);
      ctx.scale(-1, 1);
      ctx.drawImage(video, (vw - side) / 2, (vh - side) / 2, side, side, 0, 0, TM_SIZE, TM_SIZE);
      ctx.restore();
      const { posenetOutput } = await model.estimatePose(canvas);
      return model.predict(posenetOutput);
    },
    dispose() {
      model.dispose();
    },
  };
}
