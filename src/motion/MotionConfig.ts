/**
 * 동작 인식 설정 — 교실 PC 한 대에 한 번 맞춰 두고 계속 쓰는 값.
 *
 * 카메라 배치와 모델은 교실(장소)에 묶인다. 학생마다 다르지 않으므로
 * 플레이어별이 아니라 기기 전역으로 localStorage에 둔다.
 */

import { DEFAULT_LABELS, type MotionLabels } from './MotionMachine';

const STORAGE_KEY = 'bowling3d.motion.v1';

export type MotionConfig = {
  /** Teachable Machine 공유 링크 (…/models/abcd/) */
  frontModelUrl: string;
  sideModelUrl: string;
  frontDeviceId: string;
  sideDeviceId: string;
  /**
   * 가운데(던지는 자리)에 섰을 때 정면 카메라가 본 몸 중심 x (0~1).
   * 재지 않았으면 null — 카메라 화면 가운데(0.5)를 쓴다.
   */
  homeX: number | null;
  labels: MotionLabels;
};

export const DEFAULT_MOTION_CONFIG: MotionConfig = {
  frontModelUrl: '',
  sideModelUrl: '',
  frontDeviceId: '',
  sideDeviceId: '',
  homeX: null,
  labels: { ...DEFAULT_LABELS },
};

function str(v: unknown, fallback: string): string {
  return typeof v === 'string' ? v : fallback;
}

function label(v: unknown, fallback: string): string {
  return typeof v === 'string' && v.trim() !== '' ? v.trim() : fallback;
}

export function sanitizeMotionConfig(raw: unknown): MotionConfig {
  if (typeof raw !== 'object' || raw === null) return structuredCloneConfig(DEFAULT_MOTION_CONFIG);
  const o = raw as Record<string, unknown>;
  const l = (typeof o['labels'] === 'object' && o['labels'] !== null ? o['labels'] : {}) as Record<string, unknown>;
  const home = o['homeX'];
  return {
    frontModelUrl: str(o['frontModelUrl'], ''),
    sideModelUrl: str(o['sideModelUrl'], ''),
    frontDeviceId: str(o['frontDeviceId'], ''),
    sideDeviceId: str(o['sideDeviceId'], ''),
    homeX: isHomeXValid(home) ? home : null,
    labels: {
      ready: label(l['ready'], DEFAULT_LABELS.ready),
      backswing: label(l['backswing'], DEFAULT_LABELS.backswing),
      follow: label(l['follow'], DEFAULT_LABELS.follow),
    },
  };
}

/** 너무 가장자리면 한쪽으로 비켜설 자리가 없다 */
export function isHomeXValid(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0.2 && v <= 0.8;
}

function structuredCloneConfig(c: MotionConfig): MotionConfig {
  return { ...c, labels: { ...c.labels } };
}

/**
 * 공유 링크를 모델 폴더 주소로 맞춘다.
 *
 * Teachable Machine은 `https://teachablemachine.withgoogle.com/models/abcd/`
 * 형태의 링크를 준다. 끝의 '/'가 빠졌거나 model.json까지 붙여 넣어도
 * 같은 폴더를 가리키게 한다. 빈 문자열이면 빈 문자열.
 */
export function normalizeModelUrl(url: string): string {
  let u = url.trim();
  if (u === '') return '';
  u = u.replace(/(model|metadata)\.json(\?.*)?$/i, '');
  if (!u.endsWith('/')) u += '/';
  return u;
}

export function loadMotionConfig(): MotionConfig {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return sanitizeMotionConfig(raw === null ? null : JSON.parse(raw));
  } catch {
    return structuredCloneConfig(DEFAULT_MOTION_CONFIG);
  }
}

export function saveMotionConfig(config: MotionConfig): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(config));
  } catch {
    // 저장 공간이 막힌 브라우저(시크릿 창 등) — 이번 세션 동안만 쓴다
  }
}
