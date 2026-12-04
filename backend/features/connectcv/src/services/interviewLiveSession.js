'use strict';

const Joi = require('joi');
const bank = require('./interviewQuestionBank');
const policy = require('./interviewTurnPolicy');
const knowledgeDb = require('./interviewKnowledgeDb');

const ALLOWED_LEVEL_INPUTS = ['intern', 'fresher', 'junior', 'middle', 'senior', 'lead'];

const historyItem = Joi.object({
  role: Joi.string().valid('interviewer', 'candidate', 'assistant', 'user').required(),
  message: Joi.string().allow('').max(4000),
  content: Joi.string().allow('').max(4000),
  questionId: Joi.string().allow(null, '').max(120),
  isFollowUp: Joi.boolean().optional(),
  isConversational: Joi.boolean().optional(),
  probeQuestion: Joi.string().allow(null, '').max(600).optional()
}).or('message', 'content');

const schema = Joi.object({
  action: Joi.string().valid('start', 'reply', 'skip', 'hint', 'ask_hr'),
  jobTitle: Joi.string().allow('').max(150).default(''),
  industry: Joi.string().allow('').max(70),
  level: Joi.string().allow('').max(60),
  message: Joi.string().allow('').max(3000),
  userMessage: Joi.string().allow('').max(3000),
  jdText: Joi.string().allow('').max(5000).default(''),
  candidateProfile: Joi.alternatives().try(Joi.string().allow('').max(8000), Joi.object()).optional(),
  history: Joi.array().items(historyItem).max(120),
  conversationHistory: Joi.array().items(historyItem).max(120),
  currentQuestionId: Joi.string().allow(null, '').max(120),
  activeProbeQuestion: Joi.string().allow(null, '').max(600).default(''),
  askedQuestionIds: Joi.array().items(Joi.string().max(120)).max(1000).default([]),
  tailoredQuestionIds: Joi.array().items(Joi.string().max(120)).max(20).default([]),
  skippedTopics: Joi.array().items(Joi.string().max(80)).max(1000).default([]),
  followUpDepth: Joi.number().integer().min(0).max(3).default(0),
  consecutiveSkips: Joi.number().integer().min(0).max(50).default(0),
  maxQuestions: Joi.number().integer().min(3).max(30).optional(),
  allowFreeformQuestion: Joi.boolean().default(false)
}).required();

function allowedIndustriesSummary() {
  return bank.catalog().industries.map(row => ({ id: row.id, label: row.label }));
}

function invalid(field, message, extra = {}) {
  return {
    success: false,
    code: 'INTERVIEW_INPUT_INVALID',
    message,
    fieldErrors: { [field]: message },
    ...extra
  };
}

function computeStageAndPhase({ isStart, isFollowUp, isHint, complete, askedCount, totalTargetQuestions }) {
  if (complete) return { stage: 4, interviewPhase: 'completed' };
  if (isStart || askedCount <= 1) return { stage: 1, interviewPhase: 'opening' };
  if (isHint) return { stage: askedCount <= 3 ? 2 : 3, interviewPhase: 'coaching_hint' };
  if (isFollowUp) return { stage: askedCount <= 3 ? 2 : 3, interviewPhase: 'follow_up' };
  const total = Math.max(5, totalTargetQuestions || 13);
  const ratio = askedCount / total;
  if (ratio <= 0.45 || askedCount <= 3) return { stage: 2, interviewPhase: 'technical' };
  if (ratio < 0.88) return { stage: 3, interviewPhase: 'behavioral_scenario' };
  return { stage: 4, interviewPhase: 'closing' };
}

function pickPendingTailoredQuestion(tailoredIds, excludedSet) {
  if (!Array.isArray(tailoredIds) || !tailoredIds.length) return null;
  for (const tid of tailoredIds) {
    if (!tid || excludedSet.has(tid)) continue;
    const found = knowledgeDb.getAnyQuestionById(tid);
    if (found) return found;
  }
  return null;
}

