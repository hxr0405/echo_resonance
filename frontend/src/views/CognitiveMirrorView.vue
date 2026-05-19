<!-- PRD 7.2 - 认知镜：AI 综合分析你的思维模式 -->
<template>
  <div class="mirror-page">
    <header class="mirror-header">
      <router-link to="/" class="back-link">← 返回</router-link>
      <span class="header-title">认知镜</span>
      <button
        v-if="!loading && !isEmpty"
        class="refresh-btn"
        :disabled="refreshing"
        @click="refreshSynthesis"
      >{{ refreshing ? '分析中...' : '刷新' }}</button>
      <span v-else class="header-placeholder"></span>
    </header>

    <main class="mirror-body">
      <!-- 加载中 -->
      <div v-if="loading" class="mirror-loading">
        <div class="loading-pulse"></div>
        <p class="loading-text">AI 正在回看你写下的一切...</p>
      </div>

      <!-- 数据不足 -->
      <div v-else-if="isEmpty" class="empty-state">
        <p class="empty-main">继续写下你的想法</p>
        <p class="empty-sub">AI 正在慢慢认识你，当记录够多时，这里会出现它对你的观察</p>
      </div>

      <!-- 综合分析结果 -->
      <template v-else>
        <!-- 核心问题 -->
        <section v-if="synthesis.coreQuestion" class="mirror-section core-section">
          <p class="core-question">{{ synthesis.coreQuestion }}</p>
          <p class="core-label">你最近一直在想的</p>
        </section>

        <!-- 你反复在想的事 -->
        <section v-if="synthesis.themes?.length" class="mirror-section">
          <h3 class="section-title">你反复在想的事</h3>
          <div
            v-for="(theme, idx) in synthesis.themes"
            :key="'t' + idx"
            class="theme-card"
            :class="'intensity-' + (theme.intensity || 'medium')"
          >
            <div class="theme-header">
              <span class="theme-name">{{ theme.name }}</span>
              <span class="theme-meta">{{ theme.recordCount }}条想法 · {{ theme.timeSpan }}</span>
            </div>
            <p class="theme-narrative">{{ theme.narrative }}</p>
          </div>
        </section>

        <!-- 你的想法在变化 -->
        <section v-if="synthesis.evolutions?.length" class="mirror-section">
          <h3 class="section-title">你的想法在变化</h3>
          <div
            v-for="(evo, idx) in synthesis.evolutions"
            :key="'e' + idx"
            class="evolution-card"
          >
            <p class="evolution-topic">关于「{{ evo.topic }}」</p>
            <p class="evolution-trajectory">{{ evo.trajectory }}</p>
            <p class="evolution-insight">{{ evo.insight }}</p>
          </div>
        </section>

        <!-- AI 的观察 -->
        <section v-if="synthesis.patterns?.length" class="mirror-section">
          <h3 class="section-title">AI 的观察</h3>
          <p class="section-subtitle">它可能说错了</p>
          <div
            v-for="(pat, idx) in synthesis.patterns"
            :key="'p' + idx"
            class="pattern-card"
          >
            <p class="pattern-observation">"{{ pat.observation }}"</p>
            <p class="pattern-basis">{{ pat.basis }}</p>
          </div>
        </section>
      </template>
    </main>
  </div>
</template>

<script setup>
import { ref, onMounted } from 'vue'

const loading = ref(true)
const refreshing = ref(false)
const isEmpty = ref(false)
const synthesis = ref({})

onMounted(() => { loadSynthesis() })

async function loadSynthesis() {
  loading.value = true
  try {
    const res = await fetch('/api/cognitive-mirror/synthesis')
    if (!res.ok) throw new Error('请求失败')
    const data = await res.json()
    if (data.empty) {
      isEmpty.value = true
    } else {
      synthesis.value = data.synthesis || {}
      isEmpty.value = false
    }
  } catch (err) {
    console.error('加载认知镜失败:', err)
    isEmpty.value = true
  } finally {
    loading.value = false
  }
}

async function refreshSynthesis() {
  refreshing.value = true
  try {
    // 清除缓存：用一个特殊的 query param 让后端重新生成
    const res = await fetch('/api/cognitive-mirror/synthesis?refresh=1')
    if (!res.ok) throw new Error('刷新失败')
    const data = await res.json()
    if (!data.empty) {
      synthesis.value = data.synthesis || {}
    }
  } catch (err) {
    console.error('刷新失败:', err)
  } finally {
    refreshing.value = false
  }
}
</script>

