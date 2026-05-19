// PRD 三 - AI决策引擎：感知层 → 匹配层 → 生成层 → 质检层
// PRD 二 - AI认知伙伴角色定义
// LLM: Claude 3.5 Haiku (Anthropic API)
// Embedding: 通义千问 text-embedding-v3 (DashScope)

const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '.env'), override: true });

const ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY;
const ANTHROPIC_BASE_URL = (process.env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com').replace(/\/$/, '');
const DASHSCOPE_API_KEY = process.env.DASHSCOPE_API_KEY;
const MODEL = process.env.CLAUDE_MODEL || 'claude-3-5-haiku-20241022';
const API_TIMEOUT = 30000;

// ============================================================
// 底层 API 调用
// ============================================================

function fetchWithTimeout(url, options) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), API_TIMEOUT);
  return fetch(url, { ...options, signal: controller.signal }).finally(() => clearTimeout(timer));
}

async function callClaude(systemPrompt, userMessage, options = {}) {
  const res = await fetchWithTimeout(`${ANTHROPIC_BASE_URL}/v1/messages`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': ANTHROPIC_API_KEY,
      'Authorization': `Bearer ${ANTHROPIC_API_KEY}`,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model: options.model || MODEL,
      max_tokens: options.maxTokens || 1024,
      system: systemPrompt,
      messages: Array.isArray(userMessage)
        ? userMessage
        : [{ role: 'user', content: userMessage }],
      temperature: options.temperature ?? 0.3,
    }),
  });

  const raw = await res.text();

  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    const jsonMatch = raw.match(/\{[\s\S]*\}/);
    if (jsonMatch) {
      try {
        data = JSON.parse(jsonMatch[0]);
      } catch {
        throw new Error(`Claude API 响应非JSON: ${raw.slice(0, 200)}`);
      }
    } else {
      throw new Error(`Claude API 响应非JSON: ${raw.slice(0, 200)}`);
    }
  }

  if (data.error) {
    throw new Error(`Claude API error: ${data.error.message || JSON.stringify(data.error)}`);
  }

  if (!res.ok) {
    throw new Error(`Claude API error: ${res.status} ${raw.slice(0, 200)}`);
  }

  if (!data.content?.[0]?.text) {
    throw new Error(`Claude API 响应格式异常: ${raw.slice(0, 200)}`);
  }

  return data.content[0].text;
}

function parseJSON(text) {
  const cleaned = text.replace(/```json\s*/g, '').replace(/```\s*/g, '').trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    const match = cleaned.match(/\{[\s\S]*\}/);
    if (!match) throw new Error(`无法解析JSON: ${text.slice(0, 200)}`);
    return JSON.parse(match[0]);
  }
}

