import { describe, expect, it } from 'vitest';
import { DIFFICULTY, MOTION, THROW } from '../config';
import {
  applyDeadZone,
  gestureToThrow,
  PoseGesture,
  standDeltaToWorld,
  type PoseFrame,
  type PosePoint,
} from './PoseGesture';

// 어깨: y 0.4, 왼쪽 x 0.4 / 오른쪽 x 0.6 → 어깨너비 0.2
// 준비선(팔 내림) y = 0.4 + 1.0 × 0.2 = 0.6, 던지는 선 y = 0.4
const SHOULDER_Y = 0.4;
const DOWN_Y = 0.75;
const MID_Y = 0.5;
const UP_Y = 0.38;

const pt = (x: number, y: number, visibility = 1): PosePoint => ({ x, y, visibility });

type FrameOpts = {
  shift?: number;
  leftWrist?: PosePoint;
  rightWrist?: PosePoint;
  /** 화면 오른쪽 어깨를 이만큼 내린다 (y +) */
  tilt?: number;
  shoulderVisibility?: number;
  shoulderGap?: number;
};

function frame(t: number, o: FrameOpts = {}): PoseFrame {
  const shift = o.shift ?? 0;
  const gap = o.shoulderGap ?? 0.1;
  const tilt = o.tilt ?? 0;
  const vis = o.shoulderVisibility ?? 1;
  return {
    t,
    leftShoulder: pt(0.5 - gap + shift, SHOULDER_Y - tilt / 2, vis),
    rightShoulder: pt(0.5 + gap + shift, SHOULDER_Y + tilt / 2, vis),
    leftWrist: o.leftWrist ?? pt(0.4 + shift, DOWN_Y),
    rightWrist: o.rightWrist ?? pt(0.6 + shift, DOWN_Y),
  };
}

/** 결정적으로 테스트하려고 평활을 끈다 */
const make = (): PoseGesture => new PoseGesture({ smoothing: 1 });

/** 두 팔을 내린 채로 0~300ms 서 있게 한다 (준비 완료) */
function armBoth(g: PoseGesture, until = 300, o: FrameOpts = {}): void {
  for (let t = 0; t <= until; t += 50) g.update(frame(t, o));
}

describe('PoseGesture — 사람 찾기', () => {
  it('자세가 없으면 noPerson', () => {
    expect(make().update(null).status).toBe('noPerson');
  });

  it('어깨가 잘 안 보이면 noPerson', () => {
    expect(make().update(frame(0, { shoulderVisibility: 0.2 })).status).toBe('noPerson');
  });

  it('어깨너비가 너무 작으면(멀리 섬) tooFar', () => {
    expect(make().update(frame(0, { shoulderGap: 0.02 })).status).toBe('tooFar');
  });
});

describe('PoseGesture — 준비', () => {
  it('팔을 내리고 잠깐 기다려야 ready가 된다', () => {
    const g = make();
    expect(g.update(frame(0)).status).toBe('armUp');
    expect(g.update(frame(MOTION.readyHoldMs - 10)).status).toBe('armUp');
    expect(g.update(frame(MOTION.readyHoldMs + 10)).status).toBe('ready');
  });

  it('손목이 안 보이면(화면 밖) 팔을 내린 것으로 친다', () => {
    const g = make();
    const hidden = pt(0.6, 1.2, 0.1);
    g.update(frame(0, { rightWrist: hidden, leftWrist: hidden }));
    expect(g.update(frame(300, { rightWrist: hidden, leftWrist: hidden })).status).toBe('ready');
  });

  it('준비 없이 손을 들면 던지지 않는다', () => {
    const g = make();
    const out = g.update(frame(0, { rightWrist: pt(0.6, UP_Y) }));
    expect(out.throw).toBeNull();
  });
});

