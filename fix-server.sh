#!/bin/bash
cd /opt/echo-app/backend
pm2 stop echo-app 2>/dev/null

# 写入 package.json
cat > package.json << 'ENDFILE'
{
  "name": "echo-backend",
  "version": "1.0.0",
  "main": "server.js",
  "scripts": { "start": "node server.js" },
  "dependencies": {
    "express": "^4.21.0",
    "sql.js": "^1.12.0",
    "cors": "^2.8.5",
    "dotenv": "^16.4.0"
  }
}
ENDFILE

# 写入 db.js
cat > db.js << 'ENDFILE'
const initSqlJs = require('sql.js');
const fs = require('fs');
const path = require('path');
const DB_PATH = path.join(__dirname, 'echo.db');

class Statement {
  constructor(sqlDb, sql, saveFn) { this._db = sqlDb; this._sql = sql; this._save = saveFn; }
  run(...params) { this._db.run(this._sql, params); this._save(); }
  get(...params) {
    const stmt = this._db.prepare(this._sql);
    if (params.length) stmt.bind(params);
    let result;
    if (stmt.step()) { const cols = stmt.getColumnNames(); const vals = stmt.get(); result = {}; cols.forEach((c, i) => result[c] = vals[i]); }
    stmt.free(); return result;
  }
  all(...params) {
    const stmt = this._db.prepare(this._sql);
    if (params.length) stmt.bind(params);
    const results = [];
    while (stmt.step()) { const cols = stmt.getColumnNames(); const vals = stmt.get(); const row = {}; cols.forEach((c, i) => row[c] = vals[i]); results.push(row); }
    stmt.free(); return results;
  }
}

class DBWrapper {
  constructor(sqlDb) { this._db = sqlDb; }
  prepare(sql) { return new Statement(this._db, sql, () => this._save()); }
  exec(sql) { this._db.exec(sql); this._save(); }
  pragma() {}
  _save() { fs.writeFileSync(DB_PATH, Buffer.from(this._db.export())); }
}

async function createDB() {
  const SQL = await initSqlJs();
  let sqlDb;
  if (fs.existsSync(DB_PATH)) { sqlDb = new SQL.Database(fs.readFileSync(DB_PATH)); }
  else { sqlDb = new SQL.Database(); }
  const db = new DBWrapper(sqlDb);
  db.exec("CREATE TABLE IF NOT EXISTS records (id TEXT PRIMARY KEY, userId TEXT NOT NULL DEFAULT '', content TEXT NOT NULL, embedding TEXT, anchors TEXT, density TEXT, createdAt TEXT NOT NULL, linkedThemeId TEXT)");
  db.exec("CREATE TABLE IF NOT EXISTS themes (id TEXT PRIMARY KEY, userId TEXT NOT NULL DEFAULT '', name TEXT NOT NULL, createdAt TEXT NOT NULL)");
  db.exec("CREATE TABLE IF NOT EXISTS awaken_log (recordId TEXT PRIMARY KEY, lastAwakenAt TEXT NOT NULL)");
  db.exec("CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY AUTOINCREMENT, eventName TEXT NOT NULL, payload TEXT, createdAt TEXT NOT NULL)");
  return db;
}

module.exports = { createDB };
ENDFILE

# 写入 ai.js
cat > ai.js << 'ENDFILE'
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '.env') });
const ZHIPU_API_KEY = process.env.ZHIPU_API_KEY;
const DASHSCOPE_API_KEY = process.env.DASHSCOPE_API_KEY;
const API_TIMEOUT = 15000;

function fetchWithTimeout(url, options) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), API_TIMEOUT);
  return fetch(url, { ...options, signal: controller.signal }).finally(() => clearTimeout(timer));
}

async function getEmbedding(text) {
  console.log('[AI] Embedding...');
  const res = await fetchWithTimeout('https://dashscope.aliyuncs.com/compatible-mode/v1/embeddings', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + DASHSCOPE_API_KEY },
    body: JSON.stringify({ model: 'text-embedding-v3', input: text, dimensions: 512 })
  });
  if (!res.ok) { const err = await res.text(); throw new Error('Embedding fail: ' + res.status + ' ' + err); }
  const data = await res.json();
  console.log('[AI] Embedding done:', data.data[0].embedding.length);
  return data.data[0].embedding;
}

