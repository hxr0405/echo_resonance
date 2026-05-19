<!-- PRD 七 - 历史记录：时间流 + 回响线索 -->
<template>
  <div class="records-page">
    <header class="records-header">
      <router-link to="/" class="back-link">← 返回</router-link>
      <span class="header-title">我的记录</span>
      <span class="header-placeholder"></span>
    </header>

    <div class="view-tabs">
      <button
        class="view-tab"
        :class="{ active: currentView === 'timeline' }"
        @click="currentView = 'timeline'"
      >时间流</button>
      <button
        class="view-tab"
        :class="{ active: currentView === 'threads' }"
        @click="currentView = 'threads'"
      >回响线索</button>
    </div>

    <!-- 视图1：时间流 -->
    <main class="records-body" v-if="currentView === 'timeline'">
      <div v-if="records.length === 0" class="empty-state">
        还没有记录，去写下你的第一个想法吧
      </div>

      <div v-for="record in records" :key="record.id" class="record-item">
        <p class="record-content">{{ record.content }}</p>
        <div class="record-meta">
          <span class="record-time">{{ formatDate(record.createdAt) }}</span>
          <span v-if="record.matchRelationType" class="relation-tag">{{ relationLabel(record.matchRelationType) }}</span>
        </div>

        <div
          v-if="record.aiResponseContent"
          class="record-ai-summary"
          @click="toggleExpand(record.id)"
        >
          <p class="ai-summary-label">AI · {{ modeLabel(record.aiResponseMode) }}</p>
          <p class="ai-summary-text">{{ record.aiResponseContent }}</p>

          <div v-if="expandedId === record.id && record.conversationLog" class="expanded-conversation">
            <div
              v-for="(msg, idx) in parseConversation(record.conversationLog)"
              :key="idx"
              class="mini-bubble"
              :class="msg.role === 'user' ? 'mini-user' : 'mini-ai'"
            >
              {{ msg.text }}
            </div>
          </div>
        </div>

        <div v-if="record.cognitiveCard" class="cognitive-card-display">
          <p class="cognitive-card-label">💡 认知结晶</p>
          <p class="cognitive-card-text">{{ parseCognitiveCard(record.cognitiveCard) }}</p>
        </div>

        <button
          v-if="record.aiResponseContent"
          class="resume-conversation-btn"
          @click="resumeConversation(record.id)"
        >{{ record.conversationLog ? '继续对话 →' : '说说看 →' }}</button>
      </div>
    </main>

    <!-- 视图2：回响线索 -->
    <main class="records-body" v-if="currentView === 'threads'">
      <div v-if="threads.length === 0" class="empty-state">
        <p class="empty-main">还没有形成线索</p>
        <p class="empty-sub">当你写下的想法之间产生回响时，它们会在这里串联起来</p>
      </div>

      <div v-for="(thread, tIdx) in threads" :key="'thread-' + tIdx" class="thread-group">
        <div class="thread-chain">
          <div
            v-for="(node, nIdx) in thread.nodes"
            :key="node.record.id"
          >
            <!-- 连接线 -->
            <div v-if="nIdx > 0" class="thread-connector">
              <span class="connector-line"></span>
              <span class="connector-label" :class="'rel-' + (node.relationType || 'similar')">
                {{ relationLabel(node.relationType) }}
              </span>
            </div>

            <!-- 记录卡片 -->
            <div class="thread-node">
              <p class="thread-node-content">{{ node.record.content }}</p>
              <span class="thread-node-time">{{ formatDate(node.record.createdAt) }}</span>
            </div>
          </div>
        </div>

        <!-- 线索末尾的认知结晶 -->
        <div v-if="thread.insight" class="thread-insight">
          <span class="thread-insight-icon">💡</span>
          <span class="thread-insight-text">{{ thread.insight }}</span>
        </div>
      </div>
    </main>
  </div>
</template>

<script setup>
import { ref, computed, onMounted } from 'vue'
import { useRouter } from 'vue-router'

const router = useRouter()
const currentView = ref('timeline')
const records = ref([])
const expandedId = ref(null)

onMounted(() => { loadData() })

async function loadData() {
  try {
    const res = await fetch('/api/records')
    if (res.ok) {
      records.value = await res.json()
    }
  } catch (err) {
    console.error('获取数据失败:', err)
  }
}

