'use strict';

// アプリケーションサービス層。Dataset・DB・モデル・バックアップを統括し、
// IPC/UIから呼ばれる操作を提供する (Electron非依存)。

const fs = require('fs');
const path = require('path');

const { Dataset } = require('./core/dataset');
const { trainModel, predict } = require('./core/regression');
const { datasetToJSON, datasetFromJSON, validateBackupJSON, BackupManager } = require('./core/backup');
const { saveDataset, loadDataset, saveModel, listModels, getModel } = require('./db/repository');
const { parseCSV, toCSV } = require('./io/csv');
const { writeXlsx, readXlsx } = require('./io/xlsx');

class AppService {
  constructor({ dbPath, backupDir }) {
    const { Database } = require('./db/database');
    this.db = new Database(dbPath);
    this.dbPath = dbPath;
    this.backups = new BackupManager(backupDir);
    this.dataset = null;
    this.loaded = this._loadInitial();
  }

  _loadInitial() {
    const loaded = loadDataset(this.db);
    if (loaded && loaded.dataset) {
      this.dataset = loaded.dataset;
      return { fresh: false };
    }
    if (loaded && loaded.error) {
      // 整合性エラー時は既存DBを壊さず新規Datasetで起動(既存テーブルは保持)
      this.dataset = new Dataset();
      return { fresh: true, warning: loaded.error };
    }
    this.dataset = new Dataset();
    this.dataset.addSample(4);
    this._persist();
    return { fresh: true };
  }

  _persist() {
    saveDataset(this.db, this.dataset);
    const v = Number(this.db.getSetting('data_version') || 0) + 1;
    this.db.setSetting('data_version', String(v));
  }

  _dataVersion() {
    return Number(this.db.getSetting('data_version') || 0);
  }

  // ---- データ操作 ------------------------------------------------
  getDataset() {
    this.dataset.recomputeAll();
    return this.snapshot();
  }

  snapshot() {
    const d = this.dataset;
    const errors = d.collectErrors();
    return {
      dataVersion: this._dataVersion(),
      targetId: d.targetId,
      features: d.features.map((f) => ({
        id: f.id, name: f.name, kind: f.kind, derivedBinary: !!f.derivedBinary,
        degree: f.degree, enabled: f.enabled, position: f.position,
        formulaText: f.formulaText, error: f.error,
      })),
      samples: d.samples.map((s) => ({ id: s.id, name: s.name, position: s.position })),
      cells: [...d.cells.entries()].map(([key, c]) => {
        const [fid, sid] = key.split('|');
        return { fid, sid, value: c.value, placeholder: c.placeholder };
      }),
      derivedCells: [...d.derivedValues.entries()].map(([key, v]) => {
        const [fid, sid] = key.split('|');
        return { fid, sid, value: v.value, error: v.error };
      }),
      errors,
    };
  }

  setCell({ featureId, sampleId, value }) {
    const r = this.dataset.setCell(featureId, sampleId, value);
    if (!r.ok) return r;
    this.dataset.recompute([featureId]);
    this._persist();
    return { ok: true, snapshot: this.snapshot() };
  }

  setCells({ updates }) {
    const failed = [];
    for (const u of updates) {
      const r = this.dataset.setCell(u.featureId, u.sampleId, u.value);
      if (!r.ok) failed.push({ ...u, error: r.error });
    }
    const changedFeatureIds = [...new Set(updates.map((u) => u.featureId))];
    this.dataset.recompute(changedFeatureIds);
    this._persist();
    return { ok: true, failed, snapshot: this.snapshot() };
  }

  addFeature({ kind, name, formulaText } = {}) {
    const r = this.dataset.addFeature({ kind, name, formulaText });
    if (!r.ok) return r;
    this.dataset.recompute();
    this._persist();
    return { ok: true, id: r.id, snapshot: this.snapshot() };
  }

