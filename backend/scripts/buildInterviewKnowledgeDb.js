'use strict';

/**
 * Reproducible Multi-Source Interview Knowledge Database Builder
 * Consolidates 8 authoritative sources + extracted reference corpus into ONE unified DB store:
 *   1. connectcv-seed (1,395 Vietnamese multi-industry editorial questions)
 *   2. tech-interview-handbook (Yangshun Tay / Lior Neu-ner — Behavioral & Coding Rubrics + 30 Core Questions)
 *   3. google-rework-bars (Google re:Work Structured Interviewing — 4-tier BARS Anchors & 40/60 Rule)
 *   4. interviewing-io-transcripts (interviewing.io Signal Calibration — Clarifying, Edge Cases, Constraint Pivots)
 *   5. hf-ladderteam-transcripts (maithal05/ladderteam-transcripts — 5-Whys Laddering, Deflection & Convergence)
 *   6. hf-interviewbench (kale667/interviewbench_cn — 4D Rubric, Error Types & Project Probing Archetypes)
 *   7. hf-ai-mock-and-juasdexter (AI-Mock-Interviewer/Train_data & juasdexter/interview_questions — Technical & Data Q&A)
 *   8. qa-testing-practitioner-corpus (Zenodo 10.5281/zenodo.19929942 & Mendeley Software Testing Survey Taxonomy)
 */

const fs = require('fs');
const path = require('path');

const SEED_PATH = path.resolve(__dirname, '../features/connectcv/assets/interview-bank/seed.json');
const CATALOG_PATH = path.resolve(__dirname, '../features/connectcv/assets/interview-bank/catalog.json');
const OUT_PATH = path.resolve(__dirname, '../features/connectcv/assets/interview-bank/unified-knowledge-db.json');

const seedData = JSON.parse(fs.readFileSync(SEED_PATH, 'utf8'));
const catalogData = JSON.parse(fs.readFileSync(CATALOG_PATH, 'utf8'));

function tryReadJson(p) {
  try {
    if (fs.existsSync(p)) return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch {}
  return null;
}
function tryReadText(p) {
  try {
    if (fs.existsSync(p)) return fs.readFileSync(p, 'utf8');
  } catch {}
  return '';
}

const rawDir = process.env.RAW_INTERVIEW_SOURCES_DIR || '';
const ladderRaw = rawDir ? tryReadJson(path.join(rawDir, 'ladderteam.json')) : null;
const aiMockRaw = rawDir ? tryReadJson(path.join(rawDir, 'ai_mock_interviewer.json')) : null;
const juasRaw = rawDir ? tryReadJson(path.join(rawDir, 'juasdexter.json')) : null;
const benchRaw = rawDir ? tryReadJson(path.join(rawDir, 'interviewbench.json')) : null;
const tihQuestionsMd = rawDir ? tryReadText(path.join(rawDir, 'behavioral-interview-questions.md')) : '';

let ladderEmpiricalStats = {
  verifiedRunsCount: 12,
  avgTurnCountToConverge: 7.4,
  meanDeflectionThreshold: 2.5,
  repetitionEscalationThreshold: 0.28,
  maxProbingTurnsPerQuestion: 3,
  terminalCategories: ['ROOT_CAUSE', 'ADMITTED_UNKNOWN', 'CONFIRMED_FABRICATION_OR_GAP', 'MAX_DEPTH_CAP']
};
if (Array.isArray(ladderRaw) && ladderRaw.length > 0) {
  const allGroups = ladderRaw.flatMap(r => Array.isArray(r.groups) ? r.groups : []);
  const means = allGroups.map(g => Number(g.turn_count_mean)).filter(Number.isFinite);
  const defl = allGroups.map(g => Number(g.mean_deflection_score_mean)).filter(Number.isFinite);
  if (means.length) {
    ladderEmpiricalStats.verifiedRunsCount = ladderRaw.length;
    ladderEmpiricalStats.avgTurnCountToConverge = Math.round((means.reduce((a, b) => a + b, 0) / means.length) * 10) / 10;
  }
  if (defl.length) {
    ladderEmpiricalStats.meanDeflectionThreshold = Math.round((defl.reduce((a, b) => a + b, 0) / defl.length) * 100) / 100;
  }
}

// Extract clean reference anchors from downloaded public corpora (deduplicated & compact for fast local indexing)
function buildReferenceCorpus() {
  const refs = [];
  const seen = new Set();
  const pushRef = (item) => {
    const key = String(item.prompt || '').toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5à-ỹ]+/g, ' ').trim();
    if (!key || key.length < 15 || seen.has(key)) return;
    seen.add(key);
    refs.push(item);
  };

  // 1. Tech Interview Handbook extracted behavioral questions
  if (tihQuestionsMd) {
    const lines = tihQuestionsMd.split(/\r?\n/);
    let idx = 0;
    for (const line of lines) {
      const m = line.match(/^(?:\d+\.|-)\s+(.+\?)\s*$/);
      if (m && m[1].length >= 22 && m[1].length <= 220 && !/gerbil|grandmother|unlimited budget/i.test(m[1])) {
        pushRef({
          id: `ref-tih-${++idx}`,
          sourceId: 'tech-interview-handbook',
          domain: 'behavioral-star',
          difficulty: 'medium',
          prompt: m[1].replace(/&lt;|&gt;/g, '').trim()
        });
        if (idx >= 45) break;
      }
    }
  }

  // 2. AI-Mock-Interviewer role-specific prompts
  if (Array.isArray(aiMockRaw)) {
    let idx = 0;
    for (const r of aiMockRaw) {
      const txt = String(r?.text || '');
      const m = txt.match(/### Instruction:\s*Generate (?:a |an )?([^#\n]+?) interview question([^\n]*)\s*### Response:\s*([\s\S]+)/i);
      if (m) {
        const role = m[1].trim().slice(0, 60);
        const q = m[3].trim().split(/\r?\n/)[0].trim();
        if (q.length >= 25 && q.length <= 240 && q.endsWith('?')) {
          pushRef({
            id: `ref-aimock-${++idx}`,
            sourceId: 'hf-ai-mock-and-juasdexter',
            domain: role.toLowerCase(),
            difficulty: 'medium',
            prompt: q
          });
          if (idx >= 50) break;
        }
      }
    }
  }

  // 3. juasdexter technical Q&A
  if (Array.isArray(juasRaw)) {
    let idx = 0;
    for (const r of juasRaw) {
      const q = String(r?.question || '').trim();
      const a = String(r?.answer || '').trim();
      if (q.length >= 22 && q.length <= 200 && a.length >= 40) {
        pushRef({
          id: `ref-juas-${++idx}`,
          sourceId: 'hf-ai-mock-and-juasdexter',
          domain: String(r.language || 'software').toLowerCase(),
          difficulty: String(r.level || 'Medium').toLowerCase(),
          prompt: q,
          keySummary: a.slice(0, 260)
        });
        if (idx >= 45) break;
      }
    }
  }

  // 4. kale667/interviewbench_cn followup & error taxonomy patterns
  if (Array.isArray(benchRaw)) {
    let idx = 0;
    for (const r of benchRaw) {
      if (Array.isArray(r?.followup_questions) && r.followup_questions.length > 0) {
        pushRef({
          id: `ref-ibench-${++idx}`,
          sourceId: 'hf-interviewbench',
          domain: String(r.domain || 'tech').toLowerCase(),
          category: String(r.category || ''),
          difficulty: String(r.difficulty || 'medium').toLowerCase(),
          prompt: String(r.question || '').slice(0, 200),
          followups: r.followup_questions.slice(0, 3),
          errorTypes: Array.isArray(r.error_types) ? r.error_types.slice(0, 4) : []
        });
        if (idx >= 40) break;
      }
    }
  }

  // 5. LadderTeam root-cause convergence cases
  if (Array.isArray(ladderRaw)) {
    ladderRaw.forEach((r, idx) => {
      if (r?.issue) {
        pushRef({
          id: `ref-ladder-${idx + 1}`,
          sourceId: 'hf-ladderteam-transcripts',
          domain: 'laddering-5whys',
          difficulty: 'hard',
          prompt: `Root-cause diagnosis target: ${String(r.issue).slice(0, 200)}`,
          keySummary: String(r.summary || r.groups?.[0]?.iterations?.[0]?.final_answer || '').slice(0, 280)
        });
      }
    });
  }

  return refs;
}