async function extractAnchors(content) {
  console.log('[AI] LLM...');
  const prompt = '你是回响产品的认知锚点提取助手。\n用户写了一条想法，请完成以下任务：\n1. 提取1-3个核心认知主题词（如果有的话）\n2. 判断这条内容的认知密度：高/中/低\n   - 高：包含明确的判断、结论、洞察、原则\n   - 中：叙事中隐含了某种认知或发现\n   - 低：纯情绪、纯流水账、无具体认知内容\n3. 仅输出JSON，不解读、不评价\n\n用户输入："' + content + '"\n输出格式：{"anchors": ["主题词1", "主题词2"], "density": "high/medium/low"}';
  const res = await fetchWithTimeout('https://open.bigmodel.cn/api/paas/v4/chat/completions', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + ZHIPU_API_KEY },
    body: JSON.stringify({ model: 'glm-4-flash', messages: [{ role: 'user', content: prompt }], temperature: 0.1 })
  });
  if (!res.ok) { const err = await res.text(); throw new Error('LLM fail: ' + res.status + ' ' + err); }
  const data = await res.json();
  const raw = data.choices[0].message.content;
  console.log('[AI] LLM:', raw);
  const jsonMatch = raw.match(/\{[\s\S]*\}/);
  if (!jsonMatch) throw new Error('LLM format error: ' + raw);
  const result = JSON.parse(jsonMatch[0]);
  return { anchors: Array.isArray(result.anchors) ? result.anchors : [], density: ['high','medium','low'].includes(result.density) ? result.density : 'low' };
}

module.exports = { getEmbedding, extractAnchors };
ENDFILE

# 写入 match.js
cat > match.js << 'ENDFILE'
const SIMILARITY_THRESHOLD = 0.75;
function cosineSimilarity(a, b) { if (!a||!b||a.length!==b.length) return 0; let d=0,na=0,nb=0; for(let i=0;i<a.length;i++){d+=a[i]*b[i];na+=a[i]*a[i];nb+=b[i]*b[i];} const dn=Math.sqrt(na)*Math.sqrt(nb); return dn===0?0:d/dn; }
function hasAnchorOverlap(a, b) { if(!a||!b||!a.length||!b.length) return false; return a.some(x=>b.includes(x)); }
function getTimeSpanText(p) { const d=Math.floor((Date.now()-new Date(p).getTime())/(1000*60*60*24)); if(d<1)return'今天';if(d<7)return d+'天前';if(d<30)return Math.floor(d/7)+'周前';if(d<365)return Math.floor(d/30)+'个月前';return Math.floor(d/365)+'年前'; }

