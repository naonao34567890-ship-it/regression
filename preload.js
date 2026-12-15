'use strict';

// レンダラーに安全なAPIを公開する (contextIsolation有効)。

const { contextBridge, ipcRenderer } = require('electron');

const invoke = (ch) => (payload) => ipcRenderer.invoke(ch, payload);

contextBridge.exposeInMainWorld('api', {
  getDataset: invoke('dataset:get'),
  setCell: invoke('dataset:setCell'),
  setCells: invoke('dataset:setCells'),
  addFeature: invoke('dataset:addFeature'),
  addDerivedFeature: invoke('dataset:addDerivedFeature'),
  removeFeature: invoke('dataset:removeFeature'),
  renameFeature: invoke('dataset:renameFeature'),
  setFeatureConfig: invoke('dataset:setFeatureConfig'),
  moveFeature: invoke('dataset:moveFeature'),
  addSample: invoke('dataset:addSample'),
  removeSample: invoke('dataset:removeSample'),
  renameSample: invoke('dataset:renameSample'),
  moveSample: invoke('dataset:moveSample'),
  setFormula: invoke('dataset:setFormula'),

  importData: invoke('data:import'),
  exportCSV: invoke('data:exportCSV'),
  exportXlsx: invoke('data:exportXlsx'),
  exportJSON: invoke('data:exportJSON'),
  importJSON: invoke('data:importJSON'),
  validateJSON: invoke('data:validateJSON'),

  train: invoke('model:train'),
  predict: invoke('model:predict'),
  listModels: invoke('model:list'),
  getModel: invoke('model:get'),

  createBackup: invoke('backup:create'),
  listBackups: invoke('backup:list'),
  restoreBackup: invoke('backup:restore'),
  integrity: invoke('backup:integrity'),

  suggestions: invoke('features:suggestions'),

  showSaveDialog: invoke('dialog:saveFile'),
  showOpenDialog: invoke('dialog:openFile'),
  writeFile: invoke('fs:writeFile'),
  readFile: invoke('fs:readFile'),
});
