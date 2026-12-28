/**
 * 앱 시작점.
 *
 * 흐름: 플레이어 고르기 → 홈(영역 메뉴) → 배우기 / 자유 연습 / 대전
 *
 * 홈이 영역 메뉴다. 게임 화면은 거기서 들어간다. 다 배운 학생만 자유
 * 연습과 대전을 열 수 있고, 잠긴 버튼은 감추지 않고 이유와 함께 보여 준다.
 *
 * 쿼리스트링
 *   ?debug=1      숫자 키(0~9, 0=10개)로 물리를 건너뛰고 핀 수를 직접 입력.
 *   ?player=민준  플레이어 선택 화면을 건너뛴다 (수업 시연용)
 *   ?lesson=B3    해당 레슨을 바로 연다 (수업 딥링크)
 *   ?area=D       영역 메뉴를 해당 영역이 강조된 채로 연다
 *   ?mode=motion  첫 화면(모드 고르기)을 건너뛰고 체험실 모드로
 *                 ?frames=2 로 한 사람당 프레임 수를 정한다 (없으면 이 PC에서 마지막으로 고른 수)
 *
 * motion.html은 ?mode=motion과 같은 화면을 여는 전용 주소다. 앱으로 설치해 두고
 * 체험실 PC가 켜질 때 저절로 뜨게 하는 데 쓴다. 인터넷 없이도 켜진다(app/offline.ts).
 *
 * ?player= 없이 ?lesson=/?area=만 들어오면 시연 모드로 열린다 — 화면은
 * 다 돌아가지만 진행률을 저장하지 않는다. 누가 보는지 모르는 채로 저장하면
 * 애먼 학생의 진도가 링크 한 번에 바뀌기 때문이다.
 */

import { keepForOffline } from './app/offline';
import { keepScreenOn } from './app/keepScreenOn';
import { Sound } from './audio/SoundEngine';
import { OnlineMatchController } from './net/OnlineMatchController';
import type { RoomChannel } from './net/RoomChannel';
import { players } from './players/PlayerStore';
import { PracticeSession } from './practice/PracticeSession';
import { MatchMachine, soloMatch, type MatchPlayer, type MatchThrowResult } from './rules/MatchMachine';
import type { PinNumber } from './rules/pinLayout';
import { settings } from './settings';
import { ExperienceSession, type ExperienceFrames } from './motion/ExperienceSession';
import { MotionController } from './motion/MotionController';
import { Backdrop } from './scene/Backdrop';
import { DebugPanel } from './ui/DebugPanel';
import { ExperienceScreen } from './ui/ExperienceScreen';
import { ModeSelect } from './ui/ModeSelect';
import { modalNav } from './ui/ModalNav';
import { WindowMenu, type WindowMenuItem } from './ui/WindowMenu';
import { ThemePicker } from './ui/ThemePicker';
import { MotionHud } from './ui/MotionHud';
import { MotionSetup } from './ui/MotionSetup';
import { Hud } from './ui/Hud';
import { MatchSetup } from './ui/MatchSetup';
import { ObserveControls } from './ui/ObserveControls';
import { OnlineMatchSetup, type OnlineMatchStart } from './ui/OnlineMatchSetup';
import { PlayerPicker } from './ui/PlayerPicker';
import { PracticeSetup } from './ui/PracticeSetup';
import { TeacherDashboard } from './ui/TeacherDashboard';
import { TeacherRegister } from './ui/TeacherRegister';
import { Progress } from './tutorial/Progress';
import { Scoreboard } from './ui/Scoreboard';
import { ScreenSetup } from './ui/ScreenSetup';
import { TutorialUI } from './ui/TutorialUI';
import type { AreaId } from './tutorial/types';

const params = new URLSearchParams(location.search);
const debugMode = params.get('debug') === '1';
/** 동작 인식 전용 주소(motion.html)로 들어왔는가 */
const isMotionPage = document.documentElement.dataset['mode'] === 'motion';

function isTyping(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && target.closest('input, textarea, select') !== null;
}

function must<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (el === null) throw new Error(`#${id} 요소를 찾을 수 없습니다.`);
  return el as T;
}

