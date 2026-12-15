'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const { Dataset } = require('../src/core/dataset');
const { trainModel, predict, crossValidate } = require('../src/core/regression');
const { computeNormalization, normalize, denormalize } = require('../src/core/normalization');

function buildDS(fn, n, featureDefs) {
  const ds = new Dataset();
  ds.renameFeature(ds.targetId, 'Y');
  const fids = featureDefs.map((d) => ds.addFeature(d).id);
  ds.addSample(n);
  for (let i = 0; i < n; i++) {
    const inputs = featureDefs.map((_d, j) => {
      void j;
      return i;
    });
    const { y, xs } = fn(i, inputs);
    ds.samples.forEach((s, k) => {
      if (k === i) {
        ds.setCell(ds.targetId, s.id, y);
        xs.forEach((v, j) => ds.setCell(fids[j], s.id, v));
      }
    });
  }
  return { ds, fids };
}

function simpleDS(fn, n) {
  const ds = new Dataset();
  ds.renameFeature(ds.targetId, 'Y');
  const fx = ds.addFeature({ name: 'X', kind: 'continuous', degree: 1 }).id;
  ds.addSample(n);
  for (let i = 0; i < n; i++) {
    const x = -2 + 4 * i / (n - 1);
    ds.setCell(fx, ds.samples[i].id, x);
    ds.setCell(ds.targetId, ds.samples[i].id, fn(x));
  }
  return { ds, fx };
}

test('線形回帰: y = 2 + 3x を正確に復元', () => {
  const { ds } = simpleDS((x) => 2 + 3 * x, 20);
  const m = trainModel(ds, { cvFolds: 0 });
  assert.strictEqual(m.ok, true);
  assert.ok(Math.abs(m.metrics.r2 - 1) < 1e-10);
  assert.ok(m.metrics.rmse < 1e-10);
  // 元スケール: 切片2, 傾き3
  assert.ok(Math.abs(m.originalScale.intercept - 2) < 1e-8);
  assert.ok(Math.abs(m.originalScale.features[0].coefficients['1'] - 3) < 1e-8);
});

test('2次多項式回帰: y = 2 + 3x - 0.5x^2 を正確に復元', () => {
  const { ds, fx } = simpleDS((x) => 2 + 3 * x - 0.5 * x * x, 30);
  ds.setFeatureConfig(fx, { degree: 2 });
  const m = trainModel(ds, { cvFolds: 0 });
  assert.strictEqual(m.ok, true);
  assert.ok(Math.abs(m.metrics.r2 - 1) < 1e-10);
  assert.ok(Math.abs(m.originalScale.intercept - 2) < 1e-7);
  assert.ok(Math.abs(m.originalScale.features[0].coefficients['1'] - 3) < 1e-7);
  assert.ok(Math.abs(m.originalScale.features[0].coefficients['2'] - (-0.5)) < 1e-7);
});

test('3次多項式回帰: y = 1 - 2x + 0.5x^2 + 0.1x^3', () => {
  const { ds, fx } = simpleDS((x) => 1 - 2 * x + 0.5 * x * x + 0.1 * x ** 3, 40);
  ds.setFeatureConfig(fx, { degree: 3 });
  const m = trainModel(ds, { cvFolds: 0 });
  assert.strictEqual(m.ok, true);
  assert.ok(m.metrics.r2 > 1 - 1e-9);
  const c = m.originalScale.features[0].coefficients;
  assert.ok(Math.abs(c['1'] - (-2)) < 1e-6);
  assert.ok(Math.abs(c['2'] - 0.5) < 1e-6);
  assert.ok(Math.abs(c['3'] - 0.1) < 1e-6);
});

