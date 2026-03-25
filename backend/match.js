// PRD 3.4 匹配模块：双通道匹配
// PRD 3.5.2 唤醒卡片类型判断

const SIMILARITY_THRESHOLD = 0.75;

function cosineSimilarity(vecA, vecB) {
  if (!vecA || !vecB || vecA.length !== vecB.length) return 0;
  let dot = 0, normA = 0, normB = 0;
  for (let i = 0; i < vecA.length; i++) {
    dot += vecA[i] * vecB[i];
    normA += vecA[i] * vecA[i];
    normB += vecB[i] * vecB[i];
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom === 0 ? 0 : dot / denom;
}

function hasAnchorOverlap(anchorsA, anchorsB) {
  if (!anchorsA || !anchorsB || anchorsA.length === 0 || anchorsB.length === 0) return false;
  return anchorsA.some(a => anchorsB.includes(a));
}

function getTimeSpanText(pastDate) {
  const diffMs = Date.now() - new Date(pastDate).getTime();
  const diffDays = Math.floor(diffMs / (1000 * 60 * 60 * 24));
  if (diffDays < 1) return '今天';
  if (diffDays < 7) return `${diffDays}天前`;
  if (diffDays < 30) return `${Math.floor(diffDays / 7)}周前`;
  if (diffDays < 365) return `${Math.floor(diffDays / 30)}个月前`;
  return `${Math.floor(diffDays / 365)}年前`;
}

function createMatcher(db) {

  function determineCardType(newRecordId, matchedRecords) {
    for (const mr of matchedRecords) {
      if (mr.linkedThemeId) {
        const theme = db.prepare('SELECT * FROM themes WHERE id = ?').get(mr.linkedThemeId);
        if (!theme) continue;
        const themeRecords = db.prepare(
          'SELECT id, content, createdAt FROM records WHERE linkedThemeId = ? AND id != ? ORDER BY createdAt ASC'
        ).all(mr.linkedThemeId, newRecordId);
        if (themeRecords.length >= 2) {
          return { cardType: 2, theme, themeRecords };
        }
      }
    }

    const oldestMatch = matchedRecords.reduce((oldest, r) =>
      new Date(r.createdAt) < new Date(oldest.createdAt) ? r : oldest
    , matchedRecords[0]);
    const diffDays = Math.floor((Date.now() - new Date(oldestMatch.createdAt).getTime()) / (1000 * 60 * 60 * 24));
    if (diffDays > 180) {
      return { cardType: 3, theme: null, themeRecords: [] };
    }

    const newRecord = db.prepare('SELECT anchors FROM records WHERE id = ?').get(newRecordId);
    if (newRecord && newRecord.anchors) {
      const newAnchors = JSON.parse(newRecord.anchors);
      const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
      const recentRecords = db.prepare(
        'SELECT id, content, createdAt, anchors FROM records WHERE createdAt > ? AND density != ? AND anchors IS NOT NULL AND id != ? ORDER BY createdAt DESC'
      ).all(sevenDaysAgo, 'low', newRecordId);

      const recentRelated = recentRecords.filter(r => hasAnchorOverlap(newAnchors, JSON.parse(r.anchors)));
      if (recentRelated.length >= 3) {
        const seen = new Set();
        const deduped = recentRelated.filter(r => {
          if (seen.has(r.content)) return false;
          seen.add(r.content);
          return true;
        }).slice(0, 5);
        return { cardType: 4, theme: null, themeRecords: deduped };
      }
    }

    return { cardType: 1, theme: null, themeRecords: [] };
  }

  function findMatches(newRecord) {
    const newEmbedding = JSON.parse(newRecord.embedding);
    const newAnchors = JSON.parse(newRecord.anchors);

    const sevenDaysAgoISO = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
    const history = db.prepare(
      `SELECT r.id, r.content, r.embedding, r.anchors, r.density, r.createdAt, r.linkedThemeId 
       FROM records r
       LEFT JOIN awaken_log a ON r.id = a.recordId
       WHERE r.id != ? AND r.userId = ? AND r.density != 'low' AND r.embedding IS NOT NULL AND r.anchors IS NOT NULL
         AND (a.lastAwakenAt IS NULL OR a.lastAwakenAt < ?)
       ORDER BY r.createdAt DESC`
    ).all(newRecord.id, newRecord.userId || '', sevenDaysAgoISO);

    if (history.length === 0) return null;

    const semanticHits = history
      .map(r => ({ ...r, similarity: cosineSimilarity(newEmbedding, JSON.parse(r.embedding)) }))
      .filter(r => r.similarity >= SIMILARITY_THRESHOLD)
      .sort((a, b) => b.similarity - a.similarity)
      .slice(0, 3);

    const dualHits = semanticHits.filter(r => hasAnchorOverlap(newAnchors, JSON.parse(r.anchors)));

    if (dualHits.length === 0) return null;

    const seen = new Set();
    const matchedRecords = dualHits
      .filter(r => { if (seen.has(r.content)) return false; seen.add(r.content); return true; })
      .slice(0, 2)
      .map(m => ({
        id: m.id, content: m.content, createdAt: m.createdAt,
        linkedThemeId: m.linkedThemeId, timeSpanText: getTimeSpanText(m.createdAt)
      }));

    if (matchedRecords.length === 0) return null;

    const { cardType, theme, themeRecords } = determineCardType(newRecord.id, matchedRecords);
    const themeRecordsWithTime = themeRecords.map(r => ({ ...r, timeSpanText: getTimeSpanText(r.createdAt) }));

    return { cardType, matchedRecords, theme, themeRecords: themeRecordsWithTime, timeSpanText: matchedRecords[0].timeSpanText };
  }

  return { findMatches };
}

module.exports = createMatcher;
