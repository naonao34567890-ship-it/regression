'use strict';

// データモデル管理: 目的変数 + 特徴量(二値/連続値/派生) + サンプル + セル値。
// 内部IDと表示名を分離。派生特徴量はDAGで依存関係管理し、循環参照を検出する。

const { newId } = require('./ids');
const { parse, bind, collectRefIds, astToText, FormulaError } = require('./parser');
const { evaluate } = require('./evaluator');

const KINDS = ['target', 'binary', 'continuous', 'derived'];

class Dataset {
  constructor() {
    this.features = []; // {id,name,kind,degree,enabled,position,formulaText,ast,error}
    this.samples = [];  // {id,name,position}
    this.cells = new Map(); // `${featureId}|${sampleId}` -> {value:number|null, placeholder:boolean}
    this.derivedValues = new Map(); // `${featureId}|${sampleId}` -> {value:number|null, error:null|{code,message}}
    this.targetId = null;
    this._initTarget();
  }

  _initTarget() {
    const id = newId('feat');
    this.targetId = id;
    this.features.push({
      id, name: '結果 Y', kind: 'target', degree: 1, enabled: true,
      position: 0, formulaText: null, ast: null, error: null,
    });
  }

  // ---- 参照ヘルパ ------------------------------------------------
  featureById(id) { return this.features.find((f) => f.id === id) || null; }
  featureByName(name) {
    const lower = String(name).toLowerCase();
    return this.features.find((f) => f.name.toLowerCase() === lower) || null;
  }
  sampleById(id) { return this.samples.find((s) => s.id === id) || null; }
  cellKey(fid, sid) { return `${fid}|${sid}`; }

  getCell(fid, sid) { return this.cells.get(this.cellKey(fid, sid)) || null; }
  getDerived(fid, sid) { return this.derivedValues.get(this.cellKey(fid, sid)) || null; }

  // 特徴量の実効値 (派生は計算キャッシュ、通常はセル値)
  getValue(fid, sid) {
    const f = this.featureById(fid);
    if (!f) return null;
    if (f.kind === 'derived') {
      const d = this.getDerived(fid, sid);
      return d && d.error === null ? d.value : null;
    }
    const c = this.getCell(fid, sid);
    return c && c.value !== null ? c.value : null;
  }

  // ---- セル操作 --------------------------------------------------
  setCell(fid, sid, value, { placeholder = false } = {}) {
    const f = this.featureById(fid);
    const s = this.sampleById(sid);
    if (!f || !s) return { ok: false, error: '特徴量またはサンプルが存在しません' };
    if (f.kind === 'target') {
      const r = this._validateNumeric(value);
      if (!r.ok) return r;
      this.cells.set(this.cellKey(fid, sid), { value: r.value, placeholder });
      return { ok: true };
    }
    if (f.kind === 'binary') {
      if (value !== null && value !== '' && value !== undefined) {
        const n = Number(value);
        if (!Number.isFinite(n) || (n !== 0 && n !== 1)) {
          return { ok: false, error: '二値特徴量の値は 0 または 1 のみ許可されます', code: 'BINARY_INVALID' };
        }
        this.cells.set(this.cellKey(fid, sid), { value: n, placeholder });
        return { ok: true };
      }
      this.cells.set(this.cellKey(fid, sid), { value: null, placeholder });
      return { ok: true };
    }
    const r = this._validateNumeric(value);
    if (!r.ok) return r;
    this.cells.set(this.cellKey(fid, sid), { value: r.value, placeholder });
    return { ok: true };
  }

  _validateNumeric(value) {
    if (value === null || value === '' || value === undefined) {
      return { ok: true, value: null };
    }
    const n = Number(value);
    if (!Number.isFinite(n)) {
      return { ok: false, error: '数値を入力してください', code: 'NOT_A_NUMBER' };
    }
    return { ok: true, value: n };
  }

