import path from 'node:path';
import { transcribe } from './asr.mjs';
import * as ops from './ops.mjs';

/* ------------------------------------------------------------------ *
 *  Voice → Illustrator: 语音识别（ASR）+ 中文指令解析 + 执行
 *  依赖 src/asr.mjs 的 transcribe()，把整段逻辑做成一个 ai_voice 工具。
 * ------------------------------------------------------------------ */

export const COLORS = {
  红: '#ef4444', 红色: '#ef4444', 橙: '#f97316', 橙色: '#f97316', 橘: '#f97316',
  黄: '#facc15', 黄色: '#facc15', 金黄: '#eab308', 金: '#eab308',
  绿: '#22c55e', 绿色: '#22c55e', 青: '#06b6d4', 青色: '#06b6d4',
  蓝: '#3b82f6', 蓝色: '#3b82f6', 天蓝: '#38bdf8', 深蓝: '#1d4ed8',
  紫: '#a855f7', 紫色: '#a855f7', 粉: '#ec4899', 粉色: '#ec4899', 粉红: '#ec4899', 玫红: '#f43f5e',
  黑: '#000000', 黑色: '#000000', 白: '#ffffff', 白色: '#ffffff',
  灰: '#9ca3af', 灰色: '#9ca3af', 棕: '#92400e', 棕色: '#92400e', 咖啡: '#92400e',
  银: '#cbd5e1', 银色: '#cbd5e1',
};

const SHAPES = {
  圆形: 'ellipse', 圆圈: 'ellipse', 圆: 'ellipse', 椭圆: 'ellipse', 椭圆形: 'ellipse',
  矩形: 'rect', 长方形: 'rect', 方块: 'rect', 正方形: 'rect', 方框: 'rect',
  三角形: 'polygon', 五角星: 'star', 星形: 'star', 星星: 'star', 星: 'star',
  多边形: 'polygon', 直线: 'line', 线条: 'line', 线: 'line',
};

