// PRD 四 - 核心交互流程的后端支撑
// Express + SQLite(sql.js) + AI决策引擎

const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '.env'), override: true });
const express = require('express');
const cors = require('cors');
const crypto = require('crypto');
const { createDB } = require('./db');
const { getEmbedding, processRecord, deepConversationReply, extractCognitiveCard, synthesizeCognitiveMirror } = require('./ai');

async function main() {
  const db = await createDB();
  const app = express();
  const PORT = process.env.PORT || 3001;

  app.use(cors());
  app.use(express.json());

  const distPath = path.join(__dirname, '..', 'frontend', 'dist');
  app.use(express.static(distPath));

  function getUserId(req) {
    return req.headers['x-user-id'] || '';
  }

  function trackEvent(db, eventName, payload) {
    db.prepare('INSERT INTO events (eventName, payload, createdAt) VALUES (?, ?, ?)').run(
      eventName, JSON.stringify(payload), new Date().toISOString()
    );
  }

  // ============================================================
  // PRD 4.2.2 - 提交记录（完整决策引擎链路）
  // ============================================================
  app.post('/api/records', async (req, res) => {
    const { content } = req.body;
    const userId = getUserId(req);

    if (!content || content.trim().length === 0) {
      return res.status(400).json({ error: '内容不能为空' });
    }

    const id = crypto.randomUUID();
    const trimmed = content.trim();
    const createdAt = new Date().toISOString();

    db.prepare(
      'INSERT INTO records (id, userId, content, createdAt) VALUES (?, ?, ?, ?)'
    ).run(id, userId, trimmed, createdAt);

    trackEvent(db, 'record_submitted', { recordId: id, contentLength: trimmed.length });

    let aiResult = null;

    try {
      // 获取 embedding
      const embedding = await getEmbedding(trimmed);
      db.prepare('UPDATE records SET embedding = ? WHERE id = ?').run(JSON.stringify(embedding), id);

      // 运行完整决策引擎
      const record = db.prepare('SELECT * FROM records WHERE id = ?').get(id);
      aiResult = await processRecord(trimmed, record, db);

      // 存储感知结果和锚点
      db.prepare(
        `UPDATE records SET
          anchors = ?, density = ?, emotionTemp = ?, intentSignal = ?
        WHERE id = ?`
      ).run(
        JSON.stringify(aiResult.perception.anchor),
        aiResult.perception.density,
        aiResult.perception.emotion,
        aiResult.perception.intent,
        id
      );

      // Persist relation link independently from AI reply display, so thread view can still work when response is skipped.
      db.prepare(
        `UPDATE records SET
          matchedRecordId = ?, matchRelationType = ?
        WHERE id = ?`
      ).run(
        aiResult.match?.matchedRecord?.id || null,
        aiResult.match?.relationType || null,
        id
      );

      // Store AI response only when this turn should show a reply.
      if (aiResult.response && !aiResult.response.skip) {
        db.prepare(
          `UPDATE records SET
            aiResponseMode = ?, aiResponseContent = ?
          WHERE id = ?`
        ).run(
          aiResult.response.mode,
          aiResult.response.response,
          id
        );

        trackEvent(db, 'ai_response_shown', {
          recordId: id,
          mode: aiResult.response.mode,
          relationType: aiResult.match?.relationType || null,
          density: aiResult.perception.density,
          emotion: aiResult.perception.emotion,
          intent: aiResult.perception.intent,
        });
      }
    } catch (err) {
      console.error('AI 处理失败:', err.message);
      // PRD 降级策略：AI失败时默认"留住了 ✓"
    }

    res.json({
      id,
      content: trimmed,
      createdAt,
      aiResponse: aiResult?.response?.skip
        ? null
        : aiResult?.response || null,
      match: aiResult?.match || null,
      perception: aiResult?.perception || null,
    });
  });

  // ============================================================
  // PRD 4.2.3 - AI回应卡片反馈（确实/不是这样）
  // ============================================================
  app.post('/api/records/:id/feedback', (req, res) => {
    const { id } = req.params;
    const { action, note } = req.body;
    const userId = getUserId(req);

    const record = db.prepare('SELECT * FROM records WHERE id = ? AND userId = ?').get(id, userId);
    if (!record) return res.status(404).json({ error: '记录不存在' });

    const validActions = ['confirmed', 'denied', 'expanded', 'ignored', 'dismissed'];
    if (!validActions.includes(action)) {
      return res.status(400).json({ error: '无效的操作类型' });
    }

    db.prepare(
      'UPDATE records SET userFeedback = ?, userFeedbackNote = ? WHERE id = ?'
    ).run(action, note || null, id);

    trackEvent(db, 'ai_response_action', {
      recordId: id,
      action,
      note: note || null,
    });

    // PRD 5.4 - 更新认知模型
    if (action === 'confirmed' && record.aiResponseContent) {
      updateCognitiveModel(db, userId, record, 'confirmed', null);
    } else if (action === 'denied') {
      updateCognitiveModel(db, userId, record, 'denied', note || null);
    }

    res.json({ ok: true });
  });

  // ============================================================
  // PRD 4.2.4 - 深度对话
  // ============================================================
  app.post('/api/records/:id/conversation', async (req, res) => {
    const { id } = req.params;
    const { message } = req.body;
    const userId = getUserId(req);

    const record = db.prepare('SELECT * FROM records WHERE id = ? AND userId = ?').get(id, userId);
    if (!record) return res.status(404).json({ error: '记录不存在' });

    // 加载已有对话
    let conversationLog = record.conversationLog ? JSON.parse(record.conversationLog) : [];

    // 如果是首次进入对话，初始化：AI的第一层回应作为对话开头
    if (conversationLog.length === 0 && record.aiResponseContent) {
      conversationLog.push({ role: 'assistant', content: record.aiResponseContent });
    }

    // 添加用户消息
    conversationLog.push({ role: 'user', content: message });

    // 从对话中提取认知主线（首次进入时设定）
    let cognitiveThread = null;
    if (conversationLog.length <= 3) {
      cognitiveThread = `用户在探索关于"${record.content.slice(0, 30)}"的想法`;
    }

    try {
      const { response, insightReached } = await deepConversationReply(
        conversationLog,
        record.content,
        cognitiveThread,
        db,
        userId
      );

      conversationLog.push({ role: 'assistant', content: response });

      db.prepare('UPDATE records SET conversationLog = ? WHERE id = ?').run(
        JSON.stringify(conversationLog), id
      );

      const roundCount = conversationLog.filter(m => m.role === 'user').length;
      const MIN_ROUNDS_FOR_INSIGHT = 5;

      res.json({
        response,
        insightReached: insightReached && roundCount >= MIN_ROUNDS_FOR_INSIGHT,
        roundCount,
      });
    } catch (err) {
      console.error('深度对话失败:', err.message);
      res.status(500).json({ error: '对话处理失败，请重试' });
    }
  });

  // PRD 4.2.4 - 结束对话 + 认知卡片提炼
  app.post('/api/records/:id/conversation/end', async (req, res) => {
    const { id } = req.params;
    const userId = getUserId(req);

    const record = db.prepare('SELECT * FROM records WHERE id = ? AND userId = ?').get(id, userId);
    if (!record) return res.status(404).json({ error: '记录不存在' });

    const conversationLog = record.conversationLog ? JSON.parse(record.conversationLog) : [];
    const roundCount = conversationLog.filter(m => m.role === 'user').length;

    let cognitiveCard = null;

    if (roundCount >= 2) {
      try {
        cognitiveCard = await extractCognitiveCard(conversationLog, record.content);
        if (cognitiveCard) {
          db.prepare('UPDATE records SET cognitiveCard = ? WHERE id = ?').run(
            JSON.stringify(cognitiveCard), id
          );
          updateCognitiveModelFromCard(db, userId, cognitiveCard);
        }
      } catch (err) {
        console.error('认知卡片提炼失败:', err.message);
      }
    }

    trackEvent(db, 'deep_conversation_completed', {
      recordId: id,
      roundCount,
      hasCognitiveCard: !!cognitiveCard,
    });

    const insightCount = db.prepare(
      `SELECT COUNT(*) as cnt FROM records WHERE userId = ? AND cognitiveCard IS NOT NULL`
    ).get(userId)?.cnt || 1;

    res.json({ cognitiveCard, roundCount, insightCount });
  });

  // 获取单条记录（含对话历史，用于恢复深度对话）
  app.get('/api/records/:id', (req, res) => {
    const { id } = req.params;
    const userId = getUserId(req);
    const record = db.prepare(
      `SELECT id, content, createdAt, aiResponseMode, aiResponseContent, conversationLog, cognitiveCard
       FROM records WHERE id = ? AND userId = ?`
    ).get(id, userId);
    if (!record) return res.status(404).json({ error: '记录不存在' });
    res.json(record);
  });

  // ============================================================
  // PRD 七 - 历史记录
  // ============================================================
  app.get('/api/records', (req, res) => {
    const userId = getUserId(req);
    const rows = db.prepare(
      `SELECT id, content, createdAt, linkedThemeId, density, emotionTemp,
              aiResponseMode, aiResponseContent, userFeedback,
              conversationLog, cognitiveCard, matchedRecordId, matchRelationType
       FROM records WHERE userId = ? ORDER BY createdAt DESC`
    ).all(userId);
    res.json(rows);
  });

  // ============================================================
  // 主题管理
  // ============================================================
  app.post('/api/records/:id/link', (req, res) => {
    const { id } = req.params;
    const { matchedIds, action } = req.body;
    const userId = getUserId(req);

    if (action === 'confirm') {
      const record = db.prepare('SELECT * FROM records WHERE id = ?').get(id);
      const matchedRecords = (matchedIds || []).map(mid =>
        db.prepare('SELECT * FROM records WHERE id = ?').get(mid)
      ).filter(Boolean);

      let themeId = null;
      for (const mr of matchedRecords) {
        if (mr.linkedThemeId) { themeId = mr.linkedThemeId; break; }
      }

      if (!themeId) {
        const anchors = record?.anchors ? JSON.parse(record.anchors) : {};
        themeId = crypto.randomUUID();
        const themeName = anchors.concept || anchors.domain || '未命名主题';
        db.prepare('INSERT INTO themes (id, userId, name, createdAt) VALUES (?, ?, ?, ?)').run(
          themeId, userId, themeName, new Date().toISOString()
        );
      }

      db.prepare('UPDATE records SET linkedThemeId = ? WHERE id = ?').run(themeId, id);
      for (const mid of (matchedIds || [])) {
        db.prepare('UPDATE records SET linkedThemeId = ? WHERE id = ?').run(themeId, mid);
      }
      res.json({ themeId });
    } else {
      res.json({ ok: true });
    }
  });

  app.post('/api/records/:id/unbind', (req, res) => {
    db.prepare('UPDATE records SET linkedThemeId = NULL WHERE id = ?').run(req.params.id);
    res.json({ ok: true });
  });

  app.get('/api/themes', (req, res) => {
    const userId = getUserId(req);
    const themes = db.prepare('SELECT * FROM themes WHERE userId = ? ORDER BY createdAt DESC').all(userId);
    res.json(themes.map(theme => ({
      ...theme,
      records: db.prepare(
        'SELECT id, content, createdAt FROM records WHERE linkedThemeId = ? ORDER BY createdAt ASC'
      ).all(theme.id),
    })));
  });

  app.patch('/api/themes/:id', (req, res) => {
    const { name } = req.body;
    if (!name || !name.trim()) return res.status(400).json({ error: '主题名不能为空' });
    db.prepare('UPDATE themes SET name = ? WHERE id = ?').run(name.trim(), req.params.id);
    res.json({ ok: true });
  });

  app.delete('/api/themes/:id', (req, res) => {
    db.prepare('UPDATE records SET linkedThemeId = NULL WHERE linkedThemeId = ?').run(req.params.id);
    db.prepare('DELETE FROM themes WHERE id = ?').run(req.params.id);
    res.json({ ok: true });
  });

  // ============================================================
  // 埋点
  // ============================================================
  app.post('/api/events', (req, res) => {
    trackEvent(db, req.body.eventName, req.body.payload);
    res.json({ ok: true });
  });

  // ============================================================
  // PRD 7.2 - 认知模型 API（AI眼中的你）
  // ============================================================
  app.get('/api/cognitive-model', (req, res) => {
    const userId = getUserId(req);
    const models = db.prepare(
      `SELECT * FROM cognitive_model WHERE userId = ? AND (userFeedback IS NULL OR userFeedback != 'denied_multiple')
       ORDER BY updatedAt DESC`
    ).all(userId);

    const themes = models.filter(m => m.type === 'theme').map(m => ({ ...m, data: JSON.parse(m.data) }));
    const observations = models.filter(m => m.type === 'observation').map(m => ({ ...m, data: JSON.parse(m.data) }));
    const evolutions = models.filter(m => m.type === 'evolution').map(m => ({ ...m, data: JSON.parse(m.data) }));

    res.json({ themes, observations, evolutions });
  });

  app.post('/api/cognitive-model/:id/feedback', (req, res) => {
    const { id } = req.params;
    const { action, note } = req.body;

    const model = db.prepare('SELECT * FROM cognitive_model WHERE id = ?').get(id);
    if (!model) return res.status(404).json({ error: '不存在' });

    const now = new Date().toISOString();

    if (action === 'confirmed') {
      db.prepare(
        'UPDATE cognitive_model SET userFeedback = ?, confidence = MIN(confidence + 0.2, 1.0), updatedAt = ? WHERE id = ?'
      ).run('confirmed', now, id);
    } else if (action === 'denied') {
      const data = JSON.parse(model.data);
      const denialCount = (data.denialCount || 0) + 1;
      data.denialCount = denialCount;
      if (note) {
        data.denialAngles = data.denialAngles || [];
        data.denialAngles.push(note);
      }

      const feedback = denialCount >= 3 ? 'denied_multiple' : 'denied';
      const newConfidence = Math.max(model.confidence - 0.2, 0.1);

      db.prepare(
        'UPDATE cognitive_model SET data = ?, userFeedback = ?, confidence = ?, updatedAt = ? WHERE id = ?'
      ).run(JSON.stringify(data), feedback, newConfidence, now, id);
    }

    res.json({ ok: true });
  });

  // ============================================================
  // 认知镜综合分析
  // ============================================================
  app.get('/api/cognitive-mirror/synthesis', async (req, res) => {
    const userId = getUserId(req);

    const records = db.prepare(
      `SELECT id, content, createdAt, aiResponseContent, aiResponseMode,
              conversationLog, cognitiveCard, density, emotionTemp, intentSignal
       FROM records WHERE userId = ? ORDER BY createdAt DESC`
    ).all(userId);

    if (records.length === 0) {
      return res.json({ empty: true, message: '还没有记录' });
    }

    // 检查缓存：如果记录数没变且不是强制刷新，直接返回缓存
    const forceRefresh = req.query.refresh === '1';
    const cache = db.prepare('SELECT * FROM mirror_cache WHERE userId = ?').get(userId);
    if (!forceRefresh && cache && cache.recordCount === records.length) {
      try {
        return res.json({ synthesis: JSON.parse(cache.synthesis), cached: true });
      } catch {}
    }

    try {
      const synthesis = await synthesizeCognitiveMirror(records);
      if (!synthesis) {
        return res.json({ empty: true, message: '数据不足，AI正在认识你' });
      }

      // 缓存结果
      const now = new Date().toISOString();
      if (cache) {
        db.prepare('UPDATE mirror_cache SET synthesis = ?, recordCount = ?, updatedAt = ? WHERE userId = ?')
          .run(JSON.stringify(synthesis), records.length, now, userId);
      } else {
        db.prepare('INSERT INTO mirror_cache (userId, synthesis, recordCount, updatedAt) VALUES (?, ?, ?, ?)')
          .run(userId, JSON.stringify(synthesis), records.length, now);
      }

      res.json({ synthesis, cached: false });
    } catch (err) {
      console.error('认知镜综合分析失败:', err.message);
      res.status(500).json({ error: '分析失败，请重试' });
    }
  });

  // SPA fallback
  app.get('*', (req, res) => {
    res.sendFile(path.join(distPath, 'index.html'));
  });

  app.listen(PORT, () => {
    console.log(`回响后端服务运行中: http://localhost:${PORT}`);
  });
}

