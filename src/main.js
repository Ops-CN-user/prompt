'use strict';
const { app, BrowserWindow, Tray, Menu, globalShortcut, ipcMain, clipboard, safeStorage, shell, nativeImage, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const dns = require('dns').promises;
const { execFile } = require('child_process');
const core = require('../lib/core');

const VERSION = '0.1.0';
let win = null, tray = null, quitting = false;
let prevHwnd = null; // Windows foreground window before we showed

const configPath = () => path.join(app.getPath('userData'), 'config.json');
function loadConfig() {
  try { return JSON.parse(fs.readFileSync(configPath(), 'utf8')); } catch (_) { return {}; }
}
function saveConfig(c) { fs.mkdirSync(path.dirname(configPath()), { recursive: true }); fs.writeFileSync(configPath(), JSON.stringify(c, null, 2)); }
let config = {};

function createWindow() {
  win = new BrowserWindow({
    width: 560, height: 760, minWidth: 440, minHeight: 560,
    show: false, frame: false, alwaysOnTop: true, skipTaskbar: true, resizable: true,
    backgroundColor: '#f5f5f4',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  win.loadFile(path.join(__dirname, 'index.html'));
  win.on('close', e => { if (!quitting) { e.preventDefault(); win.hide(); } });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', e => e.preventDefault());
}

function ps(script) { // Windows PowerShell helper, no shell interpolation of user text
  return new Promise(resolve => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
      { timeout: 8000, windowsHide: true }, (err, stdout) => resolve(err ? '' : String(stdout).trim()));
  });
}
const PS_FG = `Add-Type -Namespace W -Name U -MemberDefinition '[DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow(); [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);'`;
const sleep = ms => new Promise(r => setTimeout(r, ms));

function snapshotClipboard() {
  return { text: clipboard.readText(), html: clipboard.readHTML(), rtf: clipboard.readRTF(), image: clipboard.readImage() };
}
function restoreClipboard(s) {
  try {
    if (s.image && !s.image.isEmpty()) clipboard.writeImage(s.image);
    else if (s.html) clipboard.write({ text: s.text, html: s.html, rtf: s.rtf || undefined });
    else clipboard.writeText(s.text || '');
  } catch (_) { /* best effort */ }
}

async function captureSelection() {
  // Returns selected text ('' if none/failed). Restores the user's clipboard.
  if (process.platform !== 'win32') return '';
  prevHwnd = await ps(`${PS_FG}; [W.U]::GetForegroundWindow().ToInt64()`);
  const saved = snapshotClipboard();
  const marker = '\u0001__po_marker_' + Date.now() + '__';
  clipboard.writeText(marker);
  await ps(`Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.SendKeys]::SendWait('^c')`);
  await sleep(180);
  const got = clipboard.readText();
  restoreClipboard(saved);
  return got && got !== marker ? got : '';
}

async function replaceSelection(text) {
  if (process.platform !== 'win32') return { ok: false, error: '替换原文目前只支持 Windows，已保留复制兜底' };
  const saved = snapshotClipboard();
  clipboard.writeText(text);
  win.hide();
  await sleep(150);
  if (prevHwnd && /^\d+$/.test(prevHwnd)) await ps(`${PS_FG}; [W.U]::SetForegroundWindow([IntPtr]${prevHwnd})`);
  await sleep(200);
  await ps(`Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.SendKeys]::SendWait('^v')`);
  await sleep(250);
  restoreClipboard(saved);
  return { ok: true };
}

async function toggleWindow() {
  if (win.isVisible()) { win.hide(); return; }
  const selected = await captureSelection();
  win.show(); win.focus();
  if (selected) win.webContents.send('selection', selected);
  else win.webContents.send('selection', '');
}

function registerShortcut(accel) {
  globalShortcut.unregisterAll();
  try { return globalShortcut.register(accel || 'CommandOrControl+Shift+P', toggleWindow); }
  catch (_) { return false; }
}

// --- model call (main process: avoids CORS, key never enters renderer DOM storage) ---
async function callModel(messages) {
  const { baseUrl, model } = config.provider || {};
  const key = getKey();
  if (!baseUrl || !model || !key) throw new Error('尚未配置 API Key，请在设置里填写，或先用演示模式试流程');
  const { url, body } = core.buildChatRequest({ baseUrl, model, messages });
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 90000);
  try {
    const res = await fetch(url, { method: 'POST', signal: ctl.signal, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` }, body: JSON.stringify(body) });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`模型接口报错 ${res.status}：${(json.error && json.error.message) || res.statusText}`);
    return core.extractChatContent(json);
  } finally { clearTimeout(t); }
}
function getKey() {
  if (!config.keyEnc) return '';
  try {
    if (config.keyPlain) return Buffer.from(config.keyEnc, 'base64').toString('utf8');
    return safeStorage.decryptString(Buffer.from(config.keyEnc, 'base64'));
  } catch (_) { return ''; }
}

// --- URL context fetch with SSRF guard ---
async function fetchUrlText(raw) {
  let current = raw;
  for (let hop = 0; hop < 4; hop++) {
    const chk = core.checkUrlAllowed(current);
    if (!chk.ok) throw new Error(chk.error);
    const host = chk.url.hostname;
    if (!/^\d+\.\d+\.\d+\.\d+$/.test(host)) {
      const addrs = await dns.lookup(host, { all: true }).catch(() => { throw new Error('域名解析失败'); });
      if (!addrs.length || addrs.some(a => core.isPrivateIp(a.address))) throw new Error('该域名解析到私网/环回地址，已拒绝');
    }
    const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 15000);
    let res;
    try { res = await fetch(current, { signal: ctl.signal, redirect: 'manual', headers: { 'User-Agent': 'PromptOptimizerDesktop/0.1' } }); }
    finally { clearTimeout(t); }
    if (res.status >= 300 && res.status < 400 && res.headers.get('location')) { current = new URL(res.headers.get('location'), current).href; continue; }
    if (!res.ok) throw new Error(`网页返回 ${res.status}`);
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > 2 * 1024 * 1024) throw new Error('网页内容超过 2MB 上限');
    const html = buf.toString('utf8');
    const text = html.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
      .replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim();
    if (!text) throw new Error('该网页没有可提取的正文');
    const title = (html.match(/<title[^>]*>([^<]*)<\/title>/i) || [])[1] || host;
    return { title: title.trim().slice(0, 80), content: text.slice(0, 100000) };
  }
  throw new Error('重定向次数过多');
}

function setupIpc() {
  ipcMain.handle('app:info', () => ({ version: VERSION, platform: `${process.platform} ${process.arch}`, repoUrl: core.REPO_URL, keyEncrypted: safeStorage.isEncryptionAvailable() }));
  ipcMain.handle('settings:get', () => ({ provider: config.provider || {}, shortcut: config.shortcut || 'CommandOrControl+Shift+P', hasKey: !!getKey() }));
  ipcMain.handle('settings:save', (_e, s) => {
    config.provider = { baseUrl: String(s.baseUrl || ''), model: String(s.model || ''), providerId: String(s.providerId || 'custom') };
    if (s.key) {
      if (safeStorage.isEncryptionAvailable()) { config.keyEnc = safeStorage.encryptString(String(s.key)).toString('base64'); config.keyPlain = false; }
      else { config.keyEnc = Buffer.from(String(s.key)).toString('base64'); config.keyPlain = true; }
    }
    if (s.clearKey) { config.keyEnc = ''; }
    let shortcutOk = true;
    if (s.shortcut && s.shortcut !== config.shortcut) { shortcutOk = registerShortcut(s.shortcut); if (shortcutOk) config.shortcut = s.shortcut; else registerShortcut(config.shortcut); }
    saveConfig(config);
    return { ok: true, shortcutOk, hasKey: !!getKey(), keyEncrypted: safeStorage.isEncryptionAvailable() };
  });
  ipcMain.handle('model:call', async (_e, messages) => {
    if (!Array.isArray(messages) || messages.length > 4) throw new Error('请求不合法');
    return callModel(messages.map(m => ({ role: String(m.role), content: String(m.content).slice(0, 200000) })));
  });
  ipcMain.handle('context:fetchUrl', (_e, url) => fetchUrlText(String(url || '')));
  ipcMain.handle('window:hide', () => win.hide());
  ipcMain.handle('clipboard:copy', (_e, text) => { clipboard.writeText(String(text || '')); return true; });
  ipcMain.handle('selection:replace', (_e, text) => replaceSelection(String(text || '')));
  ipcMain.handle('shell:feedback', (_e, category) => {
    const url = core.buildFeedbackUrl({ category: String(category || '反馈'), version: VERSION, platform: `${process.platform} ${process.arch}` });
    return shell.openExternal(url);
  });
  ipcMain.handle('shell:openHttps', (_e, url) => {
    const chk = core.checkUrlAllowed(String(url || ''));
    if (!chk.ok || chk.url.protocol !== 'https:') throw new Error('只允许打开 https 链接');
    return shell.openExternal(chk.url.href);
  });
}

app.whenReady().then(() => {
  config = loadConfig();
  createWindow(); setupIpc();
  const iconPath = path.join(__dirname, '..', 'assets', 'icon.png');
  tray = new Tray(nativeImage.createFromPath(iconPath));
  tray.setToolTip('提示词优化（悬浮窗）');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: '打开 / 隐藏', click: toggleWindow },
    { label: '退出', click: () => { quitting = true; app.quit(); } },
  ]));
  tray.on('click', toggleWindow);
  if (!registerShortcut(config.shortcut)) {
    dialog.showMessageBox({ message: '全局快捷键注册失败（可能被其他软件占用），请在设置里换一个，或点托盘图标打开。' });
  }
  if (process.argv.includes('--show')) { win.show(); }
});
app.on('will-quit', () => globalShortcut.unregisterAll());
app.on('window-all-closed', e => e.preventDefault());
