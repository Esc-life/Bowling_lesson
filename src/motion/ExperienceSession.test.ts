import { describe, expect, it } from 'vitest';
import { ExperienceSession } from './ExperienceSession';

describe('ExperienceSession', () => {
  it('순번으로 부르고 다음 사람으로 넘어간다', () => {
    const s = new ExperienceSession(3);
    expect(s.visitorName).toBe('1번째 체험자');
    s.next();
    expect(s.visitor).toBe(2);
  });

  it('점수를 기록하면 순위를 돌려준다. 동점은 먼저 친 사람이 위', () => {
    const s = new ExperienceSession(2);
    expect(s.record(30)).toBe(1);
    s.next();
    expect(s.record(45)).toBe(1);
    s.next();
    expect(s.record(30)).toBe(3);
    expect(s.ranking.map((r) => r.visitor)).toEqual([2, 1, 3]);
  });

  it('처음부터 다시 친 사람은 새 점수로 바뀐다', () => {
    const s = new ExperienceSession(2);
    s.record(30);
    expect(s.record(12)).toBe(1);
    expect(s.ranking).toEqual([{ visitor: 1, score: 12 }]);
  });

  it('순위표는 5명까지', () => {
    const s = new ExperienceSession(3);
    for (let i = 0; i < 8; i++) {
      s.record(i * 10);
      s.next();
    }
    expect(s.top).toHaveLength(5);
    expect(s.top[0]!.score).toBe(70);
  });
});
