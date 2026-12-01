'use strict';

const net = require('net');

function getGeminiDeps() {
  for (const rel of [
    ['../../features/connectcv/src/services/geminiService', '../../features/connectcv/src/services/keyManager'],
    ['../features/connectcv/src/services/geminiService', '../features/connectcv/src/services/keyManager']
  ]) {
    try {
      const geminiMod = require(rel[0]);
      const kmMod = geminiMod.keyManager || require(rel[1]);
      return {
        callGeminiJSON: geminiMod.callGeminiJSON || null,
        keyManager: kmMod || null
      };
    } catch {}
  }
  return { callGeminiJSON: null, keyManager: null };
}

function cleanText(val, maxLen = 2000) {
  if (val === null || val === undefined) return '';
  return String(val)
    .replace(/<[^>]*>/g, ' ')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function decodeHtmlEntities(str) {
  return String(str || '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_, d) => {
      const n = Number(d);
      return Number.isFinite(n) ? String.fromCodePoint(n) : '';
    });
}

function isPrivateOrLocalHost(hostname) {
  const host = String(hostname || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return true;
  if (
    host === 'localhost' ||
    host === '0.0.0.0' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.localhost')
  ) {
    return true;
  }

  const ipVersion = net.isIP(host);
  if (ipVersion === 4) {
    const parts = host.split('.').map(Number);
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 192 && b === 168) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    return false;
  }
  if (ipVersion === 6) {
    if (host === '::1' || host === '::') return true;
    if (host.startsWith('fe80:') || host.startsWith('fc') || host.startsWith('fd')) return true;
    if (host.startsWith('::ffff:')) {
      return isPrivateOrLocalHost(host.slice(7));
    }
    return false;
  }
  return false;
}

function assertSafePublicHttpUrl(rawUrl) {
  let parsed;
  try {
    const str = String(rawUrl || '').trim();
    if (!str || /^(?:javascript|data|vbscript|file):/i.test(str)) {
      throw new Error('BAD_SCHEME');
    }
    const hasAnyScheme = /^[a-z][a-z0-9+.-]*:/i.test(str);
    const withScheme = hasAnyScheme ? str : `https://${str}`;
    parsed = new URL(withScheme);
  } catch {
    const err = new Error('Đường dẫn URL không hợp lệ.');
    err.status = 400;
    throw err;
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    const err = new Error('Chỉ hỗ trợ liên kết HTTP/HTTPS công khai.');
    err.status = 400;
    throw err;
  }

  if (isPrivateOrLocalHost(parsed.hostname)) {
    const err = new Error('Không hỗ trợ truy cập địa chỉ nội bộ hoặc localhost.');
    err.status = 400;
    throw err;
  }

  return parsed;
}

const GITHUB_NON_REPO_OWNERS = new Set([
  'settings', 'orgs', 'topics', 'search', 'explore', 'sponsors', 'features',
  'enterprise', 'pricing', 'about', 'site', 'login', 'signup', 'marketplace', 'notifications'
]);

function parseGitHubRepoUrl(rawUrl) {
  const input = String(rawUrl || '').trim();
  if (!input) return null;

  const shortMatch = input.match(/^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/);
  if (shortMatch && !GITHUB_NON_REPO_OWNERS.has(shortMatch[1].toLowerCase())) {
    return { owner: shortMatch[1], repo: shortMatch[2] };
  }

  let parsed;
  try {
    const normalized = /^https?:\/\//i.test(input) ? input : `https://${input}`;
    parsed = new URL(normalized);
  } catch {
    return null;
  }

  const host = parsed.hostname.toLowerCase();
  if (host !== 'github.com' && host !== 'www.github.com') {
    return null;
  }

  const parts = parsed.pathname.split('/').filter(Boolean);
  if (parts.length < 2) return null;

  const owner = parts[0];
  const repo = parts[1].replace(/\.git$/i, '');
  if (GITHUB_NON_REPO_OWNERS.has(owner.toLowerCase())) return null;
  if (!/^[A-Za-z0-9_.-]+$/.test(owner) || !/^[A-Za-z0-9_.-]+$/.test(repo)) {
    return null;
  }
  return { owner, repo };
}

