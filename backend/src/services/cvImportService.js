'use strict';

/**
 * CV Import service — AI Agent "Tải CV có sẵn".
 *
 * Nhận file CV (PDF / DOCX / TXT / MD / JSON) từ người dùng, dùng Gemini để
 * trích xuất sang đúng schema của ConnectCV CV Editor, sau đó đi qua chung
 * sanitizer của CV Editor Agent để bảo đảm không có field lạ / dữ liệu bịa.
 */

const AdmZip = require('adm-zip');
const { GoogleGenerativeAI } = require('@google/generative-ai');
const geminiModule = require('../../features/connectcv/src/services/geminiService');
const { sanitizeEditorUpdates, sanitizeText } = require('./cvEditorAgentService');

const keyManager = geminiModule.keyManager;
const extractJSON = geminiModule.extractJSON;
const MAX_FILE_BYTES = 8 * 1024 * 1024;
const MAX_TEXT_CHARS = 20000;
const AI_MODELS = ['gemini-3-flash-preview', 'gemini-2.5-flash'];

function decodedXmlEntities(text) {
  return String(text || '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number(dec)))
    .replace(/&amp;/g, '&');
}

function extractTextFromDocxBuffer(buf) {
  let zip;
  try {
    zip = new AdmZip(buf);
  } catch {
    throw Object.assign(new Error('File DOCX không hợp lệ hoặc bị hỏng.'), { status: 400 });
  }
  const entry = zip.getEntry('word/document.xml') || zip.getEntry('word/document2.xml');
  if (!entry) throw Object.assign(new Error('Không tìm thấy nội dung văn bản trong file DOCX.'), { status: 400 });

  const xml = entry.getData().toString('utf8');
  const text = xml
    .replace(/<w:tab[^>]*\/>/gi, '\t')
    .replace(/<w:br[^>]*\/>/gi, '\n')
    .replace(/<\/w:p>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/[ \t]+\n/g, '\n');

  return decodedXmlEntities(text)
    .split(/\r?\n/)
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .filter(Boolean)
    .join('\n')
    .slice(0, MAX_TEXT_CHARS);
}

function normalizeBase64(fileBase64) {
  if (typeof fileBase64 !== 'string' || !fileBase64.trim()) return '';
  return fileBase64.trim().replace(/^data:[^;,]+;base64,/, '').replace(/\s/g, '');
}

function looksLikeCvJson(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  return ['profile', 'experience', 'education', 'skills', 'basics', 'work', 'resume', 'cvData']
    .some((key) => value[key] !== undefined);
}

/** Map JSON Resume / một số format CV phổ biến sang schema của ConnectCV. */
function mapForeignJsonToCvUpdates(input) {
  const source = input && typeof input === 'object' && input.cvData ? input.cvData : input;
  if (!source || typeof source !== 'object') return null;

  // Đã là CV của ConnectCV (hoặc update object). JSON Resume có "skills" ở root
  // nhưng không có "basics", nên không được nhầm sang nhánh này.
  if (source.profile || (source.basics === undefined && (source.experience || source.education))) {
    const picked = {};
    for (const key of [
      'profile', 'objective', 'experience', 'education', 'skills', 'projects',
      'certificates', 'awards', 'activities', 'interests', 'references', 'customSections'
    ]) {
      if (source[key] !== undefined) picked[key] = source[key];
    }
    return picked;
  }

  // JSON Resume (https://jsonresume.org/schema)
  const basics = source.basics || {};
  const profile = {
    fullName: basics.name || '',
    jobTitle: basics.label || '',
    email: basics.email || '',
    phone: basics.phone || '',
    address: basics.location?.address || basics.location?.city || '',
    website: basics.website || basics.url || ''
  };

  const updates = { profile, objective: basics.summary || source.summary || '' };
  if (Array.isArray(source.work)) {
    updates.experience = source.work.map((w) => ({
      position: w.position || w.title || '',
      company: w.company || w.name || '',
      location: w.location || '',
      startDate: w.startDate || '',
      endDate: w.endDate || '',
      current: !w.endDate || /present|current|nay|hiện tại/i.test(String(w.endDate)),
      description: Array.isArray(w.highlights) ? w.highlights : (w.summary ? [w.summary] : [])
    }));
  }
  if (Array.isArray(source.education)) {
    updates.education = source.education.map((e) => ({
      school: e.institution || e.school || '',
      degree: e.degree || e.studyType || '',
      fieldOfStudy: e.area || e.fieldOfStudy || '',
      startDate: e.startDate || '',
      endDate: e.endDate || '',
      gpa: e.gpa || '',
      description: e.summary || ''
    }));
  }
  if (Array.isArray(source.skills)) {
    updates.skills = source.skills.map((s) => (typeof s === 'string' ? s : s.name)).filter(Boolean).map((name) => ({ name, level: 4 }));
  }
  if (Array.isArray(source.projects)) {
    updates.projects = source.projects.map((p) => ({
      name: p.name || '',
      role: p.role || '',
      time: `${p.startDate || ''}${p.endDate ? ` - ${p.endDate}` : ''}`.trim(),
      technologies: Array.isArray(p.keywords) ? p.keywords.join(', ') : (p.technologies || ''),
      description: Array.isArray(p.highlights) ? p.highlights : (p.description ? [p.description] : []),
      link: p.url || ''
    }));
  }
  if (Array.isArray(source.certificates)) {
    updates.certificates = source.certificates.map((c) => ({
      name: c.name || c.title || '', issuer: c.issuer || '', year: c.date || c.year || ''
    }));
  }
  if (Array.isArray(source.awards)) {
    updates.awards = source.awards.map((a) => ({
      name: a.title || a.name || '', issuer: a.awarder || a.issuer || '', year: a.date || a.year || ''
    }));
  }
  if (Array.isArray(source.interests)) {
    updates.interests = source.interests
      .map((i) => (typeof i === 'string' ? i : i.name)).filter(Boolean);
  }
  return updates;
}

const EXTRACT_PROMPT = `Bạn là AI chuyên trích xuất CV từ file sang dữ liệu có cấu trúc cho ConnectCV.
Đọc TOÀN BỘ nội dung file CV (có thể là PDF hoặc văn bản) và trả về DUY NHẤT JSON hợp lệ theo schema dưới đây.

QUY TẮC BẮT BUỘC:
- Trung thực 100% với nội dung file. TUYỆT ĐỐI không bịa tên, công ty, trường học, năm tháng, số liệu, dự án hay kỹ năng không có trong file.
- Không có thông tin thì để chuỗi rỗng "" hoặc mảng rỗng [].
- Đọc cả các bản CV tiếng Anh: dịch nội dung sang tiếng Việt nếu tự nhiên, nhưng GIỮ NGUYÊN tên riêng, tên công ty, tên trường, URL, số điện thoại, email và con số.
- Ngày tháng giữ định dạng tìm được trong CV (VD "03/2022", "2020", "Jan 2023"). Nếu CV ghi "present/current/nay" thì current=true.
- Không copy cả đoạn văn dài vào một field; tách kinh nghiệm/dự án thành các bullet ngắn (description là mảng chuỗi).
- level kỹ năng luôn là 4 nếu file không ghi mức thành thạo (1..5).

SCHEMA JSON:
{
  "profile": {
    "fullName": "", "jobTitle": "", "email": "", "phone": "",
    "address": "", "website": "", "dateOfBirth": "", "gender": ""
  },
  "objective": "",
  "experience": [
    {"position":"","company":"","location":"","startDate":"","endDate":"","current":false,"description":["..."]}
  ],
  "education": [
    {"school":"","degree":"","fieldOfStudy":"","startDate":"","endDate":"","gpa":"","description":""}
  ],
  "skills": [{"name":"","level":4}],
  "projects": [
    {"name":"","role":"","time":"","technologies":"","description":["..."],"link":""}
  ],
  "certificates": [{"name":"","issuer":"","year":""}],
  "awards": [{"name":"","issuer":"","year":""}],
  "activities": [{"role":"","organization":"","time":"","description":""}],
  "interests": ["..."],
  "references": [{"name":"","position":"","company":"","email":"","phone":""}]
}

Trả về JSON thuần, không markdown, không giải thích thêm.`;

async function callGeminiExtract({ text, pdfBase64, prompt }) {
  if (!keyManager || !Array.isArray(keyManager.keys) || keyManager.keys.length === 0) {
    throw new Error('NO_GEMINI_KEYS');
  }
  return keyManager.executeWithRetry(async (activeApiKey) => {
    const client = new GoogleGenerativeAI(activeApiKey);
    let lastError = null;
    for (const modelName of AI_MODELS) {
      try {
        const model = client.getGenerativeModel({
          model: modelName,
          generationConfig: {
            responseMimeType: 'application/json',
            maxOutputTokens: 8192,
            thinkingConfig: { thinkingBudget: 0 }
          }
        }, { timeout: 40000 });

        const parts = [{ text: prompt }];
        if (pdfBase64) parts.push({ inlineData: { mimeType: 'application/pdf', data: pdfBase64 } });
        else parts.push({ text: `\n\nNỘI DUNG FILE CV:\n${String(text || '').slice(0, MAX_TEXT_CHARS)}` });

        const result = await model.generateContent(parts);
        const parsed = extractJSON(result.response.text());
        if (!parsed || typeof parsed !== 'object') throw new Error('AI trả về dữ liệu không hợp lệ.');
        return parsed;
      } catch (err) {
        if (keyManager.isAuthError?.(err)) throw err;
        lastError = err;
      }
    }
    throw lastError || new Error('Gemini không thể trích xuất CV.');
  }, 'cvImportFromCvFile');
}

const SKILL_DICTIONARY = [
  'React', 'React.js', 'Next.js', 'TypeScript', 'JavaScript', 'Node.js', 'Python', 'Java', 'C#',
  'PHP', 'Go', 'SQL', 'MySQL', 'PostgreSQL', 'MongoDB', 'Redis', 'Docker', 'Kubernetes', 'AWS',
  'Azure', 'Git', 'Figma', 'Adobe Photoshop', 'Excel', 'Power BI', 'Salesforce', 'HubSpot',
  'SEO', 'Google Ads', 'Meta Ads', 'Content Marketing', 'Agile', 'Scrum'
];

/** Fallback khi không có AI: trích xuất cơ bản từ văn bản DOCX/TXT. */
function extractCvFromPlainTextFallback(text) {
  const lines = String(text || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  const joined = lines.join('\n');
  const updates = {};

  const email = joined.match(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/);
  const phone = joined.match(/(?:\+?84|0)[\s.-]?\d{2}(?:[\s.-]?\d{3,4}){2}/);
  const school = joined.match(/(?:Đại học|Dai hoc|Trường ĐH|Truong DH|University|College|Học viện|Hoc viện)[^\n,;]{0,90}/i);
  const objective = joined.match(/(?:Mục tiêu|Muc tieu|Objective|Summary|Tóm tắt|Tom tat)[^\n:]{0,20}:\s*([^\n]{20,600})/i);
  const position = joined.match(/(?:Vị trí|Position|Chức danh|Job title)[^\n:]{0,20}:\s*([^\n]{3,100})/i)
    || joined.match(/\b(?:Frontend|Backend|Fullstack|Developer|Engineer|Designer|Marketing|Sales|Kinh doanh|Nhân sự|Accountant)\b[^\n]{0,60}/i);

  const profile = {
    ...(email ? { email: email[0] } : {}),
    ...(phone ? { phone: phone[0].replace(/[\s.-]+/g, '') } : {}),
    ...(position ? { jobTitle: sanitizeText(position[1] || position[0], 100) } : {})
  };
  const firstLine = lines.find((l) => !/@|\d{8,}|@gmail|http/i.test(l) && l.length >= 4 && l.length <= 60);
  if (firstLine && !/cv|hồ sơ|curriculum|vitae/i.test(firstLine)) profile.fullName = sanitizeText(firstLine, 60);
  if (Object.keys(profile).length > 0) updates.profile = profile;
  if (objective?.[1]) updates.objective = sanitizeText(objective[1], 1200);

  const skills = SKILL_DICTIONARY.filter((s) => new RegExp(`\\b${s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(joined))
    .map((name) => ({ name, level: 4 }));
  if (skills.length > 0) updates.skills = skills;

  if (school) {
    updates.education = [{
      school: sanitizeText(school[0], 150), degree: '', fieldOfStudy: '',
      startDate: '', endDate: '', gpa: '', description: ''
    }];
  }

  const company = joined.match(/(?:tại|ở|at|company|Công ty)\s+([A-Z][^\n,;]{2,90})/);
  updates.experience = [{
    position: profile.jobTitle || '',
    company: company ? sanitizeText(company[1], 150) : '',
    location: '', startDate: '', endDate: '', current: false,
    description: lines.filter((l) => /\b(?:phụ trách|thực hiện|phát triển|quản lý|đạt|tăng|giảm|design|develop|managed|built)\b/i.test(l)).slice(0, 6)
  }];

  return updates;
}

/**
 * @param {{fileName?:string,fileMimeType?:string,fileBase64?:string,cvText?:string,useAi?:boolean}} payload
 */
async function importCvFile(payload = {}) {
  const fileName = String(payload.fileName || '').trim();
  const lowerName = fileName.toLowerCase();
  const mimeType = String(payload.fileMimeType || '').toLowerCase();
  const useAi = payload.useAi !== false;
  const warnings = [];

  const isJson = lowerName.endsWith('.json') || mimeType.includes('json');
  const isPdf = lowerName.endsWith('.pdf') || mimeType === 'application/pdf';
  const isDocx = lowerName.endsWith('.docx') || mimeType.includes('wordprocessingml');
  const isText = /\.(txt|md|text)$/.test(lowerName) || mimeType.startsWith('text/');
  if (!isJson && !isPdf && !isDocx && !isText) {
    throw Object.assign(
      new Error('Định dạng file chưa được hỗ trợ. Vui lòng tải file PDF, DOCX, TXT, MD hoặc JSON.'),
      { status: 400 }
    );
  }

  const base64 = normalizeBase64(payload.fileBase64);
  let buffer = null;
  if (base64) {
    try {
      buffer = Buffer.from(base64, 'base64');
    } catch {
      throw Object.assign(new Error('File tải lên không hợp lệ.'), { status: 400 });
    }
    if (buffer.length > MAX_FILE_BYTES) {
      throw Object.assign(new Error('File CV vượt quá giới hạn 8MB. Vui lòng nén lại hoặc dùng file nhỏ hơn.'), { status: 400 });
    }
    if (!buffer.length) throw Object.assign(new Error('File CV đang rỗng.'), { status: 400 });
  }

  // JSON: map trực tiếp, không cần AI.
  if (isJson) {
    if (!buffer) throw Object.assign(new Error(' Thiếu nội dung file JSON.'), { status: 400 });
    let parsed;
    try {
      parsed = JSON.parse(buffer.toString('utf8').replace(/^\uFEFF/, ''));
    } catch {
      throw Object.assign(new Error('File JSON không hợp lệ.'), { status: 400 });
    }
    const mapped = mapForeignJsonToCvUpdates(parsed);
    if (!mapped || !looksLikeCvJson(parsed)) {
      throw Object.assign(new Error('File JSON không đúng định dạng CV (cần có profile/experience/education/skills hoặc basics/work).'), { status: 400 });
    }
    return {
      updates: sanitizeEditorUpdates(mapped, {}, warnings),
      usedAi: false,
      sourceType: 'json-file',
      warnings
    };
  }

  let extractedText = sanitizeText(payload.cvText || '', MAX_TEXT_CHARS);
  if (buffer && isDocx) extractedText = extractTextFromDocxBuffer(buffer);
  else if (buffer && isText) extractedText = buffer.toString('utf8').slice(0, MAX_TEXT_CHARS);

  if (isPdf && !base64) throw Object.assign(new Error('Thiếu nội dung file PDF.'), { status: 400 });
  if (!isPdf && !extractedText) {
    throw Object.assign(new Error('Không đọc được nội dung file CV. Vui lòng thử file DOCX/TXT/JSON khác.'), { status: 400 });
  }

  if (useAi) {
    try {
      const raw = await callGeminiExtract({
        text: isPdf ? '' : extractedText,
        pdfBase64: isPdf ? base64 : null,
        prompt: EXTRACT_PROMPT
      });
      return {
        updates: sanitizeEditorUpdates(raw, {}, warnings),
        usedAi: true,
        sourceType: isPdf ? 'pdf-ai' : 'document-ai',
        warnings
      };
    } catch (err) {
      if (err?.message === 'NO_GEMINI_KEYS' || err?.status === 503) {
        throw Object.assign(
          new Error('AI chưa được cấu hình API key để đọc file PDF. Vui lòng dùng file DOCX/TXT hoặc cấu hình GEMINI_API_KEY.'),
          { status: 503 }
        );
      }
      if (isPdf) {
        throw Object.assign(
          new Error('AI tạm thời không đọc được file PDF này. Vui lòng thử lại sau hoặc tải file DOCX/TXT để phân tích.'),
          { status: 503 }
        );
      }
      warnings.push('AI tạm thời không khả dụng, đã dùng bộ trích xuất cơ bản từ văn bản.');
    }
  }

  return {
    updates: sanitizeEditorUpdates(extractCvFromPlainTextFallback(extractedText), {}, warnings),
    usedAi: false,
    sourceType: 'text-fallback',
    warnings
  };
}

module.exports = {
  importCvFile,
  extractTextFromDocxBuffer,
  mapForeignJsonToCvUpdates,
  extractCvFromPlainTextFallback
};
