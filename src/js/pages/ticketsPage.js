import {
  checkIsExpiringSoon,
  escapeHtml,
  formatDateTimeWithSeconds,
  parseTags,
  showToast,
  normalizeDateInput,
  getBackgroundLayerStyle,
  GLASS_CARD_OPACITY,
} from '../utils.js';
import { animateNumber, captureCardRects, flipCards, sortByCustomOrder, copyWithFeedback, isFavorite, parseCollapsedIds, toggleCollapsedId, prefersReducedMotion } from '../animations.js';
const APP_VERSION = __APP_VERSION__;
// bwip-js／qrious 體積大，只在核銷模式真的要畫條碼／QR 時才動態載入（各自拆成獨立 chunk、由 SW 快取），
// 不要綁進 ticketsPage 主 chunk 拖慢首屏。
let bwipjsPromise = null;
let qriousPromise = null;
const loadBwipjs = () => (bwipjsPromise ??= import('bwip-js').then((mod) => mod.default ?? mod));
const loadQRious = () => (qriousPromise ??= import('qrious').then((mod) => mod.default ?? mod));

const VIEW_META = {
  active: { title: '待使用票券', empty: '目前沒有待使用票券', icon: 'fa-ticket' },
  completed: { title: '已使用票券', empty: '目前沒有已使用票券', icon: 'fa-check-circle' },
  deleted: { title: '回收桶', empty: '回收桶是空的', icon: 'fa-trash' },
};
const ORIGINAL_IMAGE_FILTER_TAG = '__has_original_image__';
const EXPIRY_URGENT_FILTER_TAG = '__expiry_urgent__';
const DUPLICATE_FILTER_TAG = '__duplicate_serial__';
const COMPLETED_FILTER_TAG = '__completed__';
const NO_SERIAL_FILTER_TAG = '__no_serial__';
const SWIPE_HINT_STORAGE_KEY = 'wallet_swipe_hint_seen_v1';
const COLLAPSED_CARDS_STORAGE_KEY = 'wallet_collapsed_cards_v1';
const NAME_EXPANDED_STORAGE_KEY = 'wallet_name_expanded_v1';
let swipeHintShownInSession = false;

function parseExpiryToTime(expiry) {
  if (!expiry) return Number.MAX_SAFE_INTEGER;
  const normalized = normalizeDateInput(expiry).trim();
  const match = normalized.match(/^(\d{4})\/(\d{1,2})\/(\d{1,2})$/);
  if (!match) return Number.MAX_SAFE_INTEGER;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (!year || month < 1 || month > 12 || day < 1 || day > 31) return Number.MAX_SAFE_INTEGER;
  const date = new Date(year, month - 1, day);
  return Number.isNaN(date.getTime()) ? Number.MAX_SAFE_INTEGER : date.getTime();
}

function getExpiryState(expiry, notifyDays = 7) {
  if (!expiry) return 'normal';
  const expiryTime = parseExpiryToTime(expiry);
  if (!Number.isFinite(expiryTime) || expiryTime === Number.MAX_SAFE_INTEGER) return 'normal';

  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const expiryDate = new Date(expiryTime);
  expiryDate.setHours(0, 0, 0, 0);

  const diffDays = Math.round((expiryDate.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));
  if (diffDays < 0) return 'expired';
  if (diffDays === 0) return 'today';
  if (checkIsExpiringSoon(expiry, notifyDays)) return 'soon';
  return 'normal';
}

function getExpiryCountdownLabel(expiry) {
  if (!expiry) return '';
  const expiryTime = parseExpiryToTime(expiry);
  if (!Number.isFinite(expiryTime) || expiryTime === Number.MAX_SAFE_INTEGER) return '';

  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const expiryDate = new Date(expiryTime);
  expiryDate.setHours(0, 0, 0, 0);

  const diffDays = Math.round((expiryDate.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));
  if (diffDays === 0) return 'D-day';
  if (diffDays > 0) return `D-${diffDays}`;
  return `逾期${Math.abs(diffDays)}天`;
}

function getDuplicateSerialSet(tasks) {
  const counts = new Map();
  tasks.forEach((ticket) => {
    if (!ticket.isDeleted && ticket.serial) counts.set(ticket.serial, (counts.get(ticket.serial) || 0) + 1);
  });
  return new Set([...counts.entries()].filter(([, count]) => count > 1).map(([serial]) => serial));
}

function getSortComparator(sortType) {
  if (sortType === 'newest') return (a, b) => (b.createdAt || 0) - (a.createdAt || 0);
  if (sortType === 'oldest') return (a, b) => (a.createdAt || 0) - (b.createdAt || 0);
  return (a, b) => {
    const da = parseExpiryToTime(a.expiry);
    const db = parseExpiryToTime(b.expiry);
    return da - db;
  };
}

const BARCODE_BCID_MAP = {
  CODE_128: 'code128',
  CODE_39: 'code39',
  CODE_93: 'code93',
  EAN_13: 'ean13',
  EAN_8: 'ean8',
  UPC_A: 'upca',
  UPC_E: 'upce',
  ITF: 'interleaved2of5',
  PDF_417: 'pdf417',
  DATA_MATRIX: 'datamatrix',
  AZTEC: 'azteccode',
  CODABAR: 'codabar',
  QR_CODE: 'qrcode',
};

function resolveBarcodeBcid(format) {
  if (!format) return 'code128';
  return BARCODE_BCID_MAP[format] || 'code128';
}

function clamp(value, min, max, fallback) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, num));
}

