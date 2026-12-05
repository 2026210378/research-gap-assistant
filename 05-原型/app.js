/* 文献缺口挖掘助手 · 交互原型
 * 纯前端、无后端；PDF 原文/解析全文不持久化；对话记忆存 localStorage（模拟外部存储）。
 * 文件选择只显示清单，不解析正文。
 */

const DEMO = { user: 'demo', pass: 'demo1234' };
const LIMITS = { maxPapers: 60, minPapers: 3, dailyAnalyses: 3 };
const CONV_KEY = 'rg_conversations_v1';
const CONV_LIMIT = 20;
const MSG_LIMIT = 200;

function loadConversations() {
  try {
    const raw = localStorage.getItem(CONV_KEY);
    const arr = raw ? JSON.parse(raw) : [];
    return Array.isArray(arr) ? arr.slice(0, CONV_LIMIT) : [];
  } catch (e) { return []; }
}
function saveConversations(list) {
  try { localStorage.setItem(CONV_KEY, JSON.stringify(list.slice(0, CONV_LIMIT))); } catch (e) { /* 原型忽略存储异常 */ }
}
function welcomeText() {
  return '分析完成：当前会话已生成缺口与选题。你可以问我“有哪些缺口”“哪个选题最值得做”或“证据在哪一页”。\n注意：对话记忆会保留对话、文献清单与分析结果；PDF 原文与解析全文不保存。';
}
function buildConversationRecord() {
  const now = new Date().toISOString();
  return {
    id: state.conversationId,
    name: state.session.name || '未命名会话',
    topic: state.session.topic || '',
    language: state.session.language,
    createdAt: state.conversationCreatedAt || now,
    updatedAt: now,
    messages: state.messages.slice(-MSG_LIMIT).map((m) => ({
      role: m.role,
      content: m.content,
      created_at: m.created_at || now,
    })),
    documents: state.papers.map((p) => ({
      title: p.title,
      sourceLabel: p.sourceLabel,
      sizeLabel: p.sizeLabel,
      status: p.status,
      ocr: !!p.ocr,
      metadataOnly: !!p.metadataOnly,
      pages: p.pages,
    })),
    results: state.analysis.done ? {
      gaps: state.gaps,
      topics: state.topics,
      evidence: state.evidence,
      plagiarism: state.plagiarism,
      partitions: state.partitions,
      partitionImported: state.partitionImported,
      citationsFormat: state.citationsFormat,
      tokens: state.analysis.tokens,
    } : null,
  };
}
function persistConversation() {
  if (!state.loggedIn || !state.conversationId) return;
  const list = loadConversations();
  const rec = buildConversationRecord();
  const i = list.findIndex((x) => x.id === rec.id);
  if (i >= 0) list[i] = rec; else list.unshift(rec);
  list.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
  saveConversations(list);
}

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = (() => { let n = 0; return (p = 'id') => `${p}-${++n}`; })();

const STEP_NAMES = ['新建会话', '导入文献', '解析文献', '分析', '结果', '导出'];
const STEP_NAMES_EN = ['New session', 'Import', 'Parse', 'Analyze', 'Results', 'Export'];
const TYPE_NAMES = ['结论冲突', '方法与数据缺口', '作者自述未来工作', '跨文献空白/交叉领域'];
const TYPE_CLASS = ['type-0', 'type-1', 'type-2', 'type-3'];

const SAMPLE_TITLES = [
  '基于深度学习的医学影像分割方法综述',
  '面向小样本场景的跨域目标检测研究',
  '图神经网络在药物发现中的应用与局限',
  '多模态大模型的知识编辑方法评估',
  '联邦学习中的隐私保护与效率权衡',
  '面向边缘计算的自适应推理调度',
  '低资源语言机器翻译的数据增强策略',
  '时间序列异常检测的可解释性研究',
  '面向科研文献的检索增强生成方法',
  '跨模态检索中的对比学习综述',
];

const EVIDENCE_SEED = [
  { id: 'E1', paperIdx: 0, page: 4, para: 2, quote: '现有方法在跨中心数据上性能下降明显，作者指出这一现象尚未得到充分解释。', status: 'located' },
  { id: 'E2', paperIdx: 1, page: 7, para: 3, quote: '我们的实验表明，跨中心场景下性能反而提升，与已有结论不一致。', status: 'located' },
  { id: 'E3', paperIdx: 2, page: 3, para: 1, quote: '样本量仅 120 例，且缺乏外部验证，结论的泛化性仍需谨慎看待。', status: 'located' },
  { id: 'E4', paperIdx: 3, page: 5, para: 4, quote: '公开数据集仅覆盖单一机构，跨机构泛化性尚未验证。', status: 'manual_review' },
  { id: 'E5', paperIdx: 4, page: 9, para: 1, quote: '未来将探索低资源语言下的迁移学习与跨语言证据对齐。', status: 'located' },
  { id: 'E6', paperIdx: 5, page: 2, para: 2, quote: '现有工作很少同时考虑推理效率与结果可解释性。', status: 'located' },
  { id: 'E7', paperIdx: 6, page: 6, para: 3, quote: '跨学科方法在材料发现中的潜力尚未被系统评估。', status: 'manual_review' },
  { id: 'E8', paperIdx: 7, page: 8, para: 2, quote: '该方法在长尾分布下失效，作者未给出解决方案。', status: 'located', ocr: true },
];

const GAP_SEED = [
  { id: 'G1', type: 0, desc: '跨中心医学影像分割的性能结论相互矛盾：一篇报告性能下降，另一篇报告性能提升。', refs: ['E1', 'E2'], papers: [0, 1] },
  { id: 'G2', type: 1, desc: '现有研究样本量小、数据来源单一，跨机构泛化性缺乏验证。', refs: ['E3', 'E4'], papers: [2, 3] },
  { id: 'G3', type: 2, desc: '作者明确提出未来将探索低资源语言迁移学习，但尚未开展。', refs: ['E5'], papers: [4] },
  { id: 'G4', type: 3, desc: '效率与可解释性的联合优化、跨学科材料发现，均是单篇文献未覆盖但组合后可行的方向。', refs: ['E6', 'E7'], papers: [5, 6] },
  { id: 'G5', type: 0, desc: '长尾分布下的失效问题与主流方法的适用边界存在冲突，缺少统一解释。', refs: ['E8', 'E3'], papers: [7, 2] },
];

const TOPIC_SEED = [
  { id: 'T1', title: '跨中心医学影像分割的鲁棒性评估与自适应校准', q: '跨中心数据分布差异如何影响分割性能？能否用轻量校准恢复性能？', entry: '从现有结论冲突出发，先复现两篇文献的实验设置，再做跨中心校准。', refs: ['G1', 'E1', 'E2'], feas: ['公开数据集可得：中', '方法成熟度：高', '工作量：中'], design: { method: '多中心对照实验 + 自适应归一化', data: '2–3 个公开分割数据集 + 1 个自建小样本集', innovation: '把结论冲突转化为可检验的校准假设' } },
  { id: 'T2', title: '面向小样本跨域检测的外部验证基准', q: '现有小样本检测方法在跨机构数据上是否仍有效？', entry: '针对样本量小、数据单一的方法与数据缺口，构建外部验证基准。', refs: ['G2', 'E3', 'E4'], feas: ['数据可得性：中', '方法成熟度：中', '工作量：较高'], design: { method: '基准构建 + 系统性复现', data: '3 个公开检测数据集', innovation: '把“泛化性未验证”变成可复用的评估协议' } },
  { id: 'T3', title: '低资源语言迁移学习中的证据对齐', q: '低资源语言迁移时，如何保持检索证据与译文的语义对齐？', entry: '从作者自述的未来工作切入，结合检索增强生成做跨语言证据对齐。', refs: ['G3', 'E5'], feas: ['数据可得性：中', '方法成熟度：中', '工作量：中'], design: { method: '跨语言检索 + 对齐评估', data: '2 个低资源语言平行语料', innovation: '把未来工作转化为可操作的证据对齐指标' } },
  { id: 'T4', title: '效率—可解释性联合约束下的边缘推理调度', q: '边缘设备上能否同时满足推理效率与结果可解释性？', entry: '组合跨文献空白：效率调度与可解释性评估尚未联合研究。', refs: ['G4', 'E6', 'E7'], feas: ['数据可得性：高', '方法成熟度：中', '工作量：中'], design: { method: '多目标调度 + 可解释性评估', data: '公开边缘推理基准', innovation: '把两个单篇空白组合为联合优化问题' } },
];

const PLAGIARISM_SEED = [
  { a: 0, b: 1, score: 86, frag: '两篇文献的引言段落高度相似（跨中心性能下降的表述）。' },
  { a: 2, b: 3, score: 62, frag: '方法部分的样本描述与数据来源表述相近。' },
  { a: 5, b: 6, score: 41, frag: '相关工作部分的术语使用相近，但结论不同。' },
];

const PARTITION_SEED = [
  { journal: 'Journal of Biomedical Imaging', issn: '1234-5678', partition: 'Q1 / 二区', year: '2025', source: 'CSV 第 3 行' },
  { journal: 'Pattern Recognition', issn: '0031-3203', partition: 'Q1 / 一区', year: '2025', source: 'CSV 第 8 行' },
  { journal: 'IEEE Transactions on Image Processing', issn: '1057-7149', partition: 'Q1 / 一区', year: '2025', source: 'CSV 第 12 行' },
];

const state = {
  lang: 'zh',
  loggedIn: false,
  step: 1,
  maxStep: 1,
  session: { name: '', topic: '', language: 'zh' },
  conversationId: null,
  conversationCreatedAt: null,
  papers: [],
  parse: { started: false, running: false, doneCount: 0 },
  analysis: { started: false, running: false, done: false, stage: 0, readDone: 0, tokens: 0, analysesToday: 0, timer: null },
  gaps: [],
  topics: [],
  evidence: [],
  messages: [],
  plagiarism: [],
  partitions: [],
  partitionImported: false,
  citationsFormat: 'gbt',
  resultTab: 'overview',
  gapFilter: 'all',
  evidenceFilter: 'all',
  activeEvidence: null,
  translation: false,
  searchQuery: '',
  searchResults: [],
  exportFormats: new Set(['md']),
  manualConfirmed: false,
  toastTimer: null,
};

/* ---------------- 基础 UI ---------------- */
function toast(message, kind = '') {
  const el = $('#toast');
  el.textContent = message;
  el.className = 'toast ' + kind;
  el.classList.remove('hidden');
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => el.classList.add('hidden'), 2800);
}

function showModal(title, bodyHtml, footHtml = '') {
  const root = $('#modal-root');
  root.innerHTML = `
    <div class="modal" role="dialog" aria-modal="true">
      <div class="modal-head"><h3>${esc(title)}</h3><button class="btn ghost small" data-action="close-modal">关闭</button></div>
      <div class="modal-body">${bodyHtml}</div>
      ${footHtml ? `<div class="modal-foot">${footHtml}</div>` : ''}
    </div>`;
  root.classList.remove('hidden');
}
function closeModal() { $('#modal-root').classList.add('hidden'); $('#modal-root').innerHTML = ''; }

function confirmModal(title, text, onConfirm, confirmLabel = '确认') {
  showModal(title, `<p>${esc(text)}</p>`, `
    <button class="btn" data-action="close-modal">取消</button>
    <button class="btn primary" id="modal-confirm">${esc(confirmLabel)}</button>`);
  $('#modal-confirm').onclick = () => { closeModal(); onConfirm(); };
}