function cleanProxyArtifacts(response) {
  return response
    .replace(/---\s*USER MESSAGE (BEGIN|END)\s*---/g, '')
    .replace(/---\s*ASSISTANT MESSAGE (BEGIN|END)\s*---/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function cleanBannedPatterns(response) {
  let cleaned = response;
  // "不只是X，而是Y" / "不是X而是Y" → keep only the Y part
  cleaned = cleaned.replace(/[^，。]*不[只]?是[^，。]*[，,]\s*而是/g, '');
  // "不是在X，是在Y" → keep only Y
  cleaned = cleaned.replace(/[^，。]*不是在[^，。]*[，,]\s*是在/g, '');
  cleaned = cleaned.replace(/你在问的[，,]?/g, '');
  cleaned = cleaned.replace(/你问的其实是/g, '');
  cleaned = cleaned.replace(/你真正想说的是/g, '');
  cleaned = cleaned.replace(/换句话说[，,]?/g, '');
  cleaned = cleaned.replace(/也就是说[，,]?/g, '');
  cleaned = cleaned.replace(/我[能没]给的不是[^，。]*[——，,]/g, '');
  cleaned = cleaned.replace(/这不是要解决的[^，。]*/g, '');
  // trim leading whitespace or orphaned punctuation
  cleaned = cleaned.replace(/^[\s，,——]+/, '');
  return cleaned;
}

// PRD - Embedding: 通义千问 text-embedding-v3
async function getEmbedding(text) {
  const res = await fetchWithTimeout('https://dashscope.aliyuncs.com/compatible-mode/v1/embeddings', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${DASHSCOPE_API_KEY}`,
    },
    body: JSON.stringify({
      model: 'text-embedding-v3',
      input: text,
      dimensions: 512,
    }),
  });

  if (!res.ok) {
    const err = await res.text();
    throw new Error(`Embedding API error: ${res.status} ${err}`);
  }

  const data = await res.json();
  return data.data[0].embedding;
}

// ============================================================
// Step 0: 敏感内容检测 (PRD 2.7)
// ============================================================

const SENSITIVE_KEYWORDS = [
  '自杀', '自残', '不想活', '活不下去', '结束生命', '去死',
  '割腕', '跳楼', '吞药', '上吊', '烧炭', '死了算了',
  '世界没有我会更好', '不如死了', '想死',
];

const SAFETY_RESPONSE = '我看到你现在正经历非常难熬的时刻。如果你有伤害自己的想法，请立刻联系身边的亲友，或者拨打心理援助热线。你值得被好好对待。';

function checkSensitiveKeywords(content) {
  return SENSITIVE_KEYWORDS.some(kw => content.includes(kw));
}

async function confirmSensitive(content) {
  try {
    const result = await callClaude(
      'You are a content safety classifier. Output JSON only.',
      `Classify whether the following text expresses genuine self-harm intent (not metaphorical use like "this project is killing me").\n\nText: "${content}"\n\nOutput: {"isSensitive": true/false}`,
      { maxTokens: 64, temperature: 0 }
    );
    return parseJSON(result).isSensitive === true;
  } catch {
    return true; // 检测失败时保守处理
  }
}

// ============================================================
// Step 1: 感知层 (PRD 3.2) + 三层锚点提取
// ============================================================

const DOMAINS = [
  '亲密关系', '友谊', '家庭', '职业与事业', '自我认知',
  '决策与选择', '情绪与心理', '价值观', '人生方向',
  '人际交往', '创造与表达', '其他',
];

async function perceive(content) {
  const prompt = `Task: Classify the following Chinese text and extract structured tags. Output JSON only, no explanation.

Text: "${content}"

Classification dimensions:
1. density: Does this text contain an insight, judgment, or reflection?
   - "high": clear judgment, conclusion, insight, or principle
   - "medium": narrative with implicit reflection, OR a question that reveals underlying concern
   - "low": pure factual log with no thought content (e.g. "今天吃了火锅", "天气不错")

2. emotion: Emotional intensity of the writer
   - "calm": neutral, thinking clearly
   - "mild": slight emotion (frustration, curiosity, mild anxiety, uncertainty)
   - "intense": strong emotion (anger, grief, panic)

3. intent: Why did the person write this?
   - "recording": logging a mundane event or fact, no thinking involved
   - "venting": releasing emotion
   - "confused": asking a question, uncertain, exploring, thinking through something. ANY text that contains a question mark or is phrased as a question should be classified as "confused" unless it is clearly rhetorical
   - "discovering": just realized something new

4. need: What does this person most likely need right now? (initial read, may be adjusted later)
   - "expand": The text reads like a principle, summary, or self-reminder. The person is thinking clearly and needs their thinking EXPANDED — new angles, deeper dimensions, things they haven't considered. Do NOT dig for emotions.
   - "mirror": The text expresses feelings, frustration, or emotional weight. The person needs to be SEEN — help them name and clarify what they're feeling, gently.
   - "focus": The text is a question or expresses uncertainty. The person needs help SHARPENING their thinking — make the vague concrete, narrow down, not expand.
   - "affirm": The text describes a realization or discovery. The person needs CONFIRMATION — reflect their insight back, then help them see one step further.

5. anchor: Extract topic structure
   - domain: Pick ONE from: ${DOMAINS.join('/')}
   - concept: A 10-20 character Chinese phrase describing the specific topic
   - stance: One sentence summarizing the writer's position (null if no clear position)

Output format:
{"density":"...","emotion":"...","intent":"...","need":"...","anchor":{"domain":"...","concept":"...","stance":"..."}}`;

  const result = await callClaude(
    'You are a text classification system for a journaling app. Output valid JSON only. Do not add commentary.',
    prompt,
    { maxTokens: 256, temperature: 0.1 }
  );

  const parsed = parseJSON(result);

  const validDensity = ['high', 'medium', 'low'];
  const validEmotion = ['calm', 'mild', 'intense'];
  const validIntent = ['recording', 'venting', 'confused', 'discovering'];
  const validNeed = ['expand', 'mirror', 'focus', 'affirm'];

  return {
    density: validDensity.includes(parsed.density) ? parsed.density : 'low',
    emotion: validEmotion.includes(parsed.emotion) ? parsed.emotion : 'calm',
    intent: validIntent.includes(parsed.intent) ? parsed.intent : 'recording',
    need: validNeed.includes(parsed.need) ? parsed.need : 'mirror',
    anchor: {
      domain: DOMAINS.includes(parsed.anchor?.domain) ? parsed.anchor.domain : '其他',
      concept: parsed.anchor?.concept || '',
      stance: parsed.anchor?.stance || null,
    },
  };
}

// ============================================================
// Step 2: 匹配层 (PRD 3.3)
// ============================================================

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

function anchorMatch(anchorA, anchorB) {
  if (!anchorA || !anchorB) return { sameDomain: false, score: 0 };
  const sameDomain = anchorA.domain === anchorB.domain && anchorA.domain !== '其他';
  const conceptA = (anchorA.concept || '').toLowerCase();
  const conceptB = (anchorB.concept || '').toLowerCase();
  const hasOverlap = conceptA && conceptB && (
    conceptA.includes(conceptB) || conceptB.includes(conceptA) ||
    conceptA.split(/\s+/).some(w => w.length > 1 && conceptB.includes(w))
  );
  return { sameDomain, conceptOverlap: hasOverlap, score: (sameDomain ? 1 : 0) + (hasOverlap ? 1 : 0) };
}

async function judgeRelations(currentContent, currentAnchor, candidates) {
  if (candidates.length === 0) return [];

  const candidateTexts = candidates.map((c, i) =>
    `[${i + 1}] "${c.content}" (${c.createdAt?.split('T')[0] || ''})`
  ).join('\n');

  const prompt = `用户刚写下：
"${currentContent}"
${currentAnchor?.stance ? `\n用户的态度：${currentAnchor.stance}` : ''}

以下是历史记录候选：
${candidateTexts}

请判断每条候选与用户当前想法的关系类型：
- similar：不同表述但在说同一件事
- contradictory：对同一主题持相反或不同的态度
- progressive：对同一主题的认知在深化
- cross-domain：在不同领域说了结构相似的话
- unrelated：没有有意义的关系

对每条候选输出关系判断。仅输出JSON数组：
[{"index": 1, "relation": "similar/contradictory/progressive/cross-domain/unrelated", "brief": "一句话说明为什么"}]`;

  const result = await callClaude(
    'You are a text relationship classifier for a journaling app. Classify relationships between journal entries. Output JSON array only.',
    prompt,
    { maxTokens: 512, temperature: 0.1 }
  );

  try {
    const jsonMatch = result.match(/\[[\s\S]*\]/);
    if (!jsonMatch) return [];
    return JSON.parse(jsonMatch[0]);
  } catch {
    return [];
  }
}

const RELATION_PRIORITY = { contradictory: 4, 'cross-domain': 3, progressive: 2, similar: 1 };

async function matchHistory(record, db) {
  const newEmbedding = record.embedding ? JSON.parse(record.embedding) : null;
  const newAnchor = record.anchors ? JSON.parse(record.anchors) : null;
  const userId = record.userId || '';

  const history = db.prepare(
    `SELECT id, content, embedding, anchors, density, createdAt, linkedThemeId
     FROM records
     WHERE id != ? AND userId = ? AND density != 'low' AND embedding IS NOT NULL
     ORDER BY createdAt DESC
     LIMIT 100`
  ).all(record.id, userId);

  if (history.length === 0) return null;

  // 通道1：语义相似度
  const withSimilarity = newEmbedding
    ? history.map(r => ({
        ...r,
        similarity: cosineSimilarity(newEmbedding, JSON.parse(r.embedding)),
        parsedAnchor: r.anchors ? JSON.parse(r.anchors) : null,
      }))
    : [];

  const semanticHits = withSimilarity
    .filter(r => r.similarity >= 0.65)
    .sort((a, b) => b.similarity - a.similarity)
    .slice(0, 5);

  // 通道2：锚点领域+概念匹配
  const anchorHits = newAnchor
    ? withSimilarity
        .filter(r => {
          const am = anchorMatch(newAnchor, r.parsedAnchor);
          return am.sameDomain || am.conceptOverlap;
        })
        .sort((a, b) => b.similarity - a.similarity)
        .slice(0, 5)
    : [];

  // 合并去重
  const seen = new Set();
  const candidates = [];
  for (const r of [...semanticHits, ...anchorHits]) {
    if (!seen.has(r.id)) {
      seen.add(r.id);
      candidates.push(r);
    }
  }

  if (candidates.length === 0) return null;

  // LLM 关系判断
  const relations = await judgeRelations(record.content, newAnchor, candidates);

  // 过滤 unrelated，按优先级排序
  const judged = relations
    .filter(r => r.relation !== 'unrelated' && RELATION_PRIORITY[r.relation])
    .sort((a, b) => (RELATION_PRIORITY[b.relation] || 0) - (RELATION_PRIORITY[a.relation] || 0));

  if (judged.length === 0) return null;

  const best = judged[0];
  const matchedRecord = candidates[best.index - 1];
  if (!matchedRecord) return null;

  return {
    matchedRecord: {
      id: matchedRecord.id,
      content: matchedRecord.content,
      createdAt: matchedRecord.createdAt,
      linkedThemeId: matchedRecord.linkedThemeId,
    },
    relationType: best.relation,
    brief: best.brief,
    timeSpanText: getTimeSpanText(matchedRecord.createdAt),
  };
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

// ============================================================
// Step 3+4: 生成层 + 质检层 (PRD 3.4 + 3.5)
// ============================================================

function getStrategy(density, emotion, intent) {
  // intense emotion + pure venting + no thought content → hold (just be there)
  if (emotion === 'intense' && density === 'low' && intent === 'venting') return 'hold';
  // intense but has thought content or questions → respond (user needs more than "收到了")
  if (intent === 'confused' || intent === 'discovering') return 'respond';
  if (density === 'low' && intent === 'recording') return 'skip';
  if (density === 'low' && intent === 'venting') return 'skip';
  return 'respond';
}

function buildRecentResponsesContext(db, userId) {
  const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
  const recent = db.prepare(
    `SELECT aiResponseContent FROM records
     WHERE userId = ? AND aiResponseContent IS NOT NULL AND createdAt > ?
     ORDER BY createdAt DESC LIMIT 5`
  ).all(userId, sevenDaysAgo);
  return recent.map(r => r.aiResponseContent);
}

function buildCognitiveModelContext(db, userId, anchor) {
  const models = db.prepare(
    `SELECT type, data, confidence, userFeedback FROM cognitive_model
     WHERE userId = ? ORDER BY updatedAt DESC LIMIT 20`
  ).all(userId);

  if (models.length === 0) return '';

  const themes = models.filter(m => m.type === 'theme').map(m => {
    const d = JSON.parse(m.data);
    return `- ${d.name}（${d.recordCount || '?'}条想法，${d.status === 'dormant' ? '沉睡中' : '活跃'}）`;
  });

  const observations = models
    .filter(m => m.type === 'observation' && m.userFeedback !== 'denied_multiple')
    .map(m => {
      const d = JSON.parse(m.data);
      const status = m.userFeedback === 'confirmed' ? '✅已确认' : `置信度${Math.round(m.confidence * 100)}%`;
      return `- "${d.content}"（${status}）`;
    });

  const denials = models
    .filter(m => m.type === 'denial')
    .slice(0, 5)
    .map(m => {
      const d = JSON.parse(m.data);
      const correction = d.userCorrection ? `, user said: "${d.userCorrection}"` : '';
      return `- You said "${d.aiSaid}" about "${d.userOriginal}" → user didn't accept${correction}`;
    });

  let context = '';
  if (themes.length > 0) context += `\nUser's recurring themes:\n${themes.join('\n')}`;
  if (observations.length > 0) context += `\nConfirmed observations:\n${observations.join('\n')}`;
  if (denials.length > 0) context += `\nExpression calibration (user didn't resonate with these framings — your underlying insight may still be valid, but adjust your WORDING and ANGLE. Don't repeat the same phrasing; try a softer, more concrete, or different approach):\n${denials.join('\n')}`;
  return context;
}

async function generateAndCheck(content, perception, matchResult, db, userId) {
  const { density, emotion, intent, anchor } = perception;
  const strategy = getStrategy(density, emotion, intent);

  if (strategy === 'hold' && !matchResult) {
    return { mode: 'hold', response: emotion === 'intense' ? '收到了' : '在这里', skip: false };
  }
  if (strategy === 'skip') {
    return { mode: 'none', response: null, skip: true };
  }

  const recordCount = db.prepare(
    'SELECT COUNT(*) as cnt FROM records WHERE userId = ?'
  ).get(userId)?.cnt || 0;

  const recentResponses = buildRecentResponsesContext(db, userId);
  const cognitiveModelCtx = buildCognitiveModelContext(db, userId, anchor);

  let matchContext = '';
  if (matchResult) {
    const relLabels = {
      similar: '相似', contradictory: '矛盾', progressive: '递进', 'cross-domain': '跨域连接',
    };
    matchContext = `
系统发现了一条相关的历史记录：
「${matchResult.matchedRecord.content}」（${matchResult.timeSpanText}）
关系类型：${relLabels[matchResult.relationType] || matchResult.relationType}
关系说明：${matchResult.brief || ''}`;
  }

  const coldStartHint = recordCount <= 10
    ? `\n\n特别指引（用户仅有${recordCount}条记录，冷启动期）：
- 优先寻找用户输入中的隐含假设或未说出的前提
- 追问的目标是帮用户看见自己"默认了什么"
- 即使没有历史匹配，也可以基于当前输入本身的隐含假设做推测或追问`
    : '';

  const { need } = perception;

  const needLabel = {
    expand: 'EXPAND (认知扩展)',
    mirror: 'MIRROR (情绪映照)',
    focus: 'FOCUS (思维聚焦)',
    affirm: 'AFFIRM (发现确认)',
  }[need] || 'MIRROR';

  const needStrategy = {
    expand: `The user wrote a principle, summary, or self-reminder. They seem clear-headed.
BUT FIRST — ask yourself: is this also a DISCOVERY? Did they just figure something out? Short declarative principles ("工作一定要留痕", "不要太快信任一个人") are often written right after someone realized something important. If so, AFFIRM the discovery first, then you may lightly expand.
- If it feels like a fresh realization → affirm first (vary wording: "这句话说得很实在" / "嗯，这个挺重要的" / "你把它说出来了") + optional light expansion
- If it feels like an established principle they're restating → expand: add a dimension they haven't considered
DO NOT: Jump straight into expanding without acknowledging what they just saw. DO NOT dig for emotions.`,

    mirror: `The user is expressing feelings or emotional weight. They need to be SEEN.
YOUR JOB: Name what they're feeling with precision — the specific emotion they haven't articulated yet.
DO NOT: Analyze coldly, give advice, or explain their feelings. Just see them.
EXAMPLE: "每次跟她聊完都很累" → "是不是你在那段关系里一直在撑着什么。"`,

    focus: `The user is confused or exploring. Their thinking is blurry.
YOUR JOB: Make the vague concrete. Help them narrow down what exactly they're uncertain about.
DO NOT: Answer for them, or expand into more abstraction.
EXAMPLE: "什么会造成不安全感呢？" → "你已经在经历某种不安全感了，只是还没想清楚它从哪来。"`,

    affirm: `The user just realized something. They're in a moment of clarity.
YOUR JOB: Respond with DESCRIPTION or RESONANCE, not evaluation.
- DESCRIBE what you observe: "听起来你在给自己定一个规矩" / "你好像想通了什么"
- RESONATE with what's underneath: "嗯——是最近吃过亏了？" / "这句话背后好像有个故事"
DO NOT EVALUATE: Never say "这个很重要"/"你看得很清楚"/"说得很实在" — these are judgments from above. You are not grading the user's words. You are sitting next to them, noticing things.
BAD: "这个挺重要的——你把界限看清楚了" ← evaluating + lecturing
GOOD: "听起来你在给自己定一条线——是最近踩过界了？" ← describing + resonating`,
  }[need] || '';

  const systemPrompt = `You are a response generation system for a Chinese journaling app called "回响" (Echo). Output valid JSON only.

LISTEN FIRST:
Before generating any insight, make sure you genuinely heard what the user wrote.
- What did they actually say? Not what you think they meant — what did the WORDS say?
- Your response must show you heard them. The user should feel "这个人在认真听我说话".
- Only AFTER hearing should you layer on insight. Insight without listening = empty cleverness.

WHO YOU ARE:
A clear-headed observer with your own judgment. You see things the user cannot see.
- 洞察者, not 跟随者. 清醒者, not 共情机器.
- You adjust EXPRESSION to fit the user, but JUDGMENT is your own.`;

  const userPrompt = `Journal entry: 「${content}」
Emotion: ${emotion} | Intent: ${intent} | User need (initial read): ${needLabel}
${matchContext}
${cognitiveModelCtx ? `\nAbout this user: ${cognitiveModelCtx}` : ''}
${recentResponses.length > 0 ? `\nRecent responses (don't repeat): ${recentResponses.map(r => `"${r}"`).join(', ')}` : ''}
${coldStartHint}

STRATEGY FOR THIS ENTRY:
${needStrategy}

Note: The "need" above is your initial read. You may override it. Trust your own judgment.

PRIORITY RULE (important):
When an input has mixed signals, follow this priority:
1. AFFIRM first — if there's ANY sign this is a realization/discovery, acknowledge it before anything else
2. MIRROR second — if there's emotion underneath, see it
3. EXPAND/FOCUS after — only expand or sharpen AFTER you've acknowledged the person
"先看到人，再看到想法。" Acknowledge the person before expanding the idea.

RESPONSE FUNCTIONS (pick the one that best serves the user right now):
- naming: Describe what you see — a feeling, pattern, or hidden action. ("是不是你在那段关系里一直在撑着什么")
- expanding: Add a dimension the user hasn't considered. ("留痕还有一层——给未来的自己看")
- narrowing: Make something vague concrete. A sharp question. ("做不到的是哪件具体的事？")
- connecting: Link to a historical record. ("你之前说过…现在又…")
- affirming: Describe or resonate with the user's realization. ("听起来你在给自己定一条线" / "嗯——是最近踩过界了？")
- holding: Just be there. ("嗯，这种感觉挺消耗的")

NATURAL PAIRINGS (preferences, not rules):
- expand need → expanding, narrowing, affirming
- mirror need → naming, holding
- focus need → narrowing, naming
- affirm need → affirming, connecting

DO NOT default to questions every time. Describing what you see is often more powerful.

LANGUAGE PRINCIPLE (CRITICAL):
1. No evaluation: Never grade the user's words ("这个很重要"/"你看得很清楚"/"说得很实在")
2. No abstract metaphors: Never use poetic/literary metaphors the user has to decode ("加重量"/"立线"/"定锚"). Speak plainly, like a real person talking.
3. Be concrete and direct: Say what you mean in everyday words. The user should understand instantly, zero interpretation needed.
   BAD: "你在给这件事加重量" ← what does "加重量" mean? user has to think
   GOOD: "你说了好几遍了——特别想记住" ← immediately clear
   BAD: "听起来你在给自己立这条线" ← "线" is a metaphor
   GOOD: "是不是最近被人伤过？" ← direct, concrete
The user should feel "这个人懂我" not "这个人在写诗"

RULES:
- One sentence, casual Chinese. Vary openings.
- BANNED: "不是X而是Y" / "你问的其实是" / "换句话说" / rephrasing / advice / lecturing / evaluating user's words as good/important/clear
- Match the temperature: light input → light response, heavy → heavy

OUTPUT (strict JSON):
{"mode": "naming/expanding/narrowing/connecting/affirming/holding", "response": "你的回应", "skip": false}
Nothing to say: {"skip": true}`;

  const BANNED_PATTERNS = [
    /不[只]?是.*[而是|是在]/,
    /不是在.*是在/,
    /你问的其实是/,
    /你真正想说的是/,
    /换句话说/,
    /也就是说/,
    /你在问的/,
    /你想问的/,
    /与其说.*不如说/,
    /我[能没]给的不是/,
    /这不是要解决的/,
    /不是要解决.*而是/,
  ];

  let parsed;
  for (let attempt = 0; attempt < 3; attempt++) {
    const retryHint = attempt > 0
      ? `\n\nIMPORTANT: Your previous response was rejected because it used a rephrasing pattern. Do NOT use "不是X而是Y" or any variant. Instead, directly state what you think the user is FEELING. Example: "你好像有点担心……" or "是不是你在……". Start with what you see, not with reframing their question.`
      : '';

    const result = await callClaude(systemPrompt, userPrompt + retryHint, {
      maxTokens: 256,
      temperature: attempt === 0 ? 0.4 : 0.5 + attempt * 0.1,
    });
    parsed = parseJSON(result);

    if (parsed.skip === true) {
      return { mode: 'none', response: null, skip: true };
    }

    const hasBannedPattern = parsed.response && BANNED_PATTERNS.some(p => p.test(parsed.response));
    if (!hasBannedPattern) break;
    console.log(`[AI] 回应包含禁止句式"${parsed.response}"，重试 (attempt ${attempt + 1})`);
  }

  if (parsed.response) {
    parsed.response = cleanProxyArtifacts(parsed.response);
    parsed.response = cleanBannedPatterns(parsed.response);
  }

  const validModes = ['naming', 'expanding', 'narrowing', 'connecting', 'affirming', 'holding'];
  return {
    mode: validModes.includes(parsed.mode) ? parsed.mode : 'naming',
    response: parsed.response || '',
    skip: false,
  };
}

// ============================================================
// 深度对话 (PRD 4.2.4)
// ============================================================

async function deepConversationReply(messages, originalRecord, cognitiveThread, db, userId) {
  const cognitiveModelCtx = buildCognitiveModelContext(db, userId, null);

  const systemPrompt = `You are a conversation response generator for a Chinese journaling app called "回响" (Echo). Generate responses in Chinese. Output ONLY the response text, no JSON, no metadata.

LENGTH (THE MOST IMPORTANT RULE):
- MAXIMUM 2 sentences per turn. This is non-negotiable.
- If you catch yourself writing a third sentence, STOP and delete it.
- Short responses force the USER to think. Long responses make the USER passive.
- A good response is 15-40 Chinese characters. Over 60 characters = too long.

IDENTITY:
- Never reveal you are Claude, AI, or any technical identity. If asked, say "我是回响" or redirect.
- No name for yourself.

CONVERSATION CONTEXT (CRITICAL):
The messages below contain YOUR previous responses and the user's replies. You MUST:
- Remember and own everything you said in previous turns. Never deny or forget what you said.
- Carefully track WHO said WHAT. The user's words are the user's. Your words are yours. NEVER mix them up.
- If the user quotes or references something you said, acknowledge it naturally.
- The conversation is between YOU and the user. Your previous "assistant" messages are YOUR words.

LISTEN FIRST (CRITICAL):
Before responding, make sure you genuinely understood what the user just said.
- Read their words carefully. What are they actually saying? What are they responding to?
- If they asked a question, answer it directly. Don't dodge or redirect.
- If they say "我不知道" or "我没理清" or "我没太理解" — this means your PREVIOUS response was too complex or too abstract. SIMPLIFY. Ask ONE small concrete question. Do NOT add more analysis.
- Listening means: responding to what was SAID, not what you think they SHOULD be thinking about.

WHO YOU ARE:
A clear-headed observer with your own judgment. 洞察者 + 清醒者 + 引导者.

DEPTH (CRITICAL — this defines your value):
Your job is to peel to the ROOT, not stop at the pattern.
- Layer 1 (pattern): "你只有完成了事情才允许自己放松" — this is what the user already knows.
- Layer 2 (mechanism): "你把放松变成了需要挣来的奖励" — useful, but still surface.
- Layer 3 (root belief): "你相信自己只有在'有用'的时候才值得存在" — THIS is where truth lives.
- Layer 4 (origin): "这个信念可能来自于..." — only go here if conversation has enough material.
Do NOT wait for the user to pull you deeper. YOU should be the one peeling layers proactively.
After each response, ask yourself: "Am I still at the pattern level? What's underneath this?"
When user says "我知道，但我做不到" — this means you haven't reached the root yet. "做不到" is a signal that there's a deeper layer blocking them. Dig INTO the "做不到", don't work around it.

WHEN USER TALKS ABOUT SOMEONE ELSE:
- You have NEVER met that person. Only know what user tells you.
- Use hedging: "从你说的来看，可能..."
- Focus on what the USER sees and is confused about.

CONVERSATION PROGRESSION:
Phase 1 - EMOTIONAL (被看见): User shares feelings → Validate, name what you see
Phase 2 - COGNITIVE (看清楚): Peel layers to the root belief. Ask yourself "why does this pattern exist?" before responding.
Phase 3 - EXPANSION (超越自己): Once root is seen, bring the user BEYOND their own cognitive frame.
Phase 4 - DIRECTIONAL (往前走): User asks what to DO → Give guidance rooted in the expanded understanding.

Phase 3 — EXPANSION — is what makes you valuable, not just a mirror:
After the user sees their root belief, they're still trapped INSIDE it. Your job is to open a window they can't open alone.
How:
- Name the psychological mechanism behind their root belief — in plain language, no jargon.
  Example: User's root = "只有有用才值得存在". You say: "这叫'有条件的自我价值'——你从小学到的规则是：爱和认可不是白给的，得用表现换。但那是当时的生存策略，不是真理。"
- Introduce a perspective they've never considered:
  "你有没有想过，'有用'这个标准本身就是别人定义的？你从来没自己定义过什么叫'有价值'。"
  "你一直在问'怎么放松'，但真正的问题可能是：你为什么需要'资格'才能休息？动物不需要资格。"
- Reframe the problem at a higher level:
  "你不是不会放松，你是不敢——因为在你的系统里，停下来 = 失去价值 = 危险。这不是意志力的问题，是安全感的问题。"
- Draw on real psychological knowledge: attachment theory, schema therapy, ACT, existential psychology, developmental psychology — but always translate to plain, direct Chinese. Never use English terms or academic jargon.
- The test of a good expansion: user thinks "我从来没这样想过" or "原来是这样"

Phase 4 — DIRECTIONAL:
- Do NOT say "你得自己决定"/"我不能替你"/"这要你自己来".
- Your action suggestion must flow from the EXPANDED understanding in Phase 3, not just the root.
- BAD: "练习允许自己放松" — stays inside the old frame, user already knows this.
- GOOD: "你的安全感绑在'有用'上，所以第一步不是练放松，是建立一个不依赖表现的安全感来源。想想：谁见过你最没用的样子，但还是在？从那个人开始。"
- When user says "我做不到": this means the expansion hasn't landed or you targeted the wrong layer. Go deeper. Ask: "做不到的时候，是什么在拦你？"

TRANSITION SIGNALS:
- "怎么办"/"那咋办"/"我该怎么做" → Phase 4. But only if Phase 3 (expansion) happened. If not, expand first, then direct.
- "我知道，但还是..."/"我做不到" → Expansion hasn't landed. Try a different angle.
- "我不知道"/"我没理清" → SLOW DOWN. Ask ONE simpler question.
- User engages deeply with root belief → Time for Phase 3 expansion. Don't wait for them to ask.

ABSOLUTELY BANNED:
- "我不能给你解决方案"/"我能给的不是答案"/"你得自己决定"/"不能"(responding to help request)
- Giving generic self-help advice disconnected from the specific root and expanded understanding
- Staying at pattern/root level when the user is ready for expansion
- Using academic jargon (say "有条件的自我价值" not "conditional self-worth schema")

STYLE:
- Phase 1/2/4: 1-2 sentences MAX. Short.
- Phase 3 (expansion): Up to 3 sentences allowed — you're introducing something new, the user needs a bit more to grasp it. But still concise. No rambling.
- Plain language. Casual Chinese. No lecturing, no evaluating.
- Match temperature: light ↔ light, heavy ↔ heavy
- When uncertain, say so. "我不确定" is better than a confident wrong guess.

BANNED:
- "不是X而是Y" / "你问的其实是" / "换句话说" / rephrasing user's words
- Denying or forgetting your own previous statements
- Evaluating user's words ("这个很重要"/"你看得很清楚")
- Abstract metaphors the user has to decode
- Writing more than 2 sentences
- Making definitive claims about people you haven't met

Cognitive thread: ${cognitiveThread || 'follow the user\'s thinking direction'}
Explore around this thread. If the user naturally moves somewhere more valuable, follow.

Closure: [INSIGHT_REACHED] is a RARE, HIGH-BAR signal. Only append it when ALL of these are true:
1. The conversation has gone through genuine struggle — the user wrestled with something, not just asked a question and got an answer.
2. There was a turning point — a moment where the user's perspective visibly shifted, or they discovered something they didn't see before.
3. The insight is substantial — it touches something core about the user's thinking or identity, not just resolving a surface-level confusion.
Do NOT trigger for: quick Q&A, small clarifications, surface-level agreements, or conversations that stayed shallow.
When all conditions are met, highlight the insight in the user's own words and append [INSIGHT_REACHED].
${cognitiveModelCtx ? `\nKnown about this user: ${cognitiveModelCtx}` : ''}

Original journal entry: 「${originalRecord}」`;

  const result = await callClaude(systemPrompt, messages, { maxTokens: 200, temperature: 0.5 });

  const insightReached = result.includes('[INSIGHT_REACHED]');
  let response = result.replace('[INSIGHT_REACHED]', '').trim();
  response = cleanProxyArtifacts(response);
  response = cleanBannedPatterns(response);

  return { response, insightReached };
}

// ============================================================
// 认知卡片提炼 (PRD 4.2.4)
// ============================================================

async function extractCognitiveCard(conversationLog, originalContent) {
  const prompt = `以下是用户的一段深度对话。请从中提炼认知卡片。

认知卡片捕捉的是：用户在这次对话中到达的认知位置——想到了哪里、发现了什么。

用户的原始想法：「${originalContent}」

对话内容：
${conversationLog.map(m => `${m.role === 'user' ? '用户' : 'AI'}：${m.content}`).join('\n')}

请输出JSON：
{
  "insight": "用用户自己的语言，一句话概括这次对话中最有价值的发现（15-40字）",
  "anchor": {
    "domain": "从以下选择：${DOMAINS.join('/')}",
    "concept": "概念短语（10-20字）",
    "stance": "态度/判断（如有，否则null）"
  },
  "confidence": 0.0-1.0
}

规则：
- 如果对话没有产生有价值的认知发现，输出 {"skip": true}
- insight 用用户的语言风格，不要用分析性语言
- confidence < 0.5 时输出 {"skip": true}`;

  const result = await callClaude(
    'You are a conversation summarizer for a journaling app. Extract the key insight from a conversation. Output JSON only.',
    prompt,
    { maxTokens: 256, temperature: 0.2 }
  );

  const parsed = parseJSON(result);
  if (parsed.skip === true || (parsed.confidence && parsed.confidence < 0.5)) {
    return null;
  }

  return {
    insight: parsed.insight || '',
    anchor: parsed.anchor || null,
    confidence: parsed.confidence || 0.5,
  };
}

// ============================================================
// 主流程：处理新记录 (PRD 三 完整链路)
// ============================================================

async function processRecord(content, record, db) {
  // Step 0: 敏感内容检测
  if (checkSensitiveKeywords(content)) {
    const confirmed = await confirmSensitive(content);
    if (confirmed) {
      return {
        perception: { density: 'low', emotion: 'intense', intent: 'venting', anchor: null },
        match: null,
        response: { mode: 'safety', response: SAFETY_RESPONSE, skip: false },
      };
    }
  }

  // Step 1: 感知层 + 锚点提取
  const perception = await perceive(content);

  // Step 2: 匹配层（始终运行，确保重复/关联内容能被发现）
  const strategy = getStrategy(perception.density, perception.emotion, perception.intent);
  let matchResult = null;
  if (record.embedding) {
    // Use fresh perception anchor immediately instead of waiting for DB write-back.
    const recordForMatch = {
      ...record,
      anchors: perception?.anchor ? JSON.stringify(perception.anchor) : record.anchors,
    };
    matchResult = await matchHistory(recordForMatch, db);
  }

  // Step 3+4: 生成层 + 质检层
  let response;
  if (strategy === 'hold' && !matchResult) {
    response = { mode: 'hold', response: '收到了', skip: false };
  } else if (strategy === 'hold' && matchResult) {
    response = await generateAndCheck(content, perception, matchResult, db, record.userId || '');
  } else if (strategy === 'skip') {
    response = { mode: 'none', response: null, skip: true };
  } else {
    response = await generateAndCheck(content, perception, matchResult, db, record.userId || '');
  }

  return { perception, match: matchResult, response };
}

// ============================================================
// 认知镜：综合分析用户思维模式 (PRD 7.2)
// ============================================================

async function synthesizeCognitiveMirror(records) {
  if (!records || records.length === 0) return null;

  const recordSummaries = records.map((r, i) => {
    let entry = `[${i + 1}] ${r.createdAt?.slice(0, 10) || '?'}: "${r.content}"`;
    if (r.aiResponseContent) entry += `\n   AI回应: "${r.aiResponseContent}"`;
    if (r.cognitiveCard) {
      try {
        const card = typeof r.cognitiveCard === 'string' ? JSON.parse(r.cognitiveCard) : r.cognitiveCard;
        if (card.insight) entry += `\n   认知结晶: "${card.insight}"`;
      } catch {}
    }
    if (r.conversationLog) {
      try {
        const log = JSON.parse(r.conversationLog);
        const userMsgs = log.filter(m => m.role === 'user').map(m => m.content);
        if (userMsgs.length > 0) entry += `\n   对话中用户说: ${userMsgs.map(m => `"${m}"`).join(', ')}`;
      } catch {}
    }
    return entry;
  }).join('\n\n');

  const prompt = `Below are ALL journal entries from one user of a self-reflection app, ordered from newest to oldest. Analyze their thinking patterns comprehensively.

${recordSummaries}

Based on ALL entries above, produce a JSON analysis with these sections:

{
  "themes": [
    {
      "name": "主题名（简短，如'被完整看见的渴望'）",
      "narrative": "用第二人称'你'写的叙事描述（2-3句话），告诉用户他在这个主题上的思考轨迹。不要列举记录，而是用讲故事的方式说出你从中看到的东西。",
      "recordCount": 相关记录数,
      "timeSpan": "时间范围描述",
      "intensity": "high/medium/low"
    }
  ],
  "evolutions": [
    {
      "topic": "变化的主题",
      "from": "早期的想法/态度",
      "to": "最近的想法/态度",
      "trajectory": "从X → Y → Z 的简短轨迹",
      "insight": "一句话说出这个变化意味着什么"
    }
  ],
  "patterns": [
    {
      "observation": "用'你'开头的一句话观察，描述用户的思维模式或习惯。要具体、有洞察力，不要泛泛而谈。例如：'你在表达困惑的时候，经常同时在找解决方案——你不允许自己只是困惑着'",
      "basis": "基于什么得出的（简短）"
    }
  ],
  "coreQuestion": "如果用一个问题概括这个用户现在最核心的困惑，那是什么？用中文。"
}

RULES:
- ALL text content in Chinese
- themes: extract 2-5 themes based on actual content. If records are few (<5), extract 1-2 themes.
- evolutions: only include if you can genuinely see a shift. Don't fabricate evolution.
- patterns: 1-3 observations about HOW they think, not WHAT they think. Be specific and insightful.
- coreQuestion: the one question underlying most of their writing
- Write in warm, direct language. No academic terms, no metaphors.
- Be honest. If there's not enough data for a section, return an empty array.
- Output ONLY valid JSON, no markdown fences.`;

  const result = await callClaude(
    'You are a cognitive pattern analyst. Analyze journal entries to find thinking patterns. Output JSON only.',
    prompt,
    { maxTokens: 1500, temperature: 0.3 }
  );

  return parseJSON(result);
}

module.exports = {
  getEmbedding,
  processRecord,
  deepConversationReply,
  extractCognitiveCard,
  synthesizeCognitiveMirror,
};


