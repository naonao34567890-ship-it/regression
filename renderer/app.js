'use strict';

// Regression Studio レンダラー。Excelライクなグリッド + 7画面のUI。

let state = {
  snapshot: null,
  anchor: null,      // 選択範囲アンカー {r, c} (r=特徴量行index(0=目的変数), c=サンプル列index)
  focus: null,       // アクティブセル
  editing: false,
  lastModel: null,
  lastModelId: null,
  models: [],
};

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];

// ============ ユーティリティ ============
function toast(msg, isError = false) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.toggle('error', isError);
  t.classList.remove('hidden');
  clearTimeout(toast._tm);
  toast._tm = setTimeout(() => t.classList.add('hidden'), 3500);
}

function confirmBox(title, text) {
  return new Promise((resolve) => {
    $('#confirm-title').textContent = title;
    $('#confirm-text').textContent = text;
    const modal = $('#confirm-modal');
    modal.classList.remove('hidden');
    const ok = $('#confirm-ok');
    const cancel = $('#confirm-cancel');
    const done = (val) => {
      modal.classList.add('hidden');
      ok.removeEventListener('click', onOk);
      cancel.removeEventListener('click', onCancel);
      resolve(val);
    };
    const onOk = () => done(true);
    const onCancel = () => done(false);
    ok.addEventListener('click', onOk);
    cancel.addEventListener('click', onCancel);
  });
}

function promptBox(title, defaultValue = '') {
  return new Promise((resolve) => {
    $('#prompt-title').textContent = title;
    const input = $('#prompt-input');
    input.value = defaultValue;
    const modal = $('#prompt-modal');
    modal.classList.remove('hidden');
    input.focus();
    input.select();
    const done = (val) => {
      modal.classList.add('hidden');
      input.removeEventListener('keydown', onKey);
      $('#prompt-ok').removeEventListener('click', onOk);
      $('#prompt-cancel').removeEventListener('click', onCancel);
      resolve(val);
    };
    const onOk = () => done(input.value);
    const onCancel = () => done(null);
    const onKey = (e) => {
      if (e.key === 'Enter') { e.preventDefault(); done(input.value); }
      if (e.key === 'Escape') done(null);
    };
    input.addEventListener('keydown', onKey);
    $('#prompt-ok').addEventListener('click', onOk);
    $('#prompt-cancel').addEventListener('click', onCancel);
  });
}

function setSaveStatus(kind, text) {
  const el = $('#save-status');
  el.className = 'status-chip';
  if (kind === 'saved') el.classList.add('saved');
  if (kind === 'failed') el.classList.add('failed');
  if (kind === 'busy') el.classList.add('busy');
  el.textContent = text;
}

function setCalcStatus(text) { $('#calc-status').textContent = text; }

async function call(label, fn) {
  setSaveStatus('busy', `保存中...`);
  setCalcStatus('計算中...');
  try {
    const r = await fn();
    if (r && r.ok === false) {
      setSaveStatus('failed', `保存失敗: ${r.error || ''}`);
      toast(r.error || 'エラーが発生しました', true);
      return r;
    }
    setSaveStatus('saved', `保存済み ${new Date().toLocaleTimeString('ja-JP')}`);
    setCalcStatus('計算完了');
    if (r && r.snapshot) applySnapshot(r.snapshot);
    return r;
  } catch (e) {
    setSaveStatus('failed', `保存失敗: ${e.message}`);
    toast(e.message, true);
    return { ok: false, error: e.message };
  }
}

function applySnapshot(snap) {
  state.snapshot = snap;
  const errCount = snap.errors ? snap.errors.length : 0;
  $('#error-chip').classList.toggle('hidden', errCount === 0);
  $('#error-chip').textContent = `⚠ エラー ${errCount}件`;
  renderAll();
}

// ============ ナビゲーション ============
$$('.nav-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    $$('.nav-btn').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    $$('.view').forEach((v) => v.classList.remove('active'));
    $(`#view-${btn.dataset.view}`).classList.add('active');
    if (btn.dataset.view === 'predict') renderPredictView();
    if (btn.dataset.view === 'model') renderModelView();
    if (btn.dataset.view === 'results') renderResultsView();
    if (btn.dataset.view === 'backup') renderBackupList();
    if (btn.dataset.view === 'formula') renderFormulaView();
    if (btn.dataset.view === 'features') renderFeaturesFull();
  });
});

function renderAll() {
  const fns = [
    ['grid', renderGrid],
    ['featurePanel', renderFeaturePanel],
    ['formulaView', renderFormulaView],
    ['modelView', renderModelView],
    ['resultsView', renderResultsView],
    ['predictView', renderPredictView],
  ];
  for (const [name, fn] of fns) {
    try { fn(); } catch (e) {
      console.error(`render ${name} failed:`, e);
      state.editing = false;
    }
  }
}

window.addEventListener('error', (e) => {
  state.editing = false;
  try { renderGrid(); } catch { /* noop */ }
  toast(`エラー: ${e.message}`, true);
});

// ============ グリッド ============
function featureRows() { return state.snapshot ? state.snapshot.features : []; }
function sampleCols() { return state.snapshot ? state.snapshot.samples : []; }

function cellInfo(r, c) {
  const feat = featureRows()[r];
  const smp = sampleCols()[c];
  if (!feat || !smp) return null;
  const snap = state.snapshot;
  if (feat.kind === 'derived') {
    const d = snap.derivedCells.find((x) => x.fid === feat.id && x.sid === smp.id);
    return { value: d ? d.value : null, error: d ? d.error : null, placeholder: false, derived: true };
  }
  const cell = snap.cells.find((x) => x.fid === feat.id && x.sid === smp.id);
  return {
    value: cell ? cell.value : null,
    placeholder: cell ? cell.placeholder : false,
    error: null,
    derived: false,
  };
}

function binaryInvalid(feat, info) {
  return feat.kind === 'binary' && info.value !== null && info.value !== 0 && info.value !== 1;
}

function renderGrid() {
  const table = $('#grid');
  table.innerHTML = '';
  const feats = featureRows();
  const samps = sampleCols();
  if (!feats.length || !samps.length) return;

  const headTr = document.createElement('tr');
  const corner = document.createElement('th');
  corner.className = 'row-head';
  corner.textContent = '項目名 ＼ サンプル';
  headTr.appendChild(corner);
  samps.forEach((s, ci) => {
    const th = document.createElement('th');
    th.textContent = s.name;
    th.title = 'ダブルクリックで名前変更 / 右クリックで操作';
    th.dataset.col = ci;
    if (state.focus && state.focus.c === ci) th.classList.add('col-selected');
    th.addEventListener('dblclick', () => editHeader(th, 'col', ci, s.name));
    th.addEventListener('mousedown', (e) => { if (e.button === 0) { selectColumn(ci, e.shiftKey); } });
    th.addEventListener('contextmenu', (e) => { e.preventDefault(); showCtxMenu(e, 'col', ci); });
    headTr.appendChild(th);
  });
  table.appendChild(headTr);

  feats.forEach((f, ri) => {
    const tr = document.createElement('tr');
    const th = document.createElement('th');
    th.className = 'row-head';
    if (state.focus && state.focus.r === ri) th.classList.add('row-selected');
    const nameSpan = document.createElement('span');
    nameSpan.textContent = f.name;
    th.appendChild(nameSpan);
    const kindBadge = document.createElement('span');
    kindBadge.className = 'kind-badge';
    kindBadge.textContent = kindLabel(f);
    th.appendChild(kindBadge);
    if (f.kind !== 'target' && !f.enabled) {
      const off = document.createElement('span');
      off.className = 'row-off-badge';
      off.textContent = '[対象外]';
      th.appendChild(off);
    }
    if (f.error) {
      const eb = document.createElement('span');
      eb.className = 'row-off-badge';
      eb.style.color = 'var(--err)';
      eb.textContent = '⚠数式';
      eb.title = f.error.message;
      th.appendChild(eb);
    }
    th.title = 'ダブルクリックで名前変更 / 右クリックで操作';
    th.addEventListener('dblclick', () => editHeader(th, 'row', ri, f.name));
    th.addEventListener('mousedown', (e) => { if (e.button === 0) selectRow(ri, e.shiftKey); });
    th.addEventListener('contextmenu', (e) => { e.preventDefault(); showCtxMenu(e, 'row', ri); });
    tr.appendChild(th);

    samps.forEach((s, ci) => {
      const td = document.createElement('td');
      const info = cellInfo(ri, ci);
      td.dataset.r = ri;
      td.dataset.c = ci;
      if (f.kind === 'target') td.classList.add('target-row');
      if (f.kind === 'derived') td.classList.add('derived-cell');
      if (f.kind !== 'target' && !f.enabled) td.classList.add('off-row');
      if (info && info.error) {
        td.classList.add('cell-error');
        td.textContent = '#ERROR';
        td.title = info.error.message;
      } else if (info) {
        td.textContent = formatValue(info.value);
        if (info.placeholder) td.classList.add('placeholder-val');
        if (binaryInvalid(f, info)) td.classList.add('binary-invalid');
        if (f.kind === 'binary' && info.value !== null && !info.placeholder) td.title = '二値 (0/1)';
        if (info.placeholder) td.title = '仮入力値 (初期値1) — 実データで上書きしてください';
      }
      if (state.focus && state.focus.r === ri && state.focus.c === ci) {
        td.classList.add('active-cell');
      } else if (inSelection(ri, ci)) {
        td.classList.add('selected');
      }
      td.addEventListener('mousedown', (e) => {
        if (state.editing) commitEdit(true);
        if (e.shiftKey) { state.focus = { r: ri, c: ci }; }
        else { state.anchor = { r: ri, c: ci }; state.focus = { r: ri, c: ci }; }
        renderGrid();
        e.preventDefault();
      });
      td.addEventListener('dblclick', () => beginEdit(ri, ci));
      tr.appendChild(td);
    });
    table.appendChild(tr);
  });
  placeFillHandle(table);
  updateDatalist();
}