  addDerivedFeature({ name, formulaText }) {
    const r = this.dataset.addFeature({ kind: 'derived', name, formulaText: null });
    if (!r.ok) return r;
    const fr = this.dataset.setFormula(r.id, formulaText);
    this.dataset.recompute();
    this._persist();
    return { ok: true, id: r.id, formulaResult: fr, snapshot: this.snapshot() };
  }

  removeFeature({ id }) {
    const r = this.dataset.removeFeature(id);
    if (!r.ok) return r;
    this.dataset.recompute();
    this._persist();
    return { ok: true, snapshot: this.snapshot() };
  }

  renameFeature({ id, name }) {
    const r = this.dataset.renameFeature(id, name);
    if (!r.ok) return r;
    this.dataset.recompute();
    this._persist();
    return { ok: true, snapshot: this.snapshot() };
  }

  setFeatureConfig({ id, kind, degree, enabled }) {
    const r = this.dataset.setFeatureConfig(id, { kind, degree, enabled });
    if (!r.ok) return r;
    this.dataset.recompute();
    this._persist();
    return { ok: true, snapshot: this.snapshot() };
  }

  moveFeature({ id, direction }) {
    const r = this.dataset.moveFeature(id, direction);
    if (!r.ok) return r;
    this._persist();
    return { ok: true, snapshot: this.snapshot() };
  }

  addSample({ count = 1 } = {}) {
    const r = this.dataset.addSample(count);
    this._persist();
    return { ...r, snapshot: this.snapshot() };
  }

  removeSample({ id }) {
    const r = this.dataset.removeSample(id);
    if (!r.ok) return r;
    this._persist();
    return { ok: true, snapshot: this.snapshot() };
  }

  renameSample({ id, name }) {
    const r = this.dataset.renameSample(id, name);
    if (!r.ok) return r;
    this._persist();
    return { ok: true, snapshot: this.snapshot() };
  }

  moveSample({ id, direction }) {
    const r = this.dataset.moveSample(id, direction);
    if (!r.ok) return r;
    this._persist();
    return { ok: true, snapshot: this.snapshot() };
  }

  setFormula({ id, formulaText }) {
    const r = this.dataset.setFormula(id, formulaText);
    this.dataset.recompute();
    this._persist();
    return { ...r, snapshot: this.snapshot() };
  }

  // ---- インポート/エクスポート -----------------------------------
  importData({ format, dataBase64, text }) {
    let rows;
    if (format === 'csv' || format === 'tsv') {
      const t = text != null ? text : Buffer.from(dataBase64, 'base64').toString('utf8');
      rows = format === 'tsv'
        ? t.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n').filter((l) => l.trim() !== '').map((l) => l.split('\t'))
        : parseCSV(t);
    } else if (format === 'xlsx') {
      const buf = Buffer.from(dataBase64, 'base64');
      rows = readXlsx(buf);
    } else {
      return { ok: false, error: `未対応の形式: ${format}` };
    }
    return this._importRows(rows);
  }

  // 1行目=ヘッダ(目的変数名, 特徴量名...), 2行目以降=サンプル (行=サンプル, 列=特徴量)
  _importRows(rows) {
    if (!rows || rows.length < 2) return { ok: false, error: 'インポートにはヘッダ行と1以上のデータ行が必要です' };
    const headers = rows[0].map((h) => String(h).trim());
    const body = rows.slice(1).filter((r) => r.some((c) => String(c).trim() !== ''));
    const numeric = body.map((r) => r.map((c) => {
      const t = String(c).trim();
      if (t === '') return null;
      const n = Number(t);
      return Number.isFinite(n) ? n : NaN;
    }));
    const bad = [];
    numeric.forEach((r, i) => r.forEach((v, j) => { if (Number.isNaN(v)) bad.push(`${headers[j] || j} 行${i + 2}`); }));
    if (bad.length > 0) return { ok: false, error: `数値でないセルがあります: ${bad.slice(0, 5).join(', ')}${bad.length > 5 ? ' ...' : ''}` };

    const ds = new Dataset();
    ds.renameFeature(ds.targetId, headers[0] || '結果 Y');
    for (let j = 1; j < headers.length; j++) {
      const r = ds.addFeature({ name: headers[j] || `Feature ${j}`, kind: 'continuous', degree: 1 });
      if (!r.ok) return { ok: false, error: `列 '${headers[j]}': ${r.error}` };
    }
    ds.addSample(body.length);
    for (let i = 0; i < body.length; i++) {
      const s = ds.samples[i];
      ds.setCell(ds.targetId, s.id, numeric[i][0]);
      for (let j = 1; j < ds.features.length; j++) {
        ds.setCell(ds.features[j].id, s.id, numeric[i][j] ?? null);
      }
    }
    this.dataset = ds;
    this._persist();
    return { ok: true, snapshot: this.snapshot(), imported: { samples: body.length, features: headers.length - 1 } };
  }

