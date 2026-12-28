/**
 * 장면이 지난번에 그린 것과 달라졌는지 본다.
 *
 * 학생이 준비하는 동안에는 공도 핀도 카메라도 멈춰 있다. 똑같은 그림을 1초에 60번
 * 다시 그리는 대신 그대로 두면, 그 힘을 동작 인식과 움직이는 배경이 쓴다.
 */

import * as THREE from 'three';

/** 이보다 작은 차이는 화면에서 점 하나의 1/4도 안 된다 (m, 회전은 쿼터니언 성분) */
const EPS = 5e-5;

export class SceneWatch {
  private drawn: number[] = [];
  private spare: number[] = [];

  /** 앞서 true라고 답한 때와 견줘 보이는 것이 달라졌는가 */
  changed(scene: THREE.Object3D, camera: THREE.Object3D): boolean {
    const now = this.spare;
    now.length = 0;
    describe(camera, now);
    scene.traverseVisible((o) => describe(o, now));

    const { drawn } = this;
    // 끝없음(Infinity)끼리는 빼면 NaN이라 같은지부터 본다
    if (now.length === drawn.length && now.every((v, i) => v === drawn[i] || Math.abs(v - drawn[i]!) <= EPS)) {
      return false;
    }
    this.drawn = now;
    this.spare = drawn;
    return true;
  }
}

/** 물체 하나에서 게임이 바꾸는 것들: 자리, 방향, 모양, 색 */
function describe(o: THREE.Object3D, out: number[]): void {
  const { position: p, quaternion: q } = o;
  out.push(o.id, p.x, p.y, p.z, q.x, q.y, q.z, q.w);
  if (!(o instanceof THREE.Mesh || o instanceof THREE.Line)) return;
  const geometry = o.geometry as THREE.BufferGeometry;
  // id는 실제로 있지만 타입에는 빠져 있다
  const material = o.material as THREE.Material & { id: number; color?: THREE.Color };
  out.push(
    geometry.id,
    geometry.drawRange.count,
    (geometry.getAttribute('position') as THREE.BufferAttribute).version,
    material.id,
    material.version,
    material.opacity,
    material.color?.getHex() ?? 0,
  );
}