async function main(): Promise<void> {
  const stage = must('stage');
  const ui = must('ui');
  const loading = must('loading');
  if (isMotionPage) keepForOffline();

  loading.classList.remove('is-hidden');
  loading.textContent = '볼링장을 만드는 중…';

  // 움직이는 테마 배경 — 3D 엔진보다 먼저 깔아 로딩 화면부터 보이게 한다
  const backdrop = new Backdrop(must('app'), settings.value.theme);
  backdrop.setStill(settings.value.quality === 'fast');
  settings.subscribe((s) => {
    backdrop.setTheme(s.theme);
    backdrop.setStill(s.quality === 'fast');
  });

  // ?player=이름 으로 선택 화면을 건너뛴다 (수업 시연용).
  // 게임보다 먼저 골라야 튜토리얼이 그 사람의 진도로 열린다.
  // 이름을 못 찾으면 resolved가 null이고, 그때는 선택 화면을 띄운다 —
  // 오타 하나로 엉뚱한 학생의 진도에 기록되면 안 된다.
  const playerParam = params.get('player');
  const resolved = playerParam === null ? null : players.findByName(playerParam);
  if (resolved !== null) players.select(resolved.id);

  // Three.js·Rapier(WASM)를 별도 청크로 분리한다. 정적 import면 번들 하나가
  // 2.8MB(gzip 1MB)로 묶여, 교실 와이파이에서는 플레이어 고르기 화면조차
  // 그 전부를 내려받아야 뜬다. 동적 import로 쪼개면 이 청크는 필요한 시점에
  // 따로 내려받으므로 Vite 빌드 경고("chunks larger than 500kB")도 해소된다.
  const { Game } = await import('./core/Game');
  const game = await Game.create(stage);

  // ---- UI 구성 ----
  const hud = new Hud({
    onMoveLeft: () => game.nudge('left'),
    onMoveRight: () => game.nudge('right'),
    onRestart: () => restart(),
    onToggleSound: () => settings.update({ soundOn: !settings.value.soundOn }),
  });
  hud.setSoundOn(settings.value.soundOn);
  settings.subscribe((s) => hud.setSoundOn(s.soundOn));

  // 브라우저는 사용자 제스처 없이는 오디오 재생을 막는다. 화면 어디를
  // 처음 눌러도(레인 드래그든 메뉴 버튼이든) 그 순간 한 번 풀어 둔다.
  window.addEventListener('pointerdown', () => Sound.unlock(), { once: true });
  const scoreboard = new Scoreboard();
  const observe = new ObserveControls((state) => game.setObserveState(state));

  ui.appendChild(hud.element);
  ui.appendChild(scoreboard.element);
  ui.appendChild(observe.element);

  // ---- 동작 인식 (웹캠 1대 + Teachable Machine) ----
  // 어느 모드에서든 겹쳐 돈다. 던져도 되는 순간은 게임이 정하고, 컨트롤러는
  // 그 순간에만 카메라를 본다. 마우스·터치 입력은 그대로 살아 있다.
  const motion = new MotionController(
    game,
    {
      onStatus: (status) => motionHud.update(status, motion.machine.tuning.zoneDeadzone),
      onReset: (reason) => hud.showBanner(reason, 2600),
    },
    // 메뉴나 로그인 창이 떠 있는 동안 뒤에서 공이 굴러가면 안 된다
    () => ui.querySelector('.overlay:not([hidden])') !== null,
  );
  const motionHud = new MotionHud(motion.feed, () => modalNav.open(motionSetup));
  const motionSetup = new MotionSetup(motion, {
    onStarted: () => {
      motionHud.show();
      refresh();
    },
    onStopped: () => {
      motionHud.hide();
      refresh();
    },
  });
  ui.appendChild(motionHud.element);
  ui.appendChild(motionSetup.element);

  const themePicker = new ThemePicker();
  ui.appendChild(themePicker.element);
  const screenSetup = new ScreenSetup(() => game.screenInfo);
  ui.appendChild(screenSetup.element);
  // 창 목록(☰) — 첫 화면·배경·동작 인식 설정 같은 창을 한곳에서 연다.
  // 여기서 연 창은 "← 뒤로"로 이 목록에 돌아온다.
  const windowMenu = new WindowMenu(
    () => {
      const items: WindowMenuItem[] = [
        { id: 'start', icon: '🏠', name: '첫 화면', desc: '동작 인식(체험실)과 마우스(교실) 중에서 다시 골라요' },
      ];
      if (experience === null) {
        items.push(
          { id: 'home', icon: '📚', name: '배우기·연습 메뉴', desc: '레슨, 퀴즈, 자유 연습, 대전' },
          { id: 'player', icon: '🙋', name: '다른 학생으로 바꾸기', desc: '로그인한 학생을 바꿔요' },
        );
      }
      items.push(
        { id: 'theme', icon: '🎨', name: '배경 고르기', desc: '볼링장 뒤 움직이는 배경을 바꿔요' },
        { id: 'screen', icon: '🖥️', name: '화면 설정', desc: '큰 화면에서 공이 끊겨 보일 때' },
        { id: 'motion', icon: '📷', name: '동작 인식 설정', desc: '카메라 · 모델 · 감도 맞추기 (선생님용)' },
      );
      return items;
    },
    (id) => {
      if (id === 'start') modalNav.open(modeSelect, true);
      else if (id === 'theme') modalNav.open(themePicker, true);
      else if (id === 'screen') modalNav.open(screenSetup, true);
      else if (id === 'motion') modalNav.open(motionSetup, true);
      else if (id === 'player') modalNav.open(picker, true);
      else if (id === 'home') {
        modalNav.close(windowMenu);
        openHome();
      }
    },
  );
  ui.appendChild(windowMenu.element);
  const menuBtn = document.createElement('button');
  menuBtn.type = 'button';
  menuBtn.className = 'round-btn window-btn';
  menuBtn.setAttribute('aria-label', '창 목록');
  menuBtn.title = '창 목록 (첫 화면·배경·동작 인식)';
  menuBtn.textContent = '☰';
  menuBtn.addEventListener('click', () => modalNav.open(windowMenu));
  ui.appendChild(menuBtn);

  /** 연습 투구 중이면 그 세션. 정식 경기·대전 중에는 null */
  let practice: PracticeSession | null = null;

  /** 체험실(동작 인식 순환) 모드면 그 세션. 교실(마우스) 모드면 null */
  let experience: ExperienceSession | null = null;
  /** 첫 화면에 다녀와도 순번과 오늘 순위가 이어지게, 마지막 세션을 들고 있는다 */
  let lastExperience: ExperienceSession | null = null;
  /** 마지막 공의 배너를 보여 준 뒤 결과 화면을 띄우는 타이머 */
  let resultTimer = 0;
  const experienceScreen = new ExperienceScreen({
    onNext: () => {
      if (experience === null) return;
      experience.next();
      beginVisitor('right');
    },
    onHand: (hand) => {
      // 아직 한 번도 안 던졌을 때만 — 치는 도중에 레인이 뒤집히면 안 된다
      if (experience !== null && game.machine.lastResult === null) {
        game.setMatch(soloMatch(experience.visitorName, experience.frames, hand));
        refresh();
      }
    },
    onSetup: () => modalNav.open(motionSetup),
  });
  ui.appendChild(experienceScreen.card);

  /** 온라인 대전 중이면 방 연결과 동기화 컨트롤러. 아니면 둘 다 null */
  let onlineRoom: RoomChannel | null = null;
  let onlineController: OnlineMatchController | null = null;

  /**
   * 온라인 대전에서 빠져나온다 (홈으로 나가거나, 자유 연습·같은 기기
   * 대전으로 넘어가거나). 방을 정리하지 않으면 남의 굴림이 계속 들어와
   * 다음 로컬 경기를 건드리고, aimGate도 "내 차례일 때만"에 걸린 채로 남는다.
   */
  function leaveOnlineMatch(): void {
    onlineController?.dispose();
    onlineController = null;
    onlineRoom?.leave();
    onlineRoom = null;
  }

  // 서로를 콜백 안에서 참조하므로 먼저 이름만 만들어 둔다.
  // 실제로 불리는 시점에는 이미 대입돼 있다.
  let tutorial: TutorialUI;

  const picker = new PlayerPicker(() => {
    picker.hide();
    modalNav.forget(picker);
    onPlayerReady();
  });
  ui.appendChild(picker.element);
  picker.hide();

  // ---- 모드 시작 ----

  /**
   * 지금 플레이어 혼자 치는 새 경기로 되돌린다.
   *
   * 손을 매치에 박아 둔다 — 이걸 빼면 restart()가 왼손 학생을 오른손으로
   * 되돌려 레인이 뒤집힌다. 레슨 드릴도 이 매치 위에서 돌아가므로,
   * 플레이어를 고른 직후에도 한 번 불러 손을 맞춘다.
   */
  function resetSolo(): void {
    leaveOnlineMatch();
    practice = null;
    const me = players.current;
    game.setMatch(soloMatch(me?.name ?? '나', 10, me?.handedness ?? 'right'));
    scoreboard.element.classList.remove('is-hidden');
  }

  /** 10프레임 정식 경기 (혼자) */
  function startFreeGame(): void {
    resetSolo();
    refresh();
  }

  /** 연습 투구 — 점수 없이 같은 배치로 계속 던진다 */
  function startPractice(rack: PinNumber[]): void {
    resetSolo();
    practice = new PracticeSession(rack);
    // 점수가 의미 없으므로 점수판을 감춘다 (드릴과 같은 방침)
    scoreboard.element.classList.add('is-hidden');
    game.setupDrill(practice.rack);
    refresh();
  }

  /** 여러 명이 번갈아 치는 대전 (같은 기기) */
  function startMatch(participants: MatchPlayer[], totalFrames: number): void {
    leaveOnlineMatch();
    practice = null;
    game.setMatch(new MatchMachine(participants, totalFrames));
    scoreboard.element.classList.remove('is-hidden');
    hud.showBanner(`${game.match.active.name} 차례`);
    refresh();
  }

  /** 다른 기기에 있는 사람과 방 코드로 겨루는 대전 */
  function startOnlineMatch(start: OnlineMatchStart): void {
    leaveOnlineMatch();
    practice = null;
    onlineRoom = start.room;
    onlineController = new OnlineMatchController(
      game,
      start.room,
      start.selfId,
      start.participants,
      start.totalFrames,
    );
    scoreboard.element.classList.remove('is-hidden');
    hud.showBanner(
      game.match.active.id === start.selfId ? '이제 내 차례예요' : `${game.match.active.name} 차례예요`,
    );
    refresh();
  }

  /** 체험자 한 명의 경기를 새로 세운다 */
  function beginVisitor(hand: 'right' | 'left'): void {
    if (experience === null) return;
    window.clearTimeout(resultTimer);
    game.setMatch(soloMatch(experience.visitorName, experience.frames, hand));
    // 앞사람이 옮겨 둔 자리에서 시작하지 않게 가운데로 되돌린다
    game.setStartX(0);
    refresh();
  }

  /**
   * 체험실 모드 — 로그인 없이 한 사람이 2~3프레임 치고 다음 사람에게 넘긴다.
   * 동작 인식을 한 번 맞춰 둔 PC면 그대로 켜서 바로 시작하고, 아니면 설정 창을 띄운다.
   */
  function startExperience(frames: ExperienceFrames): void {
    leaveOnlineMatch();
    practice = null;
    tutorial.closeAll();
    picker.hide();
    // 프레임 수가 다르면 앞의 점수와 견줄 수 없으니 새로 센다
    if (lastExperience?.frames !== frames) lastExperience = new ExperienceSession(frames);
    experience = lastExperience;
    modeSelect.setFrames(frames);
    scoreboard.element.classList.remove('is-hidden');
    beginVisitor('right');
    motionSetup.autoStart();
    // 몸으로만 던지면 화면을 누를 일이 없다. 앱 창에서는 누르지 않아도 소리가 나므로 미리 켜 둔다
    Sound.unlock();
  }

  /** 체험실 모드를 끝내고 카메라를 내려놓는다 */
  function endExperience(): void {
    if (experience === null) return;
    // 점수까지 난 사람은 끝난 것이다. 돌아오면 다음 사람부터
    if (game.match.isMatchOver) experience.next();
    experience = null;
    window.clearTimeout(resultTimer);
    experienceScreen.hideAll();
    modalNav.close(motionSetup);
    motion.stop();
    motion.closeCamera();
    motionHud.hide();
  }

  const modeSelect = new ModeSelect((choice) => {
    if (choice.mode === 'motion') {
      modalNav.close(modeSelect);
      startExperience(choice.frames);
    } else {
      endExperience();
      resetSolo();
      // 로그인 창의 "← 뒤로"가 이 첫 화면으로 돌아오게 이어서 연다
      modalNav.open(picker, true);
    }
  });
  ui.appendChild(modeSelect.element);
  ui.appendChild(experienceScreen.result);

  /** 지금 여러 명이 치는 대전이 진행 중인가 */
  function matchInProgress(): boolean {
    return practice === null && game.match.isMultiplayer && !game.match.isMatchOver;
  }

  /**
   * 지금 혼자 치는 10프레임 경기가 진행 중인가 (적어도 한 번은 던졌고, 아직 안 끝남).
   *
   * 홈으로 나가도 이 경기의 매치 객체는 그대로 남는다(openHome이 지우지 않는다).
   * 문제는 돌아갈 길이 없었다는 것 — 이 값이 있으면 홈에 "돌아가기" 버튼을 보여준다.
   */
  function soloGameInProgress(): boolean {
    if (practice !== null || game.match.isMultiplayer) return false;
    return game.machine.lastResult !== null && !game.machine.isGameOver;
  }

  function resumableGame(): { frame: number; total: number } | null {
    if (!soloGameInProgress()) return null;
    return { frame: game.machine.currentFrame, total: game.machine.scorecard.total };
  }

  /**
   * 홈으로 — 진행 중이던 드릴·연습 세션은 여기서 끝난다.
   *
   * 대전 중에 홈으로 나가면 대전도 끝난다. 점수를 들고 있다가 되돌리는
   * 길은 만들지 않았다(레슨 드릴이 매치를 갈아 끼우므로 범위가 커진다).
   * 대신 조용히 지우지 않는다 — 홈 버튼이 미리 "대전 그만두기"로 바뀌어
   * 있고, 나가고 나면 홈 맨 위에 그 사실을 한 줄로 알린다.
   */
  function openHome(): void {
    // 체험실 모드의 '홈'은 첫 화면(모드 고르기)이다 — 레슨 메뉴는 교실용
    if (experience !== null) {
      endExperience();
      resetSolo();
      modalNav.open(modeSelect);
      refresh();
      return;
    }

    // closeAll()이 드릴 세션을 접으면서 매치를 갈아 끼우므로 먼저 본다
    const quitMatch = matchInProgress();

    // 드릴 세션을 먼저 접는다. openMenu()만으로는 세션이 살아 있어
    // 점수판을 되돌리는 onSessionChange가 발화하지 않는다.
    tutorial.closeAll();

    // 연습 투구는 물리 랙만 3개짜리로 바꿔 둔 상태다. 매치를 새로 만들어
    // 되돌리지 않으면, 다음 경기에서 세우지도 않은 핀 7개가 "쓰러졌다"고
    // 세어져 첫 프레임이 스트라이크로 기록된다.
    // 대전은 여기서 끝나므로 함께 혼자 치는 매치로 되돌린다.
    if (practice !== null || quitMatch) resetSolo();
    // 온라인 대전이 끝난 뒤(quitMatch가 아니라 정상 종료로) 홈에 왔을 때도
    // 방 연결을 정리한다 — resetSolo()가 안 불렸다고 웹소켓을 열어 둘 이유는 없다.
    else leaveOnlineMatch();

    scoreboard.element.classList.remove('is-hidden');
    tutorial.openMenu(undefined, quitMatch ? '대전을 그만뒀어요. 점수는 남지 않아요.' : undefined);
    refresh();
  }

  /** 플레이어를 고른 직후 */
  function onPlayerReady(): void {
    // 플레이어가 바뀌면 그 사람의 진도로 튜토리얼을 다시 읽는다
    tutorial.reloadProgress();
    // 레인과 드릴이 이 사람의 손으로 돌아가게 매치도 새로 만든다
    resetSolo();
    openHome();
  }

  function restart(): void {
    if (experience !== null) {
      beginVisitor(game.match.active.handedness);
      return;
    }
    practice?.reset();
    game.restart();
  }

  // ---- 자유 연습 · 대전 화면 ----

  const practiceSetup = new PracticeSetup(
    (choice) => {
      practiceSetup.hide();
      if (choice.kind === 'game') startFreeGame();
      else startPractice(choice.rack);
    },
    () => {
      practiceSetup.hide();
      openHome();
    },
  );
  const matchSetup = new MatchSetup(
    (choice) => {
      matchSetup.hide();
      startMatch(choice.participants, choice.totalFrames);
    },
    () => {
      matchSetup.hide();
      openHome();
    },
  );
  const onlineMatchSetup = new OnlineMatchSetup(
    (start) => startOnlineMatch(start),
    () => {
      onlineMatchSetup.hide();
      openHome();
    },
  );
  const teacherRegister = new TeacherRegister(() => {
    teacherRegister.hide();
    openHome();
  });
  const teacherDashboard = new TeacherDashboard(() => {
    teacherDashboard.hide();
    openHome();
  });
  ui.appendChild(practiceSetup.element);
  ui.appendChild(matchSetup.element);
  ui.appendChild(onlineMatchSetup.element);
  ui.appendChild(teacherRegister.element);
  ui.appendChild(teacherDashboard.element);

  tutorial = new TutorialUI(game, ui, {
    onSessionChange: ({ hideScoreboard }) => {
      // 핀 일부만 세우는 드릴에서는 점수가 의미가 없어 점수판을 감춘다
      scoreboard.element.classList.toggle('is-hidden', hideScoreboard);
    },
    onFreePractice: () => practiceSetup.show(),
    onMatch: () => matchSetup.show(),
    onOnlineMatch: () => onlineMatchSetup.show(),
    onSwitchPlayer: () => picker.show(),
    onRegisterStudent: () => teacherRegister.show(),
    onViewStudents: () => teacherDashboard.show(),
    onResumeGame: () => {
      scoreboard.element.classList.remove('is-hidden');
      refresh();
    },
    getResumableGame: () => resumableGame(),
  });

  const homeBtn = document.createElement('button');
  homeBtn.type = 'button';
  homeBtn.className = 'text-btn learn-btn';
  homeBtn.addEventListener('click', () => openHome());
  ui.appendChild(homeBtn);

  /**
   * 홈 버튼의 글자를 지금 상황에 맞춘다.
   *
   * 대전 중에는 이 버튼이 대전을 끝낸다. "홈"이라고만 적혀 있으면 잠깐
   * 나갔다 오는 버튼처럼 보여서, 4명이 치던 판이 예고 없이 사라진다.
   *
   * refresh()는 드래그하는 동안에도 계속 불린다. 바뀔 때만 다시 그린다.
   */
  let homeBtnQuitting: boolean | null = null;
  const syncHomeButton = (): void => {
    const quitting = matchInProgress();
    if (quitting === homeBtnQuitting) return;
    homeBtnQuitting = quitting;
    homeBtn.setAttribute('aria-label', quitting ? '대전 그만두고 홈으로' : '홈으로');
    homeBtn.classList.toggle('is-quit', quitting);
    homeBtn.innerHTML = `<span aria-hidden="true">${quitting ? '🚪' : '🏠'}</span><span class="btn-label"> ${
      quitting ? '대전 그만두기' : '홈'
    }</span>`;
  };
  syncHomeButton();

  const refresh = (): void => {
    const machine = game.machine;
    // 끝난 뒤에는 다음 공이 없다. 마지막 공 표시를 그대로 둔다
    if (!machine.isGameOver) hud.setFrame(machine.currentFrame, machine.ballInFrame);
    hud.setPosition(game.currentBoard);
    hud.setPower(game.input.state.power, game.input.state.active);
    scoreboard.renderMatch(game.match);
    syncHomeButton();
    keepScreenOn(motion.isRunning);

    const aiming = machine.phase === 'aiming' && !game.match.isMatchOver;
    if (experience !== null) {
      experienceScreen.syncCard(experience, {
        hand: game.match.active.handedness,
        motionOn: motion.isRunning,
        aiming,
        fresh: machine.lastResult === null,
      });
    }

    if (experience !== null && aiming && motion.isRunning) {
      hud.setHint(`${experience.visitorName} · 준비 → 백스윙 → 팔로스루 순서로 던져요`);
    } else if (practice !== null) {
      hud.setHint(`연습 중이에요. ${practice.throws}번 던졌어요`);
    } else if (game.match.isMatchOver) {
      // 다인전이면 이긴 사람 점수를 말한다. 마지막에 던진 사람 점수를
      // 그대로 쓰면, 배너는 "○○ 승리"인데 아래 한 줄은 딴 사람 점수다.
      const top = game.match.ranking[0];
      hud.setHint(
        game.match.isMultiplayer && top !== undefined
          ? `게임이 끝났어요! ${top.player.name} 승리, ${top.total}점이에요.`
          : `게임이 끝났어요! 점수는 ${machine.scorecard.total}점이에요.`,
      );
    } else if (machine.phase === 'aiming') {
      const who = game.match.isMultiplayer ? `${game.match.active.name}, ` : '';
      hud.setHint(
        motion.isRunning
          ? `${who}준비 → 백스윙 → 팔로스루 순서로 던져요`
          : `${who}아래로 끌어당겼다가 놓으면 공이 굴러가요`,
      );
    } else {
      hud.setHint('공이 굴러가는 중…');
    }
  };

  game.on({
    onStateChanged: refresh,
    onReady: () => {
      tutorial.handleReady();
      if (practice !== null) {
        // 연습 투구는 매번 같은 배치로 다시 세운다. 프레임이 쌓여 "게임 종료"에
        // 걸리지 않도록 매치도 함께 되돌린다 (튜토리얼 드릴과 같은 방침).
        game.match.reset();
        game.setupDrill(practice.rack);
      }
      refresh();
    },
    onThrowResolved: (result: MatchThrowResult) => {
      // 드릴 중에는 튜토리얼이 결과를 소비한다 — 핀 일부만 세운 드릴에서는
      // 기계가 계산한 "스트라이크!" 문구가 틀리므로 기본 배너를 막는다.
      const suppressBanner = tutorial.handleThrowResolved(result);

      if (practice !== null) {
        // 연습 투구 — 프레임도 점수도 없다. 세우지도 않은 핀까지 "쓰러졌다"고
        // 세므로(FrameMachine은 늘 10개로 센다) 고른 랙 안에서만 다시 센다.
        const rack = practice.rack;
        const knocked = result.knockedPins.filter((pin) => rack.includes(pin)).length;
        practice.record(knocked);
        hud.showBanner(practice.lastMessage ?? '');
        refresh();
        return;
      }

      refresh();
      if (suppressBanner) return;

      if (experience !== null && result.matchOver) {
        // 마지막 공의 "스트라이크!" 같은 배너를 잠깐 보여 준 뒤 결과 화면으로
        const session = experience;
        const score = game.match.ranking[0]?.total ?? 0;
        const rank = session.record(score);
        if (result.message !== null) hud.showBanner(result.message);
        window.clearTimeout(resultTimer);
        resultTimer = window.setTimeout(() => experienceScreen.showResult(session, score, rank), 2200);
        return;
      }

      if (result.matchOver) {
        const rank = game.match.ranking;
        const text = game.match.isMultiplayer
          ? `${rank[0]!.player.name} 승리! ${rank[0]!.total}점`
          : `끝! ${rank[0]!.total}점`;
        hud.showBanner(text, 4000);
        return;
      }

      // 배너는 한 번만 띄운다. 따로 두 번 띄우면 뒤엣것이 화면에 그려지기도
      // 전에 앞엣것을 덮어써, 다인전에서는 "스트라이크!"가 아예 보이지 않는다.
      const turnNote =
        result.turnChanged && game.match.isMultiplayer ? `${game.match.active.name} 차례` : null;

      // 차례 안내와 나란히 둘 수 있는 것은 축하뿐이다. 나머지 문구("다시 해
      // 볼까요?" 같은 것)는 방금 던진 사람에게 하는 조언이라, 차례가 넘어간
      // 뒤에 붙이면 누구한테 하는 말인지 어긋난다. 그때는 차례만 알린다.
      // 문자열이 아니라 isStrike/isSpare로 가른다 — 문구가 바뀌어도 안 깨진다.
      const isPraise = result.isStrike || result.isSpare;

      if (turnNote === null) {
        if (result.message !== null) hud.showBanner(result.message);
      } else if (isPraise && result.message !== null) {
        hud.showBanner(`${result.message} 이제 ${turnNote}`, 2600);
      } else {
        hud.showBanner(turnNote);
      }
    },
  });

  settings.subscribe(() => observe.syncToggles());

  // ---- 키보드 ----
  window.addEventListener('keydown', (e) => {
    if (e.repeat) return;
    // 이름이나 링크를 치는 중이거나 Ctrl+R 같은 브라우저 단축키면 게임이 끼어들지 않는다
    if (e.ctrlKey || e.metaKey || e.altKey || isTyping(e.target)) return;

    switch (e.key) {
      case 'ArrowLeft':
      case 'a':
      case 'A':
        game.nudge('left');
        return;
      case 'ArrowRight':
      case 'd':
      case 'D':
        game.nudge('right');
        return;
      case 'r':
      case 'R':
        restart();
        return;
      default:
        break;
    }

    // 디버그: 숫자 키로 쓰러진 핀 수를 직접 넣는다 (0 = 10개)
    if (debugMode && e.key >= '0' && e.key <= '9') {
      const digit = Number(e.key);
      game.debugKnock(digit === 0 ? 10 : digit);
    }
  });

  game.start();
  refresh();
  loading.classList.add('is-hidden');

  // ---- 첫 화면 정하기 ----

  // 수업용 딥링크 — 특정 레슨/영역을 바로 연다.
  const lessonParam = params.get('lesson');
  const areaParam = params.get('area');
  const hasDeepLink = lessonParam !== null || areaParam !== null;

  // ?player= 없이 딥링크만 들어오면 누가 보는지 알 수 없다. 그런데
  // PlayerStore는 저장된 사람이 하나라도 있으면 목록의 첫 사람을 현재로
  // 잡아 둔다 — "플레이어가 없으니 저장이 버려져 안전하다"는 말은 틀렸다.
  // 그대로 두면 링크를 여는 것만으로 그 학생의 진도·퀴즈 점수가 바뀌고,
  // 배우지도 않은 해금이 열린다. 그래서 시연 모드로 열고 저장을 막는다.
  if (hasDeepLink && resolved === null) {
    Progress.enterDemoMode();
    const badge = document.createElement('div');
    badge.className = 'demo-badge';
    badge.textContent = '시연 모드 · 배운 기록이 저장되지 않아요';
    ui.appendChild(badge);
  }

  if (hasDeepLink) {
    picker.hide();
    // 딥링크는 onPlayerReady()를 타지 않는다. 손을 맞추는 resetSolo()를
    // 여기서 직접 부르지 않으면 레인은 기본 오른손인데 드릴 목표 핀만
    // 그 학생의 손으로 미러링돼 반쪽만 뒤집힌 화면이 된다.
    tutorial.reloadProgress();
    resetSolo();
    refresh();

    if (lessonParam !== null) {
      tutorial.openLesson(lessonParam.toUpperCase());
    } else {
      const area = (areaParam ?? '').toUpperCase();
      const isAreaId = (v: string): v is AreaId => ['A', 'B', 'C', 'D', 'E'].includes(v);
      tutorial.openMenu(isAreaId(area) ? area : undefined);
    }
  } else if (resolved === null) {
    // 첫 화면: 동작 인식(체험실)이냐 마우스(교실)냐
    if (isMotionPage || params.get('mode') === 'motion') {
      const asked = params.get('frames');
      startExperience(asked === '2' ? 2 : asked === '3' ? 3 : modeSelect.chosenFrames);
    } else {
      modalNav.open(modeSelect);
    }
  } else {
    onPlayerReady();
  }

  if (debugMode) {
    const debug = new DebugPanel();
    ui.appendChild(debug.element);
    window.setInterval(() => debug.update(game), 100);
    // 콘솔에서 상태를 들여다보고 정해진 값으로 던져 볼 수 있게 노출한다.
    // 물리 튜닝과 수업 시연 준비에 쓴다.
    Object.assign(window, { bowling: { game, settings } });
    console.info('[디버그] 숫자 키 0~9 = 쓰러진 핀 수 직접 입력 (0은 10개).');
    console.info('[디버그] window.bowling.game 으로 상태를 볼 수 있습니다.');
  }
}

main().catch((error: unknown) => {
  const loading = document.getElementById('loading');
  if (loading !== null) {
    loading.textContent = '시작하지 못했습니다. 콘솔을 확인해 주세요.';
    loading.classList.remove('is-hidden');
  }
  console.error(error);
});