function norm(s) {
  let t = String(s || '')
    .replace(/[\uFF01-\uFF5E]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .toLowerCase()
    .replace(/[，。！？、；：""''（）\s,.!?;:()'"\-_]/g, '');
  // Homophone repair for common Windows-dictation ASR errors in this domain.
  t = t.replace(/挂|瓜|刮|括|划|话|花/g, '画');
  t = t.replace(/缘起|原起|原了|原型|原形|远行|远景|远形|远见|原见|原起/g, '圆形');
  t = t.replace(/举行|巨型|巨形|局形|矩型/g, '矩形');
  t = t.replace(/五角形|五星|无角星|无角形/g, '五角星');
  t = t.replace(/三交|三脚|三角行/g, '三角');
  return t;
}

/* --------------------------- number parsing --------------------------- */

function arabicNumber(s) {
  const m = String(s || '').match(/-?\d+(?:\.\d+)?/);
  return m ? parseFloat(m[0]) : null;
}

const CN_DIGIT = { 零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };

function chineseToNumber(s) {
  // handle a run of Chinese numerals like 二十 / 三十五 / 一百 / 一百二十 / 两百
  let total = 0;
  let section = 0;
  let num = 0;
  for (const ch of String(s || '')) {
    if (ch in CN_DIGIT) { num = CN_DIGIT[ch]; continue; }
    if (ch === '十') { section += (num || 1) * 10; num = 0; continue; }
    if (ch === '百') { section += (num || 1) * 100; num = 0; continue; }
    if (ch === '千') { section += (num || 1) * 1000; num = 0; continue; }
    if (ch === '万') { total += (section + num) * 10000; section = 0; num = 0; continue; }
    break;
  }
  return total + section + num;
}

function firstNumber(s) {
  const a = arabicNumber(s);
  if (a !== null) return a;
  // find a Chinese numeral sequence
  const m = String(s || '').match(/[零一二两三四五六七八九十百千万]+/);
  if (m) return chineseToNumber(m[0]);
  return null;
}

function firstPercent(s) {
  const t = String(s || '');
  const n = firstNumber(t);
  if (n === null) return null;
  if (t.includes('%')) return n;
  if (/(倍)/.test(t)) return n * 100;
  return null;
}

function scaleFactor(s) {
  const t = String(s || '');
  const pct = firstPercent(t);
  if (pct !== null) return pct;
  if (/(放大|变大|增大)/.test(t)) return 120;
  if (/(缩小|变小)/.test(t)) return 80;
  return null;
}

function firstDims(s) {
  const t = String(s || '');
  let m = t.match(/(\d+(?:\.\d+)?)\s*[x×*]\s*(\d+(?:\.\d+)?)/);
  if (m) return [parseFloat(m[1]), parseFloat(m[2])];
  m = t.match(/宽\s*(\d+(?:\.\d+)?)\s*高\s*(\d+(?:\.\d+)?)/);
  if (m) return [parseFloat(m[1]), parseFloat(m[2])];
  m = t.match(/(\d+(?:\.\d+)?)\s*乘\s*(\d+(?:\.\d+)?)/);
  if (m) return [parseFloat(m[1]), parseFloat(m[2])];
  return null;
}

/* --------------------------- word pickers --------------------------- */

function pickColor(s) {
  if (/#[0-9a-f]{3,8}/.test(s)) return { hex: s.match(/#[0-9a-f]{3,8}/)[0], word: null };
  for (const key of Object.keys(COLORS)) {
    if (s.includes(key)) return { hex: COLORS[key], word: key };
  }
  return null;
}

function pickShape(s) {
  for (const key of Object.keys(SHAPES)) {
    if (s.includes(key)) return SHAPES[key];
  }
  return null;
}

function pickFont(s) {
  const t = s;
  const map = {
    微软雅黑: 'MicrosoftYaHei', 雅黑: 'MicrosoftYaHei', 黑体: 'SimHei',
    宋体: 'SimSun', 思源黑体: 'NotoSansSC', 楷体: 'KaiTi', 加粗: 'MicrosoftYaHei-Bold',
  };
  for (const key of Object.keys(map)) if (t.includes(key)) return map[key];
  return null;
}

function pickTextContent(s) {
  const m = String(s).match(/(?:写上|写|输入|内容为|内容是|标题为|标题是|文字为|文字是|添加文字|加上文字|内容)(.+)$/);
  if (m && m[1]) return m[1].trim();
  return null;
}

/* --------------------------- target resolution --------------------------- */

async function inventory(bridge, doc) {
  const res = await ops.selectItem(bridge, { doc });
  return (res && res.items) || [];
}

function itemLabel(it) {
  const nm = it && it.name ? String(it.name) : '';
  return `${nm || '(未命名)'}#${it.index}`;
}

function inventoryHint(items) {
  const names = [];
  for (const it of items) {
    const nm = String(it.name || '');
    if (nm && nm !== '__background' && names.indexOf(nm) < 0) names.push(nm);
  }
  const types = [];
  for (const it of items) {
    const ty = String(it.typename || '');
    if (ty && types.indexOf(ty) < 0) types.push(ty);
  }
  const parts = [];
  if (names.length) parts.push('名称: ' + names.slice(0, 15).join('、'));
  if (types.length) parts.push('类型: ' + types.join('、'));
  return parts.length ? '（文档对象 ' + items.length + ' 个；' + parts.join('；') + '）' : '（文档里没有对象）';
}

/**
 * Resolve which artwork items a spoken phrase refers to.
 * Deliberately conservative: never silently selects everything. Ambiguous
 * matches throw so a misheard word cannot recolor/delete the whole document.
 * Batch selection requires an explicit 全部/所有/每个.
 */
function matchIndices(items, s) {
  const t = norm(s);
  const has = (pred) => items.filter(pred);
  if (!items.length) throw new Error('当前文档没有可编辑对象');

  const explicitAll = /(全部|所有|全都|每个|每一个)/.test(t);

  // "第 N 个" (1-based, document paint order).
  const nth = t.match(/第([0-9零一二两三四五六七八九十百]+)个/);
  if (nth) {
    const n = firstNumber(nth[1]);
    if (n !== null) {
      if (n < 1 || n > items.length) throw new Error(`第 ${n} 个对象不存在，文档里共有 ${items.length} 个对象`);
      return [items[n - 1]];
    }
  }

  // Exact item name, longest first so "红色圆形" wins over "圆形".
  const names = items
    .map((i) => String(i.name || ''))
    .filter((nm) => nm && nm !== '__background')
    .sort((a, b) => b.length - a.length);
  for (const nm of names) {
    if (!t.includes(norm(nm))) continue;
    const hits = has((i) => String(i.name) === nm);
    if (!hits.length) continue;
    if (hits.length === 1 || explicitAll) return hits;
    throw new Error(`「${nm}」有 ${hits.length} 个同名对象，请说“第几个”或“全部 ${nm}”：${hits.map(itemLabel).join('、')}`);
  }

  if (t.includes('背景')) {
    const bg = has((i) => i.name === '__background');
    if (bg.length) return bg;
    throw new Error('文档里没有背景对象' + inventoryHint(items));
  }

  const groups = [];
  if (/(五角星|星星|星形)/.test(t)) groups.push({ label: '星形', test: (i) => String(i.name).includes('星') });
  if (/(圆形|椭圆|圆圈|圆)/.test(t)) groups.push({ label: '圆形', test: (i) => /圆|椭圆/.test(String(i.name)) });
  if (/(矩形|方形|长方)/.test(t)) groups.push({ label: '矩形', test: (i) => /矩形|方/.test(String(i.name)) });
  if (/(三角形|三角)/.test(t)) groups.push({ label: '三角形', test: (i) => String(i.name).includes('三角') });
  if (/(直线|线条|线)/.test(t)) groups.push({ label: '线条', test: (i) => String(i.name).includes('线') });
  if (/(多边形)/.test(t)) groups.push({ label: '多边形', test: (i) => String(i.name).includes('多边形') });
  if (/(文字|文本|标题|字号|字体)/.test(t)) groups.push({ label: '文字', test: (i) => i.typename === 'TextFrame' });

  for (const g of groups) {
    const hits = has(g.test);
    if (!hits.length) continue;
    if (hits.length === 1 || explicitAll) return hits;
    throw new Error(`匹配到 ${hits.length} 个${g.label}对象，请说得更具体（加“第几个”或“全部”）：${hits.map(itemLabel).join('、')}`);
  }

  if (explicitAll) {
    const all = has((i) => i.name !== '__background');
    if (all.length) return all;
  }

  throw new Error('没有匹配到要操作的对象' + inventoryHint(items) + '。可说对象名称、类型，或“第1个”');
}

/* --------------------------- intents --------------------------- */

function buildShapeElement(type, text, W, H, color) {
  const size = firstNumber(text);
  const dims = firstDims(text);
  const big = /(大)/.test(text) && !/大小/.test(text);
  const small = /(小)/.test(text) && !/大小/.test(text);
  const cx = W / 2, cy = H / 2;
  const fill = color ? color.hex : '#3b82f6';
  const nameMap = { ellipse: '圆形', rect: '矩形', star: '五角星', polygon: '多边形', line: '直线' };

  if (type === 'ellipse') {
    const d = dims ? dims[0] : (size || (big ? 300 : small ? 120 : 260));
    return { type: 'ellipse', name: nameMap.ellipse, x: cx - d / 2, y: cy - d / 2, width: d, height: d, fill };
  }
  if (type === 'rect') {
    const d = dims ? dims : [big ? 360 : small ? 140 : 280, big ? 240 : small ? 100 : 200];
    return { type: 'rect', name: nameMap.rect, x: cx - d[0] / 2, y: cy - d[1] / 2, width: d[0], height: d[1], fill };
  }
  if (type === 'star') {
    const r = size || (big ? 180 : small ? 70 : 130);
    return { type: 'star', name: nameMap.star, cx, cy, points: 5, radius: r, fill };
  }
  if (type === 'polygon') {
    const r = size || (big ? 180 : small ? 70 : 130);
    const sides = firstNumber(text) >= 3 ? firstNumber(text) : 3;
    return { type: 'polygon', name: nameMap.polygon, cx, cy, sides, radius: r, fill };
  }
  if (type === 'line') {
    const len = size || 400;
    return { type: 'line', name: nameMap.line, x: cx - len / 2, y: cy, x2: cx + len / 2, y2: cy, stroke: fill };
  }
  return { type: 'rect', name: nameMap.rect, x: cx - 140, y: cy - 100, width: 280, height: 200, fill };
}

async function doDraw(bridge, text, opts) {
  const dims = firstDims(text);
  let W = (dims && dims[0]) || opts.width || 800;
  let H = (dims && dims[1]) || opts.height || 600;
  const color = pickColor(norm(text));
  const shape = pickShape(norm(text));
  const content = pickTextContent(text);
  const background = /透明/.test(norm(text))
    ? 'none'
    : (norm(text).includes('背景') ? (color ? color.hex : '#ffffff') : '#ffffff');

  // Append mode: when a document name/index is given, draw into it and use its
  // real artboard size instead of creating a new document.
  let docName = null;
  if (opts.doc !== undefined && opts.doc !== null && opts.doc !== '') {
    const st = await ops.getStatus(bridge);
    if (!st || !st.running) throw new Error('Illustrator 未运行，无法追加到已有文档');
    const docs = st.documents || [];
    const target = typeof opts.doc === 'number' ? docs[opts.doc] : docs.find((d) => String(d.name) === String(opts.doc));
    if (!target) {
      throw new Error(`找不到文档「${opts.doc}」。已打开：${docs.map((d) => d.name).join('、') || '(无)'}`);
    }
    docName = target.name;
    if (target.width) W = target.width;
    if (target.height) H = target.height;
  }

  const elements = [];
  if (shape) elements.push(buildShapeElement(shape, text, W, H, color));
  if (content) {
    elements.push({
      type: 'text', name: '标题', text: content, x: W / 2, y: Math.round(H * 0.8),
      size: firstNumber(text) || 48, color: color ? color.hex : '#111827', align: 'center',
    });
  }
  if (!elements.length) {
    // no shape/word recognized → draw a colored shape anyway
    elements.push(buildShapeElement('ellipse', text, W, H, color));
  }
  const scene = docName ? { elements } : { canvas: { width: W, height: H, background }, elements };
  const res = await ops.draw(bridge, {
    scene,
    doc: docName,
    out: opts.out || ops.defaultOutput('voice', 'png'),
    scale: opts.scale,
    transparent: opts.transparent,
  });
  return {
    intent: { canvas: [W, H], background: docName ? undefined : background, doc: docName, elements: elements.length },
    message: docName
      ? `已在文档「${docName}」上追加 ${elements.length} 个元素`
      : `已在 ${W}×${H} 画布上绘制 ${elements.length} 个元素`,
    result: res,
  };
}

async function doNewDoc(bridge, text, opts) {
  const dims = firstDims(text) || [opts.width || 800, opts.height || 600];
  const background = pickColor(norm(text));
  const transparent = opts.transparent === true || /(透明)/.test(norm(text));
  const res = await ops.newDocument(bridge, {
    width: dims[0],
    height: dims[1],
    background: transparent ? 'none' : (background ? background.hex : undefined),
  });
  return {
    intent: { canvas: dims, transparent },
    message: `已新建 ${dims[0]}×${dims[1]} ${transparent ? '透明' : ''}文档`.replace('  ', ' '),
    result: res,
  };
}

async function doExport(bridge, text, opts) {
  const pct = firstPercent(text);
  const scale = pct !== null ? Math.round(pct) : (opts.scale || 1);
  const target = opts.out || ops.defaultOutput('voice-export', 'png');
  const res = await ops.exportDoc(bridge, { doc: opts.doc, path: target, scale, transparent: opts.transparent });
  return { intent: { scale, path: target }, message: `已导出到 ${target}`, result: res };
}

async function doRecolor(bridge, text, opts) {
  const color = pickColor(norm(text));
  if (!color) throw new Error('未识别到颜色');
  const items = await inventory(bridge, opts.doc);
  const picks = matchIndices(items, text);
  if (!picks.length) throw new Error('没有可改色的对象');
  for (const it of picks) {
    const base = { doc: opts.doc, index: it.index };
    if (it.typename === 'TextFrame') await ops.applyTextStyle(bridge, { ...base, fillColor: color.hex });
    else await ops.modifyItem(bridge, { ...base, fillColor: color.hex });
  }
  return { intent: { color: color.hex, count: picks.length }, message: `已把 ${picks.length} 个对象改成 ${color.hex}`, result: { changed: picks.length } };
}

async function doTextStyle(bridge, text, opts) {
  const items = await inventory(bridge, opts.doc);
  const picks = matchIndices(items, text).filter((i) => i.typename === 'TextFrame');
  if (!picks.length) throw new Error('文档里没有文字对象');
  const content = pickTextContent(text);
  const size = firstNumber(text);
  const font = pickFont(norm(text));
  const color = pickColor(norm(text));
  for (const it of picks) {
    const p = { doc: opts.doc, index: it.index };
    if (content !== null) p.text = content;
    if (size !== null) p.size = size;
    if (font) p.font = font;
    if (color) p.fillColor = color.hex;
    await ops.applyTextStyle(bridge, p);
  }
  return { intent: { text: content, size, font, color: color && color.hex }, message: '已更新文字样式', result: { updated: picks.length } };
}

async function doMove(bridge, text, opts) {
  const t = norm(text);
  const n = firstNumber(text) || 100;
  let dx = 0, dy = 0;
  if (t.includes('左')) dx = -n;
  else if (t.includes('右')) dx = n;
  if (t.includes('上')) dy = -n;
  else if (t.includes('下')) dy = n;
  const items = await inventory(bridge, opts.doc);
  const picks = matchIndices(items, text);
  for (const it of picks) await ops.transformItem(bridge, { doc: opts.doc, index: it.index, dx, dy });
  return { intent: { dx, dy, count: picks.length }, message: `已移动 ${picks.length} 个对象 (${dx}, ${dy})`, result: { moved: picks.length } };
}

async function doScale(bridge, text, opts) {
  const scale = scaleFactor(text);
  if (scale === null) throw new Error('未识别到缩放比例');
  const items = await inventory(bridge, opts.doc);
  const picks = matchIndices(items, text);
  for (const it of picks) await ops.transformItem(bridge, { doc: opts.doc, index: it.index, scale });
  return { intent: { scale, count: picks.length }, message: `已缩放 ${picks.length} 个对象到 ${scale}%`, result: { scaled: picks.length } };
}

async function doRotate(bridge, text, opts) {
  const t = norm(text);
  let deg = firstNumber(text) || 90;
  if (t.includes('逆') || t.includes('反')) deg = -deg;
  const items = await inventory(bridge, opts.doc);
  const picks = matchIndices(items, text);
  for (const it of picks) await ops.transformItem(bridge, { doc: opts.doc, index: it.index, rotate: deg });
  return { intent: { rotate: deg, count: picks.length }, message: `已旋转 ${picks.length} 个对象 ${deg}°`, result: { rotated: picks.length } };
}

async function doDelete(bridge, text, opts) {
  const items = await inventory(bridge, opts.doc);
  const picks = matchIndices(items, text);
  for (const it of picks) await ops.deleteItem(bridge, { doc: opts.doc, index: it.index });
  return { intent: { count: picks.length }, message: `已删除 ${picks.length} 个对象`, result: { deleted: picks.length } };
}

async function doStatus(bridge, text, opts) {
  const res = await ops.getStatus(bridge);
  return { intent: {}, message: `Illustrator ${res.running ? '在线' : '离线'}`, result: res };
}

/* --------------------------- parse --------------------------- */

export function parseVoice(text) {
  const raw = String(text || '').trim();
  const s = norm(raw);
  if (!s) return { matched: false, reason: '没有识别到内容' };

  if (/(状态|在线|文档信息|几个文档)/.test(s)) return { matched: true, type: 'status' };
  if (/(新建|创建|建一个|开一个)(画布|文档|文件)/.test(s)) return { matched: true, type: 'newDoc' };
  if (/(导出|输出|另存为|保存为|保存图片)/.test(s)) return { matched: true, type: 'export' };
  if (/(删除|删掉|去掉|移除)/.test(s)) return { matched: true, type: 'delete' };
  if (/(移动|平移|挪|往[左右上下]|向[左右上下])/.test(s)) return { matched: true, type: 'move' };
  if (/(旋转|转动|转一下)/.test(s)) return { matched: true, type: 'rotate' };
  if (/(放大|缩小|缩放|变大|变小)/.test(s)) return { matched: true, type: 'scale' };

  const color = pickColor(s);
  if (/(改成|换成|变成|改为|染成|涂成|填充为)/.test(s) && color) return { matched: true, type: 'recolor' };
  if (/(画|绘制|生成|创建一个|做个)/.test(s)) return { matched: true, type: 'draw' };
  if (/(字号|字体|加粗|文字|标题|内容|写上|输入)/.test(s)) return { matched: true, type: 'text' };

  return {
    matched: false,
    reason: '未识别的指令',
    hint: '支持：画一个红色圆形、把背景改成蓝色、把标题字号改成72、放大20%、向右移动100、导出一张图片等',
  };
}

async function execIntent(bridge, type, text, opts) {
  switch (type) {
    case 'status': return doStatus(bridge, text, opts);
    case 'newDoc': return doNewDoc(bridge, text, opts);
    case 'export': return doExport(bridge, text, opts);
    case 'recolor': return doRecolor(bridge, text, opts);
    case 'text': return doTextStyle(bridge, text, opts);
    case 'move': return doMove(bridge, text, opts);
    case 'scale': return doScale(bridge, text, opts);
    case 'rotate': return doRotate(bridge, text, opts);
    case 'delete': return doDelete(bridge, text, opts);
    case 'draw': return doDraw(bridge, text, opts);
    default: throw new Error(`unknown voice intent: ${type}`);
  }
}

/**
 * Top-level: transcribe audio, parse the Chinese command, optionally execute it.
 * params: audio|audioBase64, format, provider, apiKey, baseUrl, model, language,
 *         execute (default true), out, doc, width, height, scale, timeoutMs, asrTimeoutMs.
 */
export async function voiceCommand(bridge, params = {}) {
  let transcript;
  let asr;
  if (params.text) {
    transcript = String(params.text).trim();
    asr = { provider: 'text', language: params.language || 'zh-CN' };
  } else {
    asr = await transcribe({
      audio: params.audio, audioBase64: params.audioBase64, format: params.format,
      provider: params.provider, apiKey: params.apiKey, baseUrl: params.baseUrl, model: params.model,
      language: params.language, timeoutMs: params.asrTimeoutMs || params.timeoutMs,
    });
    transcript = asr.text || '';
  }

  const parsed = parseVoice(transcript);
  const execute = params.execute !== false;
  let result = null;
  let message = '';
  let intent = null;
  let usedTranscript = transcript;

  // If the top transcript does not match, try recognition alternatives.
  if (!parsed.matched && asr.alternatives && asr.alternatives.length) {
    for (const alt of asr.alternatives) {
      const altText = String(alt.text || '').trim();
      if (!altText || altText === transcript) continue;
      const p = parseVoice(altText);
      if (p.matched) {
        usedTranscript = altText;
        Object.assign(parsed, p);
        break;
      }
    }
  }

  if (parsed.matched && execute) {
    const r = await execIntent(bridge, parsed.type, usedTranscript, params);
    result = r.result;
    message = r.message;
    intent = r.intent;
  } else if (parsed.matched) {
    message = `已识别指令「${usedTranscript}」，未执行（execute=false）`;
    intent = { type: parsed.type };
  } else {
    message = `${parsed.reason}：${usedTranscript}${parsed.hint ? '。' + parsed.hint : ''}`;
  }

  return {
    ok: true,
    transcript,
    matchedTranscript: usedTranscript,
    confidence: asr.confidence,
    provider: asr.provider,
    language: asr.language,
    alternatives: asr.alternatives,
    matched: parsed.matched,
    type: parsed.type,
    intent,
    executed: parsed.matched && execute,
    result,
    message,
  };
}
