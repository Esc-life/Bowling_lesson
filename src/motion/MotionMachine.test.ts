import { describe, expect, it } from 'vitest';
import { Hold, MotionMachine, type MotionEvent } from './MotionMachine';
import type { Keypoint, PoseFrame } from './types';

/** 이미지 200×200. 던지는 자리는 x=100 (0.5) */
const SIZE = 200;

type Pose = {
  /** 분류 결과. null이면 '기타' */
  label?: string | null;
  p?: number;
  /** 엉덩이 가운데 x (px). null이면 사람이 안 보인다 */
  x?: number | null;
  /** 던지는 팔(오른손)이 올라간 각도. + = 몸 뒤로, - = 몸 앞으로 (화면에서는 오른쪽, 왼쪽) */
  arm?: number;
  /** 반대 팔. 함께 주면 '앞'이 어느 쪽인지 알 수 있다 */
  other?: number;
};

/** 두 손을 모아 앞으로 내민 준비 자세 — 관절까지 다 보인다 */
const READY: Pose = { label: '준비', arm: -55, other: -55 };

function kp(part: string, x: number, y: number): Keypoint {
  return { part, score: 0.9, position: { x, y } };
}

function frame(t: number, { label = null, p = 0.95, x = 100, arm, other }: Pose): PoseFrame {
  const classes =
    label === null
      ? [{ className: '기타', probability: 0.95 }]
      : [
          { className: label, probability: p },
          { className: '기타', probability: 1 - p },
        ];
  const keypoints: Keypoint[] = [];
  if (x !== null) keypoints.push(kp('leftHip', x + 10, 120), kp('rightHip', x - 10, 120));
  // 거울 영상이라 학생의 오른팔은 left… 로 온다. 대각선 카메라에서 앞뒤 움직임은 60%로 보인다
  const reach = (part: string, x0: number, deg: number): void => {
    const r = (deg * Math.PI) / 180;
    keypoints.push(kp(`${part}Shoulder`, x0, 60), kp(`${part}Wrist`, x0 + 0.6 * 50 * Math.sin(r), 60 + 50 * Math.cos(r)));
  };
  if (arm !== undefined) reach('left', 110, arm);
  if (other !== undefined) reach('right', 90, other);
  return { classes, keypoints, width: SIZE, height: SIZE, t };
}

/** 시간이 흐르는 동안 자세를 차례로 넣어 보는 도우미 */
class Actor {
  t = 1000;
  readonly events: MotionEvent[] = [];

  constructor(
    readonly m = new MotionMachine(),
    /** 장면 간격 (ms) */
    readonly dt = 50,
  ) {
    m.arm();
  }

  /** ms 동안 같은 자세를 한다. 그동안 생긴 사건을 돌려준다 */
  hold(ms: number, pose: Pose): MotionEvent[] {
    const from = this.events.length;
    for (const end = this.t + ms; this.t < end; this.t += this.dt) {
      this.events.push(...this.m.push(frame(this.t, pose)));
    }
    return this.events.slice(from);
  }

  /** 준비 → 백스윙 → 팔로스루. 던졌으면 그 파워 */
  throwBall(back = 90, follow = 130): number | null {
    this.hold(900, { label: '준비' });
    this.hold(300, { label: '백스윙', arm: back });
    this.hold(150, {});
    const e = this.hold(300, { label: '팔로스루', arm: follow }).find((x) => x.type === 'throw');
    return e?.type === 'throw' ? e.power : null;
  }
}

function types(events: readonly MotionEvent[]): string[] {
  return events.map((e) => e.type);
}

function steps(events: readonly MotionEvent[]): string[] {
  return events.flatMap((e) => (e.type === 'step' ? [e.direction] : []));
}

