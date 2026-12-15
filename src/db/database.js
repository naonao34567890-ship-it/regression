'use strict';

// SQLiteデータベース層 (node:sqlite)。スキーマ変更はマイグレーションで管理する。

const { DatabaseSync } = require('node:sqlite');
const fs = require('fs');
const path = require('path');

const MIGRATIONS = [
  {
    version: 1,
    name: 'initial-schema',
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS features (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          kind TEXT NOT NULL,
          degree INTEGER NOT NULL DEFAULT 1,
          enabled INTEGER NOT NULL DEFAULT 1,
          position INTEGER NOT NULL,
          formula_text TEXT,
          derived_binary INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS samples (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          position INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS cells (
          feature_id TEXT NOT NULL,
          sample_id TEXT NOT NULL,
          value REAL,
          is_placeholder INTEGER NOT NULL DEFAULT 0,
          PRIMARY KEY (feature_id, sample_id)
        );
        CREATE TABLE IF NOT EXISTS models (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          created_at TEXT NOT NULL,
          config_json TEXT NOT NULL,
          model_json TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS settings (
          key TEXT PRIMARY KEY,
          value TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_cells_sample ON cells(sample_id);
      `);
    },
  },
];

class Database {
  constructor(dbPath) {
    this.dbPath = dbPath;
    if (dbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.migrate();
  }

  migrate() {
    this.db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, name TEXT, applied_at TEXT)`);
    const row = this.db.prepare('SELECT MAX(version) AS v FROM schema_migrations').get();
    const current = row && row.v ? row.v : 0;
    for (const mig of MIGRATIONS) {
      if (mig.version > current) {
        this.db.exec('BEGIN');
        try {
          mig.up(this.db);
          this.db.prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)')
            .run(mig.version, mig.name, new Date().toISOString());
          this.db.exec('COMMIT');
        } catch (e) {
          this.db.exec('ROLLBACK');
          throw e;
        }
      }
    }
  }

  close() { try { this.db.close(); } catch { /* already closed */ } }

  // 整合性検証
  integrityCheck() {
    const r = this.db.prepare('PRAGMA integrity_check').get();
    return r && r.integrity_check ? r.integrity_check : 'unknown';
  }

  getSetting(key) {
    const r = this.db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
    return r ? r.value : null;
  }

  setSetting(key, value) {
    this.db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(key, value);
  }
}

module.exports = { Database, MIGRATIONS };
