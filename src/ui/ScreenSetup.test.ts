import { describe, expect, it, vi } from 'vitest';
import type { ScreenInfo } from '../scene/quality';

vi.mock('../settings', () => ({ settings: {} }));
const { gpuName, screenAdvice } = await import('./ScreenSetup');

const INTEL = 'ANGLE (Intel, Intel(R) UHD Graphics 620 (0x00003EA0) Direct3D11 vs_5_0 ps_5_0, D3D11)';
const SOFTWARE = 'ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)';

describe('그래픽 칩 이름', () => {
  it.each([
    [INTEL, 'Intel(R) UHD Graphics 620'],
    ['ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 Direct3D11 vs_5_0 ps_5_0, D3D11-31.0.15)', 'NVIDIA GeForce RTX 3060'],
    ['ANGLE (Apple, ANGLE Metal Renderer: Apple M1, Unspecified Version)', 'ANGLE Metal Renderer: Apple M1'],
    ['Intel(R) HD Graphics 400, or similar', 'Intel(R) HD Graphics 400, or similar'],
    [SOFTWARE, '안 쓰는 중 (그래픽 가속 꺼짐)'],
  ])('%s', (raw, name) => {
    expect(gpuName(raw)).toBe(name);
  });
});

describe('무엇을 바꾸면 되는지', () => {
  const info = (patch: Partial<ScreenInfo>): ScreenInfo => ({
    window: [1080, 1920],
    picture: [1080, 1920],
    refreshHz: 60,
    rollingFps: 60,
    gpu: INTEL,
    ...patch,
  });
  const fourK = [2160, 3600] as const;

  it('잘 돌아가면 아무 말도 하지 않는다', () => {
    expect(screenAdvice(info({}))).toBeNull();
    expect(screenAdvice(info({ window: fourK }))).toBeNull();
    expect(screenAdvice(info({ refreshHz: null, rollingFps: null }))).toBeNull();
  });

  it('그래픽 가속이 꺼져 있으면 그것부터 말한다', () => {
    expect(screenAdvice(info({ gpu: SOFTWARE, refreshHz: 30, rollingFps: 5, window: fourK }))).toContain('그래픽 가속');
  });

  it('1초에 30번만 바뀌는 화면이면 60Hz로 바꾸라고 한다', () => {
    const text = screenAdvice(info({ refreshHz: 29.97, rollingFps: 30, window: fourK }));
    expect(text).toContain('1초에 30번만');
    expect(text).toContain('60Hz');
  });

  it('4K에서 끊기거나 아직 모르면 해상도를 낮추라고 한다', () => {
    expect(screenAdvice(info({ window: fourK, rollingFps: 25 }))).toContain('4K');
    expect(screenAdvice(info({ window: fourK, rollingFps: null }))).toContain('4K');
  });

  it('풀HD인데도 끊기면 전원과 노트북 화면을 살피라고 한다', () => {
    const text = screenAdvice(info({ rollingFps: 30 }));
    expect(text).toContain('전원');
    expect(text).toContain('두 번째 화면만');
  });
});
