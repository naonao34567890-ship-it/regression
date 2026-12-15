'use strict';

// Electronメインプロセス。ウィンドウ生成・IPC登録・データ保存場所の管理。

const { app, BrowserWindow, ipcMain, dialog } = require('electron');
const path = require('path');
const fs = require('fs');

let service = null;
let mainWindow = null;

function dataDir() {
  return path.join(app.getPath('userData'));
}

function createService() {
  const { AppService } = require('./src/app-service');
  const dir = dataDir();
  fs.mkdirSync(dir, { recursive: true });
  service = new AppService({
    dbPath: path.join(dir, 'regression-studio.db'),
    backupDir: path.join(dir, 'backups'),
  });
}

function registerIpc() {
  const handle = (channel, fn) => {
    ipcMain.handle(channel, async (_e, payload) => {
      try {
        return fn(payload || {});
      } catch (err) {
        return { ok: false, error: err.message || String(err) };
      }
    });
  };

  handle('dataset:get', () => service.getDataset());
  handle('dataset:setCell', (p) => service.setCell(p));
  handle('dataset:setCells', (p) => service.setCells(p));
  handle('dataset:addFeature', (p) => service.addFeature(p));
  handle('dataset:addDerivedFeature', (p) => service.addDerivedFeature(p));
  handle('dataset:removeFeature', (p) => service.removeFeature(p));
  handle('dataset:renameFeature', (p) => service.renameFeature(p));
  handle('dataset:setFeatureConfig', (p) => service.setFeatureConfig(p));
  handle('dataset:moveFeature', (p) => service.moveFeature(p));
  handle('dataset:addSample', (p) => service.addSample(p));
  handle('dataset:removeSample', (p) => service.removeSample(p));
  handle('dataset:renameSample', (p) => service.renameSample(p));
  handle('dataset:moveSample', (p) => service.moveSample(p));
  handle('dataset:setFormula', (p) => service.setFormula(p));

  handle('data:import', (p) => service.importData(p));
  handle('data:exportCSV', () => ({ ok: true, text: service.exportCSV() }));
  handle('data:exportXlsx', () => ({ ok: true, dataBase64: service.exportXlsx() }));
  handle('data:exportJSON', () => ({ ok: true, text: service.exportJSON() }));
  handle('data:importJSON', (p) => service.importJSON(p));
  handle('data:validateJSON', (p) => service.validateImportJSON(p));

  handle('model:train', (p) => service.train(p));
  handle('model:predict', (p) => service.predict(p));
  handle('model:list', () => ({ ok: true, models: service.listModels() }));
  handle('model:get', (p) => service.getModel(p));

  handle('backup:create', (p) => service.createBackup(p));
  handle('backup:list', () => ({ ok: true, backups: service.listBackups() }));
  handle('backup:restore', (p) => service.restoreBackup(p));
  handle('backup:integrity', () => service.integrity());

  handle('features:suggestions', () => ({ ok: true, features: service.getFeatureSuggestions() }));

  ipcMain.handle('dialog:saveFile', async (_e, { defaultName, filters }) => {
    const r = await dialog.showSaveDialog(mainWindow, { defaultPath: defaultName, filters: filters || [] });
    return { canceled: r.canceled, filePath: r.filePath };
  });
  ipcMain.handle('dialog:openFile', async (_e, { filters }) => {
    const r = await dialog.showOpenDialog(mainWindow, { properties: ['openFile'], filters: filters || [] });
    return { canceled: r.canceled, filePaths: r.filePaths };
  });
  ipcMain.handle('fs:writeFile', async (_e, { filePath, dataBase64, text }) => {
    try {
      const data = dataBase64 != null ? Buffer.from(dataBase64, 'base64') : Buffer.from(text || '', 'utf8');
      fs.writeFileSync(filePath, data);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });
  ipcMain.handle('fs:readFile', async (_e, { filePath }) => {
    try {
      const data = fs.readFileSync(filePath);
      return { ok: true, dataBase64: data.toString('base64') };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1000,
    minHeight: 640,
    backgroundColor: '#0b0d10',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });
  mainWindow.setMenuBarVisibility(false);
  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  mainWindow.once('ready-to-show', () => mainWindow.show());
}

app.whenReady().then(() => {
  createService();
  registerIpc();
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (service) service.close();
  if (process.platform !== 'darwin') app.quit();
});