describe('MotionMachine — 던지기', () => {
  it('arm() 전에는 아무것도 하지 않는다', () => {
    const m = new MotionMachine();
    expect(m.push(frame(0, { label: '준비' }))).toEqual([]);
    expect(m.isWatching).toBe(false);
  });

  it('준비 → 백스윙 → 팔로스루를 순서대로 하면 한 번 던진다', () => {
    const a = new Actor();
    a.hold(900, { label: '준비' });
    expect(a.m.phase).toBe('swing');
    a.hold(300, { label: '백스윙', arm: 90 });
    expect(a.m.snapshot.backswingDone).toBe(true);
    a.hold(300, { label: '팔로스루', arm: 130 });
    expect(types(a.events)).toEqual(['locked', 'backswing', 'throw']);
    expect(a.m.phase).toBe('thrown');
    expect(a.m.isWatching).toBe(false);
  });

  it.each([30, 100, 200, 300])('장면 간격이 %ims여도 던질 수 있다', (dt) => {
    const a = new Actor(new MotionMachine(), dt);
    a.hold(1500, { label: '준비' });
    a.hold(700, { label: '백스윙', arm: 90 });
    a.hold(700, { label: '팔로스루', arm: 130 });
    expect(types(a.events)).toEqual(['locked', 'backswing', 'throw']);
  });

  it('준비 자세를 충분히 유지하지 않으면 넘어가지 않는다', () => {
    const a = new Actor();
    a.hold(300, { label: '준비' });
    expect(a.m.phase).toBe('aim');
    expect(a.m.snapshot.readyProgress).toBeGreaterThan(0);
    expect(a.m.snapshot.readyProgress).toBeLessThan(1);
    expect(a.hold(1000, {})).toEqual([]);
    expect(a.m.snapshot.readyProgress).toBe(0);
  });

  it('확률이 기준보다 낮으면 그 자세로 보지 않는다', () => {
    const a = new Actor();
    a.hold(2000, { label: '준비', p: 0.6 });
    expect(a.m.phase).toBe('aim');
  });

  it('인식이 한 장면씩 튀어도 준비 자세를 이어서 센다', () => {
    const a = new Actor();
    for (let i = 0; i < 8; i++) {
      a.hold(150, { label: '준비' });
      a.hold(50, {});
    }
    expect(a.m.phase).toBe('swing');
  });

  it('한 장면 튀는 오인식은 단계를 통과시키지 않는다', () => {
    const a = new Actor();
    a.hold(900, { label: '준비' });
    for (let i = 0; i < 5; i++) {
      a.hold(50, { label: '백스윙', arm: 90 });
      a.hold(150, {});
    }
    expect(types(a.events)).not.toContain('backswing');
  });

  it('백스윙 전에 나온 팔로스루는 못 본 척한다 — 백스윙부터 해야 던진다', () => {
    const a = new Actor();
    a.hold(900, { label: '준비' });
    expect(a.hold(500, { label: '팔로스루', arm: 150 })).toEqual([]);
    expect(a.m.phase).toBe('swing');
    a.hold(300, { label: '백스윙', arm: 90 });
    a.hold(300, { label: '팔로스루', arm: 130 });
    expect(types(a.events)).toEqual(['locked', 'backswing', 'throw']);
  });

  it('백스윙 뒤에 다시 준비 자세로 돌아오면 백스윙부터 다시 본다', () => {
    const a = new Actor();
    a.hold(900, { label: '준비' });
    a.hold(300, { label: '백스윙', arm: 90 });
    a.hold(900, { label: '준비' });
    expect(a.m.snapshot.backswingDone).toBe(false);
    expect(types(a.hold(300, { label: '팔로스루', arm: 130 }))).not.toContain('throw');
  });

  it('준비 자세로 오래 겨누는 동안은 재촉하지 않고, 풀고 나서 시간이 지나면 처음으로 돌아간다', () => {
    const a = new Actor();
    a.hold(9000, { label: '준비' });
    expect(types(a.events)).toEqual(['locked']);
    a.hold(5500, {});
    expect(types(a.events)).toEqual(['locked', 'reset']);
    expect(a.m.phase).toBe('aim');
  });

  it('사람이 안 보이면 자세를 세지 않는다', () => {
    const a = new Actor();
    a.hold(3000, { label: '준비', x: null });
    expect(a.m.phase).toBe('aim');

    // 준비까지 하고 자리를 떠난 뒤 빈 화면이 백스윙·팔로스루로 읽혀도 던지지 않는다
    a.hold(900, { label: '준비' });
    a.hold(1500, { x: null });
    a.hold(500, { label: '백스윙', x: null });
    a.hold(500, { label: '팔로스루', x: null });
    expect(types(a.events)).not.toContain('throw');
  });

  it('던진 뒤에는 arm()을 다시 불러야 받는다', () => {
    const a = new Actor();
    expect(a.throwBall()).not.toBeNull();
    expect(a.hold(2000, { label: '준비' })).toEqual([]);
    a.m.arm();
    expect(a.throwBall()).not.toBeNull();
  });

  it('클래스 이름은 띄어쓰기와 대소문자를 따지지 않는다', () => {
    const a = new Actor();
    a.m.labels = { ready: 'Ready', backswing: 'Back Swing', follow: 'Follow' };
    a.hold(900, { label: ' ready ' });
    a.hold(300, { label: 'backswing', arm: 90 });
    a.hold(300, { label: 'FOLLOW', arm: 130 });
    expect(types(a.events)).toEqual(['locked', 'backswing', 'throw']);
  });
});

