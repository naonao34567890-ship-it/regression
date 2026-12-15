'use strict';

// 安全な数式評価エンジン。ASTのみを評価し、任意コード実行は一切行わない。
// 定義域違反・ゼロ除算・オーバーフロー・NaN/Infinity を検出する。

const { FormulaError } = require('./parser');

function checkFinite(v, what) {
  if (typeof v !== 'number' || Number.isNaN(v)) {
    throw new FormulaError('NONFINITE', `${what} の結果が NaN になりました`);
  }
  if (!Number.isFinite(v)) {
    throw new FormulaError('OVERFLOW', `${what} の結果がオーバーフロー(無限大)になりました`);
  }
  return v;
}

function applyBinary(op, a, b) {
  switch (op) {
    case '+': return checkFinite(a + b, `'${a} + ${b}'`);
    case '-': return checkFinite(a - b, `'${a} - ${b}'`);
    case '*': return checkFinite(a * b, `'${a} * ${b}'`);
    case '/':
      if (b === 0) throw new FormulaError('DIV0', `ゼロ除算: '${a} / 0'`);
      return checkFinite(a / b, `'${a} / ${b}'`);
    case '^': {
      const r = Math.pow(a, b);
      if (Number.isNaN(r)) {
        throw new FormulaError('DOMAIN', `べき乗の定義域違反: '${a} ^ ${b}'`);
      }
      return checkFinite(r, `'${a} ^ ${b}'`);
    }
    default:
      throw new FormulaError('SYNTAX', `未知の演算子 '${op}'`);
  }
}

function applyCall(name, args) {
  const a = args;
  switch (name) {
    case 'EXP': return checkFinite(Math.exp(a[0]), `EXP(${a[0]})`);
    case 'LN': {
      if (a[0] <= 0) throw new FormulaError('DOMAIN', `LN の定義域違反: LN(${a[0]}) <= 0`);
      return checkFinite(Math.log(a[0]), `LN(${a[0]})`);
    }
    case 'LOG': {
      if (a.length === 2) {
        if (a[0] <= 0 || a[1] <= 0 || a[1] === 1) {
          throw new FormulaError('DOMAIN', `LOG の定義域違反: LOG(${a[0]}, ${a[1]})`);
        }
        return checkFinite(Math.log(a[0]) / Math.log(a[1]), `LOG(${a[0]}, ${a[1]})`);
      }
      if (a[0] <= 0) throw new FormulaError('DOMAIN', `LOG の定義域違反: LOG(${a[0]}) <= 0`);
      return checkFinite(Math.log(a[0]), `LOG(${a[0]})`);
    }
    case 'LOG10': {
      if (a[0] <= 0) throw new FormulaError('DOMAIN', `LOG10 の定義域違反: LOG10(${a[0]}) <= 0`);
      return checkFinite(Math.log10(a[0]), `LOG10(${a[0]})`);
    }
    case 'SQRT': {
      if (a[0] < 0) throw new FormulaError('DOMAIN', `SQRT の定義域違反: SQRT(${a[0]}) < 0`);
      return checkFinite(Math.sqrt(a[0]), `SQRT(${a[0]})`);
    }
    case 'ABS': return checkFinite(Math.abs(a[0]), `ABS(${a[0]})`);
    case 'SIN': return checkFinite(Math.sin(a[0]), `SIN(${a[0]})`);
    case 'COS': return checkFinite(Math.cos(a[0]), `COS(${a[0]})`);
    case 'TAN': return checkFinite(Math.tan(a[0]), `TAN(${a[0]})`);
    case 'MIN': return checkFinite(Math.min(...a), `MIN(${a.join(', ')})`);
    case 'MAX': return checkFinite(Math.max(...a), `MAX(${a.join(', ')})`);
    case 'ROUND': {
      const d = Math.trunc(a[1]);
      const f = Math.pow(10, d);
      return checkFinite(Math.round(a[0] * f) / f, `ROUND(${a[0]}, ${a[1]})`);
    }
    case 'POWER': {
      const r = Math.pow(a[0], a[1]);
      if (Number.isNaN(r)) throw new FormulaError('DOMAIN', `POWER の定義域違反: POWER(${a[0]}, ${a[1]})`);
      return checkFinite(r, `POWER(${a[0]}, ${a[1]})`);
    }
    default:
      throw new FormulaError('UNKNOWN_FUNCTION', `未定義の関数 '${name}'`);
  }
}

// getValue(refId) -> number | null | undefined
function evaluate(ast, getValue) {
  function ev(node) {
    switch (node.type) {
      case 'num':
        return node.value;
      case 'ref': {
        const v = getValue(node.refId);
        if (v === null || v === undefined) {
          throw new FormulaError('EMPTY_CELL', '参照先のセルが空です');
        }
        if (typeof v !== 'number' || Number.isNaN(v)) {
          throw new FormulaError('NONFINITE', '参照先の値が数値ではありません');
        }
        return v;
      }
      case 'unary': {
        const v = ev(node.arg);
        return node.op === '-' ? checkFinite(-v, `-'${v}'`) : v;
      }
      case 'binary':
        return applyBinary(node.op, ev(node.left), ev(node.right));
      case 'call':
        return applyCall(node.name, node.args.map(ev));
      default:
        throw new FormulaError('SYNTAX', `不正なASTノード '${node.type}'`);
    }
  }
  return ev(ast);
}

// 参照IDを名前に置換した表示用AST→テキスト (名前変更時の数式テキスト再生成用)
function astToText(ast, getNameById) {
  function fmt(node) {
    switch (node.type) {
      case 'num': return String(node.value);
      case 'ref': return getNameById(node.refId) || node.name || '?';
      case 'unary': return `${node.op}${fmt(node.arg)}`;
      case 'binary': {
        const needsParen = (node.op === '^');
        const l = fmt(node.left);
        const r = fmt(node.right);
        const s = `${l} ${node.op} ${r}`;
        return needsParen ? `(${s})` : s;
      }
      case 'call': return `${node.name}(${node.args.map(fmt).join(', ')})`;
      default: return '?';
    }
  }
  return fmt(ast);
}

module.exports = { evaluate, astToText, checkFinite };