function prepareLiveInput(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { error: invalid('body', 'Dữ liệu yêu cầu phỏng vấn không hợp lệ.') };
  }

  for (const msgKey of ['message', 'userMessage']) {
    if (typeof body[msgKey] === 'string' && body[msgKey].length > 3000) {
      return { error: invalid('message', `Câu trả lời quá dài (${body[msgKey].length}/3.000 ký tự). Vui lòng tóm gọn dưới 3.000 ký tự.`) };
    }
  }
  if (body.action !== undefined && !['start', 'reply', 'skip', 'hint', 'ask_hr'].includes(String(body.action))) {
    return {
      error: invalid('action', 'Hành động (action) không hợp lệ. Chỉ hỗ trợ: start, reply, skip, hint, ask_hr.', {
        allowedActions: ['start', 'reply', 'skip', 'hint', 'ask_hr']
      })
    };
  }

  const checked = schema.validate(body, { abortEarly: false, stripUnknown: true });
  if (checked.error) {
    const firstField = String(checked.error.details[0]?.path?.[0] || 'message');
    return { error: invalid(firstField, 'Kiểm tra câu trả lời, ngành nghề, cấp độ và lịch sử phỏng vấn.') };
  }

  const value = checked.value;
  let requestedLevelRaw = value.level;
  if (requestedLevelRaw === undefined || requestedLevelRaw === null) {
    requestedLevelRaw = 'fresher';
  } else if (typeof requestedLevelRaw === 'string' && requestedLevelRaw.trim() === '') {
    return {
      error: invalid('level', 'Cấp độ ứng tuyển không được để trống. Chọn: Intern, Fresher, Junior, Middle, Senior hoặc Lead.', {
        allowedLevels: ALLOWED_LEVEL_INPUTS
      })
    };
  }
  const requestedNorm = String(requestedLevelRaw).trim().toLowerCase();
  const normalizedLevel = bank.normalizeLevel(requestedLevelRaw);
  if (!normalizedLevel) {
    return {
      error: invalid('level', `Cấp độ "${String(requestedLevelRaw).slice(0, 40)}" không hợp lệ. Vui lòng chọn: Intern, Fresher, Junior, Middle, Senior hoặc Lead.`, {
        allowedLevels: ALLOWED_LEVEL_INPUTS
      })
    };
  }
  value.requestedLevel = /^(?:intern|internship|thực tập|thuc tap|sinh viên|sinh vien)/i.test(requestedNorm) ? 'intern' : normalizedLevel;
  value.level = normalizedLevel;

  const hasExplicitHistoryProp = Array.isArray(body.history) || Array.isArray(body.conversationHistory);
  const history = value.history || value.conversationHistory || [];
  const answer = (value.userMessage || value.message || '').trim();
  value.action = value.action || (!answer && !history.length ? 'start' : 'reply');

  const rawIndustry = typeof value.industry === 'string' ? value.industry.trim() : '';
  if (rawIndustry && !bank.normalizeIndustry(rawIndustry)) {
    return {
      error: invalid('industry', 'Ngành nghề đã chọn không nằm trong danh mục hỗ trợ. Vui lòng chọn một ngành hợp lệ.', {
        allowedIndustries: allowedIndustriesSummary()
      })
    };
  }
  value.industry = bank.resolveIndustryFromContext({
    industry: rawIndustry,
    jobTitle: value.jobTitle,
    jdText: value.jdText,
    candidateProfile: value.candidateProfile,
    allowRefinement: value.action === 'start'
  });
  const sectors = bank.catalog().industries;
  if (!value.industry || !sectors.some(s => s.id === value.industry)) {
    return {
      error: invalid('industry', 'Chưa nhận diện được ngành nghề từ chức danh này. Vui lòng chọn Ngành nghề phù hợp hoặc bổ sung mô tả công việc (JD).', {
        allowedIndustries: allowedIndustriesSummary()
      })
    };
  }

  const totalBankQuestions = bank.pairRows(value.industry, value.level).length;
  const effectiveMaxQuestions = (typeof value.maxQuestions === 'number' && value.maxQuestions > 0)
    ? Math.min(value.maxQuestions, totalBankQuestions + (value.tailoredQuestionIds?.length || 0))
    : totalBankQuestions + (value.tailoredQuestionIds?.length || 0);

  const preAskedIds = new Set(value.action === 'start' ? [] : value.askedQuestionIds);
  for (const h of value.action === 'start' ? [] : history) {
    if (h.questionId) preAskedIds.add(h.questionId);
  }
  const last = [...history].reverse().find(h => ['interviewer', 'assistant'].includes(h.role));
  const lastInterviewerText = String(last?.message || last?.content || '');

  // Closing Q&A ("ask_hr") or candidate asking a question right after sessionComplete!
  const isPostCompleteCandidateQuestion = value.action === 'ask_hr' || (
    value.action === 'reply' &&
    !value.currentQuestionId &&
    history.length >= 2 &&
    /\?|bao nhiêu|như thế nào|ra sao|lộ trình|văn hóa|đãi ngộ|lương|team|kỳ vọng/i.test(answer) &&
    /(?:câu hỏi cuối cùng|phiên phỏng vấn hiện tại đã hoàn thành)/i.test(lastInterviewerText)
  );

  if (isPostCompleteCandidateQuestion && answer) {
    value.message = answer;
    value.history = history;
    return {
      value,
      plan: {
        current: null,
        next: null,
        intent: { type: 'ask_hr', reason: 'closing_candidate_qa' },
        closingQa: true,
        alreadyCompleted: false,
        allowFollowUp: false,
        consecutiveSkips: value.consecutiveSkips || 0,
        difficultyAdjusted: false,
        totalBankQuestions: effectiveMaxQuestions,
        question: '',
        askedQuestionIds: [...preAskedIds],
        tailoredQuestionIds: value.tailoredQuestionIds || [],
        skippedTopics: [...(value.skippedTopics || [])],
        local: false
      }
    };
  }

  const sessionAlreadyEnded = value.action !== 'start' && !value.currentQuestionId && (
    (effectiveMaxQuestions > 0 && preAskedIds.size >= effectiveMaxQuestions) ||
    (history.length >= 2 && /(?:câu hỏi cuối cùng của phiên|câu hỏi cuối cùng trong phiên|phiên phỏng vấn hiện tại đã hoàn thành)/i.test(lastInterviewerText))
  );

  if (sessionAlreadyEnded) {
    value.message = answer;
    value.history = history;
    return {
      value,
      plan: {
        current: null,
        next: null,
        intent: { type: 'complete', reason: 'session_already_completed' },
        alreadyCompleted: true,
        allowFollowUp: false,
        consecutiveSkips: value.consecutiveSkips || 0,
        difficultyAdjusted: false,
        totalBankQuestions: effectiveMaxQuestions,
        question: '',
        askedQuestionIds: [...preAskedIds],
        tailoredQuestionIds: value.tailoredQuestionIds || [],
        skippedTopics: [...(value.skippedTopics || [])],
        local: true
      }
    };
  }

  if (value.action !== 'start') {
    if (!hasExplicitHistoryProp || history.length === 0) {
      return { error: invalid('history', 'Thiếu lịch sử hội thoại phỏng vấn (history). Hãy bắt đầu phiên phỏng vấn trước.') };
    }
    if (!value.currentQuestionId && !value.allowFreeformQuestion) {
      return { error: invalid('currentQuestionId', 'Thiếu mã câu hỏi hiện tại (currentQuestionId). Hãy gửi kèm câu hỏi đang trả lời.') };
    }
  }

  if (value.action === 'reply' && !answer) {
    return { error: invalid('message', 'Vui lòng nhập câu trả lời, bấm "Gợi ý trả lời" hoặc bấm "Bỏ qua câu này".') };
  }

  const current = value.currentQuestionId ? bank.getQuestion(value.currentQuestionId) : null;
  if (value.currentQuestionId && (!current || (current.industry !== value.industry && !(Array.isArray(current.applicableIndustries) && (current.applicableIndustries.includes(value.industry) || current.applicableIndustries.includes('all')))))) {
    return { error: invalid('currentQuestionId', 'Câu hỏi không thuộc ngành của phiên hiện tại. Hãy bắt đầu lại phiên.') };
  }
  if (value.action !== 'start' && !current && !last) {
    return { error: invalid('history', 'Chưa có câu hỏi để đánh giá. Hãy bắt đầu phiên trước.') };
  }

  const ids = new Set(preAskedIds);
  if (current) ids.add(current.id);

  let intent;
  if (value.action === 'skip') intent = { type: 'skip', reason: 'explicit_action_skip' };
  else if (value.action === 'hint') intent = { type: 'hint', reason: 'explicit_action_hint' };
  else intent = policy.detectTurnIntent(answer);

  const isSkipOrNoAnswer = intent.type === 'skip' || intent.type === 'no_answer';
  const nextConsecutiveSkips = value.action === 'start' ? 0 : (isSkipOrNoAnswer ? (value.consecutiveSkips || 0) + 1 : 0);

  const skippedTopics = new Set(value.action === 'start' ? [] : value.skippedTopics);
  if (current && isSkipOrNoAnswer) skippedTopics.add(current.topic);

  const LEVEL_LADDER = ['fresher', 'junior', 'middle', 'senior', 'lead'];
  let next = null;
  let difficultyAdjusted = false;

  if (intent.type === 'hint') {
    next = current;
  } else if (value.action === 'start' || ids.size < effectiveMaxQuestions) {
    // Prioritize grounded tailored Project/JD questions right in Stage 2 (after opening-self-intro) when not stepping down after consecutive skips!
    if (value.action !== 'start' && nextConsecutiveSkips < 2 && ids.size >= 1) {
      next = pickPendingTailoredQuestion(value.tailoredQuestionIds, ids);
    }

    if (!next && nextConsecutiveSkips >= 2) {
      const baseIdx = Math.max(0, LEVEL_LADDER.indexOf(value.level));
      const stepOffset = nextConsecutiveSkips >= 3 ? 2 : 1;
      const targetIdx = Math.max(0, baseIdx - stepOffset);
      for (let idx = targetIdx; idx <= baseIdx && !next; idx++) {
        next = bank.selectQuestion({
          industry: value.industry,
          level: LEVEL_LADDER[idx],
          excludeIds: [...ids],
          excludeTopics: [...skippedTopics, ...(current ? [current.topic] : [])],
          jobTitle: value.jobTitle,
          jdText: value.jdText,
          candidateProfile: value.candidateProfile,
          preferFoundational: true
        });
      }
      difficultyAdjusted = Boolean(next && (next.level !== value.level || nextConsecutiveSkips >= 2));
    }

    if (!next) {
      next = bank.selectQuestion({
        industry: value.industry,
        level: value.level,
        excludeIds: [...ids],
        excludeTopics: [...skippedTopics, ...(current ? [current.topic] : [])],
        jobTitle: value.jobTitle,
        jdText: value.jdText,
        candidateProfile: value.candidateProfile
      });
    }
  }

  // Multi-turn Laddering Probing enabled up to depth < 3!
  const allowFollowUp = Boolean(
    value.action === 'reply' &&
    intent.type === 'answer' &&
    current &&
    (value.followUpDepth || 0) < 3 &&
    answer.length >= 14
  );

  // Extract active probe question from last interviewer turn if followUpDepth > 0
  let resolvedActiveProbe = value.activeProbeQuestion || '';
  if (!resolvedActiveProbe && (value.followUpDepth || 0) > 0 && lastInterviewerText) {
    const m = lastInterviewerText.match(/([^.!?]*\?)\s*$/);
    if (m?.[1]) resolvedActiveProbe = m[1].trim();
  }

  value.message = answer;
  value.history = history;
  value.activeProbeQuestion = resolvedActiveProbe;
  return {
    value,
    plan: {
      current,
      next,
      intent,
      alreadyCompleted: false,
      closingQa: false,
      allowFollowUp,
      consecutiveSkips: nextConsecutiveSkips,
      difficultyAdjusted,
      totalBankQuestions: effectiveMaxQuestions,
      question: current?.question || (last?.message || last?.content || '').slice(0, 1500),
      askedQuestionIds: [...ids],
      tailoredQuestionIds: value.tailoredQuestionIds || [],
      skippedTopics: [...skippedTopics],
      local: (value.action === 'start' && !value.jdText && !value.candidateProfile) || (value.action !== 'start' && intent.type !== 'answer' && !isPostCompleteCandidateQuestion)
    }
  };
}

