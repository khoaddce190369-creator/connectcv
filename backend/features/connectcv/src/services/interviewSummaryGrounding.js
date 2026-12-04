'use strict';

function summaryVersionError(body) {
  if (body && body.reportVersion !== undefined && body.reportVersion !== 2) {
    return {
      success: false,
      code: 'INTERVIEW_REPORT_CLIENT_OUTDATED',
      message: 'Bản luyện phỏng vấn đã được cập nhật. Hãy lưu hoặc sao chép hội thoại hiện tại trước khi tải lại trang để nhận báo cáo mới.'
    };
  }
  return null;
}

function findSourceQuestion(questionText, questionId, bank, allRecords) {
  if (questionId) {
    const byId = bank.getQuestion(questionId);
    if (byId) return byId;
  }
  const cleanText = String(questionText || '').trim();
  if (!cleanText) return null;
  const exactOrSuffix = allRecords.find(row =>
    cleanText === row.question ||
    cleanText.endsWith(' ' + row.question) ||
    cleanText.endsWith(': ' + row.question) ||
    cleanText.includes(row.question)
  );
  return exactOrSuffix || null;
}

function extractTrailingQuestionSentence(interviewerText) {
  const clean = String(interviewerText || '').trim();
  if (!clean) return '';
  const colonIdx = clean.lastIndexOf('nhé:');
  if (colonIdx !== -1 && colonIdx + 4 < clean.length - 10) {
    return clean.slice(colonIdx + 4).trim();
  }
  const colonIdx2 = clean.lastIndexOf(':');
  if (colonIdx2 !== -1 && colonIdx2 + 1 < clean.length - 12 && clean.slice(colonIdx2 + 1).includes('?')) {
    return clean.slice(colonIdx2 + 1).trim();
  }
  const qMatch = clean.match(/([^.!?]*\?)\s*$/);
  return qMatch?.[1] ? qMatch[1].trim() : clean;
}

function answeredPairs(history) {
  const bank = require('./interviewQuestionBank');
  const records = require('../../assets/interview-bank/seed.json').records;
  const policy = require('./interviewTurnPolicy');
  const { classifyCasualOrNonAnswer } = require('./interviewEvaluationService');
  const pairs = [];
  let question = '';
  let questionId = '';
  let turnIsExplicitFollowUp = false;
  let lastWasTransient = false;

  const answersByQuestionId = new Map();

  for (const turn of history.slice(-60)) {
    if (!turn || typeof turn !== 'object') continue;
    const text = String(turn.message ?? turn.content ?? '').trim();
    if (!text) continue;
    const isInterviewer = turn.role === 'interviewer' || turn.role === 'assistant';
    if (isInterviewer) {
      if (lastWasTransient && question) {
        if (turn.questionId) questionId = turn.questionId;
        lastWasTransient = false;
      } else {
        question = text;
        questionId = turn.questionId || '';
        turnIsExplicitFollowUp = Boolean(
          turn.isFollowUp ||
          /(?:Mình hỏi xoáy|Mình kiểm chứng ngay|Mình dừng lại kiểm chứng|Mình nâng áp lực|Mình đào sâu thêm|Bạn chưa trả lời thẳng vào ý vừa hỏi|Hỏi thẳng vào phần việc|Mình hỏi thẳng vào|Nói rõ hơn về cơ chế)/i.test(text)
        );
      }
    } else if (question) {
      const source = findSourceQuestion(question, questionId, bank, records);
      const intent = policy.detectTurnIntent(text);
      const convClass = classifyCasualOrNonAnswer(text);
      const isConversationalTurn = Boolean(
        turn.isConversational ||
        convClass.kind === 'mic_or_greeting' ||
        convClass.kind === 'clarification_request'
      );
      if (intent.type === 'hint' || isConversationalTurn) {
        lastWasTransient = true;
        continue;
      }
      lastWasTransient = false;

      // Ignore post-completion closing Q&A turns where candidate asks HR a question
      if (!questionId && !source && /(?:câu hỏi cuối cùng trong phiên|phiên phỏng vấn hiện tại đã hoàn thành)/i.test(question)) {
        question = '';
        continue;
      }

      const resolvedQid = source?.id || questionId || '';
      const priorSameQ = resolvedQid ? (answersByQuestionId.get(resolvedQid) || []) : [];
      const isFollowUpTurn = Boolean(turnIsExplicitFollowUp || (resolvedQid && priorSameQ.length > 0));
      const probeQuestionText = isFollowUpTurn ? extractTrailingQuestionSentence(question) : '';

      pairs.push({
        answerId: 'answer-' + (pairs.length + 1),
        question: isFollowUpTurn
          ? `[Hỏi xoáy kiểm chứng] ${probeQuestionText || source?.question || question}`
          : (source?.question || question),
        baseQuestion: source?.question || question,
        candidateAnswer: text,
        isFollowUpTurn,
        previousCandidateAnswers: [...priorSameQ],
        ...(source ? {
          questionId: source.id,
          answerType: source.answerType,
          level: source.level,
          keyPoints: source.keyPoints || [],
          redFlags: source.redFlags || []
        } : (questionId ? { questionId } : {})),
        ...(intent.type !== 'answer' ? { skipped: true } : {})
      });

      if (resolvedQid && intent.type === 'answer') {
        answersByQuestionId.set(resolvedQid, [...priorSameQ, text]);
      }

      question = '';
      questionId = '';
      turnIsExplicitFollowUp = false;
    } else if (pairs.length && !pairs[pairs.length - 1].skipped) {
      pairs[pairs.length - 1].candidateAnswer += '\n' + text;
    }
  }
  return pairs;
}