function statusPill(status) {
  const map = {
    pending: ['neutral', '待解析'],
    parsing: ['warn', '解析中'],
    success: ['ok', '解析成功'],
    ocr: ['blue', 'OCR 成功'],
    failed: ['err', '失败'],
    metadata: ['warn', '仅元数据'],
  };
  const [cls, label] = map[status] || ['neutral', status];
  return `<span class="pill ${cls}">${label}</span>`;
}

function typeBadge(type) {
  return `<span class="type-badge ${TYPE_CLASS[type]}">${TYPE_NAMES[type]}</span>`;
}

function successCount() {
  return state.papers.filter((p) => p.status === 'success' || p.status === 'ocr').length;
}
function analyzableCount() {
  return state.papers.filter((p) => (p.status === 'success' || p.status === 'ocr') && !p.metadataOnly).length;
}

/* ---------------- 登录 ---------------- */
$('#login-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const u = $('#login-user').value.trim();
  const p = $('#login-pass').value;
  if (u === DEMO.user && p === DEMO.pass) {
    $('#login-error').classList.add('hidden');
    state.loggedIn = true;
    resetSession();
    state.messages = [];
    $('#login-screen').classList.add('hidden');
    $('#app-screen').classList.remove('hidden');
    state.step = 1; state.maxStep = 1;
    render();
    toast('已登录演示账号。PDF/全文不保存；对话记忆会保存消息、文献清单与结果。');
  } else {
    $('#login-error').classList.remove('hidden');
  }
});

function resetSession() {
  state.step = 1;
  state.maxStep = 1;
  state.session = { name: '', topic: '', language: 'zh' };
  state.conversationId = null;
  state.conversationCreatedAt = null;
  state.papers = [];
  state.parse = { started: false, running: false, doneCount: 0 };
  state.analysis = { started: false, running: false, done: false, stage: 0, readDone: 0, tokens: 0, analysesToday: 0, timer: null };
  state.gaps = [];
  state.topics = [];
  state.evidence = [];
  state.messages = [];
  state.plagiarism = [];
  state.partitions = [];
  state.partitionImported = false;
  state.resultTab = 'overview';
  state.gapFilter = 'all';
  state.evidenceFilter = 'all';
  state.activeEvidence = null;
  state.translation = false;
  state.searchResults = [];
  state.exportFormats = new Set(['md']);
  state.manualConfirmed = false;
  closeModal();
  $('#evidence-drawer').classList.add('hidden');
  $('#chat-drawer').classList.add('hidden');
}

/* ---------------- 渲染入口 ---------------- */
function render() {
  if (!state.loggedIn) return;
  renderTopbar();
  renderSteps();
  renderStatusbar();
  if (state.step === 1) renderStep1();
  if (state.step === 2) renderStep2();
  if (state.step === 3) renderStep3();
  if (state.step === 4) renderStep4();
  if (state.step === 5) renderStep5();
  if (state.step === 6) renderStep6();
}

function renderTopbar() {
  const label = state.session.name ? `${state.session.name} · ${state.session.topic || '未填主题'}` : '未开始会话';
  $('#session-label').textContent = label;
  $('#lang-toggle').textContent = state.lang === 'zh' ? 'EN' : '中文';
}

function renderSteps() {
  const names = state.lang === 'zh' ? STEP_NAMES : STEP_NAMES_EN;
  $('#steps').innerHTML = names.map((name, i) => {
    const n = i + 1;
    const done = n < state.step || (n === state.step && state.maxStep > n);
    const active = n === state.step;
    const disabled = n > state.maxStep;
    return `<button class="step ${active ? 'active' : ''} ${done ? 'done' : ''}" data-action="goto-step" data-step="${n}" ${disabled ? 'disabled title="请先完成前一步"' : ''}>
      <span class="num">${done ? '✓' : n}</span><span class="label">${esc(name)}</span>
    </button>`;
  }).join('');
}

function renderStatusbar() {
  const analyzable = analyzableCount();
  $('#status-hint').textContent = `第 ${state.step} 步 · ${STEP_NAMES[state.step - 1]}`;
  $('#status-papers').textContent = `${state.papers.length} 篇（可分析 ${analyzable}）`;
  $('#status-token').textContent = `token ${state.analysis.tokens}`;
}

function goStep(n) {
  if (n > state.maxStep) { toast('请先完成前一步。'); return; }
  if (n === 4 && analyzableCount() < LIMITS.minPapers) { toast('至少需要 3 篇可分析文献。', 'warn'); return; }
  state.step = n;
  render();
}

/* ---------------- 第 1 步 ---------------- */
function renderStep1() {
  $('#step-content').innerHTML = `
    <div class="welcome-hero">
      <div class="welcome-orb"></div>
      <div class="welcome-copy">
        <span class="eyebrow">Research Gap Mining · 欢迎</span>
        <h1>你好，我是你的文献缺口挖掘助手 👋</h1>
        <p>把你手头的一批文献交给我：我会逐篇读出研究问题、方法、数据与结论，跨篇找出四类研究缺口，再给你 3–5 个带原文证据的选题建议与研究设计草案。每条依据都能回到原文页码，先看证据，再决定选题。</p>
        <div class="feature-grid">
          <div class="feature"><span>🔎</span><b>四类缺口</b><small>结论冲突 / 方法与数据 / 未来工作 / 跨文献空白</small></div>
          <div class="feature"><span>📌</span><b>证据可回溯</b><small>点击证据回到原文页码并高亮原句</small></div>
          <div class="feature"><span>🧭</span><b>选题可比较</b><small>证据强度、可行性、创新性可视化</small></div>
        </div>
        <div class="guide-steps">
          <div class="guide-step"><i>1</i><b>新建会话</b><span>填名称与主题</span></div>
          <div class="guide-step"><i>2</i><b>导入 3–60 篇</b><span>PDF / 粘贴 / 检索</span></div>
          <div class="guide-step"><i>3</i><b>分析并导出</b><span>看选题、核证据</span></div>
        </div>
        <button class="btn primary" data-action="focus-new-session">开始新建会话 →</button>
      </div>
    </div>

    <div class="panel">
      <div class="panel-head">
        <div><h2>新建分析会话</h2><p>单次会话 3–60 篇；退出/超时后当前会话清空；对话记忆保留，可在「对话历史」只读回看。</p></div>
        <span class="badge session-only">PDF/全文不保存</span>
      </div>
      <div class="grid-2">
        <label class="field">会话名称
          <input id="s-name" maxlength="80" placeholder="例如：医学影像分割开题调研" value="${esc(state.session.name)}">
        </label>
        <label class="field">研究主题 / 关键词
          <input id="s-topic" placeholder="例如：跨中心泛化、小样本检测" value="${esc(state.session.topic)}">
        </label>
      </div>
      <label class="field">输出语言
        <select id="s-language">
          <option value="zh" ${state.session.language === 'zh' ? 'selected' : ''}>简体中文</option>
          <option value="en" ${state.session.language === 'en' ? 'selected' : ''}>English</option>
        </select>
      </label>
      <p class="hint">名称与主题必填；输出语言决定分析结果与翻译目标语言。</p>
      <p class="error-text hidden" id="s-error">请填写会话名称与研究主题。</p>
      <div class="action-bar">
        <div class="left">第 1 / 6 步</div>
        <div class="btn-row"><button class="btn primary" data-action="create-session">创建会话</button></div>
      </div>
    </div>`;
}

function createSession() {
  const name = $('#s-name').value.trim();
  const topic = $('#s-topic').value.trim();
  const language = $('#s-language').value;
  if (!name || !topic) { $('#s-error').classList.remove('hidden'); return; }
  state.session = { name, topic, language };
  state.conversationId = 'conv-' + Date.now();
  state.conversationCreatedAt = new Date().toISOString();
  state.messages = [];
  state.maxStep = Math.max(state.maxStep, 2);
  state.step = 2;
  persistConversation();
  render();
  toast('会话已创建；对话记忆会记录文献清单与分析结果。');
}

/* ---------------- 第 2 步：导入 ---------------- */
function renderStep2() {
  const count = state.papers.length;
  const gateOk = count >= LIMITS.minPapers && count <= LIMITS.maxPapers;
  $('#step-content').innerHTML = `
    <div class="panel">
      <div class="panel-head">
        <div><h2>导入文献</h2><p>支持本地 PDF、粘贴文本、在线检索。原型选择文件只显示清单，不解析正文；请勿上传涉密/未公开材料，正式版分析会调用 DeepSeek 与云 OCR，AI 对话会把相关上下文发送至 DeepSeek。</p></div>
        <span class="pill ${gateOk ? 'ok' : 'warn'}">${count} / 60 篇</span>
      </div>
      <div class="tabs">
        <button class="tab active" data-action="import-tab" data-tab="file">本地文件</button>
        <button class="tab" data-action="import-tab" data-tab="paste">粘贴文本</button>
        <button class="tab" data-action="import-tab" data-tab="search">在线检索</button>
      </div>
      <div id="import-pane"></div>
      <div class="action-bar">
        <div class="left">第 2 / 6 步 · ${gateOk ? '已满足 3–60 篇' : '至少 3 篇、最多 60 篇'}</div>
        <div class="btn-row">
          <button class="btn" data-action="goto-step" data-step="1">上一步</button>
          <button class="btn primary" data-action="start-parse" ${gateOk ? '' : 'disabled title="需要 3–60 篇"'}>开始解析</button>
        </div>
      </div>
    </div>
    <div class="panel">
      <div class="panel-head"><div><h2>文献清单</h2><p>原型只显示文件名与大小；正式版会解析正文与页码。</p></div>
        <div class="btn-row"><button class="btn small" data-action="add-samples">+ 添加示例文献（5 篇）</button></div>
      </div>
      <div class="list" id="paper-list">${renderPaperRows()}</div>
    </div>`;
  renderImportPane('file');
}