function questionView(q) {
  return q ? {
    id: q.id,
    question: q.question,
    topic: q.topic,
    industry: q.industry,
    level: q.level,
    answerType: q.answerType,
    sourceId: q.sourceId || 'connectcv-seed',
    targetProjectTitle: q.targetProjectTitle || undefined
  } : null;
}

function decorateTurn(data, input, plan) {
  const isStart = input.action === 'start';
  const isHint = plan.intent?.type === 'hint' || data?.decision === 'hint';
  const levelNote = input.requestedLevel === 'intern' ? 'Cấp độ Intern sử dụng bộ câu hỏi nền tảng Fresher.' : undefined;
  const tailoredIds = plan.tailoredQuestionIds || input.tailoredQuestionIds || [];

  if (plan.closingQa) {
    return {
      ...data,
      stage: 4,
      interviewPhase: 'completed',
      currentQuestion: null,
      askedQuestionIds: plan.askedQuestionIds,
      tailoredQuestionIds: tailoredIds,
      skippedTopics: plan.skippedTopics,
      followUpDepth: 0,
      consecutiveSkips: plan.consecutiveSkips || 0,
      sessionComplete: true,
      industry: input.industry,
      level: input.level,
      requestedLevel: input.requestedLevel || input.level,
      ...(levelNote ? { levelNote } : {}),
      totalQuestionsInBank: plan.totalBankQuestions,
      bankStatus: 'multi_source_grounded',
      assessmentNotice: 'Phỏng vấn nghiêm khắc theo chuẩn BARS (Google re:Work & Tech Interview Handbook) · Có hỏi xoáy kiểm chứng đa lượt.'
    };
  }

  const isConversational = data?.decision === 'conversational';
  if ((data && data.isFollowUp && plan.current) || ((isHint || isConversational) && plan.current)) {
    const cur = questionView(plan.current);
    const askedList = [...new Set([...plan.askedQuestionIds, cur.id])].slice(-1000);
    const stageInfo = computeStageAndPhase({
      isStart: false,
      isFollowUp: !isHint && !isConversational,
      isHint: isHint || isConversational,
      complete: false,
      askedCount: askedList.length,
      totalTargetQuestions: plan.totalBankQuestions
    });
    return {
      ...data,
      stage: stageInfo.stage,
      interviewPhase: data?.interviewPhase || stageInfo.interviewPhase,
      currentQuestion: cur,
      activeProbeQuestion: (!isHint && !isConversational) ? (data?.followUpQuestion || '') : (input.activeProbeQuestion || ''),
      askedQuestionIds: askedList,
      tailoredQuestionIds: tailoredIds,
      skippedTopics: plan.skippedTopics,
      followUpDepth: (isHint || isConversational) ? (input.followUpDepth || 0) : Math.min(3, (input.followUpDepth || 0) + 1),
      consecutiveSkips: plan.consecutiveSkips || 0,
      sessionComplete: false,
      industry: input.industry,
      level: input.level,
      requestedLevel: input.requestedLevel || input.level,
      ...(levelNote ? { levelNote } : {}),
      totalQuestionsInBank: plan.totalBankQuestions,
      bankStatus: 'multi_source_grounded',
      assessmentNotice: 'Phỏng vấn nghiêm khắc theo chuẩn BARS (Google re:Work & Tech Interview Handbook) · Có hỏi xoáy kiểm chứng đa lượt.'
    };
  }

  const next = questionView(plan.next);
  const complete = !next;
  const askedList = [...new Set([...plan.askedQuestionIds, ...(next ? [next.id] : [])])].slice(-1000);
  const stageInfo = computeStageAndPhase({
    isStart,
    isFollowUp: false,
    isHint: false,
    complete,
    askedCount: askedList.length,
    totalTargetQuestions: plan.totalBankQuestions
  });
  return {
    ...data,
    stage: stageInfo.stage,
    interviewPhase: complete ? 'completed' : stageInfo.interviewPhase,
    currentQuestion: next,
    activeProbeQuestion: '',
    askedQuestionIds: askedList,
    tailoredQuestionIds: tailoredIds,
    selectedProjects: plan.selectedProjects || undefined,
    skippedTopics: plan.skippedTopics,
    followUpDepth: 0,
    consecutiveSkips: plan.consecutiveSkips || 0,
    difficultyAdjusted: Boolean(plan.difficultyAdjusted),
    effectiveQuestionLevel: next?.level || input.level,
    sessionComplete: complete,
    industry: input.industry,
    level: input.level,
    requestedLevel: input.requestedLevel || input.level,
    ...(levelNote ? { levelNote } : {}),
    totalQuestionsInBank: plan.totalBankQuestions,
    bankStatus: 'multi_source_grounded',
    assessmentNotice: 'Phỏng vấn nghiêm khắc theo chuẩn BARS (Google re:Work & Tech Interview Handbook) · Có hỏi xoáy kiểm chứng đa lượt.'
  };
}

module.exports = { prepareLiveInput, decorateTurn, questionView, allowedIndustriesSummary };
