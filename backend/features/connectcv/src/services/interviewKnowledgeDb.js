'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const UNIFIED_DB_PATH = path.resolve(__dirname, '../../assets/interview-bank/unified-knowledge-db.json');

const normalize = value => typeof value === 'string'
  ? value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/gi, 'd').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
  : '';

const STOP_WORDS = new Set([
  'va', 'cua', 'trong', 'cho', 'voi', 'mot', 'cac', 'nhu', 'the', 'nao', 'khi', 'ban', 'co', 'khong',
  'de', 'la', 'duoc', 'tu', 've', 'nay', 'do', 'se', 'da', 'nhung', 'hay', 'hoac', 'neu', 'thi', 'tai',
  'sau', 'truoc', 'hon', 'nhat', 'nhieu', 'it', 'moi', 'tung', 'nhau', 'ra', 'vao', 'len', 'xuong',
  'the', 'and', 'for', 'with', 'how', 'what', 'when', 'where', 'why', 'you', 'your', 'are', 'from',
  'that', 'this', 'have', 'has', 'will', 'can', 'not', 'but', 'into', 'about', 'using', 'used'
]);

function tokenize(text) {
  const norm = normalize(text);
  if (!norm) return [];
  return [...new Set(norm.split(' ').filter(w => w.length >= 2 && !STOP_WORDS.has(w) && !/^\d+$/.test(w)))];
}

function getAppDb() {
  try {
    return require('../../../../src/config/db');
  } catch {
    return null;
  }
}

const rawDb = JSON.parse(fs.readFileSync(UNIFIED_DB_PATH, 'utf8'));

// Build fast in-memory indices (< 1ms lookup, zero quota overhead)
const sourcesById = new Map((rawDb.sources || []).map(s => [s.id, s]));
const playbooksByTrigger = new Map((rawDb.probingPlaybooks || []).map(p => [p.triggerCode, p]));
const questionsById = new Map();
const dynamicTailoredById = new Map();
const adaptedSessionCache = new Map();

const indexedBlueprints = [];
for (const q of (rawDb.questions || [])) {
  questionsById.set(q.id, q);
  const tagText = Array.isArray(q.tags) ? q.tags.join(' ') : '';
  const fullText = ` ${normalize(`${q.topic || ''} ${tagText} ${q.question || ''} ${q.originalQuestion || ''} ${(q.keyPoints || []).join(' ')}`)} `;
  indexedBlueprints.push({
    record: q,
    isExternal: q.sourceId !== 'connectcv-seed',
    applicableIndustries: new Set(q.applicableIndustries || [q.industry]),
    tokens: new Set(tokenize(fullText)),
    fullText
  });
}

const indexedReferences = (rawDb.referenceCorpus || []).map(ref => {
  const fullText = ` ${normalize(`${ref.domain || ''} ${ref.category || ''} ${ref.prompt || ''} ${ref.keySummary || ''}`)} `;
  return {
    record: ref,
    tokens: new Set(tokenize(fullText)),
    fullText
  };
});

// Hydrate any persisted adapted session cache or custom DB blueprints from backend Store/Turso once
let dbHydrated = false;
function ensureDbHydrated() {
  if (dbHydrated) return;
  dbHydrated = true;
  const appDb = getAppDb();
  if (!appDb || typeof appDb.get !== 'function') return;

  try {
    // Sync external multi-source blueprints into the unified DB collection if empty so Turso/store has them in 1 place
    const existingKnowledge = appDb.get('interviewKnowledge');
    if (Array.isArray(existingKnowledge) && existingKnowledge.length === 0 && Array.isArray(rawDb.externalBlueprints)) {
      const rows = rawDb.externalBlueprints.map(bp => ({
        id: bp.id,
        kind: 'blueprint',
        sourceId: bp.sourceId,
        industry: bp.industry,
        level: bp.level,
        topic: bp.topic,
        answerType: bp.answerType,
        question: bp.question,
        tags: bp.tags || [],
        keyPoints: bp.keyPoints || [],
        redFlags: bp.redFlags || [],
        probingLadder: bp.probingLadder || [],
        answerSample: bp.answerSample || '',
        applicableIndustries: bp.applicableIndustries || [bp.industry],
        referenceUrl: bp.referenceUrl || '',
        createdAt: rawDb.generatedAt
      }));
      appDb.set('interviewKnowledge', rows);
    } else if (Array.isArray(existingKnowledge)) {
      for (const item of existingKnowledge) {
        if (item?.id && item?.question && !questionsById.has(item.id)) {
          questionsById.set(item.id, item);
        }
      }
    }

    const cachedSessions = appDb.get('interviewAdaptedCache');
    if (Array.isArray(cachedSessions)) {
      for (const entry of cachedSessions.slice(-200)) {
        if (entry?.id && Array.isArray(entry.questions)) {
          adaptedSessionCache.set(entry.id, entry);
          for (const tq of entry.questions) {
            if (tq?.id) dynamicTailoredById.set(tq.id, tq);
          }
        }
      }
    }
  } catch {
    // Non-fatal if running in isolated read-only test sandbox
  }
}

function getKnowledgeStats() {
  ensureDbHydrated();
  return {
    schemaVersion: rawDb.schemaVersion,
    generatedAt: rawDb.generatedAt,
    ...rawDb.stats,
    cachedTailoredSessions: adaptedSessionCache.size,
    dynamicTailoredQuestions: dynamicTailoredById.size,
    sources: (rawDb.sources || []).map(s => ({ id: s.id, name: s.name, kind: s.kind, url: s.url }))
  };
}

function getSources() {
  return rawDb.sources || [];
}

