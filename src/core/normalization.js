'use strict';

// 正規化エンジン。学習データからのみパラメータを計算して保存し、
// 予測・検証では再計算せず同一規則を適用する (情報漏洩防止)。

// values: (number|null)[]
function computeNormalization(values) {
  let min = Infinity;
  let max = -Infinity;
  for (const v of values) {
    if (v === null || v === undefined || Number.isNaN(v)) continue;
    if (v < min) min = v;
    if (v > max) max = v;
  }
  if (!Number.isFinite(min)) {
    return { min: 0, max: 0, constant: true };
  }
  if (max === min) {
    return { min, max, constant: true };
  }
  return { min, max, constant: false };
}

// Min-Max正規化。定数列はゼロ除算を避け常に0とする。
function normalize(v, params) {
  if (v === null || v === undefined || Number.isNaN(v)) return null;
  if (params.constant) return 0;
  return (v - params.min) / (params.max - params.min);
}

function denormalize(v, params) {
  if (v === null || v === undefined || Number.isNaN(v)) return null;
  if (params.constant) return params.min;
  return v * (params.max - params.min) + params.min;
}

module.exports = { computeNormalization, normalize, denormalize };
