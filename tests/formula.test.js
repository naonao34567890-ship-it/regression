'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const { parse, bind, collectRefIds, FormulaError } = require('../src/core/parser');
const { evaluate } = require('../src/core/evaluator');

function evalWith(ast, values) {
  // refId未束縛の参照のみ名前で解決する
  const needsBind = (node) => {
    if (!node || typeof node !== 'object') return false;
    if (node.type === 'ref') return !node.refId;
    return [node.arg, node.left, node.right, ...(node.args || [])].some(needsBind);
  };
  const bound = needsBind(ast)
    ? bind(ast, (name) => (Object.prototype.hasOwnProperty.call(values, name) ? name : null))
    : ast;
  return evaluate(bound, (refId) => values[refId]);
}

test('数値リテラルと基本演算', () => {
  assert.strictEqual(evalWith(parse('1+2*3'), {}), 7);
  assert.strictEqual(evalWith(parse('(1+2)*3'), {}), 9);
  assert.strictEqual(evalWith(parse('2^3'), {}), 8);
  assert.strictEqual(evalWith(parse('2^-2'), {}), 0.25);
  assert.strictEqual(evalWith(parse('-2^2'), {}), 4); // Excel準拠: 単項マイナスは^より強い
  assert.strictEqual(evalWith(parse('10/4'), {}), 2.5);
  assert.strictEqual(evalWith(parse('7-3-2'), {}), 2); // 左結合
  assert.strictEqual(evalWith(parse('2^3^2'), {}), 512); // 右結合
});

test('特徴量参照', () => {
  const ast = parse('=Feature1*Feature2');
  const bound = bind(ast, (n) => ({ Feature1: 'id1', Feature2: 'id2' }[n] || null));
  assert.strictEqual(evalWith(bound, { id1: 3, id2: 5 }), 15);
});

test('数学関数', () => {
  const vals = { a: Math.E, b: 100, c: 16, d: -5 };
  assert.ok(Math.abs(evalWith(parse('EXP(1)'), {}) - Math.E) < 1e-12);
  assert.ok(Math.abs(evalWith(parse('LN(a)'), vals) - 1) < 1e-12);
  assert.ok(Math.abs(evalWith(parse('LOG10(b)'), vals) - 2) < 1e-12);
  assert.ok(Math.abs(evalWith(parse('LOG(b)'), vals) - Math.log(100)) < 1e-12);
  assert.strictEqual(evalWith(parse('SQRT(c)'), vals), 4);
  assert.strictEqual(evalWith(parse('ABS(d)'), vals), 5);
  assert.ok(Math.abs(evalWith(parse('SIN(0)'), {})) < 1e-12);
  assert.ok(Math.abs(evalWith(parse('COS(0)'), {}) - 1) < 1e-12);
  assert.ok(Math.abs(evalWith(parse('TAN(0)'), {})) < 1e-12);
  assert.strictEqual(evalWith(parse('MIN(3,1,2)'), {}), 1);
  assert.strictEqual(evalWith(parse('MAX(3,1,2)'), {}), 3);
  assert.strictEqual(evalWith(parse('ROUND(3.14159, 2)'), {}), 3.14);
  assert.strictEqual(evalWith(parse('POWER(2,10)'), {}), 1024);
});

test('ゼロ除算の検出', () => {
  assert.throws(() => evalWith(parse('1/0'), {}), (e) => e.code === 'DIV0');
});

test('定義域違反の検出', () => {
  assert.throws(() => evalWith(parse('SQRT(-1)'), {}), (e) => e.code === 'DOMAIN');
  assert.throws(() => evalWith(parse('LOG(0)'), {}), (e) => e.code === 'DOMAIN');
  assert.throws(() => evalWith(parse('LN(-3)'), {}), (e) => e.code === 'DOMAIN');
  assert.throws(() => evalWith(parse('(-2)^0.5'), {}), (e) => e.code === 'DOMAIN');
});

test('オーバーフロー・NaN検出', () => {
  assert.throws(() => evalWith(parse('EXP(10000)'), {}), (e) => e.code === 'OVERFLOW');
  assert.throws(() => evalWith(parse('0/0*1'), {}), (e) => e instanceof FormulaError);
});

test('構文エラー', () => {
  assert.throws(() => parse('1+'), (e) => e.code === 'SYNTAX');
  assert.throws(() => parse('(1+2'), (e) => e.code === 'SYNTAX');
  assert.throws(() => parse('1 2'), (e) => e.code === 'SYNTAX');
  assert.throws(() => parse('FOO(1)'), (e) => e.code === 'UNKNOWN_FUNCTION');
  assert.throws(() => parse('=DROP TABLE'), (e) => e.code === 'SYNTAX');
});

test('未定義特徴量', () => {
  assert.throws(() => bind(parse('=Nope*2'), () => null), (e) => e.code === 'UNKNOWN_FEATURE');
});

test('参照IDの収集', () => {
  const ast = bind(parse('=A+B^2'), (n) => ({ A: 'ia', B: 'ib' }[n]));
  const refs = collectRefIds(ast);
  assert.deepStrictEqual([...refs].sort(), ['ia', 'ib']);
});

test('複合数式 (優先順位+関数+括弧)', () => {
  // (2 + 3) * EXP(0) - 1 = 4
  assert.strictEqual(evalWith(parse('=(2 + 3) * EXP(0) - 1'), {}), 4);
});
