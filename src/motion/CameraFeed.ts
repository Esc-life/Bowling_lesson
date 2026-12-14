/**
 * 웹캠 한 대. Teachable Machine 학습 화면과 똑같이 잘라서 넘긴다.
 *
 * Teachable Machine 웹사이트는 웹캠 영상을 가운데 정사각형으로 자르고
 * 좌우를 뒤집어(거울) 학습한다. 같은 모양으로 넣어야 학습 때의 정확도가
 * 나온다 — 특히 측면 카메라는 백스윙 방향이 좌우로 갈리므로 거울 여부가
 * 결과를 바꾼다.
 *
 * 그래서 인식 범위도 카메라 화면 가운데 정사각형뿐이다. 정면 카메라는
 * 학생이 양 끝에 섰을 때도 이 정사각형 안에 들어오게 놓아야 한다.
 */

/** 분류기에 넘기는 정사각형 크기 (px). PoseNet이 어차피 다시 줄인다 */
export const FEED_SIZE = 320;

export type CameraInfo = { deviceId: string; label: string };

/**
 * 연결된 카메라 목록.
 *
 * 브라우저는 카메라 권한을 한 번 받기 전에는 이름(label)을 비워서 준다.
 * 이름이 비어 있으면 잠깐 아무 카메라나 열어 권한을 받은 뒤 다시 묻는다.
 */
export async function listCameras(): Promise<CameraInfo[]> {
  if (navigator.mediaDevices === undefined) {
    throw new Error('이 브라우저는 카메라를 쓸 수 없어요. 크롬에서 https 주소로 열어 주세요.');
  }
  let devices = await navigator.mediaDevices.enumerateDevices();
  if (devices.some((d) => d.kind === 'videoinput' && d.label === '')) {
    const probe = await navigator.mediaDevices.getUserMedia({ video: true });
    probe.getTracks().forEach((t) => t.stop());
    devices = await navigator.mediaDevices.enumerateDevices();
  }
  return devices
    .filter((d) => d.kind === 'videoinput')
    .map((d, i) => ({ deviceId: d.deviceId, label: d.label || `카메라 ${i + 1}` }));
}

export class CameraFeed {
  readonly video: HTMLVideoElement;
  /** 잘라 낸 정사각형 장면 (분류기 입력이자 미리보기) */
  readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private stream: MediaStream | null = null;

  constructor(private readonly mirror = true) {
    this.video = document.createElement('video');
    this.video.muted = true;
    this.video.playsInline = true;
    this.video.autoplay = true;
    this.canvas = document.createElement('canvas');
    this.canvas.width = this.canvas.height = FEED_SIZE;
    const ctx = this.canvas.getContext('2d', { willReadFrequently: true });
    if (ctx === null) throw new Error('캔버스를 만들 수 없어요.');
    this.ctx = ctx;
  }

  get isOpen(): boolean {
    return this.stream !== null;
  }

  /**
   * 카메라를 연다. 640×480이면 충분하다 — 해상도를 높이면 USB 대역폭을
   * 더 먹어, 웹캠 두 대를 한 허브에 꽂았을 때 한 대가 안 켜질 수 있다.
   */
  async open(deviceId: string): Promise<void> {
    this.close();
    const video: MediaTrackConstraints = { width: { ideal: 640 }, height: { ideal: 480 } };
    if (deviceId !== '') video.deviceId = { exact: deviceId };
    this.stream = await navigator.mediaDevices.getUserMedia({ video, audio: false });
    this.video.srcObject = this.stream;
    await this.video.play();
  }

  close(): void {
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.video.srcObject = null;
  }

  /** 지금 장면을 정사각형 캔버스에 담는다. 영상이 아직 없으면 false */
  grab(): boolean {
    const w = this.video.videoWidth;
    const h = this.video.videoHeight;
    if (w === 0 || h === 0) return false;
    const size = FEED_SIZE;
    const scale = size / Math.min(w, h);
    const sw = w * scale;
    const sh = h * scale;
    const ctx = this.ctx;
    ctx.save();
    if (this.mirror) {
      ctx.translate(size, 0);
      ctx.scale(-1, 1);
    }
    ctx.drawImage(this.video, (size - sw) / 2, (size - sh) / 2, sw, sh);
    ctx.restore();
    return true;
  }
}
