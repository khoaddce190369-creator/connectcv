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
    .replace(/\s+(?:giúp|dùm|cho)\s+(?:tôi|mình|em)(?:\s+(?:nhé|nha|với|đi|ạ))*[.!?]*$/gi, '')
    .replace(/(?:\s+(?:mới\s+đúng|cơ|với\s+ạ|với|ạ|nhé|nha|nhỉ|đi|luôn\s+đi|luôn|nào|ngay\s+nhé|ngay\s+nha))+[.!?]*$/gi, '')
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
  detectCapabilityBoundaryViolation
};