function getBarsRubrics() {
  return rawDb.barsRubrics;
}

function getProbingPlaybooks() {
  return rawDb.probingPlaybooks || [];
}

function getProbingPlaybook(triggerCode) {
  return playbooksByTrigger.get(triggerCode) || null;
}

function getAnyQuestionById(id) {
  if (!id || typeof id !== 'string') return null;
  ensureDbHydrated();
  return dynamicTailoredById.get(id) || questionsById.get(id) || null;
}

function registerDynamicQuestion(questionRecord) {
  if (!questionRecord || !questionRecord.id) return null;
  dynamicTailoredById.set(questionRecord.id, questionRecord);
  return questionRecord;
}

function buildAdaptationCacheKey({ industry, level, jobTitle, jdText, projects }) {
  const payload = JSON.stringify({
    i: normalize(industry),
    l: normalize(level),
    t: normalize(jobTitle).slice(0, 120),
    j: normalize(jdText).slice(0, 1200),
    p: (Array.isArray(projects) ? projects : []).map(pr => ({
      n: normalize(pr.title || pr.name || '').slice(0, 80),
      r: normalize(pr.role || '').slice(0, 60),
      k: normalize(Array.isArray(pr.technologies) ? pr.technologies.join(' ') : (pr.technologies || '')).slice(0, 140),
      d: normalize(pr.description || '').slice(0, 220)
    }))
  });
  return 'adapt_' + crypto.createHash('sha256').update(payload).digest('hex').slice(0, 24);
}

function getCachedAdaptation(cacheKey) {
  ensureDbHydrated();
  const hit = adaptedSessionCache.get(cacheKey);
  if (!hit) return null;
  if (Array.isArray(hit.questions)) {
    for (const q of hit.questions) {
      if (q?.id) dynamicTailoredById.set(q.id, q);
    }
  }
  return hit;
}

function saveCachedAdaptation(cacheKey, { industry, level, questions = [], selectedProjects = [] }) {
  ensureDbHydrated();
  const entry = {
    id: cacheKey,
    industry,
    level,
    questions,
    selectedProjects,
    createdAt: new Date().toISOString()
  };
  adaptedSessionCache.set(cacheKey, entry);
  for (const q of questions) {
    if (q?.id) dynamicTailoredById.set(q.id, q);
  }
  if (adaptedSessionCache.size > 300) {
    const oldest = adaptedSessionCache.keys().next().value;
    if (oldest) adaptedSessionCache.delete(oldest);
  }

  const appDb = getAppDb();
  if (appDb && typeof appDb.get === 'function' && typeof appDb.set === 'function') {
    try {
      const list = (appDb.get('interviewAdaptedCache') || []).filter(x => x && x.id !== cacheKey).slice(-149);
      list.push(entry);
      appDb.set('interviewAdaptedCache', list);
    } catch {}
  }
  return entry;
}

/**
 * Zero-LLM, < 1ms multi-source retrieval of base blueprints & reference anchors
 * matching the candidate's industry, level, JD, and project technologies.
 */
function retrieveGroundedBlueprints({
  industry = '',
  level = 'junior',
  jobTitle = '',
  jdText = '',
  projectsText = '',
  excludeIds = [],
  limit = 6
} = {}) {
  ensureDbHydrated();
  const excluded = new Set(Array.isArray(excludeIds) ? excludeIds : []);
  const queryTokens = tokenize(`${jobTitle} ${jdText} ${projectsText}`);
  const titleTokens = new Set(tokenize(jobTitle));

  const scored = [];
  for (const item of indexedBlueprints) {
    const q = item.record;
    if (excluded.has(q.id)) continue;
    if (q.topic === 'opening-self-intro') continue;

    const industryMatch = q.industry === industry || item.applicableIndustries.has(industry) || item.applicableIndustries.has('all');
    if (!industryMatch) continue;

    let score = item.isExternal ? 6 : 0; // Prioritize rich external benchmark blueprints when context matches
    if (q.level === level) score += 4;

    for (const tok of queryTokens) {
      if (item.tokens.has(tok)) {
        score += titleTokens.has(tok) ? 5 : 3;
      }
    }
    if (score > 0 || q.industry === industry) {
      scored.push({ record: q, score });
    }
  }

  scored.sort((a, b) => b.score - a.score);
  const topBlueprints = scored.slice(0, limit).map(s => s.record);

  // Retrieve top matching external reference corpus anchors (Tech Interview Handbook / HF datasets)
  const refScored = [];
  for (const refItem of indexedReferences) {
    let rScore = 0;
    for (const tok of queryTokens) {
      if (refItem.tokens.has(tok)) rScore += 3;
    }
    if (rScore > 0) refScored.push({ record: refItem.record, score: rScore });
  }
  refScored.sort((a, b) => b.score - a.score);
  const topReferences = refScored.slice(0, 4).map(r => r.record);

  return {
    blueprints: topBlueprints,
    references: topReferences,
    sourcesUsed: [...new Set([
      ...topBlueprints.map(b => b.sourceId).filter(Boolean),
      ...topReferences.map(r => r.sourceId).filter(Boolean),
      'google-rework-bars',
      'hf-ladderteam-transcripts'
    ])].map(id => sourcesById.get(id) || { id })
  };
}

module.exports = {
  getKnowledgeStats,
  getSources,
  getBarsRubrics,
  getProbingPlaybooks,
  getProbingPlaybook,
  getAnyQuestionById,
  registerDynamicQuestion,
  buildAdaptationCacheKey,
  getCachedAdaptation,
  saveCachedAdaptation,
  retrieveGroundedBlueprints
};
