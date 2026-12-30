export const DB_KEYS = {
  TASKS: 'wallet_tasks_v3',
  SETTINGS: 'wallet_settings_v3',
  BG_HISTORY: 'wallet_bg_history_v3',
  TEMPLATES: 'wallet_templates_v3',
  EXPIRY_NOTIFIED: 'wallet_expiry_notified_v3',
  LAST_BACKUP: 'lastBackupTime',
};

// v1.6.1: cards default to a translucent look so the canvas shows
// through; v1.6.2 makes that TRUE transparency (background-color alpha
// only, no backdrop-filter blur). LEGACY_DEFAULT_CARD_OPACITY is the
// pre-1.6.1 default; stored
// settings still carrying it (and not yet migrated) are treated as
// "never customized" by DataService.compactViewConfig.
export const GLASS_CARD_OPACITY = 0.73;
export const LEGACY_DEFAULT_CARD_OPACITY = 0.95;

export const defaultViewConfig = {
  backgroundImage: '',
  backgroundImages: [],
  showBackground: true,
  cardOpacity: GLASS_CARD_OPACITY,
  bgOpacity: 1,
  // v1.7.32: background zoom/position. bgFit 'cover' fills the screen
  // (may crop); 'contain' shows the whole image. bgScale 50-200 (%),
  // bgPosX/bgPosY 0-100 (%). Default cover/100/50/50 = previous look.
  bgFit: 'cover',
  bgScale: 100,
  bgPosX: 50,
  bgPosY: 50,
  cardBgColor: '#ffffff',
  cardBorderColor: '#d7e3f0',
  cardHeight: 0,
  gridImageHeight: 84,
  thumbnailScale: 100,
  gridColumns: 2,
  showThumbnail: true,
  ultraCompactCard: false,
  cardFormat: 'standard',
};

export const defaultSettings = {
  tgToken: '',
  tgChatId: '',
  notifyDays: 7,
  appTitle: '票夾',
  swipeGesturesEnabled: true,
  swipeTriggerDistance: 72,
  specificViewKeywords: ['MOMO', '85度C'],
  viewConfigs: {
    active: { ...defaultViewConfig },
    completed: { ...defaultViewConfig },
    deleted: { ...defaultViewConfig },
  },
  redeemUrlPresets: [],
  defaultTemplateId: '',
  quickTags: [],
  tagKeywordRules: [
    { tag: '7-11', keywords: ['7-11', 'eleven'] },
  ],
  localBackupFileName: 'ticket_backup',
  ticketOrder: [],
};

export const BARCODE_FORMATS = [
  { value: '', label: '自動 / 未指定' },
  { value: 'CODE_128', label: 'CODE_128' },
  { value: 'CODE_39', label: 'CODE_39' },
  { value: 'CODE_93', label: 'CODE_93' },
  { value: 'EAN_13', label: 'EAN_13' },
  { value: 'EAN_8', label: 'EAN_8' },
  { value: 'UPC_A', label: 'UPC_A' },
  { value: 'UPC_E', label: 'UPC_E' },
  { value: 'ITF', label: 'ITF' },
  { value: 'PDF_417', label: 'PDF_417' },
  { value: 'DATA_MATRIX', label: 'DATA_MATRIX' },
  { value: 'AZTEC', label: 'AZTEC' },
  { value: 'CODABAR', label: 'CODABAR' },
  { value: 'QR_CODE', label: 'QR_CODE' },
];

// Nav entries for 已使用 / 回收桶 only take up space when they hold
// tickets (v1.6.1). Pure + data-driven so every render can recompute it.
// v1.7.32: normalize background zoom/position from any stored shape.
export function normalizeBgTransform(config = {}) {
  const c = config && typeof config === 'object' ? config : {};
  const num = (v, min, max, fallback) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fallback;
  };
  return {
    bgFit: c.bgFit === 'contain' ? 'contain' : 'cover',
    bgScale: num(c.bgScale, 50, 200, 100),
    bgPosX: num(c.bgPosX, 0, 100, 50),
    bgPosY: num(c.bgPosY, 0, 100, 50),
  };
}

