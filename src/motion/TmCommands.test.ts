import { describe, expect, it } from 'vitest';
import { DIFFICULTY, MOTION, THROW } from '../config';
import {
  applyTmCommand,
  describeClasses,
  initialTmAim,
  normalizeTmUrl,
  parseClassName,
  TmCommandGate,
  tmAimToThrow,
  type TmCommand,
} from './TmCommands';

describe('parseClassName', () => {
  const cases: [string, TmCommand | null][] = [
    ['던지기', 'throw'],
    ['공 굴리기', 'throw'],
    ['Throw', 'throw'],
    ['세게', 'stronger'],
    ['더 강하게!', 'stronger'],
    ['약하게', 'weaker'],
    ['살살', 'weaker'],
    ['왼쪽', 'standLeft'],
    ['오른쪽으로 이동', 'standRight'],
    ['왼쪽 회전', 'spinLeft'],
    ['오른쪽_커브', 'spinRight'],
    ['spin right', 'spinRight'],
    ['방향 왼쪽', 'aimLeft'],
    ['오른쪽 조준', 'aimRight'],
    ['aim-left', 'aimLeft'],
    ['가만히', null],
    ['Class 1', null],
    ['센터', null],
    ['', null],
    ['왼쪽 오른쪽', null],
  ];
  it.each(cases)('"%s" → %s', (name, expected) => {
    expect(parseClassName(name)).toBe(expected);
  });

  it('"휘두르기"는 회전이 아니라 던지기', () => {
    expect(parseClassName('오른팔 휘두르기')).toBe('throw');
  });
});

describe('describeClasses', () => {
  it('클래스마다 명령을 붙인다', () => {
    expect(describeClasses(['가만히', '던지기'])).toEqual([
      { label: '가만히', command: null },
      { label: '던지기', command: 'throw' },
    ]);
  });
});

describe('TmCommandGate', () => {
  const p = (className: string, probability = 0.95) => [
    { className, probability },
    { className: '가만히', probability: 1 - probability },
  ];

  it('같은 자세를 잠깐 유지해야 한 번 실행된다', () => {
    const gate = new TmCommandGate(0.85, 500, 800);
    expect(gate.update(p('세게'), 0)).toBeNull();
    expect(gate.update(p('세게'), 400)).toBeNull();
    expect(gate.update(p('세게'), 500)).toBe('stronger');
    expect(gate.update(p('세게'), 600)).toBeNull();
  });

  it('계속 유지하면 일정 간격으로 반복된다', () => {
    const gate = new TmCommandGate(0.85, 500, 800);
    gate.update(p('왼쪽'), 0);
    expect(gate.update(p('왼쪽'), 500)).toBe('standLeft');
    expect(gate.update(p('왼쪽'), 1200)).toBeNull();
    expect(gate.update(p('왼쪽'), 1300)).toBe('standLeft');
  });

  it('던지기는 반복하지 않는다 — 다른 자세를 했다가 다시 해야 한다', () => {
    const gate = new TmCommandGate(0.85, 500, 800);
    gate.update(p('던지기'), 0);
    expect(gate.update(p('던지기'), 500)).toBe('throw');
    expect(gate.update(p('던지기'), 2000)).toBeNull();
    gate.update(p('가만히'), 2100);
    gate.update(p('던지기'), 2200);
    expect(gate.update(p('던지기'), 2700)).toBe('throw');
  });

  it('확신이 낮으면 아무것도 안 하고 처음부터 센다', () => {
    const gate = new TmCommandGate(0.85, 500, 800);
    gate.update(p('세게'), 0);
    expect(gate.update(p('세게', 0.6), 300)).toBeNull();
    expect(gate.currentClass).toBeNull();
    gate.update(p('세게'), 400);
    expect(gate.update(p('세게'), 800)).toBeNull();
    expect(gate.update(p('세게'), 900)).toBe('stronger');
  });

  it('명령이 없는 클래스(쉬는 자세)는 아무것도 안 한다', () => {
    const gate = new TmCommandGate(0.85, 500, 800);
    gate.update(p('가만히'), 0);
    expect(gate.update(p('가만히'), 1000)).toBeNull();
    expect(gate.currentClass).toBe('가만히');
  });

  it('예측이 비어 있으면 null', () => {
    expect(new TmCommandGate().update([], 0)).toBeNull();
  });
});

describe('applyTmCommand / tmAimToThrow', () => {
  it('처음 값', () => {
    expect(initialTmAim()).toEqual({ power: MOTION.tmStartPower, aimStep: 0, spinStep: 0 });
  });

  it('세게·약하게는 범위 안에서만 바뀐다', () => {
    let aim = initialTmAim();
    for (let i = 0; i < 20; i++) aim = applyTmCommand(aim, 'stronger');
    expect(aim.power).toBe(1);
    for (let i = 0; i < 20; i++) aim = applyTmCommand(aim, 'weaker');
    expect(aim.power).toBe(MOTION.minPower);
  });

  it('방향·회전은 ±단계 안에서만 바뀐다', () => {
    let aim = initialTmAim();
    for (let i = 0; i < 10; i++) aim = applyTmCommand(aim, 'aimRight');
    for (let i = 0; i < 10; i++) aim = applyTmCommand(aim, 'spinLeft');
    expect(aim.aimStep).toBe(MOTION.tmSteps);
    expect(aim.spinStep).toBe(-MOTION.tmSteps);
  });

  it('서는 위치·던지기는 값을 바꾸지 않는다', () => {
    const aim = initialTmAim();
    expect(applyTmCommand(aim, 'standLeft')).toEqual(aim);
    expect(applyTmCommand(aim, 'throw')).toEqual(aim);
  });

  it('화면 오른쪽 조준은 게임 각도 음수, 오른쪽 회전은 양수', () => {
    const v = tmAimToThrow({ power: 0.7, aimStep: MOTION.tmSteps, spinStep: MOTION.tmSteps }, 'normal');
    expect(v.power).toBe(0.7);
    expect(v.angle).toBeCloseTo(-(THROW.maxAngleDeg * Math.PI) / 180);
    expect(v.spin).toBeCloseTo(THROW.maxSpin);
  });

  it('난이도 배율을 따른다', () => {
    const v = tmAimToThrow({ power: 1, aimStep: -MOTION.tmSteps, spinStep: 0 }, 'hard');
    expect(v.angle).toBeCloseTo(((THROW.maxAngleDeg * Math.PI) / 180) * DIFFICULTY.hard.angle);
    expect(v.spin).toBeCloseTo(0);
  });
});

describe('normalizeTmUrl', () => {
  it('공유 링크를 받아 끝에 / 를 붙여 정리한다', () => {
    expect(normalizeTmUrl(' https://teachablemachine.withgoogle.com/models/AbC_12-x ')).toBe(
      'https://teachablemachine.withgoogle.com/models/AbC_12-x/',
    );
    expect(normalizeTmUrl('https://teachablemachine.withgoogle.com/models/abc/?x=1')).toBe(
      'https://teachablemachine.withgoogle.com/models/abc/',
    );
  });

  it('다른 주소는 받지 않는다', () => {
    expect(normalizeTmUrl('http://teachablemachine.withgoogle.com/models/abc/')).toBeNull();
    expect(normalizeTmUrl('https://example.com/models/abc/')).toBeNull();
    expect(normalizeTmUrl('https://teachablemachine.withgoogle.com.evil.com/models/abc/')).toBeNull();
    expect(normalizeTmUrl('https://teachablemachine.withgoogle.com/models/abc/model.json')).toBeNull();
    expect(normalizeTmUrl('')).toBeNull();
  });
});