function kindLabel(f) {
  if (f.kind === 'target') return '目的変数';
  if (f.kind === 'binary') return '二値';
  if (f.kind === 'derived') return f.derivedBinary ? '派生(二値)' : '派生';
  return `連続値·次數${f.degree}`.replace('次數', f.degree + '次');
}

function formatValue(v) {
  if (v === null || v === undefined) return '';
  if (typeof v !== 'number') return String(v);
  if (Number.isInteger(v)) return String(v);
  const s = String(Math.round(v * 1e10) / 1e10);
  return s;
}

function inSelection(r, c) {
  if (!state.anchor || !state.focus) return false;
  const r1 = Math.min(state.anchor.r, state.focus.r), r2 = Math.max(state.anchor.r, state.focus.r);
  const c1 = Math.min(state.anchor.c, state.focus.c), c2 = Math.max(state.anchor.c, state.focus.c);
  return r >= r1 && r <= r2 && c >= c1 && c <= c2;
}

function selectionRange() {
  if (!state.anchor || !state.focus) return null;
  return {
    r1: Math.min(state.anchor.r, state.focus.r), r2: Math.max(state.anchor.r, state.focus.r),
    c1: Math.min(state.anchor.c, state.focus.c), c2: Math.max(state.anchor.c, state.focus.c),
  };
}

function selectRow(ri, additive) {
  const c = state.focus ? state.focus.c : 0;
  state.anchor = { r: ri, c: 0 };
  state.focus = { r: additive && state.focus ? state.focus.r : ri, c: additive && state.focus ? state.focus.c : sampleCols().length - 1 };
  if (!additive) state.focus = { r: ri, c: sampleCols().length - 1 };
  renderGrid();
}

function selectColumn(ci, additive) {
  const r = state.focus ? state.focus.r : 0;
  state.anchor = { r: 0, c: ci };
  state.focus = additive && state.focus ? { r, c: ci } : { r: featureRows().length - 1, c: ci };
  renderGrid();
}

// ヘッダ名変更 (インライン)
function editHeader(th, type, idx, current) {
  const input = document.createElement('input');
  input.value = current;
  th.innerHTML = '';
  th.appendChild(input);
  input.focus();
  input.select();
  const finish = async (save) => {
    const val = input.value;
    th.textContent = current;
    if (!save || val === current) { renderGrid(); return; }
    if (type === 'row') {
      const f = featureRows()[idx];
      await call('renameFeature', () => window.api.renameFeature({ id: f.id, name: val }));
    } else {
      const s = sampleCols()[idx];
      await call('renameSample', () => window.api.renameSample({ id: s.id, name: val }));
    }
  };
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); finish(true); }
    if (e.key === 'Escape') finish(false);
  });
  input.addEventListener('blur', () => finish(true));
}

// ============ セル編集 ============
function beginEdit(r, c, initial) {
  const info = cellInfo(r, c);
  const feat = featureRows()[r];
  if (!feat) return;
  if (feat.kind === 'derived') {
    toast('派生特徴量のセルは数式から自動計算されます(行見出し右クリック→数式設定で編集)', true);
    return;
  }
  const td = $(`#grid td[data-r="${r}"][data-c="${c}"]`);
  if (!td || state.editing) return;
  state.editing = true;
  td.classList.add('editing');
  td.innerHTML = '';
  const input = document.createElement('input');
  input.value = info && info.value !== null && !info.placeholder ? String(info.value) : (initial || '');
  td.appendChild(input);
  input.focus();
  input.setSelectionRange(input.value.length, input.value.length);
  input.addEventListener('keydown', async (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      await commitEdit();
      moveCell(1, 0);
    } else if (e.key === 'Tab') {
      e.preventDefault();
      await commitEdit();
      moveCell(0, e.shiftKey ? -1 : 1);
    } else if (e.key === 'Escape') {
      state.editing = false;
      renderGrid();
    }
    e.stopPropagation();
  });
  input.addEventListener('blur', () => { if (state.editing) commitEdit(); });
}

async function commitEdit(silent = false) {
  const input = $('#grid td input');
  state.editing = false;
  if (!input) return;
  const td = input.closest('td');
  if (!td) return;
  const r = Number(td.dataset.r), c = Number(td.dataset.c);
  const feat = featureRows()[r];
  const smp = sampleCols()[c];
  if (!feat || !smp) { renderGrid(); return; }
  const raw = input.value.trim();
  let value = raw === '' ? null : Number(raw);
  if (raw !== '' && !Number.isFinite(value)) {
    toast(`'${raw}' は数値ではありません。入力は取り消されました`, true);
    renderGrid();
    return;
  }
  if (feat.kind === 'binary' && value !== null && value !== 0 && value !== 1) {
    toast(`二値特徴量 '${feat.name}' の値は 0 または 1 です。入力は取り消されました`, true);
    renderGrid();
    return;
  }
  const r2 = await call('setCell', () => window.api.setCell({ featureId: feat.id, sampleId: smp.id, value }));
  if (!r2.ok || silent) renderGrid();
}

function moveCell(dr, dc) {
  if (!state.focus) return;
  const r = Math.max(0, Math.min(featureRows().length - 1, state.focus.r + dr));
  const c = Math.max(0, Math.min(sampleCols().length - 1, state.focus.c + dc));
  state.anchor = { r, c };
  state.focus = { r, c };
  renderGrid();
  const td = $(`#grid td[data-r="${r}"][data-c="${c}"]`);
  if (td) td.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

// キーボード操作
document.addEventListener('keydown', (e) => {
  const t = e.target;
  if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
  if (!$('#prompt-modal').classList.contains('hidden')) return;
  if (state.editing) return;
  const inGrid = $('#view-data').classList.contains('active');
  if (!inGrid) return;
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c') { copySelection(); e.preventDefault(); return; }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'v') { pasteClipboard(); e.preventDefault(); return; }
  if (e.key === 'Enter') {
    if (state.focus) { beginEdit(state.focus.r, state.focus.c); e.preventDefault(); }
    return;
  }
  if (e.key === 'Tab') { moveCell(0, e.shiftKey ? -1 : 1); e.preventDefault(); return; }
  if (e.key === 'ArrowDown') { moveCell(1, 0); e.preventDefault(); return; }
  if (e.key === 'ArrowUp') { moveCell(-1, 0); e.preventDefault(); return; }
  if (e.key === 'ArrowLeft') { moveCell(0, -1); e.preventDefault(); return; }
  if (e.key === 'ArrowRight') { moveCell(0, 1); e.preventDefault(); return; }
  if (e.key === 'Delete' || e.key === 'Backspace') { clearSelection(); e.preventDefault(); return; }
  if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && state.focus) {
    e.preventDefault();
    beginEdit(state.focus.r, state.focus.c, e.key);
  }
});

