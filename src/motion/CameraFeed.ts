/**
 * 웹캠 한 대. Teachable Machine 학습 화면과 똑같이 잘라서 넘긴다.
 *
 * Teachable Machine 웹사이트는 웹캠 영상을 가운데 정사각형으로 자르고
 * 좌우를 뒤집어(거울) 학습한다. 같은 모양으로 넣어야 학습 때의 정확도가
 * 나온다. 그래서 인식 범위도 카메라 화면 가운데 정사각형뿐이다 — 옆으로
 * 비켜선 학생도 이 안에 들어오게 카메라를 놓아야 한다.
 */

import { TimeoutError, withTimeout } from '../util/timeout';

/** 분류기에 넘기는 정사각형 크기 (px). PoseNet이 어차피 다시 줄인다 */
export const FEED_SIZE = 320;

/** 새 장면이 이만큼 안 들어오면 영상이 얼어붙은 것으로 본다 (ms) */
const FROZEN_MS = 4000;
/** 카메라를 켠 뒤 첫 장면을 이만큼 기다린다 (ms). 오래된 웹캠은 3초 넘게 걸리기도 한다 */
const FIRST_FRAME_MS = 8000;

export type CameraInfo = { deviceId: string; label: string };

/** 어느 카메라를 쓸지. 둘 다 ''이면 아무 카메라나 */
export type CameraChoice = CameraInfo;

/** 'ok' = 새 장면을 담았다, 'same' = 아직 앞 장면 그대로, 'none' = 영상이 끊겼다 */
export type GrabResult = 'ok' | 'same' | 'none';

/** 고른 카메라가 지금 연결돼 있지 않다 */
export class CameraMissingError extends Error {
  constructor(readonly label: string) {
    super(`전에 쓰던 카메라(${label === '' ? '이름 모름' : label})가 안 보여요. 꽂혀 있는지 확인하거나 다른 카메라를 골라 주세요`);
  }
}

/** 여는 도중에 다른 카메라를 열었거나 닫았다 — 알릴 필요 없는 중단 */
export class CameraSupersededError extends Error {}

/** 카메라 오류 → 무엇을 하면 되는지 */
export function describeCameraError(e: unknown): string {
  if (e instanceof DOMException) {
    switch (e.name) {
      case 'NotAllowedError':
        if (/system/i.test(e.message)) {
          return '컴퓨터 설정에서 카메라가 막혀 있어요. 윈도우 설정 → 개인 정보 → 카메라에서 켜 주세요';
        }
        // 앱으로 설치해 연 창에는 주소창이 없다
        return isAppWindow()
          ? '카메라 사용이 막혀 있어요. 창 오른쪽 위 ⋮ → "앱 정보"에서 카메라를 켠 뒤 다시 켜 주세요'
          : '카메라 사용이 막혀 있어요. 주소창의 카메라(또는 자물쇠) 아이콘을 눌러 "허용"으로 바꾼 뒤 다시 켜 주세요';
      case 'NotFoundError':
      case 'OverconstrainedError':
        return '연결된 카메라가 없어요. 웹캠을 꽂으면 저절로 켜져요';
      case 'NotReadableError':
      case 'AbortError':
        return '다른 프로그램(줌, 카메라 앱 등)이 카메라를 쓰고 있어요. 그 프로그램을 닫고 다시 켜 주세요';
    }
  }
  return e instanceof Error ? e.message : String(e);
}

function isAppWindow(): boolean {
  return !matchMedia('(display-mode: browser)').matches;
}

function mediaDevices(): MediaDevices {
  // https가 아닌 주소로 열면 브라우저가 이 객체를 아예 주지 않는다
  if (navigator.mediaDevices === undefined) {
    throw new Error('이 브라우저에서는 카메라를 쓸 수 없어요. 크롬에서 https 주소로 열어 주세요');
  }
  return navigator.mediaDevices;
}