function groundSummary(result, pairs) {
  if (!pairs.length) throw Error('No answered interview turns');
  const bank = require('./interviewQuestionBank');
  const { groundEvaluation, analyzeAnswerAgainstRubric, computeUnifiedScore, mapScoreToStrictBand } = require('./interviewEvaluationService');
  const rows = Array.isArray(result?.qaBreakdown) ? result.qaBreakdown : [];

  const qaBreakdown = pairs.map(pair => {
    const source = pair.questionId ? bank.getQuestion(pair.questionId) : null;
    const modelMatch = rows.find(row => row && row.answerId === pair.answerId) || null;
    const effectiveLevel = source?.level || pair.level || '';

    if (pair.skipped) {
      return {
        ...pair,
        score: null,
        ratingBand: 'Đã bỏ qua',
        status: 'skipped',
        suggestedStarAnswer: null,
        strengths: [],
        verifiedComponents: [],
        rejectedComponents: source?.keyPoints ? source.keyPoints.map(kp => `Bỏ qua — chưa chứng minh được tiêu chí: ${kp}`) : ['Đã bỏ qua câu hỏi mà chưa đưa ra lập luận'],
        followUpQuestions: [],
        keyPoints: source?.keyPoints || [],
        redFlags: source?.redFlags || [],
        referenceAnswer: source?.answerSample || '',
        critique: source?.keyPoints?.length
          ? `Bạn đã bỏ qua/không trả lời được câu này (bị tính hệ số thiếu hụt trên điểm tổng kết). Khi luyện lại, bắt buộc nắm vững: ${source.keyPoints.join('; ')}.`
          : 'Đã bỏ qua hoặc chưa trả lời được câu hỏi này.'
      };
    }

    if (pair.answerType === 'behavioral') {
      const grounded = groundEvaluation(modelMatch, {
        question: pair.question,
        candidateAnswer: pair.candidateAnswer,
        answerType: 'behavioral',
        level: effectiveLevel,
        keyPoints: source?.keyPoints || [],
        redFlags: source?.redFlags || [],
        referenceAnswer: source?.answerSample || '',
        isFollowUpTurn: Boolean(pair.isFollowUpTurn),
        previousCandidateAnswers: pair.previousCandidateAnswers || []
      });
      return {
        ...pair,
        status: 'evaluated',
        score: grounded.score,
        ratingBand: grounded.ratingBand,
        scoreNote: grounded.scoreNote,
        suggestedStarAnswer: grounded.suggestedStarAnswer,
        verifiedComponents: grounded.verifiedComponents,
        rejectedComponents: grounded.rejectedComponents,
        strengths: grounded.strengths,
        followUpQuestions: grounded.followUpQuestions,
        keyPoints: source?.keyPoints || [],
        redFlags: source?.redFlags || [],
        referenceAnswer: source?.answerSample || grounded.improvedAnswer,
        practiceTask: grounded.practiceTask,
        critique: grounded.critique
      };
    }

    const det = analyzeAnswerAgainstRubric({
      question: pair.question,
      candidateAnswer: pair.candidateAnswer,
      answerType: pair.answerType || 'scenario',
      level: effectiveLevel,
      keyPoints: source?.keyPoints || [],
      redFlags: source?.redFlags || [],
      referenceAnswer: source?.answerSample || '',
      isFollowUpTurn: Boolean(pair.isFollowUpTurn),
      previousCandidateAnswers: pair.previousCandidateAnswers || []
    });
    const isFabricated = Boolean(det.fabricationDetected || modelMatch?.fabricationDetected === true);
    const unifiedScore = computeUnifiedScore(det, modelMatch);
    const unifiedBand = mapScoreToStrictBand(unifiedScore);
    const verifiedOut = (isFabricated || det.redFlagsTriggered?.length > 0) ? [] : det.verifiedComponents;
    const rejectedOut = (isFabricated && !det.fabricationDetected)
      ? ['Dấu hiệu phóng đại thành tích hoặc nêu số liệu thiếu cơ sở kiểm chứng thực tế', ...det.rejectedComponents]
      : det.rejectedComponents;

    return {
      ...pair,
      status: 'evaluated',
      score: unifiedScore,
      ratingBand: unifiedBand,
      scoreNote: 'Chấm nghiêm khắc theo chuẩn BARS: đối chiếu trực tiếp tiêu chí cốt lõi (keyPoints), lỗi loại trực tiếp (redFlags), vai trò cá nhân và độ vững trước câu hỏi xoáy.',
      suggestedStarAnswer: null,
      strengths: (!isFabricated && det.redFlagsTriggered?.length === 0 && unifiedScore >= 6.8) ? verifiedOut.slice(0, 3) : [],
      verifiedComponents: verifiedOut,
      rejectedComponents: rejectedOut,
      followUpQuestions: det.followUpQuestions,
      keyPoints: source?.keyPoints || [],
      redFlags: source?.redFlags || [],
      referenceAnswer: source?.answerSample || '',
      critique: (isFabricated && !det.fabricationDetected)
        ? 'Loại ở vòng kiểm chứng (Red Flag tính khả tín): Câu trả lời nêu số liệu hoặc thành tích thiếu cơ sở kiểm chứng thực tế. Bắt buộc trình bày bằng dự án thật, số liệu nền (baseline) và cách đo cụ thể.'
        : det.critique,
      referenceNotice: 'Đáp án mẫu chỉ dùng để đối chiếu phương pháp lập luận; tuyệt đối không học vẹt số liệu không phải của bạn.'
    };
  });

  const scoredRows = qaBreakdown.filter(row => typeof row.score === 'number' && Number.isFinite(row.score));
  const skippedCount = qaBreakdown.filter(row => row.status === 'skipped').length;

  let overallScore = null;
  if (scoredRows.length > 0) {
    const rawAvg = scoredRows.reduce((sum, row) => sum + row.score, 0) / scoredRows.length;
    // STRICT SKIP PENALTY: ANY skipped question penalizes overall coverage (no longer free when skipping <= 50%!)
    const answeredRatio = scoredRows.length / qaBreakdown.length;
    let adjusted = skippedCount > 0 ? rawAvg * (0.65 + 0.35 * answeredRatio) : rawAvg;
    if (skippedCount >= 2) adjusted = Math.min(adjusted, 6.9);
    overallScore = Math.round(adjusted * 10) / 10;
  }

  const collectedStrengths = [];
  qaBreakdown.forEach((row, idx) => {
    if (typeof row.score === 'number' && row.score >= 6.8 && row.verifiedComponents?.length > 0) {
      collectedStrengths.push(`Lượt ${idx + 1} (${row.score}/10): ${row.verifiedComponents[0]}`);
    }
  });

  const collectedImprovements = [];
  qaBreakdown.forEach((row, idx) => {
    if (row.status === 'skipped') {
      const kp = row.keyPoints?.[0] ? ` (tiêu chí cốt lõi: ${row.keyPoints[0]})` : '';
      collectedImprovements.push(`Lượt ${idx + 1}: Bỏ qua / Chưa trả lời được — cần nắm vững phần kiến thức này${kp}.`);
    } else if (row.rejectedComponents?.length > 0) {
      collectedImprovements.push(`Lượt ${idx + 1} (${row.score}/10): ${row.rejectedComponents[0]}`);
    } else if (row.followUpQuestions?.length > 0 && row.score < 8.4) {
      collectedImprovements.push(`Lượt ${idx + 1}: ${row.followUpQuestions[0]}`);
    }
  });

  let rating = 'Chưa đủ dữ liệu chấm điểm';
  if (overallScore !== null) {
    if (overallScore >= 8.4) rating = 'Xuất sắc (Strong Hire)';
    else if (overallScore >= 7.0) rating = 'Đạt chuẩn tuyển dụng (Hire)';
    else if (overallScore >= 5.8) rating = 'Tạm chấp nhận / Còn lỗ hổng (Borderline)';
    else if (overallScore >= 4.2) rating = 'Chưa đạt vòng lọc (No Hire)';
    else rating = 'Yếu — Loại ngay ở vòng sàng lọc (Strong No Hire)';
  }

  let finalAdvice = '';
  if (overallScore === null) {
    finalAdvice = 'Bạn đã bỏ qua toàn bộ câu hỏi nên hệ thống không cấp điểm. Hãy nghiên cứu kỹ các tiêu chí ăn điểm và đáp án mẫu bên dưới trước khi mở phiên phỏng vấn lại.';
  } else if (overallScore < 5.0) {
    finalAdvice = 'Đánh giá thẳng thắn từ Hội đồng tuyển dụng: Với phong độ hiện tại, bạn sẽ bị loại ngay từ vòng đầu vì câu trả lời sáo rỗng, thiếu bằng chứng cá nhân hoặc hổng cơ chế nền tảng. Hãy loại bỏ hoàn toàn kiểu trả lời cảm tính/"nhóm em làm", tập giải thích rõ: Nguyên nhân gốc → Chính tay bạn làm bước gì → Đánh đổi rủi ro → Số liệu kiểm chứng trước/sau.';
  } else if (overallScore < 7.0) {
    finalAdvice = 'Đánh giá thẳng thắn: Bạn mới dừng ở mức kể lại bề mặt công việc (Borderline / Leaning No Hire). Khi bị xoáy sâu vào đánh đổi kỹ thuật, trường hợp biên hoặc bằng chứng số liệu nền (baseline), lập luận còn lỏng. Hãy rà lại toàn bộ các lỗi bị trừ điểm ở từng lượt bên dưới để nâng lên chuẩn Đạt (7.0+).';
  } else {
    finalAdvice = 'Bạn đạt ngưỡng tuyển dụng (Hire) nhờ chứng minh được hành động cá nhân, cơ chế thực thi và giữ được lập luận khi bị hỏi xoáy. Để chinh phục hội đồng khó tính nhất (Bar Raiser), hãy chuẩn bị sẵn số liệu phân vị/baseline và phương án dự phòng khi hệ thống lỗi cho mọi dự án trên CV/Portfolio.';
  }

  return {
    qaBreakdown,
    overallScore,
    scoreNote: 'Chấm nghiêm khắc theo thang BARS (Google re:Work & Tech Interview Handbook): khóa trần điểm khi thiếu Action/Result cá nhân, trừ điểm trực tiếp khi mắc Red Flag hoặc bỏ qua câu hỏi.',
    strengths: collectedStrengths.slice(0, 6),
    improvements: collectedImprovements.slice(0, 8),
    finalAdvice,
    rating,
    summary: overallScore === null
      ? `Phiên gồm ${pairs.length} lượt hỏi và cả ${skippedCount} lượt đều bị bỏ qua/chưa trả lời, hệ thống giữ trạng thái chưa chấm điểm.`
      : `Đã chấm nghiêm khắc ${scoredRows.length}/${pairs.length} lượt trả lời thực tế${skippedCount ? ` (khấu trừ tỷ lệ do bỏ qua ${skippedCount} câu)` : ''}, điểm tổng kết đạt ${overallScore}/10 — ${rating}.`
  };
}

function needsModel(pair) {
  return !pair.skipped;
}

module.exports = { answeredPairs, groundSummary, summaryVersionError, needsModel };
