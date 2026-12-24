'use strict';
const $ = id => document.getElementById(id);
const Core = window.Core;
let settings = { provider: {}, shortcut: 'CommandOrControl+Shift+P', hasKey: false };
let info = { version: '0.1.0', keyEncrypted: true };

// ---------- context projects (localStorage, this device only) ----------
let store = loadStore();
function loadStore() {
  try {
    const s = JSON.parse(localStorage.getItem('po-context') || 'null');
    if (s && s.projects && s.projects.length) return s;
  } catch (_) { /* fresh */ }
  return { current: 'p1', projects: [{ id: 'p1', name: '默认项目', items: [] }] };
}
function saveStore() { localStorage.setItem('po-context', JSON.stringify(store)); }
const project = () => store.projects.find(p => p.id === store.current) || store.projects[0];
const enabledItems = () => project().items.filter(i => i.enabled);

function renderContext() {
  const sel = $('projectSelect');
  sel.innerHTML = store.projects.map(p => `<option value="${p.id}">${escapeHtml(p.name)}</option>`).join('');
  sel.value = store.current;
  const items = project().items;
  const total = enabledItems().reduce((n, i) => n + i.content.length, 0);
  $('contextSummary').textContent = items.length ? `· 已启用 ${enabledItems().length}/${items.length} 项，共 ${total} 字` : '· 未添加';
  $('contextList').innerHTML = items.map((i, idx) => `
    <div class="ctxItem">
      <input type="checkbox" data-act="toggle" data-idx="${idx}" ${i.enabled ? 'checked' : ''} style="width:auto">
      <span class="name" title="${escapeHtml(i.title)}">${escapeHtml(i.title)}</span>
      <span class="meta">${escapeHtml(i.source || '')} · ${i.content.length} 字</span>
      <button data-act="preview" data-idx="${idx}">预览</button>
      <button data-act="del" data-idx="${idx}">删除</button>
    </div>`).join('') || '<div class="hint">还没有上下文。粘贴文本、拖文件进来，或读一个网页。</div>';
}
function escapeHtml(s) { return String(s || '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
function setStatus(msg, isError) { const el = $('status'); el.textContent = msg || ''; el.className = 'status' + (isError ? ' error' : ''); }

function addItems(newItems) {
  const p = project();
  for (const it of newItems) {
    if (!it.content || !it.content.trim()) continue;
    p.items.push({ id: 'i' + Date.now() + Math.random().toString(36).slice(2, 7), title: it.title, content: it.content.trim(), source: it.source || '粘贴', enabled: true });
  }
  if (p.items.length > Core.LIMITS.maxItems) { p.items = p.items.slice(0, Core.LIMITS.maxItems); setStatus(`上下文项数已达 ${Core.LIMITS.maxItems} 上限，多余的没加进来`, true); }
  saveStore(); renderContext();
}
async function addFiles(files) {
  const ok = [], errors = [];
  for (const f of files) {
    const rel = f.webkitRelativePath || f.name;
    if (window.Parse.isSkippablePath(rel)) continue;
    try { ok.push(await window.Parse.parseFile(f)); }
    catch (e) { if (!f.webkitRelativePath) errors.push(e.message); }
  }
  if (ok.length) { addItems(ok); setStatus(`已添加 ${ok.length} 个文件到「${project().name}」`); $('contextBody').hidden = false; }
  if (errors.length) setStatus(errors.join('\n'), true);
  if (!ok.length && !errors.length) setStatus('没有可添加的文件（已跳过 node_modules/.git 等目录与不支持格式）', true);
}

// drag & drop files/folders anywhere
let dragDepth = 0;
window.addEventListener('dragenter', e => { e.preventDefault(); dragDepth++; document.body.classList.add('dragging'); });
window.addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; document.body.classList.remove('dragging'); } });
window.addEventListener('dragover', e => e.preventDefault());
window.addEventListener('drop', async e => {
  e.preventDefault(); dragDepth = 0; document.body.classList.remove('dragging');
  const files = [];
  const entries = [...(e.dataTransfer.items || [])].map(i => i.webkitGetAsEntry && i.webkitGetAsEntry()).filter(Boolean);
  async function walk(entry, prefix) {
    if (window.Parse.isSkippablePath(prefix + entry.name)) return;
    if (entry.isFile) await new Promise(res => entry.file(f => { files.push(f); res(); }, res));
    else if (entry.isDirectory) {
      const reader = entry.createReader();
      let batch; do { batch = await new Promise(res => reader.readEntries(res, () => res([]))); for (const en of batch) await walk(en, prefix + entry.name + '/'); } while (batch.length);
    }
  }
  if (entries.length) for (const en of entries) await walk(en, '');
  else files.push(...e.dataTransfer.files);
  if (files.length) addFiles(files);
});
window.addEventListener('paste', e => {
  const files = [...(e.clipboardData && e.clipboardData.files || [])];
  if (files.length) { e.preventDefault(); addFiles(files); }
});

