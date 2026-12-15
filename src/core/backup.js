'use strict';

// バックアップ・復元エンジン。
// JSON完全エクスポート/インポート(整合性検証付き)、世代別バックアップファイル管理。

const fs = require('fs');
const path = require('path');

// Dataset → 完全JSON
function datasetToJSON(dataset) {
  return {
    format: 'regression-studio-backup',
    version: 1,
    exportedAt: new Date().toISOString(),
    features: dataset.features.map((f) => ({
      id: f.id, name: f.name, kind: f.kind, degree: f.degree, enabled: f.enabled,
      position: f.position, formulaText: f.formulaText, derivedBinary: !!f.derivedBinary,
    })),
    targetId: dataset.targetId,
    samples: dataset.samples.map((s) => ({ id: s.id, name: s.name, position: s.position })),
    cells: [...dataset.cells.entries()].map(([key, cell]) => {
      const [fid, sid] = key.split('|');
      return { fid, sid, value: cell.value, placeholder: cell.placeholder };
    }),
  };
}

function validateBackupJSON(obj) {
  const errors = [];
  if (!obj || typeof obj !== 'object') return { ok: false, errors: ['JSONオブジェクトではありません'] };
  if (obj.format !== 'regression-studio-backup') errors.push('format が regression-studio-backup ではありません');
  if (typeof obj.version !== 'number') errors.push('version が不正です');
  if (!Array.isArray(obj.features) || obj.features.length === 0) errors.push('features が空です');
  if (!Array.isArray(obj.samples) || obj.samples.length === 0) errors.push('samples が空です');
  if (!Array.isArray(obj.cells)) errors.push('cells が不正です');
  if (!obj.targetId || !obj.features.some((f) => f.id === obj.targetId && f.kind === 'target')) {
    errors.push('目的変数(targetId)が存在しません');
  }
  const fids = new Set((obj.features || []).map((f) => f.id));
  const sids = new Set((obj.samples || []).map((s) => s.id));
  for (const f of obj.features || []) {
    if (!f.id || !f.name || !KIND_SET.has(f.kind)) errors.push(`features の項目が不正: ${JSON.stringify(f)}`);
  }
  for (const s of obj.samples || []) {
    if (!s.id || !s.name) errors.push(`samples の項目が不正: ${JSON.stringify(s)}`);
  }
  for (const c of obj.cells || []) {
    if (!fids.has(c.fid) || !sids.has(c.sid)) errors.push(`cells が未知のIDを参照: ${JSON.stringify(c)}`);
    if (c.value !== null && typeof c.value !== 'number') errors.push(`cells の値が数値でない: ${JSON.stringify(c)}`);
  }
  return { ok: errors.length === 0, errors };
}

const KIND_SET = new Set(['target', 'binary', 'continuous', 'derived']);

function datasetFromJSON(obj) {
  const { Dataset } = require('./dataset');
  const ds = new Dataset();
  ds.features = [];
  ds.samples = [];
  ds.cells = new Map();
  ds.targetId = obj.targetId;
  for (const f of obj.features) {
    ds.features.push({
      id: f.id, name: f.name, kind: f.kind, degree: f.degree ?? 1,
      enabled: f.enabled !== false, position: f.position ?? 0,
      formulaText: f.formulaText ?? null, derivedBinary: !!f.derivedBinary, ast: null, error: null,
    });
  }
  for (const s of obj.samples) {
    ds.samples.push({ id: s.id, name: s.name, position: s.position ?? 0 });
  }
  for (const c of obj.cells) {
    ds.cells.set(`${c.fid}|${c.sid}`, { value: c.value, placeholder: !!c.placeholder });
  }
  ds._reindex();
  ds.rebuildFormulas();
  ds.recomputeAll();
  return ds;
}

// 世代別バックアップディレクトリ
class BackupManager {
  constructor(backupDir) {
    this.dir = backupDir;
    fs.mkdirSync(backupDir, { recursive: true });
  }

  saveJSONBackup(obj, label = 'auto') {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const file = path.join(this.dir, `backup-${label}-${stamp}.json`);
    fs.writeFileSync(file, JSON.stringify(obj, null, 2), 'utf8');
    this._prune();
    return file;
  }

  saveDatabaseBackup(dbPath) {
    if (dbPath === ':memory:' || !fs.existsSync(dbPath)) return null;
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const file = path.join(this.dir, `database-${stamp}.db`);
    fs.copyFileSync(dbPath, file);
    this._prune();
    return file;
  }

  listBackups() {
    if (!fs.existsSync(this.dir)) return [];
    return fs.readdirSync(this.dir)
      .filter((f) => f.endsWith('.json') || f.endsWith('.db'))
      .map((f) => {
        const full = path.join(this.dir, f);
        const st = fs.statSync(full);
        return { file: f, path: full, size: st.size, modifiedAt: st.mtime.toISOString() };
      })
      .sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt));
  }

  readJSONBackup(file) {
    const full = path.join(this.dir, file);
    return JSON.parse(fs.readFileSync(full, 'utf8'));
  }

  _prune(keep = 20) {
    const list = this.listBackups();
    for (const b of list.slice(keep)) {
      try { fs.unlinkSync(b.path); } catch { /* noop */ }
    }
  }
}

module.exports = { datasetToJSON, datasetFromJSON, validateBackupJSON, BackupManager };