async function copySelection() {
  const sel = selectionRange();
  if (!sel) return;
  const lines = [];
  for (let r = sel.r1; r <= sel.r2; r++) {
    const cells = [];
    for (let c = sel.c1; c <= sel.c2; c++) {
      const info = cellInfo(r, c);
      cells.push(info ? (info.value === null ? '' : String(info.value)) : '');
    }
    lines.push(cells.join('\t'));
  }
  const text = lines.join('\n');
  try {
    await navigator.clipboard.writeText(text);
    toast('コピーしました (タブ区切り: Excelにそのまま貼り付け可能)');
  } catch {
    toast('クリップボードへのアクセスに失敗しました', true);
  }
}

async function pasteClipboard() {
  if (!state.focus) return;
  let text;
  try { text = await navigator.clipboard.readText(); } catch { toast('クリップボードを読み取れません', true); return; }
  if (!text) return;
  const grid = text.replace(/\r/g, '').split('\n').filter((l) => l !== '').map((l) => l.split('\t'));
  const updates = [];
  const feats = featureRows();
  const samps = sampleCols();
  for (let i = 0; i < grid.length; i++) {
    for (let j = 0; j < grid[i].length; j++) {
      const r = state.focus.r + i;
      const c = state.focus.c + j;
      if (r >= feats.length || c >= samps.length) continue;
      const feat = feats[r];
      if (feat.kind === 'derived') continue;
      const raw = grid[i][j].trim();
      const value = raw === '' ? null : Number(raw);
      if (raw !== '' && !Number.isFinite(value)) {
        toast(`貼り付けエラー: '${raw}' は数値ではありません`, true);
        return;
      }
      updates.push({ featureId: feat.id, sampleId: samps[c].id, value });
    }
  }
  if (updates.length === 0) return;
  await call('setCells', () => window.api.setCells({ updates }));
  toast(`${updates.length}セルを貼り付けました`);
}

async function clearSelection() {
  const sel = selectionRange();
  if (!sel) return;
  const updates = [];
  const feats = featureRows();
  const samps = sampleCols();
  for (let r = sel.r1; r <= sel.r2; r++) {
    for (let c = sel.c1; c <= sel.c2; c++) {
      const feat = feats[r];
      if (feat.kind === 'derived') continue;
      updates.push({ featureId: feat.id, sampleId: samps[c].id, value: null });
    }
  }
  if (updates.length) await call('clear', () => window.api.setCells({ updates }));
}

// ============ オートフィル ============
function placeFillHandle(table) {
  const sel = selectionRange();
  if (!sel) return;
  const td = table.querySelector(`td[data-r="${sel.r2}"][data-c="${sel.c2}"]`);
  if (!td) return;
  const handle = document.createElement('div');
  handle.id = 'fill-handle';
  td.classList.add('fill-handle-cell');
  td.appendChild(handle);
  handle.addEventListener('mousedown', (e) => {
    e.preventDefault();
    e.stopPropagation();
    const targetTd = e.target.closest('td');
    const onMove = (ev) => {
      const over = document.elementFromPoint(ev.clientX, ev.clientY);
      const tdOver = over && over.closest ? over.closest('#grid td') : null;
      if (tdOver) autofillPreview = { r: Number(tdOver.dataset.r), c: Number(tdOver.dataset.c) };
    };
    const onUp = async (ev) => {
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
      const over = document.elementFromPoint(ev.clientX, ev.clientY);
      const tdOver = over && over.closest ? over.closest('#grid td') : null;
      if (tdOver) {
        await autofill(sel, { r: Number(tdOver.dataset.r), c: Number(tdOver.dataset.c) });
      }
    };
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
    void targetTd;
  });
}

let autofillPreview = null;

async function autofill(sel, to) {
  const feats = featureRows();
  const samps = sampleCols();
  const updates = [];
  const dr = to.r - sel.r2;
  const dc = to.c - sel.c2;
  const hasData = (r, c) => r < feats.length && c < samps.length && r >= 0 && c >= 0;

  if (dr > 0) {
    for (let c = sel.c1; c <= sel.c2; c++) {
      const colVals = [];
      for (let r = sel.r1; r <= sel.r2; r++) {
        const info = cellInfo(r, c);
        colVals.push(info ? info.value : null);
      }
      const feat = feats[sel.r1];
      if (feat && feat.kind === 'derived') continue;
      for (let k = 1; k <= dr; k++) {
        const r = sel.r2 + k;
        if (!hasData(r, c)) break;
        updates.push({ featureId: feat.id, sampleId: samps[c].id, value: nextAutofillValue(colVals, colVals.length - 1 + k) });
      }
    }
  }
  if (dc > 0) {
    for (let r = sel.r1; r <= sel.r2; r++) {
      const rowVals = [];
      for (let c = sel.c1; c <= sel.c2; c++) {
        const info = cellInfo(r, c);
        rowVals.push(info ? info.value : null);
      }
      const feat = feats[r];
      if (feat.kind === 'derived') continue;
      for (let k = 1; k <= dc; k++) {
        const c = sel.c2 + k;
        if (!hasData(r, c)) break;
        updates.push({ featureId: feat.id, sampleId: samps[c].id, value: nextAutofillValue(rowVals, rowVals.length - 1 + k) });
      }
    }
  }
  if (updates.length) {
    await call('autofill', () => window.api.setCells({ updates }));
    toast(`${updates.length}セルをオートフィルしました`);
  }
}

function nextAutofillValue(vals, targetIdx) {
  const nums = vals.filter((v) => v !== null && Number.isFinite(v));
  if (nums.length >= 2) {
    const step = nums[nums.length - 1] - nums[nums.length - 2];
    if (step !== 0) {
      const anchor = nums.length - 1;
      return Math.round((nums[anchor] + step * (targetIdx - anchor)) * 1e10) / 1e10;
    }
  }
  return nums.length ? nums[nums.length - 1] : 1;
}

// ============ コンテキストメニュー ============
function showCtxMenu(e, type, idx) {
  const menu = $('#ctx-menu');
  menu.innerHTML = '';
  const items = type === 'row'
    ? [
        { label: '名前を変更', fn: () => renameFeatureFlow(idx) },
        { label: '数式を設定', fn: () => setFormulaFlow(idx), guard: featureRows()[idx].kind !== 'derived' },
        { label: '上へ移動', fn: () => call('moveFeature', () => window.api.moveFeature({ id: featureRows()[idx].id, direction: -1 })), guard: idx <= 1 },
        { label: '下へ移動', fn: () => call('moveFeature', () => window.api.moveFeature({ id: featureRows()[idx].id, direction: 1 })), guard: idx === 0 || idx >= featureRows().length - 1 },
        { label: '解析対象 ON/OFF', fn: () => { const f = featureRows()[idx]; call('toggle', () => window.api.setFeatureConfig({ id: f.id, enabled: !f.enabled })); }, guard: idx === 0 },
        { label: '削除', fn: () => removeFeatureFlow(idx), danger: true, guard: idx === 0 },
      ]
    : [
        { label: '名前を変更', fn: () => renameSampleFlow(idx) },
        { label: '左へ移動', fn: () => call('moveSample', () => window.api.moveSample({ id: sampleCols()[idx].id, direction: -1 })), guard: idx === 0 },
        { label: '右へ移動', fn: () => call('moveSample', () => window.api.moveSample({ id: sampleCols()[idx].id, direction: 1 })), guard: idx === sampleCols().length - 1 },
        { label: '削除', fn: () => removeSampleFlow(idx), danger: true, guard: sampleCols().length <= 1 },
      ];
  for (const it of items) {
    if (it.skip) continue;
    if (it.guard) continue;
    const div = document.createElement('div');
    div.textContent = it.label;
    if (it.danger) div.classList.add('danger');
    div.addEventListener('click', () => { menu.classList.add('hidden'); it.fn(); });
    menu.appendChild(div);
  }
  menu.classList.remove('hidden');
  menu.style.left = `${e.clientX}px`;
  menu.style.top = `${e.clientY}px`;
  const close = (ev) => {
    if (ev && ev.target && menu.contains(ev.target)) return;
    menu.classList.add('hidden');
    document.removeEventListener('mousedown', close, true);
  };
  setTimeout(() => document.addEventListener('mousedown', close, true), 0);
}