function parseGitLabRepoUrl(rawUrl) {
  let parsed;
  try {
    const normalized = /^https?:\/\//i.test(rawUrl) ? rawUrl : `https://${rawUrl}`;
    parsed = new URL(normalized);
  } catch {
    return null;
  }
  const host = parsed.hostname.toLowerCase();
  if (host !== 'gitlab.com' && host !== 'www.gitlab.com') return null;

  const cleanedPath = parsed.pathname.replace(/\/-\/(?:tree|blob|issues|merge_requests)[\s\S]*$/i, '');
  const parts = cleanedPath.split('/').filter(Boolean);
  if (parts.length < 2) return null;
  parts[parts.length - 1] = parts[parts.length - 1].replace(/\.git$/i, '');
  const projectPath = parts.join('/');
  return { projectPath, owner: parts[0], repo: parts[parts.length - 1] };
}

/**
 * Nhận diện link dự án trong tin nhắn chat tự nhiên.
 * Bỏ qua nếu tin nhắn rõ ràng đang đổi avatar/website/linkedin cá nhân
 * hoặc là câu hỏi giả định không yêu cầu phân tích.
 */
function extractProjectUrlFromText(text) {
  const s = String(text || '').trim();
  if (!s) return null;

  // Không nhầm với đổi avatar / email / linkedin cá nhân
  if (/\b(?:đổi|cập\s+nhật|thay|đặt)\s+(?:avatar|ảnh\s+đại\s+diện|hình\s+đại\s+diện|website\s+cá\s+nhân|linkedin|blog)\b/i.test(s)) {
    return null;
  }

  const urlMatch = s.match(/https?:\/\/[^\s<>"'`)\]}]+/i);
  let candidate = urlMatch ? urlMatch[0].replace(/[.,;!?]+$/, '') : '';

  if (!candidate) {
    const bareGitMatch = s.match(/\b((?:www\.)?(?:github|gitlab)\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(?:\/[^\s<>"'`)\]}]*)?)/i);
    if (bareGitMatch) {
      candidate = `https://${bareGitMatch[1].replace(/[.,;!?]+$/, '')}`;
    }
  }
  if (!candidate) return null;

  const isRepo = Boolean(parseGitHubRepoUrl(candidate) || parseGitLabRepoUrl(candidate));
  const isBareUrl = s.replace(/[.,;!?]+$/, '').trim() === candidate || s.replace(candidate, '').trim().length < 4;

  // Nếu là câu hỏi lý thuyết thuần (VD: "có nên để link github trong CV không?")
  const looksHypothetical = /(?:có\s+nên|nên\s+(?:để|gửi)|làm\s+sao|cách\s+(?:đưa|thêm))\b/i.test(s) &&
    !/\b(?:phân\s+tích|đưa\s+(?:link|dự\s+án|repo)|thêm\s+(?:link|dự\s+án|repo)|tạo\s+dự\s+án|cập\s+nhật\s+dự\s+án|xem\s+(?:giúp|hộ)?\s*link)\b/i.test(s);
  if (looksHypothetical) return null;

  if (isRepo) {
    // Bỏ qua nếu user chỉ đang cài link GitHub profile cá nhân (chủ ý khác) nhưng URL thật ra có 2 segments
    if (/\b(?:profile\s+github|tài\s+khoản\s+github)\b/i.test(s) && !/\b(?:dự\s+án|project|repo)\b/i.test(s)) {
      return null;
    }
    return candidate;
  }

  // Non-repo HTTP(S) URL: chỉ coi là link dự án khi người dùng nói tới dự án/demo/phân tích/thêm vào CV/Portfolio hoặc dán link trần
  const hasProjectIntent = /\b(?:dự\s+án|project|demo|repo|mã\s+nguồn|sản\s+phẩm|web|app|ứng\s+dụng|phân\s+tích|tạo|thêm|đưa\s+(?:vào|lên)\s+(?:cv|portfolio))\b/i.test(s);
  const isProfileLinkOnly = /^(?:website|trang\s+web|linkedin|blog|portfolio)\s*(?::|là|thành)?\s*/i.test(s) && !/\b(?:dự\s+án|project|demo|sản\s+phẩm)\b/i.test(s);
  if (isProfileLinkOnly) return null;

  if (hasProjectIntent || isBareUrl) {
    return candidate;
  }
  return null;
}

function formatYearRange(createdAt, pushedAt) {
  const startYr = createdAt ? new Date(createdAt).getFullYear() : NaN;
  const endYr = pushedAt ? new Date(pushedAt).getFullYear() : NaN;
  if (Number.isFinite(startYr) && startYr >= 2000 && Number.isFinite(endYr) && endYr >= startYr) {
    return startYr === endYr ? String(startYr) : `${startYr} - ${endYr}`;
  }
  if (Number.isFinite(startYr) && startYr >= 2000) return String(startYr);
  return '';
}

async function fetchGitHubRepoMetadata(owner, repo, fetchImpl = fetch) {
  const headers = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'ConnectCV-Project-Agent/1.0'
  };
  if (process.env.GITHUB_TOKEN) {
    headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  }

  const repoRes = await fetchImpl(`https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`, {
    headers,
    signal: AbortSignal.timeout(12000)
  });

  if (repoRes.status === 404) {
    const err = new Error('Không tìm thấy repository GitHub này (hoặc repo đang để chế độ Private).');
    err.status = 404;
    throw err;
  }
  if (!repoRes.ok) {
    const err = new Error(`GitHub API trả về mã lỗi ${repoRes.status}. Vui lòng thử lại sau.`);
    err.status = repoRes.status === 403 ? 429 : 502;
    throw err;
  }

  const repoData = await repoRes.json();

  let languages = [];
  try {
    const langRes = await fetchImpl(`https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/languages`, {
      headers,
      signal: AbortSignal.timeout(8000)
    });
    if (langRes.ok) {
      const langObj = await langRes.json();
      languages = Object.keys(langObj || {}).slice(0, 6);
    }
  } catch {}

  let readmeExcerpt = '';
  try {
    const readmeRes = await fetchImpl(`https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/readme`, {
      headers,
      signal: AbortSignal.timeout(8000)
    });
    if (readmeRes.ok) {
      const readmeJson = await readmeRes.json();
      if (readmeJson?.content) {
        const decoded = Buffer.from(readmeJson.content, 'base64').toString('utf8');
        readmeExcerpt = decoded
          .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
          .replace(/<[^>]+>/g, ' ')
          .replace(/[#`>*_~|]/g, ' ')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 3500);
      }
    }
  } catch {}

  return {
    kind: 'github',
    owner,
    repo,
    fullName: repoData.full_name || `${owner}/${repo}`,
    name: repoData.name || repo,
    description: cleanText(repoData.description || '', 500),
    homepage: repoData.homepage && /^https?:\/\//i.test(repoData.homepage) ? repoData.homepage.trim() : '',
    htmlUrl: repoData.html_url || `https://github.com/${owner}/${repo}`,
    topics: Array.isArray(repoData.topics) ? repoData.topics.slice(0, 8) : [],
    languages,
    primaryLanguage: repoData.language || languages[0] || '',
    stars: Number(repoData.stargazers_count) || 0,
    timeRange: formatYearRange(repoData.created_at, repoData.pushed_at),
    readmeExcerpt
  };
}

async function fetchGitLabRepoMetadata(parsedGl, fetchImpl = fetch) {
  const apiUrl = `https://gitlab.com/api/v4/projects/${encodeURIComponent(parsedGl.projectPath)}`;
  const res = await fetchImpl(apiUrl, {
    headers: { Accept: 'application/json', 'User-Agent': 'ConnectCV-Project-Agent/1.0' },
    signal: AbortSignal.timeout(12000)
  });

  if (res.status === 404) {
    const err = new Error('Không tìm thấy repository GitLab này (hoặc repo đang ở chế độ Private).');
    err.status = 404;
    throw err;
  }
  if (!res.ok) {
    const err = new Error(`GitLab API trả về mã lỗi ${res.status}.`);
    err.status = 502;
    throw err;
  }

  const data = await res.json();
  let languages = [];
  try {
    const lRes = await fetchImpl(`${apiUrl}/languages`, { signal: AbortSignal.timeout(8000) });
    if (lRes.ok) {
      const lObj = await lRes.json();
      languages = Object.keys(lObj || {}).slice(0, 6);
    }
  } catch {}

  return {
    kind: 'gitlab',
    owner: parsedGl.owner,
    repo: parsedGl.repo,
    fullName: data.path_with_namespace || parsedGl.projectPath,
    name: data.name || parsedGl.repo,
    description: cleanText(data.description || '', 500),
    homepage: '',
    htmlUrl: data.web_url || `https://gitlab.com/${parsedGl.projectPath}`,
    topics: Array.isArray(data.topics) ? data.topics.slice(0, 8) : (Array.isArray(data.tag_list) ? data.tag_list.slice(0, 8) : []),
    languages,
    primaryLanguage: languages[0] || '',
    stars: Number(data.star_count) || 0,
    timeRange: formatYearRange(data.created_at, data.last_activity_at),
    readmeExcerpt: ''
  };
}

function parseMetaTag(html, attrName, attrVal) {
  const re1 = new RegExp(`<meta[^>]*${attrName}=["']${attrVal}["'][^>]*content=["']([^"']+)["'][^>]*>`, 'i');
  const re2 = new RegExp(`<meta[^>]*content=["']([^"']+)["'][^>]*${attrName}=["']${attrVal}["'][^>]*>`, 'i');
  const m = html.match(re1) || html.match(re2);
  return m ? cleanText(decodeHtmlEntities(m[1]), 400) : '';
}

async function fetchWebpageProjectMetadata(parsedUrl, fetchImpl = fetch) {
  const res = await fetchImpl(parsedUrl.toString(), {
    method: 'GET',
    redirect: 'follow',
    headers: {
      'User-Agent': 'ConnectCV-Project-Agent/1.0',
      Accept: 'text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.8'
    },
    signal: AbortSignal.timeout(12000)
  });

  if (res.url) {
    assertSafePublicHttpUrl(res.url);
  }

  if (!res.ok) {
    const err = new Error(`Không thể truy cập liên kết dự án (mã HTTP ${res.status}).`);
    err.status = res.status === 404 ? 404 : 502;
    throw err;
  }

  const html = (await res.text()).slice(0, 400000);
  const ogTitle = parseMetaTag(html, 'property', 'og:title');
  const rawTitle = (html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || '');
  const title = cleanText(decodeHtmlEntities(ogTitle || rawTitle), 120);
  const ogDesc = parseMetaTag(html, 'property', 'og:description');
  const metaDesc = parseMetaTag(html, 'name', 'description');
  const keywordsRaw = parseMetaTag(html, 'name', 'keywords');
  const h1Text = cleanText(decodeHtmlEntities(html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i)?.[1] || ''), 120);

  const visibleBody = cleanText(
    decodeHtmlEntities(
      html
        .replace(/<script[\s\S]*?<\/script>/gi, ' ')
        .replace(/<style[\s\S]*?<\/style>/gi, ' ')
        .replace(/<[^>]+>/g, ' ')
    ),
    1500
  );

  const keywords = keywordsRaw
    ? keywordsRaw.split(/[,;|]+/).map(s => cleanText(s, 28)).filter(Boolean).slice(0, 6)
    : [];

  const hostLabel = parsedUrl.hostname.replace(/^www\./i, '');
  const slugName = parsedUrl.pathname.split('/').filter(Boolean).pop() || hostLabel.split('.')[0];
  const fallbackName = cleanText(slugName.replace(/[-_]+/g, ' '), 80) || hostLabel;

  return {
    kind: 'webpage',
    owner: hostLabel,
    repo: fallbackName,
    fullName: title || h1Text || fallbackName,
    name: title || h1Text || fallbackName,
    description: ogDesc || metaDesc || '',
    homepage: parsedUrl.toString(),
    htmlUrl: parsedUrl.toString(),
    topics: keywords,
    languages: [],
    primaryLanguage: '',
    stars: 0,
    timeRange: '',
    readmeExcerpt: visibleBody.slice(0, 1200)
  };
}

function buildNiceTitle(rawName) {
  const s = cleanText(rawName, 100);
  if (!s) return 'Dự án Web';
  if (/[-_]/.test(s) && s === s.toLowerCase()) {
    return s.replace(/[-_]+/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
  }
  return s;
}

function buildFallbackFromMeta(meta) {
  const niceTitle = buildNiceTitle(meta.name);
  const tags = Array.from(new Set([
    ...(meta.languages || []),
    ...(meta.topics || []).map(t => t.replace(/-/g, ' '))
  ].map(t => cleanText(t, 28)).filter(Boolean))).slice(0, 6);

  if (tags.length === 0 && meta.kind !== 'webpage') tags.push('Software Engineering');

  let description = meta.description;
  if (!description && meta.readmeExcerpt) {
    description = meta.readmeExcerpt.slice(0, 220).trim();
    if (meta.readmeExcerpt.length > 220) description += '...';
  }
  if (!description) {
    description = tags.length > 0
      ? `Dự án ${niceTitle} sử dụng ${tags.join(', ')}.`
      : `Dự án ${niceTitle} triển khai trực tuyến tại ${meta.htmlUrl}.`;
  }

  const cvBullets = [];
  if (meta.description) cvBullets.push(meta.description);
  if (meta.readmeExcerpt && (!meta.description || !meta.readmeExcerpt.startsWith(meta.description.slice(0, 20)))) {
    const excerptBullet = cleanText(meta.readmeExcerpt.slice(0, 220), 220);
    if (excerptBullet && excerptBullet !== meta.description) cvBullets.push(excerptBullet);
  }
  if (tags.length > 0) {
    cvBullets.push(`Công nghệ chính: ${tags.join(', ')}.`);
  }
  if (cvBullets.length === 0) cvBullets.push(description);

  const portfolioProject = {
    id: `p_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    title: niceTitle,
    description,
    tags: tags.length > 0 ? tags : ['Web App'],
    demoUrl: meta.homepage || (meta.kind === 'webpage' ? meta.htmlUrl : ''),
    githubUrl: meta.kind === 'github' || meta.kind === 'gitlab' ? meta.htmlUrl : '',
    image: meta.kind === 'github' ? `https://opengraph.githubassets.com/1/${meta.owner}/${meta.repo}` : '',
    source: `${meta.kind}-fallback`
  };

  const cvProject = {
    id: `proj_ai_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    name: niceTitle,
    role: '',
    time: meta.timeRange || '',
    technologies: tags.join(', '),
    description: cvBullets.slice(0, 4),
    link: meta.htmlUrl || meta.homepage || ''
  };

  return { portfolioProject, cvProject };
}

function extractUserProjectOverrides(message = '') {
  const s = String(message || '');
  const roleM = s.match(/(?:vai\s+trò|vị\s+trí|role)\s*(?::|là)?\s*([^\n,;!?()]{2,60}?)(?=$|[\n,;!?]|\s+(?:đưa\s+(?:vào|lên)|thêm\s+(?:vào|lên)|cập\s+nhật|vào\s+(?:cv|portfolio)|thời\s+gian|từ\s+\d|dùng\s+|với\s+|công\s+nghệ|giúp(?:\s|$)|nhé(?:\s|$)|nha(?:\s|$)|https?:\/\/))/i);
  const timeM = s.match(/\b((?:(?:0?[1-9]|1[0-2])\/)?(?:19|20)\d{2}\s*[-–—]\s*(?:(?:(?:0?[1-9]|1[0-2])\/)?(?:19|20)\d{2}|nay|hiện\s+tại|present)|(?:19|20)\d{2})\b/i);
  return {
    role: roleM ? cleanText(roleM[1], 80) : '',
    time: timeM ? cleanText(timeM[1], 40) : ''
  };
}

/**
 * Phân tích URL dự án (GitHub, GitLab, hoặc link web/demo công khai)
 * và trả về cả schema Portfolio lẫn schema CV Editor.
 */
async function analyzeProjectUrl(rawUrl, options = {}) {
  const fetchImpl = options.fetchImpl || fetch;
  const userMessage = String(options.userMessage || '');
  const parsedGh = parseGitHubRepoUrl(rawUrl);
  const parsedGl = !parsedGh ? parseGitLabRepoUrl(rawUrl) : null;

  let meta;
  if (parsedGh) {
    meta = await fetchGitHubRepoMetadata(parsedGh.owner, parsedGh.repo, fetchImpl);
  } else if (parsedGl) {
    meta = await fetchGitLabRepoMetadata(parsedGl, fetchImpl);
  } else {
    const safeUrl = assertSafePublicHttpUrl(rawUrl);
    meta = await fetchWebpageProjectMetadata(safeUrl, fetchImpl);
  }

  const overrides = extractUserProjectOverrides(userMessage);
  const fallback = buildFallbackFromMeta(meta);
  if (overrides.role) fallback.cvProject.role = overrides.role;
  if (overrides.time) fallback.cvProject.time = overrides.time;

  const { callGeminiJSON, keyManager } = getGeminiDeps();
  const useAi = options.useAi !== false;
  const hasGemini = useAi && Boolean(callGeminiJSON) && (!keyManager || !Array.isArray(keyManager.keys) || keyManager.keys.length > 0);
  if (!hasGemini) {
    return {
      meta,
      portfolioProject: fallback.portfolioProject,
      cvProject: fallback.cvProject,
      usedAi: false
    };
  }

  const prompt = `Bạn là AI Career Agent của ConnectCV.
Hãy đọc dữ liệu THẬT trích từ liên kết dự án bên dưới và trả về JSON mô tả dự án chuẩn nhà tuyển dụng bằng tiếng Việt (giữ nguyên tên công nghệ tiếng Anh).

QUY TẮC NGHIÊM NGẶT:
- CHỈ dựa vào dữ liệu thực tế bên dưới và lời nhắn người dùng. TUYỆT ĐỐI KHÔNG bịa số liệu người dùng, doanh thu, giải thưởng hoặc công nghệ không xuất hiện trong dữ liệu.
- title: Tên dự án ngắn gọn, chuyên nghiệp (tối đa 80 ký tự).
- description: Đoạn tóm tắt 2-3 câu rõ bài toán & chức năng chính cho Portfolio (tối đa 320 ký tự).
- cvBullets: Mảng 2-3 gạch đầu dòng ngắn gọn, chuẩn ATS cho CV (mỗi ý tối đa 180 ký tự).
- tags: Mảng 2-6 công nghệ/kỹ năng thật từ dữ liệu dự án.
- role: Vai trò nếu người dùng nêu rõ, không thì để "".

DỮ LIỆU TRÍCH TỪ LINK (${meta.kind}):
- URL: ${meta.htmlUrl}
- Tên: ${meta.fullName}
- Mô tả gốc: ${meta.description || '(Không có)'}
- Ngôn ngữ: ${meta.languages.join(', ') || meta.primaryLanguage || '(Không rõ)'}
- Topics/Keywords: ${meta.topics.join(', ') || '(Không có)'}
- Homepage: ${meta.homepage || '(Không có)'}
- Thời gian repo: ${meta.timeRange || '(Không có)'}
- Nội dung trang / README: ${meta.readmeExcerpt || '(Không có)'}
- Ghi chú người dùng: ${cleanText(userMessage, 300) || '(Không có)'}

Trả về JSON đúng schema:
{
  "title": "...",
  "description": "...",
  "cvBullets": ["...", "..."],
  "tags": ["..."],
  "role": ""
}`;

  try {
    const aiOut = await callGeminiJSON(prompt, 'gemini-3-flash-preview', { timeoutMs: 20000 });
    const title = cleanText(aiOut?.title, 90) || fallback.portfolioProject.title;
    const description = cleanText(aiOut?.description, 380) || fallback.portfolioProject.description;
    const tags = Array.isArray(aiOut?.tags) && aiOut.tags.length > 0
      ? Array.from(new Set(aiOut.tags.map(t => cleanText(t, 28)).filter(Boolean))).slice(0, 6)
      : fallback.portfolioProject.tags;
    const cvBullets = Array.isArray(aiOut?.cvBullets) && aiOut.cvBullets.length > 0
      ? aiOut.cvBullets.map(b => cleanText(b, 260)).filter(Boolean).slice(0, 4)
      : fallback.cvProject.description;
    const aiRole = overrides.role || cleanText(aiOut?.role || '', 80);

    return {
      meta,
      portfolioProject: {
        ...fallback.portfolioProject,
        title,
        description,
        tags,
        source: `${meta.kind}-ai`
      },
      cvProject: {
        ...fallback.cvProject,
        name: title,
        role: aiRole,
        technologies: tags.join(', '),
        description: cvBullets
      },
      usedAi: true
    };
  } catch (e) {
    console.warn('[ProjectLinkAnalyzer] AI fallback:', e.message);
    return {
      meta,
      portfolioProject: fallback.portfolioProject,
      cvProject: fallback.cvProject,
      usedAi: false
    };
  }
}

module.exports = {
  assertSafePublicHttpUrl,
  parseGitHubRepoUrl,
  parseGitLabRepoUrl,
  extractProjectUrlFromText,
  fetchGitHubRepoMetadata,
  analyzeProjectUrl
};