// ---------- engine ----------
const demoMode = () => !settings.hasKey;
async function prepareContext() {
  const items = enabledItems();
  const v = Core.validateContext(project().items);
  if (!v.ok) throw new Error(v.error);
  if (!v.needsSummary || demoMode()) return { items, summarized: false };
  const cacheKey = 'po-summary-' + items.map(i => i.id + i.content.length).join('|');
  const cached = localStorage.getItem(cacheKey);
  if (cached) return { items: [{ title: '上下文摘要', content: cached, enabled: true }], summarized: true };
  setStatus('上下文较长，先摘要压缩…');
  const summary = await window.api.callModel(Core.buildSummaryMessages(items));
  localStorage.setItem(cacheKey, summary);
  return { items: [{ title: '上下文摘要', content: summary, enabled: true }], summarized: true };
}
async function runOptimize(answers) {
  const text = $('input').value.trim();
  const { items, summarized } = await prepareContext();
  if (demoMode()) return window.Demo.optimize(text, answers, items);
  const raw = await window.api.callModel(Core.buildOptimizeMessages({
    text, answers, context: items, summarized,
    strength: Number($('strength').value), wordLimit: $('wordLimit').value ? Number($('wordLimit').value) : null,
  }));
  const r = Core.parseModelJson(raw);
  if (!r.optimized) throw new Error('模型没返回优化结果，请重试');
  return r;
}
async function runAction(action) {
  const text = $('input').value.trim();
  if (!text) { setStatus('先输入或选中要处理的提示词', true); return; }
  setBusy(true); setStatus('处理中…');
  try {
    if (action === 'optimize') {
      const { items, summarized } = await prepareContext();
      let questions = [];
      if (demoMode()) questions = window.Demo.analyze(text, items);
      else {
        const raw = await window.api.callModel(Core.buildAnalyzeMessages({ text, context: items, summarized, level: $('level').value }));
        questions = (Core.parseModelJson(raw).questions || []).slice(0, 6);
      }
      if (questions.length) { startQuestions(questions); setStatus(''); return; }
      showResult('优化结果', await runOptimize([]));
    } else {
      const { items, summarized } = await prepareContext();
      let r;
      if (demoMode()) r = window.Demo.action(action, text);
      else {
        const raw = await window.api.callModel(Core.buildActionMessages({ action, text, context: items, summarized, strength: Number($('strength').value) }));
        r = Core.parseModelJson(raw);
      }
      showResult({ checkup: '体检结果', dual: '双版本', split: '拆任务', english: '英文版' }[action], { optimized: r.result, explanation: r.explanation, used_context: r.used_context });
    }
    setStatus('');
  } catch (e) { setStatus('没成功：' + e.message, true); }
  finally { setBusy(false); }
}
function setBusy(b) { document.querySelectorAll('.actions button').forEach(x => x.disabled = b); }

