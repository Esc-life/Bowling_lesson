# 동작 인식 — 다음 작업용 Claude Code 프롬프트

실제 웹캠으로 `docs/motion-control.md`의 확인 목록을 해 본 뒤, 문제에 맞는 프롬프트를 골라
Claude Code에 그대로 붙여 넣으세요. 각 프롬프트는 혼자서도 이해되게 썼습니다.

---

## 1. 휘두르기 기준값 맞추기 (힘·준비·던지는 높이)

```
Esc-life/Bowling_lesson 저장소에서 동작 인식(카메라) 기준값을 조정해 줘.

작업 전 확인:
1. src/config.ts 의 `MOTION` 객체와 src/motion/PoseGesture.ts 상단 주석(동작 약속)을 읽는다.
2. npm ci 후 `npm test -- src/motion` 가 모두 통과하는지 먼저 확인한다.

실제 웹캠에서 본 문제: <여기에 적기 — 예: "아이들이 휘둘러도 힘이 50%를 넘지 않는다",
"팔을 조금만 내려도 준비가 된다", "어깨까지 올리기 전에 던져진다">

바꿀 곳:
- 힘이 약하게만 나오면 MOTION.fastSwingMs / slowSwingMs 를 늘린다.
- 준비가 너무 쉽거나 어려우면 MOTION.armDownDepth (어깨너비 배수) 와 readyHoldMs.
- 던지는 높이는 MOTION.releaseHeight (0 = 어깨 높이, + = 더 위).
값만 바꾸고 로직은 건드리지 마. 클릭·터치·키보드 조작과 기존 기능은 그대로 둔다.

끝나고: src/motion/PoseGesture.test.ts 가 값에 맞게 계속 통과하는지 확인하고
(테스트는 MOTION 값을 읽어 계산하므로 대부분 그대로 통과해야 한다),
npm run typecheck && npm test && npm run build 를 돌린다.
```

## 2. 방향·회전·서는 위치 감도 맞추기

```
Esc-life/Bowling_lesson 저장소에서 동작 인식의 방향·회전·서는 위치 감도를 조정해 줘.

작업 전 확인:
1. src/config.ts `MOTION` 의 fullAimOffset, aimDeadZone, fullLeanDeg, leanDeadZoneDeg,
   standStepFraction, standFullFraction, smoothing 값을 읽는다.
2. 좌표 약속을 확인한다: src/motion/PoseGesture.ts 의 결과는 "화면 오른쪽이 +",
   게임 좌표로 바꾸는 곳은 gestureToThrow() / standDeltaToWorld() 두 곳뿐이다.
   (게임 각도 + = 화면 왼쪽, 회전 + = 화면 오른쪽으로 휨, 월드 +X = 화면 왼쪽)

실제 웹캠에서 본 문제: <여기에 적기 — 예: "방향이 반대로 나간다", "조금만 기울여도
크게 휜다", "가만히 있어도 서는 위치가 흔들린다">

- 방향/회전이 화면과 반대로 나가면 MOTION 값이 아니라 위 두 함수의 부호를 확인하고,
  src/motion/PoseGesture.test.ts 의 "gestureToThrow / standDeltaToWorld" 테스트를 함께 고친다.
- 감도만 문제면 MOTION 값만 바꾼다.
기존 드래그 조준과 ◀▶ 버튼 동작은 바꾸지 마.

끝나고: npm run typecheck && npm test && npm run build
```

## 3. 티처블 머신 모드 다듬기

```
Esc-life/Bowling_lesson 저장소에서 티처블 머신 동작 모드를 고쳐 줘.

작업 전 확인:
1. src/motion/TmCommands.ts (클래스 이름 → 명령, TmCommandGate), src/motion/loaders.ts 의
   loadTeachableModel(), src/ui/MotionPanel.ts 의 handleTeachable() 를 읽는다.
2. 실제로 쓴 모델 링크와 클래스 이름 목록을 적어 둔다: <여기에 적기>

본 문제: <여기에 적기 — 예: "모델을 불러오지 못한다고 뜬다", "던지기가 두 번 된다",
"'가운데' 라는 클래스가 서는 위치를 옮긴다">

- 클래스 이름 낱말은 parseClassName() 의 목록에서 고치고 TmCommands.test.ts 에 예를 추가한다.
- 반응 속도는 src/config.ts MOTION.tmMinProbability / tmHoldMs / tmRepeatMs.
- 모델 불러오기 실패면 브라우저 콘솔의 "[동작 인식]" 오류를 먼저 확인한다. 라이브러리
  버전은 loaders.ts 맨 위 TFJS_SCRIPT / TM_POSE_SCRIPT 상수다.

끝나고: npm run typecheck && npm test && npm run build
```

## 4. 느린 기기·화면 배치 문제

```
Esc-life/Bowling_lesson 저장소에서 동작 인식 패널의 성능/배치를 고쳐 줘.

작업 전 확인:
1. src/motion/loaders.ts 의 MEDIAPIPE_VERSION, MEDIAPIPE_MODEL(현재 pose_landmarker_lite),
   openCamera() 해상도(640×480)를 읽는다.
2. src/styles.css 의 "동작 인식 (카메라)" 구역과 파일 끝 @media (max-width: 640px) 구역을 읽는다.

본 문제: <여기에 적기 — 예: "크롬북에서 화면이 끊긴다", "아이패드에서 패널이 점수판을 가린다">

- 느리면 MotionPanel.ts 의 자동 인식 루프에 프레임 간격 제한(티처블 머신 모드처럼 100ms)을
  넣거나 카메라 해상도를 낮춘다. 모델은 lite 보다 가벼운 것이 없으니 바꾸지 마.
- 배치는 CSS 만 고친다. 결과 창(.overlay)보다 위로 올라오면 안 된다(z-index 5 유지).
기존 화면 요소의 위치는 바꾸지 마.

끝나고: npm run typecheck && npm test && npm run build, 그리고 휴대폰 폭에서 화면을 확인한다.
```
