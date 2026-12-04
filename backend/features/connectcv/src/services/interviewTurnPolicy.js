'use strict';

const { analyzeAnswerAgainstRubric, computeUnifiedScore, classifyCasualOrNonAnswer } = require('./interviewEvaluationService');
const knowledgeDb = require('./interviewKnowledgeDb');

const normalize = value => String(value || '').normalize('NFKC').replace(/\s+/gu, ' ').trim();
const fold = value => normalize(value).normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').toLowerCase();
const matchKey = value => normalize(value).replace(/[.!?;,]+$/gu, '').toLowerCase();

const BANNED_FLATTERY_RE = /(?:rất logic|hoàn hảo|tuyệt vời|xuất sắc|trả lời tốt|trả lời rất tốt|rất tốt!|quá đỉnh|ấn tượng tuyệt đối|rất thuyết phục!)/i;

function summarizeSampleForSpeech(sampleText, maxLen = 220) {
  const clean = normalize(String(sampleText || ''))
    .replace(/^ví dụ giả định(?:\s+để\s+luyện\s+tập)?\s*:\s*/i, '')
    .replace(/\s*\(điều chỉnh độ sâu[^)]*\)\.?$/i, '')
    .replace(/\[(?:S|T|A|R)\]|\((?:S|T|A|R)\)/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return '';
  if (clean.length <= maxLen) return clean;
  const sentences = clean.split(/(?<=[.!?])\s+/);
  if (sentences[0] && sentences[0].length <= maxLen) {
    if (sentences[1] && (sentences[0].length + 1 + sentences[1].length) <= maxLen) {
      return `${sentences[0]} ${sentences[1]}`;
    }
    return sentences[0];
  }
  return clean.slice(0, maxLen - 1).replace(/\s+\S*$/, '') + '…';
}