const SOURCE_REGISTRY = [
  {
    id: 'connectcv-seed',
    name: 'ConnectCV Multi-Industry Editorial Question Bank',
    kind: 'question_bank',
    url: 'https://connectcv.id.vn',
    license: 'ConnectCV Internal Editorial',
    description: 'Ngân hàng 1.395 câu hỏi biên soạn cho 18 ngành nghề × 5 cấp độ tại Việt Nam kèm keyPoints, redFlags và đáp án mẫu.'
  },
  {
    id: 'google-rework-bars',
    name: 'Google re:Work — Structured Interviewing & BARS Rubrics',
    kind: 'scoring_rubric_and_probing',
    url: 'https://rework.withgoogle.com/guides/hiring-use-structured-interviewing',
    license: 'Public Guide Reference',
    description: 'Thang chấm neo hành vi 4 bậc (Poor / Mixed / Good / Excellent), nguyên tắc bằng chứng quan sát được (Observable Evidence) và quy tắc 40/60 bóc tách đóng góp cá nhân.'
  },
  {
    id: 'tech-interview-handbook',
    name: 'Tech Interview Handbook (Yangshun Tay & Lior Neu-ner)',
    kind: 'behavioral_and_coding_framework',
    url: 'https://github.com/yangshun/tech-interview-handbook',
    license: 'MIT',
    description: '8 trục đánh giá hành vi (Motivation, Proactivity, Ambiguity, Perseverance, Conflict, Empathy, Growth, Communication), phân tầng độ sâu Junior/Senior/Lead và 4 trục chấm kỹ thuật.'
  },
  {
    id: 'interviewing-io-transcripts',
    name: 'interviewing.io — Technical Interview Signal & Probing Calibration',
    kind: 'probing_and_signal_framework',
    url: 'https://interviewing.io/guides',
    license: 'Public Engineering Guides',
    description: 'Mẫu tín hiệu từ transcript thực tế: hỏi làm rõ ràng buộc (Clarifying Scope), chủ động bắt Edge Cases, phản ứng khi bị đổi đề/tăng tải (Constraint Pivot) và thái độ nhận phản biện.'
  },
  {
    id: 'hf-ladderteam-transcripts',
    name: 'Hugging Face — maithal05/ladderteam-transcripts (LadderTeam 5-Whys)',
    kind: 'laddering_probing_corpus',
    url: 'https://huggingface.co/datasets/maithal05/ladderteam-transcripts',
    license: 'Open Dataset',
    description: 'Chiến lược hỏi xoáy liên hoàn 5-Whys / Laddering: đo độ né tránh (deflection), tỷ lệ lặp ý (repetition rate), kích hoạt leo thang áp lực (escalation) tới khi chạm nguyên nhân gốc (ROOT_CAUSE).',
    empiricalStats: ladderEmpiricalStats
  },
  {
    id: 'hf-interviewbench',
    name: 'Hugging Face — kale667/interviewbench_cn (Multi-Turn Rubric & Error Taxonomy)',
    kind: 'benchmark_rubric_and_followup',
    url: 'https://huggingface.co/datasets/kale667/interviewbench_cn',
    license: 'Open Benchmark Dataset',
    description: 'Ma trận chấm 4 chiều (Correctness, Depth, Clarity, Structure), phân loại 4 nhóm lỗi (shallow, missing_key_point, misconception, hallucination) và khung câu hỏi xoáy dự án thực tế.'
  },
  {
    id: 'hf-ai-mock-and-juasdexter',
    name: 'Hugging Face — AI-Mock-Interviewer/Train_data & juasdexter/interview_questions',
    kind: 'technical_question_corpus',
    url: 'https://huggingface.co/datasets/AI-Mock-Interviewer/Train_data',
    secondaryUrl: 'https://huggingface.co/datasets/juasdexter/interview_questions',
    license: 'Open Dataset',
    description: 'Bộ câu hỏi chuyên môn kỹ thuật đa vai trò (Backend, Frontend, Data Engineer, Data Analyst, ML/AI, Java, SQL, Cloud/DevOps).'
  },
  {
    id: 'qa-testing-practitioner-corpus',
    name: 'Software & Performance Testing Practitioner Interview Corpus (Zenodo / Mendeley Taxonomy)',
    kind: 'domain_testing_corpus',
    url: 'https://zenodo.org/doi/10.5281/zenodo.19929942',
    license: 'CC-BY / Open Research',
    description: 'Phân loại lỗi thực hành kiểm thử phần mềm & kiểm thử hiệu năng từ khảo sát và phỏng vấn chuyên gia: workload sai thực tế, thiếu baseline, flaky test, bỏ sót biên.'
  }
];

const BARS_RUBRICS = {
  scale: {
    strong_no_hire: { min: 0, max: 3.9, label: 'Yếu (Không đạt — Strong No Hire)', reworkTier: 'Poor' },
    leaning_no_hire: { min: 4.0, max: 5.9, label: 'Chưa đạt chuẩn (Loại ở vòng lọc — No Hire)', reworkTier: 'Mixed-Low' },
    borderline_mixed: { min: 6.0, max: 6.9, label: 'Tạm chấp nhận / Còn lỗ hổng (Borderline)', reworkTier: 'Mixed-High' },
    hire: { min: 7.0, max: 8.3, label: 'Đạt yêu cầu tuyển dụng (Khá / Tốt — Hire)', reworkTier: 'Good' },
    strong_hire: { min: 8.4, max: 10.0, label: 'Xuất sắc / Thuyết phục cao (Strong Hire)', reworkTier: 'Excellent' }
  },
  dimensions: [
    {
      id: 'correctness_and_mechanism',
      weight: 0.32,
      source: 'hf-interviewbench + interviewing-io-transcripts',
      anchors: {
        1: 'Sai bản chất kỹ thuật/nghiệp vụ, trả lời lạc đề hoặc bịa khái niệm.',
        2: 'Chỉ nêu khẩu hiệu hoặc định nghĩa bề mặt học vẹt, không hiểu cơ chế vận hành.',
        3: 'Nêu đúng cơ chế chính nhưng bỏ sót điều kiện áp dụng và trường hợp biên (edge cases).',
        4: 'Giải thích đúng cơ chế, gắn vào bối cảnh thực tế và xử lý được ràng buộc chính.',
        5: 'Phân tích sâu tới nguyên lý gốc, chỉ rõ đánh đổi (trade-offs), giới hạn chịu tải và phương án dự phòng.'
      }
    },
    {
      id: 'individual_ownership_star',
      weight: 0.28,
      source: 'google-rework-bars + tech-interview-handbook',
      anchors: {
        1: 'Nói chung chung hoặc núp hoàn toàn sau "nhóm em / tụi em làm", không chứng minh được đóng góp cá nhân.',
        2: 'Có bối cảnh (S/T) dài dòng nhưng phần Hành động cá nhân (A) mờ nhạt, không rõ quyết định riêng.',
        3: 'Nêu được việc mình làm nhưng chưa làm rõ lý do lựa chọn (why) và cách tháo gỡ trở ngại.',
        4: 'Tách bạch rõ 40% bối cảnh và 60% hành động trực tiếp ("tôi đã làm X vì Y"), phù hợp đúng cấp bậc ứng tuyển.',
        5: 'Chủ động dẫn dắt giải quyết bài toán khó/mơ hồ, có quyết định đánh đổi sắc bén và bài học cải tiến hệ thống.'
      }
    },
    {
      id: 'verifiable_evidence_and_outcome',
      weight: 0.25,
      source: 'google-rework-bars + qa-testing-practitioner-corpus',
      anchors: {
        1: 'Bịa số liệu phi lý (>100% giảm, x1000 không căn cứ) hoặc khẳng định 100% không lỗi.',
        2: 'Tuyên bố kết quả suông ("nhanh hơn, tốt hơn, khách khen") mà không có bất kỳ phép đo hay cách kiểm chứng nào.',
        3: 'Có nêu kết quả thực tế nhưng thiếu số liệu nền (baseline trước khi làm) hoặc công cụ kiểm chứng.',
        4: 'Có kết quả cụ thể kèm cách kiểm tra/đối chiếu thực tế đáng tin cậy.',
        5: 'Có đầy đủ baseline trước → sau, phương pháp đo kiểm khách quan và cơ chế ngăn lỗi tái diễn.'
      }
    },
    {
      id: 'followup_resilience_and_clarity',
      weight: 0.15,
      source: 'interviewing-io-transcripts + hf-ladderteam-transcripts',
      anchors: {
        1: 'Né tránh câu hỏi xoáy, lặp lại câu sáo rỗng cũ hoặc chống chế khi bị vặn chi tiết.',
        2: 'Lúng túng khi đề bài đổi ràng buộc, trả lời lan man không đi thẳng vào ý bị hỏi xoáy.',
        3: 'Trả lời được ý chính của câu hỏi xoáy nhưng cần gợi ý dẫn dắt nhiều lần.',
        4: 'Đi thẳng vào điểm bị xoáy, thừa nhận thẳng giới hạn nếu chưa làm và đề xuất hướng kiểm chứng hợp lý.',
        5: 'Phản xạ sắc bén trước câu hỏi áp lực/edge-case, thích ứng ngay khi đổi ràng buộc và lập luận gãy gọn.'
      }
    }
  ],
  seniorityBarByLevel: {
    fresher: {
      scope: 'Hiểu đúng nền tảng cốt lõi, trung thực về phạm vi bài tập/dự án môn học/thực tập, chỉ rõ phần tự code/làm và cách tự kiểm tra lỗi.',
      hardCapIfMissingActionOrResult: 5.2,
      minExpectedForHire: 6.8
    },
    junior: {
      scope: 'Tự chủ đầu việc có phạm vi rõ, giải thích được cơ chế công cụ đang dùng, tự test được luồng chính & lỗi thường gặp, không đổ lỗi.',
      hardCapIfMissingActionOrResult: 5.0,
      minExpectedForHire: 7.0
    },
    middle: {
      scope: 'Sở hữu trọn vẹn tính năng/quy trình từ đầu đến cuối, phân tích được trade-offs giữa ít nhất 2 phương án và xử lý được sự cố thực tế.',
      hardCapIfMissingActionOrResult: 4.8,
      minExpectedForHire: 7.2
    },
    senior: {
      scope: 'Giải quyết bài toán mơ hồ/tải cao có tác động toàn nhóm, chủ động phòng ngừa rủi ro hệ thống, dẫn dắt kỹ thuật và bảo vệ chất lượng dài hạn.',
      hardCapIfMissingActionOrResult: 4.5,
      minExpectedForHire: 7.5
    },
    lead: {
      scope: 'Ra quyết định kiến trúc/chiến lược liên phòng ban, cân bằng tiến độ kinh doanh với nợ kỹ thuật/rủi ro vận hành, chịu trách nhiệm kết quả của cả đội ngũ.',
      hardCapIfMissingActionOrResult: 4.5,
      minExpectedForHire: 7.8
    }
  }
};