function createMatcher(db) {
  function determineCardType(nid, mrs) {
    for(const mr of mrs){if(mr.linkedThemeId){const t=db.prepare('SELECT * FROM themes WHERE id=?').get(mr.linkedThemeId);if(!t)continue;const tr=db.prepare('SELECT id,content,createdAt FROM records WHERE linkedThemeId=? AND id!=? ORDER BY createdAt ASC').all(mr.linkedThemeId,nid);if(tr.length>=2)return{cardType:2,theme:t,themeRecords:tr};}}
    const om=mrs.reduce((o,r)=>new Date(r.createdAt)<new Date(o.createdAt)?r:o,mrs[0]);if(Math.floor((Date.now()-new Date(om.createdAt).getTime())/(864e5))>180)return{cardType:3,theme:null,themeRecords:[]};
    const nr=db.prepare('SELECT anchors FROM records WHERE id=?').get(nid);
    if(nr&&nr.anchors){const na=JSON.parse(nr.anchors);const sa=new Date(Date.now()-7*864e5).toISOString();const rr=db.prepare('SELECT id,content,createdAt,anchors FROM records WHERE createdAt>? AND density!=? AND anchors IS NOT NULL AND id!=? ORDER BY createdAt DESC').all(sa,'low',nid);const rl=rr.filter(r=>hasAnchorOverlap(na,JSON.parse(r.anchors)));if(rl.length>=3){const s=new Set();return{cardType:4,theme:null,themeRecords:rl.filter(r=>{if(s.has(r.content))return false;s.add(r.content);return true;}).slice(0,5)};}}
    return{cardType:1,theme:null,themeRecords:[]};
  }
  function findMatches(rec) {
    const ne=JSON.parse(rec.embedding),na=JSON.parse(rec.anchors);
    const sa=new Date(Date.now()-7*864e5).toISOString();
    const h=db.prepare("SELECT r.id,r.content,r.embedding,r.anchors,r.density,r.createdAt,r.linkedThemeId FROM records r LEFT JOIN awaken_log a ON r.id=a.recordId WHERE r.id!=? AND r.userId=? AND r.density!='low' AND r.embedding IS NOT NULL AND r.anchors IS NOT NULL AND(a.lastAwakenAt IS NULL OR a.lastAwakenAt<?) ORDER BY r.createdAt DESC").all(rec.id,rec.userId||'',sa);
    if(!h.length)return null;
    const sh=h.map(r=>({...r,similarity:cosineSimilarity(ne,JSON.parse(r.embedding))})).filter(r=>r.similarity>=SIMILARITY_THRESHOLD).sort((a,b)=>b.similarity-a.similarity).slice(0,3);
    const dh=sh.filter(r=>hasAnchorOverlap(na,JSON.parse(r.anchors)));
    if(!dh.length)return null;
    const s=new Set();const mrs=dh.filter(r=>{if(s.has(r.content))return false;s.add(r.content);return true;}).slice(0,2).map(m=>({id:m.id,content:m.content,createdAt:m.createdAt,linkedThemeId:m.linkedThemeId,timeSpanText:getTimeSpanText(m.createdAt)}));
    if(!mrs.length)return null;
    const{cardType,theme,themeRecords}=determineCardType(rec.id,mrs);
    return{cardType,matchedRecords:mrs,theme,themeRecords:themeRecords.map(r=>({...r,timeSpanText:getTimeSpanText(r.createdAt)})),timeSpanText:mrs[0].timeSpanText};
  }
  return{findMatches};
}
module.exports=createMatcher;
ENDFILE

# 写入 server.js
cat > server.js << 'ENDFILE'
const path=require('path');
require('dotenv').config({path:path.join(__dirname,'.env')});
const express=require('express'),cors=require('cors'),crypto=require('crypto');
const{createDB}=require('./db'),{getEmbedding,extractAnchors}=require('./ai'),createMatcher=require('./match');

