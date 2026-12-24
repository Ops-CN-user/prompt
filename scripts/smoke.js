'use strict';
// Headless smoke: real Electron window + preload + renderer, demo flow click-through, screenshot.
const { app, BrowserWindow, ipcMain } = require('electron');
const path = require('path');
const fs = require('fs');
const core = require('../lib/core');

ipcMain.handle('app:info', () => ({ version: '0.1.0', platform: 'smoke', repoUrl: core.REPO_URL, keyEncrypted: true }));
ipcMain.handle('settings:get', () => ({ provider: {}, shortcut: 'CommandOrControl+Shift+P', hasKey: false }));
ipcMain.handle('settings:save', () => ({ ok: true, shortcutOk: true, hasKey: false, keyEncrypted: true }));
ipcMain.handle('model:call', () => { throw new Error('smoke: no model'); });
ipcMain.handle('context:fetchUrl', () => { throw new Error('smoke: no net'); });
ipcMain.handle('window:hide', () => {});
ipcMain.handle('clipboard:copy', () => true);
ipcMain.handle('selection:replace', () => ({ ok: false, error: 'smoke' }));
ipcMain.handle('shell:feedback', () => {});
ipcMain.handle('shell:openHttps', () => {});

app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 560, height: 760, show: true, frame: false,
    webPreferences: { preload: path.join(__dirname, '..', 'src', 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false } });
  const errors = [];
  win.webContents.on('console-message', (_e, level, msg) => { if (level >= 2) errors.push(msg); });
  await win.loadFile(path.join(__dirname, '..', 'src', 'index.html'));
  await new Promise(r => setTimeout(r, 800));
  await win.webContents.executeJavaScript("document.getElementById('input').value='帮我写个脚本，每天早上抓 GitHub 涨星最快的项目整理成表格发给我'");
  await new Promise(r => setTimeout(r, 300));
  const shot = await win.capturePage();
  fs.mkdirSync(path.join(__dirname, '..', 'docs'), { recursive: true });
  fs.writeFileSync(path.join(__dirname, '..', 'docs', 'screenshot.png'), shot.toPNG());
  const checks = await win.webContents.executeJavaScript(`(async () => {
    const out = {};
    out.title = document.querySelector('.title').textContent;
    out.badge = document.getElementById('modeBadge').textContent;
    document.getElementById('input').value = '帮我写个脚本每天抓数据';
    document.querySelector('[data-action=optimize]').click();
    await new Promise(r => setTimeout(r, 600));
    out.questionVisible = !document.getElementById('questionView').hidden;
    out.question = document.getElementById('qTitle').textContent;
    const opt = document.querySelector('#qOptions button'); if (opt) opt.click();
    document.getElementById('qSkip').click();
    await new Promise(r => setTimeout(r, 600));
    out.resultVisible = !document.getElementById('resultView').hidden;
    out.result = document.getElementById('resultText').value.slice(0, 80);
    return out;
  })()`);
  console.log(JSON.stringify({ checks, consoleErrors: errors }, null, 2));
  const ok = checks.questionVisible && checks.resultVisible && errors.length === 0;
  app.exit(ok ? 0 : 1);
});
