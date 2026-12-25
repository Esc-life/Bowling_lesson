import { describe, expect, it } from 'vitest';
import { parseModelUrl } from './modelUrl';

const BASE = 'https://teachablemachine.withgoogle.com/models/abC_12-x/';

function url(text: string): string | null {
  const r = parseModelUrl(text);
  return r.ok ? r.url : null;
}

function reason(text: string): string {
  const r = parseModelUrl(text);
  return r.ok ? '' : r.reason;
}

describe('parseModelUrl', () => {
  it('공유 링크는 어떤 모양으로 붙여 넣어도 폴더 주소로 맞춘다', () => {
    expect(url(BASE)).toBe(BASE);
    expect(url(BASE.slice(0, -1))).toBe(BASE);
    expect(url(`  ${BASE}model.json \n`)).toBe(BASE);
    expect(url('teachablemachine.withgoogle.com/models/abC_12-x')).toBe(BASE);
    expect(url(`${BASE}?hl=ko#x`)).toBe(BASE);
  });

  it('예시 코드를 통째로 붙여 넣어도 링크를 찾아낸다', () => {
    expect(url(`<script>\n const URL = "${BASE}";\n let model, webcam;`)).toBe(BASE);
  });

  it('업로드 전 자리표시, 학습 화면 주소, 드라이브 주소는 까닭을 알려 준다', () => {
    expect(reason('https://teachablemachine.withgoogle.com/models/[...]')).toContain('아직 업로드하지 않은');
    expect(reason('https://teachablemachine.withgoogle.com/train/pose')).toContain('학습 화면');
    expect(reason('https://drive.google.com/file/d/1/view')).toContain('학습 화면');
    expect(reason('')).toContain('넣어 주세요');
    expect(reason('안녕')).toContain('링크 모양이 아니에요');
    expect(reason('file:///C:/model.json')).toContain('링크 모양이 아니에요');
  });

  it('다른 곳에 올린 모델은 폴더 주소로 맞춘다', () => {
    expect(url('https://school.example/bowling/model.json')).toBe('https://school.example/bowling/');
    expect(url('http://localhost:5173/model')).toBe('http://localhost:5173/model/');
  });
});
