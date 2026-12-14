import { describe, expect, it } from 'vitest';
import { THROW } from '../config';
import { MotionMachine, type MotionEvent } from './MotionMachine';
import type { Keypoint, PoseFrame } from './types';

function kp(part: string, x: number, y: number): Keypoint {
  return { part, score: 0.9, position: { x, y } };
}

/** 측면에서 본 팔: 어깨 (100,100), 손목은 deg만큼 들어 올림 */
function arm(deg: number): Keypoint[] {
  const r = (deg * Math.PI) / 180;
  return [kp('rightShoulder', 100, 100), kp('rightWrist', 100 + 60 * Math.sin(r), 100 + 60 * Math.cos(r))];
}

function frame(t: number, label: string | null, keypoints: Keypoint[] = [], p = 0.95): PoseFrame {
  const classes = label === null ? [{ className: '기타', probability: 0.9 }] : [
    { className: label, probability: p },
    { className: '기타', probability: 1 - p },
  ];
  return { classes, keypoints, width: 200, height: 200, t };
}

/** dt 간격으로 같은 자세를 n장 넣고 생긴 이벤트를 모두 모은다 */
function feed(m: MotionMachine, t0: number, n: number, make: (t: number) => PoseFrame, dt = 50): {
  events: MotionEvent[];
  t: number;
} {
  const events: MotionEvent[] = [];
  let t = t0;
  for (let i = 0; i < n; i++) {
    events.push(...m.push(make(t)));
    t += dt;
  }
  return { events, t };
}

function types(events: MotionEvent[]): string[] {
  return events.map((e) => e.type);
}

