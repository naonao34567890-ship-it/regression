'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const { Dataset } = require('../src/core/dataset');

function makeDS(n = 4) {
  const ds = new Dataset();
  ds.renameFeature(ds.targetId, 'Y');
  ds.addSample(n);
  return ds;
}

test('初期値: 目的変数とサンプルの仮入力1', () => {
  const ds = makeDS(4);
  assert.strictEqual(ds.samples.length, 4);
  for (const s of ds.samples) {
    const c = ds.getCell(ds.targetId, s.id);
    assert.strictEqual(c.value, 1);
    assert.strictEqual(c.placeholder, true); // 仮入力フラグ
  }
  const s2 = ds.addSample(1);
  const c2 = ds.getCell(ds.targetId, s2.ids[0]);
  assert.strictEqual(c2.value, 1);
  assert.strictEqual(c2.placeholder, true);
});

test('ユーザー入力した1は仮入力と区別される', () => {
  const ds = makeDS(2);
  const sid = ds.samples[0].id;
  ds.setCell(ds.targetId, sid, 1);
  assert.strictEqual(ds.getCell(ds.targetId, sid).placeholder, false);
  assert.strictEqual(ds.getCell(ds.targetId, sid).value, 1);
});

test('二値特徴量の入力制限', () => {
  const ds = makeDS(2);
  const f = ds.addFeature({ name: 'B', kind: 'binary' });
  const fid = f.id;
  const sid = ds.samples[0].id;
  assert.strictEqual(ds.setCell(fid, sid, 1).ok, true);
  assert.strictEqual(ds.setCell(fid, sid, 0).ok, true);
  const r = ds.setCell(fid, sid, 0.5);
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.code, 'BINARY_INVALID');
  assert.strictEqual(ds.setCell(fid, sid, 2).ok, false);
  const cfg = ds.setFeatureConfig(fid, { degree: 3 });
  assert.strictEqual(cfg.ok, true);
  assert.strictEqual(ds.featureById(fid).degree, 1); // 二値は常に次数1
});

test('派生特徴量の自動計算と連鎖再計算', () => {
  const ds = makeDS(3);
  const f1 = ds.addFeature({ name: 'X', kind: 'continuous' }).id;
  const d1 = ds.addFeature({ kind: 'derived', name: 'X2' }).id;
  ds.setFormula(d1, '=X^2');
  const d2 = ds.addFeature({ kind: 'derived', name: 'X2Y' }).id;
  ds.setFormula(d2, '=X2*2');
  ds.samples.forEach((s, i) => ds.setCell(f1, s.id, i + 1));
  ds.recompute();
  assert.strictEqual(ds.getDerived(d1, ds.samples[0].id).value, 1);
  assert.strictEqual(ds.getDerived(d1, ds.samples[2].id).value, 9);
  assert.strictEqual(ds.getDerived(d2, ds.samples[2].id).value, 18);
  // 元特徴量変更 → 依存連鎖が自動再計算
  ds.setCell(f1, ds.samples[2].id, 5);
  ds.recompute([f1]);
  assert.strictEqual(ds.getDerived(d1, ds.samples[2].id).value, 25);
  assert.strictEqual(ds.getDerived(d2, ds.samples[2].id).value, 50);
});

test('循環参照の検出', () => {
  const ds = makeDS(2);
  const a = ds.addFeature({ kind: 'derived', name: 'A' }).id;
  ds.setFormula(a, '=1+1');
  const b = ds.addFeature({ kind: 'derived', name: 'B' }).id;
  ds.setFormula(b, '=A+1');
  const r = ds.setFormula(a, '=B+1');
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.code, 'CYCLE');
  // 自己参照
  const r2 = ds.setFormula(b, '=B*2');
  assert.strictEqual(r2.ok, false);
  assert.strictEqual(r2.code, 'CYCLE');
});

test('ゼロ除算・定義域違反のセルエラー (他機能は停止しない)', () => {
  const ds = makeDS(2);
  const x = ds.addFeature({ name: 'X', kind: 'continuous' }).id;
  const d = ds.addFeature({ kind: 'derived', name: 'INV' }).id;
  ds.setFormula(d, '=1/X');
  ds.samples.forEach((s) => ds.setCell(x, s.id, 1));
  ds.recompute();
  assert.strictEqual(ds.getDerived(d, ds.samples[0].id).error, null);
  ds.setCell(x, ds.samples[1].id, 0);
  ds.recompute([x]);
  assert.strictEqual(ds.getDerived(d, ds.samples[1].id).error.code, 'DIV0');
  assert.strictEqual(ds.getDerived(d, ds.samples[0].id).error, null); // 正常セルは維持
  assert.strictEqual(ds.collectErrors().length >= 1, true);
});

test('名前変更しても数式参照は壊れない', () => {
  const ds = makeDS(2);
  const x = ds.addFeature({ name: 'Temp', kind: 'continuous' }).id;
  const d = ds.addFeature({ kind: 'derived', name: 'D' }).id;
  ds.setFormula(d, '=Temp*2');
  ds.samples.forEach((s) => ds.setCell(x, s.id, 3));
  ds.recompute();
  assert.strictEqual(ds.getDerived(d, ds.samples[0].id).value, 6);
  ds.renameFeature(x, 'Temperature');
  ds.recompute();
  assert.strictEqual(ds.featureById(d).formulaText.includes('Temperature'), true);
  assert.strictEqual(ds.getDerived(d, ds.samples[0].id).value, 6);
});

test('解析対象OFFでもデータ・設定が保持され、ONで復元', () => {
  const ds = makeDS(2);
  const f = ds.addFeature({ name: 'X', kind: 'continuous', degree: 3 }).id;
  ds.samples.forEach((s) => ds.setCell(f, s.id, 7));
  ds.setFeatureConfig(f, { enabled: false });
  const fb = ds.featureById(f);
  assert.strictEqual(fb.enabled, false);
  assert.strictEqual(fb.degree, 3);
  assert.strictEqual(ds.getCell(f, ds.samples[0].id).value, 7);
  ds.setFeatureConfig(f, { enabled: true });
  const fb2 = ds.featureById(f);
  assert.strictEqual(fb2.enabled, true);
  assert.strictEqual(fb2.degree, 3);
  assert.strictEqual(ds.getCell(f, ds.samples[0].id).value, 7);
});

test('特徴量の並べ替え・削除・サンプル削除', () => {
  const ds = makeDS(3);
  const f1 = ds.addFeature({ name: 'F1' }).id;
  const f2 = ds.addFeature({ name: 'F2' }).id;
  assert.strictEqual(ds.moveFeature(f2, -1).ok, true);
  assert.strictEqual(ds.features[1].id, f2);
  assert.strictEqual(ds.moveFeature(ds.targetId, 1).ok, false);
  const r = ds.removeFeature(f1);
  assert.strictEqual(r.ok, true);
  assert.strictEqual(ds.features.some((x) => x.id === f1), false);
  assert.strictEqual(ds.moveSample(ds.samples[0].id, 1).ok, true);
  assert.strictEqual(ds.removeSample(ds.samples[0].id).ok, true);
  assert.strictEqual(ds.samples.length, 2);
});

test('参照されている特徴量は削除できない', () => {
  const ds = makeDS(2);
  const x = ds.addFeature({ name: 'X' }).id;
  const d = ds.addFeature({ kind: 'derived', name: 'D' }).id;
  ds.setFormula(d, '=X*2');
  const r = ds.removeFeature(x);
  assert.strictEqual(r.ok, false);
  assert.ok(r.error.includes('参照'));
});
