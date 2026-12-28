import * as THREE from 'three';
import { beforeEach, describe, expect, it } from 'vitest';
import { SceneWatch } from './SceneWatch';

let scene: THREE.Scene;
let camera: THREE.PerspectiveCamera;
let ball: THREE.Mesh<THREE.SphereGeometry, THREE.MeshStandardMaterial>;
let line: THREE.Line<THREE.BufferGeometry, THREE.LineBasicMaterial>;
let group: THREE.Group;
let watch: SceneWatch;
const changed = (): boolean => watch.changed(scene, camera);

beforeEach(() => {
  scene = new THREE.Scene();
  camera = new THREE.PerspectiveCamera();
  ball = new THREE.Mesh(new THREE.SphereGeometry(0.1), new THREE.MeshStandardMaterial());
  line = new THREE.Line(new THREE.BufferGeometry(), new THREE.LineBasicMaterial());
  line.geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(30), 3));
  group = new THREE.Group();
  group.add(ball, line);
  scene.add(group, new THREE.DirectionalLight());
  watch = new SceneWatch();
});

it('처음 한 번은 그리고, 그대로면 다시 그리지 않는다', () => {
  expect(changed()).toBe(true);
  expect(changed()).toBe(false);
  expect(changed()).toBe(false);
});

describe('눈에 보이는 것이 바뀌면 다시 그린다', () => {
  const cases: [string, () => void][] = [
    ['공이 구름', () => ball.position.setZ(0.01)],
    ['공이 제자리에서 돎', () => ball.rotateX(0.01)],
    ['카메라가 옮겨 감', () => camera.position.setY(0.01)],
    ['카메라가 고개를 돌림', () => camera.rotateY(0.01)],
    ['핀이 치워짐', () => (ball.visible = false)],
    ['묶음째 숨김', () => (group.visible = false)],
    ['레인을 왼손용으로 바꿈', () => (ball.geometry = new THREE.SphereGeometry(0.1))],
    ['핀 번호를 켬', () => (ball.material = new THREE.MeshStandardMaterial())],
    ['조준선이 길어짐', () => (line.geometry.getAttribute('position').needsUpdate = true)],
    ['지나온 길이 늘어남', () => line.geometry.setDrawRange(0, 3)],
    ['조준선 색이 바뀜', () => line.material.color.setHSL(0.1, 0.7, 0.5)],
    ['새 물체가 생김', () => scene.add(new THREE.Object3D())],
  ];
  it.each(cases)('%s', (_, change) => {
    changed();
    change();
    expect(changed()).toBe(true);
    expect(changed()).toBe(false);
  });
});

it('숨겨 둔 것이 바뀌는 것은 상관없다', () => {
  group.visible = false;
  changed();
  ball.position.setX(1);
  expect(changed()).toBe(false);
});

it('눈에 안 띄게 조금씩 움직여도 쌓이면 다시 그린다', () => {
  changed();
  let frames = 0;
  do {
    ball.position.x += 1e-5;
    frames++;
  } while (!changed() && frames < 100);
  expect(frames).toBeGreaterThan(3);
  expect(frames).toBeLessThan(8);
});
