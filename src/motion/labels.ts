/**
 * Teachable Machine 클래스 이름 ↔ 볼링 동작 짝짓기.
 *
 * 이름을 한 글자라도 다르게 지으면 인식이 통째로 안 되는데, 현장에서는 왜
 * 안 되는지 알기 어렵다. 그래서 흔한 표기(띄어쓰기, 팔로우스루, 영어)를 스스로
 * 알아보고, 못 알아본 것만 설정 화면에서 고르게 한다.
 */

/** 세 동작에 해당하는 모델의 클래스 이름 */
export type MotionLabels = {
  /** 준비 자세 (푸시어웨이 포함) */
  ready: string;
  backswing: string;
  follow: string;
};

export type MotionStage = keyof MotionLabels;

export const STAGES: readonly MotionStage[] = ['ready', 'backswing', 'follow'];

export const DEFAULT_LABELS: MotionLabels = {
  ready: '준비',
  backswing: '백스윙',
  follow: '팔로스루',
};

/**
 * 이 모양이면 그 동작으로 본다 (띄어쓰기·대소문자는 지우고 비교).
 * 'back'은 통째로 같을 때만 — 배경을 뜻하는 'background'가 걸리면 안 된다.
 */
const PATTERNS: Record<MotionStage, RegExp> = {
  ready: /준비|푸[시쉬]|ready|push|setup/,
  backswing: /[백빽]스[윙잉]|backswing|^back$/,
  follow: /[팔폴]로|팔루|follow/,
};

function squash(s: string): string {
  // 한글이 자모로 풀린 채(NFD) 저장된 이름도 같은 글자로 본다
  return s.normalize('NFC').toLowerCase().replace(/[\s_\-·.]+/g, '');
}

export function sameLabel(a: string, b: string): boolean {
  return squash(a) === squash(b);
}

/**
 * 모델의 클래스 이름들에서 세 동작을 찾는다. 못 찾았거나 후보가 여럿이라
 * 헷갈리면 null — 그때는 사람이 고른다.
 *
 * @param saved 지난번에 고른 이름. 모델에 그대로 있으면 그걸 먼저 쓴다
 */
export function matchLabels(
  classNames: readonly string[],
  saved: Partial<MotionLabels> = {},
): Record<MotionStage, string | null> {
  const result: Record<MotionStage, string | null> = { ready: null, backswing: null, follow: null };
  const used = new Set<string>();
  const take = (stage: MotionStage, name: string | undefined): void => {
    if (name === undefined || used.has(name)) return;
    result[stage] = name;
    used.add(name);
  };

  for (const wanted of [saved, DEFAULT_LABELS]) {
    for (const stage of STAGES) {
      const w = wanted[stage];
      if (result[stage] === null && w !== undefined) take(stage, classNames.find((n) => sameLabel(n, w)));
    }
  }
  for (const stage of STAGES) {
    if (result[stage] !== null) continue;
    const found = classNames.filter((n) => !used.has(n) && PATTERNS[stage].test(squash(n)));
    if (found.length === 1) take(stage, found[0]);
  }
  return result;
}

/** 세 동작을 모두 찾았으면 이름 묶음, 아니면 null */
export function completeLabels(m: Record<MotionStage, string | null>): MotionLabels | null {
  const { ready, backswing, follow } = m;
  if (ready === null || backswing === null || follow === null) return null;
  return { ready, backswing, follow };
}
