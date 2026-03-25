<!-- PRD 4.2 主页：写入 + 第一层（AI回应卡片） + 第二层（深度对话） -->
<template>
  <div class="capture-page">
    <!-- PRD 4.2.1 顶部栏 -->
    <header class="capture-header">
      <span class="header-left-btn" @click="goToCognitiveMirror">认知镜</span>
      <span class="logo">回响</span>
      <router-link to="/records" class="nav-link">我的记录</router-link>
    </header>

    <!-- 主内容区：根据状态切换 -->
    <main class="capture-body" v-if="!inConversation">
      <textarea
        ref="textareaRef"
        class="capture-textarea"
        v-model="inputText"
        placeholder="刚想明白一件事？记下来"
        @focus="onInputFocus"
      ></textarea>
    </main>

    <!-- PRD 4.2.4 深度对话区域 -->
    <main class="conversation-body" v-if="inConversation" ref="conversationRef">
      <div class="conversation-header">
        <button class="conversation-end-btn" @click="endConversation">结束对话</button>
      </div>

      <!-- 原始记录 -->
      <div class="conversation-origin">
        <p class="origin-label">你写下的</p>
        <p class="origin-content">{{ currentContent }}</p>
      </div>

      <!-- 对话气泡 -->
      <div
        v-for="(msg, idx) in conversationMessages"
        :key="idx"
        class="chat-bubble"
        :class="msg.role === 'user' ? 'bubble-user' : 'bubble-ai'"
      >
        {{ msg.content }}
      </div>

      <!-- AI思考中 -->
      <div v-if="aiThinking" class="chat-bubble bubble-ai bubble-thinking">
        <span class="thinking-dots">···</span>
      </div>

      <!-- INSIGHT_REACHED 光点信号 -->
      <div v-if="insightSignalVisible" class="insight-signal-area">
        <button
          class="insight-signal-btn"
          @mousedown.prevent="startInsightHold"
          @mouseup.prevent="endInsightHold"
          @mouseleave="endInsightHold"
          @touchstart.prevent="startInsightHold"
          @touchend.prevent="endInsightHold"
          @touchcancel="endInsightHold"
        >
          <div class="insight-orb"></div>
          <div class="insight-ring">
            <svg viewBox="0 0 48 48">
              <circle cx="24" cy="24" r="22" ref="insightRingRef"></circle>
            </svg>
          </div>
        </button>
        <span class="insight-signal-label">长按</span>
      </div>
    </main>

    <!-- 回响卡场景（全屏覆盖） -->
    <div class="echo-card-scene" :class="{ entering: echoCardVisible, exiting: echoCardExiting }" v-if="echoCardVisible || echoCardExiting">
      <div class="echo-card-bg"></div>
      <div class="echo-bokeh echo-bk1"></div>
      <div class="echo-bokeh echo-bk2"></div>
      <div class="echo-bokeh echo-bk3"></div>
      <div class="echo-particles" ref="echoParticlesRef"></div>
      <div class="echo-card-content" @click="dismissEchoCard">
        <div class="echo-milestone">{{ echoMilestone }}</div>
        <div class="echo-divider"></div>
        <div class="echo-insight">{{ echoInsight }}</div>
        <div class="echo-message">{{ echoMessage }}</div>
        <div class="echo-exit-hint">轻触任意位置</div>
      </div>
    </div>

    <!-- PRD 4.2.2 底部栏：写入模式 -->
    <footer class="capture-footer" v-if="!feedbackVisible && !cardVisible && !inConversation">
      <button
        class="submit-btn"
        :disabled="isEmptyInput || submitting"
        @click="handleSubmit"
      >留住它</button>
    </footer>

    <!-- PRD 4.2.2 状态3：「留住了 ✓」反馈 -->
    <div class="feedback-bar" v-if="feedbackVisible && !cardVisible && !inConversation">
      <span class="feedback-text" :class="feedbackClass">{{ feedbackText }}</span>
    </div>

    <!-- PRD 4.2.3 AI回应卡片（第一层交互） -->
    <div class="card-overlay" v-if="cardVisible" @click.self="dismissCard">
      <div class="ai-response-card" :class="cardAnimClass">
        <!-- 安全提示卡片 -->
        <template v-if="aiResponseMode === 'safety'">
          <div class="card-content">
            <p class="card-ai-response safety-text">{{ aiResponseText }}</p>
          </div>
          <div class="card-actions single">
            <button class="card-btn dismiss-only" @click="dismissCard">我知道了</button>
          </div>
        </template>

        <!-- 接住模式 -->
        <template v-else-if="aiResponseMode === 'hold'">
          <div class="card-content">
            <p class="card-ai-response hold-text">{{ aiResponseText }}</p>
          </div>
        </template>

        <!-- 推测/关联/追问 -->
        <template v-else>
          <div class="card-content">
            <p class="card-ai-response">{{ aiResponseText }}</p>
            <p v-if="matchInfo" class="card-match-hint">
              {{ matchInfo.timeSpanText }}你写过：「{{ matchInfo.matchedRecord.content }}」
            </p>
          </div>

          <!-- 否定后的澄清输入框 -->
          <div v-if="showDenialInput" class="denial-input-area">
            <input
              ref="denialInputRef"
              class="denial-input"
              v-model="denialNote"
              placeholder="那是什么感觉？（选填）"
              @keyup.enter="submitDenial"
            />
            <button class="denial-submit-btn" @click="submitDenial">确定</button>
          </div>

          <!-- 确认后显示 -->
          <div v-if="feedbackDone" class="card-feedback-done">
            <span class="done-text" :class="feedbackDoneAnim">{{ feedbackDoneText }}</span>
          </div>

          <!-- PRD 4.2.3 三个按钮 -->
          <div v-if="!showDenialInput && !feedbackDone" class="card-actions">
            <button class="card-btn confirm" @click="handleConfirm">确实</button>
            <button class="card-btn deny" @click="handleDeny">不是这样</button>
            <button class="card-btn expand" @click="handleExpand">说说看 →</button>
          </div>
        </template>
      </div>
    </div>

    <!-- 深度对话输入栏 -->
    <footer class="conversation-footer" v-if="inConversation">
      <div class="conversation-input-wrap">
        <input
          ref="convInputRef"
          class="conversation-input"
          v-model="convInputText"
          placeholder="说说你的想法..."
          @keyup.enter="sendConversationMessage"
          :disabled="aiThinking"
        />
        <button
          class="conversation-send-btn"
          :disabled="!convInputText.trim() || aiThinking"
          @click="sendConversationMessage"
        >发送</button>
      </div>
    </footer>
  </div>