describe('PoseGesture — 던지기', () => {
  it('빠르게 휘두르면 파워 100%', () => {
    const g = make();
    armBoth(g);
    expect(g.update(frame(350, { rightWrist: pt(0.6, MID_Y) })).status).toBe('swinging');
    const out = g.update(frame(300 + MOTION.fastSwingMs, { rightWrist: pt(0.6, UP_Y) }));
    expect(out.throw).not.toBeNull();
    expect(out.throw!.side).toBe('right');
    expect(out.throw!.power).toBeCloseTo(1);
    expect(out.throw!.aim).toBeCloseTo(0);
  });

  it('느리게 휘두르면 파워가 최소값', () => {
    const g = make();
    armBoth(g);
    const out = g.update(frame(300 + MOTION.slowSwingMs, { rightWrist: pt(0.6, UP_Y) }));
    expect(out.throw!.power).toBeCloseTo(MOTION.minPower);
  });

  it('중간 빠르기면 파워도 중간', () => {
    const g = make();
    armBoth(g);
    const mid = (MOTION.fastSwingMs + MOTION.slowSwingMs) / 2;
    const out = g.update(frame(300 + mid, { leftWrist: pt(0.4, UP_Y) }));
    expect(out.throw!.side).toBe('left');
    expect(out.throw!.power).toBeCloseTo((1 + MOTION.minPower) / 2);
  });

  it('어깨까지 못 오고 시간이 지나면 던지지 않고 tooSlow', () => {
    const g = make();
    armBoth(g);
    g.update(frame(600, { rightWrist: pt(0.6, MID_Y) }));
    const out = g.update(frame(300 + MOTION.maxSwingMs + 50, { rightWrist: pt(0.6, MID_Y) }));
    expect(out.throw).toBeNull();
    expect(out.tooSlow).toBe(true);
    // 이어서 어깨까지 올려도 이미 준비가 풀려 던지지 않는다
    expect(g.update(frame(300 + MOTION.maxSwingMs + 100, { rightWrist: pt(0.6, UP_Y) })).throw).toBeNull();
  });

  it('한 번 던지면 다시 팔을 내려야 또 던진다', () => {
    const g = make();
    armBoth(g);
    expect(g.update(frame(500, { rightWrist: pt(0.6, UP_Y) })).throw).not.toBeNull();
    // 팔을 내리지 않고 다른 손을 올려도 안 된다
    expect(g.update(frame(550, { rightWrist: pt(0.6, UP_Y), leftWrist: pt(0.4, UP_Y) })).throw).toBeNull();
    // 다시 내리고 기다리면 또 된다
    for (let t = 600; t <= 1000; t += 50) g.update(frame(t));
    expect(g.update(frame(1200, { rightWrist: pt(0.6, UP_Y) })).throw).not.toBeNull();
  });
});

describe('PoseGesture — 방향', () => {
  const throwWith = (wristX: number): number => {
    const g = make();
    armBoth(g);
    return g.update(frame(500, { rightWrist: pt(wristX, UP_Y) })).throw!.aim;
  };

  it('같은 쪽 어깨 앞에서 놓으면 똑바로', () => {
    expect(throwWith(0.6)).toBeCloseTo(0);
  });

  it('어깨보다 오른쪽에서 놓으면 오른쪽(+) 끝까지', () => {
    expect(throwWith(0.6 + MOTION.fullAimOffset * 0.2)).toBeCloseTo(1);
  });

  it('어깨보다 왼쪽(몸 안쪽)에서 놓으면 왼쪽(-)', () => {
    expect(throwWith(0.6 - MOTION.fullAimOffset * 0.2)).toBeCloseTo(-1);
  });

  it('조금 비뚤어진 건 데드존으로 똑바로 친다', () => {
    expect(throwWith(0.6 + 0.01)).toBe(0);
  });
});

