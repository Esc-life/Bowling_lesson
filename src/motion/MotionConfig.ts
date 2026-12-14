/**
 * 동작 인식 설정 — 교실 PC 한 대에 한 번 맞춰 두고 계속 쓰는 값.
 *
 * 카메라 배치와 모델은 교실(장소)에 묶인다. 학생마다 다르지 않으므로
 * 플레이어별이 아니라 기기 전역으로 localStorage에 둔다.
 */

import { isCalibrationValid, type Calibration } from './geometry';
import { DEFAULT_LABELS, type MotionLabels } from './MotionMachine';

const STORAGE_KEY = 'bowling3d.motion.v1';

export type MotionConfig = {
  /** Teachable Machine 공유 링크 (…/models/abcd/) */
  frontModelUrl: string;
  sideModelUrl: string;
  frontDeviceId: string;
  sideDeviceId: string;
  calibration: Calibration | null;
  labels: MotionLabels;
};

export const DEFAULT_MOTION_CONFIG: MotionConfig = {
  frontModelUrl: '',
  sideModelUrl: '',
  frontDeviceId: '',
  sideDeviceId: '',
  calibration: null,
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
  const c = o['calibration'] as Record<string, unknown> | null | undefined;
  const calibration =
    c !== null && typeof c === 'object' && typeof c['leftX'] === 'number' && typeof c['rightX'] === 'number'
      ? { leftX: c['leftX'], rightX: c['rightX'] }
      : null;
  return {
    frontModelUrl: str(o['frontModelUrl'], ''),
    sideModelUrl: str(o['sideModelUrl'], ''),
    frontDeviceId: str(o['frontDeviceId'], ''),
    sideDeviceId: str(o['sideDeviceId'], ''),
    calibration: isCalibrationValid(calibration) ? calibration : null,
    labels: {
      ready: label(l['ready'], DEFAULT_LABELS.ready),
      backswing: label(l['backswing'], DEFAULT_LABELS.backswing),
      follow: label(l['follow'], DEFAULT_LABELS.follow),
    },
  };
}

function structuredCloneConfig(c: MotionConfig): MotionConfig {
  return { ...c, labels: { ...c.labels }, calibration: c.calibration === null ? null : { ...c.calibration } };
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
