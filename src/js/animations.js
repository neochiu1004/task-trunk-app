// UI 動效（v1.7.26）：原生 JS 重現 Motion / dnd kit / NumberFlow /
// Animate UI / Magic UI 核心手感，不引入 React 套件（技能 ui_animation_libraries）。
// 原則：動效只服務操作與看數字；終值精確；reduced-motion 直接到位。

export function prefersReducedMotion() {
  return typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

// NumberFlow：數字逐位滾動感（等寬數字 + 平滑補間），結束精確等於終值。
export function animateNumber(el, to, { from = null, duration = 600, format = (v) => String(Math.round(v)) } = {}) {
  if (!el) return;
  const target = Number(to);
  if (!Number.isFinite(target)) { el.textContent = format(to); return; }
  const start = from === null ? Number(el.dataset.animValue ?? target) : Number(from);
  el.dataset.animValue = String(target);
  // 拖滑桿時連續呼叫：只讓最後一輪 rAF 寫入，避免舊輪蓋掉終值。
  const token = (el._animToken = (el._animToken || 0) + 1);
  if (prefersReducedMotion() || !Number.isFinite(start) || start === target || duration <= 0) {
    el.textContent = format(target);
    return;
  }
  const t0 = performance.now();
  const tick = (now) => {
    if (el._animToken !== token) return;
    const p = Math.min(1, (now - t0) / duration);
    const eased = 1 - Math.pow(1 - p, 3);
    el.textContent = format(start + (target - start) * eased);
    if (p < 1) requestAnimationFrame(tick);
    else el.textContent = format(target); // 終值精確，不滾過頭
  };
  requestAnimationFrame(tick);
}

// 最愛（pinned 欄位，舊資料相容不改名）：愛心只是替代圖釘的圖標，
// 不收起卡片文字；已使用／回收桶不適用。
export function isFavorite(ticket) {
  return !!ticket?.pinned && !ticket.completed && !ticket.isDeleted;
}

// 卡片收合（UI 01，獨立於最愛）：收合 id 集合的解析/切換純函式，
// 狀態存 localStorage，與 pinned 互不干擾。
export function parseCollapsedIds(raw) {
  try {
    const list = JSON.parse(raw || '[]');
    return new Set(Array.isArray(list) ? list.filter((id) => typeof id === 'string') : []);
  } catch { return new Set(); }
}
export function toggleCollapsedId(ids, id) {
  const next = new Set(ids);
  if (next.has(id)) next.delete(id); else next.add(id);
  return next;
}

// Motion FLIP：記錄卡片位置，版面改變後從舊位置平滑讓位到新位置。
export function captureCardRects(container) {
  const rects = new Map();
  container?.querySelectorAll('[data-ticket-id]').forEach((el) => {
    rects.set(el.dataset.ticketId, el.getBoundingClientRect());
  });
  return rects;
}

export function flipCards(container, beforeRects, { duration = 320 } = {}) {
  if (!container || !beforeRects?.size || prefersReducedMotion()) return;
  const viewH = typeof window !== 'undefined' ? window.innerHeight : 0;
  container.querySelectorAll('[data-ticket-id]').forEach((el) => {
    const before = beforeRects.get(el.dataset.ticketId);
    const after = el.getBoundingClientRect();
    // 只讓位畫面內（±240px）卡片，畫面外直接到位，避免卡頓。
    if (viewH && (after.bottom < -240 || after.top > viewH + 240)) return;
    if (!before) {
      el.animate(
        [{ opacity: 0, transform: 'scale(.96)' }, { opacity: 1, transform: 'scale(1)' }],
        { duration, easing: 'cubic-bezier(.22,1,.36,1)' },
      );
      return;
    }
    const dx = before.left - after.left;
    const dy = before.top - after.top;
    if (dx || dy) {
      el.style.willChange = 'transform';
      const anim = el.animate(
        [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'translate(0, 0)' }],
        { duration, easing: 'cubic-bezier(.22,1,.36,1)' },
      );
      anim.finished.catch(() => {}).finally(() => { el.style.willChange = ''; });
    }
  });
}

// dnd kit 自訂順序：純函式，方便測試持久化與排序正確性。
export function reorderIds(ids, fromIndex, toIndex) {
  const list = [...ids];
  if (fromIndex < 0 || fromIndex >= list.length) return list;
  const clampedTo = Math.max(0, Math.min(list.length - 1, toIndex));
  const [moved] = list.splice(fromIndex, 1);
  list.splice(clampedTo, 0, moved);
  return list;
}

// 依自訂順序排票券：順序表內的照表排，不在表內的（新票券）排後面照建立時間新到舊。
export function sortByCustomOrder(tickets, orderIds) {
  const rank = new Map((Array.isArray(orderIds) ? orderIds : []).map((id, i) => [id, i]));
  return [...tickets].sort((a, b) => {
    const ra = rank.has(a.id) ? rank.get(a.id) : Number.MAX_SAFE_INTEGER;
    const rb = rank.has(b.id) ? rank.get(b.id) : Number.MAX_SAFE_INTEGER;
    if (ra !== rb) return ra - rb;
    return (b.createdAt || 0) - (a.createdAt || 0);
  });
}

// Magic UI 複製微交互：複製成功按鈕翻成打勾，1.2 秒還原。
export async function copyWithFeedback(btn, text) {
  let ok = false;
  try {
    await navigator.clipboard.writeText(String(text ?? ''));
    ok = true;
  } catch {
    // iOS PWA 偶爾擋 clipboard API，退回 execCommand。
    try {
      const ta = document.createElement('textarea');
      ta.value = String(text ?? '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      ok = document.execCommand('copy');
      ta.remove();
    } catch { ok = false; }
  }
  if (btn && ok) {
    const original = btn.innerHTML;
    btn.innerHTML = '<i class="fa-solid fa-check"></i>';
    btn.classList.add('copy-feedback--done');
    setTimeout(() => {
      btn.innerHTML = original;
      btn.classList.remove('copy-feedback--done');
    }, 1200);
  }
  return ok;
}