function detectTurnIntent(candidateAnswer) {
  const rawFolded = fold(candidateAnswer);
  const text = rawFolded.replace(/^\[+\s*|\s*\]+$/g, '').trim();
  if (!text || text.length > 450) return { type: 'answer', reason: 'no_explicit_request' };

  if (/^bo qua cau hoi nay\b/u.test(text)) {
    return { type: 'skip', reason: 'explicit_skip_request' };
  }
  if (/^(?:em\s+)?xin goi y huong tra loi\b/u.test(text)) {
    return { type: 'hint', reason: 'explicit_hint_request' };
  }

  // Retrospective storytelling ("trước đây em chưa biết X nên em đã tự học...") is an ANSWER, not skipping
  if (/^["'“‘«]/u.test(text) || /\b(truoc day|truoc kia|luc truoc|ban dau|hoi do|previously|at first|used to)\b/u.test(text)) {
    return { type: 'answer', reason: 'quoted_or_retrospective' };
  }

  const hintRe = /\b(?:cho\s+(?:em|toi|minh)\s+(?:xin\s+)?goi\s+y|xin\s+goi\s+y|goi\s+y\s+giup|co\s+the\s+goi\s+y|huong\s+dan\s+(?:giup|cach\s+tra\s+loi)|cau\s+nay\s+tra\s+loi\s+sao|give\s+me\s+a\s+hint|can\s+i\s+get\s+a\s+hint|^hint$|^help(?:\s+me)?$)\b/u;
  if (hintRe.test(text) && text.length <= 220) {
    return { type: 'hint', reason: 'explicit_hint_request' };
  }

  const intro = '(?:(?:da|vang|xin loi|sorry|well|thuc ra|that ra|thu that|noi that(?: la| ma noi)?|that long(?: ma noi)?|thanh that ma noi)[,!. ]+)*';
  const speaker = '(?:(?:em|toi|minh|tui|i|we)\\s+)?';
  const politeEnd = '(?:[,.!? ]*(?:a|nhe|nha|voi|giup (?:em|toi|minh)|di|duoc khong|please|chi|anh|oi))*[.!? ]*';

  const command = '(?:bo qua(?: cau(?: hoi)?(?: nay)?)?|xin(?: phep)? bo qua|chuyen(?: sang)?(?: cau(?: hoi)?| chu de)(?: khac| tiep theo| moi)|doi(?: sang)? cau(?: hoi)? khac|qua cau(?: hoi)? (?:khac|tiep theo)|cau(?: hoi)? (?:khac|tiep theo)(?: di)?|skip(?: this)?(?: question)?|move (?:on|to (?:another|the next) question)|next question|pass)';
  const skip = new RegExp('^' + intro + '(?:(?:cho|xin|vui long|hay|please|can we|could we)\\s+)?' + speaker + '(?:(?:muon|xin(?: phep)?|cho|duoc|phep|want to|would like to)\\s+)?' + command + politeEnd + '$');
  if (skip.test(text)) return { type: 'skip', reason: 'explicit_skip_request' };

  const flexibleSkipRe = /\b(?:xin\s+(?:phep\s+)?(?:bo\s+qua|pass)|cho\s+(?:em|toi|minh)\s+(?:skip|bo\s+qua|xin\s+pass)|chuyen\s+(?:sang\s+)?cau\s+(?:khac|tiep)|hoi\s+cau\s+khac\s+di|sang\s+cau\s+tiep\s+giup)\b/u;
  if (flexibleSkipRe.test(text) && text.length <= 160 && !/\b(?:nhung|tuy nhien)\s+(?:em|toi|minh)\s+(?:da|co|tung)\b/u.test(text)) {
    return { type: 'skip', reason: 'explicit_skip_request' };
  }

  const directMoveOn = new RegExp('^' + intro + '(?:em|toi|minh|i|we)\\b.{0,220}\\b(?:xin (?:qua|chuyen sang) cau khac|cho (?:em|toi|minh) (?:qua|chuyen sang) cau khac|bo qua cau nay|can we move on|could we move on)' + politeEnd + '$');
  if (directMoveOn.test(text)) return { type: 'skip', reason: 'explicit_skip_request' };

  const questionLead = '(?:(?:cau(?: hoi)?(?: nay)?|cai nay|phan nay|chi tiet nay|co che nay|noi dung nay|mang nay|viec nay|case nay)\\s+)?';
  const surrender = new RegExp('^' + intro + questionLead + speaker + '(?:chiu|bo tay|kho qua(?: em chua tra loi duoc)?|bi qua)(?: roi| thoi| mat roi)?(?:[.!?, ]*(?:cau khac di|chuyen cau khac|a|nhe|nha))*[.!? ]*$');
  if (surrender.test(text)) return { type: 'no_answer', reason: 'explicit_no_answer' };

  // Broad natural admission of not knowing / having no real experience when short and lacking technical execution answer
  const honestUnknownCore = /\b(?:(?:em|toi|minh)\s+)?(?:chua\s+(?:tung\s+|bao\s+gio\s+(?:(?:em|toi|minh)\s+)?)?(?:lam(?:\s+qua)?|va\s+cham|dung\s+toi|hoc\s+toi|co\s+(?:kinh\s+nghiem|trai\s+nghiem)|biet)|(?:chua|khong)\s+(?:biet|nam\s+chac|tra\s+loi\s+duoc|dam\s+bia)|bo\s+tay|em\s+chiu)\b/u;
  const hasRealAnswerSubstance = /\b(?:em\s+da\s+(?:cau\s+hinh|viet|trien\s+khai|tao|xay|kiem\s+tra|toi\s+uu|chay)|quy\s+trinh|redis|sql|wazuh|burp|figma)\b/u;
  if (honestUnknownCore.test(text) && text.length <= 160 && !hasRealAnswerSubstance.test(text)) {
    return { type: 'no_answer', reason: 'explicit_no_answer' };
  }

  const unknownVi = new RegExp(
    '^' + intro + questionLead + speaker +
    '(?:(?:hien tai|thuc su|that su|thuc ra|van|cung)\\s+)?' +
    '(?:khong|chua)\\s+' +
    '(?:biet|ro|hieu|nho|nam (?:ro|duoc|chac|sau)|tra loi duoc|co (?:cau tra loi|kien thuc|kinh nghiem|trai nghiem)|tung (?:lam|thuc hien|va cham|tiep xuc|gap|trai qua|trien khai|cau hinh)|lam (?:qua|truc tiep|toi)|va cham)' +
    '(?:\\b|[.!?,])'
  );
  const unknownEn = new RegExp(
    '^' + intro + '(?:(?:i|we)\\s+)?' +
    '(?:don[’\u0027]?t know|do not know|am not sure|have no (?:idea|answer|experience)|have never (?:done|worked on|used)|never did this|can[’\u0027]?t answer|cannot answer)' +
    '(?:\\b|[.!?,])'
  );
  const admission = unknownVi.exec(text) || unknownEn.exec(text);
  if (admission) {
    const tail = text.slice(admission[0].length).trim();
    const scopeOnly = /^(?:(?:ve\s+|sau\s+ve\s+)?(?:cau(?: hoi)?(?: nay)?|cai nay|phan nay|chi tiet nay|co che nay|noi dung nay|viec nay|mang nay|truong hop nay|truc tiep|tra loi(?: cau(?: hoi)?(?: nay)?)?|dap an(?: cau nay)?|bao gio|the answer|this(?: question| task| part)?|that)(?:\s+))?(?:(?:a|nhe|nha|roi|thoi|lam|duoc|dau|bao gio|yet|before)\s*)*[.!? ]*$/u;
    if (scopeOnly.test(tail.replace(/[.!?]+$/u, '').trim() + ' ')) return { type: 'no_answer', reason: 'explicit_no_answer' };
    const moveRequest = /(?:^|[,;.!?]\s*|\b(?:nhung|nen|but|so)\s+)(?:(?:mong|xin|cho|vui long|please)\s+)?(?:(?:anh chi|anh|chi|ban|em|toi|minh)\s+)?(?:chuyen sang cau khac|chuyen cau khac|bo qua(?: cau nay)?|qua cau khac|cau khac di|skip(?: this question)?|next question|can we move on|could we move on)\b/u;
    if (moveRequest.test(tail)) return { type: 'no_answer', reason: 'explicit_no_answer_with_move_request' };
  }

  // Catch natural mid-sentence admission during probing ("Phần này thực ra bạn senior làm nên em chưa từng tự làm và không rõ...")
  const midSentenceAdmission = /\b(?:(?:ban\s+(?:senior|khac|backend|frontend|lead|team)|dong nghiep)\s+(?:lam|phu trach|xu ly)\s+(?:nen|chu)|(?:em|toi|minh)\s+(?:chua tung|chua bao gio|khong duoc)\s+(?:tu\s+)?(?:lam|trien khai|cau hinh|xu ly)(?:\s+truc tiep)?)\b/u.test(text) &&
    /\b(?:khong biet|khong ro|chua ro|khong nho|chua tung|chua lam|khong nam)\b/u.test(text);
  if (midSentenceAdmission && text.length <= 260 && !/\b(?:nhung sau do|sau do em da|em da tu hoc va|nen em giai quyet)\b/u.test(text)) {
    return { type: 'no_answer', reason: 'explicit_no_answer' };
  }

  return { type: 'answer', reason: 'no_explicit_request' };
}

function extractSameQuestionChain(history, currentQuestionId, currentCandidateAnswer) {
  const previousAnswers = [];
  const previousProbes = [];
  if (!Array.isArray(history) || !currentQuestionId) {
    return { previousAnswers, previousProbes };
  }
  let inChain = false;
  const sliced = history.slice(-16);
  for (let i = 0; i < sliced.length; i++) {
    const h = sliced[i];
    if (!h) continue;
    const isInt = h.role === 'interviewer' || h.role === 'assistant';
    const text = normalize(h.message || h.content || '');
    if (isInt) {
      if (h.questionId === currentQuestionId) {
        inChain = true;
        const qMatch = text.match(/([^.!?]*\?)\s*$/);
        if (qMatch?.[1]) previousProbes.push(qMatch[1].trim());
      } else if (h.questionId && h.questionId !== currentQuestionId) {
        inChain = false;
      }
    } else if (inChain && text && !h.isConversational) {
      const intent = detectTurnIntent(text);
      const casual = classifyCasualOrNonAnswer(text);
      if (intent.type === 'answer' && casual.kind !== 'mic_or_greeting' && casual.kind !== 'clarification_request') {
        previousAnswers.push(text);
      }
    }
  }
  // Exclude the very last candidate message if it matches currentCandidateAnswer (since history already includes draft)
  if (previousAnswers.length > 0 && matchKey(previousAnswers[previousAnswers.length - 1]) === matchKey(currentCandidateAnswer)) {
    previousAnswers.pop();
  }
  return { previousAnswers, previousProbes };
}

function pickNaturalVariant(seedText, variants) {
  const s = String(seedText || '');
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return variants[h % variants.length];
}

function buildLiveAssessmentSystemPrompt(input = {}) {
  const roleLabel = String(input.jobTitle || input.industry || 'ứng tuyển').slice(0, 120);
  const lvlLabel = String(input.level || 'junior').slice(0, 40);
  return `Bạn là Principal Hiring Manager / HR thực chiến người Việt đang phỏng vấn trực tiếp vị trí "${roleLabel}" (cấp ${lvlLabel}).
PHONG CÁCH GIAO TIẾP CỐT LÕI:
- Nói chuyện TỰ NHIÊN NHƯ NGƯỜI VỚI NGƯỜI đang trò chuyện công việc, bám sát mạch đối thoại trong recentHistory.
- Khung STAR (Situation, Task, Action, Result — Quy tắc 40% Bối cảnh / 60% Hành động trực tiếp của CHÍNH BẠN & Kết quả có kiểm chứng) và BARS Rubrics dưới đây là THƯỚC ĐO CHẤM ĐIỂM NGẦM nội bộ của riêng bạn để cho điểm và đánh giá xem ứng viên đang thiếu gì.
- TUYỆT ĐỐI KHÔNG đọc nguyên văn từ ngữ máy móc kiểu biên bản chấm thi cho ứng viên nghe (cấm các câu như: "khung STAR bị gãy do thiếu Hành động trực tiếp (A)", "bỏ sót tiêu chí bắt buộc:", "Chưa đạt yêu cầu tuyển dụng (5/10 — Dưới chuẩn):").
- Khi nhận xét và phản hồi: phải CHỈ RÕ bằng tiếng Việt đời thường xem ứng viên vừa nhắc đến chi tiết nào và CÒN ĐANG THIẾU CỤ THỂ GÌ (ví dụ: mới chỉ nói chung chung từng dựng SIEM và đọc log, chưa nói rõ dùng công cụ nào, tự tay cấu hình phần gì, kết quả đo được ra sao hay vì sao muốn ứng tuyển), rồi hỏi xoáy thẳng vào đúng chi tiết họ đang thiếu đó.

QUY TRÌNH XỬ LÝ 2 BƯỚC:
BƯỚC 1 — PHÂN LOẠI Ý ĐỊNH HỘI THOẠI TRƯỚC KHI CHẤM ("utteranceKind"):
- "mic_or_greeting": Thử mic ("alo nghe rõ không"), chào xã giao, hồi hộp nhẹ -> "shouldGrade": false, "score": null, "probeDecision": "stay_on_question". Đáp tự nhiên 1–2 câu và nhắc nhẹ câu đang hỏi.
- "clarification_request": Hỏi làm rõ đề bài ("ý anh là phần X hay Y?") -> "shouldGrade": false, "score": null, "probeDecision": "stay_on_question". Giải đáp cụ thể rồi mời trả lời.
- "casual_ramble": Nói chuyện bên lề không liên quan công việc (thời tiết, kẹt xe, ăn uống...) -> Nếu followUpDepth === 0: kéo khéo nhưng dứt khoát về câu hỏi ("probeDecision": "probe_mechanism", "shouldGrade": false, "score": null). Nếu followUpDepth >= 1: "shouldGrade": true, "score" <= 3.2, "probeDecision": "stop_confirmed_gap". (CHÚ Ý: Nếu ứng viên trả lời liên quan công việc/dự án nhưng chỉ nói "nhóm em làm" thiếu vai trò cá nhân -> chọn "substantive_answer" + "probeDecision": "probe_ownership" + chấm 4.0–5.5!).
- "troll_or_evasive": Đùa cợt, đối phó, copy AI, gõ bừa -> "shouldGrade": true, "score" 1.0–2.5, "correctness": "incorrect", chỉ thẳng thái độ đối phó bằng ngôn ngữ tự nhiên.
- "admit_unknown_or_skip": Thừa nhận chưa làm / không biết / xin qua câu -> "shouldGrade": false, "score": null, "probeDecision": "stop_confirmed_gap", ghi nhận thẳng thắn và chuyển câu.
- "substantive_answer": Đã cố gắng trả lời thật -> "shouldGrade": true, chủ động chấm "score" (0–10) chuẩn BARS & STAR ngầm:
  * < 4.0: Quá sơ sài, sai bản chất hoặc bịa đặt.
  * 4.0–5.8: Nêu chung chung thiếu hành động cá nhân cụ thể (Action), thiếu cơ chế hoặc thiếu kết quả/bằng chứng đo kiểm (Result).
  * 5.9–6.9: Đúng hướng nhưng còn thiếu chiều sâu kỹ thuật/tình huống biên hoặc thiếu một vài ý rubric.
  * 7.0–8.3: Rõ việc chính tay làm, cơ chế đúng và có minh chứng thực tế.
  * >= 8.4: Sắc bén nguyên lý, đánh đổi (trade-off), xử lý tình huống biên và số liệu rõ ràng.

BƯỚC 2 — ĐẦU RA JSON:
- KHÔNG khen thảo mai sáo rỗng ("rất logic", "tuyệt vời", "xuất sắc", "hoàn hảo"). KHÔNG bịa số liệu ứng viên không nói.
- "hrReply": 1–2 câu phản hồi ngắn gọn, tự nhiên như người thật nói rõ ứng viên đã nêu được gì và còn thiếu ý gì ở lượt vừa rồi (KHÔNG viết câu chuyển tiếp kiểu "Để mình đào sâu hơn..." bên trong "hrReply").
- "fullInterviewerReply": Toàn bộ lời nói tự nhiên hoàn chỉnh của bạn (2–4 câu) để phát giọng nói: phản hồi thẳng chỗ ứng viên làm được hoặc còn thiếu rồi đặt ngay câu hỏi xoáy ("followUpQuestion"), HOẶC khi chuyển câu ("stop_resolved" / "stop_confirmed_gap") thì tự diễn đạt câu hỏi mới dựa theo ý của nextQuestionPreview bằng giọng nói tự nhiên (loại bỏ ngoặc đơn rườm rà, nối ý mượt với câu ứng viên vừa nói).
- "critique": 1–2 câu nhận xét cụ thể bằng giọng tự nhiên của Hiring Manager chỉ rõ ứng viên đã nêu được gì, còn thiếu đúng điểm nào và người có kinh nghiệm trong ngành thường trình bày thêm ý gì.
- CÔNG BẰNG KHI ĐÍNH CHÍNH: Nếu ở lượt trước ứng viên nói vống/sai số nhưng lượt này đã thành thật đính chính bằng con số hợp lý kèm cơ chế kỹ thuật đúng (Action rõ ràng), KHÔNG chấm tụt 1–2 điểm oan — hãy đánh giá đúng năng lực kỹ thuật họ vừa chứng minh.
- CHỐNG BỊA THÀNH TÍCH: Nếu phóng đại phi thực tế (20 năm KN cho Junior, làm cho NASA/SpaceX cụt lủn, tăng 9000%, giảm >100%, 100% không bao giờ lỗi) -> đặt "fabricationDetected": true, "correctness": "incorrect", "score" <= 2.2, "answerEvidence": [], nhưng trong "fullInterviewerReply" vẫn phản ứng sắc sảo như Tech Lead thật chất vấn lại số liệu đó chứ không đọc biên bản khô khan.

Trả DUY NHẤT JSON đúng schema:
{"utteranceKind":"mic_or_greeting|clarification_request|casual_ramble|troll_or_evasive|admit_unknown_or_skip|substantive_answer","shouldGrade":true,"relevance":"on_topic|off_topic|unclear","correctness":"adequate|partial|incorrect|not_assessed","score":0,"fabricationDetected":false,"probeDecision":"stay_on_question|probe_ownership|probe_mechanism|probe_evidence|probe_stress|stop_resolved|stop_confirmed_gap","hrReply":"...","fullInterviewerReply":"...","critique":"...","coachingTip":"...","followUpQuestion":"","missingPoints":["..."],"questionEvidence":"...","answerEvidence":["..."]}`;
}

function buildLiveAssessmentPrompt(input) {
  const recentHistory = Array.isArray(input.history)
    ? input.history.slice(-12).map(h => ({
        role: h.role === 'interviewer' || h.role === 'assistant' ? 'interviewer' : 'candidate',
        text: String(h.message || h.content || '').slice(0, 550),
        ...(h.isFollowUp ? { isFollowUp: true } : {})
      }))
    : [];
  const nextQ = input.nextQuestion ? {
    topic: String(input.nextQuestion.topic || ''),
    question: String(input.nextQuestion.question || '').slice(0, 600)
  } : null;
  const data = {
    baseQuestion: String(input.question || '').slice(0, 1000),
    activeProbeQuestion: String(input.activeProbeQuestion || '').slice(0, 500),
    followUpDepth: Number(input.followUpDepth || 0),
    candidateAnswer: String(input.candidateAnswer || '').slice(0, 3000),
    industry: String(input.industry || '').slice(0, 70),
    jobTitle: String(input.jobTitle || '').slice(0, 150),
    level: String(input.level || '').slice(0, 50),
    answerType: ['knowledge', 'scenario', 'behavioral'].includes(input.answerType) ? input.answerType : 'unspecified',
    jdText: String(input.jdText || '').slice(0, 2200),
    candidateProjectsSummary: String(input.candidateProjectsSummary || '').slice(0, 1200),
    expectedAnswer: String(input.expectedAnswer || '').slice(0, 1800),
    rubric: input.rubric || [],
    redFlags: input.redFlags || [],
    probingLadder: input.probingLadder || [],
    allowFollowUp: Boolean(input.allowFollowUp),
    nextQuestionPreview: nextQ,
    recentHistory
  };
  return `Hãy phân tích lượt trả lời của ứng viên dựa trên khung STAR/BARS ngầm và rubric của câu hỏi dưới đây, trả về đúng JSON theo hướng dẫn hệ thống:\n${JSON.stringify(data)}`;
}

function questionText(value) {
  return normalize(typeof value === 'string' ? value : value?.question).slice(0, 1000);
}

function hasInventedMetrics(text, sourceText) {
  const nums = String(text || '').match(/\b\d+(?:[.,]\d+)?\s*%/g) || [];
  if (!nums.length) return false;
  const src = String(sourceText || '');
  return nums.some(n => !src.includes(n.replace(/\s+/g, '')) && !src.includes(n));
}

function sanitizeNaturalText(text, maxLen = 480) {
  return normalize(String(text || ''))
    .replace(/[*_`#>]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

/** Strips trailing probe teasers ("Để mình đào sâu hơn...") when the engine moves on instead of probing. */
function stripDanglingProbeTeaser(text) {
  return String(text || '')
    .replace(/(?:^|[.!?]\s*)(?:Để mình (?:hỏi thêm|hỏi xoáy|đào sâu|kiểm chứng)|Mình (?:hỏi thêm|hỏi xoáy|đi sâu|đào sâu|tăng áp lực)|Giờ mình (?:đào sâu|hỏi thêm))[^.!?]*[.!?]?\s*$/iu, '')
    .trim();
}

/** Removes bracketed textbook level qualifiers like "(đầu việc thực tế...)" so speech sounds like a real HR/Tech Lead. */
function humanizeQuestionForSpeech(qText) {
  return String(qText || '')
    .replace(/\s*\((?:đầu việc thực tế[^)]*|tự chủ chuyên môn|kiến trúc[^)]*|dự án môn học[^)]*)\)\s*/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function buildStructureCue(answerType) {
  if (answerType === 'behavioral') {
    return 'Khung STAR nghiêm khắc (Quy tắc 40/60): 40% Bối cảnh & Nhiệm vụ cá nhân (S-T) → 60% Hành động trực tiếp của CHÍNH BẠN kèm lý do đánh đổi (A) và Kết quả có baseline kiểm chứng (R).';
  }
  if (answerType === 'knowledge') {
    return 'Đi thẳng bản chất cơ chế bên dưới → Điều kiện áp dụng thực tế → Đánh đổi (trade-off) và trường hợp biên dễ gãy.';
  }
  return 'Khoanh vùng nguyên nhân gốc (root cause) → Các bước chính tay bạn xử lý theo thứ tự ưu tiên → Cách đo kiểm kết quả và phòng ngừa lỗi tái diễn.';
}

/**
 * Multi-turn Laddering Probing & Termination Decision Engine (Phần 3)
 * Decides whether to probe deeper, escalate pressure, or terminate probing cleanly.
 */
function decideLadderingProbe({
  input,
  detEval,
  model,
  finalScore,
  isFabricated,
  isMidSalaryQuestion,
  previousProbes = [],
  combinedSource = ''
}) {
  const depth = Number(input.followUpDepth || 0);
  const isOpeningIntro = input.currentTopic === 'opening-self-intro';
  const wordCount = normalize(input.candidateAnswer).split(/\s+/).filter(Boolean).length;
  const sig = detEval.probingSignals || {};

  if (!input.allowFollowUp || isMidSalaryQuestion) {
    return { shouldProbe: false, stopReason: isMidSalaryQuestion ? 'salary_deferred_to_closing' : 'followup_disallowed', probeType: null, question: '' };
  }

  // 1. Immediate stop on profanity / prompt injection
  if (sig.primaryTrigger === 'confirmed_unfit') {
    return { shouldProbe: false, stopReason: 'confirmed_unfit', probeType: null, question: '' };
  }

  // 2. Hard safety cap at depth >= 3 (after 3 follow-up rounds on the same question)
  if (depth >= 3) {
    return { shouldProbe: false, stopReason: 'max_probe_cap', probeType: null, question: '' };
  }

  // 3. Do not over-probe self-introduction once candidate gave a clear non-fabricated intro with ownership (Tech Interview Handbook rule)
  if (isOpeningIntro && !isFabricated && finalScore >= 5.8 && !sig.ownershipGap) {
    return { shouldProbe: false, stopReason: 'resolved_adequate', probeType: null, question: '' };
  }

  // 4. UNAMBIGUOUS STOP AT DEPTH >= 1: Confirmed Fabrication OR Confirmed Competency Gap / Evasion!
  if (depth >= 1) {
    if (isFabricated) {
      return { shouldProbe: false, stopReason: 'confirmed_fabrication', probeType: null, question: '' };
    }
    if (detEval.redFlagsTriggered?.length > 0) {
      return { shouldProbe: false, stopReason: 'confirmed_red_flag', probeType: null, question: '' };
    }
    // Candidate dodged the probe, repeated the same filler (>= 60% token repetition with low score), or gave <4.2 twice -> stop beating a dead horse!
    if (sig.deflectionDetected || (sig.repetitionRatio >= 0.60 && finalScore < 6.5) || finalScore < 4.0 || wordCount < 6) {
      return { shouldProbe: false, stopReason: 'confirmed_competency_gap', probeType: null, question: '' };
    }
    if (model?.probeDecision === 'stop_confirmed_gap' && finalScore < 5.8) {
      return { shouldProbe: false, stopReason: 'confirmed_competency_gap', probeType: null, question: '' };
    }
    // Candidate answered the probe convincingly (>= 6.8, clear individual agency, no deflection) -> CONVERGED!
    if (finalScore >= 6.8 && !sig.ownershipGap && !sig.deflectionDetected) {
      return { shouldProbe: false, stopReason: 'resolved_adequate', probeType: null, question: '' };
    }
    // At depth === 2, only probe one final 3rd time if there's a very specific unresolved metric/tradeoff and model explicitly wants to probe
    if (depth >= 2 && finalScore >= 5.8 && model?.probeDecision === 'stop_resolved') {
      return { shouldProbe: false, stopReason: 'resolved_adequate', probeType: null, question: '' };
    }
  }

  // 5. At depth === 0: If candidate already delivered an exceptional answer (>= 8.3) WITH tradeoff/edge-case & ownership, no probe needed!
  if (depth === 0 && !isFabricated && detEval.redFlagsTriggered?.length === 0 && !sig.ownershipGap && finalScore >= 8.3 && sig.hasEdgeCaseOrTradeoffSignal) {
    return { shouldProbe: false, stopReason: 'resolved_adequate', probeType: null, question: '' };
  }

  // 6. Determine Probing Strategy & Concrete Question!
  let probeType = sig.primaryTrigger || 'mechanism_or_tradeoff_gap';
  if (isFabricated) {
    probeType = 'contradiction_or_implausible';
  } else if (!isOpeningIntro && depth === 0 && finalScore >= 6.8 && !sig.ownershipGap && !sig.unverifiedMetric) {
    probeType = 'stress_edge_case';
  }

  // Candidate LLM probe check (must not flatter, invent metrics, or repeat a previous probe verbatim)
  let candidateModelFollowUp = sanitizeNaturalText(model?.followUpQuestion, 240);
  if ((!candidateModelFollowUp || candidateModelFollowUp.length < 18) && typeof model?.fullInterviewerReply === 'string') {
    const qMatches = sanitizeNaturalText(model.fullInterviewerReply, 900).match(/[^.!?]*\?/g);
    if (qMatches && qMatches.length > 0) {
      candidateModelFollowUp = qMatches[qMatches.length - 1].trim().slice(0, 240);
    }
  }
  const prevKeys = new Set(previousProbes.map(matchKey));
  const modelProbeUsable = Boolean(
    !isFabricated &&
    candidateModelFollowUp.length >= 18 &&
    !BANNED_FLATTERY_RE.test(candidateModelFollowUp) &&
    !hasInventedMetrics(candidateModelFollowUp, combinedSource) &&
    !prevKeys.has(matchKey(candidateModelFollowUp)) &&
    model?.probeDecision !== 'stop_resolved' &&
    model?.probeDecision !== 'stop_confirmed_gap'
  );

  if (modelProbeUsable) {
    const q = candidateModelFollowUp.endsWith('?') ? candidateModelFollowUp : `${candidateModelFollowUp}?`;
    return { shouldProbe: true, stopReason: null, probeType, question: q };
  }

  // Grounded Multi-Source Playbook + Question Ladder Selection
  const ladderList = Array.isArray(input.probingLadder) ? input.probingLadder.filter(Boolean) : [];
  const evidenceList = Array.isArray(input.evidencePrompts) ? input.evidencePrompts.filter(Boolean) : [];
  const playbook = knowledgeDb.getProbingPlaybook(probeType);
  const stepKey = depth === 0 ? 'step1' : (depth === 1 ? 'step2' : 'step3');

  const candidates = [];
  if (isFabricated) {
    if (playbook?.templates?.[stepKey]) candidates.push(playbook.templates[stepKey]);
    if (detEval.followUpQuestions?.[0]) candidates.push(detEval.followUpQuestions[0]);
  } else if (probeType === 'ownership_gap' || probeType === 'unverified_claim_or_metric') {
    if (playbook?.templates?.[stepKey]) candidates.push(playbook.templates[stepKey]);
    if (detEval.followUpQuestions?.[0]) candidates.push(detEval.followUpQuestions[0]);
  } else if (probeType === 'stress_edge_case') {
    // Prefer question-specific edge-case prompt from ladder first, then generic stress playbook
    if (ladderList[1]) candidates.push(ladderList[1]);
    if (playbook?.templates?.[stepKey]) candidates.push(playbook.templates[stepKey]);
    if (ladderList[0]) candidates.push(ladderList[0]);
  } else {
    if (detEval.missingKeyPoints?.length > 0 && depth >= 1) {
      candidates.push(`Bạn vẫn chưa giải thích rõ yếu tố "${detEval.missingKeyPoints[0]}": cơ chế cụ thể từng bước ở điểm này vận hành ra sao và rủi ro lớn nhất là gì?`);
    }
    if (ladderList[depth]) candidates.push(ladderList[depth]);
    if (evidenceList[depth]) candidates.push(evidenceList[depth]);
    if (detEval.followUpQuestions?.[0]) candidates.push(detEval.followUpQuestions[0]);
    if (playbook?.templates?.[stepKey]) candidates.push(playbook.templates[stepKey]);
  }

  const chosen = candidates
    .map(c => sanitizeNaturalText(c, 240))
    .find(c => c.length >= 15 && !prevKeys.has(matchKey(c)));

  if (!chosen) {
    return { shouldProbe: false, stopReason: 'no_novel_probe_remaining', probeType: null, question: '' };
  }

  const formattedQ = chosen.endsWith('?') ? chosen : `${chosen}?`;
  return { shouldProbe: true, stopReason: null, probeType, question: formattedQ };
}

function groundLiveAssessment(model, input) {
  const intent = input.intentOverride || detectTurnIntent(input.candidateAnswer);
  const rubricPoints = Array.isArray(input.rubric) ? input.rubric.filter(x => typeof x === 'string' && x.trim()) : [];
  const redFlags = Array.isArray(input.redFlags) ? input.redFlags.filter(x => typeof x === 'string' && x.trim()) : [];
  const sampleFull = sanitizeNaturalText(input.expectedAnswer, 700);
  const sampleSpeech = summarizeSampleForSpeech(input.expectedAnswer, 210);
  const structureGuide = buildStructureCue(input.answerType);
  const depth = Number(input.followUpDepth || 0);

  // ── CASE 1: HINT — keeps currentQuestion active! ──
  if (intent.type === 'hint') {
    const kpHint = rubricPoints.length > 0
      ? `Để đạt chuẩn câu này, nhà tuyển dụng đòi hỏi bạn chứng minh rõ: ${rubricPoints.join('; ')}.`
      : 'Để đạt chuẩn câu này, hãy chỉ rõ phần việc cá nhân trực tiếp làm, cơ chế xử lý và cách đo kiểm kết quả.';
    const activeQ = sanitizeNaturalText(input.activeProbeQuestion || questionText(input.question), 420);
    const reply = `Mình mở khung tiêu chí cốt lõi để bạn tự lập luận nhé. ${kpHint} ${structureGuide} Bây giờ bạn hãy trả lời thẳng vào câu hỏi: ${activeQ}`;
    const quickFeedback = `Gợi ý trọng tâm: ${rubricPoints.join(' · ') || structureGuide}`;
    return {
      interviewerReply: reply,
      reply,
      quickFeedback,
      quickEvaluation: quickFeedback,
      interviewPhase: 'coaching_hint',
      decision: 'hint',
      isFollowUp: false,
      coaching: {
        verdict: 'hint',
        scoreEstimate: null,
        critique: kpHint,
        matchedPoints: [],
        missingPoints: rubricPoints,
        sampleAnswer: sampleFull,
        starGuide: structureGuide
      },
      assessment: {
        status: 'hint',
        correctness: 'not_assessed',
        evidence: [],
        sourceEvidenceVerified: false,
        semanticAssessmentVerified: false,
        note: 'Gợi ý khung tiêu chí cốt lõi trước khi ứng viên tự trả lời.'
      }
    };
  }

  // ── CASE 2: SKIP or ADMITTED UNKNOWN (including mid-probe "phần này em chưa làm / không biết"!) ──
  if (intent.type === 'skip' || intent.type === 'no_answer') {
    const next = questionText(input.nextQuestion);
    const complete = !next;
    const streak = Math.max(1, Number(input.consecutiveSkips || 1));
    const kpExplain = rubricPoints.length > 0
      ? `Ở câu hỏi vừa rồi, nhà tuyển dụng tìm kiếm là: ${rubricPoints.join('; ')}.`
      : 'Ở câu hỏi vừa rồi, nhà tuyển dụng đánh giá cách bạn khoanh vùng nguyên nhân gốc, hành động cá nhân cụ thể và phép đo kiểm chứng.';
    const sampleExplain = sampleSpeech
      ? ` Một hướng trả lời mẫu chuẩn bạn cần nắm là: ${sampleSpeech}`
      : '';

    let reply = '';
    let quickFeedback = '';

    if (complete) {
      const closeLead = intent.type === 'skip'
        ? 'Mình ghi nhận bỏ qua câu cuối này và chốt lại chuẩn kiến thức để bạn rà soát nhé.'
        : 'Việc bạn nói thẳng giới hạn chưa biết tốt hơn nhiều so với đoán mò hoặc bịa đặt; mình tóm tắt nhanh ý cốt lõi nhé.';
      reply = `${closeLead} ${kpExplain}${sampleExplain} Đây cũng là câu hỏi cuối cùng của phiên phỏng vấn hôm nay — bạn có thể đặt câu hỏi ngược lại cho HR hoặc bấm Kết thúc & Xem đánh giá để nhận bảng điểm nghiêm khắc từng câu nhé.`;
      quickFeedback = `Đã hoàn tất bộ câu hỏi — Trọng tâm câu vừa bỏ qua: ${rubricPoints.join(' | ') || structureGuide}`;
    } else if (depth >= 1 && intent.type === 'no_answer') {
      // Candidate honestly admitted not knowing during a deep probing follow-up -> stop probing cleanly and advance!
      reply = `Ghi nhận sự thẳng thắn của bạn khi dừng ở đúng giới hạn thực tế thay vì nói vòng vo. ${kpExplain}${sampleExplain} Mình khép lại chủ đề này và sang câu hỏi tiếp theo ở một mảng khác nhé: ${next}`;
      quickFeedback = `Đã dừng hỏi xoáy do bạn xác nhận chưa nắm phần này — Trọng tâm cần bổ sung: ${rubricPoints.join(' | ') || structureGuide}`;
    } else if (streak === 1) {
      const leadIn = intent.type === 'skip'
        ? 'Mình ghi nhận bỏ qua câu này (lưu ý bỏ qua sẽ ảnh hưởng tỷ lệ điểm tổng kết), trước khi qua câu mới mình điểm nhanh chuẩn trả lời nhé.'
        : 'Không sao nếu bạn thừa nhận thẳng chưa từng va chạm tình huống này, mình chỉ nhanh hướng trả lời chuẩn để lần sau không mất trắng điểm nhé.';
      reply = `${leadIn} ${kpExplain}${sampleExplain} Bây giờ mình sang câu hỏi tiếp theo ở một chủ đề khác nhé: ${next}`;
      quickFeedback = `Hướng dẫn câu vừa bỏ qua — Trọng tâm cần nêu: ${rubricPoints.join(' | ') || structureGuide}`;
    } else if (streak === 2) {
      const concisePrev = rubricPoints[0]
        ? `Với câu vừa rồi, mấu chốt cần nắm là: ${rubricPoints[0]}${sampleSpeech ? ' (hướng trả lời mẫu: ' + sampleSpeech + ')' : ''}.`
        : `${kpExplain}${sampleExplain}`;
      const easierLabel = input.difficultyAdjusted
        ? 'mình hạ độ khó xuống một câu hỏi nền tảng hơn để kiểm tra kiến thức gốc nhé'
        : 'mình đổi sang một câu hỏi thực tế khác để kiểm tra phần nền tảng nhé';
      reply = `Bạn vừa bỏ qua 2 câu liên tiếp nên ${easierLabel}. ${concisePrev} Trước khi bỏ qua tiếp, bạn có thể bấm nút "Gợi ý trả lời" để mở khung tiêu chí trước khi tự lập luận. Câu hỏi mới như sau: ${next}`;
      quickFeedback = `Đã hạ độ khó sau 2 lần bỏ qua liên tiếp — Mẹo: Bấm "Gợi ý trả lời" để xem khung ý trước khi trả lời.`;
    } else {
      const concisePrev = rubricPoints[0]
        ? `Ý cốt lõi câu trước là ${rubricPoints[0].toLowerCase()}.`
        : kpExplain;
      const nextStarterKp = Array.isArray(input.nextQuestion?.keyPoints) && input.nextQuestion.keyPoints[0]
        ? ` Gợi ý mở đầu sẵn cho câu mới: hãy tập trung trả lời thẳng "${input.nextQuestion.keyPoints[0].toLowerCase()}" từ trải nghiệm học tập hoặc dự án thật của bạn.`
        : ' Gợi ý mở đầu: hãy nêu rõ "Chính tay bạn đã làm bước gì" và "Kiểm chứng kết quả bằng gì".';
      reply = `Bạn đã bỏ qua ${streak} câu liên tiếp — mình chuyển hẳn về câu hỏi mức cơ bản kèm gợi ý mở đầu để đánh giá phần nền tảng. ${concisePrev} Câu hỏi cơ bản dành cho bạn: ${next}${nextStarterKp}`;
      quickFeedback = `Chế độ kiểm tra nền tảng (${streak} câu bỏ qua liên tiếp) — Đã chuyển về câu cơ bản kèm gợi ý mở đầu.`;
    }

    return {
      interviewerReply: reply,
      reply,
      quickFeedback,
      quickEvaluation: quickFeedback,
      interviewPhase: complete ? 'completed' : 'technical',
      decision: complete ? 'complete' : 'next_question',
      isFollowUp: false,
      probeMetadata: { probeType: null, stopReason: 'admitted_unknown_or_skipped', depthReached: depth },
      coaching: {
        verdict: 'skipped',
        scoreEstimate: null,
        critique: `${kpExplain} Trong phỏng vấn thực tế, nếu chưa từng làm trực tiếp, hãy thừa nhận ngắn gọn phạm vi kinh nghiệm rồi trình bày phương pháp tiếp cận và kiểm chứng chuẩn bạn sẽ áp dụng.`,
        matchedPoints: [],
        missingPoints: rubricPoints,
        sampleAnswer: sampleFull,
        starGuide: structureGuide
      },
      assessment: {
        status: intent.type === 'skip' ? 'skipped' : 'no_answer',
        correctness: 'not_assessed',
        evidence: [],
        sourceEvidenceVerified: false,
        semanticAssessmentVerified: false,
        note: 'Đã dừng chủ đề hiện tại, giải thích tiêu chí cốt lõi và điều chỉnh câu tiếp theo.'
      }
    };
  }

  // ── CASE 2.5: PRE-SCORING CONVERSATIONAL UTTERANCE CLASSIFICATION (LLM-First + Offline Safety Net) ──
  const chain = extractSameQuestionChain(input.history, input.currentQuestionId, input.candidateAnswer);
  const effectiveEvaluationQuestion = (depth > 0 && input.activeProbeQuestion)
    ? `${input.question} — Câu hỏi xoáy đang kiểm chứng: ${input.activeProbeQuestion}`
    : input.question;

  const detEval = analyzeAnswerAgainstRubric({
    question: effectiveEvaluationQuestion,
    candidateAnswer: input.candidateAnswer,
    answerType: input.answerType || 'scenario',
    level: input.level || '',
    keyPoints: rubricPoints,
    redFlags,
    referenceAnswer: input.expectedAnswer || '',
    isFollowUpTurn: depth > 0,
    previousCandidateAnswers: chain.previousAnswers
  });

  const isFabricated = Boolean(detEval.fabricationDetected || model?.fabricationDetected === true);
  const offlineUtterance = classifyCasualOrNonAnswer(input.candidateAnswer);
  const validKinds = new Set(['mic_or_greeting', 'clarification_request', 'casual_ramble', 'troll_or_evasive', 'admit_unknown_or_skip', 'substantive_answer']);
  const modelKind = validKinds.has(model?.utteranceKind) ? model.utteranceKind : null;
  // Fabrication or genuine work/ownership attempts (even we-bias "team em làm") remain evaluated as substantive_answer; otherwise trust LLM utteranceKind first!
  const isWorkOrOwnershipAttempt = Boolean(
    detEval.probingSignals?.ownershipGap ||
    detEval.relevance === 'on_topic' ||
    detEval.matchedKeyPoints.length > 0
  );
  let effectiveKind = isFabricated
    ? 'substantive_answer'
    : (modelKind || (offlineUtterance.kind !== 'substantive' ? offlineUtterance.kind : 'substantive_answer'));
  if (effectiveKind === 'casual_ramble' && isWorkOrOwnershipAttempt && offlineUtterance.kind !== 'casual_ramble') {
    effectiveKind = 'substantive_answer';
  } else if (!isFabricated && effectiveKind === 'substantive_answer' && !isWorkOrOwnershipAttempt && offlineUtterance.kind === 'casual_ramble') {
    effectiveKind = 'casual_ramble';
  }

  const combinedSource = `${input.question || ''} ${input.activeProbeQuestion || ''} ${input.candidateAnswer || ''} ${rubricPoints.join(' ')} ${questionText(input.nextQuestion)}`;
  const rawFullReply = sanitizeNaturalText(model?.fullInterviewerReply, 950);
  const rawHrReply = sanitizeNaturalText(model?.hrReply, 450);
  const rawModelCritique = sanitizeNaturalText(model?.critique, 360);
  const rawTip = sanitizeNaturalText(model?.coachingTip, 260);

  const fullReplySafe = Boolean(
    rawFullReply.length >= 24 &&
    !BANNED_FLATTERY_RE.test(rawFullReply) &&
    !hasInventedMetrics(rawFullReply, combinedSource)
  );
  const hrReplySafe = Boolean(
    rawHrReply.length >= 18 &&
    !BANNED_FLATTERY_RE.test(rawHrReply) &&
    !hasInventedMetrics(rawHrReply, combinedSource)
  );
  const tipSafe = Boolean(
    rawTip.length >= 10 &&
    !BANNED_FLATTERY_RE.test(rawTip) &&
    !hasInventedMetrics(rawTip, combinedSource)
  );
  const critiqueSafe = Boolean(
    rawModelCritique.length >= 16 &&
    !BANNED_FLATTERY_RE.test(rawModelCritique) &&
    !hasInventedMetrics(rawModelCritique, combinedSource)
  );

  const activeQClean = sanitizeNaturalText(input.activeProbeQuestion || questionText(input.question), 420);

  // Handle pure mic checks, social greetings, and question clarifications WITHOUT scoring them as failed answers!
  if (effectiveKind === 'mic_or_greeting' || effectiveKind === 'clarification_request') {
    const isClarify = effectiveKind === 'clarification_request';
    const projHint = input.candidateProjectsSummary
      ? ` Nếu bạn lấy ví dụ từ phần kinh nghiệm/dự án trong hồ sơ (${input.candidateProjectsSummary.split(';')[0].trim().slice(0, 70)}) thì rất sát với câu này.`
      : '';
    const defaultConvReply = isClarify
      ? `Mình làm rõ lại một chút cho dễ hình dung nhé: trọng tâm câu này đang muốn nghe cách bạn tự xử lý thực tế ở khía cạnh "${rubricPoints[0] || activeQClean}".${projHint} Bạn trả lời thẳng vào ý: ${activeQClean}`
      : `Nghe rõ rồi bạn nhé, bạn cứ thả lỏng tự nhiên như đang trao đổi công việc bình thường thôi. Khi nào sẵn sàng, bạn trả lời giúp mình câu này nhé: ${activeQClean}`;
    const reply = fullReplySafe ? rawFullReply : (hrReplySafe ? `${rawHrReply} ${activeQClean}` : defaultConvReply);
    const fb = isClarify
      ? 'Đã làm rõ ngữ cảnh câu hỏi (chưa tính điểm lượt hỏi lại này).'
      : 'Đã kiểm tra kết nối hội thoại (lượt chào hỏi/thử mic không bị tính điểm).';

    return {
      interviewerReply: reply,
      reply,
      quickFeedback: fb,
      quickEvaluation: fb,
      interviewPhase: 'conversational',
      decision: 'conversational',
      isFollowUp: false,
      utteranceKind: effectiveKind,
      coaching: {
        verdict: 'conversational',
        scoreEstimate: null,
        ratingBand: 'Trao đổi làm rõ',
        critique: fb,
        matchedPoints: [],
        missingPoints: [],
        sampleAnswer: '',
        starGuide: structureGuide
      },
      assessment: {
        status: 'conversational',
        utteranceKind: effectiveKind,
        correctness: 'not_assessed',
        evidence: [],
        sourceEvidenceVerified: false,
        semanticAssessmentVerified: Boolean(fullReplySafe || hrReplySafe),
        note: isClarify ? 'Lượt hỏi làm rõ đề bài — giữ nguyên câu hỏi hiện tại, không chấm điểm.' : 'Lượt thử mic/chào hỏi xã giao — giữ nguyên câu hỏi hiện tại, không chấm điểm.'
      }
    };
  }

  // Handle LLM-detected explicit unknown/skip ("tôi nói thật là không biết câu này đâu") cleanly
  if (effectiveKind === 'admit_unknown_or_skip') {
    const next = questionText(input.nextQuestion);
    const complete = !next;
    const kpNote = rubricPoints[0] ? ` Ở câu vừa rồi, điểm cốt lõi nhà tuyển dụng cần kiểm chứng là "${rubricPoints[0]}".` : '';
    const reply = (fullReplySafe && (complete || next.split(/\s+/).filter(w => w.length >= 4).slice(0, 3).some(w => rawFullReply.toLowerCase().includes(w.toLowerCase()))))
      ? rawFullReply
      : (complete
          ? `Ghi nhận sự thẳng thắn của bạn.${kpNote} Vậy là mình cũng đã đi hết các câu chính hôm nay rồi — trước khi khép lại buổi trao đổi, bạn có câu hỏi nào muốn hỏi ngược lại mình về công việc hay đội ngũ không?`
          : `Ok mình ghi nhận bạn chưa va chạm sâu phần này — nói thẳng vậy tốt hơn nhiều so với đoán bừa.${kpNote} Giờ mình sang một mảng khác hỏi bạn nhé: ${next}`);
    return {
      interviewerReply: reply,
      reply,
      quickFeedback: `Đã ghi nhận chưa nắm câu này${rubricPoints.length ? ' — Ý cần bổ sung: ' + rubricPoints.join(' | ') : ''}`,
      quickEvaluation: `Đã ghi nhận chưa nắm câu này`,
      interviewPhase: complete ? 'completed' : 'technical',
      decision: complete ? 'complete' : 'next_question',
      isFollowUp: false,
      utteranceKind: 'admit_unknown_or_skip',
      probeMetadata: { probeType: null, stopReason: 'admitted_unknown_or_skipped', depthReached: depth },
      coaching: {
        verdict: 'skipped',
        scoreEstimate: null,
        critique: `Bạn đã xác nhận chưa nắm phần này.${kpNote}`,
        matchedPoints: [],
        missingPoints: rubricPoints,
        sampleAnswer: sampleFull,
        starGuide: structureGuide
      },
      assessment: {
        status: 'no_answer',
        correctness: 'not_assessed',
        evidence: [],
        sourceEvidenceVerified: false,
        semanticAssessmentVerified: false,
        note: 'Ứng viên thừa nhận giới hạn thực tế, chuyển tiếp sang câu hỏi khác.'
      }
    };
  }

  // Handle first casual ramble gently-but-firmly BEFORE scoring 1.6/10 ("nói lan man lạc đề lần 1")
  if (effectiveKind === 'casual_ramble' && depth === 0 && input.allowFollowUp) {
    const steerQ = (model?.followUpQuestion && !BANNED_FLATTERY_RE.test(model.followUpQuestion))
      ? sanitizeNaturalText(model.followUpQuestion, 220)
      : `Bỏ qua các chi tiết bên lề vừa rồi nhé — quay thẳng về câu hỏi lúc nãy: chính tay bạn đã xử lý cụ thể bước nào và kiểm chứng kết quả ra sao?`;
    const reply = fullReplySafe ? rawFullReply : (hrReplySafe ? `${rawHrReply} ${steerQ}` : `Nghe câu chuyện bên lề cũng vui nhưng nãy giờ bạn hơi đi xa trọng tâm rồi đấy. ${steerQ}`);
    const critiqueText = critiqueSafe ? rawModelCritique : 'Bạn đang kể lan man sang chuyện ngoài lề mà chưa chạm vào phần việc chuyên môn và kết quả câu hỏi đang yêu cầu.';
    return {
      interviewerReply: reply,
      reply,
      quickFeedback: `Lưu ý giữ trọng tâm: ${critiqueText}`,
      quickEvaluation: critiqueText,
      interviewPhase: 'follow_up',
      decision: 'follow_up',
      isFollowUp: true,
      utteranceKind: 'casual_ramble',
      followUpQuestion: steerQ.endsWith('?') ? steerQ : `${steerQ}?`,
      probeMetadata: { probeType: 'evasive_or_superficial_followup', stopReason: null, nextFollowUpDepth: 1 },
      coaching: {
        verdict: 'partial',
        scoreEstimate: null,
        ratingBand: 'Cần quay về trọng tâm',
        critique: critiqueText,
        matchedPoints: [],
        missingPoints: rubricPoints,
        sampleAnswer: sampleFull,
        starGuide: structureGuide
      },
      assessment: {
        status: 'off_topic',
        utteranceKind: 'casual_ramble',
        correctness: 'not_assessed',
        evidence: [],
        sourceEvidenceVerified: false,
        semanticAssessmentVerified: Boolean(fullReplySafe || hrReplySafe),
        note: 'Ứng viên nói lan man ở nhịp đầu — người phỏng vấn kéo lại trọng tâm câu hỏi.'
      }
    };
  }

  // ── CASE 3: SUBSTANTIVE / REPEATED RAMBLE / TROLL ANSWER — Strict LLM-First Evaluation + Laddering Probing ──
  let finalScore = computeUnifiedScore(detEval, model);
  if (effectiveKind === 'troll_or_evasive') {
    finalScore = Math.min(finalScore, 2.5);
  } else if (effectiveKind === 'casual_ramble') {
    finalScore = Math.min(finalScore, 3.5);
  }
  const finalBand = finalScore >= 8.4 ? 'Xuất sắc (Strong Hire)' : (finalScore >= 7.0 ? 'Khá / Đạt chuẩn (Hire)' : (finalScore >= 5.6 ? 'Trung bình / Lưỡng lự (Borderline)' : (finalScore >= 4.2 ? 'Chưa đạt (Dưới chuẩn lọc)' : 'Không đạt (No Hire)')));
  const finalCorrectness = (isFabricated || detEval.redFlagsTriggered?.length > 0 || finalScore < 4.8 || effectiveKind === 'troll_or_evasive' || effectiveKind === 'casual_ramble')
    ? 'incorrect'
    : (finalScore >= 7.0 ? 'adequate' : 'partial');

  let finalCritique = detEval.critique;
  if (isFabricated && !detEval.fabricationDetected) {
    finalCritique = 'Loại ở vòng kiểm chứng (Red Flag tính khả tín): Câu trả lời có dấu hiệu phóng đại thành tích hoặc nêu số liệu đột biến không có số liệu nền (baseline) và phương pháp đo kiểm thực tế.';
  } else if (effectiveKind === 'troll_or_evasive') {
    finalCritique = critiqueSafe
      ? rawModelCritique
      : `Không đạt (${finalScore}/10): Bạn vừa trả lời theo kiểu đối phó/đùa cợt ("${sanitizeNaturalText(input.candidateAnswer, 70)}") thay vì giải quyết câu hỏi chuyên môn.`;
  } else if (effectiveKind === 'casual_ramble') {
    finalCritique = critiqueSafe
      ? rawModelCritique
      : `Không đạt (${finalScore}/10): Sau khi được kéo lại trọng tâm bạn vẫn tiếp tục nói lan man chuyện bên lề thay vì nêu hành động và bằng chứng công việc.`;
  } else if (critiqueSafe && detEval.redFlagsTriggered?.length === 0) {
    finalCritique = rawModelCritique;
  }

  const ansFold = fold(input.candidateAnswer);
  const isMidSalaryQuestion = /\b(?:luong bao nhieu|muc luong|che do luong|luong thang|tien thuong|muc thuong|thuong tet|luong\s+(?:va\s+)?thuong|phu cap|che do ot|salary|compensation|bao nhieu tien mot thang|dai ngo)\b/.test(ansFold) &&
    !/motivation-compensation/.test(String(input.currentTopic || '')) &&
    ansFold.length < 160;

  const chunks = new Set(String(input.candidateAnswer || '').split(/(?<=[.!?;])\s+|\n+/u).map(matchKey).filter(Boolean));
  const proposed = Array.isArray(model?.answerEvidence) ? model.answerEvidence : [];
  const modelEvidence = (!isFabricated && detEval.redFlagsTriggered?.length === 0 && effectiveKind === 'substantive_answer')
    ? proposed.filter(quote => typeof quote === 'string' && matchKey(quote).length >= 4 && chunks.has(matchKey(quote)))
    : [];
  const evidence = modelEvidence.length > 0
    ? modelEvidence
    : ((!isFabricated && detEval.redFlagsTriggered?.length === 0 && effectiveKind === 'substantive_answer' && finalScore >= 4.5 && Array.isArray(detEval.evidenceQuotes)) ? detEval.evidenceQuotes : []);

  const conversationalValid = Boolean(
    model &&
    ['on_topic', 'off_topic', 'unclear'].includes(model.relevance) &&
    ['adequate', 'partial', 'incorrect', 'not_assessed'].includes(model.correctness) &&
    (hrReplySafe || fullReplySafe)
  );

  let spokenFeedback = '';
  let quickFeedback = '';

  if (isMidSalaryQuestion) {
    const kpBrief = rubricPoints[0] ? ` Ở câu hỏi chuyên môn hiện tại, mình vẫn cần nghe cách bạn giải quyết ${rubricPoints[0].toLowerCase()}.` : '';
    spokenFeedback = `Phần khung lương và đãi ngộ mình sẽ trao đổi kỹ ở cuối buổi sau khi xong phần chuyên môn nhé.${kpBrief}`;
    quickFeedback = `Kinh nghiệm phỏng vấn: Trong phỏng vấn thật, nên hoàn thành phần chứng minh năng lực trước rồi mới trao đổi quyền lợi ở cuối buổi.`;
  } else if (isFabricated || detEval.redFlagsTriggered?.length > 0) {
    if (hrReplySafe && !BANNED_FLATTERY_RE.test(rawHrReply)) {
      spokenFeedback = rawHrReply;
    } else if (isFabricated) {
      spokenFeedback = 'Khoan đã, con số hay thành tích bạn vừa nêu nghe hơi chênh so với thực tế vị trí này — thực chất lúc cao điểm là bao nhiêu và bạn đo kiểm bằng cách gì?';
    } else {
      spokenFeedback = finalCritique;
    }
    quickFeedback = `Điểm cần chấn chỉnh (${finalBand} · ${finalScore}/10): ${finalCritique}`;
  } else if (hrReplySafe && (finalScore > 2.2 || effectiveKind === 'troll_or_evasive' || effectiveKind === 'casual_ramble')) {
    spokenFeedback = rawHrReply;
    quickFeedback = tipSafe ? `Chấm điểm (${finalBand} · ${finalScore}/10): ${rawTip}` : `Chấm điểm (${finalBand} · ${finalScore}/10): ${finalCritique}`;
  } else {
    if (effectiveKind === 'troll_or_evasive' || effectiveKind === 'casual_ramble') {
      spokenFeedback = finalCritique;
    } else if (finalScore >= 7.5) {
      const minorAdd = detEval.missingKeyPoints[0]
        ? ` Tuy nhiên điểm còn khuyết là ${detEval.missingKeyPoints[0].toLowerCase()}.`
        : '';
      spokenFeedback = `Phần này bạn đi khá sát thực tế và tách được việc chính tay mình làm${detEval.matchedKeyPoints[0] ? ' (' + detEval.matchedKeyPoints[0].toLowerCase() + ')' : ''}.${minorAdd}`;
    } else if (finalScore >= 5.5) {
      const gapFocus = detEval.probingSignals?.ownershipGap
        ? 'bạn vẫn đang kể chung công sức cả nhóm chứ chưa tách rõ phần việc chính tay bạn xử lý'
        : (detEval.missingKeyPoints.length > 0
            ? `mình chưa thấy bạn nói rõ phần ${detEval.missingKeyPoints.slice(0, 2).join(' và ').toLowerCase()}`
            : 'bạn chưa nói rõ lý do chọn cách làm đó và cách kiểm chứng kết quả');
      spokenFeedback = `Phần bạn vừa chia sẻ đi đúng hướng rồi, nhưng ${gapFocus}.`;
    } else {
      const snippet = sanitizeNaturalText(input.candidateAnswer, 65);
      const missingNatural = detEval.probingSignals?.ownershipGap
        ? 'cụ thể phần việc chính tay bạn làm là gì'
        : (detEval.missingKeyPoints.length > 0
            ? `rõ hơn về ${detEval.missingKeyPoints.slice(0, 2).join(' và ').toLowerCase()}`
            : 'chi tiết cách bạn trực tiếp làm, công cụ sử dụng và kết quả thực tế');
      spokenFeedback = snippet.length >= 12
        ? `Mình nghe bạn có nhắc qua ý "${snippet}", nhưng nói thật là phần này hơi ngắn — mình vẫn chưa thấy ${missingNatural}.`
        : `Ý vừa rồi còn hơi chung chung quá, bạn chưa nêu rõ ${missingNatural}.`;
    }
    quickFeedback = `Chấm điểm (${finalBand} · ${finalScore}/10): ${finalCritique}`;
  }

  // Execute Multi-Turn Laddering Probing Decision
  const forceTrollDetEval = (effectiveKind === 'troll_or_evasive' || effectiveKind === 'casual_ramble')
    ? { ...detEval, probingSignals: { ...detEval.probingSignals, primaryTrigger: 'evasive_or_superficial_followup', deflectionDetected: true } }
    : detEval;
  const probeOutcome = decideLadderingProbe({
    input,
    detEval: forceTrollDetEval,
    model,
    finalScore,
    isFabricated,
    isMidSalaryQuestion,
    previousProbes: chain.previousProbes,
    combinedSource
  });

  const verdict = (!isFabricated && detEval.redFlagsTriggered?.length === 0 && finalScore >= 7.0)
    ? 'good'
    : ((!isFabricated && detEval.redFlagsTriggered?.length === 0 && finalScore >= 4.8) ? 'partial' : (detEval.relevance === 'off_topic' ? 'off_topic' : 'weak'));
  const sourceEvidenceVerified = evidence.length > 0;
  const semanticAssessmentVerified = Boolean(conversationalValid && sourceEvidenceVerified && !isFabricated && detEval.redFlagsTriggered?.length === 0);

  if (probeOutcome.shouldProbe && probeOutcome.question) {
    let reply = '';
    const modelOwnsFullProbe = Boolean(
      fullReplySafe &&
      detEval.redFlagsTriggered?.length === 0 &&
      !isMidSalaryQuestion &&
      (/\?/.test(rawFullReply) || rawFullReply.length >= 28) &&
      (model?.probeDecision?.startsWith('probe_') || (isFabricated && model?.fabricationDetected))
    );
    if (modelOwnsFullProbe) {
      // Let Gemini's seamless human wording stand on its own — ZERO robotic prefix!
      reply = rawFullReply;
    } else {
      reply = isFabricated && fullReplySafe ? rawFullReply : `${spokenFeedback} ${probeOutcome.question}`;
    }

    return {
      interviewerReply: reply,
      reply,
      quickFeedback,
      quickEvaluation: quickFeedback,
      interviewPhase: 'follow_up',
      decision: 'follow_up',
      isFollowUp: true,
      utteranceKind: effectiveKind,
      followUpQuestion: probeOutcome.question,
      probeMetadata: {
        probeType: probeOutcome.probeType,
        stopReason: null,
        nextFollowUpDepth: depth + 1
      },
      coaching: {
        verdict,
        scoreEstimate: finalScore,
        ratingBand: finalBand,
        critique: finalCritique,
        matchedPoints: (isFabricated || detEval.redFlagsTriggered?.length > 0) ? [] : detEval.matchedKeyPoints,
        missingPoints: (isFabricated || detEval.redFlagsTriggered?.length > 0) ? rubricPoints : detEval.missingKeyPoints,
        sampleAnswer: sampleFull,
        starGuide: structureGuide
      },
      assessment: {
        status: detEval.relevance,
        utteranceKind: effectiveKind,
        correctness: finalCorrectness,
        scoreEstimate: finalScore,
        fabricationDetected: isFabricated,
        evidence,
        sourceEvidenceVerified,
        semanticAssessmentVerified,
        note: isFabricated
          ? 'Phát hiện số liệu hoặc thành tích thiếu cơ sở kiểm chứng thực tế — đang yêu cầu chứng minh baseline.'
          : `Đang hỏi xoáy kiểm chứng sâu (${probeOutcome.probeType}, nhịp ${depth + 1}/3).`
      }
    };
  }

  // Probing stopped -> bridge smoothly to next question (or close session)
  const cleanedFeedback = stripDanglingProbeTeaser(spokenFeedback);
  let stopTransitionPrefix = cleanedFeedback.length >= 16
    ? cleanedFeedback
    : (finalScore >= 7.0
        ? `Cảm ơn chia sẻ vừa rồi, phần này bạn trình bày khá rõ${detEval.matchedKeyPoints[0] ? ' ở điểm ' + detEval.matchedKeyPoints[0].toLowerCase() : ''}.`
        : 'Mình ghi nhận phần trả lời vừa rồi của bạn.');
  if (depth >= 1 && (probeOutcome.stopReason === 'confirmed_fabrication' || probeOutcome.stopReason === 'confirmed_competency_gap' || probeOutcome.stopReason === 'confirmed_red_flag')) {
    stopTransitionPrefix = hrReplySafe
      ? stopTransitionPrefix
      : `${stopTransitionPrefix} Qua các nhịp hỏi xoáy vừa rồi phần này vẫn chưa có bằng chứng thực thi thuyết phục, mình khép lại chủ đề này ở đây nhé.`;
  } else if (depth >= 1 && probeOutcome.stopReason === 'resolved_adequate') {
    stopTransitionPrefix = hrReplySafe ? stopTransitionPrefix : `${stopTransitionPrefix} Phần làm rõ vừa rồi đã rõ ràng rồi.`;
  }

  const next = humanizeQuestionForSpeech(questionText(input.nextQuestion));
  const complete = !next;
  let reply = '';
  if (complete) {
    reply = (fullReplySafe && detEval.redFlagsTriggered?.length === 0 && /(?:hỏi|thắc mắc|kết thúc|đánh giá|cuối buổi)/i.test(rawFullReply))
      ? rawFullReply
      : `${stopTransitionPrefix} Đến đây là hết các câu hỏi chính rồi — trước khi tổng kết đánh giá, bạn có câu hỏi nào muốn hỏi ngược lại mình về công việc hay đội ngũ không?`;
  } else {
    const nextTopicTokens = normalize(next).split(' ').filter(w => w.length >= 4).slice(0, 6);
    const hitNextCount = nextTopicTokens.filter(t => normalize(rawFullReply).includes(t)).length;
    const modelIncludedNext = Boolean(
      fullReplySafe &&
      detEval.redFlagsTriggered?.length === 0 &&
      /\?/.test(rawFullReply) &&
      (hitNextCount >= Math.min(2, nextTopicTokens.length) ||
        (model?.probeDecision && /^stop_/.test(model.probeDecision) && rawFullReply.length >= 70 && hitNextCount >= 1))
    );
    if (modelIncludedNext) {
      reply = rawFullReply;
    } else {
      const bridgePhrase = pickNaturalVariant(`${input.currentQuestionId}:${next.slice(0, 24)}`, [
        'Tiện nói về khía cạnh này, mình hỏi thêm:',
        'Chuyển sang một tình huống thực tế khác nhé:',
        'Mình sang một ý tiếp theo:'
      ]);
      reply = `${stopTransitionPrefix} ${bridgePhrase} ${next}`;
    }
  }

  return {
    interviewerReply: reply,
    reply,
    quickFeedback,
    quickEvaluation: quickFeedback,
    interviewPhase: complete ? 'completed' : 'technical',
    decision: complete ? 'complete' : 'next_question',
    isFollowUp: false,
    utteranceKind: effectiveKind,
    probeMetadata: {
      probeType: null,
      stopReason: probeOutcome.stopReason || 'resolved_or_moved_on',
      depthReached: depth
    },
    coaching: {
      verdict,
      scoreEstimate: finalScore,
      ratingBand: finalBand,
      critique: finalCritique,
      matchedPoints: (isFabricated || detEval.redFlagsTriggered?.length > 0) ? [] : detEval.matchedKeyPoints,
      missingPoints: (isFabricated || detEval.redFlagsTriggered?.length > 0) ? rubricPoints : detEval.missingKeyPoints,
      sampleAnswer: sampleFull,
      starGuide: structureGuide
    },
    assessment: {
      status: detEval.relevance,
      utteranceKind: effectiveKind,
      correctness: finalCorrectness,
      scoreEstimate: finalScore,
      fabricationDetected: isFabricated,
      evidence,
      sourceEvidenceVerified,
      semanticAssessmentVerified,
      note: isFabricated
        ? 'Xác nhận dấu hiệu phóng đại/thiếu cơ sở kiểm chứng thực tế.'
        : 'Chấm điểm nghiêm khắc theo chuẩn BARS và tiêu chí chuyên môn của câu hỏi.'
    }
  };
}

module.exports = {
  detectTurnIntent,
  buildLiveAssessmentSystemPrompt,
  buildLiveAssessmentPrompt,
  groundLiveAssessment,
  decideLadderingProbe,
  summarizeSampleForSpeech
};