async function renameFeatureFlow(idx) {
  const f = featureRows()[idx];
  const name = await promptBox(`'${f.name}' の新しい名前`, f.name);
  if (name === null || name.trim() === '' || name === f.name) return;
  await call('renameFeature', () => window.api.renameFeature({ id: f.id, name }));
}

async function renameSampleFlow(idx) {
  const s = sampleCols()[idx];
  const name = await promptBox(`'${s.name}' の新しい名前`, s.name);
  if (name === null || name.trim() === '' || name === s.name) return;
  await call('renameSample', () => window.api.renameSample({ id: s.id, name }));
}

async function setFormulaFlow(idx) {
  const f = featureRows()[idx];
  const formula = await promptBox(`派生特徴量 '${f.name}' の数式 (例: =Feature 1*Feature 2)`, f.formulaText || '');
  if (formula === null || formula.trim() === '') return;
  const r = await call('setFormula', () => window.api.setFormula({ id: f.id, formulaText: formula }));
  if (r.ok) toast('数式を更新しました');
}

async function removeFeatureFlow(idx) {
  const f = featureRows()[idx];
  const ok = await confirmBox('特徴量の削除', `特徴量 '${f.name}' を削除しますか?\n(派生特徴量から参照されている場合は削除できません)`);
  if (ok) await call('removeFeature', () => window.api.removeFeature({ id: f.id }));
}

async function removeSampleFlow(idx) {
  const s = sampleCols()[idx];
  const ok = await confirmBox('サンプルの削除', `サンプル '${s.name}' を削除しますか?`);
  if (ok) await call('removeSample', () => window.api.removeSample({ id: s.id }));
}

// ============ 特徴量設定 ============
function renderFeaturesFull() {
  const el = $('#features-full');
  if (!el || !state.snapshot) return;
  el.innerHTML = '';
  featureRows().forEach((f) => el.appendChild(featureCard(f, false)));
}

function featureCard(f, compact) {
  const card = document.createElement('div');
  card.className = 'feature-card';
  if (f.kind !== 'target' && !f.enabled) card.classList.add('off');

  const name = document.createElement('span');
  name.className = 'fname';
  name.textContent = f.name;
  name.title = 'クリックで名前変更';
  name.style.cursor = 'pointer';
  name.addEventListener('click', async () => {
    const idx = featureRows().indexOf(f);
    await renameFeatureFlow(idx);
  });
  card.appendChild(name);

  const kindB = document.createElement('span');
  kindB.className = 'badge';
  kindB.textContent = f.kind === 'target' ? '目的変数' : f.kind === 'binary' ? '二値' : f.kind === 'derived' ? '派生' : '連続値';
  if (f.kind === 'target') kindB.classList.add('target');
  if (f.kind === 'binary') kindB.classList.add('binary');
  if (f.kind === 'derived') kindB.classList.add('derived');
  card.appendChild(kindB);

  if (f.kind !== 'target') {
    const enB = document.createElement('button');
    enB.className = 'badge';
    enB.textContent = f.enabled ? '解析対象 ON' : '解析対象 OFF';
    enB.classList.add(f.enabled ? 'on' : 'off');
    enB.addEventListener('click', async () => {
      const r = await call('toggleFeature', () => window.api.setFeatureConfig({ id: f.id, enabled: !f.enabled }));
      if (r.ok) toast(`'${f.name}' を解析対象${f.enabled ? 'OFF' : 'ON'}にしました`);
    });
    card.appendChild(enB);

    if (f.kind !== 'binary' && !(f.kind === 'derived' && f.derivedBinary)) {
      const deg = document.createElement('label');
      deg.textContent = '次数 ';
      const degSel = document.createElement('select');
      for (let d = 1; d <= 6; d++) {
        const o = document.createElement('option');
        o.value = d;
        o.textContent = d;
        if (f.degree === d) o.selected = true;
        degSel.appendChild(o);
      }
      degSel.addEventListener('change', () => call('degree', () => window.api.setFeatureConfig({ id: f.id, degree: Number(degSel.value) })));
      deg.appendChild(degSel);
      card.appendChild(deg);
    } else {
      const note = document.createElement('span');
      note.className = 'badge';
      note.textContent = '次数 1 (固定)';
      card.appendChild(note);
    }

    if (f.kind !== 'derived') {
      const kindSel = document.createElement('select');
      const cb = document.createElement('option');
      cb.value = 'binary';
      cb.textContent = '二値';
      const cc = document.createElement('option');
      cc.value = 'continuous';
      cc.textContent = '連続値';
      kindSel.appendChild(cb);
      kindSel.appendChild(cc);
      kindSel.value = f.kind;
      kindSel.addEventListener('change', () => call('kind', () => window.api.setFeatureConfig({ id: f.id, kind: kindSel.value })));
      card.appendChild(kindSel);
    } else {
      const kindSel = document.createElement('select');
      const cc = document.createElement('option');
      cc.value = 'continuous';
      cc.textContent = '連続値';
      const cb = document.createElement('option');
      cb.value = 'binary';
      cb.textContent = '二値';
      kindSel.appendChild(cc);
      kindSel.appendChild(cb);
      kindSel.value = f.derivedBinary ? 'binary' : 'continuous';
      kindSel.addEventListener('change', () => call('derivedKind', () => window.api.setFeatureConfig({ id: f.id, kind: kindSel.value })));
      card.appendChild(kindSel);
    }

    if (f.kind === 'derived') {
      const fRow = document.createElement('div');
      fRow.style.cssText = 'display:flex;gap:6px;width:100%;margin-top:4px;';
      const fInput = document.createElement('input');
      fInput.type = 'text';
      fInput.value = f.formulaText || '';
      fInput.placeholder = '=Feature 1*Feature 2';
      fInput.setAttribute('list', 'feature-names');
      fInput.style.flex = '1';
      fInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') call('setFormula', () => window.api.setFormula({ id: f.id, formulaText: fInput.value }));
      });
      const fBtn = document.createElement('button');
      fBtn.textContent = '数式適用';
      fBtn.addEventListener('click', () => call('setFormula', () => window.api.setFormula({ id: f.id, formulaText: fInput.value })));
      fRow.appendChild(fInput);
      fRow.appendChild(fBtn);
      card.appendChild(fRow);
    }

    const del = document.createElement('button');
    del.textContent = '削除';
    del.className = 'danger';
    del.addEventListener('click', () => {
      const idx = featureRows().indexOf(f);
      removeFeatureFlow(idx);
    });
    card.appendChild(del);
  }

  if (f.error) {
    const fe = document.createElement('div');
    fe.className = 'ferror';
    fe.textContent = `⚠ ${f.error.message}`;
    card.appendChild(fe);
  }
  void compact;
  return card;
}

