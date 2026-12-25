import { describe, expect, it } from 'vitest';
import motionPage from '../../motion.html?raw';
import mainPage from '../../index.html?raw';
import manifestText from '../../public/motion.webmanifest?raw';

const manifest = JSON.parse(manifestText) as {
  start_url: string;
  scope: string;
  display: string;
  icons: { src: string; sizes: string; purpose?: string }[];
};

describe('동작 인식 전용 주소 (motion.html)', () => {
  /** 일부러 다르게 둔 곳을 뺀 나머지 */
  const common = (html: string): string =>
    html
      .replace(/<!--(?:(?!-->)[\s\S])*pages\.test\.ts[\s\S]*?-->\s*/, '')
      .replace(' data-mode="motion"', '')
      .replace(/<title>.*<\/title>\s*/, '')
      .replace(/<link\s+rel="(icon|manifest)"[\s\S]*?\/>\s*/g, '')
      .replace(/<meta name="theme-color".*\/>\s*/, '');

  it('기본 주소와 나머지 내용이 같다 — 한쪽만 고치면 안 된다', () => {
    expect(common(motionPage)).toBe(common(mainPage));
  });

  it('기본 주소는 첫 화면에서 모드를 고르고, 앱으로 설치되지 않는다', () => {
    expect(mainPage).not.toContain('data-mode');
    expect(mainPage).not.toContain('manifest');
  });

  it('설치한 앱은 동작 인식 전용 주소로 열린다', () => {
    expect(motionPage).toContain('<html lang="ko" data-mode="motion">');
    expect(motionPage).toContain('href="/motion.webmanifest"');
    expect(manifest.start_url).toBe('motion.html');
    // 기본 주소까지 앱 안에서 열리면 모드 고르기가 앱 창에 뜬다
    expect(manifest.scope).toBe('motion.html');
    expect(manifest.display).toBe('standalone');
  });

  it('크롬이 앱 설치에 요구하는 아이콘이 다 있다', () => {
    const files = Object.keys(import.meta.glob('../../public/icons/*.png')).map((f) => f.split('/').pop());
    for (const icon of manifest.icons) expect(files).toContain(icon.src.replace('icons/', ''));
    expect(manifest.icons.map((i) => i.sizes)).toEqual(expect.arrayContaining(['192x192', '512x512']));
    expect(manifest.icons.some((i) => i.purpose === 'maskable')).toBe(true);
  });
});