describe('MotionMachine', () => {
  it('arm() 전에는 아무것도 하지 않는다', () => {
    const m = new MotionMachine();
    expect(m.push(frame(0, '준비'))).toEqual([]);
    expect(m.camera).toBeNull();
  });

  it('준비 → 백스윙 → 팔로스루를 순서대로 하면 던진다', () => {
    const m = new MotionMachine();
    m.arm();
    expect(m.camera).toBe('front');

    let r = feed(m, 0, 15, (t) => frame(t, '준비'));
    expect(types(r.events)).toContain('locked');
    expect(m.camera).toBe('side');

    r = feed(m, r.t, 6, (t) => frame(t, '백스윙', arm(90)));
    expect(types(r.events)).toContain('backswing');

    r = feed(m, r.t, 6, (t) => frame(t, '팔로스루', arm(150)));
    const thrown = r.events.find((e) => e.type === 'throw');
    expect(thrown).toBeDefined();
    expect(m.phase).toBe('thrown');
    expect(m.camera).toBeNull();
  });

  it('준비 자세를 충분히 유지하지 않으면 넘어가지 않는다', () => {
    const m = new MotionMachine();
    m.arm();
    feed(m, 0, 5, (t) => frame(t, '준비')); // 200ms < 600ms
    expect(m.phase).toBe('front');
    expect(m.snapshot.readyProgress).toBeGreaterThan(0);
    expect(m.snapshot.readyProgress).toBeLessThan(1);
  });

  it('확률이 기준보다 낮으면 그 자세로 보지 않는다', () => {
    const m = new MotionMachine();
    m.arm();
    feed(m, 0, 30, (t) => frame(t, '준비', [], 0.6));
    expect(m.phase).toBe('front');
  });

  it('한 프레임 튀는 오인식은 단계를 통과시키지 않는다', () => {
    const m = new MotionMachine();
    m.arm();
    let r = feed(m, 0, 15, (t) => frame(t, '준비'));
    // 기타 / 백스윙 / 기타 ... 번갈아
    r = feed(m, r.t, 10, (t) => frame(t, (t / 50) % 2 === 0 ? '백스윙' : null, arm(90)));
    expect(types(r.events)).not.toContain('backswing');
  });

  it('백스윙 없이 팔로스루를 하면 처음(정면)으로 돌아간다', () => {
    const m = new MotionMachine();
    m.arm();
    let r = feed(m, 0, 15, (t) => frame(t, '준비'));
    r = feed(m, r.t, 6, (t) => frame(t, '팔로스루', arm(150)));
    expect(types(r.events)).toContain('reset');
    expect(m.camera).toBe('front');
  });

  it('측면에서 오래 진전이 없으면 처음으로 돌아간다', () => {
    const m = new MotionMachine();
    m.arm();
    let r = feed(m, 0, 15, (t) => frame(t, '준비'));
    r = feed(m, r.t, 120, (t) => frame(t, null)); // 6초 동안 기타
    expect(types(r.events)).toContain('reset');
    expect(m.phase).toBe('front');
  });

  it('파워는 백스윙 높이로 정해지고, 팔로스루 높이는 세지 않는다', () => {
    const run = (backDeg: number): number => {
      const m = new MotionMachine();
      m.arm();
      let r = feed(m, 0, 15, (t) => frame(t, '준비'));
      r = feed(m, r.t, 6, (t) => frame(t, '백스윙', arm(backDeg)));
      r = feed(m, r.t, 6, (t) => frame(t, '팔로스루', arm(170)));
      const e = r.events.find((x) => x.type === 'throw');
      if (e?.type !== 'throw') throw new Error('던지지 않았다');
      return e.power;
    };
    const low = run(40);
    const high = run(110);
    expect(high).toBeGreaterThan(low);
    expect(high).toBeCloseTo(1);
    expect(low).toBeLessThan(0.5);
  });

  it('정면에서 몸 위치를 따라가다 준비 자세에서 고정한다', () => {
    const m = new MotionMachine();
    m.calibration = { leftX: 0.8, rightX: 0.2 };
    m.arm();
    const hips = (x: number): Keypoint[] => [kp('leftHip', x - 10, 120), kp('rightHip', x + 10, 120)];

    // 왼쪽 끝(이미지 x = 160)에 서 있다
    let r = feed(m, 0, 20, (t) => frame(t, null, hips(160)));
    expect(m.snapshot.startX).toBeCloseTo(THROW.maxStartX, 2);

    // 준비 자세로 고정
    r = feed(m, r.t, 15, (t) => frame(t, '준비', hips(160)));
    const locked = r.events.find((e) => e.type === 'locked');
    expect(locked?.type === 'locked' && locked.startX).toBeCloseTo(THROW.maxStartX, 2);

    // 측면 단계에서는 정면 관절이 들어와도 위치를 바꾸지 않는다 (측면 카메라 영상이므로)
    feed(m, r.t, 3, (t) => frame(t, null, hips(40)));
    expect(m.snapshot.startX).toBeCloseTo(THROW.maxStartX, 2);
  });

  it('보정 전에는 위치를 내지 않는다 (화면 버튼으로 정한 위치를 쓴다)', () => {
    const m = new MotionMachine();
    m.arm();
    const r = feed(m, 0, 15, (t) => frame(t, '준비', [kp('leftHip', 100, 100)]));
    expect(types(r.events)).not.toContain('position');
    const locked = r.events.find((e) => e.type === 'locked');
    expect(locked?.type === 'locked' && locked.startX).toBeNull();
  });

  it('클래스 이름은 대소문자·앞뒤 공백을 따지지 않는다', () => {
    const m = new MotionMachine();
    m.labels = { ready: 'Ready', backswing: 'Back', follow: 'Follow' };
    m.arm();
    feed(m, 0, 15, (t) => frame(t, ' ready '));
    expect(m.phase).toBe('side');
  });

  it('던진 뒤에는 arm()을 다시 불러야 받는다', () => {
    const m = new MotionMachine();
    m.arm();
    let r = feed(m, 0, 15, (t) => frame(t, '준비'));
    r = feed(m, r.t, 6, (t) => frame(t, '백스윙', arm(90)));
    r = feed(m, r.t, 6, (t) => frame(t, '팔로스루', arm(150)));
    expect(feed(m, r.t, 20, (t) => frame(t, '준비')).events).toEqual([]);
    m.arm();
    expect(m.phase).toBe('front');
  });
});
