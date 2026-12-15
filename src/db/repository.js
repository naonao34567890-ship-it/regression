'use strict';

// Dataset ⇄ SQLite の変換層。内部ID・数式・設定・プレースホルダ状態を保存する。

const { Dataset } = require('../core/dataset');

function saveDataset(db, dataset) {
  const tx = () => {
    db.db.prepare('DELETE FROM features').run();
    db.db.prepare('DELETE FROM samples').run();
    db.db.prepare('DELETE FROM cells').run();
    const insF = db.db.prepare(`INSERT INTO features (id, name, kind, degree, enabled, position, formula_text, derived_binary, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    const now = new Date().toISOString();
    for (const f of dataset.features) {
      insF.run(f.id, f.name, f.kind, f.degree, f.enabled ? 1 : 0, f.position, f.formulaText, f.derivedBinary ? 1 : 0, now);
    }
    const insS = db.db.prepare('INSERT INTO samples (id, name, position) VALUES (?, ?, ?)');
    for (const s of dataset.samples) insS.run(s.id, s.name, s.position);
    const insC = db.db.prepare('INSERT INTO cells (feature_id, sample_id, value, is_placeholder) VALUES (?, ?, ?, ?)');
    for (const [key, cell] of dataset.cells) {
      const [fid, sid] = key.split('|');
      if (cell.value === null && !cell.placeholder && cell.value !== null) continue;
      insC.run(fid, sid, cell.value, cell.placeholder ? 1 : 0);
    }
  };
  execInTransaction(db, tx);
}

function execInTransaction(db, fn) {
  db.db.exec('BEGIN');
  try {
    fn();
    db.db.exec('COMMIT');
    return true;
  } catch (e) {
    try { db.db.exec('ROLLBACK'); } catch { /* noop */ }
    throw e;
  }
}

function loadDataset(db) {
  const dataset = new Dataset();
  const featRows = db.db.prepare('SELECT * FROM features ORDER BY position').all();
  const sampleRows = db.db.prepare('SELECT * FROM samples ORDER BY position').all();
  if (featRows.length === 0 && sampleRows.length === 0) return null;

  dataset.features = [];
  dataset.samples = [];
  dataset.cells = new Map();
  dataset.derivedValues = new Map();
  let targetSeen = false;
  for (const r of featRows) {
    const f = {
      id: r.id, name: r.name, kind: r.kind, degree: r.degree,
      enabled: !!r.enabled, position: r.position, formulaText: r.formula_text,
      derivedBinary: !!r.derived_binary, ast: null, error: null,
    };
    if (f.kind === 'target') { targetSeen = true; dataset.targetId = f.id; }
    dataset.features.push(f);
  }
  if (!targetSeen) {
    return { error: 'データベースに目的変数が存在しません(整合性エラー)' };
  }
  for (const r of sampleRows) {
    dataset.samples.push({ id: r.id, name: r.name, position: r.position });
  }
  dataset.rebuildFormulas();
  const cellRows = db.db.prepare('SELECT * FROM cells').all();
  for (const r of cellRows) {
    dataset.cells.set(`${r.feature_id}|${r.sample_id}`, { value: r.value, placeholder: !!r.is_placeholder });
  }
  dataset._reindex();
  dataset.recomputeAll();
  return { dataset };
}

function saveModel(db, model) {
  const r = db.db.prepare('INSERT INTO models (created_at, config_json, model_json) VALUES (?, ?, ?)')
    .run(model.createdAt, JSON.stringify(model.config || {}), JSON.stringify(model));
  return Number(r.lastInsertRowid);
}

function listModels(db, limit = 50) {
  const rows = db.db.prepare('SELECT id, created_at, config_json FROM models ORDER BY id DESC LIMIT ?').all(limit);
  return rows.map((r) => ({
    id: r.id, createdAt: r.created_at, config: JSON.parse(r.config_json),
  }));
}

function getModel(db, id) {
  const r = db.db.prepare('SELECT * FROM models WHERE id = ?').get(id);
  if (!r) return null;
  return { id: r.id, createdAt: r.created_at, config: JSON.parse(r.config_json), ...JSON.parse(r.model_json) };
}

module.exports = { saveDataset, loadDataset, saveModel, listModels, getModel, execInTransaction };