  // ---- 特徴量操作 ------------------------------------------------
  addFeature({ name, kind = 'continuous', degree = 1, enabled = true, formulaText = null } = {}) {
    if (kind === 'target') throw new Error('目的変数は追加できません');
    let fname = name;
    if (!fname) fname = this._nextFeatureName();
    if (this.featureByName(fname)) {
      return { ok: false, error: `特徴量名 '${fname}' は既に存在します` };
    }
    const id = newId('feat');
    const position = this.features.length;
    const feature = {
      id, name: fname, kind, degree: kind === 'binary' ? 1 : Math.max(1, Math.trunc(degree)),
      enabled, position, formulaText: null, ast: null, error: null,
    };
    this.features.push(feature);
    for (const s of this.samples) {
      this.cells.set(this.cellKey(id, s.id), { value: 1, placeholder: true });
    }
    if (kind === 'derived') {
      if (formulaText != null) {
        const r = this.setFormula(id, formulaText);
        if (!r.ok) feature.error = r.error;
      }
    }
    return { ok: true, id, feature };
  }

  _nextFeatureName() {
    let i = 1;
    while (this.featureByName(`Feature ${i}`)) i++;
    return `Feature ${i}`;
  }

  removeFeature(id) {
    const f = this.featureById(id);
    if (!f) return { ok: false, error: '特徴量が存在しません' };
    if (f.kind === 'target') return { ok: false, error: '目的変数は削除できません' };
    const dependents = this.features.filter((x) => {
      if (x.kind !== 'derived' || !x.ast) return false;
      return collectRefIds(x.ast).has(id);
    });
    if (dependents.length > 0) {
      return { ok: false, error: `'${f.name}' は派生特徴量 (${dependents.map((d) => d.name).join(', ')}) から参照されているため削除できません` };
    }
    this.features = this.features.filter((x) => x.id !== id);
    for (const s of this.samples) this.cells.delete(this.cellKey(id, s.id));
    this.derivedValues.forEach((_v, k) => { if (k.startsWith(`${id}|`)) this.derivedValues.delete(k); });
    this._reindex();
    return { ok: true };
  }

  renameFeature(id, newName) {
    const f = this.featureById(id);
    if (!f) return { ok: false, error: '特徴量が存在しません' };
    const name = String(newName).trim();
    if (!name) return { ok: false, error: '名前が空です' };
    const existing = this.featureByName(name);
    if (existing && existing.id !== id) {
      return { ok: false, error: `特徴量名 '${name}' は既に存在します` };
    }
    const oldName = f.name;
    f.name = name;
    this._rewriteFormulas(oldName, name);
    return { ok: true };
  }

  // 名前変更後、派生数式テキストの参照名を新しい名前に書き換える (ASTはrefIdベースなので壊れない)
  _rewriteFormulas(oldName, newName) {
    for (const f of this.features) {
      if (f.kind !== 'derived' || !f.formulaText) continue;
      const re = new RegExp(`(^|[^A-Za-z0-9_])(${escapeRegExp(oldName)})(?![A-Za-z0-9_])`, 'g');
      const replaced = f.formulaText.replace(re, (_m, pre) => `${pre}${newName}`);
      if (replaced !== f.formulaText) {
        f.formulaText = replaced;
        if (f.ast) this._rebindAst(f);
      }
    }
  }

  _rebindAst(f) {
    try {
      f.ast = bind(f.ast, (n) => {
        const t = this.featureByName(n);
        return t ? t.id : null;
      });
    } catch (e) { f.error = { code: e.code || 'SYNTAX', message: e.message }; }
  }

  setFeatureConfig(id, { kind, degree, enabled } = {}) {
    const f = this.featureById(id);
    if (!f) return { ok: false, error: '特徴量が存在しません' };
    if (f.kind === 'target') return { ok: false, error: '目的変数の設定は変更できません' };
    if (kind !== undefined) {
      if (f.kind === 'derived') {
        if (kind !== 'continuous' && kind !== 'binary') {
          return { ok: false, error: '派生特徴量の種類は 連続値 または 二値 のみ指定できます' };
        }
        f.derivedBinary = kind === 'binary';
      } else {
        if (kind !== 'binary' && kind !== 'continuous') {
          return { ok: false, error: "種類は 'binary' または 'continuous' です" };
        }
        f.kind = kind;
      }
    }
    const effectiveBinary = f.kind === 'binary' || f.derivedBinary;
    if (effectiveBinary) f.degree = 1;
    else if (degree !== undefined) {
      const d = Math.trunc(degree);
      if (!(d >= 1)) return { ok: false, error: '多項式次数は1以上です' };
      f.degree = d;
    }
    if (enabled !== undefined) f.enabled = !!enabled;
    return { ok: true };
  }