/** 연결된 카메라 목록. 권한을 받기 전에는 브라우저가 이름을 비워서 준다 */
export async function listCameras(): Promise<CameraInfo[]> {
  const devices = await mediaDevices().enumerateDevices();
  return devices
    .filter((d) => d.kind === 'videoinput')
    .map((d, i) => ({ deviceId: d.deviceId, label: d.label === '' ? `카메라 ${i + 1}` : d.label }));
}

/**
 * 저장해 둔 카메라를 목록에서 찾는다. 번호(deviceId)가 먼저고, 없으면 이름.
 *
 * USB 포트를 바꿔 꽂거나 브라우저 기록을 지우면 번호가 바뀐다. 이름은 그대로라
 * 다시 고르지 않아도 된다.
 */
export function findCamera(cameras: readonly CameraInfo[], choice: CameraChoice): CameraInfo | null {
  return (
    cameras.find((c) => c.deviceId !== '' && c.deviceId === choice.deviceId) ??
    cameras.find((c) => choice.label !== '' && c.label === choice.label) ??
    null
  );
}

export class CameraFeed {
  /** 잘라 낸 정사각형 장면 (분류기 입력) */
  readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  /** 장면을 뽑는 데만 쓰는 화면 밖 영상. 미리보기는 createPreview()로 따로 만든다 */
  private readonly video: HTMLVideoElement;
  private readonly previews = new Set<HTMLVideoElement>();
  private stream: MediaStream | null = null;
  private openToken = 0;

  private lastFrameTime = -1;
  private lastFrameAt = 0;

  constructor() {
    this.video = makeVideo();
    this.canvas = document.createElement('canvas');
    this.canvas.width = this.canvas.height = FEED_SIZE;
    const ctx = this.canvas.getContext('2d', { willReadFrequently: true });
    if (ctx === null) throw new Error('캔버스를 만들 수 없어요.');
    this.ctx = ctx;
  }

  /** 영상이 살아 있는가. 선이 빠지면 브라우저가 트랙을 끝낸다 */
  get isLive(): boolean {
    const track = this.stream?.getVideoTracks()[0];
    return track !== undefined && track.readyState === 'live';
  }

  /**
   * 카메라를 연다. 640×480이면 충분하다 — PoseNet은 257px로 줄여서 본다.
   *
   * @param choice 쓰던 카메라. 지금 안 보이면 CameraMissingError —
   *   다른 카메라로 몰래 바꾸면 각도가 달라져 인식이 엉뚱해지므로 사람이 정하게 한다
   * @returns 실제로 연 카메라
   */
  async open(choice: CameraChoice): Promise<CameraInfo> {
    this.close();
    const token = ++this.openToken;
    const media = mediaDevices();
    const anyCamera = choice.deviceId === '' && choice.label === '';

    // 권한을 받기 전이면 목록에 이름도 번호도 없다. 일단 하나 열어 권한부터 받는다
    let cameras = await listCameras();
    let stream: MediaStream | null = null;
    if (cameras.every((c) => c.deviceId === '')) {
      stream = await this.request(media, token, {});
      cameras = await listCameras();
    }
    this.assertCurrent(token, stream);

    const target = anyCamera ? null : findCamera(cameras, choice);
    if (!anyCamera && target === null) {
      stopStream(stream);
      throw new CameraMissingError(choice.label);
    }
    if (stream === null || (target !== null && deviceIdOf(stream) !== target.deviceId)) {
      stopStream(stream);
      stream = await this.request(media, token, target === null ? {} : { deviceId: { exact: target.deviceId } });
    }
    this.assertCurrent(token, stream);
    this.stream = stream;
    this.lastFrameTime = -1;
    this.lastFrameAt = performance.now();
    this.video.srcObject = stream;
    this.previews.forEach((p) => showStream(p, stream));
    // 켜졌다고 하고는 화면을 안 주는 카메라가 있다 (연결이 불안한 웹캠, 꺼 둔 가상 카메라).
    // 그러면 play()가 끝나지 않는다
    const stuck = await withTimeout(this.video.play(), FIRST_FRAME_MS).then(
      () => false,
      (e: unknown) => e instanceof TimeoutError,
    );
    this.assertCurrent(token, null);
    if (stuck) {
      this.close();
      throw new Error('카메라는 켜졌는데 화면이 안 나와요. 선을 뺐다 다시 꽂거나, 다른 카메라를 골라 주세요');
    }

    const id = deviceIdOf(stream);
    return cameras.find((c) => c.deviceId === id) ?? { deviceId: id, label: stream.getVideoTracks()[0]?.label ?? '' };
  }

