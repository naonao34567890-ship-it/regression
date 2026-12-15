'use strict';

// 回帰計算エンジン。加法モデル:
//   y = β0 + Σ_i f_i(x_i)
// f_i は特徴量ごとの次数に応じた多項式項 (二値特徴量は常に1次)。
// 交互作用項は自動生成しない (数式による派生特徴量でユーザーが明示的に作成)。

const { leastSquares } = require('./qr');
const { computeNormalization, normalize, denormalize } = require('./normalization');

// データセットから「解析対象ON」の説明変数リストを返す
function enabledFeatures(dataset) {
  return dataset.features.filter((f) => f.kind !== 'target' && f.enabled);
}

function effectiveKind(f) {
  if (f.kind === 'binary') return 'binary';
  if (f.kind === 'derived' && f.derivedBinary) return 'binary';
  return 'continuous';
}

// 1サンプル分の設計行列行と生値を構築
function buildDesignRow(dataset, sampleId, features, normParams) {
  const row = [];
  const raw = {};
  for (const f of features) {
    const v = dataset.getValue(f.id, sampleId);
    raw[f.id] = v;
    const kind = effectiveKind(f);
    if (v === null || v === undefined) {
      for (let d = 0; d < (kind === 'binary' ? 1 : f.degree); d++) row.push(null);
      continue;
    }
    const x = normalize(v, normParams[f.id]);
    if (kind === 'binary') {
      row.push(x);
    } else {
      for (let d = 1; d <= f.degree; d++) row.push(Math.pow(x, d));
    }
  }
  return { row, raw };
}

// 全サンプルの学習準備: 正規化パラメータ計算 (生データから)
function prepareLearning(dataset, features) {
  const normParams = {};
  for (const f of features) {
    const values = dataset.samples.map((s) => dataset.getValue(f.id, s.id));
    normParams[f.id] = computeNormalization(values);
  }
  const targetValues = dataset.samples.map((s) => dataset.getValue(dataset.targetId, s.id));
  const targetNorm = computeNormalization(targetValues);
  return { normParams, targetNorm };
}

// データセット全体を設計行列へ (正規化パラメータは与えられたものを使用)
function buildMatrix(dataset, features, normParams, targetNorm) {
  const X = [];
  const y = [];
  const raws = [];
  for (const s of dataset.samples) {
    const { row, raw } = buildDesignRow(dataset, s.id, features, normParams);
    const tv = dataset.getValue(dataset.targetId, s.id);
    X.push([1, ...row]);
    y.push(tv === null || tv === undefined ? null : normalize(tv, targetNorm));
    raws.push(raw);
  }
  return { X, y, raws };
}

function columnNames(features) {
  const names = [{ featureId: null, label: '切片', power: 0 }];
  for (const f of features) {
    const kind = effectiveKind(f);
    if (kind === 'binary') names.push({ featureId: f.id, label: f.name, power: 1 });
    else for (let d = 1; d <= f.degree; d++) names.push({ featureId: f.id, label: `${f.name}^${d}`, power: d });
  }
  return names;
}

