'use strict';

// main.js (Electronメインプロセス) の統合スモークテスト。
// electron モジュールをスタブし、IPC登録・AppService生成・DB初期化を検証する。
// (GUIの実描画はこのサンドボックスでは検証できないため、ロジック層を検証する)

const { test } = require('node:test');
const assert = require('node:assert');
const path = require('path');
const os = require('os');
const fs = require('fs');

test('main.js: IPC登録とサービス生成 (electronスタブ)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rs-main-'));
  const Module = require('module');
  const handlers = new Map();
  const originalLoad = Module._load;
  Module._load = function (request, parent, isMain) {
    if (request === 'electron') {
      const { EventEmitter } = require('events');
      class FakeWindow extends EventEmitter {
        constructor() { super(); this.webContents = new EventEmitter(); }
        setMenuBarVisibility() {}
        loadFile() {}
        show() {}
      }
      return {
        app: {
          getPath: () => dir,
          whenReady: () => Promise.resolve(),
          on: () => {},
          quit: () => {},
        },
        BrowserWindow: FakeWindow,
        ipcMain: {
          handle: (ch, fn) => handlers.set(ch, fn),
        },
        dialog: {},
      };
    }
    return originalLoad.call(this, request, parent, isMain);
  };

  try {
    require('../main.js');
    await new Promise((r) => setTimeout(r, 100));
    assert.ok(handlers.has('dataset:get'), 'dataset:get が登録されている');
    assert.ok(handlers.has('model:train'), 'model:train が登録されている');
    assert.ok(handlers.has('backup:create'), 'backup:create が登録されている');

    const snap = await handlers.get('dataset:get')(null, {});
    assert.ok(snap.features.length >= 1, '初期データセットが生成される');
    assert.ok(snap.samples.length >= 1);

    const add = await handlers.get('dataset:addFeature')(null, { kind: 'continuous', name: 'X' });
    assert.strictEqual(add.ok, true);
    const sid = add.snapshot.samples[0].id;
    const set = await handlers.get('dataset:setCell')(null, { featureId: add.id, sampleId: sid, value: 2.5 });
    assert.strictEqual(set.ok, true);
    assert.strictEqual(set.snapshot.cells.find((c) => c.fid === add.id && c.sid === sid).value, 2.5);

    const integrity = await handlers.get('backup:integrity')(null, {});
    assert.strictEqual(integrity.ok, true);
  } finally {
    Module._load = originalLoad;
  }
});