describe('MotionMachine — 세기', () => {
  it('백스윙이 높을수록 세다', () => {
    const low = new Actor().throwBall(40, 80)!;
    const mid = new Actor().throwBall(65, 80)!;
    const high = new Actor().throwBall(95, 80)!;
    expect(low).toBeLessThan(0.5);
    expect(mid).toBeGreaterThan(low);
    expect(high).toBeCloseTo(1);
  });

  it('백스윙이 몸에 가려 낮게 읽혀도 팔로스루가 높으면 세게 나간다', () => {
    expect(new Actor().throwBall(10, 150)!).toBeGreaterThan(0.8);
    expect(new Actor().throwBall(10, 80)!).toBeCloseTo(0.3);
  });

  it('한 장면 잘못 읽은 팔은 세기를 바꾸지 않는다', () => {
    const a = new Actor();
    a.hold(900, { label: '준비' });
    a.hold(150, { label: '백스윙', arm: 40 });
    a.hold(50, { label: '백스윙', arm: 170 }); // 사람 어깨로는 뒤로 이만큼 못 든다
    a.hold(150, { label: '백스윙', arm: 40 });
    const e = a.hold(300, { label: '팔로스루', arm: 80 }).find((x) => x.type === 'throw');
    expect(e?.type === 'throw' && e.power).toBeLessThan(0.5);
  });

  it('팔로스루에서 팔이 안 보이면 적어도 중간 세기로 던진다', () => {
    const a = new Actor();
    a.hold(900, { label: '준비' });
    a.hold(300, { label: '백스윙', arm: 10 });
    const e = a.hold(300, { label: '팔로스루' }).find((x) => x.type === 'throw');
    expect(e).toEqual({ type: 'throw', power: 0.6 });
  });

  it('팔을 한 번도 못 쟀으면 중간 세기로 던진다', () => {
    const a = new Actor();
    a.hold(900, { label: '준비' });
    a.hold(300, { label: '백스윙' });
    const e = a.hold(300, { label: '팔로스루' }).find((x) => x.type === 'throw');
    expect(e).toEqual({ type: 'throw', power: 0.6 });
  });
});

