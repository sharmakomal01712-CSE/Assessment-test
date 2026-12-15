/**
 * Intern Ignite - Multi-Field CSE Dynamic Question Engine
 *
 * Supports all major Computer Science & Engineering domains across
 * Beginner, Intermediate, and Advanced skill levels, generating 30 unique
 * level-matched and domain-tailored questions on every assessment.
 */

const crypto = require('crypto');
const {
  pick,
  shuffle,
  buildQuestion,
  normalizeLevel,
  normalizeDomain,
  CSE_DOMAINS,
} = require('./questions/utils');
const dataAiMl = require('./questions/domainDataAiMl');
const autoMobileCore = require('./questions/domainAutoMobileCore');
const webBackendSec = require('./questions/domainWebBackendSecurity');
const { sharedCsGenerators } = require('./questions/sharedCsGenerators');

const DOMAIN_REGISTRY = {
  ...dataAiMl,
  ...autoMobileCore,
  ...webBackendSec,
};

/**
 * Generates `count` (minimum 30) unique questions for a specific CSE field & skill level.
 */
function generateQuiz({
  level = 'Beginner',
  field = '',
  careerGoal = '',
  count = 30,
  excludeIds = [],
} = {}) {
  const normalizedLevel = normalizeLevel(level);
  const resolvedField = normalizeDomain(field || careerGoal);
  const targetCount = Math.max(30, Number(count) || 30);
  const excludeSet = new Set(Array.isArray(excludeIds) ? excludeIds : []);

  const domainPack = DOMAIN_REGISTRY[resolvedField] || DOMAIN_REGISTRY['Core CS & DSA'];
  const domainGens = (domainPack.generators && domainPack.generators[normalizedLevel]) || [];
  const domainCuratedRaw = (domainPack.curated && domainPack.curated[normalizedLevel]) || [];
  const universalGens = sharedCsGenerators[normalizedLevel] || [];

  const selected = [];
  const usedIds = new Set();
  const usedQuestions = new Set();

  const tryAdd = (qObj) => {
    if (!qObj || usedIds.has(qObj.id) || usedQuestions.has(qObj.q)) return false;
    usedIds.add(qObj.id);
    usedQuestions.add(qObj.q);
    selected.push(qObj);
    return true;
  };

  // Step 1: Generate dynamic domain-specific procedural questions (~10-12 slots)
  const domainProcTarget = Math.min(12, Math.max(8, domainGens.length * 3));
  for (const gen of shuffle(domainGens)) {
    if (selected.length >= domainProcTarget) break;
    for (let retry = 0; retry < 6; retry++) {
      const candidate = gen();
      if (!excludeSet.has(candidate.id) && tryAdd(candidate)) break;
    }
  }

  let attempts = 0;
  while (selected.length < domainProcTarget && attempts < 120) {
    attempts++;
    if (!domainGens.length) break;
    const candidate = pick(domainGens)();
    if (excludeSet.has(candidate.id) && attempts < 80) continue;
    tryAdd(candidate);
  }

  // Step 2: Add domain-specific curated questions (prioritizing unseen IDs)
  const domainCuratedQuota = targetCount - 5; // reserve ~5 slots for universal CSE logic/SQL/Git/DSA
  const curatedBuilt = domainCuratedRaw.map((item) => buildQuestion(item));
  const sortedCurated = shuffle(curatedBuilt).sort((a, b) => {
    const aExcl = excludeSet.has(a.id) ? 1 : 0;
    const bExcl = excludeSet.has(b.id) ? 1 : 0;
    return aExcl - bExcl;
  });

  for (const qObj of sortedCurated) {
    if (selected.length >= domainCuratedQuota) break;
    tryAdd(qObj);
  }

  // Step 3: Fill universal CSE foundation procedural questions (Logic, SQL, Git, Big-O, etc.)
  for (const gen of shuffle(universalGens)) {
    if (selected.length >= targetCount) break;
    for (let retry = 0; retry < 5; retry++) {
      const candidate = gen();
      if (!excludeSet.has(candidate.id) && tryAdd(candidate)) break;
    }
  }

  // Step 4: Top up any remaining slots from domain generators, universal generators, or remaining curated items
  const allFallbackGens = [...domainGens, ...universalGens];
  attempts = 0;
  while (selected.length < targetCount && attempts < 250) {
    attempts++;
    if (allFallbackGens.length) {
      const candidate = pick(allFallbackGens)();
      if (excludeSet.has(candidate.id) && attempts < 140) continue;
      tryAdd(candidate);
    }
  }

  for (const qObj of sortedCurated) {
    if (selected.length >= targetCount) break;
    tryAdd(qObj);
  }

  // Step 5: Shuffle final 30 questions and number 1..30 sequentially
  const finalQuestions = shuffle(selected)
    .slice(0, targetCount)
    .map((item, idx) => ({
      number: idx + 1,
      id: item.id,
      topic: item.topic,
      q: `${idx + 1}. ${item.q}`,
      rawQuestion: item.q,
      options: item.options,
      ans: item.ans,
      explanation: item.explanation,
    }));

  return {
    sessionId: crypto.randomUUID
      ? crypto.randomUUID()
      : `sess-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
    field: resolvedField,
    level: normalizedLevel,
    totalQuestions: finalQuestions.length,
    generatedAt: new Date().toISOString(),
    questions: finalQuestions,
  };
}

module.exports = {
  generateQuiz,
  normalizeLevel,
  normalizeDomain,
  CSE_DOMAINS,
};