</template>

<script setup>
// PRD 4.2 完整交互流程
import { ref, computed, nextTick, onMounted } from 'vue'
import { useRouter, useRoute } from 'vue-router'

const router = useRouter()
const route = useRoute()
const textareaRef = ref(null)
const conversationRef = ref(null)
const convInputRef = ref(null)
const denialInputRef = ref(null)

// 写入状态
const inputText = ref('')
const submitting = ref(false)
const feedbackVisible = ref(false)
const feedbackText = ref('')
const feedbackClass = ref('')

// AI回应卡片状态
const cardVisible = ref(false)
const cardAnimClass = ref('')
const aiResponseMode = ref('')
const aiResponseText = ref('')
const matchInfo = ref(null)
const currentRecordId = ref('')
const currentContent = ref('')

// 否定交互
const showDenialInput = ref(false)
const denialNote = ref('')

// 确认/否定后反馈
const feedbackDone = ref(false)
const feedbackDoneText = ref('')
const feedbackDoneAnim = ref('')

// 深度对话状态
const inConversation = ref(false)
const conversationMessages = ref([])
const convInputText = ref('')
const aiThinking = ref(false)

// INSIGHT_REACHED 回响卡状态
const insightSignalVisible = ref(false)
const insightRingRef = ref(null)
const echoCardVisible = ref(false)
const echoCardExiting = ref(false)
const echoMilestone = ref('')
const echoInsight = ref('')
const echoMessage = ref('')
const echoParticlesRef = ref(null)
let insightHoldTimer = null
let insightHoldStart = 0
const INSIGHT_HOLD_MS = 1400
const INSIGHT_RING_CIRC = 2 * Math.PI * 22

const echoMessages = [
  '你已经在路上了',
  '有些答案会自己找到你',
  '不用急',
  '最难的部分已经过去了',
  '你比自己以为的走得更远',
  '允许自己还不知道',
]

let feedbackTimer = null

const isEmptyInput = computed(() => inputText.value.trim().length === 0)

// 从路由参数恢复深度对话
onMounted(async () => {
  const resumeId = route.params.id
  if (!resumeId) return

  try {
    const res = await fetch(`/api/records/${resumeId}`)
    if (!res.ok) return
    const record = await res.json()

    currentRecordId.value = record.id
    currentContent.value = record.content

    const log = record.conversationLog ? JSON.parse(record.conversationLog) : []
    if (log.length > 0) {
      conversationMessages.value = log
    } else if (record.aiResponseContent) {
      conversationMessages.value = [{ role: 'assistant', content: record.aiResponseContent }]
    }

    inConversation.value = true
    await nextTick()
    scrollConversation()
    convInputRef.value?.focus()
  } catch (err) {
    console.error('恢复对话失败:', err)
  }
})