// 学習本体。config: { ridge, cvFolds }
function trainModel(dataset, config = {}) {
  const features = enabledFeatures(dataset);
  const prepared = prepareLearning(dataset, features);
  const { X, y } = buildMatrix(dataset, features, prepared.normParams, prepared.targetNorm);
  const n = dataset.samples.length;
  const cols = columnNames(features);
  const p = cols.length;

  const missing = [];
  for (let i = 0; i < n; i++) {
    if (y[i] === null || X[i].some((v) => v === null || Number.isNaN(v))) {
      missing.push(dataset.samples[i].name);
    }
  }
  if (missing.length > 0) {
    return { ok: false, error: `欠損セルがあります: ${missing.join(', ')}` };
  }
  if (n === 0 || p === 0) {
    return { ok: false, error: '学習には少なくとも1サンプルと1つの解析対象特徴量が必要です' };
  }

  const ridge = Math.max(0, Number(config.ridge) || 0);
  const solved = leastSquares(X, y, { ridge });
  const fitted = X.map((row) => {
    let s = 0;
    for (let j = 0; j < row.length; j++) s += row[j] * solved.coefficients[j];
    return s;
  });
  const intercept = solved.coefficients[0];

  const metrics = computeMetrics(y, fitted);
  const warnings = buildWarnings({ n, p, rank: solved.rank, cond: solved.conditionEstimate, features, metrics, ridge });

  const cv = config.cvFolds === 0 ? { skipped: true, reason: '交差検証なし(設定)' } : crossValidate(dataset, features, config.cvFolds);

  const model = {
    ok: true,
    createdAt: new Date().toISOString(),
    config: { ridge, cvFolds: config.cvFolds ?? 'auto' },
    featureIds: features.map((f) => f.id),
    featureSnapshot: features.map((f) => ({
      id: f.id, name: f.name, kind: f.kind, derivedBinary: !!f.derivedBinary, degree: f.degree, formulaText: f.formulaText,
    })),
    columns: cols,
    coefficients: solved.coefficients,
    rank: solved.rank,
    conditionEstimate: solved.conditionEstimate,
    normalization: { features: prepared.normParams, target: prepared.targetNorm },
    metrics,
    warnings,
    cv,
    n,
    p,
    residualDof: n - solved.rank,
  };
  model.originalScale = toOriginalScale(model);
  const { denormalize: denorm } = require('./normalization');
  model.fittedOriginal = fitted.map((fv) => denorm(fv, prepared.targetNorm));
  model.actualOriginal = dataset.samples.map((s) => dataset.getValue(dataset.targetId, s.id));
  model.sampleNames = dataset.samples.map((s) => s.name);
  return model;
}

function computeMetrics(y, fitted) {
  const n = y.length;
  const yMean = y.reduce((a, b) => a + b, 0) / n;
  let ssRes = 0;
  let ssTot = 0;
  let sumAbs = 0;
  for (let i = 0; i < n; i++) {
    const r = y[i] - fitted[i];
    ssRes += r * r;
    ssTot += (y[i] - yMean) * (y[i] - yMean);
    sumAbs += Math.abs(r);
  }
  const rmse = Math.sqrt(ssRes / n);
  return {
    r2: ssTot > 0 ? 1 - ssRes / ssTot : (ssRes <= 1e-30 ? 1 : 0),
    rmse,
    mae: sumAbs / n,
    ssRes,
    ssTot,
  };
}

function buildWarnings({ n, p, rank, cond, features, metrics, ridge }) {
  const w = [];
  if (n < p + 1) w.push(`サンプル数(${n}) が回帰項数+1(${p + 1})より少なく、自由度が不足しています(過剰適合)。`);
  if (n < 5 * p) w.push(`サンプル数(${n}) が回帰項数(${p})に対して少なく、過学習の危険があります。`);
  if (n - rank <= 0) w.push('残差自由度が0以下のため、適合統計は信頼できません。');
  if (rank < p) w.push(`設計行列がランク不足です (rank ${rank} / 項数 ${p})。重複・従属な特徴量や次数が原因の可能性があります。`);
  if (Number.isFinite(cond) && cond > 1e8) w.push(`条件数が非常に大きいです (≈${cond.toExponential(2)})。多重共線性や数値的不安定性の可能性があります。`);
  for (const f of features) {
    if (effectiveKind(f) === 'continuous' && f.degree >= 4) {
      w.push(`特徴量 '${f.name}' の次数が ${f.degree} と高く、高次多項式による不安定性(振動・外挿爆発)の危険があります。`);
      break;
    }
  }
  if (ridge === 0 && Number.isFinite(cond) && cond > 1e10) {
    w.push('Ridge正則化(λ>0)の使用を検討してください。');
  }
  if (Number.isFinite(metrics.r2) && metrics.r2 > 0.999 && n < 10 * p) {
    w.push('学習データへの適合が異常に高く(R²≈1)、過学習の可能性があります。交差検証の結果を確認してください。');
  }
  // 多重共線性: 説明変数(1次項)間の相関
  return w;
}

