// PRD 4.1 - 路由配置
// 主页（写入页）+ 我的记录 + AI眼中的你（认知镜）

import { createRouter, createWebHistory } from 'vue-router'
import CaptureView from './views/CaptureView.vue'
import RecordsView from './views/RecordsView.vue'
import CognitiveMirrorView from './views/CognitiveMirrorView.vue'

const routes = [
  { path: '/', component: CaptureView },
  { path: '/conversation/:id', component: CaptureView, props: true },
  { path: '/records', component: RecordsView },
  { path: '/cognitive-mirror', component: CognitiveMirrorView },
]

const router = createRouter({
  history: createWebHistory(),
  routes,
})

export default router
