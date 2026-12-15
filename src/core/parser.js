'use strict';

// Excel風数式パーサー。
// 構文: =A1*B2^2 + EXP(...) 形式。先頭の '=' はオプション。
// 演算子優先順位 (Excel準拠):
//   1. 単項 +/- (Excelでは -2^2 = (-2)^2 = 4 となるため、単項は '^' より強く結合)
//   2. ^ (右結合, 右辺は単項を許可: 2^-3)
//   3. * /
//   4. + -

class FormulaError extends Error {
  constructor(code, message, position) {
    super(message);
    this.name = 'FormulaError';
    this.code = code;
    this.position = position;
  }
}

const FUNCTIONS = {
  EXP: { minArgs: 1, maxArgs: 1 },
  LOG: { minArgs: 1, maxArgs: 2 },
  LOG10: { minArgs: 1, maxArgs: 1 },
  LN: { minArgs: 1, maxArgs: 1 },
  SQRT: { minArgs: 1, maxArgs: 1 },
  ABS: { minArgs: 1, maxArgs: 1 },
  SIN: { minArgs: 1, maxArgs: 1 },
  COS: { minArgs: 1, maxArgs: 1 },
  TAN: { minArgs: 1, maxArgs: 1 },
  MIN: { minArgs: 1, maxArgs: Infinity },
  MAX: { minArgs: 1, maxArgs: Infinity },
  ROUND: { minArgs: 2, maxArgs: 2 },
  POWER: { minArgs: 2, maxArgs: 2 },
};

function tokenize(src) {
  const tokens = [];
  let i = 0;
  const n = src.length;
  while (i < n) {
    const ch = src[i];
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') { i++; continue; }
    if (ch >= '0' && ch <= '9') {
      let j = i;
      while (j < n && src[j] >= '0' && src[j] <= '9') j++;
      if (src[j] === '.') { j++; while (j < n && src[j] >= '0' && src[j] <= '9') j++; }
      if (src[j] === 'e' || src[j] === 'E') {
        let k = j + 1;
        if (src[k] === '+' || src[k] === '-') k++;
        if (src[k] >= '0' && src[k] <= '9') {
          while (k < n && src[k] >= '0' && src[k] <= '9') k++;
          j = k;
        }
      }
      tokens.push({ type: 'num', value: Number(src.slice(i, j)), pos: i });
      i = j;
      continue;
    }
    if (ch === '.') {
      let j = i + 1;
      while (j < n && src[j] >= '0' && src[j] <= '9') j++;
      if (j === i + 1) throw new FormulaError('SYNTAX', `不正な文字 '.' (位置 ${i})`, i);
      tokens.push({ type: 'num', value: Number(src.slice(i, j)), pos: i });
      i = j;
      continue;
    }
    if (ch === "'") {
      let j = i + 1;
      while (j < n && src[j] !== "'") j++;
      if (j >= n) throw new FormulaError('SYNTAX', `閉じていない引用符 (位置 ${i})`, i);
      tokens.push({ type: 'ident', value: src.slice(i + 1, j), pos: i });
      i = j + 1;
      continue;
    }
    if (/[\p{L}_]/u.test(ch)) {
      let j = i;
      let end = i;
      while (j < n) {
        const c = src[j];
        if (/[\p{L}\p{N}_]/u.test(c)) { j++; end = j; continue; }
        if (c === ' ') {
          let k = j;
          while (k < n && src[k] === ' ') k++;
          if (k < n && /[\p{L}\p{N}_]/u.test(src[k])) { j = k; continue; }
        }
        break;
      }
      tokens.push({ type: 'ident', value: src.slice(i, end), pos: i });
      i = end;
      continue;
    }
    if ('+-*/^(),'.includes(ch)) {
      tokens.push({ type: 'op', value: ch, pos: i });
      i++;
      continue;
    }
    throw new FormulaError('SYNTAX', `不正な文字 '${ch}' (位置 ${i})`, i);
  }
  return tokens;
}