function renderFeaturePanel() {
  const list = $('#feature-config-list');
  if (!list || !state.snapshot) return;
  list.innerHTML = '';
  featureRows().forEach((f) => {
    list.appendChild(featureCard(f, true));
  });
  const addRow = document.createElement('div');
  addRow.className = 'form-row';
  const b1 = document.createElement('button');
  b1.textContent = '+ 連続値';
  b1.addEventListener('click', () => call('addFeature', () => window.api.addFeature({ kind: 'continuous' })));
  const b2 = document.createElement('button');
  b2.textContent = '+ 二値';
  b2.addEventListener('click', () => call('addFeature', () => window.api.addFeature({ kind: 'binary' })));
  const b3 = document.createElement('button');
  b3.textContent = '+ 派生(数式)';
  b3.addEventListener('click', async () => {
    const formula = await promptBox("派生特徴量の数式 (例: =Feature 1*Feature 2)");
    if (formula === null || formula.trim() === '') return;
    const name = await promptBox('項目名 (空欄で自動命名)', '');
    await call('addDerived', () => window.api.addDerivedFeature({ name: name || undefined, formulaText: formula }));
  });
  const b4 = document.createElement('button');
  b4.textContent = '+ サンプル';
  b4.addEventListener('click', () => call('addSample', () => window.api.addSample({ count: 1 })));
  addRow.appendChild(b1);
  addRow.appendChild(b2);
  addRow.appendChild(b3);
  addRow.appendChild(b4);
  list.appendChild(addRow);
  renderFeaturesFull();
}

// ============ 数式・派生特徴量 ============
function updateDatalist() {
  const dl = $('#feature-names');
  if (!dl || !state.snapshot) return;
  dl.innerHTML = '';
  featureRows().forEach((f) => {
    if (f.kind === 'target') return;
    const o = document.createElement('option');
    o.value = f.name;
    dl.appendChild(o);
  });
}

function renderFormulaView() {
  const list = $('#formula-list');
  if (!list || !state.snapshot) return;
  list.innerHTML = '';
  const derived = featureRows().filter((f) => f.kind === 'derived');
  if (derived.length === 0) {
    const p = document.createElement('p');
    p.className = 'note';
    p.textContent = '派生特徴量はありません。下のフォームから追加してください。';
    list.appendChild(p);
  }
  derived.forEach((f) => {
    const card = document.createElement('div');
    card.className = 'formula-card';
    const row = document.createElement('div');
    row.className = 'form-row';
    const nameInput = document.createElement('input');
    nameInput.type = 'text';
    nameInput.value = f.name;
    nameInput.style.width = '160px';
    nameInput.addEventListener('change', () => call('rename', () => window.api.renameFeature({ id: f.id, name: nameInput.value })));
    const formulaInput = document.createElement('input');
    formulaInput.type = 'text';
    formulaInput.value = f.formulaText || '';
    formulaInput.style.flex = '1';
    formulaInput.setAttribute('list', 'feature-names');
    formulaInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') call('setFormula', () => window.api.setFormula({ id: f.id, formulaText: formulaInput.value }));
    });
    const applyBtn = document.createElement('button');
    applyBtn.textContent = '適用';
    applyBtn.addEventListener('click', () => call('setFormula', () => window.api.setFormula({ id: f.id, formulaText: formulaInput.value })));
    const delBtn = document.createElement('button');
    delBtn.textContent = '削除';
    delBtn.className = 'danger';
    delBtn.addEventListener('click', () => call('removeFeature', () => window.api.removeFeature({ id: f.id })));
    row.appendChild(nameInput);
    row.appendChild(formulaInput);
    row.appendChild(applyBtn);
    row.appendChild(delBtn);
    card.appendChild(row);
    const status = document.createElement('div');
    if (f.error) {
      status.className = 'ferr';
      status.textContent = `⚠ ${f.error.message}`;
    } else {
      status.className = 'fok';
      status.textContent = '✓ 有効';
    }
    card.appendChild(status);
    const cellErrors = state.snapshot.errors.filter((e) => e.featureId === f.id && e.sampleId);
    if (cellErrors.length > 0) {
      const ce = document.createElement('div');
      ce.className = 'ferr';
      ce.textContent = `セル計算エラー ${cellErrors.length}件: ${cellErrors.slice(0, 3).map((e) => e.message).join(' / ')}${cellErrors.length > 3 ? ' ...' : ''}`;
      card.appendChild(ce);
    }
    list.appendChild(card);
  });
  const errBox = $('#formula-errors');
  errBox.innerHTML = '';
  const allCellErrors = state.snapshot.errors.filter((e) => e.sampleId);
  if (allCellErrors.length) {
    allCellErrors.slice(0, 10).forEach((e) => {
      const d = document.createElement('div');
      d.className = 'err-item';
      d.textContent = `⚠ ${e.message}`;
      errBox.appendChild(d);
    });
  }
}

$('#btn-create-derived').addEventListener('click', async () => {
  const name = $('#new-derived-name').value.trim();
  const formula = $('#new-derived-formula').value.trim();
  if (!formula) { toast('数式を入力してください', true); return; }
  const r = await call('addDerived', () => window.api.addDerivedFeature({ name: name || undefined, formulaText: formula }));
  if (r.ok) {
    $('#new-derived-name').value = '';
    $('#new-derived-formula').value = '';
    toast(`派生特徴量を追加しました`);
    $$('.nav-btn').forEach((b) => b.classList.remove('active'));
    $(`.nav-btn[data-view="data"]`).classList.add('active');
    $$('.view').forEach((v) => v.classList.remove('active'));
    $('#view-data').classList.add('active');
  }
});

// ============ ツールバー ============
$('#btn-add-sample').addEventListener('click', () => call('addSample', () => window.api.addSample({ count: 1 })));
$('#btn-add-feature').addEventListener('click', () => call('addFeature', () => window.api.addFeature({ kind: 'continuous' })));
$('#btn-add-derived').addEventListener('click', () => {
  $$('.nav-btn').forEach((b) => b.classList.remove('active'));
  $(`.nav-btn[data-view="formula"]`).classList.add('active');
  $$('.view').forEach((v) => v.classList.remove('active'));
  $('#view-formula').classList.add('active');
  $('#new-derived-formula').focus();
});
$('#btn-del-row').addEventListener('click', () => {
  if (!state.focus) return;
  removeFeatureFlow(state.focus.r);
});
$('#btn-del-col').addEventListener('click', () => {
  if (!state.focus) return;
  removeSampleFlow(state.focus.c);
});

async function saveExport(defaultName, filters, getData) {
  const r = await window.api.showSaveDialog({ defaultName, filters });
  if (r.canceled || !r.filePath) return;
  const data = await getData();
  if (!data.ok) { toast(data.error || 'エクスポートに失敗しました', true); return; }
  const w = await window.api.writeFile({ filePath: r.filePath, text: data.text, dataBase64: data.dataBase64 });
  if (w.ok) toast(`保存しました: ${r.filePath}`);
  else toast(`保存失敗: ${w.error}`, true);
}

$('#btn-export-csv').addEventListener('click', () => saveExport('data.csv', [{ name: 'CSV', extensions: ['csv'] }], () => window.api.exportCSV()));
$('#btn-export-xlsx').addEventListener('click', () => saveExport('data.xlsx', [{ name: 'Excel', extensions: ['xlsx'] }], () => window.api.exportXlsx()));
$('#btn-import-csv').addEventListener('click', () => importFileFlow('csv'));
$('#btn-import-xlsx').addEventListener('click', () => importFileFlow('xlsx'));

async function importFileFlow(format) {
  const filters = format === 'csv' ? [{ name: 'CSV', extensions: ['csv'] }] : [{ name: 'Excel', extensions: ['xlsx'] }];
  const r = await window.api.showOpenDialog({ filters });
  if (r.canceled || !r.filePaths.length) return;
  const f = await window.api.readFile({ filePath: r.filePaths[0] });
  if (!f.ok) { toast(`読み込み失敗: ${f.error}`, true); return; }
  const ok = await confirmBox(
    'インポート確認',
    `現在のデータを置き換えて ${r.filePaths[0]} を読み込みますか?\n(1行目=ヘッダ、2行目以降=サンプル。先頭列=目的変数)\n現在のデータはバックアップしてから復元できます。`
  );
  if (!ok) return;
  await window.api.createBackup({ label: 'pre-import' });
  const res = await call('import', () => window.api.importData({ format, dataBase64: f.dataBase64 }));
  if (res.ok) toast(`インポート完了: ${res.imported.samples}サンプル / ${res.imported.features}特徴量`);
}