  exportCSV() {
    return toCSV(this._rowsForExport());
  }

  exportXlsx() {
    return writeXlsx(this._rowsForExport()).toString('base64');
  }

  _rowsForExport() {
    const d = this.dataset;
    const rows = [];
    rows.push(d.features.map((f) => f.name));
    for (const s of d.samples) {
      rows.push(d.features.map((f) => {
        const v = f.kind === 'derived' ? d.getValue(f.id, s.id) : (d.getCell(f.id, s.id)?.value ?? '');
        return v === null || v === undefined ? '' : v;
      }));
    }
    return rows;
  }

  exportJSON() {
    return JSON.stringify({
      ...datasetToJSON(this.dataset),
      models: listModels(this.db, 1000),
    }, null, 2);
  }

  // ---- 学習/予測 -------------------------------------------------
  train(config) {
    const model = trainModel(this.dataset, config || {});
    if (!model.ok) return model;
    model.dataVersion = this._dataVersion();
    const id = saveModel(this.db, model);
    return { ok: true, modelId: id, model };
  }

  predict({ modelId, inputs }) {
    const model = modelId ? getModel(this.db, modelId) : null;
    if (!model) return { ok: false, error: '学習済みモデルが見つかりません。先に学習を実行してください。' };
    return predict(model, this.dataset, inputs);
  }

  listModels() { return listModels(this.db); }
  getModel({ id }) { return getModel(this.db, id); }

  // ---- バックアップ ----------------------------------------------
  createBackup({ label } = {}) {
    const json = datasetToJSON(this.dataset);
    const file = this.backups.saveJSONBackup(json, label || 'manual');
    const dbFile = this.backups.saveDatabaseBackup(this.dbPath);
    return { ok: true, jsonBackup: file, dbBackup: dbFile };
  }

  listBackups() { return this.backups.listBackups(); }

  restoreBackup({ file }) {
    const obj = this.backups.readJSONBackup(file);
    const v = validateBackupJSON(obj);
    if (!v.ok) return { ok: false, error: `整合性検証に失敗しました: ${v.errors.slice(0, 5).join('; ')}` };
    this.dataset = datasetFromJSON(obj);
    this._persist();
    return { ok: true, snapshot: this.snapshot() };
  }

  validateImportJSON({ json }) {
    let obj;
    try { obj = JSON.parse(json); } catch (e) { return { ok: false, errors: [`JSON解析エラー: ${e.message}`] }; }
    const v = validateBackupJSON(obj);
    return v;
  }

  importJSON({ json, mode = 'replace' }) {
    if (mode !== 'replace') return { ok: false, error: `未対応のモード: ${mode}` };
    const v = this.validateImportJSON({ json });
    if (!v.ok) return { ok: false, error: `整合性検証に失敗しました: ${v.errors.slice(0, 5).join('; ')}` };
    this.dataset = datasetFromJSON(JSON.parse(json));
    this._persist();
    return { ok: true, snapshot: this.snapshot() };
  }

  getFeatureSuggestions() {
    return this.dataset.features.map((f) => ({ id: f.id, name: f.name, kind: f.kind }));
  }

  integrity() {
    return { ok: this.db.integrityCheck() === 'ok', status: this.db.integrityCheck() };
  }

  close() {
    this.db.close();
  }
}

module.exports = { AppService };