// CSS background-size/position for the bg layer. cover+100 keeps the
// exact previous rendering; otherwise width-% sizing preserves the
// image ratio so the whole picture can be shown, and the blurred
// under-layer fills whatever area is exposed.
export function getBackgroundLayerStyle(config = {}) {
  const { bgFit, bgScale, bgPosX, bgPosY } = normalizeBgTransform(config);
  const size = bgFit === 'cover' && bgScale === 100
    ? 'cover'
    : bgFit === 'contain' && bgScale === 100
      ? 'contain'
      : `${bgScale}% auto`;
  return { size, position: `${bgPosX}% ${bgPosY}%` };
}

// v1.7.35: preview geometry must replicate the real fixed bg layer
// (100dvh + 120px overscan + safe areas, see .ticket-view-bg-layer),
// scaled to the preview width. A plain 9/16 preview box has a
// different aspect than the phone screen + overscan, so width-%
// sizing cropped differently vertically (preview != actual).
export function getBgPreviewGeometry({ viewportW, viewportH, previewW, safeTop = 0, safeBottom = 0 } = {}) {
  const vw = Number(viewportW) || 390;
  const vh = Number(viewportH) || 844;
  const pw = Number(previewW) || 220;
  const st = Math.max(0, Number(safeTop) || 0);
  const sb = Math.max(0, Number(safeBottom) || 0);
  const k = pw / vw;
  return {
    previewH: vh * k,
    layerTop: -(60 + st) * k,
    layerH: (vh + 120 + st + sb) * k,
  };
}

export function getNavVisibility(tasks = []) {
  const list = Array.isArray(tasks) ? tasks : [];
  const completedCount = list.filter((t) => t.completed && !t.isDeleted).length;
  const deletedCount = list.filter((t) => t.isDeleted).length;
  return {
    completedCount,
    deletedCount,
    showCompleted: completedCount > 0,
    showDeleted: deletedCount > 0,
  };
}

export function generateId() {
  return `ticket_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

// Parse a user-typed expiry into the canonical stored form YYYY/MM/DD.
// Accepts YYYY/MM/DD, YYYY-MM-DD, YYYY.MM.DD and compact YYYYMMDD.
// Returns null for anything that is not a real calendar date.
// Live mask for the expiry text field: the numeric keypad has no "/"
// key, so slashes are inserted automatically as digits are typed
// (20261231 -> 2026/12/31). Non-digits are stripped, max 8 digits.
export function formatExpiryMask(value) {
  const digits = String(value || '').replace(/\D/g, '').slice(0, 8);
  if (digits.length <= 4) return digits;
  if (digits.length <= 6) return `${digits.slice(0, 4)}/${digits.slice(4)}`;
  return `${digits.slice(0, 4)}/${digits.slice(4, 6)}/${digits.slice(6)}`;
}

export function parseExpiryText(value) {
  const raw = String(value || '').trim();
  if (!raw) return null;
  let match = raw.match(/^(\d{4})[/\-.](\d{1,2})[/\-.](\d{1,2})$/);
  if (!match) {
    const compact = raw.match(/^(\d{4})(\d{2})(\d{2})$/);
    if (compact) match = compact;
  }
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const date = new Date(year, month - 1, day);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) return null;
  return `${year}/${String(month).padStart(2, '0')}/${String(day).padStart(2, '0')}`;
}

// Canonical display form for an expiry value ('' when empty/invalid).
export function formatExpiryText(value) {
  return parseExpiryText(value) || '';
}

// Value form for <input type="date"> (YYYY-MM-DD, '' when empty/invalid).
// Stored expiry stays YYYY/MM/DD; parseExpiryText accepts both on read.
export function toDateInputValue(value) {
  const parsed = parseExpiryText(value);
  return parsed ? parsed.replace(/\//g, '-') : '';
}

export function normalizeDateInput(value) {
  if (!value) return '';
  return value.replace(/[.\-]/g, '/');
}

export function checkIsExpiringSoon(expiryStr, thresholdDays = 7) {
  if (!expiryStr) return false;
  const normalizedDate = normalizeDateInput(expiryStr);
  const expiryDate = new Date(normalizedDate);
  if (Number.isNaN(expiryDate.getTime())) return false;

  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const diffTime = expiryDate.getTime() - today.getTime();
  const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24));
  return diffDays <= thresholdDays && diffDays >= -1;
}

export function formatDate(timestamp) {
  if (!timestamp) return '';
  const d = new Date(timestamp);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getFullYear()}/${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}`;
}

