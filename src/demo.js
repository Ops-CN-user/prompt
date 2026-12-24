'use strict';
// Local rule demo (no API key): lets people try the flow. Quality is NOT the real engine.
(function () {
  function analyze(text, context) {
    const ctx = (context || []).map(c => c.content).join(' ');
    const qs = [];
    if (!/(输出|格式|表格|列表|报告|代码|文档)/.test(text + ctx))
      qs.push({ q: '希望输出成什么形态？', options: ['一段话结论', '表格', '分步骤清单', '可运行代码'], multi: false });
    if (!/(不要|不能|必须|只|限|以内|之前)/.test(text))
      qs.push({ q: '有没有硬约束？', options: ['不要改现有结构', '有字数/时间上限', '只用现有工具', '没有特别约束'], multi: true });
    if (!/(验收|标准|完成|检查|测试)/.test(text + ctx))
      qs.push({ q: '怎么算做完？', options: ['能直接运行/使用', '附检查方法', '给出对比结果'], multi: true });
    return qs.slice(0, 6);
  }
  function optimize(text, answers, context) {
    const ans = (answers || []).filter(a => a.answer).map(a => `${a.q.replace(/[？?]$/, '')}：${a.answer}`).join('；');
    const ctxNote = (context || []).length ? `参考背景《${context.map(c => c.title).join('》《')}》中的相关事实与约束。` : '';
    const optimized = `${text.trim()}${ans ? `。要求：${ans}。` : ''}${ctxNote}未知但关键的信息请列为可配置项不要臆测；完成后按验收标准自检并说明结果。`;
    return { optimized, explanation: '【演示模式】本地规则拼装：保留原文，补入答复与验收要求。配置 API Key 后才是真优化引擎。',
      used_context: (context || []).map(c => ({ title: c.title, took: '演示模式仅引用标题' })) };
  }
  function action(act, text) {
    const map = {
      checkup: `【演示模式】体检：原文 ${text.length} 字。建议补齐：输出形态、硬约束、验收标准。配置 Key 后给完整体检。`,
      dual: `【演示模式】A 保守版：${text.trim()}\nB 完整版：${optimize(text, [], []).optimized}`,
      split: `【演示模式】拆任务：1. 明确目标与输入；2. 执行：${text.trim()}；3. 按验收标准检查并汇报。`,
      english: `【演示模式】配置 API Key 后生成英文版。原文：${text.trim()}`,
    };
    return { result: map[act] || text, explanation: '【演示模式】本地规则结果，质量不代表真引擎。', used_context: [] };
  }
  window.Demo = { analyze, optimize, action };
})();