// ============ モデル設定 ============
function renderModelView() {
  const el = $('#design-preview');
  if (!el || !state.snapshot) return;
  el.innerHTML = '';
  const feats = featureRows().filter((f) => f.kind !== 'target' && f.enabled);
  if (feats.length === 0) {
    el.innerHTML = '<p class="note">解析対象ONの特徴量がありません。</p>';
    return;
  }
  const tbl = document.createElement('table');
  tbl.className = 'data-table';
  const trh = document.createElement('tr');
  ['特徴量', '種類', '次数', '生成される項'].forEach((h) => {
    const th = document.createElement('th');
    th.textContent = h;
    trh.appendChild(th);
  });
  tbl.appendChild(trh);
  let total = 0;
  feats.forEach((f) => {
    const tr = document.createElement('tr');
    const kind = f.kind === 'binary' || (f.kind === 'derived' && f.derivedBinary) ? '二値' : '連続値';
    const cols = kind === '二値' ? 1 : f.degree;
    total += cols;
    [f.name, kind, String(kind === '二値' ? 1 : f.degree), Array.from({ length: cols }, (_, i) => (i === 0 ? f.name : `${f.name}^${i + 1}`)).join(', ')]
      .forEach((v) => {
        const td = document.createElement('td');
        td.textContent = v;
        td.style.textAlign = 'left';
        tr.appendChild(td);
      });
    tbl.appendChild(tr);
  });
  el.appendChild(tbl);
  const info = document.createElement('p');
  info.className = 'note';
  const n = sampleCols().length;
  info.textContent = `回帰項数 (切片含む): ${total + 1} / サンプル数: ${n} / 残差自由度 (ランクフル時): ${n - (total + 1)}`;
  if (n < total + 2) info.textContent += ' ⚠ サンプル数が項数に対して不足しています (過学習の危険)';
  el.appendChild(info);
}

$('#btn-train').addEventListener('click', async () => {
  const ridge = Number($('#ridge-lambda').value) || 0;
  const cvSel = $('#cv-folds').value;
  const cvFolds = cvSel === 'auto' ? undefined : Number(cvSel);
  $('#train-status').textContent = '学習中...';
  const r = await call('train', () => window.api.train({ ridge, cvFolds }));
  if (r.ok) {
    state.lastModel = r.model;
    state.lastModelId = r.modelId;
    $('#train-status').textContent = `学習完了 (モデルID: ${r.modelId})`;
    toast('学習が完了しました');
    $$('.nav-btn').forEach((b) => b.classList.remove('active'));
    $(`.nav-btn[data-view="results"]`).classList.add('active');
    $$('.view').forEach((v) => v.classList.remove('active'));
    $('#view-results').classList.add('active');
  } else {
    $('#train-status').textContent = '';
  }
});

// ============ 学習結果 ============
function renderResultsView() {
  const body = $('#results-body');
  if (!body || !state.lastModel) return;
  const m = state.lastModel;
  body.innerHTML = '';

  if (state.snapshot && (m.dataVersion === undefined || m.dataVersion !== state.snapshot.dataVersion)) {
    const stale = document.createElement('div');
    stale.className = 'warn-box';
    stale.innerHTML = '<strong>⚠ 学習後にデータが変更されています。</strong><br>表示中の結果は現在のデータに基づいていません。「回帰モデル設定」で再学習してください。';
    body.appendChild(stale);
  }

  const warnBox = document.createElement('div');
  if (m.warnings && m.warnings.length) {
    warnBox.className = 'warn-box';
    warnBox.innerHTML = `<strong>⚠ 警告 (${m.warnings.length}件)</strong><br>` + m.warnings.map((w) => `• ${escapeHtml(w)}`).join('<br>');
  } else {
    warnBox.className = 'ok-box';
    warnBox.textContent = '✓ 数値的な警告はありません';
  }
  body.appendChild(warnBox);

  const grid = document.createElement('div');
  grid.className = 'metrics-grid';
  const addMetric = (label, val) => {
    const box = document.createElement('div');
    box.className = 'metric-box';
    const v = document.createElement('div');
    v.className = 'val';
    v.textContent = val;
    const l = document.createElement('div');
    l.className = 'lbl';
    l.textContent = label;
    box.appendChild(v);
    box.appendChild(l);
    grid.appendChild(box);
  };
  addMetric('学習 R²', fmt(m.metrics.r2));
  addMetric('学習 RMSE (正規化)', fmt(m.metrics.rmse));
  addMetric('学習 MAE (正規化)', fmt(m.metrics.mae));
  addMetric('サンプル数', String(m.n));
  addMetric('使用特徴量数', String(m.featureIds.length));
  addMetric('回帰項数', String(m.p));
  addMetric('ランク', String(m.rank));
  addMetric('自由度', String(m.n - 0));
  addMetric('残差自由度', String(m.residualDof));
  addMetric('条件数(推定)', Number.isFinite(m.conditionEstimate) ? fmtExp(m.conditionEstimate) : '∞');
  body.appendChild(grid);

  if (m.cv && !m.cv.skipped) {
    const cvBox = document.createElement('div');
    cvBox.className = 'card';
    cvBox.innerHTML = `<h3>交差検証 (${m.cv.k}-fold、正規化パラメータは各学習分割のみから計算)</h3>
      <p>検証 R²: <strong>${fmt(m.cv.r2)}</strong> / 検証 RMSE: <strong>${fmt(m.cv.rmse)}</strong> / 検証 MAE: <strong>${fmt(m.cv.mae)}</strong></p>
      <table class="data-table"><tr><th>fold</th><th>nTest</th><th>R²</th><th>RMSE</th><th>MAE</th><th>rank</th></tr>
      ${m.cv.results.map((r) => `<tr><td>${r.fold}</td><td>${r.nTest}</td><td>${fmt(r.r2)}</td><td>${fmt(r.rmse)}</td><td>${fmt(r.mae)}</td><td>${r.rank}</td></tr>`).join('')}
      </table>`;
    body.appendChild(cvBox);
  } else if (m.cv && m.cv.skipped) {
    const p = document.createElement('p');
    p.className = 'note';
    p.textContent = `交差検証: 未実施 (${m.cv.reason})`;
    body.appendChild(p);
  }

  const coefCard = document.createElement('div');
  coefCard.className = 'card';
  coefCard.innerHTML = `<h3>回帰係数 (正規化空間)</h3><table class="data-table"><tr><th>項</th><th>係数</th></tr>
    ${m.columns.map((c, i) => `<tr><td style="text-align:left">${escapeHtml(c.label)}</td><td>${fmt(m.coefficients[i])}</td></tr>`).join('')}
    </table>`;
  body.appendChild(coefCard);

  const origCard = document.createElement('div');
  origCard.className = 'card';
  const origRows = m.originalScale.features.map((f) =>
    `<tr><td style="text-align:left">${escapeHtml(f.name)}</td><td style="text-align:left">${
      Object.entries(f.coefficients).map(([p, c]) => `x^${p}: ${fmt(c)}`).join(', ') || '—'
    }</td></tr>`).join('');
  origCard.innerHTML = `<h3>回帰係数 (元スケール換算・参考)</h3>
    <p class="note">${escapeHtml(m.originalScale.note)}</p>
    <table class="data-table"><tr><th>切片</th><td>${fmt(m.originalScale.intercept)}</td></tr>${origRows}</table>`;
  body.appendChild(origCard);

  const chartCard = document.createElement('div');
  chartCard.className = 'card';
  chartCard.innerHTML = '<h3>診断チャート</h3>';
  const wrap = document.createElement('div');
  wrap.style.display = 'flex';
  wrap.style.flexWrap = 'wrap';
  drawScatter(wrap, m);
  drawResidual(wrap, m);
  drawResidualHist(wrap, m);
  drawCoefBars(wrap, m);
  chartCard.appendChild(wrap);
  body.appendChild(chartCard);

  const meta = document.createElement('p');
  meta.className = 'note';
  meta.textContent = `モデルID: ${state.lastModelId} / 学習日時: ${new Date(m.createdAt).toLocaleString('ja-JP')} / 設定: ridge=${m.config.ridge}`;
  body.appendChild(meta);
}