function renderImportPane(tab) {
  $$('.tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
  const pane = $('#import-pane');
  if (tab === 'file') {
    pane.innerHTML = `
      <div class="empty" style="margin-bottom:12px">
        <p style="margin:0 0 10px">选择自备 PDF / 文本文件（可多选）。<strong>原型仅显示清单，不解析正文。</strong></p>
        <input type="file" id="file-input" multiple accept=".pdf,.txt,.md" class="hidden">
        <button class="btn primary" data-action="pick-files">选择文件</button>
        <button class="btn" data-action="add-samples">添加示例文献</button>
      </div>`;
  } else if (tab === 'paste') {
    pane.innerHTML = `
      <label class="field">标题（可选）<input id="paste-title" placeholder="例如：一篇未发表的手稿"></label>
      <label class="field">正文<textarea id="paste-text" placeholder="粘贴标题、摘要或全文；原型只显示条目，不解析正文。"></textarea></label>
      <button class="btn" data-action="add-paste">加入清单</button>`;
  } else {
    pane.innerHTML = `
      <div class="grid-2">
        <label class="field">检索词 / DOI / 标题<input id="search-q" value="${esc(state.searchQuery)}" placeholder="例如：cross-center medical image segmentation"></label>
        <div class="field">数据源
          <div class="btn-row" style="margin-top:8px">
            <span class="pill neutral">OpenAlex</span><span class="pill neutral">Crossref</span><span class="pill neutral">Semantic Scholar</span><span class="pill neutral">arXiv</span><span class="pill neutral">PubMed</span>
          </div>
        </div>
      </div>
      <p class="hint">原型返回模拟结果；正式版只下载开放获取（OA）PDF，不抓取 CNKI / Google Scholar。</p>
      <button class="btn" data-action="mock-search">检索（模拟）</button>
      <div id="search-results" style="margin-top:12px">${renderSearchResults()}</div>`;
  }
}

function renderPaperRows() {
  if (!state.papers.length) return `<div class="empty">还没有文献。选择文件、粘贴文本或在线检索导入。</div>`;
  return state.papers.map((p, i) => `
    <div class="row">
      <div class="grow">
        <div class="name">${esc(p.title || p.name)}</div>
        <div class="meta">${esc(p.sourceLabel)} · ${p.sizeLabel || '—'} · ${p.metadataOnly ? '仅元数据（无全文）' : '全文'} ${p.ocr ? '· 扫描件（OCR）' : ''}</div>
      </div>
      ${statusPill(p.status)}
      <div class="actions">
        <button class="btn small" data-action="remove-paper" data-id="${p.id}">移除</button>
      </div>
    </div>`).join('');
}

function renderSearchResults() {
  if (!state.searchResults.length) return `<div class="empty">输入检索词后点击「检索（模拟）」，结果会显示标题、作者、年份、来源与 OA 链接。</div>`;
  return state.searchResults.map((r, i) => `
    <div class="row">
      <input type="checkbox" data-search-pick="${i}" ${r.picked ? 'checked' : ''}>
      <div class="grow">
        <div class="name">${esc(r.title)}</div>
        <div class="meta">${esc(r.authors)} · ${r.year} · ${esc(r.journal)} · ${r.oa ? '<span class="pill ok">OA 可下载</span>' : '<span class="pill warn">无 OA，仅链接</span>'}</div>
      </div>
      <button class="btn small" data-action="mock-link">查看来源</button>
    </div>`).join('') + `
    <div class="btn-row" style="margin-top:10px"><button class="btn primary small" data-action="import-search">导入勾选结果</button></div>`;
}

function addPaper(paper) {
  if (state.papers.length >= LIMITS.maxPapers) { toast('公网演示单会话最多 60 篇。', 'warn'); return; }
  state.papers.push(paper);
  persistConversation();
}
function makePaper(name, source, opts = {}) {
  const size = opts.size || Math.round(1.2 * 1024 * 1024 + Math.random() * 4 * 1024 * 1024);
  return {
    id: uid('paper'),
    name,
    title: opts.title || name.replace(/\.(pdf|txt|md)$/i, ''),
    source,
    sourceLabel: opts.sourceLabel || { file: '本地文件', paste: '粘贴文本', search: '在线检索', sample: '示例文献' }[source] || source,
    sizeLabel: `${(size / 1024 / 1024).toFixed(1)} MB`,
    status: 'pending',
    ocr: !!opts.ocr,
    metadataOnly: !!opts.metadataOnly,
    failOnce: !!opts.failOnce,
    pages: opts.pages || 12,
  };
}
function addSamples(n = 5) {
  const start = state.papers.length;
  for (let i = 0; i < n; i++) {
    const idx = start + i;
    const title = `${SAMPLE_TITLES[idx % SAMPLE_TITLES.length]}（示例 ${idx + 1}）`;
    addPaper(makePaper(title + '.pdf', 'sample', {
      title,
      ocr: idx % 11 === 0,
      metadataOnly: idx % 17 === 0,
      failOnce: idx === 2,
      pages: 8 + (idx % 12),
      sourceLabel: '示例文献',
    }));
  }
  render();
}

function pickFiles() { $('#file-input')?.click(); }

document.addEventListener('change', (e) => {
  if (e.target.id === 'file-input') {
    const files = Array.from(e.target.files || []);
    if (!files.length) return;
    files.forEach((f) => {
      if (state.papers.length >= LIMITS.maxPapers) return;
      const ext = (f.name.split('.').pop() || '').toLowerCase();
      if (!['pdf', 'txt', 'md'].includes(ext)) {
        toast(`原型不支持 .${ext}；正式版会提示转换为 PDF 或粘贴文本。`, 'warn');
        return;
      }
      addPaper(makePaper(f.name, 'file', { size: f.size, title: f.name.replace(/\.(pdf|txt|md)$/i, '') }));
    });
    render();
    toast(`已加入 ${files.length} 个文件；原型只显示清单，不解析正文。`);
  }
  if (e.target.id === 'csv-input') {
    state.partitionImported = true;
    state.partitions = PARTITION_SEED.slice();
    render();
    toast('已导入分区 CSV（原型使用模拟数据）。');
  }
});

/* ---------------- 第 3 步：解析 ---------------- */
function renderStep3() {
  const ok = successCount();
  const gate = analyzableCount() >= LIMITS.minPapers;
  if (gate) state.maxStep = Math.max(state.maxStep, 4);
  $('#step-content').innerHTML = `
    <div class="panel">
      <div class="panel-head">
        <div><h2>解析文献</h2><p>原型用模拟进度展示逐篇状态；扫描件标记 OCR；失败可重试或手动补录。</p></div>
        <span class="pill ${ok >= 3 ? 'ok' : 'warn'}">可分析 ${analyzableCount()} 篇</span>
      </div>
      <div class="list">${renderParseRows()}</div>
      <div class="action-bar">
        <div class="left">${state.parse.running ? '解析中…' : (gate ? '已达到进入分析条件' : '至少 3 篇解析成功')}</div>
        <div class="btn-row">
          <button class="btn" data-action="goto-step" data-step="2">上一步</button>
          <button class="btn primary" data-action="start-parse" ${state.parse.running ? 'disabled' : ''}>${state.parse.started ? '重新解析失败项' : '开始解析'}</button>
          <button class="btn primary" data-action="goto-step" data-step="4" ${gate ? '' : 'disabled title="至少 3 篇可分析"'}>进入分析</button>
        </div>
      </div>
    </div>`;
}

function renderParseRows() {
  if (!state.papers.length) return `<div class="empty">没有文献。</div>`;
  return state.papers.map((p) => `
    <div class="row">
      <div class="grow">
        <div class="name">${esc(p.title)}</div>
        <div class="meta">${p.ocr ? '扫描件 → OCR' : '文本层 PDF / 文本'} · ${p.pages} 页 ${p.metadataOnly ? '· 仅元数据，不计入可分析' : ''}</div>
      </div>
      ${statusPill(p.status)}
      <div class="actions">
        ${p.status === 'failed' ? `<button class="btn small" data-action="retry-paper" data-id="${p.id}">重试</button><button class="btn small" data-action="manual-paste" data-id="${p.id}">手动补录</button>` : ''}
      </div>
    </div>`).join('');
}

function startParse() {
  if (state.parse.running) return;
  if (!state.papers.length) { toast('请先导入文献。', 'warn'); return; }
  if (state.papers.length > LIMITS.maxPapers) { toast('单会话最多 60 篇。', 'warn'); return; }
  if (state.step === 2) {
    state.step = 3;
    state.maxStep = Math.max(state.maxStep, 3);
  }
  state.parse.running = true;
  state.parse.started = true;
  state.papers.forEach((p) => { if (p.status !== 'success' && p.status !== 'ocr' && p.status !== 'failed') p.status = 'parsing'; });
  render();
  const total = state.papers.length;
  let i = 0;
  const tick = setInterval(() => {
    const p = state.papers[i];
    if (p) {
      if (p.metadataOnly) p.status = 'metadata';
      else if (p.failOnce && !p.retried) { p.status = 'failed'; p.retried = true; }
      else p.status = p.ocr ? 'ocr' : 'success';
    }
    i++;
    if (state.step === 3) { renderStep3(); renderStatusbar(); }
    if (i >= total) {
      clearInterval(tick);
      state.parse.running = false;
      if (state.step === 3) { renderStep3(); renderStatusbar(); }
      persistConversation();
      const ok = analyzableCount();
      toast(ok >= 3 ? `解析完成：可分析 ${ok} 篇。` : `解析完成：可分析 ${ok} 篇，至少需要 3 篇。`, ok >= 3 ? '' : 'warn');
    }
  }, Math.max(60, Math.min(260, 2400 / Math.max(1, total))));
}

function retryPaper(id) {
  const p = state.papers.find((x) => x.id === id);
  if (!p) return;
  p.failOnce = false;
  p.status = p.ocr ? 'ocr' : 'success';
  if (p.metadataOnly) p.status = 'metadata';
  renderStep3();
  toast('已重试该篇（原型模拟）。');
}

function manualPaste(id) {
  const p = state.papers.find((x) => x.id === id);
  if (!p) return;
  showModal('手动补录', `
    <p class="muted">为《${esc(p.title)}》粘贴正文（原型仅模拟保存，不解析）。</p>
    <label class="field">正文<textarea id="manual-text" placeholder="粘贴该文献的正文或摘要…"></textarea></label>`,
    `<button class="btn" data-action="close-modal">取消</button><button class="btn primary" id="manual-save">保存并标记成功</button>`);
  $('#manual-save').onclick = () => {
    p.status = 'success'; p.metadataOnly = false;
    closeModal(); renderStep3(); toast('已补录并标记成功（原型模拟）。');
  };
}

/* ---------------- 第 4 步：分析 ---------------- */
function renderStep4() {
  const a = state.analysis;
  const total = analyzableCount();
  const stageNames = ['逐篇深读', '跨篇归并', '选题生成', '翻译标题/摘要/结论'];
  const stages = stageNames.map((name, i) => {
    const done = a.stage > i || a.done;
    const active = a.running && a.stage === i;
    let val = '—';
    if (i === 0) val = `${Math.min(a.readDone, total)} / ${total}`;
    if (i === 1) val = a.stage > 1 || a.done ? '完成' : (active ? '进行中' : '—');
    if (i === 2) val = a.stage > 2 || a.done ? '完成' : (active ? '进行中' : '—');
    if (i === 3) val = a.stage > 3 || a.done ? '完成' : (active ? '进行中' : '—');
    const width = i === 0
      ? Math.round((a.done ? 1 : Math.min(1, a.readDone / Math.max(1, total))) * 100)
      : (done ? 100 : (active ? 48 : 0));
    return `<div class="stage ${done ? 'done' : ''} ${active ? 'active' : ''}">
      <span class="dotmark">${done ? '✓' : (active ? '…' : i + 1)}</span>
      <span class="stage-name">${name}</span>
      <span class="grow"><i style="width:${width}%"></i></span>
      <span class="val">${val}</span>
    </div>`;
  }).join('');
  const pct = a.done ? 100 : (a.running ? Math.round(((a.stage + (a.stage === 0 ? (a.readDone / Math.max(1, total)) : 1)) / 4) * 100) : 0);
  const outputBars = a.done
    ? barList([
        { label: '缺口', value: Math.min(100, state.gaps.length * 20), display: state.gaps.length, cls: 'violet' },
        { label: '选题', value: Math.min(100, state.topics.length * 25), display: state.topics.length, cls: 'green' },
        { label: '证据', value: Math.min(100, state.evidence.length * 12.5), display: state.evidence.length },
      ])
    : '<div class="empty">分析完成后展示缺口 / 选题 / 证据的产出分布</div>';
  $('#step-content').innerHTML = `
    <div class="panel">
      <div class="panel-head">
        <div><h2>分析</h2><p>原型模拟分析流程；正式版在 Hugging Face Space 后台执行，60 篇目标 60 分钟内。</p></div>
        <span class="pill ${a.done ? 'ok' : (a.running ? 'warn' : 'neutral')}">${a.done ? '已完成' : (a.running ? '进行中' : '未开始')}</span>
      </div>
      <div class="analysis-hero">
        ${scoreRing(pct, '总进度', true)}
        <div class="grid-4" style="flex:1; min-width:280px">
          <div class="stat"><div class="k">可分析文献</div><div class="v">${total} <small>篇</small></div></div>
          <div class="stat"><div class="k">输出语言</div><div class="v" style="font-size:18px">${state.session.language === 'zh' ? '简体中文' : 'English'}</div></div>
          <div class="stat"><div class="k">同时分析篇数</div><div class="v">2 <small>路</small></div></div>
          <div class="stat"><div class="k">累计 token</div><div class="v">${a.tokens} <small>tokens</small></div></div>
        </div>
      </div>
      <div class="viz-grid">
        <div class="chart-card"><h3>分析阶段</h3><div class="stage-list">${stages}</div></div>
        <div class="chart-card"><h3>产出预览</h3>${outputBars}
          <p class="hint" style="margin-top:10px">限额：单会话 ≤60 篇；每日 ≤3 次完整分析；当前已发起 ${a.analysesToday} 次。</p>
        </div>
      </div>
      <div class="action-bar">
        <div class="left">第 4 / 6 步 · ${a.running ? `当前：${stageNames[a.stage] || '准备中'}` : (a.done ? '分析完成' : '点击开始分析')}</div>
        <div class="btn-row">
          <button class="btn" data-action="goto-step" data-step="3">上一步</button>
          <button class="btn primary" data-action="start-analysis" ${a.running || a.done ? 'disabled' : ''}>开始分析</button>
          <button class="btn primary" data-action="goto-step" data-step="5" ${a.done ? '' : 'disabled title="分析完成后可查看结果"'}>查看结果</button>
        </div>
      </div>
    </div>`;
}

function startAnalysis() {
  const a = state.analysis;
  if (a.running || a.done) return;
  if (analyzableCount() < 3) { toast('可分析文献少于 3 篇，请返回解析。', 'warn'); return; }
  if (a.analysesToday >= LIMITS.dailyAnalyses) {
    showModal('演示额度已用完', `<p>本演示账号每日最多 3 次完整分析。当前已发起 ${a.analysesToday} 次。</p><p class="muted">正式版会返回同样提示，不静默失败。可导出已有结果或稍后再试。</p>`, `<button class="btn primary" data-action="close-modal">知道了</button>`);
    return;
  }
  state.maxStep = Math.max(state.maxStep, 5);
  a.running = true; a.done = false; a.stage = 0; a.readDone = 0; a.tokens = 0;
  renderStep4();
  const total = analyzableCount();
  const interval = setInterval(() => {
    if (a.stage === 0) {
      a.readDone = Math.min(total, a.readDone + Math.max(1, Math.ceil(total / 8)));
      a.tokens += 120;
      if (a.readDone >= total) { a.stage = 1; }
    } else if (a.stage === 1) {
      a.stage = 2; a.tokens += 180;
    } else if (a.stage === 2) {
      a.stage = 3; a.tokens += 220;
    } else if (a.stage === 3) {
      a.tokens += 160;
      a.stage = 4; a.running = false; a.done = true;
      a.analysesToday += 1;
      buildResults();
      clearInterval(interval);
      if (state.step === 4) { renderStep4(); renderStatusbar(); }
      toast('分析完成（原型模拟）。可查看结果。');
      return;
    }
    if (state.step === 4) { renderStep4(); renderStatusbar(); }
  }, 420);
}

function buildResults() {
  const papers = state.papers.filter((p) => p.status === 'success' || p.status === 'ocr');
  const title = (idx) => papers[idx % Math.max(1, papers.length)]?.title || `示例文献 ${idx + 1}`;
  state.evidence = EVIDENCE_SEED.map((e) => ({
    ...e,
    paperId: papers[e.paperIdx % Math.max(1, papers.length)]?.id || null,
    paperTitle: title(e.paperIdx),
    paperIdx: e.paperIdx % Math.max(1, papers.length),
    translation: state.session.language === 'zh'
      ? `【模拟译文】${e.quote}`
      : e.quote,
  }));
  state.gaps = GAP_SEED.map((g) => ({ ...g, refs: g.refs.slice() }));
  const topicMetrics = [
    { evidence: 92, feasibility: 84, novelty: 78, effort: 72, overall: 88, reason: 'G1 有两条直接对立的结论证据，冲突点清晰；复现与跨中心校准的数据门槛较低，最容易在开题周期内做出可检验结果。' },
    { evidence: 84, feasibility: 76, novelty: 72, effort: 58, overall: 76, reason: 'G2 指向样本量与数据来源的共性缺口；构建外部验证基准的工作量偏大，但产出可复用，适合作为方法学贡献。' },
    { evidence: 78, feasibility: 70, novelty: 82, effort: 74, overall: 74, reason: 'G3 是作者亲自写下的未来工作，选题依据最直接；低资源语言证据对齐的新意较高，但需要额外语料。' },
    { evidence: 74, feasibility: 68, novelty: 86, effort: 62, overall: 72, reason: 'G4 把两个单篇空白组合成联合问题，创新性最高；风险是跨领域数据与评价指标需要重新设计。' },
  ];
  state.topics = TOPIC_SEED.map((t, i) => ({ ...t, metrics: topicMetrics[i], reason: topicMetrics[i].reason }));
  state.plagiarism = PLAGIARISM_SEED.map((p) => ({ ...p, aTitle: title(p.a), bTitle: title(p.b) }));
  state.messages.push({
    role: 'ai',
    content: `分析完成：${state.papers.length} 篇文献，${state.gaps.length} 个缺口，${state.topics.length} 个选题。${welcomeText()}`,
    created_at: new Date().toISOString(),
    session: state.session.name || '未命名会话',
  });
  persistConversation();
}

/* ---------------- 第 5 步：结果 ---------------- */
function renderStep5() {
  if (!state.analysis.done) { state.step = 4; render(); toast('请先完成分析。', 'warn'); return; }
  state.maxStep = Math.max(state.maxStep, 6);
  const tabs = [
    ['overview', '概览'], ['topics', '选题'], ['gaps', '缺口'], ['evidence', '证据'],
    ['plagiarism', '查重'], ['partition', '分区'], ['citations', '引用'],
  ];
  $('#step-content').innerHTML = `
    <div class="result-layout">
      <aside class="result-side">
        <div class="panel">
          <div class="panel-head" style="margin-bottom:10px"><div><h2 style="font-size:15px">审阅导航</h2><p class="small">当前会话结果</p></div></div>
          <div class="list">
            ${tabs.map(([k, label]) => `<button class="side-item ${state.resultTab === k ? 'active' : ''}" data-action="result-tab" data-tab="${k}">
              <span class="t">${label}</span><span class="m">${resultCount(k)}</span></button>`).join('')}
          </div>
          <div style="margin-top:12px" class="btn-row">
            <button class="btn small" data-action="open-chat">AI 对话</button>
          </div>
        </div>
        <div class="panel" style="margin-top:12px">
          <p class="small muted" style="margin:0">证据点击会打开右侧阅读器；原型用模拟原文与高亮展示定位效果。</p>
        </div>
      </aside>
      <div id="result-main"></div>
    </div>
    <div class="action-bar" style="border-top:0;padding-top:6px">
      <div class="left">第 5 / 6 步 · 当前结果可导出；对话记忆（消息+文献清单+结果）可在「对话历史」回看。</div>
      <div class="btn-row">
        <button class="btn" data-action="goto-step" data-step="4">上一步</button>
        <button class="btn primary" data-action="goto-step" data-step="6">确认结果，进入导出</button>
      </div>
    </div>`;
  renderResultMain();
  renderStatusbar();
}

function resultCount(k) {
  return {
    overview: `${state.gaps.length} 缺口 / ${state.topics.length} 选题`,
    topics: `${state.topics.length} 个`,
    gaps: `${state.gaps.length} 个`,
    evidence: `${state.evidence.length} 条`,
    plagiarism: `${state.plagiarism.length} 对`,
    partition: state.partitionImported ? `${state.partitions.length} 条` : '未配置',
    citations: `${state.papers.length} 条`,
  }[k] || '';
}

function renderResultMain() {
  const tab = state.resultTab;
  const main = $('#result-main');
  if (tab === 'overview') main.innerHTML = renderOverview();
  if (tab === 'topics') main.innerHTML = renderTopics();
  if (tab === 'gaps') main.innerHTML = renderGaps();
  if (tab === 'evidence') main.innerHTML = renderEvidenceTable();
  if (tab === 'plagiarism') main.innerHTML = renderPlagiarism();
  if (tab === 'partition') main.innerHTML = renderPartition();
  if (tab === 'citations') main.innerHTML = renderCitations();
}

/* ---------------- 数据可视化 ---------------- */
function donutChart(segments, centerLabel) {
  const total = segments.reduce((sum, s) => sum + s.value, 0) || 1;
  let acc = 0;
  const stops = segments.map((s) => {
    const start = (acc / total) * 360;
    acc += s.value;
    const end = (acc / total) * 360;
    return `${s.color} ${start}deg ${end}deg`;
  }).join(', ');
  return `<div class="donut" style="background: conic-gradient(${stops})"><div class="donut-hole"><b>${total}</b><span>${esc(centerLabel)}</span></div></div>`;
}

function legendRows(segments) {
  const total = segments.reduce((sum, s) => sum + s.value, 0) || 1;
  return segments.map((s) => `<div class="legend-row"><i style="background:${s.color}"></i>${esc(s.label)}<b>${s.value} · ${Math.round(s.value / total * 100)}%</b></div>`).join('');
}

function barList(items) {
  return `<div class="bar-list">${items.map((it) => `
    <div class="bar-row"><span>${esc(it.label)}</span>
      <div class="bar-track"><div class="bar-fill ${it.cls || ''}" style="width:${Math.max(0, Math.min(100, it.value))}%"></div></div>
      <b style="color:var(--ink);font-size:11px;text-align:right">${it.display !== undefined ? it.display : it.value}</b>
    </div>`).join('')}</div>`;
}

function scoreRing(value, label, large = false) {
  const deg = Math.max(0, Math.min(100, value)) * 3.6;
  return `<div class="score-ring ${large ? 'large' : ''}" style="background: conic-gradient(from -90deg, #22d3ee 0deg, #a78bfa ${deg}deg, rgba(255,255,255,.08) ${deg}deg)">
    <div class="inner"><b>${value}</b><span>${esc(label)}</span></div>
  </div>`;
}

function radarChart(metrics, id) {
  const labels = ['证据强度', '可行性', '创新性', '工作量可控'];
  const values = [metrics.evidence, metrics.feasibility, metrics.novelty, metrics.effort];
  const cx = 100, cy = 104, r = 68;
  const point = (i, ratio) => {
    const angle = (-90 + i * 90) * Math.PI / 180;
    return [cx + Math.cos(angle) * r * ratio, cy + Math.sin(angle) * r * ratio];
  };
  const rings = [0.25, 0.5, 0.75, 1].map((ratio) => {
    const pts = labels.map((_, i) => point(i, ratio).map((n) => n.toFixed(1)).join(',')).join(' ');
    return `<polygon points="${pts}" fill="none" stroke="rgba(255,255,255,.12)" stroke-width="1"/>`;
  }).join('');
  const axes = labels.map((_, i) => {
    const [x, y] = point(i, 1);
    return `<line x1="${cx}" y1="${cy}" x2="${x.toFixed(1)}" y2="${y.toFixed(1)}" stroke="rgba(255,255,255,.1)"/>`;
  }).join('');
  const poly = labels.map((_, i) => point(i, values[i] / 100).map((n) => n.toFixed(1)).join(',')).join(' ');
  const dots = labels.map((_, i) => {
    const [x, y] = point(i, values[i] / 100);
    return `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="3.2" fill="#22d3ee" stroke="#06101f" stroke-width="1.5"/>`;
  }).join('');
  const texts = labels.map((label, i) => {
    const [x, y] = point(i, 1.26);
    return `<text x="${x.toFixed(1)}" y="${y.toFixed(1)}" fill="#93a4bd" font-size="10" text-anchor="middle" dominant-baseline="middle">${label}</text>`;
  }).join('');
  return `<svg viewBox="0 0 200 210" width="100%" height="210" role="img" aria-label="选题四维评分">
    <defs><linearGradient id="radar-${esc(id)}" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#22d3ee" stop-opacity=".55"/><stop offset="100%" stop-color="#f472b6" stop-opacity=".35"/>
    </linearGradient></defs>
    ${rings}${axes}
    <polygon points="${poly}" fill="url(#radar-${esc(id)})" stroke="#a5f3fc" stroke-width="1.6"/>
    ${dots}${texts}
  </svg>`;
}

function renderOverview() {
  const counts = [0, 1, 2, 3].map((t) => state.gaps.filter((g) => g.type === t).length);
  const colors = ['#fb7185', '#fbbf24', '#60a5fa', '#34d399'];
  const segments = TYPE_NAMES.map((name, t) => ({ label: name, value: counts[t], color: colors[t] }));
  const located = state.evidence.filter((e) => e.status === 'located').length;
  const manual = state.evidence.filter((e) => e.status === 'manual_review').length;
  const ranked = state.topics.slice().sort((a, b) => (b.metrics?.overall || 0) - (a.metrics?.overall || 0));
  const top = ranked[0];
  return `
    <div class="panel">
      <div class="panel-head"><div><h2>结果总览</h2><p>先看数据洞察，再逐条核对缺口与证据；选题评分用于比较，不替代你的判断。</p></div><span class="pill ok">分析完成</span></div>
      <div class="grid-4">
        <div class="stat"><div class="k">文献</div><div class="v">${state.papers.length} <small>篇</small></div></div>
        <div class="stat"><div class="k">缺口</div><div class="v">${state.gaps.length} <small>个</small></div></div>
        <div class="stat"><div class="k">选题</div><div class="v">${state.topics.length} <small>个</small></div></div>
        <div class="stat"><div class="k">证据</div><div class="v">${state.evidence.length} <small>条</small></div></div>
      </div>
      <div class="viz-grid">
        <div class="chart-card">
          <h3>四类缺口分布</h3>
          <div class="chart-flex">${donutChart(segments, '缺口')}<div class="legend">${legendRows(segments)}</div></div>
        </div>
        <div class="chart-card">
          <h3>证据定位状态</h3>
          ${barList([
            { label: '已定位', value: state.evidence.length ? Math.round(located / state.evidence.length * 100) : 0, display: `${located} 条`, cls: 'green' },
            { label: '需人工核对', value: state.evidence.length ? Math.round(manual / state.evidence.length * 100) : 0, display: `${manual} 条`, cls: 'violet' },
          ])}
          <p class="hint">验收抽检仍要求 100% 命中；需人工核对仅作异常兜底。</p>
        </div>
      </div>
      <div class="viz-grid">
        <div class="chart-card">
          <h3>选题综合评分</h3>
          ${barList(ranked.map((t) => ({ label: t.id + ' · ' + t.title.slice(0, 8), value: t.metrics?.overall || 0, display: `${t.metrics?.overall || 0} 分` })))}
        </div>
        <div class="chart-card">
          <h3>为什么优先这个选题</h3>
          ${top ? `<div style="display:flex;gap:16px;align-items:center;flex-wrap:wrap">
            ${scoreRing(top.metrics.overall, '推荐指数', true)}
            <div style="flex:1;min-width:200px"><b>${esc(top.title)}</b><p class="small" style="margin:6px 0 0;color:#c7d5e8">${esc(top.reason || '')}</p>
            <div class="small muted" style="margin-top:6px">依据：${top.refs.map(esc).join('、')}</div></div>
          </div>` : '<div class="empty">暂无选题</div>'}
        </div>
      </div>
      <div style="margin-top:18px">
        <h3 style="font-size:15px;margin:0 0 10px">优选课题</h3>
        <div class="cards">${ranked.slice(0, 3).map((t) => topicCard(t)).join('')}</div>
      </div>
    </div>`;
}

function topicCard(t) {
  const m = t.metrics || { evidence: 0, feasibility: 0, novelty: 0, effort: 0, overall: 0 };
  return `<div class="card">
    <div class="topic-top">
      <div class="grow">
        <span class="pill blue">${m.overall} 分 · 推荐指数</span>
        <h3 style="margin-top:6px">${esc(t.title)}</h3>
        <div class="desc">${esc(t.q)}</div>
      </div>
      ${scoreRing(m.overall, '综合', false)}
    </div>
    <div class="topic-reason">💡 ${esc(t.reason || '依据缺口与证据综合评分。')}</div>
    <div class="metric-mini">
      <div><b>${m.evidence}</b><span>证据强度</span></div>
      <div><b>${m.feasibility}</b><span>可行性</span></div>
      <div><b>${m.novelty}</b><span>创新性</span></div>
      <div><b>${m.effort}</b><span>工作量可控</span></div>
    </div>
    <div class="small muted">可行性：${t.feas.map(esc).join(' · ')}</div>
    <div class="foot">
      <button class="btn small" data-action="open-topic" data-id="${t.id}">查看依据</button>
      <span class="pill neutral">${t.refs.length} 条依据</span>
    </div>
  </div>`;
}

function renderTopics() {
  const ranked = state.topics.slice().sort((a, b) => (b.metrics?.overall || 0) - (a.metrics?.overall || 0));
  return `<div class="panel">
    <div class="panel-head"><div><h2>选题与研究设计</h2><p>每个选题引用已有缺口/证据；评分用于比较，点击「查看依据」核对原文。</p></div><span class="pill ok">${state.topics.length} 个</span></div>
    <div class="viz-grid">
      <div class="chart-card"><h3>选题综合评分对比</h3>
        ${barList(ranked.map((t) => ({ label: t.id + ' · ' + t.title.slice(0, 8), value: t.metrics?.overall || 0, display: `${t.metrics?.overall || 0} 分` })))}
      </div>
      <div class="chart-card"><h3>评分口径</h3>
        <p class="small muted" style="margin:0">证据强度：支撑该选题的缺口/证据数量与一致性；可行性：数据可得性与方法成熟度；创新性：与现有工作的差异度；工作量可控：在开题/论文周期内可完成。</p>
        ${ranked[0] ? `<div style="display:flex;gap:14px;align-items:center;margin-top:12px">${scoreRing(ranked[0].metrics.overall, '最高分', false)}<div class="small"><b>${esc(ranked[0].title)}</b><div class="muted">${esc(ranked[0].reason || '')}</div></div></div>` : ''}
      </div>
    </div>
    <div class="cards" style="margin-top:14px">${ranked.map(topicCard).join('')}</div>
  </div>`;
}

function renderGaps() {
  const filtered = state.gaps.filter((g) => state.gapFilter === 'all' || g.type === Number(state.gapFilter));
  return `<div class="panel">
    <div class="panel-head"><div><h2>缺口卡</h2><p>四类缺口：结论冲突、方法与数据缺口、作者自述未来工作、跨文献空白。0 类显示「本次未发现」，不补造。</p></div></div>
    <div class="tabs">
      <button class="tab ${state.gapFilter === 'all' ? 'active' : ''}" data-action="gap-filter" data-type="all">全部 ${state.gaps.length}</button>
      ${TYPE_NAMES.map((n, t) => `<button class="tab ${state.gapFilter === String(t) ? 'active' : ''}" data-action="gap-filter" data-type="${t}">${n} ${state.gaps.filter((g) => g.type === t).length}</button>`).join('')}
    </div>
    ${filtered.length ? filtered.map(gapCard).join('') : `<div class="empty">本次未发现该类缺口（原型用真实计数演示，不补造）。</div>`}
  </div>`;
}

function gapCard(g) {
  const refs = g.refs.map((id) => state.evidence.find((e) => e.id === id)).filter(Boolean);
  return `<div class="gap-card">
    <div class="top">${typeBadge(g.type)}<h3>${esc(g.desc)}</h3></div>
    <p class="small muted">涉及文献：${g.papers.map((i) => esc(state.papers[i]?.title || `示例文献 ${i + 1}`)).join('；')}</p>
    <div>${refs.map((e) => `<button class="evidence-chip" data-action="open-evidence" data-id="${e.id}"><span class="q">“${esc(e.quote)}”</span><span>${esc(e.id)} · 第 ${e.page} 页</span></button>`).join('')}</div>
    <div class="foot" style="margin-top:10px;display:flex;gap:8px">
      ${g.type === 0 ? `<button class="btn small" data-action="open-conflict" data-id="${g.id}">结论冲突双栏</button>` : ''}
      <button class="btn small" data-action="open-topic-by-gap" data-id="${g.id}">查看相关选题</button>
    </div>
  </div>`;
}

function renderEvidenceTable() {
  const filtered = state.evidence.filter((e) => state.evidenceFilter === 'all' || e.status === state.evidenceFilter);
  return `<div class="panel">
    <div class="panel-head"><div><h2>证据核对</h2><p>点击任意证据打开原文阅读器并高亮原句；验收抽检要求 100% 命中。</p></div></div>
    <div class="tabs">
      <button class="tab ${state.evidenceFilter === 'all' ? 'active' : ''}" data-action="evidence-filter" data-status="all">全部 ${state.evidence.length}</button>
      <button class="tab ${state.evidenceFilter === 'located' ? 'active' : ''}" data-action="evidence-filter" data-status="located">已定位 ${state.evidence.filter((e) => e.status === 'located').length}</button>
      <button class="tab ${state.evidenceFilter === 'manual_review' ? 'active' : ''}" data-action="evidence-filter" data-status="manual_review">需人工核对 ${state.evidence.filter((e) => e.status === 'manual_review').length}</button>
    </div>
    <table class="data">
      <thead><tr><th>ID</th><th>文献</th><th>页码/段落</th><th>原句</th><th>状态</th><th></th></tr></thead>
      <tbody>${filtered.map((e) => `<tr>
        <td class="mono">${e.id}</td><td>${esc(e.paperTitle)}</td><td>第 ${e.page} 页 / 段 ${e.para}</td>
        <td>${esc(e.quote)}</td><td>${e.status === 'located' ? '<span class="pill ok">已定位</span>' : '<span class="pill warn">需人工核对</span>'}</td>
        <td><button class="btn small" data-action="open-evidence" data-id="${e.id}">查看原文</button></td>
      </tr>`).join('')}</tbody>
    </table>
  </div>`;
}

function renderPlagiarism() {
  return `<div class="panel">
    <div class="panel-head"><div><h2>批内查重</h2><p>仅本批文献内部相似度（字符 3-gram + 余弦），不代表全网重复率。</p></div></div>
    <table class="data"><thead><tr><th>文献 A</th><th>文献 B</th><th>相似度</th><th>相似片段</th></tr></thead>
    <tbody>${state.plagiarism.map((p) => `<tr><td>${esc(p.aTitle)}</td><td>${esc(p.bTitle)}</td><td><span class="pill ${p.score >= 80 ? 'err' : p.score >= 60 ? 'warn' : 'neutral'}">${p.score}%</span></td><td class="muted">${esc(p.frag)}</td></tr>`).join('')}</tbody></table>
    <p class="hint">≥80% 标记为高相似；本表按相似度从高到低排序。</p>
  </div>`;
}

function renderPartition() {
  return `<div class="panel">
    <div class="panel-head"><div><h2>期刊分区</h2><p>导入 CSV 分区表后按 ISSN 优先、刊名兜底匹配；不内置分区数据。</p></div>
      <div class="btn-row"><input type="file" id="csv-input" accept=".csv" class="hidden"><button class="btn small" data-action="pick-csv">导入分区 CSV</button></div>
    </div>
    ${state.partitionImported ? `<table class="data"><thead><tr><th>期刊</th><th>ISSN</th><th>分区</th><th>年份</th><th>匹配依据</th></tr></thead><tbody>${state.partitions.map((p) => `<tr><td>${esc(p.journal)}</td><td>${esc(p.issn)}</td><td><span class="pill ok">${esc(p.partition)}</span></td><td>${esc(p.year)}</td><td class="muted">${esc(p.source)}</td></tr>`).join('')}</tbody></table>` : `<div class="empty">未配置分区数据。点击「导入分区 CSV」体验匹配；原型使用模拟数据。</div>`}
  </div>`;
}

function renderCitations() {
  const list = state.papers.slice(0, 6);
  return `<div class="panel">
    <div class="panel-head"><div><h2>引用格式</h2><p>展示与导出共用同一格式化模块。</p></div>
      <div class="tabs" style="margin:0">
        <button class="tab ${state.citationsFormat === 'gbt' ? 'active' : ''}" data-action="citation-format" data-format="gbt">GB/T 7714-2015</button>
        <button class="tab ${state.citationsFormat === 'apa' ? 'active' : ''}" data-action="citation-format" data-format="apa">APA 7th</button>
      </div>
    </div>
    <div class="list">${list.map((p, i) => `<div class="row"><div class="grow"><div class="name">${esc(p.title)}</div><div class="meta">${esc(citation(p, i))}</div></div><span class="pill neutral">${state.citationsFormat === 'gbt' ? 'GB/T' : 'APA'}</span></div>`).join('')}</div>
  </div>`;
}

function citation(p, i) {
  const year = 2023 + (i % 3);
  const authors = ['张伟', '李娜', '王强', '陈晨', '刘洋', '赵敏'][i % 6];
  const journal = ['中国图象图形学报', 'Pattern Recognition', 'IEEE TIP', '计算机学报'][i % 4];
  if (state.citationsFormat === 'gbt') return `${authors}. ${p.title}[J]. ${journal}, ${year}.`;
  return `${authors} (${year}). ${p.title}. ${journal}.`;
}

/* ---------------- 证据阅读器 ---------------- */
function openEvidence(id) {
  const e = state.evidence.find((x) => x.id === id);
  if (!e) return;
  state.activeEvidence = e;
  state.translation = false;
  renderEvidenceDrawer();
  $('#evidence-drawer').classList.remove('hidden');
}
function renderEvidenceDrawer() {
  const e = state.activeEvidence;
  if (!e) return;
  const text = state.translation ? e.translation : e.quote;
  $('#evidence-drawer').innerHTML = `
    <div class="drawer-head">
      <div><h3>${esc(e.paperTitle)}</h3><div class="meta">${e.id} · 第 ${e.page} 页 / 段 ${e.para} ${e.ocr ? '· <span class="pill blue">OCR 来源</span>' : ''}</div></div>
      <button class="btn ghost small" data-action="close-evidence">关闭</button>
    </div>
    <div class="drawer-body">
      <div class="reader">
        <span class="page-tag">第 ${e.page} 页 · 模拟原文</span>
        <p>${state.translation ? esc(text) : `… ${esc(text.split('。')[0])}<mark>${esc(e.quote)}</mark>${esc(text.split('。').slice(1).join('。'))} …`}</p>
      </div>
      <div class="btn-row" style="margin-top:12px">
        <button class="btn small" data-action="toggle-translation">${state.translation ? '查看原文' : '查看译文'}</button>
        <span class="pill ${e.status === 'located' ? 'ok' : 'warn'}">${e.status === 'located' ? '已定位' : '需人工核对'}</span>
      </div>
      <p class="hint">原型用模拟原文演示定位与高亮；正式版会读取 PDF 原页并高亮原句，定位失败不伪造。</p>
    </div>
    <div class="drawer-foot"><button class="btn" data-action="close-evidence">关闭</button></div>`;
}

/* ---------------- 冲突双栏 ---------------- */
function openConflict(id) {
  const g = state.gaps.find((x) => x.id === id);
  if (!g) return;
  const refs = g.refs.map((rid) => state.evidence.find((e) => e.id === rid)).filter(Boolean);
  const left = refs[0], right = refs[1];
  showModal('结论冲突双栏', `
    <p class="muted">同一问题的两种结论并排展示；数据取自已抽取的证据，不新增推断。</p>
    <div class="conflict-grid">
      <div class="conflict-col"><h4>文献 A · ${esc(left?.paperTitle || '')}</h4><div class="meta small muted">第 ${left?.page || '—'} 页</div><blockquote>${esc(left?.quote || '—')}</blockquote></div>
      <div class="conflict-col"><h4>文献 B · ${esc(right?.paperTitle || '')}</h4><div class="meta small muted">第 ${right?.page || '—'} 页</div><blockquote>${esc(right?.quote || '—')}</blockquote></div>
    </div>
    <p class="hint" style="margin-top:12px">冲突点：${esc(g.desc)}</p>`,
    `<button class="btn primary" data-action="close-modal">关闭</button>`);
}

/* ---------------- AI 对话 ---------------- */
function openChat() {
  $('#chat-drawer').classList.remove('hidden');
  renderChat();
}
function renderChat() {
  $('#chat-drawer').innerHTML = `
    <div class="drawer-head">
      <div><h3>AI 对话</h3><div class="meta">对话记忆已保存（对话消息 + 文献清单 + 分析结果）；PDF 原文不保存；不联网检索、不修改结果；对话上下文会发送至 DeepSeek。</div></div>
      <button class="btn ghost small" data-action="close-chat">关闭</button>
    </div>
    <div style="padding:8px 16px;border-bottom:1px solid var(--line);display:flex;align-items:center;justify-content:space-between;gap:8px">
      <span class="small muted">本会话对话 ${state.messages.length} 条 · 结果随记忆保存</span>
      <span class="btn-row">
        <button class="btn small" data-action="open-history">对话历史</button>
        <button class="btn small" data-action="clear-chat-memory">清空本会话对话</button>
      </span>
    </div>
    <div class="chat-messages" id="chat-messages">${state.messages.map((m) => `<div class="msg ${m.role}">${esc(m.content)}${m.session ? `<div class="small" style="opacity:.65;margin-top:4px">${esc(m.session)}</div>` : ''}</div>`).join('')}</div>
    <div class="chat-input"><input id="chat-input" placeholder="问：有哪些缺口？哪个选题最值得做？"><button class="btn primary" data-action="send-chat">发送</button></div>`;
  setTimeout(() => { const el = $('#chat-messages'); if (el) el.scrollTop = el.scrollHeight; }, 0);
}
function sendChat() {
  const input = $('#chat-input');
  if (!input) return;
  const text = input.value.trim();
  if (!text) return;
  const session = state.session.name || '未命名会话';
  state.messages.push({ role: 'user', content: text, created_at: new Date().toISOString(), session });
  state.messages.push({ role: 'ai', content: answerChat(text), created_at: new Date().toISOString(), session });
  persistConversation();
  renderChat();
  setTimeout(() => { const el = $('#chat-messages'); if (el) el.scrollTop = el.scrollHeight; }, 0);
}
function answerChat(text) {
  const t = text.toLowerCase();
  if (t.includes('之前') || t.includes('聊过') || t.includes('回顾') || t.includes('历史')) {
    const recent = state.messages.filter((m) => m.role === 'user').slice(-3).map((m) => '· ' + m.content).join('\n');
    return `根据对话记忆，你最近问过：\n${recent || '暂无历史提问'}\n\n（对话记忆包含对话消息、上传文献清单与分析结果；PDF 原文与解析全文未保留。）`;
  }
  if (t.includes('缺口')) {
    const counts = TYPE_NAMES.map((n, i) => `${n} ${state.gaps.filter((g) => g.type === i).length} 个`).join('；');
    return `当前会话共 ${state.gaps.length} 个缺口：${counts}。\n最值得先看的是「${state.gaps[0]?.desc || '—'}」；点击缺口卡里的证据可回原文。`;
  }
  if (t.includes('选题') || t.includes('最值得')) {
    return `当前有 ${state.topics.length} 个选题。建议优先看「${state.topics[0]?.title}」。\n判断依据：它同时引用了 ${state.topics[0]?.refs.length || 0} 条缺口/证据，且可行性中的方法成熟度较高。`;
  }
  if (t.includes('证据') || t.includes('第几页') || t.includes('原文')) {
    const e = state.evidence[0];
    return `例如证据 ${e.id} 在《${e.paperTitle}》第 ${e.page} 页、第 ${e.para} 段：\n“${e.quote}”\n你可以在「证据核对」里按状态筛选并连续跳转。`;
  }
  if (t.includes('保存') || t.includes('历史') || t.includes('导出')) {
    return '本演示不保存 PDF 原文与解析全文；对话记忆会保留对话消息、上传文献清单与分析结果，可在「对话历史」只读回看或清空。当前结果可导出 Markdown/PDF/Word。';
  }
  return `（未识别到具体类别）你刚才问的是：“${text}”。\n原型对话仅基于当前会话的模拟结果作答，我目前能回答：\n· 有哪些缺口（四类分别多少）\n· 哪个选题最值得做、依据是什么\n· 某条证据在原第几页\n· 结果如何导出/是否保存\n正式版接入 DeepSeek 后可进行连续上下文追问。`;
}

/* ---------------- 对话历史 ---------------- */
function fmtDate(iso) {
  if (!iso) return '—';
  try { return new Date(iso).toLocaleString(); } catch (e) { return iso; }
}

function openHistory() {
  const list = loadConversations();
  const rows = list.length ? list.map((c) => {
    const docs = (c.documents || []).length;
    const gaps = (c.results && c.results.gaps ? c.results.gaps.length : 0);
    const topics = (c.results && c.results.topics ? c.results.topics.length : 0);
    const msgs = (c.messages || []).length;
    return `<div class="row">
      <div class="grow">
        <div class="name">${esc(c.name)}${c.topic ? ' · ' + esc(c.topic) : ''}</div>
        <div class="meta">${fmtDate(c.updatedAt)} · 文献 ${docs} 篇 · 缺口 ${gaps} 个 · 选题 ${topics} 个 · 消息 ${msgs} 条</div>
      </div>
      <div class="actions">
        <button class="btn small" data-action="review-conversation" data-id="${esc(c.id)}">只读回看</button>
        <button class="btn small" data-action="clear-conversation" data-id="${esc(c.id)}">清空</button>
      </div>
    </div>`;
  }).join('') : '<div class="empty">暂无对话记忆。创建会话并分析后会自动保存。</div>';
  showModal('对话历史', `
    <p class="muted">对话记忆包含对话消息、上传文献清单与分析结果；PDF 原文与解析全文不保存。最多保留最近 20 个会话。</p>
    <div class="list">${rows}</div>`,
    `<button class="btn danger" data-action="clear-all-conversations">清空全部</button><button class="btn primary" data-action="close-modal">关闭</button>`);
}

function reviewConversation(id) {
  const c = loadConversations().find((x) => x.id === id);
  if (!c) return;
  const msgs = (c.messages || []).map((m) => `<div class="msg ${m.role}">${esc(m.content)}</div>`).join('') || '<div class="empty">无对话</div>';
  const docs = (c.documents || []).map((d) => `<div class="row">
      <div class="grow"><div class="name">${esc(d.title)}</div>
      <div class="meta">${esc(d.sourceLabel || '')} · ${esc(d.sizeLabel || '')} · ${d.pages || '—'} 页 ${d.ocr ? '· OCR' : ''} ${d.metadataOnly ? '· 仅元数据' : ''}</div></div>
      ${statusPill(d.status)}
    </div>`).join('') || '<div class="empty">无文献清单</div>';
  const r = c.results;
  const resultsHtml = r ? `
    <div class="grid-4">
      <div class="stat"><div class="k">文献</div><div class="v">${(c.documents || []).length} <small>篇</small></div></div>
      <div class="stat"><div class="k">缺口</div><div class="v">${(r.gaps || []).length} <small>个</small></div></div>
      <div class="stat"><div class="k">选题</div><div class="v">${(r.topics || []).length} <small>个</small></div></div>
      <div class="stat"><div class="k">token</div><div class="v">${r.tokens || 0}</div></div>
    </div>
    <h4>缺口与证据引用</h4>
    ${(r.gaps || []).map((g) => `<div class="gap-card"><div class="top">${typeBadge(g.type)}<h3>${esc(g.desc)}</h3></div>
      ${(g.refs || []).map((eid) => {
        const e = (r.evidence || []).find((x) => x.id === eid);
        return e ? `<button class="evidence-chip" data-action="review-evidence" data-conv="${esc(c.id)}" data-id="${esc(e.id)}"><span class="q">“${esc(e.quote)}”</span><span>${e.id} · 第 ${e.page} 页</span></button>` : '';
      }).join('')}</div>`).join('') || '<div class="empty">无缺口</div>'}
    <h4>选题</h4>
    ${(r.topics || []).map((t) => `<div class="card" style="margin-bottom:8px"><h3>${esc(t.title)}</h3><div class="desc">${esc(t.q)}</div><div class="small muted">依据：${(t.refs || []).map(esc).join('、')}</div></div>`).join('') || '<div class="empty">无选题</div>'}
    <h4>查重</h4>
    ${(r.plagiarism || []).length ? `<table class="data"><thead><tr><th>文献 A</th><th>文献 B</th><th>相似度</th></tr></thead><tbody>${r.plagiarism.map((p) => `<tr><td>${esc(p.aTitle || '')}</td><td>${esc(p.bTitle || '')}</td><td>${p.score}%</td></tr>`).join('')}</tbody></table>` : '<div class="empty">无查重数据</div>'}
    <h4>分区</h4>
    ${r.partitionImported ? `<table class="data"><thead><tr><th>期刊</th><th>分区</th><th>年份</th></tr></thead><tbody>${(r.partitions || []).map((p) => `<tr><td>${esc(p.journal)}</td><td>${esc(p.partition)}</td><td>${esc(p.year)}</td></tr>`).join('')}</tbody></table>` : '<div class="empty">未配置分区数据</div>'}
    <p class="hint">历史会话只读；PDF 原文未保留，点击证据只显示引用与页码。</p>` : '<div class="empty">该会话尚未完成分析，无分析结果。</div>';
  showModal('回看会话 · ' + (c.name || '未命名'), `
    <p class="muted small">${fmtDate(c.createdAt)} 创建 · ${fmtDate(c.updatedAt)} 更新 ${c.topic ? '· ' + esc(c.topic) : ''}</p>
    <h4>对话消息</h4>
    <div class="chat-messages" style="max-height:240px;border:1px solid var(--line);border-radius:12px;padding:10px">${msgs}</div>
    <h4>上传文献清单</h4><div class="list">${docs}</div>
    <h4>分析结果</h4>${resultsHtml}`,
    `<button class="btn" data-action="open-history">返回历史</button><button class="btn primary" data-action="close-modal">关闭</button>`);
}

function reviewHistoryEvidence(convId, evId) {
  const c = loadConversations().find((x) => x.id === convId);
  const e = c && c.results && c.results.evidence ? c.results.evidence.find((x) => x.id === evId) : null;
  if (!e) return;
  showModal('历史证据 · ' + e.id, `<p><strong>${esc(e.paperTitle || '')}</strong> · 第 ${e.page} 页 / 段 ${e.para || ''}</p>
    <blockquote style="border-left:3px solid var(--amber);background:var(--amber-soft);padding:10px 12px;margin:8px 0">${esc(e.quote)}</blockquote>
    <p class="hint">PDF 原文未保留，仅保留证据引用与页码；历史回看不能打开原文件。</p>`,
    `<button class="btn primary" data-action="close-modal">关闭</button>`);
}

/* ---------------- 第 6 步：导出 ---------------- */
function renderStep6() {
  const formats = [['md', 'Markdown (.md)'], ['pdf', 'PDF（浏览器打印）'], ['doc', 'Word (.doc)']];
  const manual = state.evidence.filter((e) => e.status === 'manual_review');
  $('#step-content').innerHTML = `
    <div class="panel">
      <div class="panel-head"><div><h2>导出</h2><p>导出用于带走完整结果；对话记忆保留消息+文献清单+分析结果供回看。不含文献原文全文。原型中 Markdown 真实下载，PDF 调用浏览器打印，Word 下载可用 Word 打开的 .doc。</p></div></div>
      <div class="grid-2">
        <div>
          <h3 style="font-size:14px;margin:0 0 8px">选择格式</h3>
          ${formats.map(([k, label]) => `<label class="field" style="display:flex;align-items:center;gap:8px;margin-bottom:8px"><input type="checkbox" data-format="${k}" ${state.exportFormats.has(k) ? 'checked' : ''} style="width:auto;margin:0"> ${label}</label>`).join('')}
          <p class="hint">至少选择一种格式。</p>
        </div>
        <div>
          <h3 style="font-size:14px;margin:0 0 8px">将包含的章节</h3>
          <ul class="small muted" style="margin:0;padding-left:18px">
            <li>会话信息与文献列表</li><li>GB/T 7714 与 APA 引用</li><li>缺口卡（四类）</li><li>选题卡与研究设计</li>
            <li>证据引用（文献/页码/原句）</li><li>查重摘要</li><li>分区信息</li>
          </ul>
          <p class="hint">不含文献原文全文；文件名：${esc(state.session.name || '会话')}_YYYYMMDD_HHMM.ext</p>
        </div>
      </div>
      ${manual.length ? `<div class="panel" style="margin-top:14px;background:var(--amber-soft);border-color:#f1ddba">
        <div class="panel-head" style="margin-bottom:6px"><div><h3 style="font-size:14px;margin:0">有 ${manual.length} 条证据需人工核对</h3><p class="small">导出前请确认：这些证据的定位状态将随文件一并标注。</p></div></div>
        <label style="display:flex;align-items:center;gap:8px"><input type="checkbox" id="manual-confirm" ${state.manualConfirmed ? 'checked' : ''} style="width:auto"> 我已核对并同意在导出中标注「需人工核对」</label>
      </div>` : ''}
      <div class="action-bar">
        <div class="left">第 6 / 6 步 · 导出后可结束会话</div>
        <div class="btn-row">
          <button class="btn" data-action="goto-step" data-step="5">上一步</button>
          <button class="btn primary" data-action="export">生成并下载</button>
          <button class="btn danger" data-action="logout">结束会话</button>
        </div>
      </div>
    </div>`;
  $$('#step-content input[data-format]').forEach((cb) => {
    cb.addEventListener('change', () => {
      if (cb.checked) state.exportFormats.add(cb.dataset.format);
      else state.exportFormats.delete(cb.dataset.format);
    });
  });
  const mc = $('#manual-confirm');
  if (mc) mc.addEventListener('change', () => { state.manualConfirmed = mc.checked; });
}

function buildReportText() {
  const lines = [];
  lines.push(`# ${state.session.name || '文献缺口分析'} · 导出结果`);
  lines.push('');
  lines.push(`- 研究主题：${state.session.topic || '—'}`);
  lines.push(`- 输出语言：${state.session.language === 'zh' ? '简体中文' : 'English'}`);
  lines.push(`- 文献数量：${state.papers.length} 篇`);
  lines.push(`- 生成时间：${new Date().toLocaleString()}`);
  lines.push(`- 说明：PDF 原文/解析全文不保存；对话记忆保留消息+文献清单+分析结果，可在「对话历史」回看。`);
  lines.push('');
  lines.push('## 一、文献与引用');
  state.papers.slice(0, 60).forEach((p, i) => lines.push(`${i + 1}. ${p.title}（${citation(p, i)}）`));
  lines.push('');
  lines.push('## 二、缺口卡');
  state.gaps.forEach((g) => {
    lines.push(`### ${g.id} · ${TYPE_NAMES[g.type]}`);
    lines.push(g.desc);
    g.refs.forEach((rid) => {
      const e = state.evidence.find((x) => x.id === rid);
      if (e) lines.push(`- 证据 ${e.id}：《${e.paperTitle}》第 ${e.page} 页/段 ${e.para}${e.ocr ? '（OCR 来源）' : ''}：“${e.quote}”`);
    });
    lines.push('');
  });
  lines.push('## 三、选题与研究设计');
  state.topics.forEach((t) => {
    lines.push(`### ${t.id} · ${t.title}`);
    lines.push(`- 研究问题：${t.q}`);
    lines.push(`- 切入点：${t.entry}`);
    lines.push(`- 依据：${t.refs.join('、')}`);
    lines.push(`- 可行性：${t.feas.join('；')}`);
    lines.push(`- 研究设计：方法=${t.design.method}；数据=${t.design.data}；创新点=${t.design.innovation}`);
    lines.push('');
  });
  lines.push('## 四、查重摘要');
  state.plagiarism.forEach((p) => lines.push(`- ${p.aTitle} ↔ ${p.bTitle}：${p.score}%`));
  lines.push('');
  lines.push('## 五、期刊分区');
  if (state.partitionImported) state.partitions.forEach((p) => lines.push(`- ${p.journal}：${p.partition}（${p.year}，${p.source}）`));
  else lines.push('- 未配置分区数据');
  lines.push('');
  lines.push('## 六、证据核对状态');
  state.evidence.forEach((e) => lines.push(`- ${e.id}：${e.status === 'located' ? '已定位' : '需人工核对'}；${e.paperTitle} 第 ${e.page} 页`));
  return lines.join('\n');
}

function download(filename, content, mime) {
  const blob = new Blob([content], { type: mime + ';charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}

function exportReport() {
  if (!state.exportFormats.size) { toast('请至少选择一种导出格式。', 'warn'); return; }
  const manual = state.evidence.filter((e) => e.status === 'manual_review');
  if (manual.length && !state.manualConfirmed) { toast('请先确认「需人工核对」证据的标注。', 'warn'); return; }
  const base = `${(state.session.name || '文献缺口分析').replace(/[\\/:*?"<>|]/g, '_')}_${new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '')}`;
  const md = buildReportText();
  let any = false;
  if (state.exportFormats.has('md')) { download(base + '.md', md, 'text/markdown'); any = true; }
  if (state.exportFormats.has('doc')) {
    const html = `<!DOCTYPE html><html><head><meta charset="utf-8"></head><body><pre style="font-family:inherit;white-space:pre-wrap">${esc(md)}</pre></body></html>`;
    download(base + '.doc', html, 'application/msword'); any = true;
  }
  if (state.exportFormats.has('pdf')) {
    const w = window.open('', '_blank');
    if (w) {
      w.document.write(`<!DOCTYPE html><html><head><meta charset="utf-8"><title>${esc(state.session.name || '导出')}</title></head><body><pre style="font-family:inherit;white-space:pre-wrap;line-height:1.7">${esc(md)}</pre><script>window.onload=function(){window.print();}<\/script></body></html>`);
      w.document.close(); any = true;
    } else {
      toast('浏览器拦截了打印窗口，请允许弹窗或改用 Markdown/Word。', 'warn');
    }
  }
  if (any) toast('已生成导出文件（PDF 请在打印窗口中保存为 PDF）。');
}

/* ---------------- 事件委托 ---------------- */
document.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-action]');
  if (!btn) return;
  const action = btn.dataset.action;
  if (action === 'toggle-lang') {
    state.lang = state.lang === 'zh' ? 'en' : 'zh';
    renderTopbar(); renderSteps();
    toast(state.lang === 'zh' ? '界面切回中文（原型仅翻译主要导航）。' : 'Main navigation switched to English (prototype).');
    return;
  }
  if (action === 'logout') {
    confirmModal('结束会话', '退出后 PDF 原文、解析全文与当前会话清空；对话记忆（消息+文献清单+分析结果）保留，可在「对话历史」回看/清空。确定？', () => {
      persistConversation();
      state.loggedIn = false;
      resetSession();
      $('#app-screen').classList.add('hidden');
      $('#login-screen').classList.remove('hidden');
      $('#login-pass').value = 'demo1234';
      toast('会话已结束，数据已清空。');
    }, '结束会话');
    return;
  }
  if (action === 'goto-step') { goStep(Number(btn.dataset.step)); return; }
  if (action === 'focus-new-session') {
    const el = $('#s-name');
    if (el) { el.scrollIntoView({ behavior: 'smooth', block: 'center' }); setTimeout(() => el.focus(), 320); }
    return;
  }
  if (action === 'create-session') { createSession(); return; }
  if (action === 'import-tab') { renderImportPane(btn.dataset.tab); return; }
  if (action === 'pick-files') { pickFiles(); return; }
  if (action === 'add-samples') { addSamples(5); return; }
  if (action === 'add-paste') {
    const title = $('#paste-title')?.value.trim();
    const text = $('#paste-text')?.value.trim();
    if (!text) { toast('请粘贴正文或摘要。', 'warn'); return; }
    addPaper(makePaper(title || '粘贴文本', 'paste', { title: title || '粘贴文本（未命名）', size: text.length * 2 }));
    render(); toast('已加入粘贴文本（原型不解析正文）。'); return;
  }
  if (action === 'mock-search') {
    state.searchQuery = $('#search-q')?.value.trim() || 'cross-center segmentation';
    const base = state.searchQuery;
    state.searchResults = [
      { title: `${base}: a multi-center benchmark`, authors: 'Zhang W., Li N.', year: 2025, journal: 'Pattern Recognition', oa: true, picked: true },
      { title: `Rethinking ${base} under distribution shift`, authors: 'Chen C., Wang Q.', year: 2024, journal: 'IEEE TIP', oa: false, picked: false },
      { title: `A survey of ${base}`, authors: 'Liu Y.', year: 2023, journal: 'arXiv', oa: true, picked: true },
    ];
    renderImportPane('search'); toast('已返回模拟检索结果（原型不联网）。'); return;
  }
  if (action === 'mock-link') { toast('原型不联网；正式版将打开来源链接（仅开放获取 PDF 可直接下载）。'); return; }
  if (action === 'import-search') {
    const picked = $$('[data-search-pick]').filter((cb) => cb.checked).map((cb) => Number(cb.dataset.searchPick));
    if (!picked.length) { toast('请先勾选结果。', 'warn'); return; }
    let added = 0;
    picked.forEach((i) => {
      const r = state.searchResults[i];
      if (!r) return;
      if (state.papers.length >= LIMITS.maxPapers) return;
      addPaper(makePaper(r.title + '.pdf', 'search', { title: r.title, metadataOnly: !r.oa, pages: 14 }));
      added++;
    });
    render(); toast(`已导入 ${added} 条检索结果${added < picked.length ? '（部分超出 60 篇上限）' : ''}。`); return;
  }
  if (action === 'remove-paper') {
    state.papers = state.papers.filter((p) => p.id !== btn.dataset.id);
    persistConversation();
    render(); return;
  }
  if (action === 'start-parse') { startParse(); return; }
  if (action === 'retry-paper') { retryPaper(btn.dataset.id); return; }
  if (action === 'manual-paste') { manualPaste(btn.dataset.id); return; }
  if (action === 'start-analysis') { startAnalysis(); return; }
  if (action === 'result-tab') { state.resultTab = btn.dataset.tab; renderStep5(); return; }
  if (action === 'gap-filter') { state.gapFilter = btn.dataset.type; renderStep5(); return; }
  if (action === 'evidence-filter') { state.evidenceFilter = btn.dataset.status; renderStep5(); return; }
  if (action === 'open-evidence') { openEvidence(btn.dataset.id); return; }
  if (action === 'close-evidence') { $('#evidence-drawer').classList.add('hidden'); return; }
  if (action === 'toggle-translation') { state.translation = !state.translation; renderEvidenceDrawer(); return; }
  if (action === 'open-conflict') { openConflict(btn.dataset.id); return; }
  if (action === 'open-topic') { openTopic(btn.dataset.id); return; }
  if (action === 'open-topic-by-gap') { openTopicByGap(btn.dataset.id); return; }
  if (action === 'open-chat') { openChat(); return; }
  if (action === 'close-chat') { $('#chat-drawer').classList.add('hidden'); return; }
  if (action === 'send-chat') { sendChat(); return; }
  if (action === 'clear-chat-memory') {
    confirmModal('清空本会话对话', '只清空当前会话的对话消息；文献清单与分析结果仍保留在对话记忆中。确定？', () => {
      state.messages = [{ role: 'ai', content: '本会话对话已清空；文献清单与分析结果仍保留。', created_at: new Date().toISOString(), session: state.session.name || '未命名会话' }];
      persistConversation();
      renderChat();
      toast('本会话对话已清空。');
    }, '清空');
    return;
  }
  if (action === 'open-history') { openHistory(); return; }
  if (action === 'review-conversation') { reviewConversation(btn.dataset.id); return; }
  if (action === 'clear-conversation') {
    confirmModal('清空该会话记忆', '该会话的对话、文献清单与分析结果将删除，且不可恢复。确定？', () => {
      const list = loadConversations().filter((c) => c.id !== btn.dataset.id);
      saveConversations(list);
      if (btn.dataset.id === state.conversationId) {
        state.conversationId = null;
        state.messages = [{ role: 'ai', content: '该会话记忆已清空；当前页面内容不会再次保存。', created_at: new Date().toISOString(), session: state.session.name || '未命名会话' }];
      }
      openHistory();
      toast('该会话记忆已清空。');
    }, '清空');
    return;
  }
  if (action === 'clear-all-conversations') {
    confirmModal('清空全部对话记忆', '所有历史会话的对话、文献清单与分析结果将删除，且不可恢复。确定？', () => {
      try { localStorage.removeItem(CONV_KEY); } catch (e) { /* ignore */ }
      state.conversationId = null;
      state.messages = [{ role: 'ai', content: '对话记忆已清空；当前页面内容不会再次保存。', created_at: new Date().toISOString(), session: state.session.name || '未命名会话' }];
      openHistory();
      toast('全部对话记忆已清空。');
    }, '清空全部');
    return;
  }
  if (action === 'review-evidence') { reviewHistoryEvidence(btn.dataset.conv, btn.dataset.id); return; }
  if (action === 'pick-csv') { $('#csv-input')?.click(); return; }
  if (action === 'citation-format') { state.citationsFormat = btn.dataset.format; renderStep5(); return; }
  if (action === 'export') { exportReport(); return; }
  if (action === 'close-modal') { closeModal(); return; }
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && e.target.id === 'chat-input') { e.preventDefault(); sendChat(); }
  if (e.key === 'Escape') { closeModal(); $('#evidence-drawer').classList.add('hidden'); $('#chat-drawer').classList.add('hidden'); }
});