  /** 기다리는 사이에 닫혔거나 다른 카메라를 열었으면 그만둔다. 놓치면 카메라가 켜진 채로 남는다 */
  private assertCurrent(token: number, stream: MediaStream | null): void {
    if (token === this.openToken) return;
    stopStream(stream);
    throw new CameraSupersededError();
  }

  close(): void {
    this.openToken++;
    stopStream(this.stream);
    this.stream = null;
    this.video.srcObject = null;
    this.previews.forEach((p) => showStream(p, null));
  }

  /**
   * 같은 영상을 보여 주는 미리보기를 새로 만든다. 카메라를 바꾸거나 다시 이으면
   * 저절로 따라 바뀐다. 설정 창과 안내판이 하나씩 갖는다 — video 요소 하나를
   * 옮겨 붙이면 떼어 내는 순간 브라우저가 재생을 멈춘다.
   */
  createPreview(): HTMLVideoElement {
    const v = makeVideo();
    v.className = 'motion-video';
    this.previews.add(v);
    showStream(v, this.stream);
    return v;
  }

  /** 지금 장면을 정사각형 캔버스에 담는다 */
  grab(): GrabResult {
    const { video, ctx } = this;
    const w = video.videoWidth;
    const h = video.videoHeight;
    const now = performance.now();
    if (!this.isLive) return 'none';
    // 같은 장면을 두 번 세면 한 번 잘못 읽은 것이 두 번이 된다 (어두우면 웹캠은 초당 10장도 안 나온다)
    if (w === 0 || h === 0 || video.currentTime === this.lastFrameTime) {
      return now - this.lastFrameAt > FROZEN_MS ? 'none' : 'same';
    }
    this.lastFrameTime = video.currentTime;
    this.lastFrameAt = now;

    const size = FEED_SIZE;
    const scale = size / Math.min(w, h);
    const sw = w * scale;
    const sh = h * scale;
    ctx.save();
    // 거울로 뒤집는다
    ctx.translate(size, 0);
    ctx.scale(-1, 1);
    ctx.drawImage(video, (size - sw) / 2, (size - sh) / 2, sw, sh);
    ctx.restore();
    return 'ok';
  }

  private async request(
    media: MediaDevices,
    token: number,
    device: MediaTrackConstraints,
  ): Promise<MediaStream> {
    const constraints = { video: { width: { ideal: 640 }, height: { ideal: 480 }, ...device }, audio: false };
    if (token !== this.openToken) throw new CameraSupersededError();
    try {
      return await media.getUserMedia(constraints);
    } catch (e) {
      // 다른 탭이 막 닫혔거나 카메라가 깨어나는 중이면 한 박자 뒤에는 열린다
      const busy = e instanceof DOMException && (e.name === 'NotReadableError' || e.name === 'AbortError');
      if (!busy || token !== this.openToken) throw e;
      await new Promise((r) => window.setTimeout(r, 700));
      return media.getUserMedia(constraints);
    }
  }
}

function makeVideo(): HTMLVideoElement {
  const v = document.createElement('video');
  v.muted = true;
  v.playsInline = true;
  v.autoplay = true;
  return v;
}

function showStream(v: HTMLVideoElement, stream: MediaStream | null): void {
  v.srcObject = stream;
  if (stream !== null) void v.play().catch(() => undefined);
}

function stopStream(stream: MediaStream | null): void {
  stream?.getTracks().forEach((t) => t.stop());
}

function deviceIdOf(stream: MediaStream | null): string {
  return stream?.getVideoTracks()[0]?.getSettings().deviceId ?? '';
}
