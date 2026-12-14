/**
 * 모달 창 이동 — 창마다 같은 모양의 위쪽 바(← 뒤로 · 제목 · ✕ 닫기)를 달고,
 * 어느 창에서 어느 창으로 왔는지 기억해 "뒤로"가 바로 전 창으로 돌아가게 한다.
 *
 * 창 목록(☰)에서 배경 고르기를 열면 뒤로 → 창 목록, 첫 화면에서 로그인
 * 창으로 가면 뒤로 → 첫 화면, 하는 식이다. 게임 화면에서 바로 연 창은
 * 뒤로 갈 곳이 없으니 ✕ 닫기만 보인다.
 *
 * 창들은 서로 모른다. 여는 쪽이 modalNav.open(창, true)로 "지금 창에서
 * 이어서 연다"고 알려 주기만 하면 된다.
 */

export interface NavModal {
  readonly element: HTMLElement;
  show(): void;
  hide(): void;
}

class ModalNavigator {
  private stack: NavModal[] = [];
  private current: NavModal | null = null;

  /** 지금 화면에 떠 있는(이 내비게이터로 연) 창 */
  private live(): NavModal | null {
    const c = this.current;
    return c !== null && !c.element.hidden ? c : null;
  }

  /**
   * 창을 연다. fromCurrent면 지금 떠 있는 창을 숨기고 기록해 둬서
   * 새 창의 "뒤로"가 그 창으로 돌아오게 한다.
   */
  open(modal: NavModal, fromCurrent = false): void {
    const prev = this.live();
    if (fromCurrent && prev !== null && prev !== modal) {
      prev.hide();
      this.stack.push(prev);
    } else if (!fromCurrent) {
      this.stack = [];
    }
    this.current = modal;
    modal.show();
  }

  /** 이 창의 뒤로 갈 곳이 있는가 — 위쪽 바에 "← 뒤로"를 보일지 정한다 */
  canGoBack(modal: NavModal): boolean {
    return this.current === modal && this.stack.length > 0;
  }

  back(modal: NavModal): void {
    modal.hide();
    const prev = this.stack.pop() ?? null;
    this.current = prev;
    prev?.show();
  }

  close(modal: NavModal): void {
    modal.hide();
    if (this.current === modal) {
      this.current = null;
      this.stack = [];
    }
  }

  /** 다른 길(예: 시작 버튼)로 창이 닫혔을 때 기록을 비운다 */
  forget(modal: NavModal): void {
    if (this.current === modal) {
      this.current = null;
      this.stack = [];
    }
  }
}

export const modalNav = new ModalNavigator();

/**
 * 창 맨 위 바 — 왼쪽 "← 뒤로", 가운데 작은 제목(있으면), 오른쪽 "✕".
 * 뒤로 갈 곳이 없으면 왼쪽은 빈칸으로 둬 제목이 가운데에 머문다.
 */
export function modalBar(opts: { title?: string; back: boolean; close: boolean }): string {
  const back = opts.back
    ? '<button type="button" class="modal-nav-btn" data-nav="back" aria-label="뒤로">← 뒤로</button>'
    : '<span class="modal-nav-spacer"></span>';
  const close = opts.close
    ? '<button type="button" class="modal-nav-btn modal-nav-close" data-nav="close" aria-label="닫기">✕</button>'
    : '<span class="modal-nav-spacer"></span>';
  return `<div class="modal-bar">${back}<span class="modal-bar-title">${opts.title ?? ''}</span>${close}</div>`;
}

/** 창의 click 처리기 맨 앞에서 부른다. 바의 버튼이었으면 true */
export function handleModalNav(e: Event, modal: NavModal): boolean {
  const btn = (e.target as HTMLElement).closest<HTMLElement>('[data-nav]');
  if (btn === null || !modal.element.contains(btn)) return false;
  if (btn.dataset['nav'] === 'back') modalNav.back(modal);
  else modalNav.close(modal);
  return true;
}
