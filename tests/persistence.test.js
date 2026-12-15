'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { AppService } = require('../src/app-service');
const { parseCSV, toCSV } = require('../src/io/csv');
const { writeXlsx, readXlsx } = require('../src/io/xlsx');
const { validateBackupJSON } = require('../src/core/backup');

function tempService() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rs-test-'));
  return new AppService({ dbPath: path.join(dir, 't.db'), backupDir: path.join(dir, 'bk') });
}

function setupQuadratic(s) {
  s.renameFeature({ id: s.dataset.targetId, name: 'Y' });
  const f = s.addFeature({ name: 'X', kind: 'continuous' });
  s.setFeatureConfig({ id: f.id, degree: 2 });
  const n = 24;
  s.addSample({ count: n - s.dataset.samples.length });
  for (let i = 0; i < n; i++) {
    const x = -3 + 6 * i / (n - 1);
    s.setCell({ featureId: f.id, sampleId: s.dataset.samples[i].id, value: x });
    s.setCell({ featureId: s.dataset.targetId, sampleId: s.dataset.samples[i].id, value: 2 + 3 * x - 0.5 * x * x });
  }
  return f.id;
}

test('自動保存: セル編集が即座にDBへ書き込まれ、再起動で復元される', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rs-persist-'));
  const dbPath = path.join(dir, 't.db');
  const s1 = new AppService({ dbPath, backupDir: path.join(dir, 'bk') });
  const fid = setupQuadratic(s1);
  const targetSample = s1.dataset.samples[5].id;
  s1.setCell({ featureId: fid, sampleId: targetSample, value: 1.2345 });
  s1.close();

  const s2 = new AppService({ dbPath, backupDir: path.join(dir, 'bk') });
  assert.strictEqual(s2.dataset.samples.length, 24);
  const feat = s2.dataset.features.find((f) => f.id === fid);
  assert.ok(feat, '特徴量が復元される');
  assert.strictEqual(feat.degree, 2);
  assert.strictEqual(feat.name, 'X');
  const cell = s2.dataset.getCell(fid, targetSample);
  assert.strictEqual(cell.value, 1.2345);
  assert.strictEqual(cell.placeholder, false);
  s2.close();
});

test('仮入力(placeholder)状態も永続化される', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rs-ph-'));
  const dbPath = path.join(dir, 't.db');
  const s1 = new AppService({ dbPath, backupDir: path.join(dir, 'bk') });
  const sid = s1.dataset.samples[0].id;
  s1.close();
  const s2 = new AppService({ dbPath, backupDir: path.join(dir, 'bk') });
  const c = s2.dataset.getCell(s2.dataset.targetId, sid);
  assert.strictEqual(c.placeholder, true);
  assert.strictEqual(c.value, 1);
  s2.close();
});

test('数式・解析対象設定の復元と再計算', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rs-f-'));
  const dbPath = path.join(dir, 't.db');
  const s1 = new AppService({ dbPath, backupDir: path.join(dir, 'bk') });
  const x = s1.addFeature({ name: 'X' }).id;
  const d = s1.addDerivedFeature({ name: 'X2', formulaText: '=X^2' }).id;
  s1.setFeatureConfig({ id: x, enabled: false });
  s1.addSample({ count: 4 });
  s1.dataset.samples.forEach((s, i) => s1.setCell({ featureId: x, sampleId: s.id, value: i + 1 }));
  s1.close();

  const s2 = new AppService({ dbPath, backupDir: path.join(dir, 'bk') });
  const feat = s2.dataset.featureById(x);
  assert.strictEqual(feat.enabled, false);
  const der = s2.dataset.featureById(d);
  assert.strictEqual(der.formulaText, '=X^2');
  assert.strictEqual(der.kind, 'derived');
  assert.strictEqual(s2.dataset.getDerived(d, s2.dataset.samples[2].id).value, 9);
  s2.close();
});