// ============================================================
// PRD 4.2.2 - 提交流程
// ============================================================
async function handleSubmit() {
  if (isEmptyInput.value || submitting.value) return

  const content = inputText.value.trim()
  inputText.value = ''
  submitting.value = true
  textareaRef.value?.blur()

  showFeedback('留住了 ✓', 'feedback-enter')

  try {
    const res = await fetch('/api/records', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content }),
    })
    if (!res.ok) throw new Error('提交失败')

    const data = await res.json()
    currentRecordId.value = data.id
    currentContent.value = data.content

    if (data.aiResponse && data.aiResponse.response) {
      // PRD 4.2.2 状态4a：AI有回应
      setTimeout(() => {
        feedbackVisible.value = false
        aiResponseMode.value = data.aiResponse.mode
        aiResponseText.value = data.aiResponse.response
        matchInfo.value = data.match

        if (data.aiResponse.mode === 'hold') {
          showHoldResponse(data.aiResponse.response)
        } else {
          showAICard()
        }
      }, 800)
    } else {
      // PRD 4.2.2 状态4c：AI无回应
      feedbackTimer = setTimeout(() => {
        feedbackClass.value = 'feedback-exit'
        setTimeout(() => { feedbackVisible.value = false }, 600)
      }, 2000)
    }
  } catch (err) {
    showFeedback('保存失败，请重试', 'feedback-enter')
    feedbackTimer = setTimeout(() => { feedbackVisible.value = false }, 2000)
  } finally {
    submitting.value = false
  }
}

function showFeedback(text, cssClass) {
  if (feedbackTimer) { clearTimeout(feedbackTimer); feedbackTimer = null }
  feedbackVisible.value = true
  feedbackText.value = text
  feedbackClass.value = cssClass
}

// PRD 4.2.2 状态4b：安静接住
function showHoldResponse(text) {
  feedbackVisible.value = true
  feedbackText.value = text
  feedbackClass.value = 'feedback-enter hold-response'
  feedbackTimer = setTimeout(() => {
    feedbackClass.value = 'feedback-exit'
    setTimeout(() => { feedbackVisible.value = false }, 600)
  }, 3000)
}

function showAICard() {
  cardVisible.value = true
  cardAnimClass.value = 'card-enter'
  showDenialInput.value = false
  feedbackDone.value = false
  denialNote.value = ''
}

function onInputFocus() {
  if (feedbackVisible.value) {
    if (feedbackTimer) clearTimeout(feedbackTimer)
    feedbackVisible.value = false
  }
  if (cardVisible.value) dismissCard()
}

// ============================================================
// PRD 4.2.3 - 三个按钮交互
// ============================================================

// 「确实」
async function handleConfirm() {
  feedbackDone.value = true
  feedbackDoneText.value = '记住了 ✓'
  feedbackDoneAnim.value = 'done-enter'

  await submitFeedback('confirmed')

  setTimeout(() => {
    cardAnimClass.value = 'card-exit'
    setTimeout(() => { resetCard() }, 800)
  }, 1500)
}

// 「不是这样」
async function handleDeny() {
  showDenialInput.value = true
  await nextTick()
  denialInputRef.value?.focus()
}

async function submitDenial() {
  await submitFeedback('denied', denialNote.value.trim() || null)

  feedbackDone.value = true
  feedbackDoneText.value = '知道了'
  feedbackDoneAnim.value = 'done-enter'
  showDenialInput.value = false

  setTimeout(() => {
    cardAnimClass.value = 'card-exit'
    setTimeout(() => { resetCard() }, 800)
  }, 1500)
}

// 「说说看 →」
async function handleExpand() {
  await submitFeedback('expanded')

  cardVisible.value = false
  inConversation.value = true
  conversationMessages.value = [
    { role: 'assistant', content: aiResponseText.value },
  ]

  await nextTick()
  convInputRef.value?.focus()
  trackEvent('deep_conversation_started', { recordId: currentRecordId.value })
}