function fmt(v) {
  if (v === null || v === undefined || Number.isNaN(v)) return '—';
  if (!Number.isFinite(v)) return '∞';
  const a = Math.abs(v);
  if (a !== 0 && (a < 1e-4 || a >= 1e6)) return v.toExponential(3);
  return String(Math.round(v * 1e6) / 1e6);
}
function fmtExp(v) { return v.toExponential(2); }
function escapeHtml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function makeCanvas(wrap, title, w = 340, h = 280) {
  const box = document.createElement('div');
  const t = document.createElement('div');
  t.className = 'note';
  t.textContent = title;
  const cv = document.createElement('canvas');
  cv.className = 'chart';
  cv.width = w * 2;
  cv.height = h * 2;
  cv.style.width = `${w}px`;
  cv.style.height = `${h}px`;
  box.appendChild(t);
  box.appendChild(cv);
  wrap.appendChild(box);
  const ctx = cv.getContext('2d');
  ctx.scale(2, 2);
  return { cv, ctx };
}

function drawScatter(wrap, m) {
  const { cv, ctx } = makeCanvas(wrap, '予測値 vs 実測値 (元スケール)');
  const xs = m.actualOriginal;
  const ys = m.fittedOriginal;
  const all = xs.concat(ys).filter((v) => Number.isFinite(v));
  if (!all.length) return;
  let min = Math.min(...all), max = Math.max(...all);
  if (max === min) { max += 1; min -= 1; }
  const pad = 40;
  const W = 340, H = 280;
  ctx.fillStyle = '#10141a';
  ctx.fillRect(0, 0, W, H);
  ctx.strokeStyle = '#2a323c';
  ctx.beginPath();
  ctx.moveTo(pad, H - pad);
  ctx.lineTo(W - 10, H - pad);
  ctx.moveTo(pad, H - pad);
  ctx.lineTo(pad, 10);
  ctx.stroke();
  const px = (v) => pad + (v - min) / (max - min) * (W - pad - 15);
  const py = (v) => H - pad - (v - min) / (max - min) * (H - pad - 15);
  ctx.strokeStyle = '#3f5d43';
  ctx.beginPath();
  ctx.moveTo(px(min), py(min));
  ctx.lineTo(px(max), py(max));
  ctx.stroke();
  ctx.fillStyle = '#4da3ff';
  xs.forEach((x, i) => {
    const y = ys[i];
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    ctx.beginPath();
    ctx.arc(px(x), py(y), 3, 0, Math.PI * 2);
    ctx.fill();
  });
  ctx.fillStyle = '#9aa5b1';
  ctx.font = '10px sans-serif';
  ctx.fillText(fmt(min), pad, H - pad + 12);
  ctx.fillText(fmt(max), W - 45, H - pad + 12);
  ctx.save();
  ctx.translate(12, H - pad + 2);
  ctx.restore();
  void cv;
}

function drawResidual(wrap, m) {
  const { ctx } = makeCanvas(wrap, '残差プロット (予測値 - 実測値, 元スケール)');
  const W = 340, H = 280, pad = 40;
  const res = m.fittedOriginal.map((f, i) => f - m.actualOriginal[i]);
  const maxAbs = Math.max(...res.map(Math.abs), 1e-12);
  const xs = m.fittedOriginal;
  let xmin = Math.min(...xs), xmax = Math.max(...xs);
  if (xmax === xmin) { xmax += 1; xmin -= 1; }
  ctx.fillStyle = '#10141a';
  ctx.fillRect(0, 0, W, H);
  ctx.strokeStyle = '#2a323c';
  ctx.beginPath();
  ctx.moveTo(pad, H - pad);
  ctx.lineTo(W - 10, H - pad);
  ctx.moveTo(pad, H - pad);
  ctx.lineTo(pad, 10);
  ctx.stroke();
  const px = (v) => pad + (v - xmin) / (xmax - xmin) * (W - pad - 15);
  const py = (v) => H / 2 - v / maxAbs * (H / 2 - 20);
  ctx.strokeStyle = '#555f6b';
  ctx.beginPath();
  ctx.moveTo(pad, py(0));
  ctx.lineTo(W - 15, py(0));
  ctx.stroke();
  ctx.fillStyle = '#e0b84d';
  xs.forEach((x, i) => {
    ctx.beginPath();
    ctx.arc(px(x), py(res[i]), 3, 0, Math.PI * 2);
    ctx.fill();
  });
  ctx.fillStyle = '#9aa5b1';
  ctx.font = '10px sans-serif';
  ctx.fillText(`±${fmt(maxAbs)}`, pad - 30, 22);
}

function drawResidualHist(wrap, m) {
  const { ctx } = makeCanvas(wrap, '残差分布 (ヒストグラム)');
  const W = 340, H = 280, pad = 40;
  const res = m.fittedOriginal.map((f, i) => f - m.actualOriginal[i]);
  const bins = 12;
  const min = Math.min(...res), max = Math.max(...res);
  const span = max - min || 1;
  const counts = new Array(bins).fill(0);
  res.forEach((r) => {
    const b = Math.min(bins - 1, Math.floor((r - min) / span * bins));
    counts[b]++;
  });
  const maxC = Math.max(...counts, 1);
  ctx.fillStyle = '#10141a';
  ctx.fillRect(0, 0, W, H);
  const bw = (W - pad - 15) / bins;
  counts.forEach((c, i) => {
    const h = c / maxC * (H - pad - 20);
    ctx.fillStyle = '#9b7fe0';
    ctx.fillRect(pad + i * bw, H - pad - h, bw - 2, h);
  });
  ctx.strokeStyle = '#2a323c';
  ctx.beginPath();
  ctx.moveTo(pad, H - pad);
  ctx.lineTo(W - 10, H - pad);
  ctx.stroke();
  ctx.fillStyle = '#9aa5b1';
  ctx.font = '10px sans-serif';
  ctx.fillText(fmt(min), pad, H - pad + 12);
  ctx.fillText(fmt(max), W - 45, H - pad + 12);
}

function drawCoefBars(wrap, m) {
  const { ctx } = makeCanvas(wrap, '係数の大きさ (正規化空間・参考。重要度の断定は不可)');
  const W = 340, H = 280, pad = 100;
  const items = m.columns.map((c, i) => ({ label: c.label, v: Math.abs(m.coefficients[i]) }));
  const max = Math.max(...items.map((x) => x.v), 1e-12);
  const rows = items.slice(0, 14);
  const rowH = (H - pad - 10) / rows.length;
  ctx.fillStyle = '#10141a';
  ctx.fillRect(0, 0, W, H);
  rows.forEach((it, i) => {
    const y = 15 + i * rowH;
    ctx.fillStyle = '#4da3ff';
    ctx.fillRect(pad, y, it.v / max * (W - pad - 20), rowH * 0.6);
    ctx.fillStyle = '#9aa5b1';
    ctx.font = '9px sans-serif';
    ctx.fillText(it.label.slice(0, 14), 4, y + rowH * 0.55);
  });
}

// ============ 予測 ============
async function renderPredictView() {
  const sel = $('#predict-model');
  if (!sel) return;
  const r = await window.api.listModels();
  if (!r.ok) return;
  state.models = r.models;
  sel.innerHTML = '';
  if (r.models.length === 0) {
    const o = document.createElement('option');
    o.textContent = '(学習済みモデルなし)';
    sel.appendChild(o);
    $('#predict-inputs').innerHTML = '<p class="note">先に「回帰モデル設定」で学習を実行してください。</p>';
    return;
  }
  r.models.forEach((m) => {
    const o = document.createElement('option');
    o.value = m.id;
    o.textContent = `モデル ${m.id} (${new Date(m.createdAt).toLocaleString('ja-JP')}${m.config.ridge ? `, ridge=${m.config.ridge}` : ''})`;
    if (state.lastModelId && m.id === state.lastModelId) o.selected = true;
    sel.appendChild(o);
  });
  sel.onchange = renderPredictInputs;
  renderPredictInputs();
}