test('JSON完全エクスポート→インポート (内部ID・数式・モデル保持)', () => {
  const s = tempService();
  const x = setupQuadratic(s);
  s.train({ cvFolds: 0 });
  const json = s.exportJSON();
  const obj = JSON.parse(json);
  assert.strictEqual(obj.format, 'regression-studio-backup');
  assert.ok(obj.models.length >= 1);
  const v = validateBackupJSON(obj);
  assert.strictEqual(v.ok, true, v.errors && v.errors.join('; '));

  const s2 = tempService();
  const r = s2.importJSON({ json });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(s2.dataset.samples.length, s.dataset.samples.length);
  assert.strictEqual(s2.dataset.features.find((f) => f.id === x).degree, 2);
  s.close();
  s2.close();
});

test('不正なJSONのインポートは拒否され既存データが保護される', () => {
  const s = tempService();
  const before = s.snapshot();
  const bad = JSON.stringify({ format: 'other', foo: 1 });
  const r = s.importJSON({ json: bad });
  assert.strictEqual(r.ok, false);
  const after = s.snapshot();
  assert.deepStrictEqual(after.features.map((f) => f.id), before.features.map((f) => f.id));
  s.close();
});

test('CSVラウンドトリップ', () => {
  const s = tempService();
  setupQuadratic(s);
  const csv = s.exportCSV();
  const rows = parseCSV(csv);
  assert.strictEqual(rows[0][0], 'Y');
  assert.strictEqual(rows.length, 25);
  const s2 = tempService();
  const r = s2.importData({ format: 'csv', text: csv });
  assert.strictEqual(r.ok, true, r.error);
  assert.strictEqual(r.imported.samples, 24);
  assert.strictEqual(r.imported.features, 1);
  const csv2 = s2.exportCSV();
  assert.strictEqual(csv2, csv);
  s.close();
  s2.close();
});

test('XLSXラウンドトリップ', () => {
  const s = tempService();
  setupQuadratic(s);
  const b64 = s.exportXlsx();
  const rows = readXlsx(Buffer.from(b64, 'base64'));
  assert.strictEqual(rows[0][0], 'Y');
  const s2 = tempService();
  const r = s2.importData({ format: 'xlsx', dataBase64: b64 });
  assert.strictEqual(r.ok, true, r.error);
  assert.strictEqual(r.imported.samples, 24);
  s.close();
  s2.close();
});

test('バックアップ作成・一覧・復元', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rs-bk-'));
  const s = new AppService({ dbPath: path.join(dir, 't.db'), backupDir: path.join(dir, 'bk') });
  const x = setupQuadratic(s);
  const b = s.createBackup({ label: 'test' });
  assert.strictEqual(b.ok, true);
  const list = s.listBackups();
  assert.ok(list.length >= 1);

  s.setFeatureConfig({ id: x, enabled: false });
  assert.strictEqual(s.dataset.featureById(x).enabled, false);
  const jsonBk = list.find((b) => b.file.endsWith('.json'));
  assert.ok(jsonBk, 'JSONバックアップが存在する');
  const restore = s.restoreBackup({ file: jsonBk.file });
  assert.strictEqual(restore.ok, true, restore.error);
  assert.strictEqual(s.dataset.featureById(x).enabled, true);
  s.close();
});

test('データベース整合性検証', () => {
  const s = tempService();
  const r = s.integrity();
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.status, 'ok');
  s.close();
});

test('CSV/TSV貼り付け相当のインポート (数値検証エラー)', () => {
  const s = tempService();
  const r = s.importData({ format: 'csv', text: 'Y,X\n1,abc\n' });
  assert.strictEqual(r.ok, false);
  assert.ok(r.error.includes('数値'));
  s.close();
});

test('TSVインポート (Excelタブ区切り)', () => {
  const s = tempService();
  const tsv = 'Y\tX1\tX2\n1\t2\t3\n4\t5\t6\n';
  const r = s.importData({ format: 'tsv', text: tsv });
  assert.strictEqual(r.ok, true, r.error);
  assert.strictEqual(r.imported.samples, 2);
  assert.strictEqual(r.imported.features, 2);
  s.close();
});