async function main(){
  const db=await createDB();
  const{findMatches}=createMatcher(db);
  const app=express(),PORT=process.env.PORT||3001;
  app.use(cors());app.use(express.json());
  const distPath=path.join(__dirname,'..','frontend','dist');
  app.use(express.static(distPath));
  function uid(req){return req.headers['x-user-id']||'';}

  app.post('/api/records',async(req,res)=>{
    const{content}=req.body;const userId=uid(req);
    if(!content||!content.trim())return res.status(400).json({error:'empty'});
    const id=crypto.randomUUID(),trimmed=content.trim(),createdAt=new Date().toISOString();
    db.prepare('INSERT INTO records(id,userId,content,createdAt)VALUES(?,?,?,?)').run(id,userId,trimmed,createdAt);
    db.prepare('INSERT INTO events(eventName,payload,createdAt)VALUES(?,?,?)').run('record_submitted',JSON.stringify({recordId:id,contentLength:trimmed.length}),createdAt);
    let awakening=null;
    try{
      const[embedding,anchorResult]=await Promise.all([getEmbedding(trimmed),extractAnchors(trimmed)]);
      db.prepare('UPDATE records SET embedding=?,anchors=?,density=? WHERE id=?').run(JSON.stringify(embedding),JSON.stringify(anchorResult.anchors),anchorResult.density,id);
      if(anchorResult.density!=='low'){
        const record=db.prepare('SELECT * FROM records WHERE id=?').get(id);
        awakening=findMatches(record);
        if(awakening&&awakening.matchedRecords){const now=new Date().toISOString();for(const mr of awakening.matchedRecords){const ex=db.prepare('SELECT recordId FROM awaken_log WHERE recordId=?').get(mr.id);if(ex)db.prepare('UPDATE awaken_log SET lastAwakenAt=? WHERE recordId=?').run(now,mr.id);else db.prepare('INSERT INTO awaken_log(recordId,lastAwakenAt)VALUES(?,?)').run(mr.id,now);}}
      }
    }catch(err){console.error('AI error:',err.message);}
    res.json({id,content:trimmed,createdAt,awakening});
  });

  app.get('/api/records',(req,res)=>{res.json(db.prepare('SELECT id,content,createdAt,linkedThemeId FROM records WHERE userId=? ORDER BY createdAt DESC').all(uid(req)));});

  app.post('/api/records/:id/link',(req,res)=>{
    const{id}=req.params,{matchedIds,action}=req.body,userId=uid(req);
    if(action==='confirm'){
      const rec=db.prepare('SELECT * FROM records WHERE id=?').get(id);
      const mrs=matchedIds.map(m=>db.prepare('SELECT * FROM records WHERE id=?').get(m)).filter(Boolean);
      let tid=null;for(const mr of mrs){if(mr.linkedThemeId){tid=mr.linkedThemeId;break;}}
      if(!tid){const anc=rec.anchors?JSON.parse(rec.anchors):[];tid=crypto.randomUUID();db.prepare('INSERT INTO themes(id,userId,name,createdAt)VALUES(?,?,?,?)').run(tid,userId,anc[0]||'未命名主题',new Date().toISOString());}
      db.prepare('UPDATE records SET linkedThemeId=? WHERE id=?').run(tid,id);for(const m of matchedIds)db.prepare('UPDATE records SET linkedThemeId=? WHERE id=?').run(tid,m);
      res.json({themeId:tid});
    }else res.json({ok:true});
  });

  app.post('/api/records/:id/unbind',(req,res)=>{db.prepare('UPDATE records SET linkedThemeId=NULL WHERE id=?').run(req.params.id);res.json({ok:true});});
  app.post('/api/events',(req,res)=>{db.prepare('INSERT INTO events(eventName,payload,createdAt)VALUES(?,?,?)').run(req.body.eventName,JSON.stringify(req.body.payload),new Date().toISOString());res.json({ok:true});});
  app.get('/api/themes',(req,res)=>{const ts=db.prepare('SELECT * FROM themes WHERE userId=? ORDER BY createdAt DESC').all(uid(req));res.json(ts.map(t=>({...t,records:db.prepare('SELECT id,content,createdAt FROM records WHERE linkedThemeId=? ORDER BY createdAt ASC').all(t.id)})));});
  app.patch('/api/themes/:id',(req,res)=>{const{name}=req.body;if(!name||!name.trim())return res.status(400).json({error:'empty'});db.prepare('UPDATE themes SET name=? WHERE id=?').run(name.trim(),req.params.id);res.json({ok:true});});
  app.delete('/api/themes/:id',(req,res)=>{db.prepare('UPDATE records SET linkedThemeId=NULL WHERE linkedThemeId=?').run(req.params.id);db.prepare('DELETE FROM themes WHERE id=?').run(req.params.id);res.json({ok:true});});
  app.get('*',(req,res)=>{res.sendFile(path.join(distPath,'index.html'));});
  app.listen(PORT,()=>{console.log('回响后端服务运行中: http://localhost:'+PORT);});
}
main().catch(e=>{console.error('启动失败:',e);process.exit(1);});
ENDFILE

echo "文件写入完成，开始安装依赖..."
rm -rf node_modules package-lock.json echo.db
npm install
echo "启动服务..."
pm2 delete echo-app 2>/dev/null
pm2 start server.js --name echo-app
pm2 save
sleep 2
pm2 logs echo-app --lines 5 --nostream
echo "=== 完成 ==="
