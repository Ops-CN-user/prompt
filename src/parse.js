'use strict';
// Local file parsing in renderer. No third-party deps:
// docx/pptx/xlsx are zip+XML (native DecompressionStream), PDF via FlateDecode text streams.
(function () {
  const TEXT_EXT = ['txt','md','markdown','csv','json','html','htm','xml','yml','yaml','toml','ini','log',
    'js','ts','jsx','tsx','py','java','c','cpp','h','cs','go','rs','php','rb','sh','bat','ps1','sql','css','vue'];
  const SKIP_DIRS = ['node_modules','.git','dist','build','out','.next','target','__pycache__','.venv','vendor'];

  async function inflate(bytes, format) {
    const ds = new DecompressionStream(format);
    const stream = new Blob([bytes]).stream().pipeThrough(ds);
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }
  async function unzipEntries(buf) {
    const dv = new DataView(buf); const u8 = new Uint8Array(buf);
    let eocd = -1;
    for (let i = buf.byteLength - 22; i >= Math.max(0, buf.byteLength - 66000); i--) {
      if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error('文件不是有效的 zip 结构');
    const count = dv.getUint16(eocd + 10, true);
    let off = dv.getUint32(eocd + 16, true);
    const entries = {};
    for (let n = 0; n < count; n++) {
      if (dv.getUint32(off, true) !== 0x02014b50) break;
      const method = dv.getUint16(off + 10, true);
      const compSize = dv.getUint32(off + 20, true);
      const nameLen = dv.getUint16(off + 28, true);
      const extraLen = dv.getUint16(off + 30, true);
      const commentLen = dv.getUint16(off + 32, true);
      const localOff = dv.getUint32(off + 42, true);
      const name = new TextDecoder().decode(u8.slice(off + 46, off + 46 + nameLen));
      const lNameLen = dv.getUint16(localOff + 26, true);
      const lExtraLen = dv.getUint16(localOff + 28, true);
      const dataStart = localOff + 30 + lNameLen + lExtraLen;
      const comp = u8.slice(dataStart, dataStart + compSize);
      entries[name] = { method, comp };
      off += 46 + nameLen + extraLen + commentLen;
    }
    return entries;
  }
  async function entryText(entries, name) {
    const e = entries[name]; if (!e) return '';
    const raw = e.method === 0 ? e.comp : await inflate(e.comp, 'deflate-raw');
    return new TextDecoder().decode(raw);
  }
  function xmlText(xml) {
    return xml.replace(/<a:br[^>]*>/g, '\n').replace(/<\/w:p>|<\/a:p>|<\/row>/g, '\n')
      .replace(/<[^>]+>/g, ' ')
      .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
      .replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim();
  }
  async function parseOffice(buf, ext) {
    const entries = await unzipEntries(buf);
    let parts = [];
    if (ext === 'docx') parts = ['word/document.xml'];
    else if (ext === 'pptx') parts = Object.keys(entries).filter(n => /^ppt\/slides\/slide\d+\.xml$/.test(n)).sort();
    else if (ext === 'xlsx') parts = ['xl/sharedStrings.xml', ...Object.keys(entries).filter(n => /^xl\/worksheets\/sheet\d+\.xml$/.test(n)).sort()];
    const texts = [];
    for (const p of parts) { const t = xmlText(await entryText(entries, p)); if (t) texts.push(t); }
    return texts.join('\n');
  }
  async function parsePdf(buf) {
    const u8 = new Uint8Array(buf);
    const latin = new TextDecoder('latin1').decode(u8);
    const chunks = [];
    const re = /stream\r?\n/g; let m;
    while ((m = re.exec(latin))) {
      const start = m.index + m[0].length;
      const end = latin.indexOf('endstream', start);
      if (end < 0) break;
      let data = u8.slice(start, end);
      while (data.length && (data[data.length - 1] === 10 || data[data.length - 1] === 13)) data = data.slice(0, -1);
      let decoded = null;
      try { decoded = new TextDecoder('latin1').decode(await inflate(data, 'deflate')); } catch (_) {
        try { decoded = new TextDecoder('latin1').decode(data); } catch (_) { /* skip */ }
      }
      if (!decoded || !/(Tj|TJ|')/.test(decoded)) continue;
      const strs = [...decoded.matchAll(/\((?:\\.|[^()\\])*\)\s*(?:Tj|')/g)].map(x => x[0]);
      const arrays = [...decoded.matchAll(/\[((?:\((?:\\.|[^()\\])*\)|[^\]])*)\]\s*TJ/g)].map(x => x[1]);
      const unesc = s => s.replace(/\\([nrtbf()\\])/g, (_, c) => ({ n: '\n', r: '', t: ' ', b: '', f: '', '(': '(', ')': ')', '\\': '\\' }[c]));
      for (const s of strs) chunks.push(unesc(s.slice(1, s.lastIndexOf(')'))));
      for (const a of arrays) chunks.push([...a.matchAll(/\((?:\\.|[^()\\])*\)/g)].map(x => unesc(x[0].slice(1, -1))).join(''));
    }
    return chunks.join('\n').replace(/[ \t]+/g, ' ').trim();
  }

  async function parseFile(file) {
    const ext = (file.name.split('.').pop() || '').toLowerCase();
    if (file.size === 0) throw new Error(`《${file.name}》是空文件`);
    if (file.size > 20 * 1024 * 1024) throw new Error(`《${file.name}》超过 20MB 上限`);
    let content = '';
    if (TEXT_EXT.includes(ext)) content = await file.text();
    else if (['docx', 'pptx', 'xlsx'].includes(ext)) content = await parseOffice(await file.arrayBuffer(), ext);
    else if (ext === 'pdf') content = await parsePdf(await file.arrayBuffer());
    else throw new Error(`不支持 .${ext} 格式（支持 txt/md/csv/json/html/代码、pdf、docx、pptx、xlsx）`);
    content = content.trim();
    if (!content) throw new Error(`《${file.name}》没提取到文字${ext === 'pdf' ? '（可能是扫描版 PDF，请改粘贴文字）' : ''}`);
    return { title: file.name, content, source: '文件' };
  }
  function isSkippablePath(p) { return String(p || '').split(/[\\/]/).some(seg => SKIP_DIRS.includes(seg)); }
  window.Parse = { parseFile, isSkippablePath, TEXT_EXT };
})();
