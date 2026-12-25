/**
 * 붙여 넣은 글 → Teachable Machine 모델 폴더 주소.
 *
 * 설정에서 가장 자주 틀리는 곳이라, 틀렸을 때 무엇을 해야 하는지까지 알려 준다.
 * 공유 링크 대신 학습 화면 주소를 넣거나, 업로드를 안 해서 주소 자리에 `[...]`가
 * 그대로 있거나, 예시 코드를 통째로 복사해 오는 경우를 모두 받아 준다.
 */

export type ModelUrlResult = { ok: true; url: string } | { ok: false; reason: string };

const TM_HOST = 'teachablemachine.withgoogle.com';
const HOW_TO_GET = 'Teachable Machine에서 "모델 내보내기"를 눌러 업로드하면 나오는 공유 링크를 복사해 주세요';

export function parseModelUrl(input: string): ModelUrlResult {
  const text = input.trim();
  if (text === '') return { ok: false, reason: '모델 링크를 넣어 주세요' };

  // 예시 코드를 통째로 붙여 넣어도 그 안의 공유 링크를 찾아낸다
  const shared = /teachablemachine\.withgoogle\.com\/models\/([\w-]+)/i.exec(text);
  if (shared !== null) return { ok: true, url: `https://${TM_HOST}/models/${shared[1]!}/` };

  if (/teachablemachine\.withgoogle\.com\/models\//i.test(text)) {
    return { ok: false, reason: `아직 업로드하지 않은 링크예요. ${HOW_TO_GET}` };
  }
  if (/teachablemachine\.withgoogle\.com/i.test(text) || /drive\.google\.com/i.test(text)) {
    return { ok: false, reason: `모델 링크가 아니라 학습 화면(프로젝트) 주소예요. ${HOW_TO_GET}` };
  }

  // 모델을 다른 곳에 올려 둔 경우 — 폴더 주소로 맞춘다
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return { ok: false, reason: `링크 모양이 아니에요. ${HOW_TO_GET}` };
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    return { ok: false, reason: `링크 모양이 아니에요. ${HOW_TO_GET}` };
  }
  const folder = url.pathname.replace(/(model|metadata)\.json$/i, '');
  return { ok: true, url: `${url.origin}${folder.endsWith('/') ? folder : `${folder}/`}` };
}