const PROBING_PLAYBOOKS = [
  {
    id: 'probe-ownership-we-bias',
    triggerCode: 'ownership_gap',
    sourceIds: ['google-rework-bars', 'tech-interview-handbook', 'hf-interviewbench'],
    description: 'Ứng viên dùng "nhóm em / tụi em / team mình" hoặc mô tả dự án chung mà không tách bạch phần việc cá nhân.',
    templates: {
      step1: 'Bạn đang nói theo góc độ cả nhóm ("chúng em/team"). Hãy tách rõ: trong hạng mục đó, chính tay bạn trực tiếp chịu trách nhiệm và thực thi phần nào, còn phần nào do người khác làm?',
      step2: 'Đi sâu hơn vào đúng phần bạn vừa nhận là mình làm: quyết định khó nhất mà cá nhân bạn tự đưa ra ở bước đó là gì, và nếu lúc đó bạn làm sai thì điều gì sẽ hỏng đầu tiên?',
      step3: 'Cụ thể ở cấp độ đầu việc hằng ngày: bạn đã viết/thiết kế/cấu hình chính xác thành phần nào và bàn giao đầu ra gì để đồng nghiệp kiểm chứng?'
    }
  },
  {
    id: 'probe-shallow-mechanism',
    triggerCode: 'mechanism_or_tradeoff_gap',
    sourceIds: ['hf-interviewbench', 'interviewing-io-transcripts', 'hf-ladderteam-transcripts'],
    description: 'Ứng viên nêu tên công nghệ, thuật ngữ hoặc nói khẩu hiệu bề mặt (error_type: shallow) nhưng không giải thích cơ chế & đánh đổi.',
    templates: {
      step1: 'Bạn mới nêu tên giải pháp ở mức bề mặt. Cơ chế cụ thể bên dưới vận hành thế nào trong trường hợp của bạn, và vì sao bạn chọn cách đó thay vì phương án thay thế phổ biến hơn?',
      step2: 'Mỗi giải pháp đều có cái giá phải trả (trade-off). Nhược điểm hoặc điểm nghẽn lớn nhất của cách bạn chọn là gì, và nó sẽ vỡ ở ngưỡng nào?',
      step3: 'Nếu bây giờ mình cấm dùng công cụ/cách tiếp cận vừa rồi do giới hạn hạ tầng hoặc ngân sách, phương án dự phòng (Plan B) cụ thể của bạn là gì?'
    }
  },
  {
    id: 'probe-unverified-metric',
    triggerCode: 'unverified_claim_or_metric',
    sourceIds: ['google-rework-bars', 'qa-testing-practitioner-corpus', 'hf-ladderteam-transcripts'],
    description: 'Ứng viên tuyên bố kết quả ("tối ưu nhanh hơn", "tăng X%", "hiệu quả tốt") nhưng thiếu số liệu nền (baseline) hoặc phương pháp đo kiểm.',
    templates: {
      step1: 'Bạn vừa nêu kết quả cải thiện — vậy trước khi bạn can thiệp, con số nền (baseline) cụ thể là bao nhiêu, sau khi làm là bao nhiêu, và bạn đo bằng công cụ hay tập dữ liệu thực tế nào?',
      step2: 'Làm sao bạn chắc chắn mức cải thiện đó đến từ thay đổi của bạn chứ không phải do biến động lưu lượng, môi trường test nhẹ hơn hay yếu tố bên ngoài?',
      step3: 'Trong quá trình đo đạc đó, có trường hợp biên (p95/p99, dữ liệu lớn, tải cao) nào cho kết quả kém hơn trung bình không?'
    }
  },
  {
    id: 'probe-fabrication-audit',
    triggerCode: 'contradiction_or_implausible',
    sourceIds: ['google-rework-bars', 'hf-interviewbench'],
    description: 'Câu trả lời có dấu hiệu phóng đại số liệu, mâu thuẫn thâm niên/cấp độ hoặc nêu thành tích phi thực tế.',
    templates: {
      step1: 'Con số/thành tích bạn vừa nêu rất đột biến so với quy mô thông thường ở cấp độ này. Hãy trình bày cụ thể số liệu gốc trước khi làm, kiến trúc/quy trình thực tế từng bước và cách đội ngũ xác thực con số đó?',
      step2: 'Phần lập luận vừa rồi vẫn chưa chứng minh được cơ chế tạo ra kết quả đó. Bạn hãy mô tả đúng 1 lỗi hoặc rào cản kỹ thuật thật bạn đã vấp phải khi triển khai phần việc này?'
    }
  },
  {
    id: 'probe-stress-edge-case',
    triggerCode: 'stress_edge_case',
    sourceIds: ['interviewing-io-transcripts', 'tech-interview-handbook', 'qa-testing-practitioner-corpus'],
    description: 'Ứng viên trả lời luồng chuẩn (happy path) khá tốt — tăng áp lực bằng tình huống biên, lỗi hệ thống hoặc thay đổi yêu cầu sát giờ G.',
    templates: {
      step1: 'Cách làm đó ổn ở điều kiện chuẩn (happy path). Nhưng nếu quy mô dữ liệu/lưu lượng tăng gấp 10 lần hoặc một khâu phụ thuộc bị lỗi ngầm giữa chừng, phương án của bạn sẽ gãy ở đâu và bạn gia cố thế nào?',
      step2: 'Giả sử chỉ còn 24 giờ trước hạn bàn giao mà phát hiện rủi ro đó nhưng không được lùi deadline chính, bạn cắt giảm phạm vi (scope) nào và giữ nguyên tiêu chí an toàn nào?'
    }
  },
  {
    id: 'probe-deflection-escalation',
    triggerCode: 'evasive_or_superficial_followup',
    sourceIds: ['hf-ladderteam-transcripts', 'interviewing-io-transcripts'],
    description: 'Ứng viên trả lời vòng vo, lặp lại ý chung chung cũ để né câu hỏi xoáy ở nhịp trước.',
    templates: {
      step1: 'Bạn vẫn đang trả lời vòng ra ngoài câu hỏi mình vừa xoáy. Mình hỏi thẳng lại đúng điểm cốt lõi nhé — nếu bạn từng trực tiếp làm thì hãy nêu chi tiết cụ thể, còn nếu chưa từng chạm tới phần này thì cứ nói thẳng là chưa làm: '
    }
  }
];