function openTopic(id) {
  const t = state.topics.find((x) => x.id === id);
  if (!t) return;
  const refs = t.refs.map((rid) => {
    const g = state.gaps.find((x) => x.id === rid);
    const e = state.evidence.find((x) => x.id === rid);
    return g ? `缺口 ${g.id}：${g.desc}` : (e ? `证据 ${e.id}：《${e.paperTitle}》第 ${e.page} 页` : rid);
  });
  showModal('选题依据 · ' + t.id, `
    <div class="chart-flex" style="margin-bottom:12px">
      ${scoreRing(t.metrics?.overall || 0, '综合评分', true)}
      <div style="flex:1;min-width:220px">${radarChart(t.metrics || { evidence: 0, feasibility: 0, novelty: 0, effort: 0 }, t.id)}</div>
    </div>
    <div class="topic-reason" style="margin-bottom:12px">💡 ${esc(t.reason || '依据缺口与证据综合评分。')}</div>
    <h3 style="margin-top:0">${esc(t.title)}</h3><p>${esc(t.q)}</p><p class="muted">${esc(t.entry)}</p>
    <h4 style="font-size:13px">依据</h4><ul>${refs.map((r) => `<li>${esc(r)}</li>`).join('')}</ul>
    <h4 style="font-size:13px">研究设计</h4><p class="small">方法：${esc(t.design.method)}<br>数据：${esc(t.design.data)}<br>创新点：${esc(t.design.innovation)}</p>`,
    `<button class="btn primary" data-action="close-modal">关闭</button>`);
}
function openTopicByGap(gapId) {
  const t = state.topics.find((x) => x.refs.includes(gapId));
  if (!t) { toast('该缺口暂未关联选题（原型演示）。'); return; }
  openTopic(t.id);
}
