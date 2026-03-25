// PRD 九 - 数据存储结构
// 使用 sql.js（纯 JavaScript SQLite，无需编译）
// V2.1 schema：支持 AI 决策引擎 + 认知模型

const initSqlJs = require('sql.js');
const fs = require('fs');
const path = require('path');

const DB_PATH = path.join(__dirname, 'echo.db');

class Statement {
  constructor(sqlDb, sql, saveFn) {
    this._db = sqlDb;
    this._sql = sql;
    this._save = saveFn;
  }

  run(...params) {
    this._db.run(this._sql, params);
    this._save();
  }

  get(...params) {
    const stmt = this._db.prepare(this._sql);
    if (params.length) stmt.bind(params);
    let result;
    if (stmt.step()) {
      const cols = stmt.getColumnNames();
      const vals = stmt.get();
      result = {};
      cols.forEach((c, i) => result[c] = vals[i]);
    }
    stmt.free();
    return result;
  }

  all(...params) {
    const stmt = this._db.prepare(this._sql);
    if (params.length) stmt.bind(params);
    const results = [];
    while (stmt.step()) {
      const cols = stmt.getColumnNames();
      const vals = stmt.get();
      const row = {};
      cols.forEach((c, i) => row[c] = vals[i]);
      results.push(row);
    }
    stmt.free();
    return results;
  }
}

class DBWrapper {
  constructor(sqlDb) {
    this._db = sqlDb;
  }

  prepare(sql) {
    return new Statement(this._db, sql, () => this._save());
  }

  exec(sql) {
    this._db.exec(sql);
    this._save();
  }

  pragma() {}

  _save() {
    const data = this._db.export();
    fs.writeFileSync(DB_PATH, Buffer.from(data));
  }

  _hasColumn(table, column) {
    const stmt = this._db.prepare(`PRAGMA table_info(${table})`);
    const cols = [];
    while (stmt.step()) {
      const vals = stmt.get();
      cols.push(vals[1]);
    }
    stmt.free();
    return cols.includes(column);
  }

  _addColumnIfMissing(table, column, type) {
    if (!this._hasColumn(table, column)) {
      this._db.run(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
    }
  }
}

async function createDB() {
  const SQL = await initSqlJs();
  let sqlDb;
  if (fs.existsSync(DB_PATH)) {
    sqlDb = new SQL.Database(fs.readFileSync(DB_PATH));
  } else {
    sqlDb = new SQL.Database();
  }

  const db = new DBWrapper(sqlDb);

  // PRD 9.1 - records 表
  db.exec(`
    CREATE TABLE IF NOT EXISTS records (
      id TEXT PRIMARY KEY,
      userId TEXT NOT NULL DEFAULT '',
      content TEXT NOT NULL,
      embedding TEXT,
      anchors TEXT,
      density TEXT,
      createdAt TEXT NOT NULL,
      linkedThemeId TEXT
    )
  `);

  // V2.1 新增字段迁移
  const newColumns = [
    ['emotionTemp', 'TEXT'],
    ['intentSignal', 'TEXT'],
    ['aiResponseMode', 'TEXT'],
    ['aiResponseContent', 'TEXT'],
    ['userFeedback', 'TEXT'],
    ['userFeedbackNote', 'TEXT'],
    ['conversationLog', 'TEXT'],
    ['cognitiveCard', 'TEXT'],
    ['matchedRecordId', 'TEXT'],
    ['matchRelationType', 'TEXT'],
  ];
  for (const [col, type] of newColumns) {
    db._addColumnIfMissing('records', col, type);
  }

  // themes 表
  db.exec(`
    CREATE TABLE IF NOT EXISTS themes (
      id TEXT PRIMARY KEY,
      userId TEXT NOT NULL DEFAULT '',
      name TEXT NOT NULL,
      createdAt TEXT NOT NULL
    )
  `);

  // PRD 5.2 - 认知模型表
  db.exec(`
    CREATE TABLE IF NOT EXISTS cognitive_model (
      id TEXT PRIMARY KEY,
      userId TEXT NOT NULL DEFAULT '',
      type TEXT NOT NULL,
      data TEXT NOT NULL,
      confidence REAL DEFAULT 0.5,
      userFeedback TEXT,
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL
    )
  `);

  // 唤醒日志
  db.exec(`
    CREATE TABLE IF NOT EXISTS awaken_log (
      recordId TEXT PRIMARY KEY,
      lastAwakenAt TEXT NOT NULL
    )
  `);

  // 认知镜综合分析缓存
  db.exec(`
    CREATE TABLE IF NOT EXISTS mirror_cache (
      userId TEXT PRIMARY KEY,
      synthesis TEXT NOT NULL,
      recordCount INTEGER DEFAULT 0,
      updatedAt TEXT NOT NULL
    )
  `);

  // 埋点事件
  db.exec(`
    CREATE TABLE IF NOT EXISTS events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      eventName TEXT NOT NULL,
      payload TEXT,
      createdAt TEXT NOT NULL
    )
  `);

  db._save();
  return db;
}

module.exports = { createDB };