// 从 matchedRecordId 关系构建线索链
const threads = computed(() => {
  const all = records.value
  if (all.length === 0) return []

  const byId = {}
  all.forEach(r => { byId[r.id] = r })

  // 构建双向邻接表
  const edges = {}
  const relMap = {}
  all.forEach(r => {
    if (!edges[r.id]) edges[r.id] = new Set()
    if (r.matchedRecordId && byId[r.matchedRecordId]) {
      if (!edges[r.matchedRecordId]) edges[r.matchedRecordId] = new Set()
      edges[r.id].add(r.matchedRecordId)
      edges[r.matchedRecordId].add(r.id)
      // 记录关系方向：从 r 指向 matchedRecord
      relMap[r.id + '->' + r.matchedRecordId] = r.matchRelationType
      relMap[r.matchedRecordId + '->' + r.id] = r.matchRelationType
    }
  })

  // Fallback: also connect records under the same linked theme so historical threads remain visible.
  const byTheme = {}
  all.forEach(r => {
    if (!r.linkedThemeId) return
    if (!byTheme[r.linkedThemeId]) byTheme[r.linkedThemeId] = []
    byTheme[r.linkedThemeId].push(r)
  })

  Object.values(byTheme).forEach(group => {
    if (!Array.isArray(group) || group.length < 2) return
    group.sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt))
    for (let i = 1; i < group.length; i++) {
      const prev = group[i - 1]
      const cur = group[i]
      if (!edges[prev.id]) edges[prev.id] = new Set()
      if (!edges[cur.id]) edges[cur.id] = new Set()
      edges[prev.id].add(cur.id)
      edges[cur.id].add(prev.id)
      const key1 = prev.id + '->' + cur.id
      const key2 = cur.id + '->' + prev.id
      if (!relMap[key1]) relMap[key1] = 'similar'
      if (!relMap[key2]) relMap[key2] = 'similar'
    }
  })
  // BFS 找连通分量
  const visited = new Set()
  const components = []

  for (const id of Object.keys(edges)) {
    if (visited.has(id) || !edges[id] || edges[id].size === 0) continue

    const component = []
    const queue = [id]
    while (queue.length > 0) {
      const cur = queue.shift()
      if (visited.has(cur)) continue
      visited.add(cur)
      if (byId[cur]) component.push(byId[cur])
      for (const neighbor of (edges[cur] || [])) {
        if (!visited.has(neighbor)) queue.push(neighbor)
      }
    }

    if (component.length >= 2) {
      components.push(component)
    }
  }

  // 把每个连通分量变成线索
  return components.map(comp => {
    // 按时间排序
    comp.sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt))

    // 构建节点链：每个节点标注它跟前一个节点的关系
    const nodes = comp.map((record, idx) => {
      let relationType = null
      if (idx > 0) {
        const prevId = comp[idx - 1].id
        relationType = relMap[record.id + '->' + prevId]
          || relMap[prevId + '->' + record.id]
          || 'similar'
      }
      return { record, relationType }
    })

    // 找线索中最后的认知结晶
    let insight = null
    for (let i = comp.length - 1; i >= 0; i--) {
      const card = parseCognitiveCard(comp[i].cognitiveCard)
      if (card) { insight = card; break }
    }

    return { nodes, insight }
  }).sort((a, b) => {
    // 最近活跃的线索排前面
    const aTime = new Date(a.nodes[a.nodes.length - 1].record.createdAt)
    const bTime = new Date(b.nodes[b.nodes.length - 1].record.createdAt)
    return bTime - aTime
  })
})

function toggleExpand(id) {
  expandedId.value = expandedId.value === id ? null : id
}

function parseConversation(log) {
  if (!log) return []
  try {
    const parsed = typeof log === 'string' ? JSON.parse(log) : log
    const list = Array.isArray(parsed) ? parsed : []
    const cleaned = []

    for (const item of list) {
      if (!item || typeof item !== 'object') continue
      const role = item.role === 'user' ? 'user' : 'assistant'
      const raw = String(item.content || '')
        .replace(/---\s*USER MESSAGE (BEGIN|END)\s*---/gi, '')
        .replace(/---\s*ASSISTANT MESSAGE (BEGIN|END)\s*---/gi, '')
        .trim()
      if (!raw) continue

      // Compatibility: some providers return multi-bubble segments joined by |||
      const parts = raw.split('|||').map(part => part.trim()).filter(Boolean)
      if (parts.length > 0) {
        for (const part of parts) cleaned.push({ role, text: part })
      } else {
        cleaned.push({ role, text: raw })
      }
    }

    return cleaned
  } catch {
    return []
  }
}
function parseCognitiveCard(card) {
  if (!card) return ''
  try {
    const parsed = typeof card === 'string' ? JSON.parse(card) : card
    return parsed.insight || ''
  } catch { return '' }
}