async function submitFeedback(action, note) {
  try {
    await fetch(`/api/records/${currentRecordId.value}/feedback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, note }),
    })
  } catch (err) {
    console.error('反馈提交失败:', err)
  }

  trackEvent('ai_response_action', {
    recordId: currentRecordId.value,
    action,
    note,
  })
}

function dismissCard() {
  trackEvent('ai_response_action', {
    recordId: currentRecordId.value,
    action: 'dismissed',
  })
  cardAnimClass.value = 'card-exit'
  setTimeout(() => { resetCard() }, 300)
}

function resetCard() {
  cardVisible.value = false
  aiResponseMode.value = ''
  aiResponseText.value = ''
  matchInfo.value = null
  showDenialInput.value = false
  feedbackDone.value = false
  denialNote.value = ''
}

// ============================================================
// PRD 4.2.4 - 深度对话
// ============================================================

async function sendConversationMessage() {
  const msg = convInputText.value.trim()
  if (!msg || aiThinking.value) return

  conversationMessages.value.push({ role: 'user', content: msg })
  convInputText.value = ''
  aiThinking.value = true

  await nextTick()
  scrollConversation()

  try {
    const res = await fetch(`/api/records/${currentRecordId.value}/conversation`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: msg }),
    })

    if (!res.ok) throw new Error('对话失败')

    const data = await res.json()
    conversationMessages.value.push({ role: 'assistant', content: data.response })

    if (data.insightReached && !insightSignalVisible.value) {
      insightSignalVisible.value = true
    }

    await nextTick()
    scrollConversation()
  } catch (err) {
    conversationMessages.value.push({
      role: 'assistant',
      content: '抱歉，刚才没接住。你可以再说一次。',
    })
  } finally {
    aiThinking.value = false
  }
}

// ============================================================
// INSIGHT_REACHED → 长按光点 → 回响卡
// ============================================================

function startInsightHold() {
  insightHoldStart = Date.now()

  if (insightRingRef.value) {
    insightRingRef.value.style.transition = `stroke-dashoffset ${INSIGHT_HOLD_MS}ms linear`
    insightRingRef.value.style.strokeDashoffset = '0'
  }

  insightHoldTimer = setTimeout(async () => {
    insightSignalVisible.value = false
    await triggerEchoCard()
  }, INSIGHT_HOLD_MS)
}

function endInsightHold() {
  if (insightHoldTimer) {
    clearTimeout(insightHoldTimer)
    insightHoldTimer = null
  }

  if (insightRingRef.value) {
    insightRingRef.value.style.transition = 'stroke-dashoffset 300ms ease-out'
    insightRingRef.value.style.strokeDashoffset = `${INSIGHT_RING_CIRC}`
  }
}

async function triggerEchoCard() {
  try {
    const res = await fetch(`/api/records/${currentRecordId.value}/conversation/end`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
    })
    const data = await res.json()

    const milestone = data.insightCount || 1
    echoMilestone.value = `第 ${milestone} 次抵达`

    if (data.cognitiveCard && data.cognitiveCard.insight) {
      echoInsight.value = data.cognitiveCard.insight
    } else {
      const lastAi = [...conversationMessages.value].reverse().find(m => m.role === 'assistant')
      echoInsight.value = lastAi?.content?.slice(0, 80) || '你在这里停下，看见了什么'
    }

    echoMessage.value = echoMessages[Math.floor(Math.random() * echoMessages.length)]
  } catch (err) {
    console.error('回响卡获取失败:', err)
    echoMilestone.value = '抵达'
    echoInsight.value = '你在这里停下，看见了什么'
    echoMessage.value = echoMessages[0]
  }

  echoCardVisible.value = true
  echoCardExiting.value = false

  await nextTick()
  spawnParticles()
}

function spawnParticles() {
  const container = echoParticlesRef.value
  if (!container) return
  container.innerHTML = ''
  for (let i = 0; i < 30; i++) {
    const dot = document.createElement('div')
    dot.className = 'echo-particle-dot'
    dot.style.left = `${Math.random() * 100}%`
    dot.style.top = `${Math.random() * 100}%`
    dot.style.animationDelay = `${Math.random() * 4}s`
    dot.style.animationDuration = `${3 + Math.random() * 4}s`
    dot.style.width = dot.style.height = `${1 + Math.random() * 2.5}px`
    container.appendChild(dot)
  }
}

function dismissEchoCard() {
  echoCardExiting.value = true
  setTimeout(() => {
    echoCardVisible.value = false
    echoCardExiting.value = false
    inConversation.value = false
    conversationMessages.value = []
    resetCard()

    if (route.params.id) {
      router.push('/records')
    }
  }, 800)
}

async function endConversation() {
  try {
    const res = await fetch(`/api/records/${currentRecordId.value}/conversation/end`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
    })
    const data = await res.json()

    if (data.cognitiveCard) {
      conversationMessages.value.push({
        role: 'assistant',
        content: `💡 ${data.cognitiveCard.insight}`,
      })
      await nextTick()
      scrollConversation()

      await new Promise(resolve => setTimeout(resolve, 2000))
    }
  } catch (err) {
    console.error('结束对话失败:', err)
  }

  inConversation.value = false
  conversationMessages.value = []
  resetCard()

  // 如果是从记录页进入的恢复对话，结束后回到记录页
  if (route.params.id) {
    router.push('/records')
  }
}

function scrollConversation() {
  if (conversationRef.value) {
    conversationRef.value.scrollTop = conversationRef.value.scrollHeight
  }
}

// ============================================================
// 导航与埋点
// ============================================================

function goToCognitiveMirror() {
  router.push('/cognitive-mirror')
}

async function trackEvent(eventName, payload) {
  try {
    await fetch('/api/events', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ eventName, payload }),
    })
  } catch { /* 埋点不影响功能 */ }
}
</script>