describe('PoseGesture — 회전 (몸 기울기)', () => {
  // 어깨 사이 x 거리 0.2에서 tan(14°) × 0.2 ≈ 0.05만큼 오른쪽 어깨가 내려가면 100%
  const fullTilt = Math.tan((MOTION.fullLeanDeg * Math.PI) / 180) * 0.2;

  it('오른쪽으로 기울이면 lean +', () => {
    const g = make();
    expect(g.update(frame(0, { tilt: fullTilt })).lean).toBeCloseTo(1, 1);
  });

  it('왼쪽으로 기울이면 lean -', () => {
    const g = make();
    expect(g.update(frame(0, { tilt: -fullTilt })).lean).toBeCloseTo(-1, 1);
  });

  it('살짝 기운 건 데드존', () => {
    const g = make();
    expect(g.update(frame(0, { tilt: 0.005 })).lean).toBe(0);
  });

  it('던질 때는 휘두르기 전(팔을 내리고 있던 때)의 기울기를 쓴다', () => {
    const g = make();
    armBoth(g, 300, { tilt: fullTilt });
    // 휘두르면서 몸이 다시 똑바로 서도
    const out = g.update(frame(450, { rightWrist: pt(0.6, UP_Y) }));
    expect(out.throw!.lean).toBeCloseTo(1, 1);
  });
});

describe('PoseGesture — 서는 위치', () => {
  it('옆으로 충분히 움직이면 그만큼 옮기고, 조금은 무시한다', () => {
    const g = make();
    g.update(frame(0));
    expect(g.update(frame(50, { shift: 0.01 })).standDelta).toBe(0);
    const out = g.update(frame(100, { shift: 0.06 }));
    expect(out.standDelta).toBeCloseTo(0.06 / MOTION.standFullFraction);
    // 옮긴 뒤에는 새 자리가 기준
    expect(g.update(frame(150, { shift: 0.06 })).standDelta).toBe(0);
  });

  it('왼쪽으로 움직이면 -', () => {
    const g = make();
    g.update(frame(0));
    expect(g.update(frame(50, { shift: -0.06 })).standDelta).toBeLessThan(0);
  });

  it('휘두르는 동안에는 몸이 움직여도 서는 위치를 옮기지 않는다', () => {
    const g = make();
    armBoth(g);
    const out = g.update(frame(400, { shift: 0.06, rightWrist: pt(0.66, MID_Y) }));
    expect(out.status).toBe('swinging');
    expect(out.standDelta).toBe(0);
  });
});

describe('gestureToThrow / standDeltaToWorld', () => {
  it('화면 오른쪽 조준은 게임 각도 음수, 오른쪽 기울기는 회전 양수', () => {
    const v = gestureToThrow({ power: 0.5, aim: 1, lean: 1 }, 'normal');
    const maxAngle = (THROW.maxAngleDeg * Math.PI) / 180;
    expect(v.power).toBe(0.5);
    expect(v.angle).toBeCloseTo(-maxAngle);
    expect(v.spin).toBeCloseTo(THROW.maxSpin);
  });

  it('난이도 배율을 따른다', () => {
    const v = gestureToThrow({ power: 1, aim: -1, lean: -1 }, 'easy');
    const maxAngle = (THROW.maxAngleDeg * Math.PI) / 180;
    expect(v.angle).toBeCloseTo(maxAngle * DIFFICULTY.easy.angle);
    expect(v.spin).toBeCloseTo(-THROW.maxSpin * DIFFICULTY.easy.spin);
  });

  it('화면 오른쪽으로 옮기면 월드 x는 줄어든다', () => {
    expect(standDeltaToWorld(0.5)).toBeCloseTo(-THROW.maxStartX / 2);
    expect(standDeltaToWorld(-1)).toBeCloseTo(THROW.maxStartX);
  });
});

describe('applyDeadZone', () => {
  it('데드존 안은 0, 밖은 0~1로 다시 편다', () => {
    expect(applyDeadZone(0.1, 0.2)).toBe(0);
    expect(applyDeadZone(1, 0.2)).toBe(1);
    expect(applyDeadZone(-0.6, 0.2)).toBeCloseTo(-0.5);
  });
});
