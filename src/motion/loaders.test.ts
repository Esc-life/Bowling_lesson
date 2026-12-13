import { describe, expect, it } from 'vitest';
import { cameraErrorMessage, landmarksToFrame } from './loaders';

describe('landmarksToFrame', () => {
  const lm = (x: number, y: number, visibility?: number) =>
    visibility === undefined ? { x, y, z: 0 } : { x, y, z: 0, visibility };

  it('어깨(11,12)·손목(15,16)을 꺼내 거울 화면 좌표로 뒤집는다', () => {
    const pose = Array.from({ length: 33 }, () => lm(0.5, 0.5, 0));
    pose[11] = lm(0.7, 0.4, 0.9); // 사람 왼쪽 어깨 — 원본 영상에서는 오른쪽에 보인다
    pose[12] = lm(0.3, 0.4, 0.8);
    pose[15] = lm(0.75, 0.8);
    pose[16] = lm(0.25, 0.8, 0.2);
    const f = landmarksToFrame(pose, 123);
    expect(f).not.toBeNull();
    expect(f!.t).toBe(123);
    expect(f!.leftShoulder.x).toBeCloseTo(0.3);
    expect(f!.rightShoulder.x).toBeCloseTo(0.7);
    expect(f!.leftWrist.visibility).toBe(1);
    expect(f!.rightWrist.visibility).toBe(0.2);
  });

  it('관절이 모자라면 null', () => {
    expect(landmarksToFrame([lm(0, 0)], 0)).toBeNull();
  });
});

describe('cameraErrorMessage', () => {
  const err = (name: string) => ({ name });
  it('권한 거부·카메라 없음·사용 중을 구분해 안내한다', () => {
    expect(cameraErrorMessage(err('NotAllowedError'))).toContain('허용');
    expect(cameraErrorMessage(err('NotFoundError'))).toContain('찾지 못했어요');
    expect(cameraErrorMessage(err('NotReadableError'))).toContain('다른 프로그램');
    expect(cameraErrorMessage(err('InsecureContext'))).toContain('https://');
  });

  it('모르는 오류도 클릭·터치는 된다고 알려 준다', () => {
    expect(cameraErrorMessage(new Error('x'))).toContain('클릭·터치');
    expect(cameraErrorMessage(null)).toContain('클릭·터치');
  });
});