  moveFeature(id, direction) {
    const idx = this.features.findIndex((f) => f.id === id);
    if (idx < 0) return { ok: false, error: '特徴量が存在しません' };
    if (idx === 0) return { ok: false, error: '目的変数は移動できません' };
    const j = idx + direction;
    if (j < 1 || j >= this.features.length) return { ok: false, error: '移動できません' };
    [this.features[idx], this.features[j]] = [this.features[j], this.features[idx]];
    this._reindex();
    return { ok: true };
  }

  // ---- サンプル操作 ----------------------------------------------
  addSample(count = 1) {
    const added = [];
    for (let i = 0; i < count; i++) {
      const id = newId('smp');
      const position = this.samples.length;
      this.samples.push({ id, name: `Sample ${position + 1}`, position });
      for (const f of this.features) {
        this.cells.set(this.cellKey(f.id, id), { value: 1, placeholder: true });
      }
      added.push(id);
    }
    return { ok: true, ids: added };
  }

  removeSample(id) {
    if (!this.sampleById(id)) return { ok: false, error: 'サンプルが存在しません' };
    if (this.samples.length <= 1) return { ok: false, error: '最後のサンプルは削除できません' };
    this.samples = this.samples.filter((s) => s.id !== id);
    this.cells.forEach((_v, k) => { if (k.endsWith(`|${id}`)) this.cells.delete(k); });
    this.derivedValues.forEach((_v, k) => { if (k.endsWith(`|${id}`)) this.derivedValues.delete(k); });
    this._reindex();
    return { ok: true };
  }

  renameSample(id, newName) {
    const s = this.sampleById(id);
    if (!s) return { ok: false, error: 'サンプルが存在しません' };
    s.name = String(newName).trim() || s.name;
    return { ok: true };
  }

  moveSample(id, direction) {
    const idx = this.samples.findIndex((s) => s.id === id);
    const j = idx + direction;
    if (idx < 0 || j < 0 || j >= this.samples.length) return { ok: false, error: '移動できません' };
    [this.samples[idx], this.samples[j]] = [this.samples[j], this.samples[idx]];
    this._reindex();
    return { ok: true };
  }

  _reindex() {
    this.features.forEach((f, i) => { f.position = i; });
    this.samples.forEach((s, i) => { s.position = i; });
  }

  // ---- 数式 ------------------------------------------------------
  setFormula(featureId, formulaText) {
    const f = this.featureById(featureId);
    if (!f) return { ok: false, error: '特徴量が存在しません' };
    if (f.kind !== 'derived') return { ok: false, error: '派生特徴量のみ数式を設定できます' };
    try {
      const ast = parse(formulaText);
      const bound = bind(ast, (n) => {
        const t = this.featureByName(n);
        return t ? t.id : null;
      });
      const refs = collectRefIds(bound);
      if (refs.has(featureId)) {
        throw new FormulaError('CYCLE', `循環参照: '${f.name}' は自分自身を参照しています`);
      }
      const cyclePath = this._findCycle(featureId, refs);
      if (cyclePath) {
        throw new FormulaError('CYCLE', `循環参照: ${cyclePath.map((id) => this.featureById(id).name).join(' → ')}`);
      }
      f.ast = bound;
      f.formulaText = formulaText.startsWith('=') ? formulaText : `=${formulaText}`;
      f.error = null;
      return { ok: true };
    } catch (e) {
      const err = { code: e.code || 'SYNTAX', message: e.message };
      f.error = err;
      f.ast = f.ast || null;
      return { ok: false, error: err.message, code: err.code };
    }
  }

  // featureId の参照が依存先をたどって自身に戻るか (既存DAGに対する循環検査)
  _findCycle(featureId, newRefs) {
    const visited = new Set();
    const stackPath = [];
    const depOf = (id) => {
      const f = this.featureById(id);
      if (!f || f.kind !== 'derived' || !f.ast) return [];
      return [...collectRefIds(f.ast)].filter((r) => {
        const rf = this.featureById(r);
        return rf && rf.kind === 'derived';
      });
    };
    const dfs = (id) => {
      if (id === featureId) return true;
      if (visited.has(id)) return false;
      visited.add(id);
      stackPath.push(id);
      for (const dep of depOf(id)) {
        if (dfs(dep)) return true;
      }
      stackPath.pop();
      return false;
    };
    for (const ref of newRefs) {
      const rf = this.featureById(ref);
      if (!rf || rf.kind !== 'derived') continue;
      if (dfs(ref)) {
        return [featureId, ...stackPath];
      }
    }
    return null;
  }

