'use strict';
const test = require('node:test');
const assert = require('node:assert');
const core = require('../lib/core');

test('context split by --- lines', () => {
  assert.deepEqual(core.splitContextText('a\n---\nb\n\n---\n c '), ['a', 'b', 'c']);
  assert.deepEqual(core.splitContextText(''), []);
  assert.deepEqual(core.splitContextText('only one'), ['only one']);
});
test('context limits: summary threshold and hard cap', () => {
  const item = n => ({ title: 't', content: 'x'.repeat(n), enabled: true });
  assert.equal(core.validateContext([item(100)]).needsSummary, false);
  assert.equal(core.validateContext([item(12001)]).needsSummary, true);
  assert.equal(core.validateContext([item(130001)]).ok, false);
  assert.equal(core.validateContext([{ ...item(200000), enabled: false }]).ok, true);
});
test('strength mapping clamps and labels', () => {
  assert.match(core.strengthLabel(0), /最轻/);
  assert.match(core.strengthLabel(50), /标准/);
  assert.match(core.strengthLabel(100), /最强/);
  assert.match(core.strengthLabel(999), /最强/);
  assert.match(core.strengthInstruction(50), /50\/100/);
});
test('model request build and response parse (mock)', () => {
  const { url, body } = core.buildChatRequest({ baseUrl: 'https://api.deepseek.com/v1/', model: 'deepseek-chat', messages: [{ role: 'user', content: 'hi' }] });
  assert.equal(url, 'https://api.deepseek.com/v1/chat/completions');
  assert.equal(body.model, 'deepseek-chat');
  const mock = { choices: [{ message: { content: '```json\n{"optimized":"ok","used_context":[]}\n```' } }] };
  assert.equal(core.parseModelJson(core.extractChatContent(mock)).optimized, 'ok');
  assert.throws(() => core.extractChatContent({ choices: [] }));
  assert.throws(() => core.parseModelJson('not json'));
});
test('optimize prompt carries context and answers, asks not to invent', () => {
  const msgs = core.buildOptimizeMessages({ text: '写脚本', answers: [{ q: '输出?', answer: '表格' }], context: [{ title: '项目说明', content: 'Python 3.11', enabled: true }], strength: 50 });
  assert.match(msgs[1].content, /Python 3\.11/);
  assert.match(msgs[1].content, /表格/);
  assert.match(msgs[0].content, /可配置项/);
  assert.match(msgs[0].content, /used_context/);
});
test('feedback URL contains no sensitive content', () => {
  const url = core.buildFeedbackUrl({ category: '优化不准', version: '0.1.0', platform: 'win32 x64' });
  assert.match(url, /issues\/new/);
  assert.ok(!/sk-|api[_-]?key=|提示词原文/.test(decodeURIComponent(url)));
});
test('SSRF guard blocks private/loopback/local', () => {
  for (const u of ['http://127.0.0.1/x', 'http://192.168.1.1/', 'http://10.0.0.5/', 'http://172.16.0.1/', 'http://localhost:8080/', 'http://[::1]/', 'file:///etc/passwd', 'http://169.254.169.254/latest/meta-data/'])
    assert.equal(core.checkUrlAllowed(u).ok, false, u);
  assert.equal(core.checkUrlAllowed('https://example.com/page').ok, true);
  assert.equal(core.isPrivateIp('8.8.8.8'), false);
  assert.equal(core.isPrivateIp('100.64.0.1'), true);
});
