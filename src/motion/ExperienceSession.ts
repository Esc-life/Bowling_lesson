/**
 * 체험실 순환 세션 — 한 사람이 2~3프레임을 치고 다음 사람에게 넘긴다.
 *
 * 체험실에는 학생 로그인이 없다. 이름 대신 "3번째 체험자"처럼 순번으로
 * 부르고, 오늘(이 세션) 나온 점수 중 상위 몇 개를 보여 줘 줄 선 학생들의
 * 흥미를 끈다. 페이지를 새로 고치면 사라진다 — 저장할 이유가 없다. 첫 화면에
 * 다녀오는 것만으로는 사라지지 않는다.
 */

export type ExperienceFrames = 2 | 3;

export type ExperienceScore = { visitor: number; score: number };

/** 순위표에 보여 줄 개수 */
export const TOP_COUNT = 5;

export class ExperienceSession {
  private _visitor = 1;
  private scores: ExperienceScore[] = [];

  constructor(readonly frames: ExperienceFrames) {}

  /** 지금 치는 사람의 순번 (1부터) */
  get visitor(): number {
    return this._visitor;
  }

  get visitorName(): string {
    return `${this._visitor}번째 체험자`;
  }

  /**
   * 지금 사람의 점수를 기록하고 순위(1부터)를 돌려준다. 같은 점수면 먼저 친 사람이 위.
   * "처음부터"를 눌러 다시 쳤으면 새 점수가 앞의 것을 대신한다.
   */
  record(score: number): number {
    this.scores = this.scores.filter((s) => s.visitor !== this._visitor);
    this.scores.push({ visitor: this._visitor, score });
    return this.ranking.findIndex((s) => s.visitor === this._visitor) + 1;
  }

  /** 다음 사람으로 */
  next(): void {
    this._visitor += 1;
  }

  /** 점수 높은 순. 동점이면 먼저 친 사람 */
  get ranking(): ExperienceScore[] {
    return [...this.scores].sort((a, b) => b.score - a.score || a.visitor - b.visitor);
  }

  get top(): ExperienceScore[] {
    return this.ranking.slice(0, TOP_COUNT);
  }
}