  // 依存DAGに基づくトポロジカル順序 (派生特徴量のみ)
  derivedOrder() {
    const derived = this.features.filter((f) => f.kind === 'derived');
    const edges = new Map(); // derived id -> depends on derived ids
    const idSet = new Set(derived.map((f) => f.id));
    for (const f of derived) {
      const deps = f.ast ? [...collectRefIds(f.ast)].filter((r) => idSet.has(r)) : [];
      edges.set(f.id, deps);
    }
    const order = [];
    const state = new Map();
    const visiting = [];
    const visit = (id) => {
      const st = state.get(id);
      if (st === 'done') return true;
      if (st === 'visiting') {
        return false; // cycle
      }
      state.set(id, 'visiting');
      visiting.push(id);
      for (const d of edges.get(id)) {
        if (!visit(d)) return false;
      }
      visiting.pop();
      state.set(id, 'done');
      order.push(id);
      return true;
    };
    for (const f of derived) {
      if (!visit(f.id)) {
        return { order, cyclic: true, cyclicIds: [...visiting] };
      }
    }
    return { order, cyclic: false, cyclicIds: [] };
  }

  // 派生特徴量の全再計算 (または変更起点の部分再計算)
  recompute(changedFeatureIds = null) {
    const { order, cyclic, cyclicIds } = this.derivedOrder();
    if (cyclic) {
      for (const id of cyclicIds) {
        const f = this.featureById(id);
        if (f) f.error = { code: 'CYCLE', message: `循環参照が検出されました: ${cyclicIds.map((c) => this.featureById(c).name).join(' → ')}` };
      }
    }
    let targets = order;
    if (changedFeatureIds && changedFeatureIds.length > 0) {
      const affected = this._affectedBy(changedFeatureIds);
      targets = order.filter((id) => affected.has(id));
    }
    for (const fid of targets) {
      const f = this.featureById(fid);
      if (!f || f.kind !== 'derived') continue;
      if (f.error && f.error.code === 'CYCLE') continue;
      this._recomputeFeature(f);
    }
    return { ok: true, recomputed: targets.length };
  }

  // 変更特徴量に依存する派生特徴量の(間接含む)集合
  _affectedBy(changedIds, out = new Set()) {
    for (const f of this.features) {
      if (f.kind !== 'derived' || !f.ast) continue;
      const refs = collectRefIds(f.ast);
      const direct = changedIds.some((c) => refs.has(c)) || changedIds.some((c) => out.has(c));
      if (direct && !out.has(f.id)) {
        out.add(f.id);
        this._affectedBy([f.id], out);
      }
    }
    return out;
  }

  _recomputeFeature(f) {
    for (const s of this.samples) {
      const key = this.cellKey(f.id, s.id);
      try {
        if (!f.ast) throw new FormulaError('SYNTAX', '数式が設定されていません');
        const v = evaluate(f.ast, (refId) => this.getValue(refId, s.id));
        this.derivedValues.set(key, { value: v, error: null });
      } catch (e) {
        const code = e.code || 'EVAL_ERROR';
        this.derivedValues.set(key, {
          value: null,
          error: { code, message: `${f.name} (Sample ${s.position + 1}): ${e.message}` },
        });
      }
    }
  }

  recomputeAll() {
    this.derivedValues.clear();
    return this.recompute();
  }

  // 保存された数式テキストからASTを再構築 (DB/JSON読込時)
  rebuildFormulas() {
    for (const f of this.features) {
      if (f.kind !== 'derived' || !f.formulaText) continue;
      try {
        f.ast = bind(parse(f.formulaText), (n) => {
          const t = this.featureByName(n);
          return t ? t.id : null;
        });
      } catch (e) {
        f.error = { code: e.code || 'SYNTAX', message: e.message };
      }
    }
  }

  // 派生特徴量の全セルエラー一覧
  collectErrors() {
    const errors = [];
    for (const f of this.features) {
      if (f.error) errors.push({ featureId: f.id, sampleId: null, ...f.error });
      if (f.kind === 'derived') {
        for (const s of this.samples) {
          const d = this.getDerived(f.id, s.id);
          if (d && d.error) errors.push({ featureId: f.id, sampleId: s.id, ...d.error });
        }
      }
    }
    return errors;
  }
}

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

module.exports = { Dataset, KINDS, astToText };