function formatDate(isoStr) {
  if (!isoStr) return ''
  const d = new Date(isoStr)
  return `${d.getMonth() + 1}月${d.getDate()}日 ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

const modeLabels = {
  naming: '命名', expanding: '扩展', narrowing: '聚焦',
  connecting: '关联', affirming: '确认', holding: '接住',
  speculation: '推测', association: '关联', question: '追问',
  hold: '接住', safety: '安全提示'
}
function modeLabel(mode) { return modeLabels[mode] || mode || '' }

const relationLabels = {
  similar: '≈ 相似',
  contradictory: '↔ 矛盾',
  progressive: '↗ 递进',
  'cross-domain': '⟷ 跨域'
}
function relationLabel(type) { return relationLabels[type] || '' }

function resumeConversation(recordId) {
  router.push(`/conversation/${recordId}`)
}
</script>

<style scoped>
.records-page {
  min-height: 100vh;
  background: #fafafa;
}

.records-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 16px 20px;
  background: #fff;
  border-bottom: 1px solid #f0f0f0;
}

.back-link {
  color: #888;
  text-decoration: none;
  font-size: 14px;
}

.header-title {
  font-size: 16px;
  font-weight: 500;
  color: #333;
}

.header-placeholder { width: 40px; }

.view-tabs {
  display: flex;
  gap: 0;
  padding: 0 20px;
  background: #fff;
  border-bottom: 1px solid #f0f0f0;
}

.view-tab {
  flex: 1;
  padding: 12px 0;
  background: none;
  border: none;
  border-bottom: 2px solid transparent;
  font-size: 14px;
  color: #999;
  cursor: pointer;
  transition: all 0.2s;
}

.view-tab.active {
  color: #333;
  border-bottom-color: #333;
}

.records-body {
  padding: 16px;
  max-width: 600px;
  margin: 0 auto;
}

.empty-state {
  text-align: center;
  padding-top: 80px;
  color: #999;
  font-size: 14px;
}

.empty-main {
  font-size: 15px;
  color: #666;
  margin-bottom: 8px;
}

.empty-sub {
  font-size: 13px;
  color: #bbb;
  line-height: 1.6;
}

/* 时间流 */
.record-item {
  background: #fff;
  border-radius: 12px;
  padding: 16px;
  margin-bottom: 12px;
  box-shadow: 0 1px 3px rgba(0,0,0,0.03);
}

.record-content {
  font-size: 15px;
  line-height: 1.7;
  color: #333;
  margin-bottom: 8px;
}

.record-meta {
  display: flex;
  gap: 8px;
  align-items: center;
  flex-wrap: wrap;
}

.record-time {
  font-size: 12px;
  color: #bbb;
}

.relation-tag {
  font-size: 11px;
  padding: 2px 8px;
  border-radius: 10px;
  background: #f5f5f5;
  color: #888;
}

.record-ai-summary {
  margin-top: 12px;
  padding: 12px;
  background: #fafafa;
  border-radius: 8px;
  cursor: pointer;
}

.ai-summary-label {
  font-size: 11px;
  color: #bbb;
  margin-bottom: 4px;
}

.ai-summary-text {
  font-size: 13px;
  color: #666;
  line-height: 1.6;
}

.expanded-conversation {
  margin-top: 12px;
  padding-top: 10px;
  border-top: 1px solid #f0f0f0;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.mini-bubble {
  padding: 8px 12px;
  border-radius: 12px;
  font-size: 13px;
  line-height: 1.6;
  max-width: 90%;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  word-break: break-word;
}

.mini-user {
  align-self: flex-end;
  background: #2c2c2c;
  color: #fff;
}

.mini-ai {
  align-self: flex-start;
  background: #f0f0f0;
  color: #555;
}

.cognitive-card-display {
  margin-top: 10px;
  padding: 10px 12px;
  background: #fffbe6;
  border-radius: 8px;
}

.cognitive-card-label {
  font-size: 11px;
  color: #c9a020;
  margin-bottom: 4px;
}

.cognitive-card-text {
  font-size: 13px;
  color: #666;
  line-height: 1.6;
}

.resume-conversation-btn {
  display: block;
  margin-top: 10px;
  padding: 6px 14px;
  background: none;
  border: 1px solid #ddd;
  border-radius: 16px;
  font-size: 13px;
  color: #888;
  cursor: pointer;
  transition: all 0.2s;
}

.resume-conversation-btn:hover {
  color: #333;
  border-color: #999;
}

/* 回响线索 */
.thread-group {
  margin-bottom: 28px;
}

.thread-chain {
  position: relative;
}

.thread-node {
  background: #fff;
  border-radius: 12px;
  padding: 14px 16px;
  box-shadow: 0 1px 3px rgba(0,0,0,0.04);
}

.thread-node-content {
  font-size: 14px;
  line-height: 1.7;
  color: #333;
  margin-bottom: 6px;
}

.thread-node-time {
  font-size: 11px;
  color: #ccc;
}

.thread-connector {
  display: flex;
  align-items: center;
  padding: 6px 0 6px 20px;
  gap: 8px;
}

.connector-line {
  width: 1px;
  height: 16px;
  background: #e0e0e0;
}

.connector-label {
  font-size: 11px;
  padding: 1px 8px;
  border-radius: 8px;
  background: #f5f5f5;
  color: #999;
}

.connector-label.rel-progressive {
  background: #f0f7f0;
  color: #6a9a6a;
}

.connector-label.rel-contradictory {
  background: #fdf0f0;
  color: #c06060;
}

.connector-label.rel-similar {
  background: #f0f4f8;
  color: #6a8aaa;
}

.connector-label.rel-cross-domain {
  background: #f8f0fd;
  color: #9a6aaa;
}

.thread-insight {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  margin-top: 8px;
  padding: 12px 14px;
  background: #fffbe6;
  border-radius: 10px;
}

.thread-insight-icon {
  font-size: 14px;
  flex-shrink: 0;
}

.thread-insight-text {
  font-size: 13px;
  color: #8a7a30;
  line-height: 1.6;
}
</style>