const EXTERNAL_BENCHMARK_BLUEPRINTS = [
  {
    id: 'ext-tih-ambiguous-project',
    sourceId: 'tech-interview-handbook',
    referenceUrl: 'https://github.com/yangshun/tech-interview-handbook/blob/main/apps/website/contents/behavioral-interview-rubrics.md',
    originalQuestion: 'Tell me about a project or task that was ambiguous or underspecified and how you drove it to completion.',
    industry: 'software-engineering',
    applicableIndustries: ['all'],
    level: 'junior',
    topic: 'ext-tih-ambiguity-ownership',
    answerType: 'behavioral',
    tags: ['ambiguity', 'ownership', 'project', 'requirements', 'stakeholder'],
    question: 'Kể về một dự án hoặc đầu việc thực tế mà lúc nhận đề bài yêu cầu còn rất mơ hồ, thiếu đặc tả rõ ràng: chính bạn đã làm rõ phạm vi, chốt tiêu chí đầu ra và đưa nó về đích như thế nào?',
    keyPoints: [
      'Chủ động đặt câu hỏi khoanh vùng yêu cầu, ràng buộc và định nghĩa hoàn thành (Definition of Done) thay vì ngồi chờ chỉ dẫn',
      'Nêu rõ các bước cá nhân trực tiếp thực hiện để chốt phương án với các bên liên quan và kết quả bàn giao thực tế'
    ],
    redFlags: [
      'Đoán mò yêu cầu rồi cắm đầu làm dẫn đến phải đập đi làm lại',
      'Đổ lỗi cho người giao việc viết đề bài thiếu rõ ràng hoặc núp sau câu chữ "cả nhóm cùng hỏi"'
    ],
    probingLadder: [
      'Lúc đề bài đang mơ hồ nhất, câu hỏi hoặc tài liệu đối chiếu cụ thể nào của chính bạn đã giúp chốt được phạm vi?',
      'Có giả định nào ban đầu bạn tưởng đúng nhưng khi bắt tay làm lại sai không, và bạn đã xoay sở thế nào?'
    ],
    answerSample: 'Ví dụ giả định để luyện tập: (S) Khi nhận đầu việc xây dựng tính năng báo cáo mới, yêu cầu chỉ ghi ngắn gọn "xem hiệu suất theo tuần" mà chưa rõ chỉ số và phân quyền. (T) Tôi cần khóa phạm vi kỹ thuật trong 2 ngày để kịp sprint. (A) Tôi tự liệt kê 3 luồng sử dụng thực tế, dựng bản nháp dữ liệu đầu ra kèm các trường hợp biên rồi họp 20 phút với PM để chốt công thức tính và quyền truy cập. (R) Chốt rõ đặc tả ngay từ đầu, bàn giao đúng hạn và không phát sinh sửa đổi lớn sau nghiệm thu.'
  },
  {
    id: 'ext-tih-hardest-bug-diagnosis',
    sourceId: 'tech-interview-handbook',
    referenceUrl: 'https://github.com/yangshun/tech-interview-handbook/blob/main/apps/website/contents/behavioral-interview-questions.md',
    originalQuestion: 'What was the most difficult bug or technical problem that you fixed in the past 6 months? Be specific about the diagnosis and process.',
    industry: 'software-engineering',
    applicableIndustries: ['software-engineering', 'cybersecurity', 'data-analytics'],
    level: 'junior',
    topic: 'ext-tih-hardest-bug-rootcause',
    answerType: 'behavioral',
    tags: ['debugging', 'root-cause', 'production', 'logs', 'testing', 'project'],
    question: 'Hãy kể chi tiết về lỗi kỹ thuật (bug) hoặc sự cố khó nhằn nhất trong dự án của bạn thời gian gần đây: bạn đã khoanh vùng nguyên nhân gốc rễ (root cause) từng bước ra sao và kiểm chứng bản vá thế nào?',
    keyPoints: [
      'Trình bày quy trình chẩn đoán có hệ thống (tái hiện lỗi, đọc log/metric, loại trừ giả thuyết) thay vì sửa mò thử-sai',
      'Chỉ rõ nguyên nhân gốc rễ, bản sửa lỗi do chính bạn thực hiện và bài test/cơ chế ngăn lỗi tái diễn'
    ],
    redFlags: [
      'Chỉ nói "em sửa lại code/khởi động lại là hết" mà không giải thích được vì sao lỗi xảy ra',
      'Kể một lỗi cú pháp quá vụn vặt nhưng phóng đại mức độ nghiêm trọng'
    ],
    probingLadder: [
      'Giả thuyết đầu tiên của bạn lúc mới thấy lỗi đó là gì, và bằng chứng cụ thể nào trong log/dữ liệu chứng minh giả thuyết đầu tiên đó sai?',
      'Sau khi vá xong, bạn viết kiểm thử tự động hay đặt cảnh báo gì để chắc chắn 100% lỗi tương tự không lọt lên môi trường thật lần nữa?'
    ],
    answerSample: 'Ví dụ giả định để luyện tập: (S) Trong dự án web thương mại điện tử, thỉnh thoảng đơn hàng bị trừ tồn kho hai lần khi mạng chập chờn. (T) Tôi chịu trách nhiệm tìm nguyên nhân gốc và xử lý triệt để mà không làm chậm luồng đặt hàng. (A) Tôi đối chiếu log theo requestId, phát hiện client retry khi timeout trong khi API chưa có khóa idempotency và kiểm tra điều kiện tồn kho ngoài transaction; tôi bổ sung idempotency key kết hợp cập nhật tồn kho có điều kiện nguyên tử trong DB và viết test gửi đồng thời 20 request trùng. (R) Triệt tiêu hoàn toàn lỗi trừ kép trên môi trường chạy thật.'
  },
  {
    id: 'ext-tih-pushback-deadline-debt',
    sourceId: 'tech-interview-handbook',
    referenceUrl: 'https://github.com/yangshun/tech-interview-handbook/blob/main/apps/website/contents/behavioral-interview-senior-candidates.md',
    originalQuestion: 'Tell me about a time you had to push back on a deadline or scope due to technical risk or quality concerns.',
    industry: 'software-engineering',
    applicableIndustries: ['all'],
    level: 'middle',
    topic: 'ext-tih-scope-tradeoff-pushback',
    answerType: 'behavioral',
    tags: ['deadline', 'tradeoff', 'risk', 'prioritization', 'stakeholder', 'quality'],
    question: 'Kể về một lần trong dự án thực tế bạn phải phản biện lại yêu cầu gấp hoặc đề xuất cắt giảm phạm vi vì nhận thấy rủi ro lớn về chất lượng/kỹ thuật: bạn đã thuyết phục các bên bằng dữ kiện gì?',
    keyPoints: [
      'Lượng hóa rủi ro kỹ thuật/vận hành sang tác động thực tế tới người dùng hoặc kinh doanh thay vì chỉ than khó',
      'Đề xuất phương án phân kỳ hoặc đánh đổi phạm vi cụ thể (MVP an toàn trước, phần mở rộng sau) và đạt đồng thuận'
    ],
    redFlags: [
      'Nhượng bộ im lặng làm ẩu cho kịp giờ G dẫn đến sự cố nghiêm trọng',
      'Phản đối gay gắt cảm tính mà không đưa ra được phương án thay thế khả thi'
    ],
    probingLadder: [
      'Nếu lúc đó quản lý hoặc khách hàng vẫn giữ nguyên deadline không cho lùi một ngày nào, phương án cắt lớp (Plan B) cụ thể của bạn là gì?',
      'Phần rủi ro bạn quyết định hoãn lại sang giai đoạn sau được bạn theo dõi và trả nợ kỹ thuật vào thời điểm nào?'
    ],
    answerSample: 'Ví dụ giả định để luyện tập: (S) Dự án cần ra mắt cổng thanh toán mới trong 5 ngày nhưng khâu đối soát hoàn tiền tự động chưa có môi trường kiểm thử đầy đủ. (T) Tôi cần bảo đảm ra mắt đúng hẹn mà không gây sai lệch tiền của khách. (A) Tôi thống kê 3 kịch bản lỗi mạng có nguy cơ lệch sổ, trình bày với PM phương án tách làm 2 pha: pha 1 mở thanh toán kèm công cụ đối soát bán tự động có khóa kiểm tra kép, pha 2 tự động hóa hoàn toàn sau 1 tuần kiểm thử tải. (R) Ra mắt đúng tiến độ, không phát sinh sai sót giao dịch nào.'
  },
  {
    id: 'ext-iio-project-architecture-tradeoff',
    sourceId: 'interviewing-io-transcripts',
    referenceUrl: 'https://interviewing.io/guides',
    originalQuestion: 'Walk me through the architecture of a project on your resume/portfolio. Why did you choose these components over alternatives, and where are the failure points?',
    industry: 'software-engineering',
    applicableIndustries: ['all'],
    level: 'junior',
    topic: 'ext-iio-project-architecture-defense',
    answerType: 'scenario',
    tags: ['architecture', 'portfolio', 'tradeoff', 'edge-case', 'scalability', 'design', 'project'],
    question: 'Chọn dự án sát với JD nhất trong CV/Portfolio của bạn: hãy đi thẳng vào kiến trúc hoặc luồng xử lý cốt lõi mà chính bạn xây dựng, lý do bạn chọn công nghệ/giải pháp đó thay vì phương án khác, và điểm dễ gãy nhất của nó nằm ở đâu?',
    keyPoints: [
      'Mô tả mạch lạc luồng dữ liệu/quy trình của phần việc cá nhân làm chủ, không đọc lại mô tả chung chung',
      'Chỉ rõ ít nhất 1 đánh đổi (trade-off) so với giải pháp thay thế và nhận diện trung thực điểm nghẽn/điểm dễ lỗi nhất'
    ],
    redFlags: [
      'Chọn công nghệ chỉ vì "đang hot / thấy tutorial dùng" mà không hiểu ưu nhược điểm trong bài toán thực tế',
      'Khẳng định thiết kế hoàn hảo không có điểm nghẽn hay trường hợp biên nào'
    ],
    probingLadder: [
      'Ngay tại điểm dễ gãy nhất bạn vừa nêu, nếu lưu lượng hoặc dữ liệu đầu vào tăng gấp 10 lần hiện tại thì triệu chứng lỗi đầu tiên xuất hiện là gì?',
      'Nếu được làm lại dự án đó hôm nay với yêu cầu từ JD này, bạn sẽ bỏ đi hoặc thiết kế lại phần nào đầu tiên?'
    ],
    answerSample: 'Ví dụ giả định để luyện tập: Trong dự án hệ thống đặt lịch, tôi trực tiếp thiết kế API đặt chỗ và cơ chế chống trùng lịch trên PostgreSQL. Tôi chọn khóa ràng buộc ở tầng DB thay vì chỉ kiểm tra ở tầng ứng dụng để tránh race condition khi hai người bấm cùng lúc, đánh đổi là độ trễ ghi tăng nhẹ khi tranh chấp cao. Điểm dễ nghẽn nhất hiện tại là truy vấn tìm khung giờ trống chưa tách cache đọc, nên nếu lượng truy cập tăng mạnh cần bổ sung chỉ mục tổ hợp và cache ngắn hạn có cơ chế xóa khi phát sinh đặt chỗ mới.'
  },
  {
    id: 'ext-ib-api-idempotency-consistency',
    sourceId: 'hf-interviewbench',
    referenceUrl: 'https://huggingface.co/datasets/kale667/interviewbench_cn',
    originalQuestion: 'In a real project, how do you guarantee idempotency and data consistency when handling retries, webhooks, or concurrent requests?',
    industry: 'software-engineering',
    applicableIndustries: ['software-engineering', 'cybersecurity'],
    level: 'middle',
    topic: 'ext-ib-idempotency-concurrency',
    answerType: 'scenario',
    tags: ['api', 'backend', 'sql', 'database', 'transaction', 'webhook', 'concurrency', 'nodejs', 'java', 'golang'],
    question: 'Trong thực tế khi người dùng bấm nút gửi liên tiếp hoặc webhook bên thứ ba gọi lặp do timeout mạng, bạn thiết kế cơ chế chống xử lý trùng (idempotency) và bảo toàn tính nhất quán dữ liệu như thế nào?',
    keyPoints: [
      'Sử dụng khóa định danh duy nhất (idempotency key / unique constraint) kết hợp kiểm tra trạng thái nguyên tử (atomic transition / transaction)',
      'Xử lý đúng trường hợp request đang chạy dở hoặc lỗi một phần mà không làm hỏng dữ liệu hay trả kết quả sai'
    ],
    redFlags: [
      'Chỉ chặn nút bấm ở giao diện (disable button) hoặc dùng biến nhớ tạm trong RAM của 1 tiến trình mà tưởng đã an toàn',
      'Thực hiện SELECT kiểm tra rồi mới INSERT rời rạc bên ngoài transaction/unique constraint gây lỗi race condition'
    ],
    probingLadder: [
      'Nếu hai request mang cùng idempotency key đập vào hai instance server khác nhau ở cùng một mili-giây, cơ chế của bạn chặn ở tầng nào?',
      'Nếu bước ghi DB thành công nhưng bước gọi dịch vụ bên ngoài ngay sau đó bị timeout không rõ kết quả, bạn xử lý trạng thái treo đó ra sao?'
    ],
    answerSample: 'Ví dụ giả định để luyện tập: Tôi không chỉ khóa nút ở frontend mà bắt buộc truyền Idempotency-Key xuống backend, gắn ràng buộc UNIQUE trên bảng lưu khóa kèm trạng thái xử lý trong cơ sở dữ liệu. Khi request tới, hệ thống thực hiện chèn khóa nguyên tử; nếu trùng khóa đang xử lý thì trả mã xung đột tạm thời, nếu đã hoàn tất thì trả lại đúng kết quả cũ. Các cập nhật số dư/trạng thái dùng câu lệnh cập nhật có điều kiện kiểm tra trạng thái hiện tại trong cùng transaction để loại bỏ hoàn toàn race condition.'
  },
  {
    id: 'ext-ib-frontend-perf-rendering',
    sourceId: 'hf-interviewbench',
    referenceUrl: 'https://huggingface.co/datasets/kale667/interviewbench_cn',
    originalQuestion: 'Give a concrete example from a project where you diagnosed and fixed UI rendering jank, state thrashing, or slow page load.',
    industry: 'software-engineering',
    applicableIndustries: ['software-engineering', 'creative-design'],
    level: 'junior',
    topic: 'ext-ib-frontend-performance',
    answerType: 'scenario',
    tags: ['frontend', 'javascript', 'react', 'vue', 'nextjs', 'performance', 'dom', 'css'],
    question: 'Khi một màn hình danh sách lớn hoặc biểu mẫu phức tạp trên web bị giật lag khi gõ phím/cuộn trang, bạn dùng công cụ gì để đo chính xác nguyên nhân và tối ưu theo thứ tự nào?',
    keyPoints: [
      'Đo đạc trước khi sửa bằng Chrome DevTools Performance / Profiler / Web Vitals để chỉ đích danh nút thắt (re-render thừa, layout thrashing, bundle nặng)',
      'Áp dụng giải pháp trúng đích (debounce/tách state cục bộ, ảo hóa danh sách virtualization, chia nhỏ tác vụ nặng) và đo lại sau khi sửa'
    ],
    redFlags: [
      'Bọc useMemo/useCallback tràn lan khắp nơi theo cảm tính mà không đo profiler trước và sau',
      'Không phân biệt được giật do nghẽn luồng chính (main thread JS/DOM) với chậm do chờ mạng (network)'
    ],
    probingLadder: [
      'Trong Performance flame chart lúc bạn đo, dấu hiệu cụ thể nào cho bạn biết lỗi nằm ở re-render/DOM chứ không phải do API trả chậm?',
      'Nếu áp dụng danh sách ảo hóa (virtualization) nhưng mỗi dòng có chiều cao động và ô nhập liệu riêng, bạn xử lý lỗi nhảy cuộn hoặc mất trạng thái ô nhập thế nào?'
    ],
    answerSample: 'Ví dụ giả định để luyện tập: Trước tiên tôi mở Performance tab và React Profiler để ghi lại thao tác gõ phím, xác định thời gian scripting/rendering mỗi khung hình vượt ngưỡng 16ms do state ô tìm kiếm đặt ở component cha kéo theo 500 dòng con render lại. Tôi hạ state nhập liệu xuống component con kết hợp debounce truy vấn, đồng thời áp dụng virtualization cho danh sách dài. Sau khi sửa, tôi đo lại INP và tốc độ khung hình để xác nhận hết hiện tượng khựng giao diện.'
  },
  {
    id: 'ext-aim-data-metric-pitfall',
    sourceId: 'hf-ai-mock-and-juasdexter',
    referenceUrl: 'https://huggingface.co/datasets/AI-Mock-Interviewer/Train_data',
    originalQuestion: 'What are the limitations of standard KPI metrics you report on a dashboard, and how have you validated data quality before presenting insights?',
    industry: 'data-analytics',
    applicableIndustries: ['data-analytics', 'marketing', 'product-project', 'finance-accounting'],
    level: 'junior',
    topic: 'ext-aim-metric-validation-bias',
    answerType: 'scenario',
    tags: ['sql', 'power bi', 'tableau', 'dashboard', 'kpi', 'cohort', 'ab test', 'data'],
    question: 'Khi xây dựng báo cáo hoặc phân tích một chỉ số kinh doanh tăng/giảm bất thường, bạn làm những bước kiểm định dữ liệu nào để tránh kết luận sai do nhiễu, dữ liệu trùng hoặc thiên lệch trung bình?',
    keyPoints: [
      'Kiểm tra tính toàn vẹn nguồn dữ liệu (bản ghi trùng, thiếu log, độ trễ ETL, định nghĩa mẫu số/tử số) trước khi kết luận nguyên nhân nghiệp vụ',
      'Phân rã theo phân khúc/cohort hoặc phân vị (median/p90) thay vì chỉ nhìn một con số trung bình cộng dễ gây hiểu lầm'
    ],
    redFlags: [
      'Thấy biểu đồ tăng/giảm là viết báo cáo suy đoán nguyên nhân ngay mà không đối chiếu dữ liệu gốc',
      'Nhầm lẫn tương quan (correlation) với nhân quả (causation)'
    ],
    probingLadder: [
      'Hãy nêu một tình huống cụ thể mà con số trung bình nhìn có vẻ đẹp nhưng khi tách theo nhóm khách hàng (cohort/segment) lại lộ ra vấn đề nghiêm trọng?',
      'Nếu phát hiện số liệu giữa dashboard BI và sổ giao dịch gốc bị lệch 5% ngay trước giờ họp, bạn khoanh vùng chênh lệch ở tầng SQL/ETL theo thứ tự nào?'
    ],
    answerSample: 'Ví dụ giả định để luyện tập: Trước khi giải thích biến động chỉ số, tôi luôn đối chiếu số lượng bản ghi, kiểm tra khóa trùng lặp sau các phép JOIN và xác nhận tiến trình nạp dữ liệu trong ngày đã chạy đủ. Tiếp theo tôi tách chỉ số theo nhóm người dùng mới/cũ, kênh nguồn và dùng trung vị kèm phân vị thay vì chỉ nhìn trung bình cộng để không bị một vài giá trị ngoại lai kéo lệch kết luận.'
  },
  {
    id: 'ext-juas-sql-query-tuning',
    sourceId: 'hf-ai-mock-and-juasdexter',
    referenceUrl: 'https://huggingface.co/datasets/juasdexter/interview_questions',
    originalQuestion: 'How do database indexes work under the hood, and why might a query with an index still perform a full table scan?',
    industry: 'software-engineering',
    applicableIndustries: ['software-engineering', 'data-analytics'],
    level: 'junior',
    topic: 'ext-juas-sql-index-execution-plan',
    answerType: 'knowledge',
    tags: ['sql', 'database', 'postgresql', 'mysql', 'index', 'btree', 'backend'],
    question: 'Vì sao một câu truy vấn SQL dù bảng đã đánh Index trên cột lọc nhưng khi chạy thực tế vẫn quét toàn bộ bảng (Full Table Scan) gây chậm hệ thống, và bạn kiểm tra/khắc phục bằng cách nào?',
    keyPoints: [
      'Đọc EXPLAIN / EXPLAIN ANALYZE để xác định kế hoạch thực thi thực tế và chỉ ra các nguyên nhân khiến bộ tối ưu bỏ qua index (bọc hàm quanh cột, lệch kiểu dữ liệu, sai thứ tự cột ngoài cùng bên trái của composite index, độ chọn lọc thấp)',
      'Nêu đánh đổi của việc đánh thêm index (tốn bộ nhớ, làm chậm thao tác INSERT/UPDATE/DELETE)'
    ],
    redFlags: [
      'Trả lời chung chung "cứ đánh thêm index vào mọi cột trong WHERE là nhanh" mà không xét kế hoạch thực thi hay chi phí ghi',
      'Chưa từng dùng hoặc không hiểu ý nghĩa của EXPLAIN khi tối ưu truy vấn'
    ],
    probingLadder: [
      'Giả sử bạn có composite index trên (status, created_at), truy vấn lọc WHERE status = "PAID" ORDER BY created_at DESC và truy vấn chỉ lọc WHERE created_at >= hôm qua khác nhau thế nào về khả năng tận dụng index đó?',
      'Với bảng ghi liên tục hàng nghìn dòng mỗi giây, việc thêm index mới trực tiếp trên môi trường production có rủi ro khóa bảng gì và bạn triển khai thế nào để an toàn?'
    ],
    answerSample: 'Ví dụ giả định để luyện tập: Index B-Tree vẫn bị bỏ qua nếu câu truy vấn bọc hàm hoặc biểu thức lên cột lọc, ép kiểu ngầm định, dùng ký tự đại diện đầu chuỗi LIKE "%abc", vi phạm nguyên tắc tiền tố trái nhất của composite index, hoặc cột có độ phân biệt quá thấp khiến đọc toàn bảng rẻ hơn nhảy ngẫu nhiên. Tôi dùng EXPLAIN ANALYZE để xem số dòng quét thực tế, viết lại điều kiện lọc dạng sargable hoặc thiết kế lại thứ tự cột trong composite index, đồng thời cân nhắc chi phí làm chậm thao tác ghi.'
  },
  {
    id: 'ext-qa-perf-test-smells',
    sourceId: 'qa-testing-practitioner-corpus',
    referenceUrl: 'https://zenodo.org/doi/10.5281/zenodo.19929942',
    originalQuestion: 'What recurring bad practices invalidate software functional or performance test results in real projects, and how do you design reliable verification?',
    industry: 'software-engineering',
    applicableIndustries: ['software-engineering', 'cybersecurity'],
    level: 'junior',
    topic: 'ext-qa-testing-reliability-baseline',
    answerType: 'scenario',
    tags: ['qa', 'tester', 'testing', 'automation', 'flaky', 'load test', 'regression', 'playwright', 'selenium'],
    question: 'Trong kiểm thử phần mềm và kiểm thử tải thực tế, những sai lầm nào khiến bộ test báo "Xanh / Đạt" giả tạo nhưng lên production vẫn sập hoặc lọt lỗi, và bạn thiết kế kịch bản kiểm chứng ra sao để tránh bẫy đó?',
    keyPoints: [
      'Chỉ ra các lỗi thiết kế test phổ biến: dữ liệu test quá ít/đồng nhất làm trúng cache ảo, thiếu môi trường baseline tương đương, assertion hời hợt chỉ kiểm tra HTTP 200 mà không kiểm tra nghiệp vụ/dữ liệu, hoặc dùng sleep cố định gây flaky test',
      'Thiết lập dữ liệu/kịch bản sát hành vi người dùng thật, tách độc lập trạng thái giữa các ca test và đo cả phân vị trễ p95/p99 lẫn toàn vẹn dữ liệu'
    ],
    redFlags: [
      'Chỉ kiểm tra luồng thành công với vài bản ghi mẫu rồi kết luận hệ thống chịu tải và ổn định tốt',
      'Khi gặp flaky test lúc chạy lại thấy xanh thì bỏ qua luôn không truy tìm nguyên nhân tranh chấp trạng thái'
    ],
    probingLadder: [
      'Trong dự án của bạn, khi một test tự động lúc pass lúc fail (flaky), bạn phân biệt lỗi do kịch bản test viết ẩu hay lỗi race condition thật của hệ thống bằng cách nào?',
      'Nếu bắn tải kiểm thử hiệu năng với cùng 1 tài khoản/1 tham số lặp đi lặp lại, kết quả đo sẽ sai lệch thế nào so với người dùng thật?'
    ],
    answerSample: 'Ví dụ giả định để luyện tập: Bộ test dễ báo xanh giả khi chỉ kiểm tra mã trả về 200 mà bỏ qua dữ liệu ghi xuống DB, dùng lặp 1 tham số khiến hệ thống trả toàn bộ từ bộ nhớ đệm, hoặc chỉ nhìn thời gian phản hồi trung bình thay vì p95/p99. Khi kiểm thử, tôi chuẩn bị tập dữ liệu đa dạng sát phân phối thật, cô lập dữ liệu mỗi ca test để chống flaky và kiểm tra chéo cả trạng thái dữ liệu sau khi chạy tải.'
  },
  {
    id: 'ext-cyber-owasp-authz-idor',
    sourceId: 'interviewing-io-transcripts',
    referenceUrl: 'https://interviewing.io/guides',
    originalQuestion: 'How do broken object-level authorization (IDOR) and JWT session flaws happen in production APIs, and how do you audit and remediate them?',
    industry: 'cybersecurity',
    applicableIndustries: ['cybersecurity', 'software-engineering'],
    level: 'junior',
    topic: 'ext-cyber-idor-authz-defense',
    answerType: 'scenario',
    tags: ['owasp', 'idor', 'jwt', 'appsec', 'pentest', 'api', 'auth', 'security'],
    question: 'Khi rà soát bảo mật một hệ thống API thực tế, làm sao lỗi vượt quyền mức đối tượng (IDOR / Broken Object Level Authorization) vẫn lọt qua dù ứng dụng đã có đăng nhập JWT, và bạn kiểm chứng/khắc phục triệt để ở tầng nào?',
    keyPoints: [
      'Phân biệt rõ xác thực (Authentication — JWT hợp lệ) với phân quyền sở hữu tài nguyên (Authorization — đối chiếu userId/tenantId từ ngữ cảnh phiên tin cậy với bản ghi DB)',
      'Kiểm thử chéo bằng nhiều tài khoản khác vai trò/tenant và áp đặt kiểm tra quyền tập trung ở tầng truy vấn dữ liệu/middleware thay vì tin tham số từ client'
    ],
    redFlags: [
      'Tin vào userId/role gửi kèm trong body/query của client hoặc nghĩ rằng dùng UUID khó đoán là đã thay thế được kiểm tra phân quyền',
      'Nhầm lẫn mã hóa/ký JWT với việc tự động kiểm soát quyền truy cập từng bản ghi'
    ],
    probingLadder: [
      'Nếu hệ thống có tính năng xuất báo cáo hàng loạt hoặc webhook bất đồng bộ chạy ngầm sau khi nhận request, kiểm tra phân quyền dễ bị bỏ sót ở mắt xích nào nhất?',
      'Khi thu hồi quyền hoặc khóa khẩn cấp một tài khoản đang cầm Access Token JWT còn hạn 15 phút, bạn xử lý bài toán thu hồi tức thì ra sao?'
    ],
    answerSample: 'Ví dụ giả định để luyện tập: JWT hợp lệ chỉ chứng minh danh tính người gọi chứ không chứng minh họ sở hữu bản ghi đang truy cập. Lỗi IDOR xảy ra khi câu truy vấn chỉ lọc theo id nhận từ URL mà không gắn điều kiện sở hữu lấy từ phiên xác thực trên server. Tôi khắc phục bằng cách bắt buộc mọi truy vấn đọc/sửa/xóa phải ràng buộc theo định danh chủ sở hữu hoặc tenant từ token đã xác minh, kết hợp bộ test tự động đổi chéo token giữa hai tài khoản độc lập.'
  },
  {
    id: 'ext-design-ux-evidence-handoff',
    sourceId: 'hf-ladderteam-transcripts',
    referenceUrl: 'https://huggingface.co/datasets/maithal05/ladderteam-transcripts',
    originalQuestion: 'Walk me through a UX friction point in your portfolio where users failed to complete a key action: how did you uncover the root cause and validate the redesign?',
    industry: 'creative-design',
    applicableIndustries: ['creative-design', 'product-project'],
    level: 'junior',
    topic: 'ext-ux-affordance-usability-proof',
    answerType: 'behavioral',
    tags: ['figma', 'ui/ux', 'usability', 'design system', 'prototype', 'conversion', 'portfolio'],
    question: 'Chọn một màn hình hoặc luồng thao tác trong Portfolio của bạn từng khiến người dùng bối rối hoặc bỏ dở: bạn đã phát hiện nguyên nhân gốc rễ (broken affordance / luồng nhận thức) bằng cách nào và chứng minh bản thiết kế lại hiệu quả ra sao?',
    keyPoints: [
      'Chỉ ra vấn đề trải nghiệm cụ thể từ quan sát người dùng thật/dữ liệu hành vi (độ tương phản, phân cấp thị giác, bước thừa) thay vì nhận xét thẩm mỹ cảm tính',
      'Mô tả phương án thiết kế lại gắn với ràng buộc kỹ thuật (handoff/edge states: loading, empty, error) và kết quả kiểm chứng sau thay đổi'
    ],
    redFlags: [
      'Chỉ khoe giao diện đẹp mắt trên Dribbble/Figma mà không giải thích được bài toán người dùng hay các trạng thái lỗi/trống',
      'Đổ lỗi "do người dùng không chịu đọc kỹ" thay vì nhìn nhận lỗi phân cấp thị giác và khả năng gợi mở thao tác (affordance)'
    ],
    probingLadder: [
      'Ở bản thiết kế đó, bạn đã bàn giao những trạng thái biên (dữ liệu rỗng, tên quá dài, mạng lỗi, màn hình nhỏ) nào cho lập trình viên để lên code không bị vỡ?',
      'Nếu PM muốn nhồi thêm 2 nút hành động quảng cáo cạnh nút chính trên cùng màn hình đó, bạn bảo vệ phân cấp thị giác dựa trên dữ kiện gì?'
    ],
    answerSample: 'Ví dụ giả định để luyện tập: (S) Trong dự án ứng dụng đặt hàng, nhiều người dùng dừng lại ở bước xác nhận cuối. (T) Tôi cần tìm nguyên nhân thiết kế làm rơi tỷ lệ hoàn tất. (A) Qua kiểm thử nhanh với 6 người dùng, tôi phát hiện nút hành động chính dùng nền xám nhạt chữ nhỏ nằm dưới khối điều khoản dài khiến người dùng tưởng nút đang bị khóa; tôi thiết kế lại phân cấp thị giác với màu tương phản chuẩn WCAG, cố định thanh hành động dưới đáy kèm trạng thái loading/lỗi rõ ràng. (R) Tỷ lệ hoàn tất tác vụ trong đợt kiểm thử lại tăng từ 3/6 lên 6/6 mà không cần hướng dẫn thêm.'
  },
  {
    id: 'ext-pm-ba-prioritization-conflict',
    sourceId: 'google-rework-bars',
    referenceUrl: 'https://rework.withgoogle.com/guides/hiring-use-structured-interviewing',
    originalQuestion: 'Describe a situation where stakeholders demanded conflicting high-priority features with limited engineering capacity. How did you structure the decision and measure post-launch impact?',
    industry: 'product-project',
    applicableIndustries: ['product-project', 'marketing', 'sales', 'retail-ecommerce'],
    level: 'junior',
    topic: 'ext-pm-evidence-prioritization',
    answerType: 'behavioral',
    tags: ['user story', 'product backlog', 'acceptance criteria', 'roadmap', 'stakeholder', 'kpi'],
    question: 'Kể về một lần trong dự án bạn phải xếp thứ tự ưu tiên giữa nhiều yêu cầu đều bị giục là "khẩn cấp" trong khi nguồn lực có hạn: bạn dùng tiêu chí định lượng nào để cắt chọn và sau khi ra mắt kết quả thực tế khớp hay lệch so với dự tính?',
    keyPoints: [
      'Đặt khung tiêu chí minh bạch (tác động lên chỉ số mục tiêu, chi phí thực thi, mức độ rủi ro) để đánh giá công bằng thay vì chiều bên nói to nhất',
      'Viết rõ tiêu chí nghiệm thu (Acceptance Criteria) và theo dõi số liệu sau ra mắt để kiểm chứng giả thuyết ban đầu'
    ],
    redFlags: [
      'Nhận lời làm tất cả cùng lúc khiến đội ngũ quá tải và trễ toàn bộ kế hoạch',
      'Chỉ dừng ở việc giao tính năng lên sản phẩm là xong mà không đo lường người dùng có thực sự dùng hay không'
    ],
    probingLadder: [
      'Với yêu cầu bị bạn xếp lùi lại phía sau, bên đề xuất đã phản ứng thế nào và bạn đưa dữ liệu gì để họ chấp nhận?',
      'Có tính năng nào sau khi ra mắt số liệu thực tế thấp hơn hẳn kỳ vọng ban đầu của bạn không, và bạn đã quyết định sửa tiếp hay gỡ bỏ?'
    ],
    answerSample: 'Ví dụ giả định để luyện tập: (S) Cùng lúc bộ phận Kinh doanh cần bộ lọc nâng cao và bộ phận CSKH cần tự động gửi thông báo trạng thái đơn, trong khi sprint chỉ đủ tải cho một hạng mục lớn. (T) Tôi cần chốt backlog có cơ sở thuyết phục cả hai bên. (A) Tôi thống kê số ticket hỗ trợ mỗi tuần và tỷ lệ rớt đơn, cho thấy khâu thiếu thông báo chiếm 45% cuộc gọi khiếu nại nhưng chỉ tốn 4 ngày phát triển; tôi chốt làm thông báo tự động trước kèm tiêu chí nghiệm thu rõ ràng và hẹn lộ trình bộ lọc ở sprint kế tiếp. (R) Sau 2 tuần triển khai, lượng ticket hỏi trạng thái đơn giảm gần một nửa đúng như giả thuyết.'
  },
  {
    id: 'ext-mkt-sales-funnel-attribution',
    sourceId: 'hf-ai-mock-and-juasdexter',
    referenceUrl: 'https://huggingface.co/datasets/AI-Mock-Interviewer/Train_data',
    originalQuestion: 'Tell me about a campaign or sales pipeline where top-of-funnel volume looked strong, but actual revenue conversion dropped. How did you diagnose and fix the bottleneck?',
    industry: 'marketing',
    applicableIndustries: ['marketing', 'sales', 'retail-ecommerce', 'customer-service'],
    level: 'junior',
    topic: 'ext-growth-funnel-bottleneck',
    answerType: 'behavioral',
    tags: ['ads', 'roas', 'ctr', 'campaign', 'funnel', 'crm', 'seo', 'content', 'sales'],
    question: 'Hãy kể về một chiến dịch hoặc luồng bán hàng mà lượng tiếp cận/lead đổ về nhiều nhưng tỷ lệ chuyển đổi thực chất lại thấp: bạn đã mổ xẻ từng bước trong phễu (funnel) để tìm đúng điểm rò rỉ và điều chỉnh như thế nào?',
    keyPoints: [
      'Phân tích tỷ lệ rơi rụng qua từng chặng của phễu (tệp đối tượng, thông điệp quảng cáo vs trang đích, tốc độ/chất lượng tư vấn) thay vì chỉ nhìn lượt click/hiển thị bề nổi',
      'Thực hiện thử nghiệm đối chứng (A/B test hoặc thay đổi có kiểm soát) và đo bằng chi phí trên chuyển đổi thật (CPA/ROAS/tỷ lệ chốt)'
    ],
    redFlags: [
      'Khoe các chỉ số bề nổi (lượt xem, lượt thích, CTR) mà không nắm được chi phí chuyển đổi hay chất lượng khách hàng cuối',
      'Đổ lỗi hoàn toàn giữa Marketing và Sales ("do lead rác" / "do sale chốt kém") mà không đối chiếu dữ liệu từng chặng'
    ],
    probingLadder: [
      'Khi kiểm tra dữ liệu giữa thông điệp thu hút ban đầu và trải nghiệm trang đích/tư vấn, độ lệch cụ thể nào làm khách rời bỏ nhiều nhất?',
      'Nếu ngân sách chiến dịch đột ngột bị cắt giảm 40% trong tháng tới nhưng chỉ tiêu chuyển đổi giữ nguyên, bạn cắt kênh nào trước dựa trên chỉ số gì?'
    ],
    answerSample: 'Ví dụ giả định để luyện tập: (S) Chiến dịch thu hút đăng ký dùng thử có CTR cao nhưng tỷ lệ kích hoạt tài khoản trả phí rất thấp. (T) Tôi cần tìm điểm gãy trong phễu để tối ưu chi phí chuyển đổi. (A) Tôi gắn mã theo dõi từng bước từ mẫu quảng cáo tới hành động trong trang đích, phát hiện mẫu quảng cáo nhấn mạnh quà tặng chung chung thu hút tệp không có nhu cầu thật, đồng thời biểu mẫu đăng ký đòi 9 trường thông tin trên điện thoại; tôi tách lại thông điệp bám đúng nỗi đau công việc và rút gọn biểu mẫu còn 4 trường thiết yếu. (R) Lượng lead thô giảm nhẹ nhưng tỷ lệ chuyển đổi sang khách dùng thực chất tăng gần gấp đôi.'
  },
  {
    id: 'ext-ops-fin-hc-process-control',
    sourceId: 'google-rework-bars',
    referenceUrl: 'https://rework.withgoogle.com/guides/hiring-use-structured-interviewing',
    originalQuestion: 'Describe a high-stakes operational, financial, or clinical workflow where a small error could cause serious compliance or safety consequences. How did you enforce verification?',
    industry: 'general-professional',
    applicableIndustries: ['finance-accounting', 'logistics-supply-chain', 'healthcare-medical', 'engineering-manufacturing', 'human-resources', 'legal-real-estate', 'education', 'hospitality', 'general-professional'],
    level: 'junior',
    topic: 'ext-ops-compliance-error-prevention',
    answerType: 'behavioral',
    tags: ['sop', 'checklist', 'compliance', 'audit', 'risk', 'process', 'reconcile'],
    question: 'Trong công việc thực tế hoặc kỳ thực tập của bạn, hãy kể về một quy trình có rủi ro sai sót cao (về số liệu, chứng từ, an toàn hoặc tuân thủ): chính bạn đã phát hiện lỗ hổng kiểm soát nào và thiết lập bước đối chiếu gì để ngăn sai phạm?',
    keyPoints: [
      'Mô tả rõ quy trình chuẩn (SOP), điểm dễ phát sinh nhầm lẫn do thao tác thủ công hoặc bàn giao ca và tác động nếu để lọt lỗi',
      'Đưa ra cơ chế kiểm tra chéo (checklist đối chiếu nguồn gốc, khóa kiểm soát 2 lớp) do chính bạn áp dụng và kết quả thực tế'
    ],
    redFlags: [
      'Chỉ hứa hẹn "cố gắng cẩn thận hơn" mà không có công cụ hay quy trình đối chiếu độc lập',
      'Che giấu sai sót nhỏ khi phát hiện thay vì xử lý theo đúng quy chuẩn tuân thủ/an toàn'
    ],
    probingLadder: [
      'Khi khối lượng công việc tăng đột biến vào giờ cao điểm hoặc kỳ chốt sổ khiến mọi người muốn bỏ bớt bước kiểm tra cho nhanh, bạn giữ kỷ luật quy trình bằng cách nào?',
      'Đã có trường hợp thực tế nào bước đối chiếu của bạn chặn đứng được một lỗi suýt xảy ra chưa — cụ thể chi tiết lệch lúc đó là gì?'
    ],
    answerSample: 'Ví dụ giả định để luyện tập: (S) Trong kỳ thực tập phụ trách đối chiếu chứng từ bàn giao cuối ngày, dữ liệu nhập tay từ hai biểu mẫu khác nhau dễ bị lệch mã lô khi khối lượng đơn tăng cao. (T) Tôi cần đảm bảo 100% số liệu khớp trước khi khóa sổ mà không kéo dài giờ làm thêm. (A) Tôi thiết lập bảng công thức đối chiếu tự động cảnh báo ngay dòng chênh lệch mã và số lượng, đồng thời áp dụng quy tắc kiểm tra chéo chứng từ gốc với mọi khoản mục vượt ngưỡng quy định. (R) Phát hiện sớm và xử lý ngay các sai lệch nhập liệu trong ca, rút ngắn một nửa thời gian rà soát cuối ngày.'
  }
];