describe('MotionMachine — 관절로 알아보기', () => {
  it('분류 확률이 모자라도 팔이 뒤로 갔다가 앞으로 높이 올라가면 던진다', () => {
    const a = new Actor();
    a.hold(900, READY);
    a.hold(300, { arm: 70 });
    a.hold(150, { arm: 0 });
    const e = a.hold(500, { arm: -120 }).find((x) => x.type === 'throw');
    expect(types(a.events)).toEqual(['locked', 'backswing', 'throw']);
    expect(e?.type === 'throw' && e.power).toBeCloseTo(0.3 + (0.7 * 45) / 70);
  });

  it('카메라를 반대쪽(왼쪽 앞)에 놓아도 앞뒤를 가린다', () => {
    const a = new Actor();
    a.hold(900, { label: '준비', arm: 55, other: 55 });
    a.hold(300, { arm: -70 });
    a.hold(500, { arm: 120 });
    expect(types(a.events)).toEqual(['locked', 'backswing', 'throw']);
  });

  it('걸으며 흔드는 팔이나 준비 자세를 내리는 팔은 던지기가 아니다', () => {
    const a = new Actor();
    a.hold(900, READY);
    for (let i = 0; i < 4; i++) {
      a.hold(300, { arm: 30 });
      a.hold(300, { arm: -30 });
    }
    a.hold(600, { arm: -60 });
    expect(types(a.events)).toEqual(['locked']);
  });

  it('백스윙 없이 팔만 앞으로 들면 던지지 않는다', () => {
    const a = new Actor();
    a.hold(900, READY);
    a.hold(1000, { arm: -130 });
    expect(types(a.events)).toEqual(['locked']);
  });

  it('팔이 뒤에 있는데 팔로스루라고 하면 믿지 않는다', () => {
    const a = new Actor();
    a.hold(900, READY);
    a.hold(300, { label: '백스윙', arm: 70 });
    expect(types(a.hold(500, { label: '팔로스루', arm: 75 }))).not.toContain('throw');
    expect(types(a.hold(500, { label: '팔로스루', arm: -120 }))).toEqual(['throw']);
  });

  it('던지는 팔이 카메라 반대쪽(왼손잡이)이라 백스윙이 가려져도 던질 수 있다', () => {
    const a = new Actor();
    a.m.hand = 'left';
    a.hold(900, { ...READY, label: null });
    a.hold(600, { arm: 20, other: 8 }); // 왼팔이 몸 뒤로 가 잘 안 보인다
    a.hold(500, { arm: 20, other: -125 });
    expect(types(a.events)).toEqual(['locked', 'backswing', 'throw']);
  });

  it('팔을 내렸다가 다시 두 손을 모아 높이 내밀어도 팔로스루로 세지 않는다', () => {
    const a = new Actor();
    a.m.hand = 'left';
    a.hold(900, { ...READY, label: null });
    a.hold(400, { arm: 10, other: 10 });
    a.hold(1500, { arm: -75, other: -75 });
    expect(types(a.events)).not.toContain('throw');
    // 겨누기를 다시 시작했으니 이제 제대로 던지면 던져진다
    a.hold(600, { arm: 20, other: 8 });
    a.hold(500, { arm: 20, other: -125 });
    expect(types(a.events)).toContain('throw');
  });

  it('팔이 뒤로 간 것을 봤으면, 앞으로 올린 팔은 두 손이 모여 보여도 던진 것이다', () => {
    const a = new Actor();
    a.hold(900, { ...READY, label: null });
    a.hold(300, { arm: 70, other: -30 });
    a.hold(300, { arm: -75, other: -75 });
    expect(types(a.events)).toEqual(['locked', 'backswing', 'throw']);
  });

  it('느린 PC(초당 5장)에서 백스윙이 한 장면에만 잡혀도 알아본다', () => {
    const a = new Actor(new MotionMachine(), 200);
    a.hold(1400, READY);
    a.hold(200, { arm: 70 });
    a.hold(200, { arm: 0 });
    a.hold(800, { arm: -120 });
    expect(types(a.events)).toEqual(['locked', 'backswing', 'throw']);
  });

  it('두 손이 어느 쪽으로도 안 나가 있으면(정면 카메라) 분류만 믿는다', () => {
    const a = new Actor();
    a.hold(900, { label: '준비', arm: 5, other: -5 });
    a.hold(1000, { arm: 70 });
    expect(types(a.events)).toEqual(['locked']);
  });

  it('찍은 사람과 키가 달라 모델이 하나도 못 알아봐도 관절만으로 던질 수 있다', () => {
    const a = new Actor();
    a.hold(900, { ...READY, label: null });
    a.hold(300, { arm: 70, other: -30 });
    a.hold(500, { arm: -120, other: 20 });
    expect(types(a.events)).toEqual(['locked', 'backswing', 'throw']);
  });

  it('서 있기, 옆으로 벌린 팔, 앞으로 나란히 모으지 않은 손은 준비 자세가 아니다', () => {
    const a = new Actor();
    a.hold(1500, { arm: 5, other: -5 });
    a.hold(1500, { arm: 60, other: -60 });
    a.hold(1500, { arm: -20, other: -20 });
    expect(types(a.events)).toEqual([]);
  });

  it('useJoints를 끄면 분류만 인정한다', () => {
    const m = new MotionMachine();
    m.tuning = { ...m.tuning, useJoints: false };
    const a = new Actor(m);
    a.hold(900, { ...READY, label: null });
    expect(a.events).toEqual([]);
    a.hold(900, READY);
    a.hold(500, { arm: 70 });
    expect(types(a.events)).toEqual(['locked']);
    a.hold(300, { label: '백스윙', arm: 70 });
    a.hold(300, { label: '팔로스루', arm: -120 });
    expect(types(a.events)).toEqual(['locked', 'backswing', 'throw']);
  });

  it('팔로스루에서 팔이 올라가는 중이면 꼭대기까지 보고 세기를 정한다', () => {
    const a = new Actor();
    a.hold(900, READY);
    a.hold(300, { label: '백스윙', arm: 20 });
    for (const deg of [95, 110, 125, 140]) a.hold(50, { label: '팔로스루', arm: -deg });
    const e = a.hold(200, { label: '팔로스루', arm: -140 }).find((x) => x.type === 'throw');
    expect(e?.type === 'throw' && e.power).toBeCloseTo(0.3 + (0.7 * 60) / 90);
  });
});