// 交差検証。正規化パラメータは各学習分割のみから計算 (情報漏洩なし)。
function crossValidate(dataset, features, foldsCfg) {
  const n = dataset.samples.length;
  let k = foldsCfg && Number.isFinite(Number(foldsCfg)) ? Math.trunc(Number(foldsCfg)) : 0;
  if (!k) k = 5;
  if (n < 10 || k < 2 || n < k * 2) {
    return { skipped: true, reason: `サンプル数(${n})が少なく、交差検証は実施しません(信頼性を装わないため)。最低10サンプル推奨。` };
  }
  const prepared = prepareLearning(dataset, features);
  const { X, y } = buildMatrix(dataset, features, prepared.normParams, prepared.targetNorm);
  for (let i = 0; i < X.length; i++) {
    if (y[i] === null || X[i].some((v) => v === null)) {
      return { skipped: true, reason: '欠損セルがあるため交差検証をスキップしました' };
    }
  }
  const indices = Array.from({ length: n }, (_, i) => i);
  shuffleDeterministic(indices, 42);
  const foldSizes = Array.from({ length: k }, (_, i) => Math.floor(n / k) + (i < n % k ? 1 : 0));
  const results = [];
  let offset = 0;
  for (let f = 0; f < k; f++) {
    const testIdx = indices.slice(offset, offset + foldSizes[f]);
    offset += foldSizes[f];
    const trainIdx = indices.filter((i) => !testIdx.includes(i));
    const trainFeatures = [];
    const trainNorm = {};
    for (const feat of features) {
      const vals = trainIdx.map((i) => dataset.getValue(feat.id, dataset.samples[i].id));
      trainNorm[feat.id] = computeNormalization(vals);
    }
    const targetVals = trainIdx.map((i) => dataset.getValue(dataset.targetId, dataset.samples[i].id));
    const trainTargetNorm = computeNormalization(targetVals);
    const Xtr = trainIdx.map((i) => buildDesignRow(dataset, dataset.samples[i].id, features, trainNorm).row);
    const ytr = trainIdx.map((i) => normalize(dataset.getValue(dataset.targetId, dataset.samples[i].id), trainTargetNorm));
    const solved = leastSquares(Xtr, ytr, { ridge: 0 });
    const fittedTest = testIdx.map((i) => {
      const row = buildDesignRow(dataset, dataset.samples[i].id, features, trainNorm).row;
      let s = 0;
      for (let j = 0; j < row.length; j++) s += row[j] * solved.coefficients[j];
      return s;
    });
    const yte = testIdx.map((i) => normalize(dataset.getValue(dataset.targetId, dataset.samples[i].id), trainTargetNorm));
    const m = computeMetrics(yte, fittedTest);
    results.push({ fold: f + 1, nTest: testIdx.length, r2: m.r2, rmse: m.rmse, mae: m.mae, rank: solved.rank });
  }
  const avg = (key) => results.reduce((a, r) => a + r[key], 0) / results.length;
  return { skipped: false, k, results, r2: avg('r2'), rmse: avg('rmse'), mae: avg('mae') };
}

