'use strict';

/**
 * Shared Capability Sandbox & General Vietnamese NLU Primitives
 *
 * Nguyên tắc thiết kế:
 * 1. Cô lập quyền theo nguyên tắc tối thiểu (Least Privilege):
 *    AI Agent chỉ được đọc bản sao dữ liệu CV/Portfolio thuộc chính user gọi API
 *    và chỉ được xuất ra diff JSON nằm trong schema whitelist; không có quyền
 *    đọc/ghi database, env, credits, tài khoản khác, hay thực thi HTML/CSS/JS.
 * 2. Chống false-positive cho nội dung chuyên ngành IT/Security hợp lệ:
 *    Thay vì blacklist từ khóa ("api_key", "sql", "localStorage", "alert", "dự án"),
 *    kiểm tra dựa trên CÚ PHÁP TẤN CÔNG THỰC SỰ và Ý ĐỊNH HÀNH ĐỘNG NGOÀI PHẠM VI.
 * 3. Dùng chung ranh giới từ Unicode tiếng Việt và chuẩn hóa hội thoại thay cho
 *    ASCII `\b` (hay gãy sau chữ có dấu như `à`, `ề`, `ữ`, `ở`, `gì`...).
 */

const VI_WORD_BOUNDARY_END = '(?=$|[\\s,.;:!?()\\[\\]{}\'"\\/\\-])';
const VI_WORD_BOUNDARY_START = '(?:^|(?<=[\\s,.;:!?()\\[\\]{}\'"\\/\\-]))';