// ---------- questions flow ----------
let qState = null;
function startQuestions(questions) {
  qState = { questions, idx: 0, answers: questions.map(q => ({ q: q.q, picked: [], custom: '' })) };
  $('mainView').hidden = true; $('resultView').hidden = true; $('questionView').hidden = false;
  renderQuestion();
}
function renderQuestion() {
  const { questions, idx, answers } = qState;
  const q = questions[idx], a = answers[idx];
  $('qProgress').textContent = `第 ${idx + 1} / ${questions.length} 问${q.multi ? '（可多选）' : ''} · 上下文已说清的不再问`;
  $('qTitle').textContent = q.q;
  $('qOptions').innerHTML = q.options.map(o =>
    `<button data-opt="${escapeHtml(o)}" class="${a.picked.includes(o) ? 'selected' : ''}">${escapeHtml(o)}</button>`).join('');
  $('qOptions').querySelectorAll('button').forEach(btn => btn.onclick = () => {
    const o = btn.dataset.opt;
    if (q.multi) a.picked = a.picked.includes(o) ? a.picked.filter(x => x !== o) : [...a.picked, o];
    else a.picked = a.picked.includes(o) ? [] : [o];
    renderQuestion();
  });
  $('qCustom').value = a.custom;
  $('qPrev').disabled = idx === 0;
  $('qNext').textContent = idx === questions.length - 1 ? '完成，开始优化' : '下一题';
}
function collectAnswers() {
  qState.answers[qState.idx].custom = $('qCustom').value.trim();
  return qState.answers.map(a => ({ q: a.q, answer: [...a.picked, a.custom].filter(Boolean).join('；') })).filter(a => a.answer);
}
async function finishQuestions() {
  const answers = collectAnswers();
  $('questionView').hidden = true; $('mainView').hidden = false;
  setBusy(true); setStatus('优化中…');
  try { showResult('优化结果', await runOptimize(answers)); setStatus(''); }
  catch (e) { setStatus('优化没成功：' + e.message + '（答复已保留，可再点优化重试）', true); }
  finally { setBusy(false); }
}
$('qNext').onclick = () => {
  qState.answers[qState.idx].custom = $('qCustom').value.trim();
  if (qState.idx < qState.questions.length - 1) { qState.idx++; renderQuestion(); }
  else finishQuestions();
};
$('qPrev').onclick = () => { qState.answers[qState.idx].custom = $('qCustom').value.trim(); if (qState.idx > 0) { qState.idx--; renderQuestion(); } };
$('qSkip').onclick = finishQuestions;

// ---------- result ----------
function showResult(title, r) {
  $('mainView').hidden = true; $('questionView').hidden = true; $('resultView').hidden = false;
  $('resultTitle').textContent = title;
  $('resultText').value = r.optimized || r.result || '';
  const used = (r.used_context || []).map(u => `· 《${u.title}》取了：${u.took}`).join('\n');
  $('resultExplain').textContent = (r.explanation || '') + (used ? `\n所用上下文：\n${used}` : '');
  $('resultStatus').textContent = '';
}
$('backBtn').onclick = () => { $('resultView').hidden = true; $('mainView').hidden = false; };
$('copyBtn').onclick = async () => { await window.api.copy($('resultText').value); $('resultStatus').textContent = '已复制'; };
$('replaceBtn').onclick = async () => {
  const r = await window.api.replace($('resultText').value);
  if (!r.ok) $('resultStatus').textContent = r.error + '。点「复制」手动粘贴也可以。';
};

// ---------- wiring ----------
document.querySelectorAll('.actions button').forEach(b => b.onclick = () => runAction(b.dataset.action));
function syncStrength(v) { v = Math.max(0, Math.min(100, Number(v) || 0)); $('strength').value = v; $('strengthNum').value = v; $('strengthHint').textContent = Core.strengthLabel(v); }
$('strength').oninput = e => syncStrength(e.target.value);
$('strengthNum').onchange = e => syncStrength(e.target.value);
$('contextToggle').onclick = () => { $('contextBody').hidden = !$('contextBody').hidden; };
$('projectSelect').onchange = e => { store.current = e.target.value; saveStore(); renderContext(); };
$('newProject').onclick = () => { const name = prompt('新项目名'); if (!name) return; const id = 'p' + Date.now(); store.projects.push({ id, name, items: [] }); store.current = id; saveStore(); renderContext(); };
$('renameProject').onclick = () => { const name = prompt('项目名', project().name); if (!name) return; project().name = name; saveStore(); renderContext(); };
$('deleteProject').onclick = () => { if (store.projects.length <= 1) { setStatus('至少保留一个项目', true); return; } store.projects = store.projects.filter(p => p.id !== store.current); store.current = store.projects[0].id; saveStore(); renderContext(); };
$('contextList').onclick = e => {
  const btn = e.target.closest('button'); const box = e.target.closest('input[type=checkbox]');
  const el = btn || box; if (!el) return;
  const item = project().items[Number(el.dataset.idx)]; if (!item) return;
  if (el.dataset.act === 'toggle') item.enabled = box.checked;
  if (el.dataset.act === 'del') project().items = project().items.filter(i => i !== item);
  if (el.dataset.act === 'preview') { setStatus(`《${item.title}》预览：\n${item.content.slice(0, 600)}${item.content.length > 600 ? '…' : ''}`); return; }
  saveStore(); renderContext();
};
$('addPaste').onclick = () => {
  const parts = Core.splitContextText($('pasteContext').value);
  if (!parts.length) { setStatus('粘贴内容是空的', true); return; }
  addItems(parts.map((c, i) => ({ title: `粘贴文本${parts.length > 1 ? ' ' + (i + 1) : ''}`, content: c, source: '粘贴' })));
  $('pasteContext').value = ''; setStatus(`已添加 ${parts.length} 段上下文`);
};
$('addFiles').onclick = () => $('fileInput').click();
$('addFolder').onclick = () => $('folderInput').click();
$('fileInput').onchange = e => { addFiles([...e.target.files]); e.target.value = ''; };
$('folderInput').onchange = e => { addFiles([...e.target.files]); e.target.value = ''; };
$('addUrl').onclick = async () => {
  const url = $('urlInput').value.trim(); if (!url) return;
  setStatus('读取网页中…');
  try { const r = await window.api.fetchUrl(url); addItems([{ title: r.title, content: r.content, source: '网页' }]); $('urlInput').value = ''; setStatus(`已添加网页《${r.title}》`); }
  catch (e) { setStatus('读取失败：' + e.message, true); }
};
$('hideBtn').onclick = () => window.api.hide();
window.addEventListener('keydown', e => { if (e.key === 'Escape') window.api.hide(); });
window.api.onSelection(text => { if (text) { $('input').value = text; setStatus('已捕获选中文字，点「优化」开始'); } $('input').focus(); });