function shuffleDeterministic(arr, seed) {
  let s = seed >>> 0;
  for (let i = arr.length - 1; i > 0; i--) {
    s = (s * 1664525 + 1013904223) >>> 0;
    const j = s % (i + 1);
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
}

// 正規化空間の係数を「元スケールの多項式係数」へ逆変換して表示用に提供。
// x' = (x - min)/range → x'^k の展開。y も同様に逆変換。
function toOriginalScale(model) {
  const { columns, coefficients, normalization } = model;
  const perFeature = new Map();
  let constTerm = 0;
  let constContrib = 0;
  for (let j = 0; j < columns.length; j++) {
    const col = columns[j];
    const beta = coefficients[j];
    if (col.power === 0) {
      constTerm = beta;
      continue;
    }
    const params = normalization.features[col.featureId];
    if (!params || params.constant) {
      continue;
    }
    const range = params.max - params.min;
    if (!perFeature.has(col.featureId)) perFeature.set(col.featureId, []);
    const coefs = perFeature.get(col.featureId);
    for (let power = 1; power <= col.power; power++) {
      const binom = binomial(col.power, power);
      const sign = ((col.power - power) % 2 === 0) ? 1 : -1;
      const contrib = beta * binom * sign * Math.pow(params.min, col.power - power) / Math.pow(range, col.power);
      coefs[power] = (coefs[power] || 0) + contrib;
    }
    const constPart = ((col.power % 2 === 0) ? 1 : -1) * Math.pow(params.min, col.power) / Math.pow(range, col.power);
    constContrib += beta * constPart;
  }
  const yParams = normalization.target;
  let yScale = yParams.constant ? 0 : (yParams.max - yParams.min);
  let yOffset = yParams.min;
  const featureTerms = [...perFeature.entries()].map(([fid, coefs]) => {
    const scaled = {};
    for (const [power, c] of Object.entries(coefs)) scaled[power] = c * yScale;
    const feat = model.featureSnapshot.find((f) => f.id === fid);
    return { featureId: fid, name: feat ? feat.name : fid, coefficients: scaled };
  });
  void constContrib;
  return {
    intercept: (constTerm + constContrib) * yScale + yOffset,
    targetScale: { scale: yScale, offset: yOffset },
    features: featureTerms,
    note: '元スケール係数は正規化係数の解析的な逆変換です(参考表示)。予測は正規化空間で行われます。',
  };
}

function binomial(n, k) {
  let r = 1;
  for (let i = 1; i <= k; i++) r = (r * (n - k + i)) / i;
  return Math.round(r * 1e10) / 1e10;
}

// 予測
function predict(model, dataset, inputByFeatureId) {
  const warnings = [];
  const designRow = [];
  const derivedDetail = [];
  for (const fs of model.featureSnapshot) {
    let v = inputByFeatureId[fs.id];
    if (v === undefined && dataset) {
      const f = dataset.featureById(fs.id);
      if (f && f.kind === 'derived') {
        const calc = computeDerivedValue(f, dataset, inputByFeatureId);
        derivedDetail.push({ id: fs.id, name: fs.name, formulaText: f.formulaText, ...calc });
        if (calc.error) return { ok: false, error: `派生特徴量 '${fs.name}' の計算エラー: ${calc.error}` };
        v = calc.value;
      }
    }
    if (v === null || v === undefined || Number.isNaN(Number(v))) {
      return { ok: false, error: `特徴量 '${fs.name}' の入力がありません` };
    }
    v = Number(v);
    const params = model.normalization.features[fs.id];
    const kind = effectiveKind(fs);
    const binary = kind === 'binary';
    if (binary && v !== 0 && v !== 1) {
      return { ok: false, error: `二値特徴量 '${fs.name}' の値は 0 または 1 です` };
    }
    if (!params.constant && (v < params.min || v > params.max)) {
      warnings.push(`外挿: '${fs.name}' = ${v} は学習範囲 [${params.min}, ${params.max}] の外です`);
    } else if (params.constant) {
      warnings.push(`'${fs.name}' は学習データで定数 (${params.min}) でした。入力値に関わらず寄与 0 として扱われます`);
    }
    const x = normalize(v, params);
    if (binary) designRow.push(x);
    else for (let d = 1; d <= fs.degree; d++) designRow.push(Math.pow(x, d));
  }
  let yp = 0;
  const full = [1, ...designRow];
  for (let j = 0; j < full.length; j++) yp += full[j] * model.coefficients[j];
  const y = denormalize(yp, model.normalization.target);
  return { ok: true, value: y, normalizedValue: yp, warnings, derivedDetail };
}

// 予測画面用: 派生特徴量を入力値から計算 (DAG順)
function computeDerivedValue(f, dataset, inputByFeatureId) {
  const { evaluate } = require('./evaluator');
  try {
    if (!f.ast) return { value: null, error: '数式が未設定' };
    const v = evaluate(f.ast, (refId) => {
      const rf = dataset.featureById(refId);
      if (rf && rf.kind === 'derived') {
        const sub = computeDerivedValue(rf, dataset, inputByFeatureId);
        if (sub.error) throw Object.assign(new Error(sub.error), { code: 'EVAL_ERROR' });
        return sub.value;
      }
      const val = inputByFeatureId[refId];
      if (val === undefined || val === null) throw Object.assign(new Error(`'${rf ? rf.name : refId}' の入力がありません`), { code: 'EMPTY_CELL' });
      return Number(val);
    });
    return { value: v, error: null };
  } catch (e) {
    return { value: null, error: e.message };
  }
}

module.exports = {
  trainModel, predict, enabledFeatures, effectiveKind, buildMatrix, columnNames,
  computeMetrics, crossValidate, toOriginalScale, computeDerivedValue,
};