async function renderPredictInputs() {
  const modelId = Number($('#predict-model').value);
  if (!modelId) return;
  const r = await window.api.getModel({ id: modelId });
  if (!r.ok) return;
  const m = r;
  $('#predict-model-info').textContent = `学習日時: ${new Date(m.createdAt).toLocaleString('ja-JP')} / 特徴量数: ${m.featureSnapshot.length} / R²=${fmt(m.metrics.r2)}`;
  const stale = document.getElementById('predict-stale-note');
  if (stale) stale.remove();
  if (state.snapshot && (m.dataVersion === undefined || m.dataVersion !== state.snapshot.dataVersion)) {
    const warn = document.createElement('div');
    warn.className = 'warn-box';
    warn.id = 'predict-stale-note';
    warn.textContent = '⚠ このモデルは現在のデータより前の状態で学習されています。データ変更後の予測は外挿的になるため、再学習を推奨します。';
    $('#predict-inputs').before(warn);
  }
  const box = $('#predict-inputs');
  box.innerHTML = '';
  const base = m.featureSnapshot.filter((f) => f.kind !== 'derived');
  base.forEach((f) => {
    const row = document.createElement('div');
    row.className = 'form-row';
    const lab = document.createElement('label');
    lab.textContent = `${f.name}${f.kind === 'binary' ? ' (二値 0/1)' : ''}: `;
    const inp = document.createElement('input');
    inp.type = 'number';
    inp.step = 'any';
    inp.dataset.fid = f.id;
    const norm = m.normalization.features[f.id];
    if (norm && !norm.constant) {
      const range = document.createElement('span');
      range.className = 'note';
      range.textContent = `学習範囲 [${norm.min}, ${norm.max}]`;
      row.appendChild(range);
    }
    row.appendChild(lab);
    row.appendChild(inp);
    box.appendChild(row);
  });
  const derived = m.featureSnapshot.filter((f) => f.kind === 'derived');
  if (derived.length) {
    const p = document.createElement('p');
    p.className = 'note';
    p.textContent = `派生特徴量 (${derived.map((d) => `${d.name}=${d.formulaText}`).join(', ')}) は入力から自動計算されます。`;
    box.appendChild(p);
  }
}

$('#btn-predict').addEventListener('click', async () => {
  const modelId = Number($('#predict-model').value);
  if (!modelId) { toast('モデルを選択してください', true); return; }
  const inputs = {};
  $$('#predict-inputs input').forEach((inp) => {
    if (inp.dataset.fid && inp.value !== '') inputs[inp.dataset.fid] = Number(inp.value);
  });
  const r = await call('predict', () => window.api.predict({ modelId, inputs }));
  const box = $('#predict-result');
  if (!r.ok) {
    box.innerHTML = `<div class="warn-box">⚠ ${escapeHtml(r.error || '予測に失敗しました')}</div>`;
    return;
  }
  let html = `<div class="pred-value">予測結果: ${fmt(r.value)}</div>`;
  html += `<p class="pred-detail">正規化空間の予測値: ${fmt(r.normalizedValue)}</p>`;
  if (r.derivedDetail && r.derivedDetail.length) {
    html += `<p class="pred-detail">計算された派生特徴量: ${r.derivedDetail.map((d) => `${escapeHtml(d.name)} = ${fmt(d.value)}`).join(', ')}</p>`;
  }
  if (r.warnings && r.warnings.length) {
    html += `<div class="warn-box"><strong>⚠ 外挿・注意 (${r.warnings.length}件)</strong><br>` + r.warnings.map((w) => `• ${escapeHtml(w)}`).join('<br>') + '</div>';
  } else {
    html += `<div class="ok-box">✓ すべての入力は学習範囲内です</div>`;
  }
  html += `<p class="pred-detail">予測区間・不確実性の評価は将来拡張予定です。</p>`;
  box.innerHTML = html;
});

// ============ バックアップ ============
$('#btn-bk-export-json').addEventListener('click', () => saveExport('backup.json', [{ name: 'JSON', extensions: ['json'] }], () => window.api.exportJSON()));
$('#btn-bk-export-csv').addEventListener('click', () => saveExport('data.csv', [{ name: 'CSV', extensions: ['csv'] }], () => window.api.exportCSV()));
$('#btn-bk-export-xlsx').addEventListener('click', () => saveExport('data.xlsx', [{ name: 'Excel', extensions: ['xlsx'] }], () => window.api.exportXlsx()));

$('#btn-bk-import-json').addEventListener('click', async () => {
  const r = await window.api.showOpenDialog({ filters: [{ name: 'JSON', extensions: ['json'] }] });
  if (r.canceled || !r.filePaths.length) return;
  const f = await window.api.readFile({ filePath: r.filePaths[0] });
  if (!f.ok) { toast(`読み込み失敗: ${f.error}`, true); return; }
  const text = Buffer2Text(f.dataBase64);
  const v = await window.api.validateJSON({ json: text });
  if (!v.ok) {
    toast(`整合性検証に失敗しました: ${(v.errors || []).slice(0, 3).join('; ')}`, true);
    return;
  }
  const ok = await confirmBox(
    '復元の確認',
    `${r.filePaths[0]} から現在のデータを復元しますか?\n現在のデータは自動的にバックアップされます。この操作は現在のデータを置き換えます。`
  );
  if (!ok) return;
  await window.api.createBackup({ label: 'pre-restore' });
  const res = await call('importJSON', () => window.api.importJSON({ json: text }));
  if (res.ok) toast('復元が完了しました');
});

function Buffer2Text(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder('utf-8').decode(bytes);
}

$('#btn-bk-create').addEventListener('click', async () => {
  const r = await call('backup', () => window.api.createBackup({ label: 'manual' }));
  if (r.ok) {
    toast('バックアップを作成しました');
    renderBackupList();
  }
});
$('#btn-bk-refresh').addEventListener('click', () => renderBackupList());
$('#btn-bk-integrity').addEventListener('click', async () => {
  const r = await window.api.integrity();
  $('#bk-integrity-result').innerHTML = r.ok
    ? '<div class="ok-box">✓ データベース整合性: OK (' + r.status + ')</div>'
    : '<div class="warn-box">⚠ データベース整合性: ' + escapeHtml(r.status) + '</div>';
});

async function renderBackupList() {
  const r = await window.api.listBackups();
  if (!r.ok) return;
  const tbody = $('#bk-table tbody');
  tbody.innerHTML = '';
  r.backups.forEach((b) => {
    const tr = document.createElement('tr');
    const td1 = document.createElement('td');
    td1.textContent = b.file;
    const td2 = document.createElement('td');
    td2.textContent = `${(b.size / 1024).toFixed(1)} KB`;
    const td3 = document.createElement('td');
    td3.textContent = new Date(b.modifiedAt).toLocaleString('ja-JP');
    const td4 = document.createElement('td');
    if (b.file.endsWith('.json')) {
      const btn = document.createElement('button');
      btn.textContent = '復元';
      btn.addEventListener('click', async () => {
        const ok = await confirmBox('復元の確認', `${b.file} から復元しますか?\n現在のデータは自動的にバックアップされます。`);
        if (!ok) return;
        await window.api.createBackup({ label: 'pre-restore' });
        const res = await call('restore', () => window.api.restoreBackup({ file: b.file }));
        if (res.ok) toast('復元が完了しました');
      });
      td4.appendChild(btn);
    } else {
      td4.textContent = '(DBコピー)';
    }
    tr.appendChild(td1);
    tr.appendChild(td2);
    tr.appendChild(td3);
    tr.appendChild(td4);
    tbody.appendChild(tr);
  });
}

// ============ 初期化 ============
(async function init() {
  setSaveStatus('busy', '読み込み中...');
  const snap = await window.api.getDataset();
  applySnapshot(snap);
  setSaveStatus('saved', `保存済み ${new Date().toLocaleTimeString('ja-JP')}`);
  setCalcStatus('計算完了');
})();