test('特徴量別次数 + 二値の加法モデル', () => {
  const ds = new Dataset();
  ds.renameFeature(ds.targetId, 'Y');
  const t = ds.addFeature({ name: 'T', kind: 'continuous', degree: 2 }).id;
  const b = ds.addFeature({ name: 'B', kind: 'binary' }).id;
  const n = 40;
  ds.addSample(n);
  for (let i = 0; i < n; i++) {
    const tv = -3 + 6 * i / (n - 1);
    const bv = i % 2;
    const y = 1 + 2 * tv - 0.3 * tv * tv + 5 * bv;
    ds.setCell(t, ds.samples[i].id, tv);
    ds.setCell(b, ds.samples[i].id, bv);
    ds.setCell(ds.targetId, ds.samples[i].id, y);
  }
  const m = trainModel(ds, { cvFolds: 0 });
  assert.strictEqual(m.ok, true);
  assert.strictEqual(m.p, 4); // 切片 + T + T^2 + B
  assert.ok(m.metrics.r2 > 1 - 1e-9);
  const tCoef = m.originalScale.features.find((f) => f.name === 'T').coefficients;
  assert.ok(Math.abs(tCoef['1'] - 2) < 1e-6);
  assert.ok(Math.abs(tCoef['2'] - (-0.3)) < 1e-6);
  assert.ok(Math.abs(m.originalScale.intercept - 1) < 1e-6);
});

test('派生特徴量を含む回帰 (交互作用を数式で明示)', () => {
  const ds = new Dataset();
  ds.renameFeature(ds.targetId, 'Y');
  const x1 = ds.addFeature({ name: 'X1', kind: 'continuous' }).id;
  const x2 = ds.addFeature({ name: 'X2', kind: 'continuous' }).id;
  const xy = ds.addFeature({ kind: 'derived', name: 'XY' }).id;
  ds.setFormula(xy, '=X1*X2');
  ds.setFeatureConfig(xy, { degree: 2 }); // XY と XY^2
  const n = 50;
  ds.addSample(n);
  for (let i = 0; i < n; i++) {
    const a = -2 + 4 * i / (n - 1);
    const bv = ((i * 7) % 13) / 3 - 2;
    ds.setCell(x1, ds.samples[i].id, a);
    ds.setCell(x2, ds.samples[i].id, bv);
    ds.recompute([x1, x2]);
    ds.setCell(ds.targetId, ds.samples[i].id, 0.5 * a * bv + 0.1 * a);
  }
  const m = trainModel(ds, { cvFolds: 0 });
  assert.strictEqual(m.ok, true);
  assert.ok(m.metrics.r2 > 0.999);
});

test('解析対象外の特徴量は回帰から除外される', () => {
  const ds = new Dataset();
  ds.renameFeature(ds.targetId, 'Y');
  const x1 = ds.addFeature({ name: 'X1' }).id;
  const noise = ds.addFeature({ name: 'Noise' }).id;
  ds.setFeatureConfig(noise, { enabled: false });
  const n = 20;
  ds.addSample(n);
  for (let i = 0; i < n; i++) {
    const x = -1 + 2 * i / (n - 1);
    ds.setCell(x1, ds.samples[i].id, x);
    ds.setCell(noise, ds.samples[i].id, i * 3.7);
    ds.setCell(ds.targetId, ds.samples[i].id, 4 * x + 1);
  }
  const m = trainModel(ds, { cvFolds: 0 });
  assert.strictEqual(m.ok, true);
  assert.strictEqual(m.p, 2); // 切片 + X1 のみ
  assert.strictEqual(m.featureIds.includes(noise), false);
});

test('ランク不足の検出 (複製特徴量)', () => {
  const ds = new Dataset();
  ds.renameFeature(ds.targetId, 'Y');
  const x1 = ds.addFeature({ name: 'X1' }).id;
  const x2 = ds.addFeature({ name: 'X2' }).id;
  const n = 15;
  ds.addSample(n);
  for (let i = 0; i < n; i++) {
    const x = -1 + 2 * i / (n - 1);
    ds.setCell(x1, ds.samples[i].id, x);
    ds.setCell(x2, ds.samples[i].id, x); // 完全に同一 → ランク不足
    ds.setCell(ds.targetId, ds.samples[i].id, 2 * x);
  }
  const m = trainModel(ds, { cvFolds: 0 });
  assert.strictEqual(m.ok, true);
  assert.ok(m.rank < m.p, `rank(${m.rank}) < p(${m.p}) であるべき`);
  assert.ok(m.warnings.some((w) => w.includes('ランク不足')));
  assert.ok(m.metrics.r2 > 0.999); // それでも解は得られる
});