<style scoped>
.mirror-page {
  min-height: 100vh;
  background: #fafafa;
}

.mirror-header {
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

.header-placeholder {
  width: 40px;
}

.refresh-btn {
  background: none;
  border: 1px solid #ddd;
  border-radius: 14px;
  padding: 4px 12px;
  font-size: 12px;
  color: #888;
  cursor: pointer;
  transition: all 0.2s;
}

.refresh-btn:hover:not(:disabled) {
  color: #333;
  border-color: #999;
}

.refresh-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.mirror-body {
  padding: 20px 16px 48px;
  max-width: 680px;
  margin: 0 auto;
  line-height: 1.75;
}

/* Loading */
.mirror-loading {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding-top: 120px;
}

.loading-pulse {
  width: 40px;
  height: 40px;
  border-radius: 50%;
  background: #e0e0e0;
  animation: pulse 1.5s ease-in-out infinite;
}

@keyframes pulse {
  0%, 100% { transform: scale(0.8); opacity: 0.4; }
  50% { transform: scale(1); opacity: 0.8; }
}

.loading-text {
  margin-top: 20px;
  font-size: 14px;
  color: #999;
}

/* Empty */
.empty-state {
  text-align: center;
  padding-top: 120px;
}

.empty-main {
  font-size: 16px;
  color: #666;
  margin-bottom: 8px;
}

.empty-sub {
  font-size: 13px;
  color: #bbb;
  line-height: 1.6;
}

/* Sections */
.mirror-section {
  margin-bottom: 32px;
}

.section-title {
  font-size: 15px;
  font-weight: 500;
  color: #333;
  margin-bottom: 14px;
  padding-left: 2px;
}

.section-subtitle {
  font-size: 12px;
  color: #bbb;
  margin-top: -10px;
  margin-bottom: 14px;
  padding-left: 2px;
}

/* Core question */
.core-section {
  text-align: center;
  padding: 28px 20px 24px;
  background: #fff;
  border-radius: 16px;
  box-shadow: 0 1px 4px rgba(0,0,0,0.04);
}

.core-question {
  font-size: 17px;
  color: #333;
  line-height: 1.8;
  font-weight: 400;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  word-break: break-word;
}

.core-label {
  font-size: 12px;
  color: #bbb;
  margin-top: 12px;
}

/* Theme cards */
.theme-card {
  background: #fff;
  border-radius: 12px;
  padding: 16px 18px;
  margin-bottom: 10px;
  box-shadow: 0 1px 3px rgba(0,0,0,0.03);
  border-left: 3px solid #e0e0e0;
}

.theme-card.intensity-high {
  border-left-color: #333;
}

.theme-card.intensity-medium {
  border-left-color: #999;
}

.theme-card.intensity-low {
  border-left-color: #ddd;
}

.theme-header {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  flex-wrap: wrap;
  gap: 4px 10px;
  margin-bottom: 8px;
}

.theme-name {
  font-size: 14px;
  font-weight: 500;
  color: #333;
}

.theme-meta {
  font-size: 11px;
  color: #999;
  white-space: nowrap;
}

.theme-narrative {
  font-size: 13px;
  color: #666;
  line-height: 1.75;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  word-break: break-word;
}

/* Evolution cards */
.evolution-card {
  background: #fff;
  border-radius: 12px;
  padding: 16px 18px;
  margin-bottom: 10px;
  box-shadow: 0 1px 3px rgba(0,0,0,0.03);
}

.evolution-topic {
  font-size: 13px;
  color: #999;
  margin-bottom: 6px;
}

.evolution-trajectory {
  font-size: 14px;
  color: #333;
  line-height: 1.75;
  margin-bottom: 8px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  word-break: break-word;
}

.evolution-insight {
  font-size: 13px;
  color: #777;
  line-height: 1.75;
  padding-top: 8px;
  border-top: 1px solid #f5f5f5;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  word-break: break-word;
}

/* Pattern cards */
.pattern-card {
  background: #fff;
  border-radius: 12px;
  padding: 16px 18px;
  margin-bottom: 10px;
  box-shadow: 0 1px 3px rgba(0,0,0,0.03);
}

.pattern-observation {
  font-size: 14px;
  color: #333;
  line-height: 1.75;
  font-style: italic;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  word-break: break-word;
}

.pattern-basis {
  font-size: 12px;
  color: #999;
  margin-top: 8px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  word-break: break-word;
}
</style>