// ============================================================
// 认知模型更新逻辑 (PRD 5.4)
// ============================================================

function updateCognitiveModel(db, userId, record, action, denialNote) {
  const now = new Date().toISOString();
  const anchor = record.anchors ? JSON.parse(record.anchors) : null;
  if (!anchor || !anchor.concept) return;

  // 更新或创建主题
  const existingTheme = db.prepare(
    `SELECT * FROM cognitive_model WHERE userId = ? AND type = 'theme' AND json_extract(data, '$.domain') = ?`
  ).get(userId, anchor.domain);

  if (!existingTheme && action === 'confirmed') {
    const themeId = crypto.randomUUID();
    db.prepare(
      'INSERT INTO cognitive_model (id, userId, type, data, confidence, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?, ?)'
    ).run(themeId, userId, 'theme', JSON.stringify({
      name: anchor.concept,
      domain: anchor.domain,
      recordCount: 1,
      firstMentioned: now,
      lastMentioned: now,
      status: 'active',
    }), 0.6, now, now);
  } else if (existingTheme) {
    const data = JSON.parse(existingTheme.data);
    data.recordCount = (data.recordCount || 0) + 1;
    data.lastMentioned = now;
    data.status = 'active';
    db.prepare(
      'UPDATE cognitive_model SET data = ?, updatedAt = ? WHERE id = ?'
    ).run(JSON.stringify(data), now, existingTheme.id);
  }

  if (action === 'confirmed' && record.aiResponseContent) {
    const obsId = crypto.randomUUID();
    db.prepare(
      'INSERT INTO cognitive_model (id, userId, type, data, confidence, userFeedback, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(obsId, userId, 'observation', JSON.stringify({
      content: record.aiResponseContent,
      supportingRecords: [record.id],
      denialCount: 0,
      denialAngles: [],
    }), 0.7, 'confirmed', now, now);
  }

  if (action === 'denied' && record.aiResponseContent) {
    const denialId = crypto.randomUUID();
    db.prepare(
      'INSERT INTO cognitive_model (id, userId, type, data, confidence, userFeedback, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(denialId, userId, 'denial', JSON.stringify({
      aiSaid: record.aiResponseContent,
      userOriginal: record.content,
      userCorrection: denialNote || '',
      domain: anchor?.domain || '',
    }), 1.0, 'denied', now, now);
  }
}

function updateCognitiveModelFromCard(db, userId, card) {
  if (!card || !card.insight) return;
  const now = new Date().toISOString();
  const obsId = crypto.randomUUID();
  db.prepare(
    'INSERT INTO cognitive_model (id, userId, type, data, confidence, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?, ?)'
  ).run(obsId, userId, 'observation', JSON.stringify({
    content: card.insight,
    fromConversation: true,
    denialCount: 0,
    denialAngles: [],
  }), card.confidence || 0.6, now, now);
}

main().catch(err => {
  console.error('启动失败:', err);
  process.exit(1);
});