function hexToRgba(hex, alpha = 1) {
  const normalized = String(hex || '').trim();
  const fallback = `rgba(255, 255, 255, ${clamp(alpha, 0, 1, 0.95)})`;
  if (!normalized) return fallback;
  const pureHex = normalized.replace('#', '');
  if (![3, 6].includes(pureHex.length) || /[^0-9a-f]/i.test(pureHex)) return fallback;
  const expanded = pureHex.length === 3
    ? pureHex.split('').map((char) => `${char}${char}`).join('')
    : pureHex;
  const r = parseInt(expanded.slice(0, 2), 16);
  const g = parseInt(expanded.slice(2, 4), 16);
  const b = parseInt(expanded.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${clamp(alpha, 0, 1, 0.95)})`;
}

export class TicketsPage {
  constructor(app, view) {
    this.app = app;
    this.view = view;
    this.toolbarScrollHandler = null;
    this.backgroundInsetHandler = null;
    this.backgroundRotationTimer = null;
    this.backgroundRotationIndex = 0;
    this.lastSelectedCount = null;
    this.continueBatchHint = false;
    this.continueBatchHintTimer = null;
    this.searchIsComposing = false;
    this.collapsedIds = this.loadCollapsedIds();
    this.nameExpandedIds = this.loadNameExpandedIds();
    this.cardFormat = 'standard';
    try { this.openSection = window.localStorage?.getItem('wallet_name_section_v1') || null; }
    catch { this.openSection = null; }
  }

  loadNameExpandedIds() {
    try { return parseCollapsedIds(window.localStorage?.getItem(NAME_EXPANDED_STORAGE_KEY)); }
    catch { return new Set(); }
  }

  saveNameExpandedIds() {
    try { window.localStorage?.setItem(NAME_EXPANDED_STORAGE_KEY, JSON.stringify([...this.nameExpandedIds])); }
    catch { /* ignore storage errors */ }
  }

  loadCollapsedIds() {
    try { return parseCollapsedIds(window.localStorage?.getItem(COLLAPSED_CARDS_STORAGE_KEY)); }
    catch { return new Set(); }
  }

  saveCollapsedIds() {
    try { window.localStorage?.setItem(COLLAPSED_CARDS_STORAGE_KEY, JSON.stringify([...this.collapsedIds])); }
    catch { /* ignore storage errors */ }
  }

  isTouchGestureAvailable() {
    return (
      typeof window !== 'undefined'
      && ('ontouchstart' in window || navigator.maxTouchPoints > 0)
    );
  }

  isSwipeGestureEnabled() {
    return this.app?.state?.settings?.swipeGesturesEnabled !== false;
  }

  getSwipeTriggerDistance() {
    const configured = Number(this.app?.state?.settings?.swipeTriggerDistance);
    if (!Number.isFinite(configured)) return 72;
    return Math.max(40, Math.min(120, configured));
  }

  triggerHapticFeedback(pattern = 12) {
    if (typeof navigator === 'undefined' || typeof navigator.vibrate !== 'function') return;
    try {
      navigator.vibrate(pattern);
    } catch (_error) {
      // Ignore unsupported vibration errors on some browsers.
    }
  }

  showSwipeHintIfNeeded() {
    if (swipeHintShownInSession) {
      try {
        if (window.localStorage?.getItem(SWIPE_HINT_STORAGE_KEY) !== '1') {
          swipeHintShownInSession = false;
        }
      } catch (_error) {
        // Ignore storage errors.
      }
    }
    if (swipeHintShownInSession) return;
    if (!this.isTouchGestureAvailable()) return;
    if (!this.isSwipeGestureEnabled()) return;
    if (!['active', 'completed', 'deleted'].includes(this.view)) return;

    let seen = false;
    try {
      seen = window.localStorage?.getItem(SWIPE_HINT_STORAGE_KEY) === '1';
    } catch (_error) {
      seen = false;
    }
    if (seen) {
      swipeHintShownInSession = true;
      return;
    }

    swipeHintShownInSession = true;
    try {
      window.localStorage?.setItem(SWIPE_HINT_STORAGE_KEY, '1');
    } catch (_error) {
      // Ignore storage errors (private mode / storage disabled).
    }

    const hints = {
      active: '手勢快捷：左滑核銷、右滑回收、長按多選',
      completed: '手勢快捷：左滑還原、右滑回收、長按多選',
      deleted: '手勢快捷：左滑清除、右滑還原、長按多選',
    };
    showToast(hints[this.view] || '已啟用手勢快捷操作', 'success', 1600);
  }

  async handleSwipeAction(ticket, direction) {
    if (!ticket) return false;

    if (this.view === 'active') {
      if (ticket.isDeleted) return false;

      if (direction === 'left') {
        this.openRedeemModeModal(ticket);
        this.triggerHapticFeedback(14);
        return true;
      }

      if (direction === 'right') {
        const ok = window.confirm(`確定將「${ticket.productName || '未命名票券'}」移至回收桶？`);
        if (!ok) return false;
        ticket.isDeleted = true;
        ticket.deletedAt = Date.now();
        ticket.pinned = false;
        await this.app.persistTasks();
        this.triggerHapticFeedback([14, 28, 14]);
        showToast('已移至回收桶', 'success');
        this.render();
        return true;
      }
    }

    if (this.view === 'completed') {
      if (ticket.isDeleted || !ticket.completed) return false;

      if (direction === 'left') {
        const ok = window.confirm(`確定將「${ticket.productName || '未命名票券'}」改回待使用？`);
        if (!ok) return false;
        ticket.completed = false;
        ticket.completedAt = undefined;
        ticket.pinned = false;
        await this.app.persistTasks();
        this.triggerHapticFeedback(14);
        showToast('已改回待使用', 'success');
        this.render();
        return true;
      }

      if (direction === 'right') {
        const ok = window.confirm(`確定將「${ticket.productName || '未命名票券'}」移至回收桶？`);
        if (!ok) return false;
        ticket.isDeleted = true;
        ticket.deletedAt = Date.now();
        ticket.pinned = false;
        await this.app.persistTasks();
        this.triggerHapticFeedback([14, 28, 14]);
        showToast('已移至回收桶', 'success');
        this.render();
        return true;
      }
    }

    if (this.view === 'deleted') {
      if (!ticket.isDeleted) return false;

      if (direction === 'right') {
        const ok = window.confirm(`確定還原「${ticket.productName || '未命名票券'}」？`);
        if (!ok) return false;
        ticket.isDeleted = false;
        ticket.deletedAt = undefined;
        ticket.completed = false;
        ticket.completedAt = undefined;
        ticket.pinned = false;
        await this.app.persistTasks();
        this.triggerHapticFeedback(14);
        showToast('已還原票券，並改回待使用', 'success');
        this.render();
        return true;
      }

      if (direction === 'left') {
        const ok = window.confirm(`確定永久刪除「${ticket.productName || '未命名票券'}」？此操作無法復原。`);
        if (!ok) return false;
        this.app.state.tasks = this.app.state.tasks.filter((item) => item.id !== ticket.id);
        await this.app.persistTasks();
        this.triggerHapticFeedback([22, 40, 22]);
        showToast('已永久刪除', 'success');
        this.render();
        return true;
      }
    }

    return false;
  }

  bindCardSwipeGesture(card) {
    if (!this.isTouchGestureAvailable()) return;
    if (!this.isSwipeGestureEnabled()) return;
    if (!card.dataset.swipeEnabled) return;

    const interactiveSelector = 'button, a, input, textarea, select, label, [data-no-swipe], .ticket-card-actions';
    const SWIPE_LOCK_DISTANCE = 10;
    const SWIPE_TRIGGER_DISTANCE = this.getSwipeTriggerDistance();
    const SWIPE_HINT_DISTANCE = Math.max(24, Math.floor(SWIPE_TRIGGER_DISTANCE * 0.55));
    const SWIPE_CLAMP_DISTANCE = 92;
    const SWIPE_PREVENT_CLICK_DISTANCE = 16;
    const LONG_PRESS_MS = 430;
    const LONG_PRESS_MOVE_TOLERANCE = 10;
    let tracking = false;
    let horizontalSwipe = false;
    let startX = 0;
    let startY = 0;
    let currentOffset = 0;
    let swipeHintNotified = false;
    let longPressTriggered = false;
    let longPressTimer = null;

    const clearLongPressTimer = () => {
      if (!longPressTimer) return;
      clearTimeout(longPressTimer);
      longPressTimer = null;
    };

    const resetSwipeVisual = (animated = true) => {
      card.classList.remove('ticket-card--swiping', 'ticket-card--swipe-left', 'ticket-card--swipe-right', 'ticket-card--swipe-ready');
      if (animated) {
        card.classList.add('ticket-card--swipe-release');
      } else {
        card.classList.remove('ticket-card--swipe-release');
      }
      card.style.removeProperty('--ticket-swipe-offset');
      swipeHintNotified = false;
    };

    const setSwipeOffset = (offset) => {
      const limited = Math.max(-SWIPE_CLAMP_DISTANCE, Math.min(SWIPE_CLAMP_DISTANCE, offset));
      currentOffset = limited;
      const absOffset = Math.abs(limited);
      card.style.setProperty('--ticket-swipe-offset', `${limited}px`);
      card.classList.add('ticket-card--swiping');
      card.classList.toggle('ticket-card--swipe-left', limited < -18);
      card.classList.toggle('ticket-card--swipe-right', limited > 18);
      const ready = absOffset >= SWIPE_HINT_DISTANCE;
      card.classList.toggle('ticket-card--swipe-ready', ready);
      if (ready && !swipeHintNotified) {
        swipeHintNotified = true;
        this.triggerHapticFeedback(8);
      }
    };

    card.addEventListener('transitionend', () => {
      if (Math.abs(currentOffset) > 0.5) return;
      card.classList.remove('ticket-card--swipe-release');
    });

    card.addEventListener('touchstart', (event) => {
      if (event.touches.length !== 1) return;
      if (event.target.closest(interactiveSelector)) return;
      const inSelectionMode = this.app.state.ui.selectionMode;
      tracking = true;
      horizontalSwipe = false;
      longPressTriggered = false;
      startX = event.touches[0].clientX;
      startY = event.touches[0].clientY;
      currentOffset = 0;
      swipeHintNotified = false;
      card.dataset.swipeSuppressClick = '0';
      card.classList.remove('ticket-card--swipe-release');

      clearLongPressTimer();
      if (!inSelectionMode) {
        longPressTimer = setTimeout(() => {
          longPressTimer = null;
          if (!tracking) return;
          const ticketId = card.dataset.ticketId;
          if (!ticketId) return;
          longPressTriggered = true;
          tracking = false;
          horizontalSwipe = false;
          currentOffset = 0;
          card.dataset.swipeSuppressClick = '1';
          resetSwipeVisual(false);
          this.app.state.ui.selectionMode = true;
          this.app.state.ui.selectedIds.add(ticketId);
          this.hideContinueBatchHint();
          this.triggerHapticFeedback([12, 30, 12]);
          showToast('已進入多選模式', 'success', 900);
          this.render();
        }, LONG_PRESS_MS);
      }
    }, { passive: true });

    card.addEventListener('touchmove', (event) => {
      if (!tracking || event.touches.length !== 1) return;
      const dx = event.touches[0].clientX - startX;
      const dy = event.touches[0].clientY - startY;
      if (Math.abs(dx) > LONG_PRESS_MOVE_TOLERANCE || Math.abs(dy) > LONG_PRESS_MOVE_TOLERANCE) {
        clearLongPressTimer();
      }

      if (!horizontalSwipe) {
        if (Math.abs(dx) < SWIPE_LOCK_DISTANCE && Math.abs(dy) < SWIPE_LOCK_DISTANCE) return;
        horizontalSwipe = Math.abs(dx) > Math.abs(dy) * 1.15;
        if (!horizontalSwipe) {
          tracking = false;
          resetSwipeVisual(false);
          return;
        }
      }

      event.preventDefault();
      setSwipeOffset(dx);
      if (Math.abs(dx) >= SWIPE_PREVENT_CLICK_DISTANCE) {
        card.dataset.swipeSuppressClick = '1';
      }
    }, { passive: false });

    card.addEventListener('touchcancel', () => {
      clearLongPressTimer();
      tracking = false;
      horizontalSwipe = false;
      longPressTriggered = false;
      currentOffset = 0;
      resetSwipeVisual(true);
    });

    card.addEventListener('touchend', async () => {
      clearLongPressTimer();
      if (longPressTriggered) {
        longPressTriggered = false;
        return;
      }
      if (!tracking) return;
      tracking = false;
      const finalOffset = currentOffset;
      const ticketId = card.dataset.ticketId;
      const ticket = this.app.state.tasks.find((item) => item.id === ticketId);
      const shouldTrigger = horizontalSwipe && Math.abs(finalOffset) >= SWIPE_TRIGGER_DISTANCE;
      horizontalSwipe = false;
      currentOffset = 0;
      if (!shouldTrigger || !ticket) {
        resetSwipeVisual(true);
        return;
      }

      const direction = finalOffset < 0 ? 'left' : 'right';
      try {
        await this.handleSwipeAction(ticket, direction);
      } finally {
        resetSwipeVisual(true);
      }
    }, { passive: true });
  }

  clearBackgroundRotationTimer() {
    if (this.backgroundRotationTimer) {
      window.clearInterval(this.backgroundRotationTimer);
      this.backgroundRotationTimer = null;
    }
  }

  clearBackgroundInsetHandler() {
    if (this.backgroundInsetHandler) {
      window.removeEventListener('resize', this.backgroundInsetHandler);
      window.removeEventListener('orientationchange', this.backgroundInsetHandler);
      window.visualViewport?.removeEventListener('resize', this.backgroundInsetHandler);
      this.backgroundInsetHandler = null;
    }
  }

  updateBackgroundLayerInset() {
    const layer = this.app.getRoot()?.querySelector('.ticket-view-bg-layer');
    if (!layer) return;
    const topBar = this.app.getRoot()?.querySelector('#tickets-top-bar');
    if (!topBar) {
      layer.style.top = '0px';
      return;
    }
    const rect = topBar.getBoundingClientRect();
    const insetTop = Math.max(0, Math.round(rect.bottom));
    layer.style.top = `${insetTop}px`;
  }

  syncTopBarSpacer() {
    const root = this.app.getRoot();
    const topBar = root?.querySelector('#tickets-top-bar');
    const spacer = root?.querySelector('#tickets-top-bar-spacer');
    if (!topBar || !spacer) return;
    // Fixed bar sits 12px below the safe-area top; keep 12px breathing room under it too.
    spacer.style.height = `${topBar.offsetHeight + 24}px`;
  }

  startBackgroundRotation(backgroundImages, showBackground) {
    this.clearBackgroundRotationTimer();
    if (!showBackground) return;
    if (!Array.isArray(backgroundImages) || backgroundImages.length <= 1) return;

    this.backgroundRotationTimer = window.setInterval(() => {
      const layer = this.app.getRoot()?.querySelector('.ticket-view-bg-layer');
      if (!layer) {
        this.clearBackgroundRotationTimer();
        return;
      }
      this.backgroundRotationIndex = (this.backgroundRotationIndex + 1) % backgroundImages.length;
      layer.style.backgroundImage = `url('${backgroundImages[this.backgroundRotationIndex]}')`;
      const blurLayer = this.app.getRoot()?.querySelector('.ticket-view-bg-blur');
      if (blurLayer) blurLayer.style.backgroundImage = layer.style.backgroundImage;
    }, 8000);
  }

  cycleBackground(backgroundImages) {
    if (!Array.isArray(backgroundImages) || backgroundImages.length <= 1) return false;
    const layer = this.app.getRoot()?.querySelector('.ticket-view-bg-layer');
    if (!layer) return false;
    this.backgroundRotationIndex = (this.backgroundRotationIndex + 1) % backgroundImages.length;
    layer.style.backgroundImage = `url('${backgroundImages[this.backgroundRotationIndex]}')`;
    const blurLayer = this.app.getRoot()?.querySelector('.ticket-view-bg-blur');
    if (blurLayer) blurLayer.style.backgroundImage = layer.style.backgroundImage;
    return true;
  }

  clearContinueBatchHintTimer() {
    if (this.continueBatchHintTimer) {
      clearTimeout(this.continueBatchHintTimer);
      this.continueBatchHintTimer = null;
    }
  }

  hideContinueBatchHint() {
    this.clearContinueBatchHintTimer();
    this.continueBatchHint = false;
  }

  showContinueBatchHint() {
    this.clearContinueBatchHintTimer();
    this.continueBatchHint = true;
    this.continueBatchHintTimer = setTimeout(() => {
      this.continueBatchHint = false;
      this.continueBatchHintTimer = null;
      if (this.app?.router?.currentHash === this.view && this.app.state.ui.selectionMode) {
        this.render();
      }
    }, 2000);
  }

  pickTemplateForBatch() {
    const templates = this.app.state.templates || [];
    return new Promise((resolve) => {
      const modal = document.createElement('div');
      modal.className = 'fixed inset-0 z-[90] bg-black/45 backdrop-blur-sm flex items-center justify-center p-4';
      modal.innerHTML = `
        <div class="w-full max-w-md rounded-2xl border border-wabi-border bg-white shadow-2xl p-4">
          <h3 class="text-lg font-semibold text-wabi-primary mb-1">選擇範本</h3>
          <p class="text-sm text-wabi-text-secondary mb-3">請選擇要批次套用的範本</p>
          <div class="space-y-2 max-h-72 overflow-auto">
            ${templates.map((template, index) => `
              <button type="button" data-pick-template="${index}" class="w-full text-left px-3 py-2 rounded-lg border border-wabi-border hover:bg-wabi-primary/5">
                <p class="text-sm font-medium truncate">${escapeHtml(template.label || template.productName || '未命名範本')}</p>
                <p class="text-xs text-wabi-text-secondary truncate">${escapeHtml(template.productName || '')}</p>
              </button>
            `).join('')}
          </div>
          <div class="flex justify-end mt-3">
            <button type="button" data-cancel-template class="px-4 py-2 rounded-lg border border-wabi-border text-sm">取消</button>
          </div>
        </div>
      `;

      const onKeydown = (event) => {
        if (event.key === 'Escape') cleanup(null);
      };

      const cleanup = (template) => {
        window.removeEventListener('keydown', onKeydown);
        modal.remove();
        resolve(template || null);
      };

      modal.addEventListener('click', (event) => {
        if (event.target === modal) cleanup(null);
      });

      modal.querySelector('[data-cancel-template]')?.addEventListener('click', () => cleanup(null));
      modal.querySelectorAll('[data-pick-template]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const index = Number(btn.dataset.pickTemplate);
          cleanup(templates[index]);
        });
      });

      document.body.appendChild(modal);
      window.addEventListener('keydown', onKeydown);
    });
  }

  // 行動支付清單：列出全部支付，點哪個開哪個（沒有預設支付）。
  openPaymentPicker() {
    const presets = (this.app.state.settings.redeemUrlPresets || [])
      .filter((preset) => String(preset?.url || '').trim());
    if (!presets.length) {
      showToast('尚未建立行動支付，請先到設定「行動支付清單」新增', 'error');
      return;
    }
    const modal = document.createElement('div');
    modal.className = 'fixed inset-0 z-[110] bg-black/55 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4';
    modal.innerHTML = `
      <div class="w-full max-w-md rounded-t-2xl sm:rounded-2xl border border-wabi-border bg-white shadow-2xl p-4">
        <h3 class="text-lg font-semibold text-wabi-primary mb-3">選擇行動支付</h3>
        <div class="space-y-2 max-h-[60vh] overflow-auto">
          ${presets.map((preset, index) => `
            <button type="button" data-pick-payment="${index}" class="w-full text-left px-4 py-3 rounded-xl border border-wabi-border hover:bg-wabi-primary/5 active:bg-wabi-primary/10">
              <p class="text-base font-semibold truncate">${escapeHtml(preset.label || '未命名支付')}</p>
              <p class="text-xs text-wabi-text-secondary truncate">${escapeHtml(preset.url || '')}</p>
            </button>
          `).join('')}
        </div>
        <button type="button" data-cancel-payment class="mt-3 w-full min-h-11 rounded-xl border border-wabi-border text-sm">取消</button>
      </div>
    `;

    const cleanup = () => {
      modal.remove();
      window.removeEventListener('keydown', onKeydown, true);
    };
    // capture 攔截 Escape，避免連核銷畫面一起關掉。
    const onKeydown = (event) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      cleanup();
    };

    modal.addEventListener('click', (event) => {
      if (event.target === modal) cleanup();
    });
    modal.querySelectorAll('[data-pick-payment]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const picked = presets[Number(btn.dataset.pickPayment)];
        cleanup();
        if (picked?.url) window.open(picked.url, '_blank', 'noopener');
      });
    });
    modal.querySelector('[data-cancel-payment]')?.addEventListener('click', cleanup);

    document.body.appendChild(modal);
    window.addEventListener('keydown', onKeydown, true);
  }

  pickTagsForBatch(mode = 'add') {
    const allTags = [...new Set(this.app.state.tasks.flatMap((ticket) => ticket.tags || []))].sort();
    const title = mode === 'remove' ? '批次移除標籤' : '批次新增標籤';
    const hint = mode === 'remove' ? '選擇要移除的標籤，可再輸入其他標籤' : '選擇要新增的標籤，可再輸入其他標籤';

    return new Promise((resolve) => {
      const selectedTags = new Set();
      const modal = document.createElement('div');
      modal.className = 'fixed inset-0 z-[90] bg-black/45 backdrop-blur-sm flex items-center justify-center p-4';
      modal.innerHTML = `
        <div class="w-full max-w-md rounded-2xl border border-wabi-border bg-white shadow-2xl p-4">
          <h3 class="text-lg font-semibold text-wabi-primary mb-1">${title}</h3>
          <p class="text-sm text-wabi-text-secondary mb-3">${hint}</p>
          <div class="max-h-40 overflow-auto mb-3 flex flex-wrap gap-2">
            ${allTags.length
              ? allTags.map((tag) => `<button type="button" data-tag-chip="${escapeHtml(tag)}" class="px-2.5 py-1 rounded-full text-xs border border-wabi-border hover:bg-wabi-primary/5">#${escapeHtml(tag)}</button>`).join('')
              : '<p class="text-xs text-wabi-text-secondary">尚無既有標籤</p>'}
          </div>
          <input id="batch-tags-input" placeholder="輸入標籤（可逗號分隔）" class="w-full px-3 py-2 rounded-lg border border-wabi-border mb-3" />
          <div class="flex gap-2 justify-end">
            <button type="button" data-cancel-tags class="px-3 py-2 rounded-lg border border-wabi-border text-sm">取消</button>
            <button type="button" data-confirm-tags class="px-3 py-2 rounded-lg bg-wabi-primary text-white text-sm">確認</button>
          </div>
        </div>
      `;

      const cleanup = (payload) => {
        modal.remove();
        resolve(payload || { cancelled: true, tags: [] });
      };

      modal.addEventListener('click', (event) => {
        if (event.target === modal) cleanup({ cancelled: true, tags: [] });
      });

      modal.querySelectorAll('[data-tag-chip]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const tag = btn.dataset.tagChip;
          if (!tag) return;
          if (selectedTags.has(tag)) {
            selectedTags.delete(tag);
            btn.classList.remove('bg-wabi-primary', 'text-white', 'border-wabi-primary');
          } else {
            selectedTags.add(tag);
            btn.classList.add('bg-wabi-primary', 'text-white', 'border-wabi-primary');
          }
        });
      });

      const input = modal.querySelector('#batch-tags-input');
      modal.querySelector('[data-cancel-tags]')?.addEventListener('click', () => cleanup({ cancelled: true, tags: [] }));
      modal.querySelector('[data-confirm-tags]')?.addEventListener('click', () => {
        const inputTags = parseTags(input.value || '');
        const tags = [...new Set([...selectedTags, ...inputTags])];
        cleanup({ cancelled: false, tags });
      });

      document.body.appendChild(modal);
      input.focus();
    });
  }

  openRedeemModeModal(ticket, { enterFrom = 0, pureOriginal: initialPureOriginal = false } = {}) {
    let filteredTickets = this.filterTickets();
    // 名稱清單分區開啟時，核銷左右滑動只切換同分區卡片。
    if (this.cardFormat === 'name' && this.openSection) {
      const inSection = (t) => {
        const tags = (t.tags || []).filter(Boolean);
        return this.openSection === '__untagged__' ? !tags.length : tags.includes(this.openSection);
      };
      const sectionTickets = filteredTickets.filter(inSection);
      if (sectionTickets.some((t) => t.id === ticket.id)) filteredTickets = sectionTickets;
    }
    const currentTicketIndex = Math.max(0, filteredTickets.findIndex((item) => item.id === ticket.id));
    const ticketCount = filteredTickets.length;
    const originalImage = ticket.originalImage || '';
    const isBatchTicket = (ticket.tags || []).includes('批量生成');
    const displayImage = isBatchTicket ? (ticket.image || originalImage) : originalImage;
    const hasOriginalImage = !!displayImage;
    const hasBarcodeSource = !!ticket.serial;
    const defaultMode = hasOriginalImage ? 'original' : 'barcode';
    const keywords = (this.app.state.settings.specificViewKeywords || []).length
      ? this.app.state.settings.specificViewKeywords
      : ['MOMO', '85度C'];
    const searchTarget = `${ticket.productName || ''}${(ticket.tags || []).join('')}`.toUpperCase();
    const isSpecificView = keywords.some((kw) => searchTarget.includes((kw || '').toUpperCase()));

    if (!hasOriginalImage && !hasBarcodeSource) {
      showToast('此票券缺少原圖與序號，無法開啟核銷模式', 'error');
      return;
    }

    // 行動支付：清單非空才顯示支付按鈕，點了開清單選支付（沒有預設）。
    const hasPayments = (this.app.state.settings.redeemUrlPresets || [])
      .some((preset) => String(preset?.url || '').trim());

    const bcid = resolveBarcodeBcid(ticket.barcodeFormat);
    const safeBcid = ['qrcode', 'datamatrix', 'azteccode', 'pdf417', 'maxicode'].includes(bcid)
      ? 'code128'
      : bcid;

    const modal = document.createElement('div');
    modal.className = 'fixed inset-0 z-[95] bg-black/72 backdrop-blur-sm flex items-center justify-center p-0';
    modal.innerHTML = `
      <div id="redeem-shell" class="w-full h-full rounded-none border-0 bg-white shadow-2xl p-3 md:p-4 flex flex-col relative">
        <div id="redeemed-stamp" class="${ticket.completed ? '' : 'hidden'} pointer-events-none absolute left-1/2 top-1/2 z-20 -translate-x-1/2 -translate-y-1/2 rotate-[-12deg] rounded-lg border-4 border-red-600 bg-white/75 px-4 py-1.5 text-3xl font-black tracking-widest text-red-600 opacity-90">已核銷</div>
        <div class="absolute right-4 bottom-4 z-30 flex flex-col items-end gap-2">
          <button type="button" data-pure-payment data-redeem-keepopen="1" class="hidden min-h-11 px-5 rounded-full bg-wabi-primary/90 text-white text-sm font-semibold shadow-lg backdrop-blur-sm">開啟行動支付</button>
          <button type="button" data-pure-redeem data-redeem-keepopen="1" class="hidden min-h-11 px-5 rounded-full ${ticket.completed ? 'bg-red-600/90' : 'bg-emerald-600/90'} text-white text-sm font-semibold shadow-lg backdrop-blur-sm">${ticket.completed ? '移至回收桶' : '標記核銷'}</button>
        </div>
        <div id="redeem-header" data-redeem-keepopen="1" class="flex items-start justify-between gap-3 mb-2 md:mb-3">
          <div class="min-w-0">
            <h3 class="text-xl md:text-2xl font-semibold text-wabi-primary">核銷模式</h3>
            <p class="text-base md:text-xl text-wabi-text-primary mt-1 break-words">${escapeHtml(ticket.productName || '未命名票券')}</p>
            <p class="text-xs text-wabi-text-secondary mt-1">${currentTicketIndex + 1} / ${ticketCount}</p>
          </div>
        </div>

        <div id="redeem-mode-switch" data-redeem-keepopen="1" class="flex flex-wrap gap-2 mb-2 md:mb-3">
          <button type="button" data-redeem-mode="original" data-redeem-keepopen="1" class="px-4 py-2 rounded-lg text-sm md:text-base border border-wabi-border ${hasOriginalImage ? '' : 'opacity-45 cursor-not-allowed'}" ${hasOriginalImage ? '' : 'disabled aria-disabled="true"'}>票券圖片</button>
          <button type="button" data-redeem-mode="barcode" data-redeem-keepopen="1" class="px-4 py-2 rounded-lg text-sm md:text-base border border-wabi-border ${hasBarcodeSource ? '' : 'opacity-45 cursor-not-allowed'}" ${hasBarcodeSource ? '' : 'disabled aria-disabled="true"'}>條碼模式</button>
          <span class="text-xs md:text-sm text-wabi-text-secondary self-center">左右滑動切換票卡</span>
          ${hasOriginalImage && !hasBarcodeSource ? '<button type="button" data-scan-serial data-redeem-keepopen="1" class="px-4 py-2 rounded-lg text-sm md:text-base border border-wabi-primary text-wabi-primary bg-wabi-primary/10">從原圖掃描序號</button>' : ''}
        </div>

        <div id="barcode-variant-switch" data-redeem-keepopen="1" class="flex flex-wrap gap-2 mb-2 md:mb-3 ${defaultMode === 'barcode' ? '' : 'hidden'}">
          <button type="button" data-barcode-variant="standard" data-redeem-keepopen="1" class="px-3 py-1.5 rounded-lg text-xs md:text-sm border border-wabi-border">標準</button>
          <button type="button" data-barcode-variant="momo" data-redeem-keepopen="1" class="px-3 py-1.5 rounded-lg text-xs md:text-sm border border-wabi-border">專屬</button>
        </div>

        <div id="redeem-preview-wrap" class="flex-1 min-h-0 rounded-lg border border-wabi-border bg-slate-100 p-0 flex items-center justify-center overflow-hidden"></div>

        <div id="redeem-footer" data-redeem-keepopen="1" class="mt-3 md:mt-4 grid ${hasPayments ? 'grid-cols-3' : 'grid-cols-2'} gap-2 border-t border-wabi-border pt-3">
          <button type="button" data-redeem-exit data-redeem-keepopen="1" class="min-h-11 rounded-lg border border-wabi-border bg-white text-sm md:text-base">離開</button>
          <button type="button" data-confirm-redeem data-redeem-keepopen="1" class="min-h-11 rounded-lg ${ticket.completed ? 'bg-red-600' : 'bg-emerald-600'} text-white text-sm md:text-base">${ticket.completed ? '移至回收桶' : '標記核銷'}</button>
          ${hasPayments ? '<button type="button" data-open-redeem-url data-redeem-keepopen="1" class="min-h-11 rounded-lg bg-wabi-accent/30 text-wabi-primary text-sm md:text-base">前往行動支付</button>' : ''}
        </div>
      </div>
    `;

    let mode = defaultMode;
    let pureOriginal = initialPureOriginal;
    let barcodeVariant = isSpecificView ? 'momo' : 'standard';
    const previewWrap = modal.querySelector('#redeem-preview-wrap');
    const shell = modal.querySelector('#redeem-shell');
    const header = modal.querySelector('#redeem-header');
    const modeSwitch = modal.querySelector('#redeem-mode-switch');
    const barcodeVariantSwitch = modal.querySelector('#barcode-variant-switch');
    const footer = modal.querySelector('#redeem-footer');
    const redeemedStamp = modal.querySelector('#redeemed-stamp');
    const confirmRedeemButton = modal.querySelector('[data-confirm-redeem]');
    const pureRedeemButton = modal.querySelector('[data-pure-redeem]');
    const purePaymentButton = modal.querySelector('[data-pure-payment]');

    const updateModeButtonState = () => {
      modal.querySelectorAll('[data-redeem-mode]').forEach((btn) => {
        const btnMode = btn.dataset.redeemMode;
        const isActive = btnMode === mode;
        btn.classList.toggle('bg-wabi-primary', isActive);
        btn.classList.toggle('text-white', isActive);
        btn.classList.toggle('border-wabi-primary', isActive);
      });

      const immersiveOriginal = mode === 'original' && hasOriginalImage;
      const pureFullscreen = immersiveOriginal && pureOriginal;
      header?.classList.toggle('hidden', immersiveOriginal);
      modeSwitch?.classList.toggle('hidden', immersiveOriginal);
      footer?.classList.toggle('hidden', pureFullscreen);
      redeemedStamp?.classList.toggle('hidden', pureFullscreen || !ticket.completed);
      pureRedeemButton?.classList.toggle('hidden', !pureFullscreen);
      // 核銷按鈕兩段式：未核銷「標記核銷」（綠），已核銷「移至回收桶」（紅）。
      if (confirmRedeemButton) {
        confirmRedeemButton.textContent = ticket.completed ? '移至回收桶' : '標記核銷';
        confirmRedeemButton.classList.toggle('bg-red-600', ticket.completed);
        confirmRedeemButton.classList.toggle('bg-emerald-600', !ticket.completed);
      }
      if (pureRedeemButton) {
        pureRedeemButton.textContent = ticket.completed ? '移至回收桶' : '標記核銷';
        pureRedeemButton.classList.toggle('bg-red-600/90', ticket.completed);
        pureRedeemButton.classList.toggle('bg-emerald-600/90', !ticket.completed);
      }
      purePaymentButton?.classList.toggle('hidden', !(pureFullscreen && hasPayments));

      if (shell) {
        shell.classList.toggle('p-0', immersiveOriginal);
        shell.classList.toggle('bg-black', immersiveOriginal);
        shell.classList.toggle('p-3', !immersiveOriginal);
        shell.classList.toggle('md:p-4', !immersiveOriginal);
        shell.classList.toggle('bg-white', !immersiveOriginal);
      }

      if (previewWrap) {
        previewWrap.classList.toggle('border-0', immersiveOriginal);
        previewWrap.classList.toggle('rounded-none', immersiveOriginal);
        previewWrap.classList.toggle('bg-black', immersiveOriginal);
        previewWrap.classList.toggle('border', !immersiveOriginal);
        previewWrap.classList.toggle('border-wabi-border', !immersiveOriginal);
        previewWrap.classList.toggle('rounded-lg', !immersiveOriginal);
        previewWrap.classList.toggle('bg-slate-100', !immersiveOriginal);
      }

      if (barcodeVariantSwitch) {
        barcodeVariantSwitch.classList.toggle('hidden', immersiveOriginal || mode !== 'barcode');
      }

      modal.querySelector('[data-scan-serial]')?.addEventListener('click', async (event) => {
      const btn = event.currentTarget;
      if (btn.disabled) return;
      btn.disabled = true;
      try {
        showToast('正在辨識條碼...');
        const { scanMultipleBarcodesFromImage } = await import('../services/barcodeService.js');
        const results = await scanMultipleBarcodesFromImage(displayImage, { preferredFormat: ticket.barcodeFormat || '' });
        if (!results.length) {
          showToast('未從原圖找到條碼，請改從編輯頁輸入序號', 'error');
          return;
        }
        ticket.serial = results[0].content;
        if (results[0].format && !ticket.barcodeFormat) ticket.barcodeFormat = results[0].format;
        await this.app.persistTasks();
        showToast('已從原圖帶入序號', 'success');
        cleanup();
        this.openRedeemModeModal(ticket);
        this.render();
      } catch (error) {
        console.warn('原圖掃描序號失敗', error);
        showToast('條碼辨識失敗', 'error');
      } finally {
        btn.disabled = false;
      }
    });

    modal.querySelectorAll('[data-barcode-variant]').forEach((btn) => {
        const isActive = btn.dataset.barcodeVariant === barcodeVariant;
        btn.classList.toggle('bg-wabi-primary', isActive);
        btn.classList.toggle('text-white', isActive);
        btn.classList.toggle('border-wabi-primary', isActive);
      });
    };

    const drawBarcodeCanvas = async (canvas, targetBcid = safeBcid, scale = 3, height = 10) => {
      const bwipjs = await loadBwipjs();
      try {
        bwipjs.toCanvas(canvas, {
          bcid: targetBcid,
          text: ticket.serial,
          scale,
          height,
          includetext: true,
          textxalign: 'center',
          backgroundcolor: 'FFFFFF',
        });
      } catch (_error) {
        bwipjs.toCanvas(canvas, {
          bcid: 'code128',
          text: ticket.serial,
          scale,
          height,
          includetext: true,
          textxalign: 'center',
          backgroundcolor: 'FFFFFF',
        });
      }
    };

    const drawQrCanvas = async (canvas, size = 180) => {
      const QRious = await loadQRious();
      new QRious({
        element: canvas,
        value: ticket.serial || '',
        size,
        level: 'H',
      });
    };

    const renderStandardBarcodePreview = () => {
      if (!ticket.serial) {
        previewWrap.innerHTML = '<div class="w-48 h-48 flex items-center justify-center text-slate-500 border-2 border-dashed border-slate-300 rounded-2xl font-semibold">無序號</div>';
        return;
      }
      previewWrap.innerHTML = `
        <div class="w-full h-full flex flex-col items-center justify-center gap-4 p-3 md:p-5">
          <div class="w-full max-w-4xl bg-white border border-wabi-border rounded-xl p-2 shadow-sm">
            <canvas id="redeem-barcode-canvas" class="w-full"></canvas>
          </div>
          <div class="p-3 bg-white border border-wabi-border rounded-[28px] shadow-sm">
            <canvas id="redeem-qr-canvas" class="rounded-2xl"></canvas>
          </div>
          <div class="text-center">
            <span class="text-[11px] text-slate-500 block mb-1">電子券號</span>
            <span class="font-mono text-lg font-bold text-slate-800 px-4 py-1 rounded-full border border-wabi-border bg-white">${escapeHtml(ticket.serial || 'N/A')}</span>
          </div>
        </div>
      `;
      const barcodeCanvas = previewWrap.querySelector('#redeem-barcode-canvas');
      const qrCanvas = previewWrap.querySelector('#redeem-qr-canvas');
      if (!barcodeCanvas || !qrCanvas) return;

      drawBarcodeCanvas(barcodeCanvas, safeBcid, 3, 10);
      drawQrCanvas(qrCanvas, 180);
    };

    const renderMomoBarcodePreview = () => {
      if (!ticket.serial) {
        previewWrap.innerHTML = '<div class="w-48 h-48 flex items-center justify-center text-slate-500 border-2 border-dashed border-slate-300 rounded-2xl font-semibold">無序號</div>';
        return;
      }
      previewWrap.innerHTML = `
        <div class="w-full h-full p-2 md:p-4">
          <div class="w-full h-full flex flex-col bg-white border border-wabi-border rounded-2xl overflow-hidden shadow-xl">
            <div class="bg-pink-500 px-4 py-2.5 flex justify-between items-center text-white shrink-0">
              <span class="text-[11px] font-black tracking-widest opacity-95">電子票券明細</span>
              <span class="text-xs opacity-70">i</span>
            </div>
            <div class="flex-1 overflow-y-auto">
              <div class="p-3 space-y-3">
                <div class="flex gap-3">
                  <div class="w-20 h-20 shrink-0 border border-wabi-border rounded-lg overflow-hidden bg-slate-100 flex items-center justify-center">
                    ${ticket.image ? `<img src="${ticket.image}" class="w-full h-full object-cover" />` : '<span class="text-slate-400 text-xs">無圖</span>'}
                  </div>
                  <div class="flex-1 min-w-0 flex items-center">
                    <h2 class="text-[15px] font-black text-slate-800 leading-tight line-clamp-2">${escapeHtml(ticket.productName || '未命名票券')}</h2>
                  </div>
                </div>
                <div class="border-t border-dashed border-slate-300"></div>
                <div class="bg-slate-100 rounded-xl p-3 flex flex-col items-center gap-3">
                  <div class="w-full px-2">
                    <canvas id="redeem-barcode-canvas-momo" class="w-full bg-white rounded-lg border border-wabi-border"></canvas>
                  </div>
                  <div class="p-1.5 bg-white border border-wabi-border rounded-lg shadow-sm">
                    <canvas id="redeem-qr-canvas-momo" class="rounded-xl"></canvas>
                  </div>
                  <div class="text-center">
                    <p class="text-[10px] font-bold text-slate-500 mb-0.5">電子券號</p>
                    <p class="text-[13px] font-mono font-black text-slate-800 tracking-wider break-all px-4">${escapeHtml(ticket.serial || '')}</p>
                  </div>
                </div>
                <div class="flex justify-between items-center text-xs">
                  <span class="font-bold text-slate-500">兌換期限</span>
                  <span class="font-black text-pink-600 tracking-tight">${escapeHtml(ticket.expiry || '無效期限制')}</span>
                </div>
              </div>
            </div>
            <div class="px-4 py-2 bg-slate-100 border-t border-wabi-border shrink-0 flex justify-between items-center">
              <span class="text-[9px] font-bold text-slate-500">票券管家 Pro</span>
            </div>
          </div>
        </div>
      `;
      const barcodeCanvas = previewWrap.querySelector('#redeem-barcode-canvas-momo');
      const qrCanvas = previewWrap.querySelector('#redeem-qr-canvas-momo');
      if (!barcodeCanvas || !qrCanvas) return;
      drawBarcodeCanvas(barcodeCanvas, safeBcid, 3, 10);
      drawQrCanvas(qrCanvas, 110);
    };

    const renderBarcodePreview = () => {
      if (barcodeVariant === 'momo') {
        renderMomoBarcodePreview();
        return;
      }
      renderStandardBarcodePreview();
    };

    const renderPreview = () => {
      if (mode === 'original') {
        if (!hasOriginalImage) {
          mode = 'barcode';
          renderPreview();
          return;
        }
        previewWrap.innerHTML = `
          <img src="${displayImage}" alt="替換後票券圖片" data-original-redeem-trigger="1" data-redeem-keepopen="1" class="h-full w-full object-contain bg-black cursor-pointer" />
        `;
        updateModeButtonState();
        return;
      }

      if (!hasBarcodeSource) {
        mode = 'original';
        renderPreview();
        return;
      }

      renderBarcodePreview();
      updateModeButtonState();
    };

    const onKeydown = (event) => {
      if (event.key !== 'Escape') return;
      if (pureOriginal) {
        pureOriginal = false;
        updateModeButtonState();
        return;
      }
      cleanup();
    };

    let redeeming = false;
    let suppressNextModalClick = false;
    let suppressPreviewClick = false;

    const cleanup = () => {
      window.removeEventListener('keydown', onKeydown);
      modal.remove();
    };

    let switching = false;
    const switchRedeemTicket = (offset) => {
      if (ticketCount < 2) return;
      if (switching) return;
      const nextIndex = (currentTicketIndex + offset + ticketCount) % ticketCount;
      const nextTicket = filteredTickets[nextIndex];
      if (!nextTicket) return;
      switching = true;
      const direction = offset > 0 ? -1 : 1;
      const outgoing = shell?.animate(
        [{ transform: 'translate3d(0, 0, 0)', opacity: 1 }, { transform: `translate3d(${direction * 100}%, 0, 0)`, opacity: 0 }],
        { duration: 180, easing: 'cubic-bezier(.4,0,.2,1)', fill: 'forwards' },
      );
      if (!outgoing) {
        cleanup();
        this.openRedeemModeModal(nextTicket, { enterFrom: direction * -1, pureOriginal });
        return;
      }
      setTimeout(() => {
        cleanup();
        this.openRedeemModeModal(nextTicket, { enterFrom: direction * -1, pureOriginal });
      }, 180);
    };

    const redeemTicket = async ({ requireRedeemConfirm = true, closeOnCancel = false } = {}) => {
      if (redeeming) return;
      if (ticket.completed) {
        showToast('此票券已核銷，無法再次核銷', 'error');
        return;
      }

      if (requireRedeemConfirm) {
        const ok = window.confirm(`確定核銷「${ticket.productName || '未命名票券'}」？`);
        if (!ok) {
          if (closeOnCancel) {
            cleanup();
            this.render();
          }
          return;
        }
      }

      redeeming = true;
      try {
        ticket.completed = true;
        ticket.completedAt = Date.now();
        ticket.pinned = false;
        await this.app.persistTasks();
        await this.app.sendRedeemNotification(ticket);

        updateModeButtonState();
        showToast('已標記核銷', 'success');
      } finally {
        redeeming = false;
      }
    };

    modal.addEventListener('click', (event) => {
      if (suppressNextModalClick) return;
      const keepOpenTarget = event.target.closest('[data-redeem-keepopen]');
      if (keepOpenTarget) return;
    });

    modal.querySelectorAll('[data-redeem-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextMode = btn.dataset.redeemMode;
        if (!nextMode) return;
        mode = nextMode;
        renderPreview();
      });
    });

    modal.querySelectorAll('[data-barcode-variant]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextVariant = btn.dataset.barcodeVariant;
        if (!nextVariant) return;
        barcodeVariant = nextVariant;
        renderBarcodePreview();
        updateModeButtonState();
      });
    });

    // 已核銷後同一顆按鈕變「移至回收桶」：回收、關核銷畫面、回清單（不跳確認，回收桶可回復）。
    const moveTicketToTrash = async () => {
      if (redeeming) return;
      redeeming = true;
      try {
        ticket.isDeleted = true;
        ticket.deletedAt = Date.now();
        ticket.pinned = false;
        await this.app.persistTasks();
        cleanup();
        this.render();
        showToast('已移至回收桶', 'success');
      } finally {
        redeeming = false;
      }
    };

    modal.querySelector('[data-confirm-redeem]')?.addEventListener('click', () => {
      if (ticket.completed) moveTicketToTrash();
      else redeemTicket({ requireRedeemConfirm: true });
    });

    pureRedeemButton?.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (ticket.completed) moveTicketToTrash();
      else redeemTicket({ requireRedeemConfirm: true });
    });

    purePaymentButton?.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      this.openPaymentPicker();
    });

    modal.querySelector('[data-open-redeem-url]')?.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      this.openPaymentPicker();
    });

    previewWrap?.addEventListener('click', (event) => {
      if (suppressPreviewClick) {
        suppressPreviewClick = false;
        return;
      }
      if (mode !== 'original' || !hasOriginalImage) return;
      if (!event.target.closest('[data-original-redeem-trigger]')) return;
      pureOriginal = !pureOriginal;
      updateModeButtonState();
    });

    if (shell) {
      const SWIPE_LOCK_DISTANCE = 12;
      const SWIPE_TRIGGER_DISTANCE = 72;
      let tracking = false;
      let startX = 0;
      let startY = 0;
      let lastDx = 0;
      let horizontalSwipe = false;

      shell.addEventListener('touchstart', (event) => {
        if (event.touches.length !== 1) return;
        if (event.target.closest('button, a, input, textarea, select, label, [data-redeem-ignore-swipe]')) return;
        tracking = true;
        horizontalSwipe = false;
        startX = event.touches[0].clientX;
        startY = event.touches[0].clientY;
        lastDx = 0;
      }, { passive: true });

      shell.addEventListener('touchmove', (event) => {
        if (!tracking || event.touches.length !== 1) return;
        const dx = event.touches[0].clientX - startX;
        const dy = event.touches[0].clientY - startY;
        lastDx = dx;

        if (!horizontalSwipe) {
          if (Math.abs(dx) < SWIPE_LOCK_DISTANCE && Math.abs(dy) < SWIPE_LOCK_DISTANCE) return;
          horizontalSwipe = Math.abs(dx) > Math.abs(dy) * 1.15;
          if (!horizontalSwipe) {
            tracking = false;
            return;
          }
        }

        event.preventDefault();
      }, { passive: false });

      shell.addEventListener('touchcancel', () => {
        tracking = false;
        horizontalSwipe = false;
        lastDx = 0;
      });

      shell.addEventListener('touchend', () => {
        if (!tracking) return;
        tracking = false;
        if (!horizontalSwipe) return;

        const dx = lastDx;
        horizontalSwipe = false;
        lastDx = 0;
        if (Math.abs(dx) < SWIPE_TRIGGER_DISTANCE) return;

        suppressNextModalClick = true;
        suppressPreviewClick = true;
        setTimeout(() => {
          suppressNextModalClick = false;
          suppressPreviewClick = false;
        }, 320);

        switchRedeemTicket(dx < 0 ? 1 : -1);
      }, { passive: true });
    }

    modal.querySelector('[data-redeem-exit]')?.addEventListener('click', cleanup);
    modal.querySelector('[data-redeem-prev]')?.addEventListener('click', () => switchRedeemTicket(-1));
    modal.querySelector('[data-redeem-next]')?.addEventListener('click', () => switchRedeemTicket(1));

    document.body.appendChild(modal);
    window.addEventListener('keydown', onKeydown);
    renderPreview();
    if (!enterFrom && shell) {
      // Motion：票券展開明細，面板由小放大淡入。
      shell.animate(
        [{ transform: 'scale(.96) translateY(8px)', opacity: 0 }, { transform: 'scale(1) translateY(0)', opacity: 1 }],
        { duration: 220, easing: 'cubic-bezier(.22,1,.36,1)' },
      );
    }
    if (enterFrom && shell) {
      shell.animate(
        [{ transform: `translate3d(${enterFrom * 100}%, 0, 0)`, opacity: 0 }, { transform: 'translate3d(0, 0, 0)', opacity: 1 }],
        { duration: 180, easing: 'cubic-bezier(.4,0,.2,1)' },
      );
    }
  }

  // 名稱清單（v1.7.38）：依標籤分區，一排兩個方塊磚；點磚展開整排寬
  // 列出該分區名稱列（手風琴同時只開一個），再點名稱展開完整卡。
  // 只更新票券格區（不整頁重繪），展開/收合動畫才絲滑。
  refreshGridOnly(root) {
    const grid = root.querySelector('#tickets-grid');
    if (!grid) return null;
    const tickets = this.filterTickets();
    const opts = this.getCardRenderOptions();
    this.cardFormat = opts.cardFormat;
    grid.className = `${opts.ticketGridClass} ${opts.ultraCompactCard ? 'ticket-grid--ultra' : ''}`;
    grid.innerHTML = opts.cardFormat === 'name'
      ? this.buildNameSections(tickets, { ...opts, compactGrid: false, gridColumns: 1 })
      : this.buildCards(tickets, opts);
    this.bindCardEvents(root);
    return grid;
  }

  buildNameSections(tickets, options = {}) {
    if (!tickets.length) return this.buildCards(tickets, options);
    const UNTAGGED = '__untagged__';
    const groups = new Map();
    tickets.forEach((ticket) => {
      const tags = (ticket.tags || []).filter(Boolean);
      const keys = tags.length ? tags : [UNTAGGED];
      keys.forEach((key) => {
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(ticket);
      });
    });
    const quickTags = this.app.state.settings.quickTags || [];
    const keys = [...groups.keys()].sort((a, b) => {
      if (a === UNTAGGED) return 1;
      if (b === UNTAGGED) return -1;
      const ia = quickTags.indexOf(a);
      const ib = quickTags.indexOf(b);
      if (ia !== -1 || ib !== -1) return (ia === -1 ? 999 : ia) - (ib === -1 ? 999 : ib);
      return a.localeCompare(b, 'zh-Hant');
    });
    const cardBgColor = options.cardBgColor || '#ffffff';
    const cardBorderColor = options.cardBorderColor || '#e3e3e3';
    const cardOpacity = Number.isFinite(options.cardOpacity) ? options.cardOpacity : 0.73;
    const tileStyle = `style="background-color: ${hexToRgba(cardBgColor, cardOpacity)}; border-color: ${hexToRgba(cardBorderColor, 0.55)};"`;
    return keys.map((key) => {
      const list = groups.get(key);
      const label = key === UNTAGGED ? '未分類' : key;
      const isOpen = this.openSection === key;
      if (!isOpen) {
        return `
          <article class="name-section-tile rounded-2xl border px-3.5 py-3 shadow-sm" data-section-id="${escapeHtml(key)}" data-section-toggle="${escapeHtml(key)}" role="button" tabindex="0" aria-expanded="false" ${tileStyle}>
            <div class="text-sm font-semibold text-wabi-text-secondary truncate">${escapeHtml(label)}</div>
            <div class="mt-1 text-[26px] leading-none font-bold text-wabi-primary">${list.length}<span class="ml-1 text-sm font-medium text-wabi-text-secondary">張</span></div>
            <div class="mt-2 text-[13px] font-semibold text-wabi-accent-strong">展開 <i class="fa-solid fa-chevron-down text-[10px]"></i></div>
          </article>
        `;
      }
      return `
        <article class="name-section name-section--open col-span-2 rounded-2xl border px-3 py-3 shadow-sm" data-section-id="${escapeHtml(key)}" ${tileStyle}>
          <div class="flex items-center gap-2 px-0.5 pb-2 cursor-pointer" data-section-toggle="${escapeHtml(key)}" role="button" tabindex="0" aria-expanded="true">
            <span class="text-[15px] font-bold text-wabi-primary truncate">${escapeHtml(label)}</span>
            <span class="text-sm text-wabi-text-secondary">${list.length} 張</span>
            <span class="ml-auto text-[13px] font-semibold text-wabi-accent-strong shrink-0">收合 <i class="fa-solid fa-chevron-up text-[10px]"></i></span>
          </div>
          <div class="flex flex-col gap-2">
            ${this.buildCards(list, options)}
          </div>
        </article>
      `;
    }).join('');
  }

  buildCards(tickets, options = {}) {
    const showThumbnail = options.showThumbnail !== false;
    const compactGrid = !!options.compactGrid;
    const ultraCompactCard = !!options.ultraCompactCard;
    const cardFormat = ['standard', 'ultra', 'name'].includes(options.cardFormat)
      ? options.cardFormat
      : (ultraCompactCard ? 'ultra' : 'standard');
    const gridColumns = [1, 2, 3].includes(Number(options.gridColumns)) ? Number(options.gridColumns) : 2;
    const hideTagAndSerial = gridColumns === 3;
    const cardOpacity = clamp(options.cardOpacity, 0, 1, GLASS_CARD_OPACITY);
    const isCardFullyTransparent = cardOpacity <= 0.01;
    const cardHeight = clamp(options.cardHeight, 0, 360, 0);
    const thumbnailScale = clamp(options.thumbnailScale, 10, 100, 100);
    const cardBgColor = options.cardBgColor || '#ffffff';
    const cardBorderColor = options.cardBorderColor || '#e3e3e3';
    const duplicateSerials = getDuplicateSerialSet(this.app.state.tasks);
    const hasPayments = (this.app.state.settings.redeemUrlPresets || [])
      .some((preset) => String(preset?.url || '').trim());
    if (!tickets.length) {
      const meta = VIEW_META[this.view];
      const hasScope = !!this.app.state.ui.search.trim() || (this.app.state.ui.activeTags || []).length > 0;
      const actionHtml = hasScope
        ? '<button type="button" data-clear-scope="1" class="mt-4 rounded-lg bg-wabi-primary px-4 py-2 text-sm font-semibold text-white">清除篩選</button>'
        : this.view === 'active'
          ? '<a href="#add" class="mt-4 inline-flex rounded-lg bg-wabi-primary px-4 py-2 text-sm font-semibold text-white">新增第一張票券</a>'
          : '<a href="#active" class="ticket-empty-state-action mt-4 inline-flex rounded-lg px-4 py-2 text-sm font-semibold">回待使用票券</a>';
      return `
        <div class="ticket-empty-state col-span-full">
          <i class="fa-solid ${meta.icon} ticket-empty-state-icon"></i>
          <p class="ticket-empty-state-title">${meta.empty}</p>
          ${actionHtml}
        </div>
      `;
    }

    return tickets.map((ticket) => {
      const isExpiring = !ticket.completed && !ticket.isDeleted && checkIsExpiringSoon(ticket.expiry, this.app.state.settings.notifyDays);
      const expiryState = !ticket.completed && !ticket.isDeleted
        ? getExpiryState(ticket.expiry, this.app.state.settings.notifyDays)
        : 'normal';
      const expiryCountdown = !ticket.completed && !ticket.isDeleted
        ? getExpiryCountdownLabel(ticket.expiry)
        : '';
      // 已核銷票卡改顯示核銷時間（到秒，有記錄核銷時間時），不再顯示到期日。
      const redeemedDateDisplay = ticket.completed && ticket.completedAt ? formatDateTimeWithSeconds(ticket.completedAt) : '';
      const isDuplicateSerial = duplicateSerials.has(ticket.serial);
      const thumbnailImage = typeof ticket.image === 'string' ? ticket.image.trim() : '';
      const hasOriginalImage = !!ticket.originalImage;
      const selected = this.app.state.ui.selectedIds.has(ticket.id);
      const selectedVisual = this.app.state.ui.selectionMode && selected;
      const selectionA11yAttrs = this.app.state.ui.selectionMode
        ? `tabindex="0" role="checkbox" aria-checked="${selected ? 'true' : 'false'}" aria-label="切換票券選取"`
        : '';
      const tagChipClass = this.view === 'active'
        ? 'ticket-tag ticket-tag--active px-2 py-0.5 rounded-lg text-xs border font-medium'
        : 'ticket-tag px-2 py-0.5 rounded-full text-xs bg-wabi-primary/10 text-wabi-primary hover:bg-wabi-primary/20';
      const visibleTags = (ticket.tags || []).slice(0, 2);
      const extraTagCount = (ticket.tags || []).length - visibleTags.length;
      const tagsHtml = visibleTags.map((tag) => `
        <button type="button" data-tag="${escapeHtml(tag)}" class="${tagChipClass}">#${escapeHtml(tag)}</button>
      `).join('') + (extraTagCount > 0 ? `<span class="px-2 py-1 rounded-lg text-xs text-wabi-text-secondary">+${extraTagCount}</span>` : '');

      const statusBadge = ticket.isDeleted
        ? ''
        : ticket.completed
          ? ''
          : isExpiring
            ? '<span class="text-xs rounded-full px-2 py-0.5 bg-amber-100 text-amber-700">即將到期</span>'
            : this.view === 'active'
              ? ''
              : '<span class="text-xs rounded-full px-2 py-0.5 bg-slate-100 text-slate-600">可使用</span>';
      const originalImageBadge = hasOriginalImage
        ? '<span class="text-xs rounded-full px-2 py-0.5 bg-sky-100 text-sky-700"><i class="fa-regular fa-image mr-1"></i>原圖</span>'
        : '';
      const serialHtml = gridColumns === 1 && ticket.serial
        ? `<p class="ticket-card-serial text-xs text-wabi-text-secondary font-mono break-all mt-1">序號：${escapeHtml(ticket.serial)}</p>`
        : '';
      const isCustomSort = this.view === 'active' && this.app.state.ui.sort === 'custom' && !this.app.state.ui.selectionMode;
      const dragHandleHtml = isCustomSort
        ? '<button type="button" data-drag-handle="1" class="ticket-drag-handle shrink-0 px-2 py-1 text-slate-400" title="長按拖拽排序" aria-label="長按拖拽排序">⠿</button>'
        : '';
      const copySerialButton = ticket.serial
        ? '<button type="button" data-action="copy-serial" class="min-h-9 px-3 py-1.5 rounded-lg bg-wabi-primary/10 text-wabi-primary text-sm" title="複製票號" aria-label="複製票號"><i class="fa-regular fa-copy"></i></button>'
        : '';
      const isActiveDuplicate = this.view === 'active' && isDuplicateSerial;
      const originalFrameClass = hasOriginalImage ? 'ticket-card--has-original' : '';
      const duplicateCardClass = isActiveDuplicate ? 'ticket-card--duplicate' : '';
      const redeemedCardClass = ticket.completed && !ticket.isDeleted ? 'ticket-card--redeemed' : '';
      const redeemedStampOverlay = ticket.completed && !ticket.isDeleted ? '<div class="ticket-card-redeemed-stamp" aria-hidden="true">已核銷</div>' : '';
      const fav = isFavorite(ticket);
      const favoriteBtnHtml = !ticket.completed && !ticket.isDeleted
        ? `<button type="button" data-action="toggle-pin" class="ticket-favorite-btn${fav ? ' ticket-favorite-btn--active' : ''} text-sm shrink-0" title="${fav ? '取消最愛' : '設為最愛'}" aria-label="${fav ? '取消最愛' : '設為最愛'}" aria-pressed="${fav}"><i class="${fav ? 'fa-solid' : 'fa-regular'} fa-heart"></i></button>`
        : '';
      const isNameFormat = cardFormat === 'name';
      const isCollapsed = isNameFormat ? !this.nameExpandedIds.has(ticket.id) : this.collapsedIds.has(ticket.id);
      const collapseBtnHtml = `<button type="button" data-action="toggle-collapse" class="ticket-collapse-btn shrink-0" title="${isCollapsed ? '展開卡片' : '收合卡片'}" aria-label="${isCollapsed ? '展開卡片' : '收合卡片'}" aria-expanded="${!isCollapsed}"><i class="fa-solid fa-chevron-down"></i></button>`;
      const collapsedClass = isCollapsed ? ' ticket-card--collapsed' : '';
      if (isNameFormat && isCollapsed) {
        const nameRowStyle = `style="background-color: ${hexToRgba(cardBgColor, cardOpacity)}; border-color: ${hexToRgba(cardBorderColor, 0.55)};${isCardFullyTransparent ? ' box-shadow: none;' : ''}"`;
        return `
          <article class="ticket-card ticket-card--name-row${collapsedClass} ${originalFrameClass} ${duplicateCardClass} ${redeemedCardClass} ${selectedVisual ? 'ticket-card--selected' : ''} rounded-2xl border px-3 py-2.5 shadow-sm" data-ticket-id="${ticket.id}" ${selectionA11yAttrs} ${nameRowStyle}>
            <div class="flex items-center gap-2 min-w-0">
              ${this.app.state.ui.selectionMode ? `<input type="checkbox" data-select="${ticket.id}" ${selected ? 'checked' : ''} class="h-4 w-4 shrink-0">` : ''}
              <h3 data-action="toggle-collapse" title="展開卡片" class="ticket-card-title--toggle font-semibold text-wabi-primary text-[15px] leading-snug truncate flex-1 min-w-0">${escapeHtml(ticket.productName || '未命名票券')}</h3>
              ${dragHandleHtml}
              ${collapseBtnHtml}
            </div>
          </article>
        `;
      }
      if (ultraCompactCard) {
        const compactPaddingClass = compactGrid ? 'px-2.5 py-1.5' : 'px-3 py-2';
        const cardStyle = `style="background-color: ${hexToRgba(cardBgColor, cardOpacity)}; border-color: ${hexToRgba(cardBorderColor, 0.55)};${isCardFullyTransparent ? ' box-shadow: none;' : ''}${cardHeight > 0 ? ` min-height: ${cardHeight}px;` : ''}"`;
        const compactExpiryCardClass = expiryState === 'expired'
          ? 'ticket-card--expiry-expired'
          : expiryState === 'today'
            ? 'ticket-card--expiry-today'
            : expiryState === 'soon'
              ? 'ticket-card--expiry-soon'
              : '';
        const compactExpiryClass = expiryState === 'expired'
          ? 'ticket-card-expiry--expired ticket-card-expiry--expired-pill'
          : expiryState === 'today'
            ? 'ticket-card-expiry--today ticket-card-expiry--today-pill'
            : expiryState === 'soon'
              ? 'ticket-card-expiry--soon ticket-card-expiry--soon-pill'
              : 'ticket-card-expiry--normal ticket-card-expiry--normal-pill';
        const compactExpiryPrefix = redeemedDateDisplay
          ? '<i class="fa-solid fa-circle-check mr-1"></i>核銷 · '
          : expiryState === 'expired'
            ? '<i class="fa-solid fa-triangle-exclamation mr-1"></i>已過期 · '
            : expiryState === 'today'
              ? '<i class="fa-regular fa-clock mr-1"></i>今天到期 · '
              : expiryState === 'soon'
                ? '<i class="fa-regular fa-clock mr-1"></i>即將到期 · '
                : '<i class="fa-regular fa-calendar mr-1"></i>到期 · ';
        const compactExpiryDisplay = redeemedDateDisplay
          ? escapeHtml(redeemedDateDisplay)
          : expiryCountdown || escapeHtml(ticket.expiry || '無期限');
        const swipeMap = {
          active: { left: '核銷', right: '回收' },
          completed: { left: '還原', right: '回收' },
          deleted: { left: '清除', right: '還原' },
        };
        const swipeConfig = swipeMap[this.view];
        const swipeAttrs = swipeConfig
          ? `data-swipe-enabled="1" data-swipe-left-label="${swipeConfig.left}" data-swipe-right-label="${swipeConfig.right}"`
          : '';
        return `
          <article class="ticket-card ticket-card--ultra${collapsedClass} ${originalFrameClass} ${duplicateCardClass} ${redeemedCardClass} ${compactExpiryCardClass} ${selectedVisual ? 'ticket-card--selected' : ''} rounded-2xl border ${compactPaddingClass} shadow-sm" data-ticket-id="${ticket.id}" ${selectionA11yAttrs} ${swipeAttrs} ${cardStyle}>
            ${redeemedStampOverlay}
            <div class="flex items-start justify-between gap-1.5">
              <div class="flex items-start gap-2 min-w-0">
                ${this.app.state.ui.selectionMode ? `<input type="checkbox" data-select="${ticket.id}" ${selected ? 'checked' : ''} class="mt-0.5 h-3.5 w-3.5">` : ''}
                <div class="min-w-0">
                  <h3 data-action="toggle-collapse" title="收合/展開" class="ticket-card-title ticket-card-title--toggle font-semibold text-wabi-primary text-[13px] leading-tight truncate">${escapeHtml(ticket.productName || '未命名票券')}</h3>
                  <p class="ticket-card-expiry ${compactExpiryClass} text-[11px] text-wabi-text-secondary mt-1">${compactExpiryPrefix}${compactExpiryDisplay}</p>
                  ${serialHtml}
                </div>
              </div>
              <div class="flex items-center gap-1">
                ${dragHandleHtml}
                ${favoriteBtnHtml}
                ${collapseBtnHtml}
                ${hasOriginalImage ? '<span class="ticket-card-original-pill text-[10px] rounded-full px-1.5 py-0.5 bg-sky-100 text-sky-700 whitespace-nowrap"><i class="fa-regular fa-image mr-1"></i>原圖</span>' : ''}
              </div>
            </div>
            ${this.view === 'completed' || this.view === 'deleted' ? '' : `<div class="ticket-card-actions flex flex-wrap gap-1.5 mt-1.5" data-no-swipe="1"><button data-action="edit" class="flex-1 min-h-9 px-5 py-1.5 rounded-lg bg-wabi-primary/10 text-wabi-primary text-sm font-semibold">編輯</button>${copySerialButton}</div>`}
          </article>
        `;
      }
      const showTagChips = !hideTagAndSerial && this.view !== 'deleted' && this.view !== 'completed';
      const tagBadges = this.view === 'deleted'
        ? `
            ${originalImageBadge}
          `
        : `
            ${originalImageBadge}
            ${showTagChips ? tagsHtml : ''}
            ${!hideTagAndSerial && isDuplicateSerial ? '<span class="text-xs rounded-full px-2 py-0.5 bg-orange-100 text-orange-700">重複序號</span>' : ''}
          `;
      const metaRow = (tagBadges || statusBadge)
        ? `
          <div class="ticket-card-meta flex items-center justify-between gap-2 mt-1.5">
            <div class="flex gap-1.5 flex-wrap">
              ${tagBadges}
            </div>
            ${statusBadge}
          </div>
        `
        : '';
      const compactMetaRow = statusBadge
        ? `<div class="ticket-card-meta ticket-card-compact-status mt-1">${statusBadge}</div>`
        : '';

      const primaryAction = ticket.isDeleted
        ? '<button data-action="restore" class="px-3 py-1 rounded-lg bg-emerald-100 text-emerald-700 text-xs">還原待使用</button>'
        : ticket.completed
          ? '<button data-action="toggle-complete" class="px-3 py-1 rounded-lg bg-slate-100 text-slate-700 text-xs">取消已用</button>'
          : '';

      const secondaryAction = ticket.isDeleted
        ? '<button data-action="purge" class="px-3 py-1 rounded-lg bg-red-100 text-red-700 text-xs">永久刪除</button>'
        : this.view === 'active' && !ticket.completed
          ? ''
          : '<button data-action="delete" class="px-3 py-1 rounded-lg bg-red-100 text-red-700 text-xs">移至回收桶</button>';

      const redeemButton = hasPayments && !ticket.isDeleted
        ? this.view === 'active'
          ? '<button data-action="redeem" class="px-3 py-1 rounded-lg bg-wabi-accent/30 text-wabi-primary text-xs">開啟支付</button>'
          : this.view === 'completed'
            ? ''
          : '<button data-action="redeem" class="px-3 py-1 rounded-lg bg-wabi-accent/30 text-wabi-primary text-xs">前往兌換</button>'
        : '';
      const editButton = this.view === 'completed' || this.view === 'deleted'
        ? ''
        : '<button data-action="edit" class="flex-1 min-h-9 px-5 py-1.5 rounded-lg bg-wabi-primary/10 text-wabi-primary text-sm font-semibold">編輯</button>';
      const standardExpiryClass = expiryState === 'expired'
        ? 'ticket-card-expiry-highlight ticket-card-expiry-highlight--expired'
        : expiryState === 'today'
          ? 'ticket-card-expiry-highlight ticket-card-expiry-highlight--today'
          : expiryState === 'soon'
            ? 'ticket-card-expiry-highlight ticket-card-expiry-highlight--soon'
            : 'ticket-card-expiry-highlight ticket-card-expiry-highlight--normal';
      const standardExpiryPrefix = redeemedDateDisplay
        ? '<i class="fa-solid fa-circle-check mr-1"></i>核銷 · '
        : expiryState === 'expired'
          ? '<i class="fa-solid fa-triangle-exclamation mr-1"></i>已過期 · '
          : expiryState === 'today'
            ? '<i class="fa-regular fa-clock mr-1"></i>今天到期 · '
            : expiryState === 'soon'
              ? '<i class="fa-regular fa-clock mr-1"></i>即將到期 · '
              : '<i class="fa-regular fa-calendar mr-1"></i>到期 · ';
      const standardExpiryDisplay = redeemedDateDisplay
        ? escapeHtml(redeemedDateDisplay)
        : this.view === 'active'
          ? (ticket.expiry ? `${escapeHtml(ticket.expiry)}${expiryCountdown ? ` · ${escapeHtml(expiryCountdown)}` : ''}` : '無期限')
          : `${escapeHtml(ticket.expiry || '無期限')}${expiryCountdown ? ` <span class="ticket-card-expiry-countdown">${escapeHtml(expiryCountdown)}</span>` : ''}`;
      const cardPaddingClass = this.view === 'active'
        ? (compactGrid ? 'px-2.5 py-1.5' : 'px-3 py-2')
        : (compactGrid ? 'px-3 py-2' : 'p-3');
      const headerMarginClass = this.view === 'active' ? 'mb-1' : 'mb-2';
      const imageClass = this.view === 'active'
        ? 'ticket-card-thumbnail ticket-card-thumbnail--active ticket-card-thumbnail--active-floating'
        : (compactGrid
          ? 'w-full h-28 object-cover rounded-lg border border-wabi-border mb-2'
          : 'w-full h-40 object-cover rounded-xl border border-wabi-border mb-3');
      const imageWrapperClass = this.view === 'active'
        ? (compactGrid
          ? 'ticket-card-thumbnail-frame ticket-card-thumbnail-frame--active ticket-card-thumbnail-frame--compact ticket-card-thumbnail-frame--active-floating'
          : 'ticket-card-thumbnail-frame ticket-card-thumbnail-frame--active ticket-card-thumbnail-frame--active-floating')
        : '';
      const imageStyle = this.view === 'active'
        ? ` style="width: ${Math.round(Math.max(52, thumbnailScale))}%;"`
        : '';
      const cardStyle = `style="background-color: ${hexToRgba(cardBgColor, cardOpacity)}; border-color: ${hexToRgba(cardBorderColor, 0.55)};${isCardFullyTransparent ? ' box-shadow: none;' : ''}${cardHeight > 0 ? ` min-height: ${cardHeight}px;` : ''}"`;
      const swipeMap = {
        active: { left: '核銷', right: '回收' },
        completed: { left: '還原', right: '回收' },
        deleted: { left: '清除', right: '還原' },
      };
      const swipeConfig = swipeMap[this.view];
      const swipeAttrs = swipeConfig
        ? `data-swipe-enabled="1" data-swipe-left-label="${swipeConfig.left}" data-swipe-right-label="${swipeConfig.right}"`
        : '';
      // 2/3-column layouts are summary cards: hide media and secondary details
      // so the title and expiry state remain readable on narrow cards.
      const hasActiveThumbnail = showThumbnail && thumbnailImage && this.view === 'active' && !compactGrid;
      const displayedMetaRow = compactGrid ? compactMetaRow : metaRow;

      return `
          <article class="ticket-card ticket-card--grid-${gridColumns}${collapsedClass} ${originalFrameClass} ${duplicateCardClass} ${redeemedCardClass} ${selectedVisual ? 'ticket-card--selected' : ''} rounded-2xl border ${cardPaddingClass} shadow-sm" data-ticket-id="${ticket.id}" ${selectionA11yAttrs} ${swipeAttrs} ${cardStyle}>
          ${redeemedStampOverlay}
          <div class="flex items-start gap-3 ${headerMarginClass}">
            ${hasActiveThumbnail
              ? `<div class="app-card-thumb"><img src="${escapeHtml(thumbnailImage)}" alt="ticket thumbnail" /></div>`
              : ''}
            <div class="flex items-start gap-3 min-w-0 flex-1">
              ${this.app.state.ui.selectionMode ? `<input type="checkbox" data-select="${ticket.id}" ${selected ? 'checked' : ''} class="mt-1 h-4 w-4 shrink-0">` : ''}
              <div class="min-w-0 flex-1">
                <div class="flex items-start justify-between gap-3">
                  <div class="min-w-0 flex-1">
                    <h3 data-action="toggle-collapse" title="收合/展開" class="ticket-card-title--toggle font-semibold text-wabi-primary text-[15px] leading-snug truncate">${escapeHtml(ticket.productName || '未命名票券')}</h3>
                    <p class="${standardExpiryClass}">${standardExpiryPrefix}${standardExpiryDisplay}</p>
                    ${serialHtml}
                  </div>
                  ${dragHandleHtml}
                  ${favoriteBtnHtml}
                  ${collapseBtnHtml}
                </div>
              </div>
            </div>
          </div>

          ${showThumbnail && thumbnailImage && this.view !== 'active' && !compactGrid ? (
            compactGrid
              ? `<img src="${escapeHtml(thumbnailImage)}" alt="ticket thumbnail" class="${imageClass}"${imageStyle} />`
              : `<img src="${escapeHtml(thumbnailImage)}" alt="ticket thumbnail" class="${imageClass}"${imageStyle} />`
          ) : ''}

          ${displayedMetaRow}

          <div class="ticket-card-actions flex flex-wrap gap-1.5 mt-1.5" data-no-swipe="1">
            ${editButton}
            ${copySerialButton}
            ${primaryAction}
            ${secondaryAction}
            ${redeemButton}
          </div>
        </article>
      `;
    }).join('');
  }

  buildDeletedList(tickets) {
    const selectionMode = this.app.state.ui.selectionMode;
    return tickets.map((ticket) => `
      <div class="deleted-ticket-row flex items-center gap-3 rounded-xl border border-wabi-border bg-white px-3 py-2.5" data-ticket-id="${ticket.id}">
        ${selectionMode ? `<input type="checkbox" data-select="${ticket.id}" ${this.app.state.ui.selectedIds.has(ticket.id) ? 'checked' : ''} class="h-4 w-4 shrink-0">` : ''}
        <div class="min-w-0 flex-1">
          <p class="font-semibold text-wabi-primary truncate">${escapeHtml(ticket.productName || '未命名票券')}</p>
          <p class="text-xs text-wabi-text-secondary font-mono break-all mt-0.5">序號：${escapeHtml(ticket.serial || '—')}</p>
          <p class="text-xs text-wabi-text-secondary mt-0.5">到期日：${escapeHtml(ticket.expiry || '無期限')} · 核銷時間：${ticket.completedAt ? escapeHtml(formatDateTimeWithSeconds(ticket.completedAt)) : '—'}</p>
        </div>
        <button type="button" data-action="restore" class="min-h-11 px-4 py-2.5 rounded-lg bg-emerald-100 text-emerald-700 text-sm font-semibold shrink-0">回復未核銷</button>
      </div>
    `).join('');
  }

  filterTickets() {
    const search = this.app.state.ui.search.trim().toLowerCase();
    const sortType = this.app.state.ui.sort;
    const activeTags = this.app.state.ui.activeTags;
    const notifyDays = this.app.state.settings.notifyDays;
    const duplicateSerials = getDuplicateSerialSet(this.app.state.tasks);

    let list = this.app.state.tasks.filter((ticket) => {
      if (this.view === 'active' && ticket.isDeleted) return false;
      if (this.view === 'completed' && (!ticket.completed || ticket.isDeleted)) return false;
      if (this.view === 'deleted' && !ticket.isDeleted) return false;

      if (activeTags.length > 0 && !activeTags.some((tag) => {
        if (tag === ORIGINAL_IMAGE_FILTER_TAG) return !!ticket.originalImage;
        if (tag === COMPLETED_FILTER_TAG) return !!ticket.completed && !ticket.isDeleted;
        if (tag === EXPIRY_URGENT_FILTER_TAG) {
          if (this.view !== 'active') return false;
          const state = getExpiryState(ticket.expiry, notifyDays);
          return ['expired', 'today', 'soon'].includes(state);
        }
        if (tag === DUPLICATE_FILTER_TAG) return this.view === 'active' && duplicateSerials.has(ticket.serial);
        if (tag === NO_SERIAL_FILTER_TAG) return this.view === 'active' && !String(ticket.serial || '').trim();
        return (ticket.tags || []).includes(tag);
      })) {
        return false;
      }

      if (!search) return true;

      const haystack = [
        ticket.productName,
        ticket.serial,
        ticket.note,
        ticket.redeemUrl,
        ...(ticket.tags || []),
      ].filter(Boolean).join(' ').toLowerCase();

      return haystack.includes(search);
    });

    // 待使用視圖才需要到期緊急度：先逐張預算一次，避免排序比較時重複解析日期。
    const expiryRankById = new Map();
    if (this.view === 'active') {
      const urgencyRank = {
        expired: 0,
        today: 1,
        soon: 2,
        normal: 3,
      };
      list.forEach((ticket) => {
        const state = getExpiryState(ticket.expiry, notifyDays);
        expiryRankById.set(ticket.id, urgencyRank[state] ?? urgencyRank.normal);
      });
    }

    // 自訂順序（dnd 拖拽）：使用者排的順序優先，最愛/緊急度不介入。
    if (sortType === 'custom' && this.view === 'active') {
      return sortByCustomOrder(list, this.app.state.settings.ticketOrder);
    }

    // 依建立日期排序（最新/最早建立）時完全照建立時間排：
    // 最愛、重複序號、到期緊急度都不優先。
    const pureCreatedSort = sortType === 'newest' || sortType === 'oldest';
    list.sort((a, b) => {
      if (!pureCreatedSort && this.view === 'active' && duplicateSerials.has(a.serial) !== duplicateSerials.has(b.serial)) {
        return duplicateSerials.has(a.serial) ? -1 : 1;
      }
      // 最愛只適用於未使用票券：只有待使用視圖才讓最愛票券排到前面。
      if (!pureCreatedSort && this.view === 'active' && a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      if (this.view === 'completed') {
        // Completed tickets always ignore pinning and stay ordered by the
        // actual redemption time, newest first.
        return (b.completedAt || 0) - (a.completedAt || 0);
      }
      if (!pureCreatedSort && this.view === 'active') {
        const rankA = expiryRankById.get(a.id) ?? 3;
        const rankB = expiryRankById.get(b.id) ?? 3;
        if (rankA !== rankB) return rankA - rankB;
      }
      return getSortComparator(sortType)(a, b);
    });

    return list;
  }

  async render() {
    this.clearBackgroundRotationTimer();
    this.clearBackgroundInsetHandler();
    const meta = VIEW_META[this.view];
    const tickets = this.filterTickets();
    // All ticket views share one layout configuration. This keeps the
    // active, completed, and recycle-bin screens visually consistent.
    const viewConfig = this.app.state.settings.viewConfigs?.active || {};
    const { gridColumns, showThumbnail, compactGrid, ultraCompactCard, cardFormat, cardOpacity, cardHeight, thumbnailScale, cardBgColor, cardBorderColor, ticketGridClass } = this.getCardRenderOptions();
    this.cardFormat = cardFormat;
    const backgroundImage = viewConfig.backgroundImage || '';
    const backgroundImages = Array.isArray(viewConfig.backgroundImages)
      ? viewConfig.backgroundImages.filter(Boolean)
      : [];
    if (!backgroundImages.length && backgroundImage) {
      backgroundImages.push(backgroundImage);
    }
    const showBackground = viewConfig.showBackground !== false;
    const bgOpacity = clamp(viewConfig.bgOpacity, 0, 1, 1);
    if (backgroundImages.length > 0) {
      this.backgroundRotationIndex = this.backgroundRotationIndex % backgroundImages.length;
      if (this.backgroundRotationIndex < 0) this.backgroundRotationIndex = 0;
    } else {
      this.backgroundRotationIndex = 0;
    }
    const initialBackgroundImage = backgroundImages[this.backgroundRotationIndex] || '';
    const bgLayerStyle = getBackgroundLayerStyle(viewConfig);
    const backgroundLayerHtml = initialBackgroundImage && showBackground
      ? `<div class="ticket-view-bg-blur" style="background-image: url('${escapeHtml(initialBackgroundImage)}'); opacity: ${bgOpacity};"></div><div class="ticket-view-bg-layer" style="background-image: url('${escapeHtml(initialBackgroundImage)}'); opacity: ${bgOpacity}; background-size: ${bgLayerStyle.size}; background-position: ${bgLayerStyle.position};"></div>`
      : '';
    const allTags = [...new Set(this.app.state.tasks.flatMap((t) => t.tags || []))].sort();
    const viewBaseTickets = this.app.state.tasks.filter((ticket) => {
      if (this.view === 'active') return !ticket.isDeleted;
      if (this.view === 'completed') return !!ticket.completed && !ticket.isDeleted;
      return !!ticket.isDeleted;
    });
    const tagCountByTag = new Map(allTags.map((tag) => [tag, viewBaseTickets.filter((ticket) => (ticket.tags || []).includes(tag)).length]));
    const originalImageCount = viewBaseTickets.filter((ticket) => !!ticket.originalImage).length;
    const duplicateSerials = getDuplicateSerialSet(this.app.state.tasks);
    const duplicateActiveCount = this.app.state.tasks.filter((ticket) => !ticket.completed && !ticket.isDeleted && duplicateSerials.has(ticket.serial)).length;
    const noSerialActiveCount = this.app.state.tasks.filter((ticket) => !ticket.isDeleted && !String(ticket.serial || '').trim()).length;
    const urgentActiveCount = this.app.state.tasks.filter((ticket) => {
      if (ticket.completed || ticket.isDeleted) return false;
      const state = getExpiryState(ticket.expiry, this.app.state.settings.notifyDays);
      return state === 'expired' || state === 'today' || state === 'soon';
    }).length;
    // 已核銷票券仍留在主清單，直到使用者明確移至回收桶。
    const activeTotalCount = this.app.state.tasks.filter((ticket) => !ticket.isDeleted).length;
    const completedTotalCount = this.app.state.tasks.filter((ticket) => ticket.completed && !ticket.isDeleted).length;
    const deletedTotalCount = this.app.state.tasks.filter((ticket) => ticket.isDeleted).length;
    const selectedCount = this.app.state.ui.selectedIds.size;
    const visibleTicketIds = new Set(tickets.map((ticket) => ticket.id));
    const selectedVisibleCount = [...this.app.state.ui.selectedIds].filter((id) => visibleTicketIds.has(id)).length;
    const isAllVisibleSelected = tickets.length > 0 && selectedVisibleCount === tickets.length;
    const hasSelection = selectedCount > 0;
    const selectionCountChanged = this.lastSelectedCount !== null && this.lastSelectedCount !== selectedCount;
    this.lastSelectedCount = selectedCount;
    const isCompactBatchBar = !hasSelection && !this.app.state.ui.keepSelectionMode;
    const searchKeyword = this.app.state.ui.search.trim();
    const compactScopeText = searchKeyword ? `搜尋：${escapeHtml(searchKeyword)}` : '全部票券';
    const batchButton = (action, label, baseClass, enabled = hasSelection) => `
      <button type="button" data-batch="${action}" class="${baseClass} ${enabled ? '' : 'opacity-50 cursor-not-allowed'}" ${enabled ? '' : 'disabled aria-disabled="true"'}>${label}</button>
    `;
    const gridIconClass = gridColumns === 1
      ? 'fa-solid fa-grip-lines-vertical'
      : gridColumns === 2
        ? 'fa-solid fa-table-columns'
        : 'fa-solid fa-grip';
    const currentViewTotal = this.view === 'active'
      ? activeTotalCount
      : this.view === 'completed'
        ? completedTotalCount
        : deletedTotalCount;

    this.app.mount(`
      ${backgroundLayerHtml}
      <section class="page active relative z-10 px-4 pt-0 pb-24 md:pb-8 max-w-5xl mx-auto">
        <div id="tickets-top-bar-spacer" aria-hidden="true"></div>
        <div id="tickets-top-bar" class="app-top-bar z-30 -mx-4 px-4 pb-1.5 mb-2" style="padding-top: 0.375rem;">
          <header class="flex items-center justify-between mb-1.5 gap-3">
            <div class="min-w-0 flex items-baseline gap-2">
              <h1 class="text-xl leading-tight font-black text-wabi-primary truncate tracking-normal">${escapeHtml(this.app.state.settings.appTitle)}</h1>
              <span class="text-[11px] text-wabi-text-secondary font-semibold shrink-0">${meta.title} · <span class="anim-number" data-anim-count="${currentViewTotal}">${currentViewTotal}</span> · v${APP_VERSION}</span>
            </div>
            <button type="button" id="view-mode-cycle" class="flex-1 self-stretch min-w-[40px]" title="切換顯示模式（卡片與背景／只有卡片／只有背景）" aria-label="切換顯示模式"></button>
            <div class="flex items-center gap-1.5 shrink-0 relative">
              <a href="#add" title="新增票券" class="app-add-button hidden md:inline-flex"><i class="fa-solid fa-plus text-xs"></i><span>新增</span></a>
              <button id="toggle-toolbar-menu" aria-expanded="false" title="更多功能" class="app-icon-button"><i class="fa-solid fa-ellipsis"></i></button>
              <div id="toolbar-more-menu" class="hidden absolute right-10 top-11 w-48 rounded-xl border border-wabi-border bg-white shadow-xl p-2 space-y-1 z-40">
                <button id="quick-grid-columns" title="切換欄數（目前 ${gridColumns} 欄）" class="w-full px-3 py-2 rounded-lg text-left text-sm bg-white hover:bg-slate-50 border border-transparent">
                  <i class="${gridIconClass} mr-2 text-xs"></i>切換欄數（${gridColumns} 欄）
                </button>
                <button id="toggle-selection-btn" aria-pressed="${this.app.state.ui.selectionMode ? 'true' : 'false'}" title="${this.app.state.ui.selectionMode ? '取消多選' : '開啟多選'}" class="w-full px-3 py-2 rounded-lg text-left text-sm bg-white hover:bg-slate-50 border border-transparent">
                  <i class="fa-solid ${this.app.state.ui.selectionMode ? 'fa-check-double' : 'fa-rectangle-list'} mr-2 text-xs"></i>${this.app.state.ui.selectionMode ? '取消多選' : '多選模式'}
                </button>
                <button id="toggle-ultra-compact-btn" title="切換卡片格式（標準／超精簡／名稱清單）" class="w-full px-3 py-2 rounded-lg text-left text-sm bg-white hover:bg-slate-50 border border-transparent">
                  <i class="fa-solid fa-layer-group mr-2 text-xs"></i>卡片格式：${cardFormat === 'name' ? '名稱清單' : cardFormat === 'ultra' ? '超精簡' : '標準'}
                </button>
                <a href="#completed" title="管理已核銷票券" class="w-full block px-3 py-2 rounded-lg text-left text-sm bg-white hover:bg-slate-50 border border-transparent ${completedTotalCount > 0 ? '' : 'text-slate-400'}">
                  <i class="fa-solid fa-circle-check mr-2 text-xs"></i>已使用票券${completedTotalCount > 0 ? `（${completedTotalCount}）` : ''}
                </a>
                ${backgroundImages.length > 0
                  ? `<button id="toggle-view-background" title="${showBackground ? '隱藏背景' : '顯示背景'}" class="w-full px-3 py-2 rounded-lg text-left text-sm bg-white hover:bg-slate-50 border border-transparent"><i class="fa-solid ${showBackground ? 'fa-eye-slash' : 'fa-image'} mr-2 text-xs"></i>${showBackground ? '隱藏背景' : '顯示背景'}</button>`
                  : ''}
                ${backgroundImages.length > 1
                  ? `<button id="cycle-view-background" title="切換下一張背景" class="w-full px-3 py-2 rounded-lg text-left text-sm bg-white hover:bg-slate-50 border border-transparent"><i class="fa-solid fa-images mr-2 text-xs"></i>下一張背景</button>`
                  : ''}
                ${this.view === 'deleted'
                  ? `<button id="quick-purge-deleted" title="全部永久刪除（${deletedTotalCount}）" class="w-full px-3 py-2 rounded-lg text-left text-sm bg-red-50 text-red-700 hover:bg-red-100 border border-transparent ${deletedTotalCount > 0 ? '' : 'opacity-50 cursor-not-allowed'}" ${deletedTotalCount > 0 ? '' : 'disabled aria-disabled="true"'}><i class="fa-solid fa-trash-can mr-2 text-xs"></i>全部永久刪除</button>`
                  : ''}
              </div>
            </div>
          </header>

          <div class="flex items-center gap-2 mb-1.5">
            <label class="relative flex-1 min-w-0">
              <i class="fa-solid fa-magnifying-glass absolute left-3 top-1/2 -translate-y-1/2 text-xs text-wabi-text-secondary"></i>
              <input id="ticket-search" value="${escapeHtml(this.app.state.ui.search)}" placeholder="搜尋票券、標籤或序號" class="app-search-input w-full pl-9 ${searchKeyword ? 'pr-9' : 'pr-3'}" />
              <button type="button" data-clear-search="1" class="absolute right-2 top-1/2 -translate-y-1/2 h-6 w-6 rounded-full text-slate-400 hover:text-slate-700 ${searchKeyword ? '' : 'hidden'}" aria-label="清除搜尋"><i class="fa-solid fa-xmark text-xs"></i></button>
            </label>
          </div>

          <div class="flex items-center gap-2">
            <select id="ticket-tag-filter" class="app-sort-select flex-1 min-w-0" aria-label="篩選標籤">
              <option value="" ${this.app.state.ui.activeTags.length === 0 ? 'selected' : ''}>所有票券（${currentViewTotal}）</option>
              ${this.view === 'active' ? `<option value="${COMPLETED_FILTER_TAG}" ${this.app.state.ui.activeTags.includes(COMPLETED_FILTER_TAG) ? 'selected' : ''}>已核銷（${completedTotalCount}）</option><option value="${EXPIRY_URGENT_FILTER_TAG}" ${this.app.state.ui.activeTags.includes(EXPIRY_URGENT_FILTER_TAG) ? 'selected' : ''}>到期警示（${urgentActiveCount}）</option><option value="${DUPLICATE_FILTER_TAG}" ${this.app.state.ui.activeTags.includes(DUPLICATE_FILTER_TAG) ? 'selected' : ''}>重複序號（${duplicateActiveCount}）</option><option value="${NO_SERIAL_FILTER_TAG}" ${this.app.state.ui.activeTags.includes(NO_SERIAL_FILTER_TAG) ? 'selected' : ''}>沒有條碼（${noSerialActiveCount}）</option>` : ''}
              <option value="${ORIGINAL_IMAGE_FILTER_TAG}" ${this.app.state.ui.activeTags.includes(ORIGINAL_IMAGE_FILTER_TAG) ? 'selected' : ''}>有原圖（${originalImageCount}）</option>
              ${allTags.map((tag) => `<option value="${escapeHtml(tag)}" ${this.app.state.ui.activeTags.includes(tag) ? 'selected' : ''}>#${escapeHtml(tag)}（${tagCountByTag.get(tag) || 0}）</option>`).join('')}
            </select>
            <select id="ticket-sort" class="app-sort-select app-sort-select--slim shrink-0" aria-label="排序">
              ${this.view === 'completed'
                ? `
                  <option value="redeemed-newest" ${this.app.state.ui.sort === 'redeemed-newest' || this.app.state.ui.sort === 'expiring' ? 'selected' : ''}>核銷新到舊</option>
                  <option value="redeemed-oldest" ${this.app.state.ui.sort === 'redeemed-oldest' ? 'selected' : ''}>核銷舊到新</option>
                  <option value="newest" ${this.app.state.ui.sort === 'newest' ? 'selected' : ''}>最新建立</option>
                  <option value="oldest" ${this.app.state.ui.sort === 'oldest' ? 'selected' : ''}>最早建立</option>
                `
                : `
                  <option value="expiring" ${this.app.state.ui.sort === 'expiring' ? 'selected' : ''}>即將到期</option>
                  <option value="newest" ${this.app.state.ui.sort === 'newest' ? 'selected' : ''}>最新建立</option>
                  <option value="oldest" ${this.app.state.ui.sort === 'oldest' ? 'selected' : ''}>最早建立</option>
                  <option value="custom" ${this.app.state.ui.sort === 'custom' ? 'selected' : ''}>自訂順序（長按拖拽）</option>
                `
              }
            </select>
          </div>
          ${this.view === 'active' && completedTotalCount > 0 ? `
          <div class="flex items-center gap-2 mt-2">
            <button type="button" id="quick-recycle-completed-visible" class="min-h-11 px-4 py-2 rounded-lg text-sm font-semibold bg-red-50 text-red-700 border border-red-200">一鍵回收已核銷（${completedTotalCount}）</button>
          </div>` : ''}
        ${this.view === 'deleted' && deletedTotalCount > 0 ? `
          <div class="flex items-center gap-2 mt-2">
            <button type="button" id="quick-purge-deleted-visible" class="min-h-11 px-4 py-2 rounded-lg text-sm font-semibold bg-red-600 text-white border border-red-600">一鍵清空回收桶（${deletedTotalCount}）</button>
          </div>` : ''}
          <div id="tickets-summary-line" class="app-summary-line mt-1.5">${this.buildSummaryLineHtml(this.getSummaryContext(tickets))}</div>
        </div>
        </div>

        ${this.app.state.ui.selectionMode ? `
          <div class="batch-toolbar mb-4 p-3 rounded-xl bg-white border border-wabi-border flex flex-wrap gap-2 items-center justify-between">
            <div class="flex flex-col gap-1">
              <span class="text-sm text-wabi-text-secondary ${selectionCountChanged ? 'selection-count--pulse' : ''}" aria-live="polite" aria-atomic="true">已選取 ${selectedVisibleCount}/${tickets.length} 張${selectedCount !== selectedVisibleCount ? `（總選取 ${selectedCount}）` : ''}</span>
              <label class="inline-flex items-center gap-2 text-xs text-wabi-text-secondary">
                <input id="keep-selection-mode" type="checkbox" ${this.app.state.ui.keepSelectionMode ? 'checked' : ''} />
                保留多選模式（批次後不自動退出）
              </label>
              ${this.continueBatchHint && this.app.state.ui.keepSelectionMode && hasSelection
                ? '<button id="continue-batch-hint-btn" type="button" class="continue-batch-hint text-xs text-emerald-700 text-left underline decoration-dotted underline-offset-2" aria-label="聚焦到批次工具列第一個可用操作" title="按 Enter 或空白鍵可聚焦到批次操作">可繼續批次操作</button>'
                : ''}
            </div>
            <div class="flex gap-2 flex-wrap batch-actions ${isCompactBatchBar ? 'batch-actions--compact' : 'batch-actions--expanded'}">
              ${batchButton('select-all', isAllVisibleSelected ? '取消全選' : '全選', 'px-3 py-1 rounded-lg bg-slate-100 text-xs', tickets.length > 0)}
              ${isCompactBatchBar
                ? `
                  <span class="text-xs text-wabi-text-secondary px-2 py-1">尚未選取票券，先全選或逐張勾選</span>
                  <span class="text-xs text-wabi-text-secondary px-2 py-1">${compactScopeText}</span>
                  <button type="button" data-batch="select-all-shortcut" class="px-3 py-1 rounded-lg bg-wabi-primary/10 text-wabi-primary text-xs ${tickets.length > 0 ? '' : 'opacity-50 cursor-not-allowed'}" ${tickets.length > 0 ? '' : 'disabled aria-disabled="true"'}>一鍵全選 ${tickets.length} 張</button>
                `
                : `
                  ${batchButton('clear', '清除', 'px-3 py-1 rounded-lg bg-slate-100 text-xs', hasSelection)}
                  ${this.view !== 'deleted' ? batchButton('delete', '批次回收', 'px-3 py-1 rounded-lg bg-red-100 text-red-700 text-xs') : ''}
                  ${this.view === 'deleted' ? `${batchButton('restore', '批次還原', 'px-3 py-1 rounded-lg bg-emerald-100 text-emerald-700 text-xs')}${batchButton('purge', '批次永久刪除', 'px-3 py-1 rounded-lg bg-red-100 text-red-700 text-xs')}` : ''}
                  ${this.view === 'active' ? batchButton('complete', '批次已用', 'px-3 py-1 rounded-lg bg-emerald-100 text-emerald-700 text-xs') : ''}
                  ${this.view === 'completed' ? batchButton('uncomplete', '批次取消已用', 'px-3 py-1 rounded-lg bg-slate-100 text-xs') : ''}
                  ${this.view === 'active' ? `${batchButton('pin', '批次最愛', 'px-3 py-1 rounded-lg bg-rose-100 text-rose-700 text-xs')}${batchButton('unpin', '取消最愛', 'px-3 py-1 rounded-lg bg-slate-100 text-slate-700 text-xs')}` : ''}
                  ${batchButton('add-tag', '批次加標籤', 'px-3 py-1 rounded-lg bg-wabi-primary/10 text-wabi-primary text-xs')}
                  ${batchButton('remove-tag', '批次移標籤', 'px-3 py-1 rounded-lg bg-wabi-primary/10 text-wabi-primary text-xs')}
                  ${batchButton('apply-template', '批次套用範本', 'px-3 py-1 rounded-lg bg-wabi-primary/10 text-wabi-primary text-xs')}
                `}
            </div>
          </div>
        ` : ''}

        ${this.view === 'deleted' ? `<div id="tickets-grid" class="flex flex-col gap-2">${this.buildDeletedList(tickets)}</div>` : `<div id="tickets-grid" class="${ticketGridClass} ${ultraCompactCard ? 'ticket-grid--ultra' : ''}">${cardFormat === 'name'
          ? this.buildNameSections(tickets, { showThumbnail, compactGrid: false, ultraCompactCard, cardFormat, gridColumns: 1, cardOpacity, cardHeight, thumbnailScale, cardBgColor, cardBorderColor })
          : this.buildCards(tickets, { showThumbnail, compactGrid, ultraCompactCard, cardFormat, gridColumns, cardOpacity, cardHeight, thumbnailScale, cardBgColor, cardBorderColor })}</div>`}
      </section>
    `);

    this.bindEvents();
    // NumberFlow：總數/摘要數字滾動到終值（首次顯示由 0 滾入，之後由上次值滾動）。
    this.app.getRoot().querySelectorAll('[data-anim-count]').forEach((el, i) => {
      const to = Number(el.dataset.animCount);
      animateNumber(el, to, { from: this.lastAnimCounts?.[i] ?? 0 });
      (this.lastAnimCounts ??= [])[i] = to;
    });
    this.app.syncNavVisibility?.();
    this.syncTopBarSpacer();
    requestAnimationFrame(() => this.syncTopBarSpacer());
    this.updateBackgroundLayerInset();
    this.backgroundInsetHandler = () => {
      this.updateBackgroundLayerInset();
      this.syncTopBarSpacer();
    };
    window.addEventListener('resize', this.backgroundInsetHandler);
    window.addEventListener('orientationchange', this.backgroundInsetHandler);
    window.visualViewport?.addEventListener('resize', this.backgroundInsetHandler);
    this.startBackgroundRotation(backgroundImages, showBackground);
  }

  // Motion：分類/排序切換時卡片 FLIP 讓位，不跳版。
  async renderWithFlip() {
    const grid = this.app.getRoot().querySelector('#tickets-grid');
    const before = captureCardRects(grid);
    await this.render();
    flipCards(this.app.getRoot().querySelector('#tickets-grid'), before);
  }

  // dnd kit 手感：把手長按 350ms 啟動拖拽，相鄰卡即時讓位，放下存自訂順序。
  bindDragHandles(root) {
    root.querySelectorAll('[data-drag-handle]').forEach((handle) => {
      handle.addEventListener('pointerdown', (event) => {
        const card = handle.closest('[data-ticket-id]');
        const grid = card?.parentElement;
        if (!card || !grid) return;
        event.preventDefault();
        const startX = event.clientX;
        const startY = event.clientY;
        let active = false;
        let lastX = startX;
        let lastY = startY;
        const timer = setTimeout(() => {
          active = true;
          card.classList.add('ticket-card--dragging');
          try { handle.setPointerCapture(event.pointerId); } catch { /* noop */ }
          if (navigator.vibrate) navigator.vibrate(12);
        }, 350);
        const move = (ev) => {
          lastX = ev.clientX; lastY = ev.clientY;
          if (!active) {
            if (Math.hypot(ev.clientX - startX, ev.clientY - startY) > 10) cleanup();
            return;
          }
          ev.preventDefault();
          card.style.transform = `translate(${ev.clientX - startX}px, ${ev.clientY - startY}px) scale(1.02)`;
          // 找指標下方最近的卡，即時換位（FLIP 讓位）。
          const siblings = [...grid.querySelectorAll('[data-ticket-id]')].filter((el) => el !== card);
          const target = siblings.find((el) => {
            const r = el.getBoundingClientRect();
            return ev.clientX >= r.left && ev.clientX <= r.right && ev.clientY >= r.top && ev.clientY <= r.bottom;
          });
          if (target) {
            const before = captureCardRects(grid);
            const cards = [...grid.querySelectorAll('[data-ticket-id]')];
            const fromIdx = cards.indexOf(card);
            const toIdx = cards.indexOf(target);
            if (fromIdx < toIdx) target.after(card); else target.before(card);
            card.style.transform = `translate(${lastX - startX}px, ${lastY - startY}px) scale(1.02)`;
            flipCards(grid, before, { duration: 180 });
          }
        };
        const cleanup = () => {
          clearTimeout(timer);
          handle.removeEventListener('pointermove', move);
          handle.removeEventListener('pointerup', up);
          handle.removeEventListener('pointercancel', up);
        };
        const up = async () => {
          const wasActive = active;
          cleanup();
          if (!wasActive) return;
          card.classList.remove('ticket-card--dragging');
          card.style.transform = '';
          const visibleIds = [...grid.querySelectorAll('[data-ticket-id]')].map((el) => el.dataset.ticketId);
          const rest = (this.app.state.settings.ticketOrder || []).filter((id) => !visibleIds.includes(id));
          this.app.state.settings = { ...this.app.state.settings, ticketOrder: [...visibleIds, ...rest] };
          await this.app.persistSettings();
          showToast('自訂順序已儲存', 'success', 900);
        };
        handle.addEventListener('pointermove', move);
        handle.addEventListener('pointerup', up);
        handle.addEventListener('pointercancel', up);
      });
    });
  }

  bindCardEvents(root) {
    this.bindDragHandles(root);
    root.querySelectorAll('[data-section-toggle]').forEach((el) => {
      el.addEventListener('click', async (event) => {
        event.preventDefault();
        event.stopPropagation();
        const key = el.dataset.sectionToggle;
        const grid = root.querySelector('#tickets-grid');
        const beforeRects = new Map();
        grid?.querySelectorAll('[data-section-id]').forEach((tile) => {
          beforeRects.set(tile.dataset.sectionId, tile.getBoundingClientRect());
        });
        const opening = this.openSection !== key;
        const beforeHeight = beforeRects.get(key)?.height || 0;
        this.openSection = opening ? key : null;
        try {
          if (this.openSection) window.localStorage?.setItem('wallet_name_section_v1', this.openSection);
          else window.localStorage?.removeItem('wallet_name_section_v1');
        } catch {}
        if (opening) {
          // 開分區後該分區全部卡片直接展開（哥指定），點名稱可個別收合。
          this.filterTickets().forEach((t) => {
            const tags = (t.tags || []).filter(Boolean);
            const inSection = key === '__untagged__' ? !tags.length : tags.includes(key);
            if (inSection) this.nameExpandedIds.add(t.id);
          });
          this.saveNameExpandedIds();
        }
        this.refreshGridOnly(root);
        if (prefersReducedMotion()) return;
        const newGrid = root.querySelector('#tickets-grid');
        const viewH = window.innerHeight;
        newGrid?.querySelectorAll('[data-section-id]').forEach((tile) => {
          const before = beforeRects.get(tile.dataset.sectionId);
          const after = tile.getBoundingClientRect();
          if (after.bottom < -240 || after.top > viewH + 240) return;
          if (tile.dataset.sectionId === key && opening && beforeHeight) {
            // clip-path 形變（不觸發 layout），Motion 式絲滑展開。
            tile.style.willChange = 'clip-path, opacity';
            const grow = tile.animate(
              [
                { clipPath: `inset(0 0 ${Math.max(0, after.height - beforeHeight)}px 0 round 16px)`, opacity: 0.75 },
                { clipPath: 'inset(0 0 0px 0 round 16px)', opacity: 1 },
              ],
              { duration: 380, easing: 'cubic-bezier(.22,1,.36,1)' },
            );
            grow.finished.catch(() => {}).finally(() => { tile.style.willChange = ''; });
            return;
          }
          if (!before) return;
          const dx = before.left - after.left;
          const dy = before.top - after.top;
          if (dx || dy) {
            tile.style.willChange = 'transform';
            const anim = tile.animate(
              [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'translate(0, 0)' }],
              { duration: 380, easing: 'cubic-bezier(.22,1,.36,1)' },
            );
            anim.finished.catch(() => {}).finally(() => { tile.style.willChange = ''; });
          }
        });
      });
    });
    root.querySelectorAll('[data-select]').forEach((box) => {
      box.addEventListener('change', () => {
        const id = box.dataset.select;
        if (!id) return;
        if (box.checked) this.app.state.ui.selectedIds.add(id);
        else this.app.state.ui.selectedIds.delete(id);
        this.hideContinueBatchHint();
        this.render();
      });
    });

    const toggleCardSelection = (ticketId) => {
      if (!ticketId || !this.app.state.ui.selectionMode) return;
      if (this.app.state.ui.selectedIds.has(ticketId)) {
        this.app.state.ui.selectedIds.delete(ticketId);
      } else {
        this.app.state.ui.selectedIds.add(ticketId);
      }
      this.hideContinueBatchHint();
      this.render();
    };

    root.querySelectorAll('.ticket-card').forEach((card) => {
      card.addEventListener('click', (event) => {
        const target = event.target;
        if (target.closest('button, a, input, textarea, select, label')) return;
        if (card.dataset.swipeSuppressClick === '1') {
          card.dataset.swipeSuppressClick = '0';
          return;
        }
        const ticketId = card.dataset.ticketId;
        if (!ticketId) return;

        if (card.classList.contains('ticket-card--name-row') && !this.app.state.ui.selectionMode) {
          card.querySelector('[data-action="toggle-collapse"]')?.click();
          return;
        }

        if (this.app.state.ui.selectionMode) {
          toggleCardSelection(ticketId);
          return;
        }

        const ticket = this.app.state.tasks.find((item) => item.id === ticketId);
        if (!ticket || ticket.isDeleted) return;
        this.openRedeemModeModal(ticket);
      });

      card.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        const target = event.target;
        if (target.closest('button, a, input, textarea, select, label')) return;
        event.preventDefault();
        toggleCardSelection(card.dataset.ticketId);
      });

      this.bindCardSwipeGesture(card);
    });

    root.querySelectorAll('[data-tag]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tag = btn.dataset.tag;
        if (!tag) return;
        if (!this.app.state.ui.activeTags.includes(tag)) {
          this.app.state.ui.activeTags.push(tag);
        }
        this.render();
      });
    });

    root.querySelectorAll('[data-action]').forEach((btn) => {
      btn.addEventListener('click', async (event) => {
        event.preventDefault();
        event.stopPropagation();
        const article = btn.closest('[data-ticket-id]');
        const ticketId = article?.dataset.ticketId;
        if (!ticketId) return;

        const ticket = this.app.state.tasks.find((t) => t.id === ticketId);
        if (!ticket) return;

        const action = btn.dataset.action;
        if (action === 'copy-serial') {
          const ok = await copyWithFeedback(btn, ticket.serial || '');
          showToast(ok ? '票號已複製' : '複製失敗', ok ? 'success' : 'error', 900);
          return;
        }
        if (action === 'edit') {
          this.app.state.ui.selectionMode = false;
          this.app.state.ui.selectedIds.clear();
          this.app.state.ui.editingTicketId = ticketId;
          this.app.state.ui.editingFromRoute = this.view;
          window.location.hash = 'add';
          return;
        }

        if (action === 'toggle-pin') {
          // 最愛只適用於未使用票券：已使用／回收桶中的票券不可設最愛，並順手清除殘留標記。
          if (ticket.completed || ticket.isDeleted) {
            if (ticket.pinned) {
              ticket.pinned = false;
              await this.app.persistTasks();
              this.render();
            }
            return;
          }
          // 愛心只是替代圖釘（05 回彈）：按下時愛心圖標滑到卡片正中央
          // 放大、結束回原位，卡片文字不收起；排序改變時相鄰卡 FLIP 讓位。
          const grid = article.parentElement;
          const beforeRects = captureCardRects(grid);
          const becomingFavorite = !ticket.pinned;
          ticket.pinned = !ticket.pinned;
          await this.app.persistTasks();
          await this.render();
          const newGrid = root.querySelector('#tickets-grid');
          flipCards(newGrid, beforeRects, { duration: 380 });
          const newCard = [...(newGrid?.querySelectorAll('[data-ticket-id]') || [])]
            .find((el) => el.dataset.ticketId === ticketId);
          const newHeart = newCard?.querySelector('[data-action="toggle-pin"]');
          if (newCard && newHeart && !prefersReducedMotion()) {
            const cardRect = newCard.getBoundingClientRect();
            const heartRect = newHeart.getBoundingClientRect();
            const dx = (cardRect.left + cardRect.width / 2) - (heartRect.left + heartRect.width / 2);
            const dy = (cardRect.top + cardRect.height / 2) - (heartRect.top + heartRect.height / 2);
            newHeart.style.position = 'relative';
            newHeart.style.zIndex = '20';
            const anim = becomingFavorite
              ? newHeart.animate(
                [
                  { transform: 'translate(0, 0) scale(1)' },
                  { transform: `translate(${dx}px, ${dy}px) scale(2.8)`, offset: 0.45 },
                  { transform: `translate(${dx}px, ${dy}px) scale(2.8)`, offset: 0.65 },
                  { transform: 'translate(0, 0) scale(1)' },
                ],
                { duration: 680, easing: 'cubic-bezier(.34,1.56,.64,1)' },
              )
              : newHeart.animate(
                [{ transform: 'scale(1.5)' }, { transform: 'scale(0.85)', offset: 0.5 }, { transform: 'scale(1)' }],
                { duration: 360, easing: 'cubic-bezier(.34,1.56,.64,1)' },
              );
            anim.finished.catch(() => {}).finally(() => {
              newHeart.style.position = '';
              newHeart.style.zIndex = '';
            });
          }
          return;
        }

        if (action === 'toggle-collapse') {
          // UI 01 卡片收合（獨立於最愛）：只留標題列，相鄰卡 FLIP 讓位。
          // 名稱清單格式：預設只顯示名稱，展開集合獨立記住；排列與特效
          // 照 Motion layout：卡片高度形變（spring easing）＋相鄰卡讓位。
          const grid = article.parentElement;
          const beforeRects = captureCardRects(grid);
          const isNameFormat = this.cardFormat === 'name';
          const expanding = isNameFormat
            ? !this.nameExpandedIds.has(ticketId)
            : this.collapsedIds.has(ticketId);
          const motionEasing = 'cubic-bezier(.22,1,.36,1)';
          const beforeHeight = article.getBoundingClientRect().height;
          if (isNameFormat) {
            // Motion 絲滑版：clip-path 形變（不觸發 layout）＋只更新格區。
            if (!expanding && !prefersReducedMotion()) {
              const siblingRow = grid?.querySelector('.ticket-card--name-row');
              const rowHeight = siblingRow ? siblingRow.getBoundingClientRect().height : 52;
              article.style.willChange = 'clip-path, opacity';
              const shrink = article.animate(
                [
                  { clipPath: 'inset(0 0 0px 0 round 16px)', opacity: 1 },
                  { clipPath: `inset(0 0 ${Math.max(0, beforeHeight - rowHeight)}px 0 round 16px)`, opacity: 0.75 },
                ],
                { duration: 300, easing: motionEasing },
              );
              try { await shrink.finished; } catch {}
            }
            this.nameExpandedIds = toggleCollapsedId(this.nameExpandedIds, ticketId);
            this.saveNameExpandedIds();
            const newGrid = this.refreshGridOnly(root);
            flipCards(newGrid, beforeRects, { duration: 380 });
            if (expanding && !prefersReducedMotion()) {
              const newCard = [...(newGrid?.querySelectorAll('[data-ticket-id]') || [])]
                .find((el) => el.dataset.ticketId === ticketId);
              if (newCard) {
                const fullHeight = newCard.getBoundingClientRect().height;
                newCard.style.willChange = 'clip-path, opacity';
                const grow = newCard.animate(
                  [
                    { clipPath: `inset(0 0 ${Math.max(0, fullHeight - beforeHeight)}px 0 round 16px)`, opacity: 0.7 },
                    { clipPath: 'inset(0 0 0px 0 round 16px)', opacity: 1 },
                  ],
                  { duration: 380, easing: motionEasing },
                );
                grow.finished.catch(() => {}).finally(() => { newCard.style.willChange = ''; });
              }
            }
            return;
          }
          this.collapsedIds = toggleCollapsedId(this.collapsedIds, ticketId);
          this.saveCollapsedIds();
          await this.render();
          const newGrid = root.querySelector('#tickets-grid');
          flipCards(newGrid, beforeRects, { duration: 360 });
          if (expanding && !prefersReducedMotion()) {
            const newCard = [...(newGrid?.querySelectorAll('[data-ticket-id]') || [])]
              .find((el) => el.dataset.ticketId === ticketId);
            newCard?.animate(
              [{ opacity: 0.55, transform: 'scale(.985)' }, { opacity: 1, transform: 'scale(1)' }],
              { duration: 300, easing: motionEasing },
            );
          }
          return;
        }

        if (action === 'redeem-mode') {
          if (ticket.completed) {
            showToast('此票券已核銷，無法再次核銷', 'error');
            return;
          }
          this.openRedeemModeModal(ticket);
          return;
        }

        if (action === 'redeem') {
          this.openPaymentPicker();
          return;
        }

        if (action === 'toggle-complete') {
          ticket.completed = !ticket.completed;
          ticket.completedAt = ticket.completed ? Date.now() : undefined;
          ticket.pinned = false;
          await this.app.persistTasks();
          if (ticket.completed) {
            await this.app.sendRedeemNotification(ticket);
          }
          this.render();
          return;
        }

        if (action === 'delete') {
          ticket.isDeleted = true;
          ticket.deletedAt = Date.now();
          ticket.pinned = false;
          await this.app.persistTasks();
          this.render();
          return;
        }

        if (action === 'restore') {
          ticket.isDeleted = false;
          ticket.deletedAt = undefined;
          ticket.completed = false;
          ticket.completedAt = undefined;
          ticket.pinned = false;
          await this.app.persistTasks();
          this.render();
          return;
        }

        if (action === 'purge') {
          if (!window.confirm('確定永久刪除？')) return;
          this.app.state.tasks = this.app.state.tasks.filter((t) => t.id !== ticketId);
          await this.app.persistTasks();
          this.render();
        }
      });
    });

  }

  bindClearScopeButtons(root) {
    root.querySelectorAll('[data-clear-scope]').forEach((btn) => {
      btn.addEventListener('click', () => { this.clearFilterScope(); });
    });
  }

  async clearFilterScope() {
    this.app.state.ui.search = '';
    this.app.state.ui.activeTags = [];
    if (this.app.state.ui.selectionMode) {
      const visibleIds = new Set(this.filterTickets().map((ticket) => ticket.id));
      const before = this.app.state.ui.selectedIds.size;
      this.app.state.ui.selectedIds = new Set([...this.app.state.ui.selectedIds].filter((id) => visibleIds.has(id)));
      const pruned = before - this.app.state.ui.selectedIds.size;
      if (pruned > 0) showToast(`已移除 ${pruned} 張不可見選取`, 'success');
      await this.render();
    } else {
      await this.renderSearchResults();
    }
    const input = this.app.getRoot().querySelector('#ticket-search');
    if (input) input.value = '';
  }

  getCardRenderOptions() {
    const viewConfig = this.app.state.settings.viewConfigs?.active || {};
    const gridColumns = [1, 2, 3].includes(Number(viewConfig.gridColumns)) ? Number(viewConfig.gridColumns) : 2;
    const showThumbnail = viewConfig.showThumbnail !== false;
    const cardOpacity = clamp(viewConfig.cardOpacity, 0, 1, GLASS_CARD_OPACITY);
    const cardHeight = clamp(viewConfig.cardHeight, 0, 360, 0);
    const cardBgColor = viewConfig.cardBgColor || '#ffffff';
    const cardBorderColor = viewConfig.cardBorderColor || '#e3e3e3';
    const cardFormat = ['standard', 'ultra', 'name'].includes(viewConfig.cardFormat)
      ? viewConfig.cardFormat
      : (viewConfig.ultraCompactCard === true ? 'ultra' : 'standard');
    const ultraCompactCard = cardFormat === 'ultra';
    const compactGrid = gridColumns > 1;
    const thumbnailScale = Number.isFinite(Number(viewConfig.thumbnailScale))
      ? clamp(viewConfig.thumbnailScale, 10, 100, 100)
      : Number.isFinite(Number(viewConfig.gridImageHeight))
        ? clamp(Math.round((Number(viewConfig.gridImageHeight) / 84) * 100), 10, 100, 100)
        : 100;
    let ticketGridClass = gridColumns === 3
      ? 'grid grid-cols-3 gap-1.5'
      : gridColumns === 2
        ? 'grid grid-cols-2 gap-2'
        : 'grid gap-2';
    if (ultraCompactCard) {
      ticketGridClass = gridColumns === 3
        ? 'grid grid-cols-3 gap-1.5'
        : gridColumns === 2
          ? 'grid grid-cols-2 gap-1.5'
          : 'grid gap-1.5';
    }
    if (cardFormat === 'name') {
      ticketGridClass = 'grid grid-cols-2 gap-2 items-start';
    }
    return { gridColumns, showThumbnail, compactGrid, ultraCompactCard, cardFormat, cardOpacity, cardHeight, thumbnailScale, cardBgColor, cardBorderColor, ticketGridClass };
  }

  getSummaryContext(tickets) {
    const tasks = this.app.state.tasks;
    const activeTotalCount = tasks.filter((t) => !t.isDeleted).length;
    const completedTotalCount = tasks.filter((t) => t.completed && !t.isDeleted).length;
    const deletedTotalCount = tasks.filter((t) => t.isDeleted).length;
    const urgentActiveCount = tasks.filter((t) => {
      if (t.completed || t.isDeleted) return false;
      const st = getExpiryState(t.expiry, this.app.state.settings.notifyDays);
      return st === 'expired' || st === 'today' || st === 'soon';
    }).length;
    const pinnedVisibleCount = tickets.filter((t) => t.pinned && !t.completed && !t.isDeleted).length;
    const currentViewTotal = this.view === 'active' ? activeTotalCount : this.view === 'completed' ? completedTotalCount : deletedTotalCount;
    const viewStatusCaption = this.view === 'active'
      ? `快到期 ${urgentActiveCount} 張${pinnedVisibleCount ? ` · 最愛 ${pinnedVisibleCount} 張` : ''}`
      : this.view === 'completed'
        ? `已核銷 ${completedTotalCount} 張`
        : `待整理 ${deletedTotalCount} 張`;
    const searchKeyword = this.app.state.ui.search.trim();
    const activeTagLabels = this.app.state.ui.activeTags.map((tag) => (
      tag === ORIGINAL_IMAGE_FILTER_TAG ? '原圖'
        : tag === EXPIRY_URGENT_FILTER_TAG ? '到期警示'
        : tag === DUPLICATE_FILTER_TAG ? '重複票券'
          : tag === NO_SERIAL_FILTER_TAG ? '沒有條碼'
          : tag === COMPLETED_FILTER_TAG ? '已核銷'
        : `#${escapeHtml(tag)}`
    ));
    const scopeParts = [];
    if (searchKeyword) scopeParts.push(`關鍵字「${escapeHtml(searchKeyword)}」`);
    if (activeTagLabels.length) scopeParts.push(`標籤 ${activeTagLabels.join('、')}`);
    const compactScopeText = scopeParts.length ? `目前範圍：${scopeParts.join('、')}` : '目前範圍：全部票券';
    return { ticketsCount: tickets.length, currentViewTotal, viewStatusCaption, compactScopeText, hasScope: !!searchKeyword || this.app.state.ui.activeTags.length > 0 };
  }

  buildSummaryLineHtml(ctx) {
    const num = (v) => `<span class="anim-number" data-anim-count="${v}">${v}</span>`;
    const mainText = ctx.hasScope
      ? `篩選後 ${num(ctx.ticketsCount)} 張（共 ${num(ctx.currentViewTotal)} 張）`
      : `共 ${num(ctx.currentViewTotal)} 張`;
    return `<span>${mainText} · ${ctx.viewStatusCaption}</span>${ctx.hasScope ? `<span class="app-summary-line-scope">· ${ctx.compactScopeText}</span><button type="button" data-clear-scope="1" class="app-summary-line-clear">清除篩選</button>` : ''}`;
  }

  // Typing in the search box must NOT rebuild the whole page: recreating
  // the input and re-focusing it makes iOS reset the keyboard layout
  // after every keystroke (digits fall back to the English keyboard).
  // Update only the summary line and the card grid; the input element
  // itself is never touched, so the keyboard session survives.
  async renderSearchResults(focusRestore = null) {
    if (this.app.state.ui.selectionMode) {
      await this.render();
      if (focusRestore) {
        const input = this.app.getRoot().querySelector('#ticket-search');
        if (input) {
          input.focus({ preventScroll: true });
          const len = input.value.length;
          const start = Number.isFinite(focusRestore.selectionStart) ? Math.max(0, Math.min(len, focusRestore.selectionStart)) : len;
          const end = Number.isFinite(focusRestore.selectionEnd) ? Math.max(0, Math.min(len, focusRestore.selectionEnd)) : start;
          input.setSelectionRange(start, end);
        }
      }
      return;
    }
    const root = this.app.getRoot();
    const grid = root.querySelector('#tickets-grid');
    if (!grid) { await this.render(); return; }
    const tickets = this.filterTickets();
    const opts = this.getCardRenderOptions();
    if (this.view === 'deleted') {
      grid.className = 'flex flex-col gap-2';
      grid.innerHTML = this.buildDeletedList(tickets);
    } else {
      grid.className = `${opts.ticketGridClass} ${opts.ultraCompactCard ? 'ticket-grid--ultra' : ''}`;
      grid.innerHTML = opts.cardFormat === 'name'
        ? this.buildNameSections(tickets, { ...opts, compactGrid: false, gridColumns: 1 })
        : this.buildCards(tickets, opts);
    }
    const summary = root.querySelector('#tickets-summary-line');
    if (summary) summary.innerHTML = this.buildSummaryLineHtml(this.getSummaryContext(tickets));
    const hasKeyword = !!this.app.state.ui.search.trim();
    const clearBtn = root.querySelector('[data-clear-search]');
    clearBtn?.classList.toggle('hidden', !hasKeyword);
    const input = root.querySelector('#ticket-search');
    input?.classList.toggle('pr-9', hasKeyword);
    input?.classList.toggle('pr-3', !hasKeyword);
    this.bindCardEvents(root);
    this.bindClearScopeButtons(root);
  }

  bindEvents() {
    const root = this.app.getRoot();
    if (this.toolbarScrollHandler) {
      window.removeEventListener('scroll', this.toolbarScrollHandler);
      this.toolbarScrollHandler = null;
    }

    const batchToolbar = root.querySelector('.batch-toolbar');
    if (batchToolbar) {
      this.toolbarScrollHandler = () => {
        const stuck = batchToolbar.getBoundingClientRect().top <= 12.5;
        batchToolbar.classList.toggle('batch-toolbar--elevated', stuck && window.scrollY > 0);
      };
      window.addEventListener('scroll', this.toolbarScrollHandler, { passive: true });
      this.toolbarScrollHandler();
    }

    const pruneSelectionToVisible = () => {
      if (!this.app.state.ui.selectionMode) return 0;
      const visibleIds = new Set(this.filterTickets().map((ticket) => ticket.id));
      const before = this.app.state.ui.selectedIds.size;
      this.app.state.ui.selectedIds = new Set(
        [...this.app.state.ui.selectedIds].filter((id) => visibleIds.has(id))
      );
      return before - this.app.state.ui.selectedIds.size;
    };

    const handleSearchValueChange = async (event) => {
      this.app.state.ui.search = event.target.value;
      const pruned = pruneSelectionToVisible();
      if (pruned > 0) showToast(`已移除 ${pruned} 張不可見選取`, 'success');
      await this.renderSearchResults({ selectionStart: event.target.selectionStart, selectionEnd: event.target.selectionEnd });
    };

    const searchInput = root.querySelector('#ticket-search');
    searchInput?.addEventListener('compositionstart', () => {
      this.searchIsComposing = true;
    });
    searchInput?.addEventListener('compositionend', async (event) => {
      this.searchIsComposing = false;
      await handleSearchValueChange(event);
    });
    searchInput?.addEventListener('input', async (event) => {
      if (this.searchIsComposing || event.isComposing) return;
      await handleSearchValueChange(event);
    });

    root.querySelector('[data-clear-search]')?.addEventListener('click', async () => {
      this.app.state.ui.search = '';
      const pruned = pruneSelectionToVisible();
      if (pruned > 0) showToast(`已移除 ${pruned} 張不可見選取`, 'success');
      if (this.app.state.ui.selectionMode) {
        await this.render();
      } else {
        await this.renderSearchResults();
      }
      const nextSearchInput = this.app.getRoot().querySelector('#ticket-search');
      if (nextSearchInput) {
        nextSearchInput.value = '';
        nextSearchInput.focus({ preventScroll: true });
      }
    });

    this.bindClearScopeButtons(root);

    root.querySelector('#ticket-sort')?.addEventListener('change', (event) => {
      this.app.state.ui.sort = event.target.value;
      const pruned = pruneSelectionToVisible();
      if (pruned > 0) showToast(`已移除 ${pruned} 張不可見選取`, 'success');
      this.renderWithFlip();
    });

    const toolbarMenuButton = root.querySelector('#toggle-toolbar-menu');
    const toolbarMoreMenu = root.querySelector('#toolbar-more-menu');
    let toolbarMenuOpen = false;

    const closeToolbarMenu = () => {
      if (!toolbarMoreMenu || !toolbarMenuButton) return;
      toolbarMenuOpen = false;
      toolbarMoreMenu.classList.add('hidden');
      toolbarMenuButton.setAttribute('aria-expanded', 'false');
    };

    toolbarMenuButton?.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (!toolbarMoreMenu) return;
      toolbarMenuOpen = !toolbarMenuOpen;
      toolbarMoreMenu.classList.toggle('hidden', !toolbarMenuOpen);
      toolbarMenuButton.setAttribute('aria-expanded', toolbarMenuOpen ? 'true' : 'false');
    });

    toolbarMoreMenu?.addEventListener('click', () => {
      closeToolbarMenu();
    });

    root.addEventListener('click', (event) => {
      if (!toolbarMenuOpen) return;
      if (event.target.closest('#toolbar-more-menu, #toggle-toolbar-menu')) return;
      closeToolbarMenu();
    });

    const completedSummaryCard = root.querySelector('[data-dashboard-view="completed"]');
    const openCompletedView = (event) => {
      if (event.type === 'keydown' && event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      window.location.hash = 'completed';
    };
    completedSummaryCard?.addEventListener('click', openCompletedView);
    completedSummaryCard?.addEventListener('keydown', openCompletedView);

    root.querySelector('#quick-grid-columns')?.addEventListener('click', async () => {
      const prevViewConfigs = this.app.state.settings.viewConfigs || {};
      const prevViewConfig = prevViewConfigs[this.view] || {};
      const current = [1, 2, 3].includes(Number(prevViewConfig.gridColumns)) ? Number(prevViewConfig.gridColumns) : 2;
      const next = current === 1 ? 2 : current === 2 ? 3 : 1;
      this.app.state.settings = {
        ...this.app.state.settings,
        viewConfigs: {
          ...prevViewConfigs,
          [this.view]: {
            ...prevViewConfig,
            gridColumns: next,
          },
        },
      };
      await this.app.persistSettings();
      showToast(`已切換為 ${next} 欄排列`, 'success', 700);
      this.render();
    });

    root.querySelector('#toggle-ultra-compact-btn')?.addEventListener('click', async () => {
      const prevViewConfigs = this.app.state.settings.viewConfigs || {};
      const prevViewConfig = prevViewConfigs[this.view] || {};
      const currentFormat = ['standard', 'ultra', 'name'].includes(prevViewConfig.cardFormat)
        ? prevViewConfig.cardFormat
        : (prevViewConfig.ultraCompactCard === true ? 'ultra' : 'standard');
      const nextFormat = currentFormat === 'standard' ? 'ultra' : currentFormat === 'ultra' ? 'name' : 'standard';
      this.app.state.settings = {
        ...this.app.state.settings,
        viewConfigs: {
          ...prevViewConfigs,
          [this.view]: {
            ...prevViewConfig,
            cardFormat: nextFormat,
            ultraCompactCard: nextFormat === 'ultra',
          },
        },
      };
      await this.app.persistSettings();
      showToast(nextFormat === 'name' ? '已切換名稱清單模式' : nextFormat === 'ultra' ? '已切換超精簡卡片模式' : '已切換標準卡片模式', 'success', 900);
      this.render();
    });

    root.querySelector('#view-mode-cycle')?.addEventListener('click', () => {
      const modes = ['both', 'cards', 'bg'];
      const labels = { both: '卡片與背景', cards: '只有卡片', bg: '只有背景' };
      let current = 'both';
      try { current = localStorage.getItem('tasktrunk.viewMode') || 'both'; } catch {}
      const next = modes[(modes.indexOf(current) + 1) % modes.length] || 'both';
      const rootEl = document.documentElement;
      rootEl.classList.toggle('view-mode-cards', next === 'cards');
      rootEl.classList.toggle('view-mode-bg', next === 'bg');
      try { localStorage.setItem('tasktrunk.viewMode', next); } catch {}
      showToast(labels[next], 'success', 800);
    });

    const handleQuickClearCompleted = async (event) => {
      event.preventDefault();
      event.stopPropagation();
      const targets = this.app.state.tasks.filter((ticket) => ticket.completed && !ticket.isDeleted);
      if (!targets.length) {
        showToast('沒有可回收的已使用票券', 'error');
        return;
      }
      const ok = window.confirm(`確定將 ${targets.length} 張已使用票券全部移到回收桶？`);
      if (!ok) return;

      const deletedAt = Date.now();
      this.app.state.tasks = this.app.state.tasks.map((ticket) => {
        if (!ticket.completed || ticket.isDeleted) return ticket;
        return {
          ...ticket,
          isDeleted: true,
          deletedAt,
          pinned: false,
        };
      });
      this.app.state.ui.selectedIds.clear();
      await this.app.persistTasks();
      showToast(`已將 ${targets.length} 張票券移至回收桶`, 'success');
      this.render();
    };
    root.querySelector('#quick-recycle-completed-visible')?.addEventListener('click', handleQuickClearCompleted);

    const handleQuickPurgeDeleted = async () => {
      if (this.view !== 'deleted') return;
      const targets = this.app.state.tasks.filter((ticket) => ticket.isDeleted);
      if (!targets.length) {
        showToast('回收桶沒有可刪除票券', 'error');
        return;
      }
      const ok = window.confirm(`確定永久刪除回收桶內 ${targets.length} 張票券？`);
      if (!ok) return;

      this.app.state.tasks = this.app.state.tasks.filter((ticket) => !ticket.isDeleted);
      this.app.state.ui.selectedIds.clear();
      await this.app.persistTasks();
      showToast(`已永久刪除 ${targets.length} 張票券`, 'success');
      this.render();
    };
    root.querySelector('#quick-purge-deleted')?.addEventListener('click', handleQuickPurgeDeleted);
    root.querySelector('#quick-purge-deleted-visible')?.addEventListener('click', handleQuickPurgeDeleted);

    root.querySelector('#toggle-view-background')?.addEventListener('click', async () => {
      const prevViewConfigs = this.app.state.settings.viewConfigs || {};
      const prevConfig = prevViewConfigs[this.view] || {};
      const nextShowBackground = prevConfig.showBackground === false;
      this.app.state.settings = {
        ...this.app.state.settings,
        viewConfigs: {
          ...prevViewConfigs,
          [this.view]: {
            ...prevConfig,
            showBackground: nextShowBackground,
          },
        },
      };
      await this.app.persistSettings();
      showToast(nextShowBackground ? '已顯示背景圖片' : '已隱藏背景圖片', 'success');
      this.render();
    });

    root.querySelector('#cycle-view-background')?.addEventListener('click', () => {
      if (this.cycleBackground(backgroundImages)) {
        this.clearBackgroundRotationTimer();
        this.startBackgroundRotation(backgroundImages, showBackground);
        showToast('已切換到下一張背景', 'success', 900);
      }
    });

    root.querySelector('#toggle-selection-btn')?.addEventListener('click', () => {
      const willEnable = !this.app.state.ui.selectionMode;
      this.app.state.ui.selectionMode = willEnable;
      if (!this.app.state.ui.keepSelectionMode) {
        this.app.state.ui.selectedIds.clear();
      } else if (willEnable && this.app.state.ui.selectedIds.size > 0) {
        showToast(`已恢復 ${this.app.state.ui.selectedIds.size} 張保留選取`, 'success');
      }
      if (!willEnable) this.hideContinueBatchHint();
      this.render();
    });

    root.querySelectorAll('[data-tag-filter]').forEach((chip) => chip.addEventListener('click', () => {
      const selectedValue = chip.dataset.tagFilter || '';
      this.app.state.ui.activeTags = selectedValue ? [selectedValue] : [];
      const pruned = pruneSelectionToVisible();
      if (pruned > 0) showToast(`已移除 ${pruned} 張不可見選取`, 'success');
      this.renderWithFlip();
    }));

    root.querySelector('#ticket-tag-filter')?.addEventListener('change', (event) => {
      const selectedValue = event.target.value || '';
      this.app.state.ui.activeTags = selectedValue ? [selectedValue] : [];
      const pruned = pruneSelectionToVisible();
      if (pruned > 0) showToast(`已移除 ${pruned} 張不可見選取`, 'success');
      this.renderWithFlip();
    });

    root.querySelector('[data-tag-clear]')?.addEventListener('click', () => {
      this.app.state.ui.activeTags = [];
      const pruned = pruneSelectionToVisible();
      if (pruned > 0) showToast(`已移除 ${pruned} 張不可見選取`, 'success');
      this.renderWithFlip();
    });

    root.querySelector('#keep-selection-mode')?.addEventListener('change', (event) => {
      const next = !!event.target.checked;
      this.app.state.ui.keepSelectionMode = next;
      if (!next && this.app.state.ui.selectedIds.size > 0) {
        const cleared = this.app.state.ui.selectedIds.size;
        this.app.state.ui.selectedIds.clear();
        this.hideContinueBatchHint();
        showToast(`已清空 ${cleared} 張保留選取`, 'success');
        this.render();
      }
    });

    root.querySelector('#continue-batch-hint-btn')?.addEventListener('click', () => {
      const firstEnabledBatchBtn = root.querySelector('.batch-actions [data-batch]:not([disabled])');
      if (!firstEnabledBatchBtn) return;
      firstEnabledBatchBtn.focus();
      showToast('已定位到批次操作', 'success');
      this.hideContinueBatchHint();
      const hintBtn = root.querySelector('#continue-batch-hint-btn');
      hintBtn?.classList.add('hidden');
      hintBtn?.setAttribute('aria-hidden', 'true');
    });

    root.querySelector('#continue-batch-hint-btn')?.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      event.currentTarget.click();
    });

    this.bindCardEvents(root);

    root.querySelectorAll('[data-batch]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const action = btn.dataset.batch;
        const ids = [...this.app.state.ui.selectedIds];
        const finishBatch = () => {
          if (this.app.state.ui.keepSelectionMode) {
            const validIds = new Set(this.app.state.tasks.map((ticket) => ticket.id));
            this.app.state.ui.selectedIds = new Set(ids.filter((id) => validIds.has(id)));
            this.app.state.ui.selectionMode = true;
            if (this.app.state.ui.selectedIds.size > 0) {
              this.showContinueBatchHint();
            } else {
              this.hideContinueBatchHint();
            }
            return;
          }
          this.app.state.ui.selectedIds.clear();
          this.app.state.ui.selectionMode = false;
          this.hideContinueBatchHint();
        };
        if (!ids.length && action !== 'select-all' && action !== 'clear') {
          showToast('請先選擇票券', 'error');
          return;
        }

        if (action === 'select-all' || action === 'select-all-shortcut') {
          const visibleTickets = this.filterTickets();
          const allSelected = visibleTickets.length > 0 && visibleTickets.every((ticket) => this.app.state.ui.selectedIds.has(ticket.id));
          if (allSelected) {
            visibleTickets.forEach((ticket) => this.app.state.ui.selectedIds.delete(ticket.id));
            if (action === 'select-all-shortcut') {
              showToast('已取消全選', 'success');
            }
          } else {
            visibleTickets.forEach((ticket) => this.app.state.ui.selectedIds.add(ticket.id));
            if (action === 'select-all-shortcut') {
              showToast(`已選取 ${visibleTickets.length} 張，可直接執行批次操作`, 'success');
            }
          }
          this.hideContinueBatchHint();
          this.render();
          return;
        }

        if (action === 'clear') {
          this.app.state.ui.selectedIds.clear();
          this.hideContinueBatchHint();
          this.render();
          return;
        }

        if (action === 'purge') {
          const ok = window.confirm(`確定永久刪除選取的 ${ids.length} 張票券？此操作無法復原。`);
          if (!ok) return;
        }

        if (action === 'delete') {
          const ok = window.confirm(`確定將選取的 ${ids.length} 張票券移至回收桶？`);
          if (!ok) return;
        }

        if (action === 'complete') {
          const ok = window.confirm(`確定將選取的 ${ids.length} 張票券標記為已使用？`);
          if (!ok) return;
        }

        if (action === 'uncomplete') {
          const ok = window.confirm(`確定將選取的 ${ids.length} 張票券改回未使用？`);
          if (!ok) return;
        }

        if (action === 'restore') {
          const ok = window.confirm(`確定將選取的 ${ids.length} 張票券從回收桶還原？`);
          if (!ok) return;
        }

        if (action === 'pin') {
          const ok = window.confirm(`確定將選取的 ${ids.length} 張票券設為最愛？`);
          if (!ok) return;
        }

        if (action === 'unpin') {
          const ok = window.confirm(`確定將選取的 ${ids.length} 張票券取消最愛？`);
          if (!ok) return;
        }

        if (action === 'add-tag') {
          const picked = await this.pickTagsForBatch('add');
          if (picked.cancelled) return;
          const tags = picked.tags;
          if (!tags.length) return;

          this.app.state.tasks = this.app.state.tasks.map((ticket) => {
            if (!ids.includes(ticket.id)) return ticket;
            const merged = [...new Set([...(ticket.tags || []), ...tags])];
            return { ...ticket, tags: merged };
          });
          await this.app.persistTasks();
          finishBatch();
          showToast('已完成批次加標籤', 'success');
          this.render();
          return;
        }

        if (action === 'remove-tag') {
          const picked = await this.pickTagsForBatch('remove');
          if (picked.cancelled) return;
          const tags = picked.tags;
          if (!tags.length) return;

          this.app.state.tasks = this.app.state.tasks.map((ticket) => {
            if (!ids.includes(ticket.id)) return ticket;
            return { ...ticket, tags: (ticket.tags || []).filter((tag) => !tags.includes(tag)) };
          });
          await this.app.persistTasks();
          finishBatch();
          showToast('已完成批次移除標籤', 'success');
          this.render();
          return;
        }

        if (action === 'apply-template') {
          if (!this.app.state.templates.length) {
            showToast('尚無可用範本', 'error');
            return;
          }
          const template = await this.pickTemplateForBatch();
          if (!template) return;
          const impactedFields = ['票券名稱'];
          if (template.serial) impactedFields.push('序號');
          if (template.image) impactedFields.push('圖片');
          if (Array.isArray(template.tags) && template.tags.length > 0) impactedFields.push('標籤');
          if (template.barcodeFormat) impactedFields.push('條碼格式');
          const ok = window.confirm(
            `將對 ${ids.length} 張票券套用範本「${template.label || template.productName || '未命名範本'}」。\n` +
            `預計覆蓋欄位：${impactedFields.join('、')}\n是否繼續？`
          );
          if (!ok) return;

          this.app.state.tasks = this.app.state.tasks.map((ticket) => {
            if (!ids.includes(ticket.id)) return ticket;
            return {
              ...ticket,
              productName: template.productName || ticket.productName,
              serial: template.serial || ticket.serial,
              image: template.image || ticket.image,
              tags: Array.isArray(template.tags) && template.tags.length > 0 ? [...template.tags] : ticket.tags,
              barcodeFormat: template.barcodeFormat || ticket.barcodeFormat,
            };
          });
          await this.app.persistTasks();
          finishBatch();
          showToast('已完成批次套用範本', 'success');
          this.render();
          return;
        }

        const ticketsCompletedNow = [];
        const next = this.app.state.tasks.map((ticket) => {
          if (!ids.includes(ticket.id)) return ticket;
          if (action === 'delete') return { ...ticket, isDeleted: true, deletedAt: Date.now(), pinned: false };
          if (action === 'restore') return { ...ticket, isDeleted: false, deletedAt: undefined, pinned: false };
          if (action === 'complete') {
            const completedAt = Date.now();
            ticketsCompletedNow.push({ ...ticket, completedAt });
            return { ...ticket, completed: true, completedAt, pinned: false };
          }
          if (action === 'uncomplete') return { ...ticket, completed: false, completedAt: undefined, pinned: false };
          // 最愛只適用於未使用票券，已使用／回收桶中的票券不套用。
          if (action === 'pin') return ticket.completed || ticket.isDeleted ? ticket : { ...ticket, pinned: true };
          if (action === 'unpin') return { ...ticket, pinned: false };
          return ticket;
        }).filter((ticket) => !(action === 'purge' && ids.includes(ticket.id)));

        this.app.state.tasks = next;
        await this.app.persistTasks();
        if (action === 'complete' && ticketsCompletedNow.length > 0) {
          await this.app.sendBatchRedeemNotification(ticketsCompletedNow);
        }
        finishBatch();
        const actionMessages = {
          delete: '已移至回收桶',
          restore: '已批次還原',
          purge: '已永久刪除選取票券',
          complete: '已標記為已使用',
          uncomplete: '已改回未使用',
          pin: '已批次最愛',
          unpin: '已取消批次最愛',
        };
        showToast(actionMessages[action] || '批次操作完成', 'success');
        // 批次最愛/取消最愛只改圖標與排序，卡片 FLIP 讓位。
        if (action === 'pin' || action === 'unpin') this.renderWithFlip();
        else this.render();
      });
    });

  }
}