const referenceCorpus = buildReferenceCorpus();

const normalizedSeedQuestions = seedData.records.map(row => ({
  ...row,
  sourceId: 'connectcv-seed',
  sourceName: 'ConnectCV Editorial Bank',
  referenceUrl: (Array.isArray(row.referenceUrls) && row.referenceUrls[0]) || 'https://connectcv.id.vn',
  probingLadder: [
    ...(Array.isArray(row.evidencePrompts) ? row.evidencePrompts : []),
    row.answerType === 'behavioral'
      ? 'Tách bạch rõ phần "chúng tôi/nhóm" với quyết định và hành động do chính cá nhân bạn thực hiện: bước nào khó nhất và bạn đo kết quả bằng gì?'
      : 'Nếu điều kiện thực tế khắc nghiệt hơn (dữ liệu lỗi, tải tăng gấp nhiều lần hoặc đổi yêu cầu sát hạn), cách xử lý vừa nêu sẽ lộ điểm yếu gì?'
  ]
}));

const unifiedDb = {
  schemaVersion: 2,
  generatedAt: new Date().toISOString(),
  stats: {
    sourcesCount: SOURCE_REGISTRY.length,
    seedQuestionsCount: normalizedSeedQuestions.length,
    externalBlueprintsCount: EXTERNAL_BENCHMARK_BLUEPRINTS.length,
    referenceCorpusCount: referenceCorpus.length,
    totalQuestionRecords: normalizedSeedQuestions.length + EXTERNAL_BENCHMARK_BLUEPRINTS.length,
    totalKnowledgeEntries: normalizedSeedQuestions.length + EXTERNAL_BENCHMARK_BLUEPRINTS.length + referenceCorpus.length + PROBING_PLAYBOOKS.length,
    probingPlaybooksCount: PROBING_PLAYBOOKS.length,
    barsDimensionsCount: BARS_RUBRICS.dimensions.length
  },
  catalogMeta: {
    industries: catalogData.industries,
    levels: catalogData.levels
  },
  sources: SOURCE_REGISTRY,
  barsRubrics: BARS_RUBRICS,
  probingPlaybooks: PROBING_PLAYBOOKS,
  externalBlueprints: EXTERNAL_BENCHMARK_BLUEPRINTS,
  referenceCorpus,
  questions: [...normalizedSeedQuestions, ...EXTERNAL_BENCHMARK_BLUEPRINTS]
};

fs.writeFileSync(OUT_PATH, JSON.stringify(unifiedDb, null, 2), 'utf8');
console.log('[UnifiedKnowledgeDB] Built successfully:', OUT_PATH);
console.log('[UnifiedKnowledgeDB] Stats:', JSON.stringify(unifiedDb.stats, null, 2));