export function formatDateTime(timestamp) {
  if (!timestamp) return '';
  const d = new Date(timestamp);
  if (Number.isNaN(d.getTime())) return '';
  const date = formatDate(timestamp);
  const time = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  return `${date} ${time}`;
}

export function formatDateTimeWithSeconds(timestamp) {
  if (!timestamp) return '';
  const d = new Date(timestamp);
  if (Number.isNaN(d.getTime())) return '';
  const date = formatDate(timestamp);
  const time = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
  return `${date} ${time}`;
}

export function escapeHtml(text) {
  if (text == null) return '';
  return String(text)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function parseTags(tagInput) {
  if (!tagInput) return [];
  return [...new Set(
    tagInput
      .split(/[#,，\s]+/)
      .map((t) => t.trim())
      .filter(Boolean)
  )];
}

export function tagsToText(tags) {
  return (tags || []).join(', ');
}

// 關鍵字標籤規則：{ tag: 固定標籤, keywords: [關鍵字, ...] }。
// keywords 可為陣列或逗號分隔字串；正規化時去空白、去重、丟掉空標籤。
export function normalizeTagKeywordRules(rules) {
  if (!Array.isArray(rules)) return [];
  const seen = new Set();
  const normalized = [];
  rules.forEach((rule) => {
    const tag = String(rule?.tag || '').trim();
    if (!tag) return;
    const rawKeywords = Array.isArray(rule?.keywords)
      ? rule.keywords
      : String(rule?.keywords || '').split(/[,，、\n]+/);
    const keywords = [...new Set(
      rawKeywords.map((kw) => String(kw || '').trim()).filter(Boolean),
    )];
    const key = tag.toLocaleLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    normalized.push({ tag, keywords });
  });
  return normalized;
}

// 依票券名稱比對關鍵字規則，回傳命中的固定標籤（不重複、照規則順序）。
// 不分大小寫，名稱包含任一關鍵字即命中；固定標籤本身也算關鍵字。
export function matchTagKeywordRules(productName, rules) {
  const name = String(productName || '').trim().toLocaleLowerCase();
  if (!name) return [];
  const matched = [];
  normalizeTagKeywordRules(rules).forEach((rule) => {
    const candidates = [rule.tag, ...rule.keywords];
    const hit = candidates.some((kw) => kw && name.includes(kw.toLocaleLowerCase()));
    if (hit) matched.push(rule.tag);
  });
  return matched;
}

export function isValidUrl(url) {
  if (!url) return true;
  try {
    const parsed = new URL(url);
    return ['http:', 'https:'].includes(parsed.protocol);
  } catch {
    return false;
  }
}

export function validateImportData(data) {
  if (!data || typeof data !== 'object') {
    return { success: false, error: '資料格式非物件' };
  }

  const normalized = Array.isArray(data) ? { tasks: data } : { ...data };

  if (!Array.isArray(normalized.tasks) && Array.isArray(normalized[DB_KEYS.TASKS])) {
    normalized.tasks = normalized[DB_KEYS.TASKS];
  }
  if (!normalized.settings && normalized[DB_KEYS.SETTINGS] && typeof normalized[DB_KEYS.SETTINGS] === 'object') {
    normalized.settings = normalized[DB_KEYS.SETTINGS];
  }
  if (!Array.isArray(normalized.templates) && Array.isArray(normalized[DB_KEYS.TEMPLATES])) {
    normalized.templates = normalized[DB_KEYS.TEMPLATES];
  }
  if (!Array.isArray(normalized.bgHistory) && Array.isArray(normalized[DB_KEYS.BG_HISTORY])) {
    normalized.bgHistory = normalized[DB_KEYS.BG_HISTORY];
  }
  if (!normalized.expiryNotified && normalized[DB_KEYS.EXPIRY_NOTIFIED] && typeof normalized[DB_KEYS.EXPIRY_NOTIFIED] === 'object') {
    normalized.expiryNotified = normalized[DB_KEYS.EXPIRY_NOTIFIED];
  }

  if (!Array.isArray(normalized.tasks)) {
    return { success: false, error: '找不到可匯入的票券陣列 (tasks)' };
  }
  if (normalized.tasks.some((item) => item && typeof item === 'object' && ('ticketNumber' in item || 'expiryDate' in item || 'buyer' in item))) {
    return { success: false, error: '這是批量新增格式，請使用資料頁的「批量新增票券」；此處只接受完整備份 JSON。' };
  }
  if (normalized.tasks.some((item) => !item || typeof item !== 'object')) {
    return { success: false, error: 'tasks 內容必須是物件陣列' };
  }
  if (normalized.settings != null && typeof normalized.settings !== 'object') {
    return { success: false, error: 'settings 格式錯誤' };
  }
  if (normalized.templates != null && !Array.isArray(normalized.templates)) {
    return { success: false, error: 'templates 格式錯誤' };
  }
  if (normalized.bgHistory != null && !Array.isArray(normalized.bgHistory)) {
    return { success: false, error: 'bgHistory 格式錯誤' };
  }
  if (normalized.expiryNotified != null && typeof normalized.expiryNotified !== 'object') {
    return { success: false, error: 'expiryNotified 格式錯誤' };
  }

  return { success: true, data: normalized };
}

export function normalizeTicket(ticket) {
  const now = Date.now();
  const normalized = {
    id: ticket.id || generateId(),
    productName: ticket.productName || '',
    serial: ticket.serial || '',
    expiry: ticket.expiry || '',
    image: ticket.image || '',
    originalImage: ticket.originalImage || '',
    images: Array.isArray(ticket.images) ? ticket.images : [],
    batchProductImage: ticket.batchProductImage || '',
    batchImageVersion: Number(ticket.batchImageVersion) || 0,
    tags: Array.isArray(ticket.tags) ? ticket.tags.filter(Boolean) : [],
    note: ticket.note || '',
    barcodeFormat: ticket.barcodeFormat || '',
    completed: !!ticket.completed,
    completedAt: ticket.completedAt || undefined,
    isDeleted: !!ticket.isDeleted,
    deletedAt: ticket.deletedAt || undefined,
    createdAt: ticket.createdAt || now,
    redeemUrl: ticket.redeemUrl || '',
    // 最愛（pin）只適用於未使用票券：已使用或回收桶中的票券一律清除最愛，
    // 這裡是資料正規化的中央規則，讀取／儲存／匯入都會經過，舊資料也會自動清理。
    pinned: !!ticket.pinned && !ticket.completed && !ticket.isDeleted,
  };
  if (normalized.completed && !normalized.completedAt) {
    normalized.completedAt = now;
  }
  if (normalized.isDeleted && !normalized.deletedAt) {
    normalized.deletedAt = now;
  }
  return normalized;
}

export async function compressImage(fileOrUrl, type = 'thumbnail') {
  return new Promise((resolve, reject) => {
    const img = new window.Image();
    img.crossOrigin = 'Anonymous';
    let objectUrl = null;

    img.onload = () => {
      if (img.width * img.height > 16000000) {
        if (objectUrl) URL.revokeObjectURL(objectUrl);
        reject(new Error('Image resolution too high'));
        return;
      }

      const canvas = document.createElement('canvas');
      let width = img.width;
      let height = img.height;

      if (type === 'thumbnail') {
        const max = 800;
        if (width > max || height > max) {
          const ratio = width / height;
          if (width > height) {
            width = max;
            height = max / ratio;
          } else {
            height = max;
            width = max * ratio;
          }
        }
      }

      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0, width, height);

      if (objectUrl) URL.revokeObjectURL(objectUrl);
      const quality = type === 'original' ? 0.92 : 0.7;
      resolve(canvas.toDataURL('image/webp', quality));
    };

    img.onerror = (err) => {
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      reject(err);
    };

    if (typeof fileOrUrl === 'string') {
      img.src = fileOrUrl;
    } else {
      objectUrl = URL.createObjectURL(fileOrUrl);
      img.src = objectUrl;
    }
  });
}

let lastToastTimer = null;
export const TITLE_AUTO_TEMPLATE_KEYWORD = '85度C';

// Title rule (neo, 2026-10-29): when a ticket title contains the keyword,
// the default template is auto-applied. Falls back to a template whose
// label/product name contains the keyword when no default is set.
export function findTitleAutoTemplate(templates, defaultTemplateId, keyword = TITLE_AUTO_TEMPLATE_KEYWORD) {
  const list = Array.isArray(templates) ? templates : [];
  if (defaultTemplateId) {
    const byDefault = list.find((t) => t.id === defaultTemplateId);
    if (byDefault) return byDefault;
  }
  return list.find((t) => `${t.label || ''} ${t.productName || ''}`.includes(keyword)) || null;
}

// One-time style backfill for the title rule: tickets whose name contains
// the keyword should redeem with the original ticket image (format 1),
// not the generated barcode card. If the resolved template has no
// originalImage yet, adopt one from an existing ticket that has it
// (e.g. a JSON-imported ticket), then fill every matching ticket that
// lacks an originalImage (and a thumbnail when the template has one).
// Mutates the passed arrays; returns what changed.
// True when a ticket's original image is the shared template screenshot
// itself (borrowed via template application / backfill), meaning the
// serial, QR code and expiry printed inside the picture belong to the
// template's source voucher, not to this ticket.
// Decide whether saving a ticket should (re)generate its ticket image
// from its own serial/expiry. Modes:
// - 'borrowed': the original image is a template screenshot; re-render
//   so the picture carries this ticket's data, not the template's.
// - 'keyword': no original image at all, but the product name hits the
//   title-template keyword (85度C); generate the template-layout image
//   from the typed name/serial/expiry.
// Batch-tagged tickets have their own regeneration path (image field),
// and tickets without a serial cannot be rendered.
// The base voucher layout's 商品描述 row is baked into the template
// screenshot (it says 35元飲品任選一). Derive the description that
// matches this ticket's own product name so generated images do not
// contradict the title (e.g. a 50元 ticket showing a 35元 description).
export function deriveTicketDescription(productName = '') {
  const text = String(productName || '');
  const direct = text.match(/(\d+)\s*元\s*[^，。]*?任選一/);
  if (direct) return direct[0].replace(/\s+/g, '');
  const amount = text.match(/(\d+)\s*元/);
  if (amount && text.includes('飲品')) return `${amount[1]}元飲品任選一`;
  return '';
}

export function ticketImageGenerationMode({ borrowed = false, hasOriginalImage = false, serial = '', productName = '', isBatchEditing = false } = {}) {
  if (isBatchEditing || !serial) return null;
  if (borrowed) return 'borrowed';
  if (!hasOriginalImage && String(productName || '').includes(TITLE_AUTO_TEMPLATE_KEYWORD)) return 'keyword';
  return null;
}

export function ticketUsesTemplateImage(ticket, templateImage) {
  if (!ticket || !templateImage) return false;
  if (ticket.isDeleted || !ticket.serial) return false;
  if ((ticket.tags || []).includes('批量生成')) return false;
  return ticket.originalImage === templateImage;
}

export function backfillTitleTemplateImages(tasks, templates, defaultTemplateId, keyword = TITLE_AUTO_TEMPLATE_KEYWORD) {
  const list = Array.isArray(tasks) ? tasks : [];
  const template = findTitleAutoTemplate(templates, defaultTemplateId, keyword);
  let templateChanged = false;
  let tasksChanged = 0;
  if (!template) return { templateChanged, tasksChanged };

  if (!template.originalImage) {
    const source = list.find((t) => (t.productName || '').includes(keyword) && t.originalImage);
    if (source) {
      template.originalImage = source.originalImage;
      if (!template.image && source.image) template.image = source.image;
      templateChanged = true;
    }
  }

  if (template.originalImage) {
    for (const t of list) {
      if (!(t.productName || '').includes(keyword)) continue;
      let changed = false;
      if (!t.originalImage) { t.originalImage = template.originalImage; changed = true; }
      if (!t.image && template.image) { t.image = template.image; changed = true; }
      if (changed) tasksChanged += 1;
    }
  }
  return { templateChanged, tasksChanged };
}

export function showToast(message, variant = 'info', durationMs = 2200) {
  const toast = document.getElementById('toast');
  const textNode = document.getElementById('toast-message');
  if (!toast || !textNode) return;

  textNode.textContent = message;
  toast.classList.remove('toast-hide', 'opacity-0', 'bg-red-600', 'bg-emerald-700', 'bg-wabi-primary');
  if (variant === 'error') {
    toast.classList.add('bg-red-600');
  } else if (variant === 'success') {
    toast.classList.add('bg-emerald-700');
  } else {
    toast.classList.add('bg-wabi-primary');
  }
  toast.classList.add('toast-show');

  if (lastToastTimer) clearTimeout(lastToastTimer);
  const showDuration = Number.isFinite(Number(durationMs)) ? Math.max(300, Number(durationMs)) : 2200;
  lastToastTimer = setTimeout(() => {
    toast.classList.remove('toast-show');
    toast.classList.add('toast-hide');
    setTimeout(() => toast.classList.add('opacity-0'), 280);
  }, showDuration);
}

let lastTelegramMessageTime = 0;
const TELEGRAM_MIN_INTERVAL_MS = 1000;

export async function sendTelegramMessage(token, chatId, text) {
  if (!token || !chatId) return { success: false, error: 'Missing token or chat_id' };

  const now = Date.now();
  if (now - lastTelegramMessageTime < TELEGRAM_MIN_INTERVAL_MS) {
    return { success: false, error: 'Rate limited - please wait' };
  }
  lastTelegramMessageTime = now;

  try {
    const url = `https://api.telegram.org/bot${token}/sendMessage?chat_id=${encodeURIComponent(chatId)}&text=${encodeURIComponent(text)}&parse_mode=Markdown`;
    const response = await fetch(url);
    const data = await response.json();
    if (data.ok) return { success: true };
    return { success: false, error: data.description || 'Telegram API error' };
  } catch (error) {
    return { success: false, error: error.message };
  }
}

export function downloadJson(filename, data) {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  URL.revokeObjectURL(a.href);
}

export function todayISO() {
  return new Date().toISOString().slice(0, 10);
}

function getOrCreateClientInstallId() {
  try {
    const storageKey = 'wallet_client_install_id_v1';
    const existing = window.localStorage?.getItem(storageKey);
    if (existing) return existing;
    const nextId = `client-${Math.random().toString(36).slice(2, 8)}`;
    window.localStorage?.setItem(storageKey, nextId);
    return nextId;
  } catch (_error) {
    return `client-${Math.random().toString(36).slice(2, 8)}`;
  }
}

export function getClientSourceLabel() {
  if (typeof window === 'undefined') return 'unknown-source';

  const ua = navigator.userAgent || '';
  const platform = /iPhone|iPad|iPod/i.test(ua)
    ? 'iPhone'
    : /Android/i.test(ua)
      ? 'Android'
      : /Macintosh|Mac OS X/i.test(ua)
        ? 'Mac'
        : /Windows/i.test(ua)
          ? 'Windows'
          : 'Browser';
  const browser = /CriOS|Chrome/i.test(ua)
    ? 'Chrome'
    : /FxiOS|Firefox/i.test(ua)
      ? 'Firefox'
      : /Safari/i.test(ua) && !/Chrome|CriOS|Chromium/i.test(ua)
        ? 'Safari'
        : 'Web';
  const displayMode = window.matchMedia?.('(display-mode: standalone)')?.matches ? 'App' : 'Web';
  const installId = getOrCreateClientInstallId();
  return `${platform}/${browser}/${displayMode}/${installId}`;
}

export async function forceRefreshToLatest() {
  if (typeof window === 'undefined') return;

  if (!navigator.onLine) {
    throw new Error('目前離線，請連上網路後再試一次。');
  }

  if ('serviceWorker' in navigator) {
    const registrations = await navigator.serviceWorker.getRegistrations();
    await Promise.all(
      registrations.map(async (registration) => {
        try {
          await registration.update();
        } catch (_error) {
          return;
        }
      })
    );
    await Promise.all(
      registrations.map(async (registration) => {
        try {
          await registration.unregister();
        } catch (_error) {
          return;
        }
      })
    );
  }

  if ('caches' in window) {
    const cacheKeys = await caches.keys();
    await Promise.all(cacheKeys.map((cacheKey) => caches.delete(cacheKey)));
  }

  const nextUrl = new URL(window.location.href);
  nextUrl.searchParams.set('refresh', Date.now().toString());
  window.location.replace(nextUrl.toString());
}
