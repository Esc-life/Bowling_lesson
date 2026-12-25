/**
 * 동작 인식 설정 — 체험실 PC 한 대에 한 번 맞춰 두고 계속 쓰는 값.
 *
 * 카메라 배치와 모델은 장소에 묶인다. 학생마다 다르지 않으므로 플레이어별이
 * 아니라 기기 전역으로 localStorage에 둔다.
 */

import { isHomeXValid } from './geometry';
import { DEFAULT_LABELS, type MotionLabels } from './labels';
import { DEFAULT_TUNING, type MotionTuning } from './MotionMachine';

/** v1은 카메라 2대·모델 2개 시절의 값이라 옮겨 쓸 수 있는 것이 없다 */
const STORAGE_KEY = 'bowling3d.motion.v2';
const OLD_KEY = 'bowling3d.motion.v1';

/** 동작을 얼마나 까다롭게 볼지. 현장에서 바로 바꿔 볼 수 있게 설정으로 뺐다 */
export type Sensitivity = 'easy' | 'normal' | 'strict';

export type MotionConfig = {
  /** Teachable Machine 공유 링크 (…/models/abcd/) */
  modelUrl: string;
  /** 모델 없이 카메라만으로 한다. 링크가 저장돼 있어도 쓰지 않는다 */
  cameraOnly: boolean;
  /** 고른 카메라. ''이면 브라우저 기본 카메라 */
  deviceId: string;
  /** 카메라 이름 — 다른 USB 포트에 꽂아 deviceId가 바뀌어도 이름으로 찾는다 */
  deviceLabel: string;
  /**
   * 가운데(던지는 자리)에 섰을 때 카메라가 본 몸 중심 x (0~1).
   * 재지 않았으면 null — 카메라 화면 가운데(0.5)를 쓴다.
   */
  homeX: number | null;
  labels: MotionLabels;
  sensitivity: Sensitivity;
};

export const DEFAULT_MOTION_CONFIG: MotionConfig = {
  modelUrl: '',
  cameraOnly: false,
  deviceId: '',
  deviceLabel: '',
  homeX: null,
  labels: { ...DEFAULT_LABELS },
  sensitivity: 'normal',
};

/** @param jointsOnly 모델 없이 하는가. 그때는 볼 것이 관절뿐이라 깐깐하게 할 때도 관절을 본다 */
export function tuningFor(sensitivity: Sensitivity, jointsOnly = false): MotionTuning {
  switch (sensitivity) {
    case 'easy':
      return { ...DEFAULT_TUNING, minProbability: 0.55, readyHoldMs: 300 };
    case 'strict':
      return { ...DEFAULT_TUNING, minProbability: 0.85, readyHoldMs: 800, stageHoldMs: 150, useJoints: jointsOnly };
    case 'normal':
      return { ...DEFAULT_TUNING };
  }
}

function str(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

function label(v: unknown, fallback: string): string {
  return typeof v === 'string' && v.trim() !== '' ? v.trim() : fallback;
}

export function sanitizeMotionConfig(raw: unknown): MotionConfig {
  const o = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
  const l = (typeof o['labels'] === 'object' && o['labels'] !== null ? o['labels'] : {}) as Record<string, unknown>;
  const home = o['homeX'];
  const s = o['sensitivity'];
  return {
    modelUrl: str(o['modelUrl']),
    cameraOnly: o['cameraOnly'] === true,
    deviceId: str(o['deviceId']),
    deviceLabel: str(o['deviceLabel']),
    homeX: isHomeXValid(home) ? home : null,
    labels: {
      ready: label(l['ready'], DEFAULT_LABELS.ready),
      backswing: label(l['backswing'], DEFAULT_LABELS.backswing),
      follow: label(l['follow'], DEFAULT_LABELS.follow),
    },
    sensitivity: s === 'easy' || s === 'strict' ? s : 'normal',
  };
}

export function loadMotionConfig(): MotionConfig {
  try {
    localStorage.removeItem(OLD_KEY);
    const raw = localStorage.getItem(STORAGE_KEY);
    return sanitizeMotionConfig(raw === null ? null : JSON.parse(raw));
  } catch {
    return sanitizeMotionConfig(null);
  }
}

export function saveMotionConfig(config: MotionConfig): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(config));
  } catch {
    // 저장 공간이 막힌 브라우저(시크릿 창 등) — 이번 세션 동안만 쓴다
  }
}