describe('MotionMachine — 서는 위치', () => {
  it('가운데에 섰다가 옆으로 비켜서 있으면 그 방향으로 일정 간격마다 한 칸씩 옮긴다', () => {
    const a = new Actor();
    a.hold(500, {});
    // 0.3초 뒤 첫 칸, 그 뒤 0.6초마다 — 2초면 3칸
    expect(steps(a.hold(2000, { x: 50 }))).toEqual(['left', 'left', 'left']);
    expect(steps(a.hold(2000, { x: 100 }))).toEqual([]);
    expect(steps(a.hold(1000, { x: 150 }))).toEqual(['right', 'right']);
  });

  it('느린 PC에서도 한 번에 몰아서 옮기지 않는다', () => {
    const a = new Actor(new MotionMachine(), 500);
    a.hold(1500, {});
    expect(steps(a.hold(3000, { x: 50 })).length).toBeLessThanOrEqual(4);
  });

  it('가운데에 선 적이 없으면 옮기지 않는다 (걸어 들어오는 사람, 던지고 앞으로 나온 사람)', () => {
    const a = new Actor();
    expect(steps(a.hold(3000, { x: 40 }))).toEqual([]);
    a.hold(150, { x: 100 }); // 가운데를 스쳐 지나간다
    expect(steps(a.hold(2000, { x: 160 }))).toEqual([]);
  });

  it('화면 밖으로 나간 사람은 더 밀지 못한다', () => {
    const a = new Actor();
    a.hold(500, {});
    a.hold(400, { x: 40 });
    expect(steps(a.hold(3000, { x: null }))).toEqual([]);
    // 나갔다 온 다음에는 가운데부터 다시 선다
    expect(steps(a.hold(2000, { x: 40 }))).toEqual([]);
  });

  it('옆에서 취한 준비 자세는 세지 않는다 — 가운데로 돌아와야 던진다', () => {
    const a = new Actor();
    a.hold(500, {});
    a.hold(2500, { label: '준비', x: 40 });
    expect(a.m.phase).toBe('aim');
    a.hold(900, { label: '준비', x: 100 });
    expect(a.m.phase).toBe('swing');
  });

  it('준비해 놓고 마음을 바꿔 옆으로 비켜서면 위치부터 다시 정한다', () => {
    const a = new Actor();
    a.hold(900, { label: '준비' });
    // 던지고 앞으로 나와 선 것과 헷갈리지 않게, 던지는 자리로 돌아온 다음부터 옮긴다
    expect(steps(a.hold(3000, { x: 40 }))).toEqual([]);
    expect(a.m.phase).toBe('aim');
    a.hold(600, { x: 100 });
    expect(steps(a.hold(1000, { x: 40 }))).toEqual(['left', 'left']);
  });

  it('던진 것을 못 알아봤을 때, 한 걸음 앞에 서 있다고 위치가 옮겨 가지 않는다', () => {
    const a = new Actor();
    a.hold(900, { label: '준비' });
    expect(steps(a.hold(6000, { x: 60 }))).toEqual([]);
  });

  it('한 걸음 내디디며 던져도 (화면에서는 옆으로 간 것처럼 보인다) 그대로 던져진다', () => {
    const a = new Actor();
    a.hold(900, { label: '준비' });
    a.hold(700, { x: 65 });
    a.hold(300, { label: '백스윙', arm: 90, x: 60 });
    a.hold(300, { label: '팔로스루', arm: 130, x: 55 });
    expect(types(a.events)).toEqual(['locked', 'backswing', 'throw']);
  });

  it('카메라가 틀어져 바닥 표시가 가운데를 벗어났으면, 거기서 준비 자세를 계속할 때 그 자리로 맞춘다', () => {
    const a = new Actor();
    a.hold(1000, { label: '준비', x: 65 });
    expect(a.m.phase).toBe('aim');
    a.hold(800, { label: '준비', x: 65 });
    expect(a.m.phase).toBe('swing');
    expect(a.m.homeX).toBeCloseTo(0.325);

    // 다음 투구부터는 그 자리가 가운데다
    a.m.arm();
    a.hold(500, { x: 65 });
    expect(steps(a.hold(1000, { x: 100 }))).toEqual(['right', 'right']);
  });

  it('너무 가장자리는 던지는 자리로 삼지 않는다', () => {
    const a = new Actor();
    a.hold(4000, { label: '준비', x: 25 });
    expect(a.m.phase).toBe('aim');
    expect(a.m.homeX).toBe(0.5);
  });
});

describe('Hold', () => {
  it('두 장면이 안 되면 통과시키지 않는다', () => {
    const h = new Hold();
    h.update(true, 0);
    expect(h.passed(0)).toBe(false);
    h.update(true, 100);
    expect(h.passed(100)).toBe(true);
  });

  it('반 넘게 다른 자세였으면 통과시키지 않는다', () => {
    const h = new Hold();
    for (let t = 0; t <= 1000; t += 50) h.update(t % 150 === 0, t);
    expect(h.passed(600)).toBe(false);
  });

  it('화면이 한참 멈췄다 돌아오면 새로 잰다', () => {
    const h = new Hold();
    h.update(true, 0);
    h.update(true, 5000);
    expect(h.passed(100)).toBe(false);
  });
});
