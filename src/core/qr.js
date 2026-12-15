'use strict';

// Householder QR分解 (列ピボット付き) による最小二乗ソルバー。
// 正規方程式の逆行列には依存しない。ランク検出・条件数推定を提供する。
// Ridge は拡大行列 [X; sqrt(λ)I] を同じQRで解く。

const EPS = 2.220446049250313e-16;

function columnNorm2(A, j, fromRow) {
  let s = 0;
  for (let i = fromRow; i < A.length; i++) s += A[i][j] * A[i][j];
  return s;
}

// 列ピボット付きHouseholder QR → 最小二乗解。
// 戻り値: { coefficients, rank, conditionEstimate, pivots, R }
function solveQR(Ain, bin, { ridge = 0 } = {}) {
  const m0 = Ain.length;
  const n = m0 > 0 ? Ain[0].length : 0;
  if (n === 0 || m0 === 0) return { coefficients: [], rank: 0, conditionEstimate: Infinity, pivots: [], R: [] };

  let A = Ain.map((r) => r.slice());
  let b = bin.slice();
  if (ridge > 0) {
    const s = Math.sqrt(ridge);
    A = A.map((r) => r.slice());
    for (let j = 0; j < n; j++) {
      const row = new Array(n).fill(0);
      row[j] = s;
      A.push(row);
    }
    b = b.concat(new Array(n).fill(0));
  }
  const m = A.length;

  const piv = Array.from({ length: n }, (_, i) => i);
  let maxNormAll = 0;
  for (let j = 0; j < n; j++) maxNormAll = Math.max(maxNormAll, columnNorm2(A, j, 0));

  const kk = Math.min(m - 1, n);
  let k = 0;
  for (; k < kk; k++) {
    // ピボット選択: 残り行のノルム最大列
    let best = k;
    let bestNorm = columnNorm2(A, k, k);
    for (let j = k + 1; j < n; j++) {
      const nm = columnNorm2(A, j, k);
      if (nm > bestNorm) { bestNorm = nm; best = j; }
    }
    if (bestNorm <= maxNormAll * 1e-14) break;
    if (best !== k) {
      for (let i = 0; i < m; i++) { const t = A[i][k]; A[i][k] = A[i][best]; A[i][best] = t; }
      const tp = piv[k]; piv[k] = piv[best]; piv[best] = tp;
    }
    // Householderベクトル v (v[k]=x0-alpha, v[i]=A[i][k] for i>k)
    let sigma = bestNorm;
    const x0 = A[k][k];
    const normx = Math.sqrt(sigma);
    const alpha = x0 >= 0 ? -normx : normx;
    const v = new Array(m).fill(0);
    for (let i = k; i < m; i++) v[i] = A[i][k];
    v[k] = x0 - alpha;
    const vTv = 2 * (sigma - x0 * alpha);
    if (vTv === 0) break;
    const tau = 2 / vTv;
    // A ← (I - tau v vᵀ) A, b ← (I - tau v vᵀ) b
    for (let j = k; j < n; j++) {
      let s = 0;
      for (let i = k; i < m; i++) s += v[i] * A[i][j];
      if (s !== 0) {
        const f = tau * s;
        for (let i = k; i < m; i++) A[i][j] -= f * v[i];
      }
    }
    let sb = 0;
    for (let i = k; i < m; i++) sb += v[i] * b[i];
    if (sb !== 0) {
      const f = tau * sb;
      for (let i = k; i < m; i++) b[i] -= f * v[i];
    }
    A[k][k] = alpha;
    for (let i = k + 1; i < m; i++) A[i][k] = 0;
  }
  const steps = k;

  // 実効ランク: R対角の相対判定
  let maxDiag = 0;
  for (let i = 0; i < steps; i++) maxDiag = Math.max(maxDiag, Math.abs(A[i][i]));
  const rankTol = Math.max(m, n) * EPS * Math.max(maxDiag, 1e-300);
  let rank = 0;
  for (let i = 0; i < steps; i++) {
    if (Math.abs(A[i][i]) > rankTol) rank = i + 1;
  }
  if (rank === 0 && maxDiag > 0) rank = 1;

  // 後退代入 (先頭rank列)
  const coefsPiv = new Array(n).fill(0);
  for (let i = rank - 1; i >= 0; i--) {
    let s = b[i];
    for (let j = i + 1; j < rank; j++) s -= A[i][j] * coefsPiv[j];
    coefsPiv[i] = s / A[i][i];
  }
  const coefficients = new Array(n).fill(0);
  for (let j = 0; j < rank; j++) coefficients[piv[j]] = coefsPiv[j];

  let diagMin = Infinity;
  for (let i = 0; i < rank; i++) diagMin = Math.min(diagMin, Math.abs(A[i][i]));
  const conditionEstimate = (rank > 0 && diagMin > 0) ? maxDiag / diagMin : Infinity;

  return { coefficients, rank, conditionEstimate, pivots: piv, R: A, yTransformed: b };
}

module.exports = { solveQR, leastSquares: solveQR };