// settings
function renderSettings() {
  $('providerSelect').innerHTML = Core.PROVIDERS.map(p => `<option value="${p.id}">${p.name}</option>`).join('');
  $('providerSelect').value = settings.provider.providerId || 'deepseek';
  $('baseUrl').value = settings.provider.baseUrl || Core.PROVIDERS[0].baseUrl;
  $('model').value = settings.provider.model || Core.PROVIDERS[0].model;
  $('shortcut').value = settings.shortcut;
  $('keyState').textContent = settings.hasKey ? '（已保存，留空不改）' : '（未配置）';
  $('keyNote').textContent = info.keyEncrypted
    ? 'Key 用系统加密（safeStorage）存本机，只发给你填的模型接口。'
    : '注意：本机系统加密不可用，Key 将以编码形式存本机配置文件，请勿分享该文件。';
  $('modeBadge').textContent = demoMode() ? '演示模式（未配 Key）' : '已配 Key';
}
$('providerSelect').onchange = e => { const p = Core.PROVIDERS.find(x => x.id === e.target.value); if (p && p.baseUrl) { $('baseUrl').value = p.baseUrl; $('model').value = p.model; } };
$('settingsBtn').onclick = () => { renderSettings(); $('settingsModal').hidden = false; };
$('settingsCancel').onclick = () => { $('settingsModal').hidden = true; };
$('settingsSave').onclick = async () => {
  const r = await window.api.saveSettings({ providerId: $('providerSelect').value, baseUrl: $('baseUrl').value.trim(), model: $('model').value.trim(), key: $('apiKey').value.trim(), shortcut: $('shortcut').value.trim() });
  settings.hasKey = r.hasKey; settings.provider = { providerId: $('providerSelect').value, baseUrl: $('baseUrl').value.trim(), model: $('model').value.trim() };
  settings.shortcut = $('shortcut').value.trim();
  $('apiKey').value = ''; $('settingsModal').hidden = true; renderSettings();
  setStatus(r.shortcutOk ? '设置已保存' : '设置已保存，但快捷键注册失败（可能被占用），已恢复原快捷键', !r.shortcutOk);
};
$('clearKey').onclick = async () => { const r = await window.api.saveSettings({ ...settings.provider, clearKey: true }); settings.hasKey = r.hasKey; renderSettings(); setStatus('Key 已清除，回到演示模式'); };

// feedback
const FEEDBACK_CATS = ['优化不准', '提问太多', '上下文没用上', '报错', '想要新功能'];
$('feedbackCats').innerHTML = FEEDBACK_CATS.map(c => `<button data-cat="${c}">${c}</button>`).join('');
$('feedbackBtn').onclick = () => { $('feedbackModal').hidden = false; };
$('feedbackCancel').onclick = () => { $('feedbackModal').hidden = true; };
$('feedbackCats').onclick = e => { const b = e.target.closest('button'); if (!b) return; $('feedbackModal').hidden = true; window.api.feedback(b.dataset.cat); };

(async function init() {
  info = await window.api.info();
  settings = await window.api.getSettings();
  syncStrength(50); renderContext(); renderSettings();
  if (demoMode()) setStatus('当前是演示模式：能试完整流程。点右上角「设置」填自己的 API Key 后启用真优化。');
})();
