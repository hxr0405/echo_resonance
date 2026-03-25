// PRD 8.6 - 前端入口

import { createApp } from 'vue'
import router from './router.js'
import App from './App.vue'
import './styles/main.css'

// 多用户隔离：每个浏览器自动生成匿名 ID
function getUserId() {
  let id = localStorage.getItem('echo_user_id')
  if (!id) {
    id = crypto.randomUUID()
    localStorage.setItem('echo_user_id', id)
  }
  return id
}

// 封装 fetch，自动带上 userId
const originalFetch = window.fetch
window.fetch = function (url, options = {}) {
  if (typeof url === 'string' && url.startsWith('/api')) {
    options.headers = {
      ...options.headers,
      'X-User-Id': getUserId()
    }
  }
  return originalFetch.call(this, url, options)
}

createApp(App).use(router).mount('#app')