function parse(src) {
  if (typeof src !== 'string') throw new FormulaError('SYNTAX', '数式が文字列ではありません', 0);
  let text = src.trim();
  if (text.startsWith('=')) text = text.slice(1);
  if (text.trim() === '') throw new FormulaError('SYNTAX', '空の数式です', 0);
  const tokens = tokenize(text);
  let pos = 0;

  const peek = () => tokens[pos];
  const next = () => tokens[pos++];
  const expectOp = (op) => {
    const t = peek();
    if (!t || t.type !== 'op' || t.value !== op) {
      throw new FormulaError('SYNTAX', `'${op}' が必要です (位置 ${t ? t.pos : text.length})`, t ? t.pos : text.length);
    }
    next();
  };

  function parseExpr() {
    let left = parseTerm();
    while (peek() && peek().type === 'op' && (peek().value === '+' || peek().value === '-')) {
      const op = next().value;
      left = { type: 'binary', op, left, right: parseTerm() };
    }
    return left;
  }

  function parseTerm() {
    let left = parsePower();
    while (peek() && peek().type === 'op' && (peek().value === '*' || peek().value === '/')) {
      const op = next().value;
      left = { type: 'binary', op, left, right: parsePower() };
    }
    return left;
  }

  // Excel準拠: -2^2 = (-2)^2 = 4 (単項マイナスは^より強く結合), 右辺は 2^-3 を許可
  function parsePower() {
    const base = parseUnary();
    const t = peek();
    if (t && t.type === 'op' && t.value === '^') {
      next();
      return { type: 'binary', op: '^', left: base, right: parsePower() };
    }
    return base;
  }

  function parseUnary() {
    const t = peek();
    if (t && t.type === 'op' && (t.value === '-' || t.value === '+')) {
      next();
      return { type: 'unary', op: t.value, arg: parseUnary() };
    }
    return parsePrimary();
  }

  function parsePrimary() {
    const t = next();
    if (!t) throw new FormulaError('SYNTAX', '数式が途中で終わっています', text.length);
    if (t.type === 'num') return { type: 'num', value: t.value };
    if (t.type === 'op' && t.value === '(') {
      const inner = parseExpr();
      expectOp(')');
      return inner;
    }
    if (t.type === 'ident') {
      const upper = t.value.toUpperCase();
      const nt = peek();
      if (nt && nt.type === 'op' && nt.value === '(') {
        if (!FUNCTIONS[upper]) {
          throw new FormulaError('UNKNOWN_FUNCTION', `未定義の関数 '${t.value}' (位置 ${t.pos})`, t.pos);
        }
        next();
        const args = [];
        if (!(peek() && peek().type === 'op' && peek().value === ')')) {
          args.push(parseExpr());
          while (peek() && peek().type === 'op' && peek().value === ',') {
            next();
            args.push(parseExpr());
          }
        }
        expectOp(')');
        const spec = FUNCTIONS[upper];
        if (args.length < spec.minArgs || args.length > spec.maxArgs) {
          throw new FormulaError('SYNTAX', `関数 ${upper} の引数の数が不正です (位置 ${t.pos})`, t.pos);
        }
        return { type: 'call', name: upper, args };
      }
      return { type: 'ref', name: t.value };
    }
    throw new FormulaError('SYNTAX', `予期しない '${t.value}' (位置 ${t.pos})`, t.pos);
  }

  const ast = parseExpr();
  if (pos < tokens.length) {
    throw new FormulaError('SYNTAX', `余分なトークン '${tokens[pos].value}' (位置 ${tokens[pos].pos})`, tokens[pos].pos);
  }
  return ast;
}

// 参照名を内部IDに解決して束縛したASTを返す (名前変更でも参照が壊れない設計)
function bind(ast, resolveIdByName) {
  if (ast.type === 'num') return ast;
  if (ast.type === 'ref') {
    const id = resolveIdByName(ast.name);
    if (id == null) throw new FormulaError('UNKNOWN_FEATURE', `未定義の特徴量 '${ast.name}'`);
    return { type: 'ref', name: ast.name, refId: id };
  }
  if (ast.type === 'unary') return { type: 'unary', op: ast.op, arg: bind(ast.arg, resolveIdByName) };
  if (ast.type === 'binary') {
    return { type: 'binary', op: ast.op, left: bind(ast.left, resolveIdByName), right: bind(ast.right, resolveIdByName) };
  }
  if (ast.type === 'call') {
    return { type: 'call', name: ast.name, args: ast.args.map((a) => bind(a, resolveIdByName)) };
  }
  throw new FormulaError('SYNTAX', `不正なASTノード '${ast.type}'`);
}

// ASTから参照ID集合を取得 (依存関係DAG用)
function collectRefIds(ast, out = new Set()) {
  if (!ast) return out;
  if (ast.type === 'ref') { if (ast.refId) out.add(ast.refId); return out; }
  if (ast.type === 'unary') collectRefIds(ast.arg, out);
  if (ast.type === 'binary') { collectRefIds(ast.left, out); collectRefIds(ast.right, out); }
  if (ast.type === 'call') ast.args.forEach((a) => collectRefIds(a, out));
  return out;
}

module.exports = { parse, bind, collectRefIds, FormulaError, FUNCTIONS };
