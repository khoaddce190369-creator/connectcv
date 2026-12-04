'use strict';

const crypto = require('crypto');
const knowledgeDb = require('./interviewKnowledgeDb');
const { redact } = require('./aiProfilePrivacy');
const { callGeminiJSON } = require('./geminiService');

const normalize = val => String(val || '')
  .normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '')
  .replace(/đ/gi, 'd')
  .toLowerCase()
  .replace(/[^a-z0-9+#./-]+/g, ' ')
  .trim();

// Known specific tech/tool tokens used by the Grounding Validator to block AI from hallucinating unmentioned stacks
const SPECIFIC_TECH_TOKENS = [
  'kubernetes', 'k8s', 'kafka', 'rabbitmq', 'cassandra', 'dynamodb', 'snowflake', 'bigquery',
  'spark', 'hadoop', 'airflow', 'graphql', 'grpc', 'rust', 'elixir', 'scala', 'solidity',
  'blockchain', 'web3', 'pytorch', 'tensorflow', 'langchain', 'terraform', 'ansible',
  'elasticsearch', 'opensearch', 'prometheus', 'grafana', 'splunk', 'wazuh', 'qradar',
  'burp', 'wireshark', 'sap', 'oracle', 'salesforce', 'magento', 'flutter', 'swift', 'kotlin',
  'nextjs', 'nuxt', 'angular', 'svelte', 'nestjs', 'springboot', 'laravel', 'django', 'fastapi',
  'redis', 'mongodb', 'postgresql', 'mysql', 'supabase', 'firebase', 'turso', 'playwright', 'cypress'
];

function cleanStr(val, maxLen = 400) {
  if (val === null || val === undefined) return '';
  return String(val)
    .replace(/<[^>]*>/g, ' ')
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

/**
 * Extracts ALL projects & experience entries from candidateProfile (CV + Portfolio + raw text)
 * WITHOUT hardcoding a static 1-2 project cutoff beforehand, so the model can evaluate the full set against the JD.
 */
function extractAllCandidateProjects(candidateProfile) {
  if (!candidateProfile) return { projects: [], skills: [], experienceSummary: '' };

  if (typeof candidateProfile === 'string') {
    const trimmed = candidateProfile.trim();
    if (!trimmed) return { projects: [], skills: [], experienceSummary: '' };
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      try {
        return extractAllCandidateProjects(JSON.parse(trimmed));
      } catch {
        return { projects: [], skills: [], experienceSummary: cleanStr(trimmed, 2000) };
      }
    }
    return { projects: [], skills: [], experienceSummary: cleanStr(trimmed, 2000) };
  }

  if (typeof candidateProfile !== 'object' || Array.isArray(candidateProfile)) {
    return { projects: [], skills: [], experienceSummary: '' };
  }

  const safeObj = redact(candidateProfile) || {};
  const rawProjects = [
    ...(Array.isArray(safeObj.projects) ? safeObj.projects.map(p => ({ ...p, _origin: 'cv' })) : []),
    ...(Array.isArray(safeObj.portfolioProjects) ? safeObj.portfolioProjects.map(p => ({ ...p, _origin: 'portfolio' })) : []),
    ...(Array.isArray(safeObj.portfolios) ? safeObj.portfolios.map(p => ({ ...p, _origin: 'portfolio' })) : [])
  ];

  const seenKeys = new Set();
  const projects = [];
  for (let i = 0; i < rawProjects.length && projects.length < 15; i++) {
    const p = rawProjects[i];
    if (!p || typeof p !== 'object') continue;
    const title = cleanStr(p.title || p.name || p.projectName || '', 120);
    const role = cleanStr(p.role || p.position || p.authorRole || '', 90);
    const techList = Array.isArray(p.technologies)
      ? p.technologies.map(t => cleanStr(t, 40)).filter(Boolean)
      : (Array.isArray(p.tags)
          ? p.tags.map(t => cleanStr(t, 40)).filter(Boolean)
          : cleanStr(p.technologies || p.techStack || p.stack || '', 180).split(/[,;|]/).map(s => s.trim()).filter(Boolean));
    const descParts = [];
    if (typeof p.description === 'string') descParts.push(p.description);
    else if (Array.isArray(p.description)) descParts.push(p.description.join('. '));
    if (Array.isArray(p.highlights)) descParts.push(p.highlights.join('. '));
    if (typeof p.summary === 'string') descParts.push(p.summary);
    if (typeof p.outcome === 'string') descParts.push(p.outcome);
    const description = cleanStr(descParts.join(' — '), 450);

    if (!title && !description) continue;
    const dedupKey = normalize(title || description.slice(0, 60));
    if (seenKeys.has(dedupKey)) continue;
    seenKeys.add(dedupKey);

    projects.push({
      projectIndex: projects.length + 1,
      source: p._origin || 'profile',
      title: title || `Dự án #${projects.length + 1}`,
      role,
      technologies: techList.slice(0, 12),
      description
    });
  }

  const rawSkills = Array.isArray(safeObj.skills)
    ? safeObj.skills.map(s => typeof s === 'string' ? cleanStr(s, 50) : cleanStr(s?.name || s?.skill || '', 50)).filter(Boolean)
    : (typeof safeObj.skills === 'string' ? safeObj.skills.split(/[,;|]/).map(s => cleanStr(s, 50)).filter(Boolean) : []);

  const expParts = [];
  if (typeof safeObj.summary === 'string') expParts.push(safeObj.summary);
  if (typeof safeObj.experience === 'string') expParts.push(safeObj.experience);
  else if (Array.isArray(safeObj.experience)) {
    for (const e of safeObj.experience.slice(0, 6)) {
      if (typeof e === 'string') expParts.push(e);
      else if (e && typeof e === 'object') {
        expParts.push([e.role || e.title || '', e.company || '', Array.isArray(e.description) ? e.description.join(' ') : (e.description || '')].filter(Boolean).join(' - '));
      }
    }
  }

  return {
    projects,
    skills: [...new Set(rawSkills)].slice(0, 25),
    experienceSummary: cleanStr(expParts.join(' | '), 1200)
  };
}

/**
 * Strict Grounding Validator: blocks hallucinated tech stacks, closed yes/no questions, or malformed rubrics.
 */
function validateAdaptedQuestionGrounding(candidateQ, allowedCorpusText) {
  if (!candidateQ || typeof candidateQ !== 'object') return { valid: false, reason: 'not_object' };
  const qText = cleanStr(candidateQ.question, 650);
  if (qText.length < 28 || !qText.endsWith('?')) return { valid: false, reason: 'invalid_question_format' };

  // Block closed yes/no phrasing
  if (/không\s*\?$/i.test(qText) && !/\b(?:như thế nào|thế nào|vì sao|tại sao|những gì|ra sao|bằng cách nào|khác nhau|hay không)\b/i.test(qText)) {
    return { valid: false, reason: 'closed_yes_no' };
  }

  const keyPoints = Array.isArray(candidateQ.keyPoints)
    ? candidateQ.keyPoints.map(k => cleanStr(k, 280)).filter(k => k.length >= 10)
    : [];
  const redFlags = Array.isArray(candidateQ.redFlags)
    ? candidateQ.redFlags.map(r => cleanStr(r, 280)).filter(r => r.length >= 10)
    : [];
  if (keyPoints.length < 2 || redFlags.length < 1) return { valid: false, reason: 'missing_rubric' };

  // Anti-hallucination check: every specific named technology in the generated question MUST exist in allowedCorpusText
  const qNorm = ` ${normalize(qText)} `;
  const allowedNorm = ` ${normalize(allowedCorpusText)} `;
  for (const tech of SPECIFIC_TECH_TOKENS) {
    const tNorm = normalize(tech);
    if (qNorm.includes(` ${tNorm} `) && !allowedNorm.includes(` ${tNorm} `)) {
      return { valid: false, reason: `hallucinated_tech:${tech}` };
    }
  }

  // Block invented percentage metrics in question that never appeared in candidate profile / JD
  const pctInQ = qText.match(/\b\d+(?:[.,]\d+)?\s*%/g) || [];
  for (const pct of pctInQ) {
    if (!allowedCorpusText.includes(pct) && !allowedCorpusText.includes(pct.replace(/\s+/g, ''))) {
      return { valid: false, reason: `hallucinated_metric:${pct}` };
    }
  }

  return {
    valid: true,
    cleaned: {
      question: qText,
      answerType: ['behavioral', 'scenario', 'knowledge'].includes(candidateQ.answerType) ? candidateQ.answerType : 'scenario',
      keyPoints: keyPoints.slice(0, 4),
      redFlags: redFlags.slice(0, 3),
      probingLadder: Array.isArray(candidateQ.probingLadder)
        ? candidateQ.probingLadder.map(p => cleanStr(p, 260)).filter(p => p.length >= 15).slice(0, 3)
        : [],
      answerSample: cleanStr(candidateQ.answerSample, 900)
    }
  };
}

/**
 * Deterministic fallback builder when LLM is offline or rejected by Grounding Validator:
 * Adapts the top retrieved multi-source blueprint from unified-knowledge-db with the candidate's best-matching project & JD.
 */
function buildDeterministicGroundedQuestions({ industry, level, jobTitle, jdText, extracted, retrievedBlueprints }) {
  const jdTokens = new Set(normalize(`${jobTitle} ${jdText}`).split(' ').filter(w => w.length >= 2));
  const rankedProjects = extracted.projects.map(p => {
    const pTokens = normalize(`${p.title} ${p.role} ${p.technologies.join(' ')} ${p.description}`).split(' ');
    let overlap = 0;
    for (const t of pTokens) {
      if (jdTokens.has(t)) overlap += 2;
    }
    return { project: p, score: overlap + (p.description.length > 40 ? 1 : 0) };
  }).sort((a, b) => b.score - a.score);

  const chosenProjects = rankedProjects.slice(0, 2).map(r => r.project);
  const questions = [];

  if (chosenProjects[0]) {
    const p1 = chosenProjects[0];
    const baseBp = retrievedBlueprints.find(b => b.sourceId !== 'connectcv-seed') || retrievedBlueprints[0];
    const techFocus = p1.technologies.slice(0, 3).join(', ');
    const roleClause = p1.role ? ` (với vai trò ${p1.role})` : '';
    const techClause = techFocus ? ` sử dụng ${techFocus}` : '';
    const jdClause = jdText && jdText.trim().length >= 15 ? ' đối chiếu với yêu cầu vị trí đang ứng tuyển' : '';
    const qId = 'tailored-proj-' + crypto.createHash('sha1').update(`${industry}|${level}|${p1.title}|${jdText.slice(0, 160)}`).digest('hex').slice(0, 12);

    questions.push({
      id: qId,
      industry,
      level,
      topic: 'tailored-project-deep-dive',
      sourceId: baseBp?.sourceId || 'interviewing-io-transcripts',
      referenceUrl: baseBp?.referenceUrl || 'https://interviewing.io/guides',
      answerType: 'scenario',
      targetProjectTitle: p1.title,
      question: `Trong dự án "${p1.title}"${roleClause}${techClause} trên hồ sơ của bạn${jdClause}: hãy trình bày rõ hạng mục khó nhất do chính tay bạn trực tiếp thiết kế/triển khai, lý do bạn chọn hướng xử lý đó thay vì phương án thay thế, và điểm nghẽn hoặc lỗi thực tế bạn đã phải giải quyết là gì?`,
      keyPoints: [
        `Tách bạch rõ đóng góp cá nhân trực tiếp trong dự án "${p1.title}" thay vì nói chung công sức cả nhóm`,
        `Giải thích cơ chế kỹ thuật/nghiệp vụ${techFocus ? ' gắn với ' + techFocus : ''} và lý do đánh đổi (trade-off) so với phương án khác`,
        'Nêu cách kiểm chứng kết quả thực tế, xử lý lỗi hoặc trường hợp biên (edge case)'
      ],
      redFlags: [
        'Mô tả dự án chung chung như đọc lại tóm tắt CV nhưng không chỉ ra được phần việc cá nhân tự làm',
        'Không giải thích được lý do chọn giải pháp/công nghệ đã nêu trên chính hồ sơ của mình'
      ],
      evidencePrompts: [
        `Ở dự án "${p1.title}", nếu lưu lượng/dữ liệu tăng gấp 10 lần hoặc khâu phụ thuộc gặp sự cố, phần bạn làm sẽ lộ điểm yếu nào trước tiên?`,
        `Bạn đã kiểm tra hoặc đo đạc bằng dữ kiện thực tế nào để chứng minh phần triển khai của mình trong "${p1.title}" đạt yêu cầu?`
      ],
      probingLadder: baseBp?.probingLadder || [],
      answerSample: baseBp?.answerSample || 'Ví dụ giả định để luyện tập: Nêu rõ bài toán của dự án, phần module/đầu việc chính bạn tự phụ trách, lý do chọn giải pháp kỹ thuật/nghiệp vụ dựa trên ràng buộc thực tế, cách xử lý 1 sự cố hoặc trường hợp biên và kết quả kiểm chứng sau bàn giao.'
    });
  }

  if (jdText && jdText.trim().length >= 25) {
    const bp2 = retrievedBlueprints.find(b => b.id !== questions[0]?.sourceId && b.sourceId !== 'connectcv-seed') || retrievedBlueprints[1] || retrievedBlueprints[0];
    if (bp2) {
      const qId2 = 'tailored-jd-' + crypto.createHash('sha1').update(`${industry}|${level}|${jobTitle}|${jdText.slice(0, 240)}`).digest('hex').slice(0, 12);
      questions.push({
        id: qId2,
        industry,
        level,
        topic: 'tailored-jd-competency',
        sourceId: bp2.sourceId || 'tech-interview-handbook',
        referenceUrl: bp2.referenceUrl || 'https://github.com/yangshun/tech-interview-handbook',
        answerType: bp2.answerType || 'scenario',
        question: bp2.question,
        keyPoints: bp2.keyPoints,
        redFlags: bp2.redFlags,
        evidencePrompts: bp2.probingLadder || bp2.evidencePrompts || [],
        probingLadder: bp2.probingLadder || [],
        answerSample: bp2.answerSample
      });
    }
  }

  return {
    selectedProjects: chosenProjects.map(p => ({ title: p.title, matchReason: 'Khớp từ khóa chuyên môn và phạm vi công việc' })),
    questions
  };
}

/**
 * Evaluates ALL candidate projects against the JD using the LLM + retrieved multi-source blueprints,
 * validates strict grounding to prevent hallucination, and caches in the Unified DB.
 */
async function prepareTailoredSessionQuestions({
  industry,
  level,
  jobTitle = '',
  jdText = '',
  candidateProfile = null,
  allowModelCall = true
} = {}) {
  const extracted = extractAllCandidateProjects(candidateProfile);
  const hasRichContext = extracted.projects.length > 0 || (typeof jdText === 'string' && jdText.trim().length >= 30);
  if (!hasRichContext) {
    return { selectedProjects: [], questions: [], fromCache: true };
  }

  const cacheKey = knowledgeDb.buildAdaptationCacheKey({
    industry,
    level,
    jobTitle,
    jdText,
    projects: extracted.projects
  });
  const cached = knowledgeDb.getCachedAdaptation(cacheKey);
  if (cached) {
    return {
      selectedProjects: cached.selectedProjects || [],
      questions: cached.questions || [],
      fromCache: true
    };
  }

  const projectsText = extracted.projects
    .map(p => `${p.title} ${p.role} ${p.technologies.join(' ')} ${p.description}`)
    .join(' ');

  const retrieved = knowledgeDb.retrieveGroundedBlueprints({
    industry,
    level,
    jobTitle,
    jdText,
    projectsText: `${projectsText} ${extracted.skills.join(' ')} ${extracted.experienceSummary}`,
    limit: 5
  });

  const allowedCorpusText = [
    jobTitle,
    jdText,
    projectsText,
    extracted.skills.join(' '),
    extracted.experienceSummary,
    ...retrieved.blueprints.map(b => `${b.question} ${(b.keyPoints || []).join(' ')}`)
  ].join(' ');

  if (allowModelCall) {
    try {
      const promptPayload = {
        jobTitle: cleanStr(jobTitle, 120),
        industry,
        level,
        jdText: cleanStr(jdText, 2400),
        allCandidateProjects: extracted.projects,
        candidateSkills: extracted.skills,
        candidateExperience: extracted.experienceSummary,
        baseBlueprintsFromMultiSourceDb: retrieved.blueprints.slice(0, 4).map(b => ({
          id: b.id,
          sourceId: b.sourceId,
          answerType: b.answerType,
          questionTemplate: b.question,
          keyPointsTemplate: b.keyPoints,
          redFlagsTemplate: b.redFlags,
          probingLadderTemplate: b.probingLadder
        })),
        externalReferenceAnchors: retrieved.references.slice(0, 3)
      };

      const prompt = `Bạn là Principal Interviewer / Bar Raiser thiết kế câu hỏi phỏng vấn thực chiến tiếng Việt.
NHIỆM VỤ:
1. Đọc TOÀN BỘ danh sách dự án của ứng viên (allCandidateProjects) và đối chiếu trực tiếp với JD (jdText) + vị trí "${promptPayload.jobTitle}" (cấp ${level}) để tự đánh giá và chọn ra các dự án bám sát yêu cầu thực tế của JD nhất (không chọn máy móc theo thứ tự).
2. Dựa trên KHUNG CÂU HỎI GỐC từ kho đa nguồn (baseBlueprintsFromMultiSourceDb & externalReferenceAnchors), tinh chỉnh thành tối đa 2 câu hỏi chuyên môn/tình huống sắc bén xoáy thẳng vào dự án đã chọn và yêu cầu cốt lõi của JD.

QUY TẮC CHỐNG ẢO GIÁC BẮT BUỘC:
- TUYỆT ĐỐI KHÔNG nhắc tên công nghệ, framework, công cụ hoặc con số (%) nào KHÔNG xuất hiện trong allCandidateProjects, candidateSkills, jdText hoặc baseBlueprintsFromMultiSourceDb.
- Không đặt câu hỏi đóng Có/Không. Câu hỏi phải buộc ứng viên chứng minh vai trò cá nhân ("tôi trực tiếp làm gì"), cơ chế hoạt động, lý do đánh đổi (trade-off) và cách kiểm chứng lỗi/kết quả.
- Mỗi câu hỏi bắt buộc có 2-3 keyPoints cụ thể, 1-2 redFlags và 2 câu hỏi xoáy kế tiếp (probingLadder).

Trả DUY NHẤT JSON:
{
  "selectedProjects": [{"projectIndex": 1, "title": "...", "matchReason": "..."}],
  "tailoredQuestions": [
    {
      "baseBlueprintId": "...",
      "targetProjectTitle": "...",
      "answerType": "scenario|behavioral|knowledge",
      "question": "...?",
      "keyPoints": ["...", "..."],
      "redFlags": ["..."],
      "probingLadder": ["...?", "...?"],
      "answerSample": "Ví dụ giả định để luyện tập: ..."
    }
  ]
}
DỮ LIỆU:
${JSON.stringify(promptPayload)}`;

      const modelOut = await callGeminiJSON(prompt, 'gemini-3-flash-preview', { timeoutMs: 8500, maxOutputTokens: 950 });
      const rawQs = Array.isArray(modelOut?.tailoredQuestions) ? modelOut.tailoredQuestions.slice(0, 2) : [];
      const validatedQs = [];

      rawQs.forEach((rq, idx) => {
        const check = validateAdaptedQuestionGrounding(rq, allowedCorpusText);
        if (check.valid) {
          const qId = `tailored-llm-${cacheKey.slice(-10)}-${idx + 1}`;
          validatedQs.push({
            id: qId,
            industry,
            level,
            topic: idx === 0 ? 'tailored-project-jd-primary' : 'tailored-project-jd-secondary',
            sourceId: 'multi-source-grounded-llm',
            baseBlueprintId: cleanStr(rq.baseBlueprintId, 80),
            targetProjectTitle: cleanStr(rq.targetProjectTitle, 120),
            answerType: check.cleaned.answerType,
            question: check.cleaned.question,
            keyPoints: check.cleaned.keyPoints,
            redFlags: check.cleaned.redFlags,
            evidencePrompts: check.cleaned.probingLadder,
            probingLadder: check.cleaned.probingLadder,
            answerSample: check.cleaned.answerSample || 'Ví dụ giả định để luyện tập: Nêu rõ bài toán thực tế, phần việc cá nhân trực tiếp đảm nhiệm, lý do chọn giải pháp kèm đánh đổi và cách đo kiểm kết quả.'
          });
        }
      });

      if (validatedQs.length > 0) {
        const selectedProjects = Array.isArray(modelOut?.selectedProjects)
          ? modelOut.selectedProjects.slice(0, 3).map(sp => ({
              title: cleanStr(sp?.title, 120),
              matchReason: cleanStr(sp?.matchReason, 220)
            })).filter(sp => sp.title)
          : [];
        knowledgeDb.saveCachedAdaptation(cacheKey, { industry, level, questions: validatedQs, selectedProjects });
        return { selectedProjects, questions: validatedQs, fromCache: false };
      }
    } catch {
      // Seamless fallback to deterministic blueprint slotting when Gemini is offline or times out
    }
  }

  const det = buildDeterministicGroundedQuestions({
    industry,
    level,
    jobTitle,
    jdText,
    extracted,
    retrievedBlueprints: retrieved.blueprints
  });
  if (det.questions.length > 0) {
    knowledgeDb.saveCachedAdaptation(cacheKey, {
      industry,
      level,
      questions: det.questions,
      selectedProjects: det.selectedProjects
    });
  }
  return { ...det, fromCache: false };
}

module.exports = {
  extractAllCandidateProjects,
  validateAdaptedQuestionGrounding,
  prepareTailoredSessionQuestions
};
