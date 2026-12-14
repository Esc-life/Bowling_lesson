/**
 * 동작 인식 입력의 공통 타입.
 *
 * Teachable Machine(PoseNet)이 돌려주는 모양을 그대로 따르되, 라이브러리
 * 타입을 직접 끌어오지 않는다 — 순수 로직(MotionMachine·geometry)이 TF.js
 * 없이도 테스트되게 하기 위해서다.
 */

export type Point = { x: number; y: number };

/** PoseNet 관절 하나. part는 'leftHip', 'rightWrist' 같은 이름 */
export type Keypoint = { part: string; score: number; position: Point };

/** Teachable Machine 클래스 하나의 확률 */
export type ClassScore = { className: string; probability: number };

/** 카메라 한 장면을 분류·관절 추정한 결과 */
export type PoseFrame = {
  classes: readonly ClassScore[];
  keypoints: readonly Keypoint[];
  /** 관절 좌표의 기준이 된 이미지 크기 (px) */
  width: number;
  height: number;
  /** 측정 시각 (ms, performance.now 기준) */
  t: number;
};

export type CameraRole = 'front' | 'side';
