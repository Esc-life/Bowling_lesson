import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Plugin } from 'vite';
import { defineConfig } from 'vitest/config';

const here = (file: string): string => resolve(import.meta.dirname, file);

/**
 * 동작 인식 전용 앱(motion.html)의 서비스 워커를 만든다.
 *
 * 보관할 파일 이름은 빌드해 봐야 정해진다(assets/Game-xxxx.js). 그래서 빌드 결과를
 * src/app/motion-sw.js 앞에 적어 dist/motion-sw.js로 내보낸다. 게임이 바뀌면 이 파일도
 * 달라지고, 브라우저는 그걸 보고 새 판을 받아 둔다.
 */
function motionServiceWorker(): Plugin {
  return {
    name: 'motion-service-worker',
    apply: 'build',
    enforce: 'post',
    generateBundle(_options, bundle) {
      const page = bundle['motion.html'];
      if (page?.type !== 'asset') return this.error('빌드 결과에 motion.html이 없습니다.');
      const html = String(page.source);
      const files = Object.keys(bundle).filter((name) => name.startsWith('assets/')).sort();
      const version = createHash('sha256').update(html + files.join()).digest('hex').slice(0, 10);
      this.emitFile({
        type: 'asset',
        fileName: 'motion-sw.js',
        source: [
          `const PAGE_HTML = ${JSON.stringify(html)};`,
          `const FILES = ${JSON.stringify(files)};`,
          `const VERSION = ${JSON.stringify(version)};`,
          readFileSync(here('src/app/motion-sw.js'), 'utf8'),
        ].join('\n'),
      });
    },
  };
}

export default defineConfig({
  // GitHub Pages 프로젝트 페이지는 /Bowling_lesson/ 하위에서, Vercel은 루트(/)에서
  // 서빙된다. 상대경로를 쓰면 문서 위치 기준으로 풀려서 양쪽 모두 동작한다.
  base: './',
  plugins: [motionServiceWorker()],
  server: { port: 5173 },
  build: {
    target: 'es2022',
    // 기본 주소(모드 고르기)와 동작 인식 전용 주소
    rolldownOptions: { input: [here('index.html'), here('motion.html')] },
  },
  test: {
    include: ['src/**/*.test.ts'],
    environment: 'node',
  },
});