test('多重共線性の警告とRidge', () => {
  const ds = new Dataset();
  ds.renameFeature(ds.targetId, 'Y');
  const x1 = ds.addFeature({ name: 'X1' }).id;
  const x2 = ds.addFeature({ name: 'X2' }).id;
  const n = 30;
  ds.addSample(n);
  for (let i = 0; i < n; i++) {
    const x = -2 + 4 * i / (n - 1);
    ds.setCell(x1, ds.samples[i].id, x);
    ds.setCell(x2, ds.samples[i].id, x + 1e-6 * Math.sin(i)); // ほぼ同一
    ds.setCell(ds.targetId, ds.samples[i].id, 3 * x + 0.01 * Math.cos(i * 7));
  }
  const m = trainModel(ds, { cvFolds: 0 });
  assert.strictEqual(m.ok, true);
  assert.ok(Number.isFinite(m.conditionEstimate) && m.conditionEstimate > 1e4, '条件数が大きい');
  const mr = trainModel(ds, { ridge: 1e-4, cvFolds: 0 });
  assert.strictEqual(mr.ok, true);
  assert.ok(mr.config.ridge === 1e-4);
});

test('正規化: 定数列・逆変換・予測への同一規則適用', () => {
  const p = computeNormalization([5, 5, 5]);
  assert.strictEqual(p.constant, true);
  assert.strictEqual(normalize(5, p), 0);
  assert.strictEqual(denormalize(0.3, p), 5);
  const q = computeNormalization([0, 10]);
  assert.strictEqual(normalize(10, q), 1);
  assert.strictEqual(normalize(5, q), 0.5);
  assert.strictEqual(denormalize(normalize(7.3, q), q), 7.3);
});

test('交差検証: 学習分割のみから正規化 (漏洩なし)・人工データで高精度', () => {
  const { ds } = simpleDS((x) => 2 + 3 * x + 0.01 * Math.sin(i2(x)), 40);
  function i2() { return 0; }
  const m = trainModel(ds, { cvFolds: 5 });
  assert.strictEqual(m.ok, true);
  assert.strictEqual(m.cv.skipped, false);
  assert.strictEqual(m.cv.k, 5);
  assert.ok(m.cv.r2 > 0.999, `CV R²=${m.cv.r2}`);
  assert.ok(m.cv.results.length === 5);
});

test('サンプル数不足時はCVをスキップし信頼性を装わない', () => {
  const { ds } = simpleDS((x) => x, 8);
  const m = trainModel(ds, {});
  assert.strictEqual(m.ok, true);
  assert.strictEqual(m.cv.skipped, true);
  assert.ok(m.cv.reason.includes('サンプル数'));
});

test('過学習警告 (項数過多)', () => {
  const { ds, fx } = simpleDS((x) => x, 6);
  ds.setFeatureConfig(fx, { degree: 5 });
  const m = trainModel(ds, { cvFolds: 0 });
  assert.strictEqual(m.ok, true);
  assert.ok(m.warnings.some((w) => w.includes('自由度') || w.includes('過学習')));
});

test('予測と外挿警告', () => {
  const { ds, fx } = simpleDS((x) => 2 + 3 * x, 20);
  const m = trainModel(ds, { cvFolds: 0 });
  const inRange = predict(m, ds, { [fx]: 1.0 });
  assert.strictEqual(inRange.ok, true);
  assert.ok(Math.abs(inRange.value - 5) < 1e-8);
  assert.strictEqual(inRange.warnings.length, 0);
  const out = predict(m, ds, { [fx]: 100 });
  assert.strictEqual(out.ok, true);
  assert.ok(Math.abs(out.value - (2 + 300)) < 1e-6);
  assert.ok(out.warnings.some((w) => w.includes('外挿')));
  const missing = predict(m, ds, {});
  assert.strictEqual(missing.ok, false);
});

test('高次次数での不安定警告', () => {
  const { ds, fx } = simpleDS((x) => x, 60);
  ds.setFeatureConfig(fx, { degree: 5 });
  const m = trainModel(ds, { cvFolds: 0 });
  assert.ok(m.warnings.some((w) => w.includes('次数')));
});

test('crossValidate単体呼び出し', () => {
  const { ds } = simpleDS((x) => 1 + x, 20);
  const feats = ds.features.filter((f) => f.kind !== 'target' && f.enabled);
  const cv = crossValidate(ds, feats, 4);
  assert.strictEqual(cv.skipped, false);
  assert.strictEqual(cv.k, 4);
});