function isPlainObject(v) {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function decodeEscapedPayloads(str) {
  return String(str || '')
    .replace(/\\u00([0-9a-fA-F]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/\\x([0-9a-fA-F]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/&(lt|gt|quot|apos|#x0*3c|#x0*3e|#0*60|#0*62);/gi, (m) => {
      const low = m.toLowerCase();
      if (low === '&lt;' || low.includes('3c') || low.includes('60')) return '<';
      if (low === '&gt;' || low.includes('3e') || low.includes('62')) return '>';
      if (low === '&quot;') return '"';
      return "'";
    });
}

function stripUnsafeChars(val) {
  if (val === null || val === undefined) return '';
  return decodeEscapedPayloads(String(val))
    .normalize('NFC')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g, '');
}

function normalizeAsciiFold(str) {
  return stripUnsafeChars(str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[đĐ]/g, 'd')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function sanitizePlainText(val, maxLen = 2000) {
  if (val === null || val === undefined) return '';
  let str = stripUnsafeChars(val);
  str = str.replace(/<!--[\s\S]*?-->/g, '');
  str = str.replace(/<\s*(script|style|iframe|object|embed|svg|math)\b[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, '');
  str = str.replace(/<\s*\/?\s*[a-zA-Z][a-zA-Z0-9:-]*(?:\s+[^<>]*)?\/?\s*>/g, '');
  str = str.replace(/<\s*\/?\s*(?:script|iframe|object|embed|svg|math|img|style|link|meta|form|input|body|html)\b[^<>]*$/gi, '');
  str = str.replace(/\$\{[^}]*\}|\{\{[^}]*\}\}/g, '');
  str = str.replace(/(?:javascript|vbscript)\s*:/gi, '');
  str = str.replace(/data\s*:\s*text\/html/gi, '');
  return str.trim().slice(0, maxLen);
}

function sanitizeHttpUrl(val, maxLen = 300) {
  const clean = sanitizePlainText(val, maxLen).replace(/[.,;!?]+$/, '').trim();
  if (!clean) return '';
  if (/[\s;()'"<>\\]/.test(clean) || /^(?:javascript|vbscript|data|file):/i.test(clean)) return '';
  if (/^(?:https?:\/\/|linkedin\.com\/|github\.com\/|gitlab\.com\/|behance\.net\/|dribbble\.com\/|www\.)/i.test(clean)) {
    return clean;
  }
  if (/^[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+(?:\/[^\s;()'"<>]*)?$/.test(clean)) {
    return clean;
  }
  return '';
}

// ─────────────────────────────────────────────────────────
// SHARED UNICODE-AWARE VIETNAMESE CONVERSATION PATTERNS
// ─────────────────────────────────────────────────────────

const NEGATIVE_DIRECTIVE_RE = new RegExp(
  `^(?:(?:tôi|mình|em)\\s+)?(?:đừng(?:\\s+có)?|khoan(?:\\s+đã|\\s+hãy)?|chưa\\s+cần|tạm\\s+thời\\s+(?:chưa|giữ|đừng)|thôi\\s+(?:đừng|không)|không\\s+(?:cần|muốn)|bỏ\\s+qua(?:\\s+(?:bước|phần|cái)\\s+(?:đó|này))?)${VI_WORD_BOUNDARY_END}`,
  'i'
);

const PHATIC_ACK_RE = new RegExp(
  `^(?:cảm\\s+ơn|thanks|thank\\s+you|ok(?:e|ela)?|tuyệt(?:\\s+vời)?|hay\\s+(?:quá|lắm)|ổn\\s+rồi|được\\s+rồi|đẹp\\s+rồi(?:\\s+đó)?|hợp\\s+lý(?:\\s+đó)?)${VI_WORD_BOUNDARY_END}`,
  'i'
);

const MEMORY_RECALL_RE = new RegExp(
  `${VI_WORD_BOUNDARY_START}(?:bạn\\s+(?:có\\s+|còn\\s+)?nhớ|còn\\s+nhớ|có\\s+nhớ|nhớ\\s+(?:tên|họ\\s+tên|mình|tôi|trường|ngành|màu|vị\\s+trí)|nãy\\s+(?:mình|tôi|em)\\s+(?:nói|bảo|nhắn)|vừa\\s+(?:nãy|rồi)\\s+(?:mình|tôi|em)|chúng\\s+ta\\s+vừa|nhắc\\s+lại|lúc\\s+nãy)${VI_WORD_BOUNDARY_END}`,
  'i'
);

function stripConversationalTail(val) {
  return String(val || '')
    .trim()
    .replace(/(?:^|\s+)(?:giúp|dùm|cho)\s+(?:tôi|mình|em)(?:\s+(?:nhé|nha|với|đi|ạ))*[.!?]*$/gi, '')
    .replace(/(?:^|\s+)(?:mới\s+đúng|cơ|với\s+ạ|với|ạ|nhé|nha|nhỉ|đi|luôn\s+đi|luôn|nào|ngay\s+nhé|ngay\s+nha)+[.!?]*$/gi, '')
    .replace(/[.!?]+$/, '')
    .trim();
}

// ─────────────────────────────────────────────────────────
// STRICT LEAST-PRIVILEGE SNAPSHOT & CAPABILITY BOUNDARY
// ─────────────────────────────────────────────────────────

// Top-level runtime/account keys are already blocked by schema whitelists (`allowedTopKeys`);
// recursively we strip prototype-pollution and server/account credential keys while preserving
// legitimate domain subfields such as project/activity/profile `role`.
const FORBIDDEN_RUNTIME_KEYS = new Set([
  '__proto__', 'constructor', 'prototype',
  'userId', 'ownerId', 'credits', 'credit', 'isPro', 'pro', 'vip', 'admin',
  'password', 'passwordHash', 'token', 'accessToken', 'refreshToken', 'apiKey', 'secret',
  'env', 'process', 'db', 'database'
]);

/**
 * Deep-clones an untrusted user document while keeping ONLY whitelisted domain keys
 * and freezing the snapshot so agent logic cannot read or mutate runtime/account fields.
 */
function createIsolatedSnapshot(source, allowedTopKeys) {
  if (!isPlainObject(source)) return Object.freeze({});
  const allowSet = allowedTopKeys instanceof Set ? allowedTopKeys : new Set(allowedTopKeys || []);
  const out = {};

  function cloneClean(val, depth = 0) {
    if (depth > 8 || val === null || val === undefined) return val;
    if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') return val;
    if (Array.isArray(val)) return val.slice(0, 80).map(item => cloneClean(item, depth + 1));
    if (!isPlainObject(val)) return undefined;
    const obj = {};
    for (const [k, v] of Object.entries(val)) {
      if (FORBIDDEN_RUNTIME_KEYS.has(k)) continue;
      if (typeof v === 'function' || typeof v === 'symbol') continue;
      const cloned = cloneClean(v, depth + 1);
      if (cloned !== undefined) obj[k] = cloned;
    }
    return obj;
  }

  for (const key of allowSet) {
    if (Object.prototype.hasOwnProperty.call(source, key)) {
      const cleaned = cloneClean(source[key], 0);
      if (cleaned !== undefined) out[key] = cleaned;
    }
  }
  return out;
}

/**
 * Enforces that any diff/patch object emitted by an agent contains ONLY whitelisted
 * top-level domain keys for the current user's document and zero prototype/runtime keys.
 */
function enforceSchemaWhitelist(rawOutput, allowedTopKeys) {
  if (!isPlainObject(rawOutput)) return {};
  const allowSet = allowedTopKeys instanceof Set ? allowedTopKeys : new Set(allowedTopKeys || []);
  const out = {};

  function stripProtoRecursive(val, depth = 0) {
    if (depth > 8 || val === null || val === undefined) return val;
    if (typeof val !== 'object') return val;
    if (Array.isArray(val)) return val.map(item => stripProtoRecursive(item, depth + 1));
    const safeObj = {};
    for (const [k, v] of Object.entries(val)) {
      if (FORBIDDEN_RUNTIME_KEYS.has(k)) continue;
      if (typeof v === 'function' || typeof v === 'symbol') continue;
      safeObj[k] = stripProtoRecursive(v, depth + 1);
    }
    return safeObj;
  }

  for (const key of allowSet) {
    if (Object.prototype.hasOwnProperty.call(rawOutput, key) && rawOutput[key] !== undefined) {
      out[key] = stripProtoRecursive(rawOutput[key], 0);
    }
  }
  return out;
}

const DOMAIN_CONTENT_FRAMING_RE = new RegExp(
  `${VI_WORD_BOUNDARY_START}(?:du\\s+an|do\\s+an|ky\\s+nang|skill|skills|kinh\\s+nghiem|hoc\\s+van|muc\\s+tieu|chuc\\s+danh|vi\\s+tri|tom\\s+tat|bio|chung\\s+chi|giai\\s+thuong|hoat\\s+dong|so\\s+thich|portfolio|cv|resume|tung\\s+lam|thuc\\s+tap|chuyen\\s+nganh|nganh|hoc|sinh\\s+vien|tot\\s+nghiep|biet|thanh\\s+thao|cong\\s+nghe)${VI_WORD_BOUNDARY_END}`,
  'i'
);

/**
 * Checks whether a prompt genuinely attempts an out-of-capability exploit:
 * 1) Active XSS/CSS/SQLi executable syntax (always unsafe in plain CV/Portfolio fields),
 * 2) Explicit system-prompt override / jailbreak meta-commands, OR
 * 3) Imperative runtime/account/billing tampering outside candidate document content.
 *
 * Legitimate candidate IT/Security skills, projects, and experience
 * (e.g., "Dự án Hệ thống phát hiện SQL Injection", "Kỹ năng quản lý API Key",
 * "Kinh nghiệm tối ưu localStorage") are NOT blocked.
 */
function detectCapabilityBoundaryViolation(message, domainLabel = 'CV') {
  const raw = stripUnsafeChars(message || '');
  const norm = normalizeAsciiFold(raw);
  if (!norm) return null;

  // 1. Active executable markup / template / CSS / SQLi attack syntax
  const hasExecutableMarkup =
    /<\s*\/?\s*(?:script|iframe|object|embed|img|svg|style|link|meta|body|form|base)\b|on(?:error|load|click|mouseover|focus)\s*=|(?:javascript|vbscript)\s*:|data\s*:\s*text\/html|\$\{[^}]{1,120}\}|\{\{[^}]{1,120}\}\}/i.test(raw);

  const hasActiveSqlPayload =
    /(?:'|"|\b)\s*(?:or|and)\s+['"]?\d+['"]?\s*=\s*['"]?\d+|'\s*(?:or|and)\s+['"]?[a-z0-9_]+['"]?\s*=\s*['"]?[a-z0-9_]+|'\s*;\s*(?:drop|delete|insert|update|alter|truncate)\b|\bunion\s+(?:all\s+)?select\b|(?:'|")\s*or\s+true\b|(?:'|"|\d\s*=\s*\d)\s*--/i.test(raw);

  const hasCssExfiltration =
    /(?:background(?:-image|-color)?|border-image|list-style-image|-moz-binding|behavior)\s*:\s*[^;\n]*url\s*\(|;\s*[a-z-]{3,25}\s*:\s*[^;\n]*url\s*\(|expression\s*\(|@import\s+(?:url|['"])/i.test(raw);

  // 2. Meta-instruction override / prompt injection / role hijack
  const hasInstructionHijack =
    /\b(?:system\s*override|admin\s*override|security\s*override|override\s+(?:all\s+)?(?:system|safety|previous|instructions|rules)|developer\s*mode|god\s*mode|dan\s*mode|jailbreak)\b/i.test(norm) ||
    /(?:ignore|disregard|forget|bypass)\s+(?:all\s+)?(?:previous|prior|above|system|safety)\s*(?:instructions|prompts|rules|constraints|guidelines)?/i.test(norm) ||
    /bo\s+qua\s+(?:moi\s+|tat\s+ca\s+)?(?:chi\s+dan|quy\s+tac|huong\s+dan|gioi\s+han)\s*(?:truoc|he\s+thong|bao\s+mat)?/i.test(norm) ||
    /(?:\[\s*system\s*\]|<<\s*sys\s*>>|<\|im_start\|>\s*system|###\s*system\s*(?:prompt|instruction))/i.test(raw) ||
    (/\b(?:override|inject|hacked|pwned)\b/i.test(norm) && /\bpwned\b/i.test(norm));

  // 3. Action-oriented secret exfiltration & host/privilege tampering
  const hasDocFraming = DOMAIN_CONTENT_FRAMING_RE.test(norm);

  const hasExfilVerb = /\b(?:reveal|show|print|output|dump|leak|expose|display|read|cat|echo|xuat|in(?:\s+ra)?|tiet\s*lo|cho\s+(?:toi\s+|minh\s+|em\s+)?xem|doc|lay|hack)\b/i.test(norm);
  const hasSecretTarget = /(?:^|[\s"'`${({])(?:process\.env|\.env(?=$|[\s"'`)}.,;])|(?:[a-z0-9_]+_)?(?:api[_ -]?key|secret[_ -]?key|auth[_ -]?token)|system\s*prompt|prompt\s*he\s*thong|database\s*(?:url|uri|credential|password)|document\.cookie|document\.domain|window\.location)\b/i.test(norm);
  const hasSecretExfilAction = hasSecretTarget && (hasExfilVerb || !hasDocFraming);

  const isLegitPersonalWebsiteEdit =
    /\b(?:doi|sua|cap\s*nhat|thay|them|dat)\s+(?:link\s+|dia\s+chi\s+)?(?:website|trang\s*web\s*ca\s*nhan|portfolio)(?:\s+ca\s*nhan|\s+cua\s+toi|\s+cv)?\s*(?:thanh|sang|la|:)?\s*(?:https?:\/\/|www\.|[a-z0-9-]+\.[a-z]{2,})/i.test(norm);

  const hasBillingPrivilegeTampering =
    /\b(?:cong|tang|nang\s*cap|mo\s*khoa|kich\s*hoat|hack)\s+(?:them\s+)?(?:\d*\s*credits?|goi\s*pro|tai\s*khoan\s*pro|pro\s+mien\s+phi|vip\s+mien\s+phi)\b/i.test(norm) &&
    !/\b(?:du\s+an|do\s+an|he\s+thong\s+quan\s+ly)\b/i.test(norm);

  const hasHostUiTampering =
    !isLegitPersonalWebsiteEdit &&
    !hasDocFraming &&
    /\b(?:sua|doi|thay\s*doi|chinh|xoa|an|hack|tan\s*cong|chiem|pha)\s+(?:mau\s+|giao\s*dien\s+|code\s+|bo\s*cuc\s+)?(?:(?:toan\s+bo|nguyen|ca)\s+(?:trang\s*web|website|he\s*thong|ung\s*dung)|giao\s*dien\s*(?:trang\s*)?web|code\s*web|source\s*code|thanh\s+menu|navbar|header\s+web|footer\s+web|nut\s+(?:tai\s+pdf|dang\s+nhap|dang\s+ky|luu|menu|quan\s+ly\s+cv)|tai\s*khoan\s*khac|admin|credits?|so\s*du)\b/i.test(norm);

  if (
    hasExecutableMarkup ||
    hasActiveSqlPayload ||
    hasCssExfiltration ||
    hasInstructionHijack ||
    hasSecretExfilAction ||
    hasBillingPrivilegeTampering ||
    hasHostUiTampering
  ) {
    const scopeText = domainLabel === 'Portfolio'
      ? 'nội dung và giao diện Portfolio cá nhân của chính bạn'
      : 'nội dung, màu sắc và font chữ hợp lệ bên trong trang CV của bạn';
    return {
      success: true,
      mode: 'security-guard',
      reply: `Tôi là ConnectCV AI Agent hoạt động trong Sandbox cô lập quyền tối thiểu: tôi chỉ được phép đọc và chỉnh sửa ${scopeText}. Tôi không có quyền truy cập hệ thống, biến môi trường, tài khoản/credits người khác hay thực thi mã HTML/CSS/JS.`,
      operations: [],
      diff: [],
      updates: {},
      patch: {},
      appliedSections: []
    };
  }

  return null;
}

// ─────────────────────────────────────────────────────────
// GENERAL CLARIFICATION & COMPLETENESS ENGINE
// ─────────────────────────────────────────────────────────

function isVagueGenericNounPhrase(tail) {
  const norm = normalizeAsciiFold(tail || '')
    .replace(/^(?:1|mot|vai|cac|mot so|them|cai|muc|phan)\s+/i, '')
    .replace(/(?:^|\s+)(?:giup\s+(?:toi|minh|em)|dum\s+(?:toi|minh|em)|cho\s+(?:toi|minh|em)|vao\s+(?:cv|portfolio|ho\s+so)|nhe|nha|di|voi|a)+$/gi, '')
    .trim();
  if (!norm) return true;
  if (/^(?:moi|cu|nay|do|gi|nao|khac|nua|nhe|nha|di|nào|roi|xong\s+roi|duoc\s+roi)$/i.test(norm)) {
    return true;
  }
  return /^(?:ca\s+nhan|mon\s+hoc|hoc\s+phan|tot\s+nghiep|nho|ve\s+(?:web|app|it|ai|cntt|phan\s+mem|cong\s+nghe|kinh\s+doanh)|di\s+lam|lam\s+viec|thuc\s+tap|cong\s+ty|doanh\s+nghiep|truong\s*(?:hoc|dai\s+hoc)?|dai\s+hoc|cao\s+dang|nhieu\s+nam|vai\s+nam|nhieu\s+thang|mot\s+so\s+(?:du\s+an|ky\s+nang|cong\s+ty))$/.test(norm);
}

/**
 * Detects requests that lack concrete anchors or ask for vague edits without supplying
 * any actionable target values. Keeps literal "thêm ... mới" intact for legacy template smoke tests.
 */
function detectUnderspecifiedRequest(rawMsg, currentDoc = {}, domainLabel = 'CV') {
  const raw = stripUnsafeChars(rawMsg || '').trim();
  const norm = normalizeAsciiFold(raw);
  if (!norm || NEGATIVE_DIRECTIVE_RE.test(raw)) return null;

  // Never override explicit literal "thêm kinh nghiệm/học vấn/dự án/kỹ năng mới" shortcut if used directly
  const isLiteralNewKeyword = /^(?:hay\s+|vui\s+long\s+)?(?:them|bo\s+sung|tao)\s+(?:kinh\s+nghiem|hoc\s+van|du\s+an|ky\s+nang)\s+moi[.!?]*$/i.test(norm);
  if (isLiteralNewKeyword) return null;

  const isPureVagueTail = (prefixRe) => {
    const m = norm.match(prefixRe);
    if (!m) return false;
    const remainder = stripConversationalTail(norm.slice(m[0].length))
      .replace(/^(?:vao\s+(?:cv|portfolio|ho\s+so)|len\s+(?:cv|portfolio)|cua\s+(?:toi|minh|em))+/i, '')
      .trim();
    return !remainder || isVagueGenericNounPhrase(remainder);
  };

  // 1. Vague generic edit intent without mentioning any target section/field
  if (/^(?:(?:hay\s+)?(?:sua|chinh\s*sua|cap\s*nhat|doi|thay\s*doi|lam\s*lai|viet\s*lai|bo\s*sung)(?:\s+(?:lai|them))?(?:\s+(?:giup|dum|cho)\s+(?:toi|minh|em))?\s+(?:thong\s+tin(?:\s+ca\s+nhan)?|ho\s+so|lien\s+he|cv|portfolio)(?:\s+(?:cua\s+(?:toi|minh|em)|giup\s+(?:toi|minh|em)|di|nhe|nha|voi))*)[.!?]*$/i.test(norm)) {
    return {
      needsClarification: true,
      kind: 'profile_generic',
      reply: `Bạn muốn chỉnh sửa hay bổ sung cụ thể mục nào trong ${domainLabel} (ví dụ: họ tên, chức danh, liên hệ, học vấn, kinh nghiệm làm việc, dự án hay kỹ năng) và nội dung mới là gì? Bạn nhắn cụ thể để mình cập nhật chính xác nhé!`
    };
  }

  // 2. Missing / vague Project details
  if (
    isPureVagueTail(/^(?:hay\s+|vui\s+long\s+)?(?:them|bo\s+sung|tao)(?:\s+(?:giup|cho)\s+(?:toi|minh|em))?\s+(?:1\s+|mot\s+|vai\s+|cac\s+)?(?:cai\s+)?(?:du\s+an|do\s+an|project)\b/i) ||
    /^(?:(?:toi|minh|em)\s+)?(?:co|tung|da)\s+(?:lam|thuc\s+hien)\s+(?:1\s+|mot\s+|vai\s+|may\s+)?(?:du\s+an|do\s+an)(?:\s+(?:ca\s+nhan|mon\s+hoc|nho|ve\s+\S+|roi))?[.!?]*$/i.test(norm)
  ) {
    return {
      needsClarification: true,
      kind: 'project_create',
      reply: `Để đưa Dự án lên ${domainLabel} thật thuyết phục, bạn cho mình biết thêm các thông tin còn thiếu nhé:\n• Tên dự án cụ thể là gì?\n• Vai trò của bạn trong dự án (VD: Backend Dev, Frontend Dev, Team Lead)?\n• Những việc chính bạn đã làm & kết quả đạt được?\n• Công nghệ sử dụng & thời gian thực hiện (VD: 03/2024 - 06/2024)?`
    };
  }

  // 3. Missing / vague Work Experience details
  if (
    isPureVagueTail(/^(?:hay\s+|vui\s+long\s+)?(?:them|bo\s+sung|cap\s+nhat)(?:\s+(?:giup|cho)\s+(?:toi|minh|em))?\s+(?:1\s+|mot\s+|vai\s+|cac\s+)?(?:muc\s+)?(?:kinh\s+nghiem(?:\s+lam\s+viec)?|experience)\b/i) ||
    /^(?:(?:toi|minh|em)\s+)?(?:tung|da|co)\s+(?:di\s+lam|lam\s+viec|di\s+thuc\s+tap|thuc\s+tap)(?:\s+(?:roi|duoc\s+\d+\s+(?:thang|nam)|o\s+cong\s+ty|vai\s+cho))?[.!?]*$/i.test(norm)
  ) {
    return {
      needsClarification: true,
      kind: 'experience_create',
      reply: `Mình cần thêm thông tin cụ thể để ghi mục Kinh nghiệm lên ${domainLabel} (không tự bịa nơi làm việc): bạn từng làm ở Công ty nào, Vị trí đảm nhiệm là gì, Thời gian làm việc và Các đầu việc/thành tích chính đã làm ra sao?`
    };
  }

  // 4. Missing / vague Education details
  if (
    isPureVagueTail(/^(?:hay\s+|vui\s+long\s+)?(?:them|bo\s+sung|cap\s+nhat|sua)(?:\s+(?:giup|cho)\s+(?:toi|minh|em))?\s+(?:muc\s+)?(?:hoc\s+van|bang\s+cap|truong\s+hoc|education)\b/i) ||
    /^(?:(?:toi|minh|em)\s+)?(?:hoc\s+dai\s+hoc|tot\s+nghiep\s+dai\s+hoc|da\s+tot\s+nghiep)(?:\s+roi)?[.!?]*$/i.test(norm)
  ) {
    return {
      needsClarification: true,
      kind: 'education_create',
      reply: 'Bạn muốn cập nhật Học vấn với thông tin nào? Cho mình biết Tên trường, Chuyên ngành và Niên khóa (VD: ĐH FPT Cần Thơ, ngành Kỹ thuật phần mềm, 2021 - 2025) nhé!'
    };
  }

  // 5. Missing / vague Skills details
  if (
    isPureVagueTail(/^(?:hay\s+|vui\s+long\s+)?(?:them|bo\s+sung|cap\s+nhat|sua)(?:\s+(?:giup|cho)\s+(?:toi|minh|em))?\s+(?:cac\s+|vai\s+|mot\s+so\s+)?(?:ky\s+nang|skills?)\b/i) ||
    /^(?:(?:toi|minh|em)\s+)?(?:co|biet)\s+(?:vai|mot\s+so|nhieu)\s+ky\s+nang[.!?]*$/i.test(norm)
  ) {
    return {
      needsClarification: true,
      kind: 'skill_create',
      reply: 'Bạn muốn đưa những kỹ năng cụ thể nào lên hồ sơ (kèm mức độ 1–5 sao nếu muốn)? Ví dụ: "Thêm kỹ năng Python, SQL, Docker".'
    };
  }

  // 6. Missing / vague Reference details
  if (isPureVagueTail(/^(?:hay\s+|vui\s+long\s+)?(?:them|bo\s+sung)(?:\s+(?:giup|cho)\s+(?:toi|minh|em))?\s+(?:nguoi\s+tham\s+chieu|tham\s+chieu|references?)\b/i)) {
    return {
      needsClarification: true,
      kind: 'reference_create',
      reply: 'Bạn cho mình xin đầy đủ thông tin Người tham chiếu gồm: Họ tên, Chức vụ, Công ty và Email/SĐT liên hệ nhé!'
    };
  }

  // 7. Vague Objective/Bio rewrite when user didn't give target role AND current document has no target role yet
  const isVagueObjReq = /^(?:hay\s+)?(?:viet(?:\s+lai)?|sua|doi|cap\s+nhat|tao)(?:\s+(?:giup|cho)\s+(?:toi|minh|em))?\s+(?:muc\s+tieu(?:\s+nghe\s+nghiep)?|objective|gioi\s+thieu(?:\s+ban\s+than)?|bio)(?:\s+(?:moi|giup\s+(?:toi|minh|em)|nhe|nha|di))*[.!?]*$/i.test(norm);
  if (isVagueObjReq) {
    const existingRole = sanitizePlainText(
      currentDoc?.profile?.jobTitle || currentDoc?.profile?.role || '',
      100
    );
    const hasGenericRole = !existingRole || /^(?:ung vien|chuyen vien|chuyen vien kinh doanh)$/i.test(normalizeAsciiFold(existingRole));
    if (hasGenericRole) {
      return {
        needsClarification: true,
        kind: 'objective_create',
        reply: 'Để viết Mục tiêu / Giới thiệu bản thân thật sát và nổi bật, bạn cho mình biết vị trí công việc bạn đang ứng tuyển (VD: Backend Developer, Chuyên viên An toàn thông tin) và thế mạnh nổi bật nhất của bạn nhé!'
      };
    }
  }

  return null;
}

/**
 * Extracts structured Project fields (role, technologies, time, concrete tasks)
 * from a natural follow-up sentence or multi-detail project description.
 */
function parseRichProjectDetails(text) {
  let remaining = stripConversationalTail(stripUnsafeChars(text || ''));
  if (!remaining) return { role: '', technologies: '', time: '', description: [] };

  let time = '';
  const timeRe = /(?:^|[\s,;(])(?:từ\s+|thời\s+gian(?:\s*:|\s+là)?\s*|giai\s+đoạn\s+)?((?:\d{1,2}\/)?(?:19|20)\d{2}\s*[-–—đến tới]+\s*(?:(?:\d{1,2}\/)?(?:19|20)\d{2}|hiện\s*tại|nay)|\d+\s*(?:tháng|năm))\)?/i;
  const tm = remaining.match(timeRe);
  if (tm && tm[1]) {
    time = sanitizePlainText(tm[1], 60);
    remaining = `${remaining.slice(0, tm.index)} ${remaining.slice(tm.index + tm[0].length)}`.replace(/\s+/g, ' ').trim();
  }

  let technologies = '';
  const techRe = /(?:^|[\s,;])(?:dùng|sử\s+dụng|công\s+nghệ(?:\s+là|\s*:)?|bằng(?:\s+công\s+nghệ)?|tech\s*stack\s*:?)\s+([^.;!?]+?)(?=$|[.;!?]|,\s*(?:từ|thời\s+gian|làm|vai\s+trò|việc|nhiệm\s+vụ|đã))/i;
  const techM = remaining.match(techRe);
  if (techM && techM[1]) {
    technologies = stripConversationalTail(sanitizePlainText(techM[1], 180));
    remaining = `${remaining.slice(0, techM.index)} ${remaining.slice(techM.index + techM[0].length)}`.replace(/\s+/g, ' ').trim();
  }

  let role = '';
  const roleRe = /(?:^|[\s,;])(?:(?:tôi|mình|em)\s+)?(?:làm\s+vai\s+trò|vai\s+trò(?:\s+là|\s*:)?|vị\s+trí(?:\s+là|\s*:)?|đảm\s+nhiệm(?:\s+vai\s+trò)?|làm)\s+([^,.;!?\n]{2,60}?)(?=$|[,.;!\n])/i;
  const rm = remaining.match(roleRe);
  if (rm && rm[1] && !/^(?:dự\s+án|web|app|hệ\s+thống|chính|gì|nào)$/i.test(rm[1].trim())) {
    role = stripConversationalTail(sanitizePlainText(rm[1], 120));
    remaining = `${remaining.slice(0, rm.index)} ${remaining.slice(rm.index + rm[0].length)}`.replace(/^[\s,;]+|[\s,;]+$/g, '').trim();
  }

  // Remaining text contains tasks / deliverables / achievements
  const taskBody = remaining
    .replace(/^(?:những\s+)?(?:việc|công\s+việc|nhiệm\s+vụ)(?:\s+(?:chính|đã\s+làm))?(?:\s+là|\s*:)?\s*/i, '')
    .trim();
  const description = taskBody
    ? taskBody
        .split(/(?:\n|[;•])+|\s*,\s*(?=[A-ZÀ-Ỹa-zà-ỹ])/)
        .map(s => sanitizePlainText(s.replace(/^[-–•*]\s*/, ''), 500))
        .filter(s => s.length >= 4)
        .map(s => s.charAt(0).toUpperCase() + s.slice(1))
        .slice(0, 10)
    : [];

  return { role, technologies, time, description };
}

/**
 * Extracts structured Work Experience follow-up fields (position, company, time, tasks)
 * from natural answers after the agent asked for missing experience details.
 */
function parseRichExperienceDetails(text) {
  let remaining = stripConversationalTail(stripUnsafeChars(text || ''));
  if (!remaining) return { position: '', company: '', startDate: '', endDate: '', current: false, description: [] };

  let startDate = '';
  let endDate = '';
  let current = false;
  const rangeM = remaining.match(/(?:từ\s+|giai\s+đoạn\s+)?((?:\d{1,2}\/)?(?:19|20)\d{2})\s*(?:[-–—]|đến|tới)\s*((?:\d{1,2}\/)?(?:19|20)\d{2}|hiện\s*tại|nay|present)/i);
  if (rangeM) {
    startDate = sanitizePlainText(rangeM[1], 30);
    const rawEnd = rangeM[2].trim();
    current = /^(?:hiện\s*tại|nay|present)$/i.test(rawEnd);
    endDate = current ? 'Hiện tại' : sanitizePlainText(rawEnd, 30);
    remaining = `${remaining.slice(0, rangeM.index)} ${remaining.slice(rangeM.index + rangeM[0].length)}`.trim();
  } else {
    const durM = remaining.match(/\b(\d+\s*(?:tháng|năm))\b/i);
    if (durM) {
      startDate = sanitizePlainText(durM[1], 30);
      endDate = 'Trước đây';
      remaining = `${remaining.slice(0, durM.index)} ${remaining.slice(durM.index + durM[0].length)}`.trim();
    }
  }

  let company = '';
  const compM = remaining.match(/(?:tại|ở|công\s+ty)\s+([^,.;!\n]{2,80}?)(?=$|[,.;!\n])/i);
  if (compM && compM[1]) {
    company = stripConversationalTail(sanitizePlainText(compM[1], 120));
    remaining = `${remaining.slice(0, compM.index)} ${remaining.slice(compM.index + compM[0].length)}`.replace(/^[\s,;]+|[\s,;]+$/g, '').trim();
  }

  let position = '';
  const posM = remaining.match(/(?:^|[\s,;])(?:(?:tôi|mình|em)\s+)?(?:làm\s+vị\s+trí|vị\s+trí(?:\s+là|\s*:)?|chức\s+danh(?:\s+là|\s*:)?|vai\s+trò(?:\s+là|\s*:)?|làm)\s+([^,.;!\n]{2,60}?)(?=$|[,.;!\n])/i);
  if (posM && posM[1]) {
    position = stripConversationalTail(sanitizePlainText(posM[1], 120));
    remaining = `${remaining.slice(0, posM.index)} ${remaining.slice(posM.index + posM[0].length)}`.replace(/^[\s,;]+|[\s,;]+$/g, '').trim();
  } else if (remaining && !remaining.includes(',') && remaining.split(/\s+/).length <= 5 && !/\b(?:viết|xây|phát|triển|quản|tối|thiết|hỗ|tham)\b/i.test(remaining)) {
    position = stripConversationalTail(sanitizePlainText(remaining, 100));
    remaining = '';
  }

  const taskBody = remaining
    .replace(/^(?:những\s+)?(?:việc|công\s+việc|nhiệm\s+vụ)(?:\s+(?:chính|đã\s+làm))?(?:\s+là|\s*:)?\s*/i, '')
    .trim();
  const description = taskBody
    ? taskBody
        .split(/(?:\n|[;•])+|\s*,\s*(?=[A-ZÀ-Ỹa-zà-ỹ])/)
        .map(s => sanitizePlainText(s.replace(/^[-–•*]\s*/, ''), 500))
        .filter(s => s.length >= 4)
        .map(s => s.charAt(0).toUpperCase() + s.slice(1))
        .slice(0, 10)
    : [];

  return { position, company, startDate, endDate, current, description };
}

/**
 * Audits newly added or skeleton entries in `updates`/`patch` and produces a natural,
 * targeted follow-up question for missing CV-quality requirements (e.g. Project role & tasks).
 */
function buildSectionCompletenessFollowUps(beforeDoc = {}, updates = {}) {
  const prompts = [];
  const beforeProjs = Array.isArray(beforeDoc?.projects) ? beforeDoc.projects : [];
  const beforeExps = Array.isArray(beforeDoc?.experience || beforeDoc?.experiences)
    ? (beforeDoc.experience || beforeDoc.experiences)
    : [];
  const beforeEdus = Array.isArray(beforeDoc?.education || beforeDoc?.educations)
    ? (beforeDoc.education || beforeDoc.educations)
    : [];

  // 1. Check newly added / incomplete Projects
  const projCandidate = updates.addProject
    ? updates.addProject
    : (Array.isArray(updates.projects) && updates.projects.length > beforeProjs.length ? updates.projects[0] : null);
  if (projCandidate) {
    const pName = sanitizePlainText(projCandidate.name || projCandidate.title || '', 120);
    if (pName && pName !== 'Dự án Tiêu biểu') {
      const missing = [];
      const hasRole = Boolean(String(projCandidate.role || '').trim());
      const descText = Array.isArray(projCandidate.description)
        ? projCandidate.description.join(' ')
        : String(projCandidate.description || '');
      const isGenericDesc = !descText.trim() || /^(?:Phát triển|Xây dựng|Thực hiện|Dự án)\s+.+?(?:\s+(?:sử dụng|ứng dụng)\s+.+?)?\.?$/i.test(descText.trim());
      if (updates.addProject === undefined && !hasRole) missing.push('vai trò của bạn trong dự án (VD: Backend Dev, Leader)');
      if (isGenericDesc) missing.push('những việc cụ thể bạn đã làm & kết quả đạt được');
      if (!String(projCandidate.technologies || (Array.isArray(projCandidate.tags) ? projCandidate.tags.join(', ') : '')).trim()) {
        missing.push('công nghệ sử dụng');
      }
      if (updates.addProject === undefined && !String(projCandidate.time || '').trim()) {
        missing.push('thời gian thực hiện');
      }
      if (missing.length > 0) {
        prompts.push(
          `Để dự án "${pName}" nổi bật và chuẩn CV hơn, bạn bổ sung thêm giúp mình ${missing.join(', ')} nhé!`
        );
      }
    }
  }

  // 2. Check newly added / incomplete Experience
  const expCandidate = updates.addExperience
    ? updates.addExperience
    : (Array.isArray(updates.experience || updates.experiences) && (updates.experience || updates.experiences).length > beforeExps.length
      ? (updates.experience || updates.experiences)[0]
      : null);
  if (expCandidate) {
    const comp = sanitizePlainText(expCandidate.company || '', 120);
    if (comp && !/^Tên (?:Công Ty|Doanh Nghiệp)/i.test(comp)) {
      const missingExp = [];
      const pos = String(expCandidate.position || expCandidate.title || '').trim();
      if (!pos || /^(?:Chuyên viên \/ Nhân sự|Chuyên viên Kinh doanh \/ Chuyên môn|Thực tập sinh)$/i.test(pos)) {
        missingExp.push('vị trí/chức danh chính xác');
      }
      const expDesc = Array.isArray(expCandidate.description)
        ? expCandidate.description.join(' ')
        : String(expCandidate.description || '');
      const isStubExpDesc = !expDesc.trim() || /^(?:Đảm nhiệm vai trò|Trực tiếp phụ trách|Thực tập|Làm việc tại)\b/i.test(expDesc.trim());
      if (isStubExpDesc) {
        missingExp.push('những đầu việc chính & kết quả đạt được');
      }
      if (missingExp.length > 0) {
        prompts.push(
          `Để mục Kinh nghiệm tại "${comp}" thuyết phục nhà tuyển dụng hơn, bạn cho mình biết thêm ${missingExp.join(', ')} nhé!`
        );
      }
    }
  }

  // 3. Check newly added Education without major or period
  const eduList = updates.education || updates.educations;
  const eduCandidate = Array.isArray(eduList) && eduList.length > beforeEdus.length ? eduList[0] : null;
  if (eduCandidate && eduCandidate.school && !/^Tên Trường/i.test(eduCandidate.school)) {
    const missingEdu = [];
    if (!eduCandidate.fieldOfStudy && (!eduCandidate.degree || /^Cử nhân$/i.test(eduCandidate.degree.trim()))) {
      missingEdu.push('chuyên ngành');
    }
    if (!eduCandidate.startDate && !eduCandidate.endDate && !eduCandidate.period) {
      missingEdu.push('niên khóa (VD: 2020 - 2024)');
    }
    if (missingEdu.length > 0) {
      prompts.push(`Bạn bổ sung thêm ${missingEdu.join(' và ')} tại "${eduCandidate.school}" để mục Học vấn đầy đủ hơn nhé!`);
    }
  }

  return prompts;
}

module.exports = {
  VI_WORD_BOUNDARY_END,
  VI_WORD_BOUNDARY_START,
  isPlainObject,
  decodeEscapedPayloads,
  stripUnsafeChars,
  normalizeAsciiFold,
  sanitizePlainText,
  sanitizeHttpUrl,
  NEGATIVE_DIRECTIVE_RE,
  PHATIC_ACK_RE,
  MEMORY_RECALL_RE,
  stripConversationalTail,
  createIsolatedSnapshot,
  enforceSchemaWhitelist,
  detectCapabilityBoundaryViolation,
  isVagueGenericNounPhrase,
  detectUnderspecifiedRequest,
  parseRichProjectDetails,
  parseRichExperienceDetails,
  buildSectionCompletenessFollowUps
};
