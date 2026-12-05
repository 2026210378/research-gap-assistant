/* 文献缺口挖掘助手 · M4-B
 * 真实后端 API 驱动；无模拟数据。
 */
(() => {
  'use strict';

  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));
  const esc = (value) => String(value == null ? '' : value).replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[ch]));
  const tr = (zh, en) => (state.lang === 'zh' ? zh : en);
  const truncate = (text, n = 80) => {
    const value = String(text == null ? '' : text);
    return value.length > n ? `${value.slice(0, n)}…` : value;
  };
  const fmtDate = (iso) => {
    if (!iso) return '—';
    try { return new Date(iso).toLocaleString(state.lang === 'zh' ? 'zh-CN' : 'en-US'); }
    catch (_) { return String(iso); }
  };
  const safeHttpUrl = (url) => {
    const value = String(url || '').trim();
    return /^https?:\/\//i.test(value) ? value : '';
  };
  const num = (value, fallback = 0) => {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : fallback;
  };

  const I18N = {
    zh: {
      appTitle: '文献缺口挖掘助手',
      appSubtitle: 'Research-Gap Mining Assistant · 公网演示',
      demoAccount: '演示账号',
      demoPassword: '演示密码',
      singleAccountNote: '公网演示仅提供 1 个预置账号；不开放注册、不提供找回密码。',
      loginPrivacy: '公网演示不保存 PDF 原文与解析全文；对话记忆会保存对话、上传文献清单与分析结果用于回溯，可清空。AI 对话会把相关上下文发送至 DeepSeek；分析调用 DeepSeek 与云 OCR。请勿上传涉密/未公开材料。',
      loginButton: '登录演示',
      loginFoot: '公网演示 · 单一账号 · PDF/全文不保存 · 对话记忆可清空',
      noFullTextBadge: 'PDF/全文不保存',
      historyButton: '对话历史',
      logoutButton: '退出登录',
      statusPrivacy: 'PDF/全文不保存 · 对话记忆可清空',
    },
    en: {
      appTitle: 'Research Gap Mining Assistant',
      appSubtitle: 'Research-Gap Mining Assistant · Public Demo',
      demoAccount: 'Demo account',
      demoPassword: 'Demo password',
      singleAccountNote: 'One preset demo account only. Registration and password recovery are not available.',
      loginPrivacy: 'The public demo does not keep original PDFs or parsed full text. Conversation memory keeps chat messages, the uploaded paper list, and analysis results for later review, and can be cleared. AI chat sends relevant context to DeepSeek; analysis uses DeepSeek and cloud OCR. Do not upload confidential or unpublished material.',
      loginButton: 'Sign in',
      loginFoot: 'Public demo · Single account · No PDF/full text retention · Conversation memory can be cleared',
      noFullTextBadge: 'No PDF/full text retained',
      historyButton: 'Conversation history',
      logoutButton: 'Sign out',
      statusPrivacy: 'No PDF/full text retained · Conversation memory can be cleared',
    },
  };

  function detectLanguage() {
    try {
      const stored = localStorage.getItem('gap_ui_lang');
      if (stored === 'zh' || stored === 'en') return stored;
    } catch (_) { /* ignore */ }
    return String(navigator.language || '').toLowerCase().startsWith('zh') ? 'zh' : 'en';
  }

  const state = {
    lang: detectLanguage(),
    authenticated: false,
    health: null,
    config: null,
    conversation: null,
    papers: [],
    paperOps: {},
    step: 1,
    maxStep: 1,
    analysis: null,
    result: null,
    pollTimer: null,
    pollBusy: false,
    messages: null,
    chatBusy: false,
    chatOpen: false,
    chatError: '',
    importTab: 'file',
    uploadBusy: false,
    uploadProgress: 0,
    uploadStatus: '',
    uploadResults: [],
    pasteBusy: false,
    searchBusy: false,
    searchQuery: '',
    searchKind: 'keyword',
    searchResults: [],
    searchSourcesErrors: {},
    searchImportResults: [],
    resultTab: 'overview',
    gapFilter: 'all',
    evidenceFilter: 'all',
    plagiarism: null,
    plagiarismLoading: false,
    partition: null,
    partitionLoading: false,
    partitionBusy: false,
    citations: { gbt: null, apa: null, loading: false, error: '' },
    citationFormat: 'gbt',
    translation: {
      docId: null, target: 'en',
      response: null, loading: false, error: '', showOriginal: false, auto: {},
    },
    exportFormat: 'md',
    manualConfirmed: false,
    exportBusy: false,
    exportFilename: '',
    exportError: '',
    previewCitations: null,
    previewCitationsLoading: false,
    evidence: null,
    evidenceSequence: [],
    evidenceIndex: -1,
    history: null,
    historyReview: null,
    chatPending: '',
    analysisError: '',
  };

  const ACTIVE_KEY = 'gap_active_conversation';

  class ApiError extends Error {
    constructor(message, statusCode = 0, detail = null) {
      super(message);
      this.name = 'ApiError';
      this.statusCode = statusCode;
      this.detail = detail;
    }
  }

  function detailMessage(detail) {
    if (detail == null) return '';
    if (typeof detail === 'string') return detail;
    if (Array.isArray(detail)) {
      return detail.map((item) => item && (item.msg || item.message)).filter(Boolean).join('；') || JSON.stringify(detail);
    }
    if (typeof detail === 'object') {
      if (detail.message) {
        const ids = Array.isArray(detail.manual_review_ids) ? ` [${detail.manual_review_ids.join(', ')}]` : '';
        return `${detail.message}${ids}`;
      }
      if (detail.msg) return String(detail.msg);
      try { return JSON.stringify(detail); } catch (_) { return tr('请求失败', 'Request failed'); }
    }
    return String(detail);
  }

  function saveLanguage() {
    try { localStorage.setItem('gap_ui_lang', state.lang); } catch (_) { /* ignore */ }
  }

  function applyStaticLanguage() {
    document.documentElement.lang = state.lang === 'zh' ? 'zh-CN' : 'en';
    const dictionary = I18N[state.lang] || I18N.zh;
    $$('[data-i18n]').forEach((element) => {
      const key = element.dataset.i18n;
      if (dictionary[key] != null) element.textContent = dictionary[key];
    });
    $$('[data-action="toggle-lang"]').forEach((element) => {
      element.textContent = state.lang === 'zh' ? 'EN' : '中文';
      element.setAttribute('aria-label', state.lang === 'zh' ? 'Switch to English' : '切换到中文');
    });
    document.title = tr('文献缺口挖掘助手 · MVP', 'Research Gap Mining Assistant · MVP');
  }

  function setLanguage(lang) {
    state.lang = lang === 'en' ? 'en' : 'zh';
    saveLanguage();
    applyStaticLanguage();
    if (!state.authenticated) return;
    if (state.conversation) {
      awaitableRender();
    } else {
      render();
    }
  }

  function awaitableRender() {
    if (!state.authenticated) return;
    if (state.step === 5 && !state.result) {
      state.step = 4;
    }
    render();
  }

  function toast(message, kind = '') {
    const element = $('#toast');
    if (!element) return;
    element.textContent = message;
    element.className = `toast ${kind || ''}`;
    element.classList.remove('hidden');
    clearTimeout(toast._timer);
    toast._timer = setTimeout(() => element.classList.add('hidden'), 3400);
  }

  async function api(path, options = {}) {
    const fetchOptions = {
      method: options.method || 'GET',
      credentials: 'same-origin',
      headers: { ...(options.headers || {}) },
    };
    if (options.body instanceof FormData) {
      fetchOptions.body = options.body;
    } else if (options.body !== undefined) {
      fetchOptions.headers['Content-Type'] = 'application/json';
      fetchOptions.body = JSON.stringify(options.body);
    }
    let response;
    try {
      response = await fetch(path, fetchOptions);
    } catch (_) {
      throw new ApiError(tr('网络请求失败，请检查连接', 'Network request failed. Please check your connection.'));
    }
    if (response.status === 401 && path !== '/api/login') {
      handleUnauthorized();
      throw new ApiError(tr('登录已失效，请重新登录', 'Session expired. Please sign in again.'), 401);
    }
    const contentType = response.headers.get('content-type') || '';
    let data = null;
    if (contentType.includes('application/json')) {
      data = await response.json().catch(() => null);
    } else {
      data = await response.text().catch(() => '');
    }
    if (!response.ok) {
      const detail = data && typeof data === 'object' ? data.detail : data;
      throw new ApiError(
        detailMessage(detail) || tr(`请求失败（${response.status}）`, `Request failed (${response.status})`),
        response.status,
        detail,
      );
    }
    return data;
  }

  function handleUnauthorized() {
    stopAnalysisPolling();
    state.authenticated = false;
    state.conversation = null;
    state.result = null;
    showLogin();
    toast(tr('登录已失效，请重新登录。', 'Session expired. Please sign in again.'), 'warn');
  }

  function showLogin() {
    $('#app-screen').classList.add('hidden');
    $('#login-screen').classList.remove('hidden');
    $('#login-pass').value = '';
    closeModal();
    closeEvidenceDrawer();
    closeChatDrawer();
  }

  function showApp() {
    $('#login-screen').classList.add('hidden');
    $('#app-screen').classList.remove('hidden');
  }

  function currentMaxPapers() {
    const publicMax = num(state.config && state.config.max_papers_public, 60);
    const localMax = num(state.config && state.config.max_papers_local, 100);
    return state.health && state.health.app_env === 'local' ? localMax : publicMax;
  }

  function analyzableCount() {
    return state.papers.filter((paper) => paper.status === 'success' || paper.status === 'ocr').length;
  }

  function paperById(id) {
    return state.papers.find((paper) => Number(paper.id) === Number(id)) || null;
  }

  function resultDocuments() {
    if (state.result && Array.isArray(state.result.documents) && state.result.documents.length) {
      return state.result.documents;
    }
    return state.papers;
  }

  function resultEvidence() {
    return state.result && Array.isArray(state.result.evidence) ? state.result.evidence : [];
  }

  function resultGaps() {
    return state.result && Array.isArray(state.result.gaps) ? state.result.gaps : [];
  }

  function resultTopics() {
    return state.result && Array.isArray(state.result.topics) ? state.result.topics : [];
  }

  function evidenceById(id) {
    return resultEvidence().find((item) => item.id === id) || null;
  }

  function topicById(id) {
    return resultTopics().find((item) => item.id === id) || null;
  }

  function gapById(id) {
    return resultGaps().find((item) => item.id === id) || null;
  }

  function statusKey(status) {
    return ({
      pending: ['待解析', 'Pending'],
      parsing: ['解析中', 'Parsing'],
      success: ['解析成功', 'Parsed'],
      ocr: ['OCR 成功', 'OCR complete'],
      failed: ['失败', 'Failed'],
      metadata: ['仅元数据', 'Metadata only'],
    }[status] || [status, status]);
  }

  function statusPill(status) {
    const map = {
      pending: ['neutral', '待解析', 'Pending'],
      parsing: ['warn', '解析中', 'Parsing'],
      success: ['ok', '解析成功', 'Parsed'],
      ocr: ['blue', 'OCR 成功', 'OCR complete'],
      failed: ['err', '失败', 'Failed'],
      metadata: ['warn', '仅元数据', 'Metadata only'],
    };
    const [klass, zh, en] = map[status] || ['neutral', status, status];
    return `<span class="pill ${klass}">${esc(tr(zh, en))}</span>`;
  }

  function sourceLabel(sourceType) {
    return ({
      pdf: tr('PDF', 'PDF'),
      text: tr('粘贴文本', 'Pasted text'),
      search: tr('检索导入', 'Search import'),
    }[sourceType] || sourceType || '—');
  }

  function gapTypeIndex(gap) {
    if (Number.isInteger(Number(gap.type_index)) && Number(gap.type_index) >= 0 && Number(gap.type_index) <= 3) {
      return Number(gap.type_index);
    }
    return ({
      conclusion_conflict: 0,
      method_data: 1,
      future_work: 2,
      cross_literature: 3,
    }[gap.type] ?? 0);
  }

  function gapTypeName(index) {
    return [
      tr('结论冲突', 'Conclusion conflict'),
      tr('方法与数据缺口', 'Method/data gap'),
      tr('作者自述未来工作', 'Author-stated future work'),
      tr('跨文献空白/交叉领域', 'Cross-literature gap'),
    ][index] || tr('缺口', 'Gap');
  }

  function phaseName(phase) {
    return ({
      extract: tr('逐篇深读', 'Paper extraction'),
      gaps: tr('跨篇归并缺口', 'Gap synthesis'),
      topics: tr('生成选题', 'Topic generation'),
      finalizing: tr('完成与保存', 'Finalizing'),
    }[phase] || phase || tr('准备中', 'Preparing'));
  }

  function metricName(key) {
    return ({
      evidence: tr('证据强度', 'Evidence'),
      feasibility: tr('可行性', 'Feasibility'),
      novelty: tr('创新性', 'Novelty'),
      effort: tr('工作量可控', 'Workload control'),
      overall: tr('综合', 'Overall'),
    }[key] || key);
  }

  function showModal(title, bodyHtml, footerHtml = '') {
    const root = $('#modal-root');
    root.innerHTML = `
      <div class="modal" role="dialog" aria-modal="true">
        <div class="modal-head">
          <h3>${esc(title)}</h3>
          <button class="btn ghost small" data-action="close-modal" type="button">${esc(tr('关闭', 'Close'))}</button>
        </div>
        <div class="modal-body">${bodyHtml}</div>
        ${footerHtml ? `<div class="modal-foot">${footerHtml}</div>` : ''}
      </div>`;
    root.classList.remove('hidden');
  }

  function closeModal() {
    const root = $('#modal-root');
    if (root) {
      root.classList.add('hidden');
      root.innerHTML = '';
    }
  }

  function confirmDialog(title, message, onConfirm, confirmLabel) {
    return new Promise((resolve) => {
      showModal(title, `<p>${esc(message)}</p>`, `
        <button class="btn" data-action="close-modal" type="button">${esc(tr('取消', 'Cancel'))}</button>
        <button class="btn danger" id="modal-confirm" type="button">${esc(confirmLabel || tr('确认', 'Confirm'))}</button>`);
      $('#modal-confirm').addEventListener('click', () => {
        closeModal();
        resolve(true);
        Promise.resolve(onConfirm()).catch((error) => toast(error.message || String(error), 'error'));
      });
      $('#modal-root').addEventListener('click', (event) => {
        if (event.target === $('#modal-root') || event.target.closest('[data-action="close-modal"]')) resolve(false);
      }, { once: true });
    });
  }

  function closeEvidenceDrawer() {
    const drawer = $('#evidence-drawer');
    if (drawer) {
      drawer.classList.add('hidden');
      drawer.innerHTML = '';
    }
    state.evidence = null;
    state.evidenceSequence = [];
    state.evidenceIndex = -1;
  }

  function closeChatDrawer() {
    state.chatOpen = false;
    const drawer = $('#chat-drawer');
    if (drawer) {
      drawer.classList.add('hidden');
      drawer.innerHTML = '';
    }
    state.messages = null;
    state.chatError = '';
    state.chatPending = '';
  }

  // placeholder for main render functions; defined later
  let render = () => {};

  function savedActiveId() {
    try { return localStorage.getItem(ACTIVE_KEY) || ''; }
    catch (_) { return ''; }
  }

  function setActiveId(id) {
    try {
      if (id) localStorage.setItem(ACTIVE_KEY, String(id));
      else localStorage.removeItem(ACTIVE_KEY);
    } catch (_) { /* ignore */ }
  }

  function resetConversationState() {
    stopAnalysisPolling();
    state.conversation = null;
    state.papers = [];
    state.paperOps = {};
    state.analysis = null;
    state.result = null;
    state.messages = null;
    state.plagiarism = null;
    state.partition = null;
    state.citations = { gbt: null, apa: null, loading: false, error: '' };
    state.citationFormat = 'gbt';
    state.previewCitations = null;
    state.previewCitationsLoading = false;
    state.translation = {
      docId: null, target: 'en',
      response: null, loading: false, error: '', showOriginal: false, auto: {},
    };
    state.resultTab = 'overview';
    state.gapFilter = 'all';
    state.evidenceFilter = 'all';
    state.uploadResults = [];
    state.uploadBusy = false;
    state.uploadProgress = 0;
    state.uploadStatus = '';
    state.pasteBusy = false;
    state.searchBusy = false;
    state.searchResults = [];
    state.searchSourcesErrors = {};
    state.searchImportResults = [];
    state.step = 1;
    state.maxStep = 1;
    state.exportError = '';
    state.exportFilename = '';
    state.exportBusy = false;
    state.manualConfirmed = false;
    state.analysisError = '';
    state.chatBusy = false;
    state.chatPending = '';
    state.chatError = '';
    state.historyReview = null;
    state.plagiarismLoading = false;
    state.partitionLoading = false;
    state.partitionBusy = false;
    state.evidence = null;
    state.evidenceSequence = [];
    state.evidenceIndex = -1;
    closeEvidenceDrawer();
    closeChatDrawer();
    closeModal();
  }

  function updateMaxStep() {
    if (!state.conversation) state.maxStep = 1;
    else if (state.result) state.maxStep = 6;
    else if (state.analysis && ['queued', 'running'].includes(state.analysis.status)) state.maxStep = 4;
    else if (analyzableCount() >= 3) state.maxStep = 4;
    else if (state.papers.length >= 3 && state.papers.length <= currentMaxPapers()) state.maxStep = 3;
    else state.maxStep = 2;
  }

  function canEnterStep(step) {
    if (step === 1) return true;
    if (step === 2) return Boolean(state.conversation);
    if (step === 3) {
      return Boolean(state.conversation)
        && state.papers.length >= 3
        && state.papers.length <= currentMaxPapers();
    }
    if (step === 4) return Boolean(state.conversation) && analyzableCount() >= 3;
    if (step === 5 || step === 6) return Boolean(state.result);
    return false;
  }

  function gateReason(step) {
    if (step === 2) return tr('请先创建会话。', 'Create a conversation first.');
    if (step === 3) return tr('需要 3 篇以上文献（且不超过上限）才能进入解析。', 'At least 3 papers (within the limit) are required before parsing.');
    if (step === 4) return tr('至少需要 3 篇可分析文献。', 'At least 3 analyzable papers are required.');
    if (step === 5 || step === 6) return tr('请先完成分析并生成结果。', 'Complete the analysis first.');
    return '';
  }

  function goStep(step) {
    if (!canEnterStep(step)) {
      toast(gateReason(step), 'warn');
      return;
    }
    state.step = step;
    if (step === 4) refreshAnalysisStatus();
    if (step === 5) ensureResult().catch((error) => toast(error.message, 'error'));
    if (step === 6) loadExportPreviewDependencies();
    render();
  }

  function showLoginScreen() {
    state.authenticated = false;
    showLogin();
    applyStaticLanguage();
  }

  async function boot() {
    applyStaticLanguage();
    try {
      const session = await api('/api/session');
      if (session.authenticated) {
        await initAuthenticated();
      } else {
        showLoginScreen();
      }
    } catch (_) {
      showLoginScreen();
    }
  }

  async function initAuthenticated() {
    state.authenticated = true;
    try {
      const [health, config] = await Promise.all([
        api('/api/health'),
        api('/api/config'),
      ]);
      state.health = health;
      state.config = config;
    } catch (error) {
      toast(error.message, 'error');
    }
    showApp();
    applyStaticLanguage();
    const activeId = savedActiveId();
    if (activeId) {
      try {
        await restoreActiveConversation(activeId);
        return;
      } catch (error) {
        if (!(error instanceof ApiError) || error.statusCode !== 404) {
          toast(error.message, 'error');
        }
        setActiveId('');
      }
    }
    resetConversationState();
    render();
  }

  async function restoreActiveConversation(conversationId) {
    const conversation = await api(`/api/conversations/${encodeURIComponent(conversationId)}`);
    resetConversationState();
    state.conversation = {
      id: conversation.id,
      name: conversation.name,
      topic: conversation.topic,
      language: conversation.language,
      created_at: conversation.created_at,
      updated_at: conversation.updated_at,
    };
    setActiveId(conversationId);
    await loadPapers();
    await refreshAnalysisStatus({ loadResult: true, poll: true });
    if (state.result) state.step = 5;
    else if (state.analysis && ['queued', 'running'].includes(state.analysis.status)) state.step = 4;
    else if (state.analysis && state.analysis.status === 'failed') state.step = 4;
    else if (state.papers.length >= 3 && state.papers.length <= currentMaxPapers()) state.step = 3;
    else state.step = 2;
    updateMaxStep();
    render();
  }

  async function login(username, password) {
    const data = await api('/api/login', {
      method: 'POST',
      body: { username, password },
    });
    state.authenticated = true;
    $('#login-pass').value = '';
    await initAuthenticated();
    return data;
  }

  async function logout() {
    try {
      await api('/api/logout', { method: 'POST' });
    } catch (_) { /* best effort */ }
    stopAnalysisPolling();
    setActiveId('');
    resetConversationState();
    state.authenticated = false;
    showLoginScreen();
    toast(tr('已退出登录；当前会话临时数据已清空，对话记忆保留。', 'Signed out. Temporary session data was cleared; conversation memory is retained.'));
  }

  async function loadPapers() {
    if (!state.conversation) {
      state.papers = [];
      return;
    }
    const payload = await api(`/api/conversations/${encodeURIComponent(state.conversation.id)}/papers`);
    state.papers = Array.isArray(payload.items) ? payload.items : [];
    updateMaxStep();
    updateStatusbar();
  }

  async function ensureResult() {
    if (!state.conversation) throw new ApiError(tr('会话不存在', 'Conversation not found'), 404);
    if (state.result) return state.result;
    try {
      state.result = await api(`/api/conversations/${encodeURIComponent(state.conversation.id)}/results`);
      afterResultLoaded();
      return state.result;
    } catch (error) {
      if (error instanceof ApiError && error.statusCode === 404) {
        state.result = null;
        throw error;
      }
      throw error;
    }
  }

  function afterResultLoaded() {
    if (!state.result) return;
    if (Array.isArray(state.result.plagiarism)) state.plagiarism = state.result.plagiarism;
    if (!state.translation.docId) {
      const docs = resultDocuments();
      if (docs.length) state.translation.docId = Number(docs[0].id);
    }
    if (!state.translation.response) {
      state.translation.target = state.conversation?.language === 'en' ? 'zh' : 'en';
    }
    updateMaxStep();
    if (state.translation.docId) {
      ensureAutoTranslations(Number(state.translation.docId)).catch(() => {});
    }
    refreshConfigStatus();
  }

  function memoryPersistent() {
    const config = state.config || {};
    if (typeof config.memory_persistent === 'boolean') return config.memory_persistent;
    if (typeof config.hf_configured === 'boolean') return config.hf_configured;
    if (state.health && typeof state.health.hf_configured === 'boolean') return state.health.hf_configured;
    return true;
  }

  function storageWarningText() {
    return tr(
      '外部对话存储未配置/不可用，重启可能丢失；PDF 原文仍不保存。',
      'External conversation storage is not configured/unavailable; data may be lost after a restart. Original PDFs are still not retained.'
    );
  }

  function renderStorageWarning() {
    const element = $('#storage-warning');
    if (!element) return;
    if (state.authenticated && !memoryPersistent()) {
      element.textContent = storageWarningText();
      element.classList.remove('hidden');
    } else {
      element.textContent = '';
      element.classList.add('hidden');
    }
  }

  async function refreshConfigStatus() {
    try {
      state.config = await api('/api/config');
      renderStorageWarning();
    } catch (_) { /* keep the last known configuration */ }
  }

  function updateStatusbar() {
    if (!state.authenticated) return;
    const stepKeys = [
      ['新建会话', 'New session'], ['导入文献', 'Import'], ['解析文献', 'Parse'],
      ['分析', 'Analyze'], ['结果', 'Results'], ['导出', 'Export'],
    ];
    const hint = $('#status-hint');
    if (hint) hint.textContent = tr(`第 ${state.step} 步 · ${stepKeys[state.step - 1][0]}`, `Step ${state.step} · ${stepKeys[state.step - 1][1]}`);
    const papers = $('#status-papers');
    if (papers) papers.textContent = tr(`${state.papers.length} 篇（可分析 ${analyzableCount()}）`, `${state.papers.length} papers (${analyzableCount()} analyzable)`);
    const token = $('#status-token');
    if (token) token.textContent = `token ${state.result ? num(state.result.tokens) : (state.analysis ? num(state.analysis.tokens) : 0)}`;
    const session = $('#session-label');
    if (session) {
      session.textContent = state.conversation
        ? `${state.conversation.name || tr('未命名会话', 'Untitled')}${state.conversation.topic ? ' · ' + state.conversation.topic : ''}`
        : tr('未开始会话', 'No active session');
    }
    const langToggle = $('#lang-toggle');
    if (langToggle) langToggle.textContent = state.lang === 'zh' ? 'EN' : '中文';
  }

  async function createConversation(name, topic, language) {
    const created = await api('/api/conversations', {
      method: 'POST',
      body: { name, topic, language },
    });
    const conversation = await api(`/api/conversations/${encodeURIComponent(created.id)}`);
    resetConversationState();
    state.conversation = {
      id: conversation.id,
      name: conversation.name,
      topic: conversation.topic,
      language: conversation.language,
      created_at: conversation.created_at,
      updated_at: conversation.updated_at,
    };
    setActiveId(conversation.id);
    state.step = 2;
    state.importTab = 'file';
    await loadPapers();
    updateMaxStep();
    render();
    return conversation;
  }

  // ---- main renderer and screens ----

  function renderSteps() {
    const names = [
      ['新建会话', 'New session'], ['导入文献', 'Import'], ['解析文献', 'Parse'],
      ['分析', 'Analyze'], ['结果', 'Results'], ['导出', 'Export'],
    ];
    const nav = $('#steps');
    if (!nav) return;
    nav.innerHTML = names.map(([zh, en], index) => {
      const step = index + 1;
      const active = state.step === step;
      const done = step < state.step;
      const disabled = step > state.maxStep || !canEnterStep(step);
      return `<button class="step ${active ? 'active' : ''} ${done ? 'done' : ''}" type="button"
        data-action="goto-step" data-step="${step}" ${disabled ? 'disabled' : ''}>
        <span class="num">${done ? '✓' : step}</span><span class="label">${esc(tr(zh, en))}</span>
      </button>`;
    }).join('');
  }

  function renderApp() {
    if (!state.authenticated) return;
    updateMaxStep();
    renderSteps();
    updateStatusbar();
    renderStorageWarning();
    if (state.step === 1) renderStep1();
    else if (state.step === 2) renderStep2();
    else if (state.step === 3) renderStep3();
    else if (state.step === 4) renderStep4();
    else if (state.step === 5) renderStep5();
    else if (state.step === 6) renderStep6();
  }

  function renderStep1() {
    const language = state.conversation ? state.conversation.language : state.lang;
    $('#step-content').innerHTML = `
      <div class="welcome-hero">
        <div class="welcome-orb"></div>
        <div class="welcome-copy">
          <span class="eyebrow">${esc(tr('Research Gap Mining · 欢迎', 'Research Gap Mining · Welcome'))}</span>
          <h1>${esc(tr('你好，我是你的文献缺口挖掘助手', 'Hi, I am your research-gap mining assistant'))}</h1>
          <p>${esc(tr(
            '把一批文献交给我：我会保留页码证据，找出结论冲突、方法与数据缺口、作者自述未来工作和跨文献空白，并给出 3–5 个带证据的选题与研究设计草案。',
            'Give me a batch of papers. I will keep page-level evidence, identify conclusion conflicts, method/data gaps, author-stated future work and cross-literature gaps, then propose 3–5 evidence-backed topics with research designs.'
          ))}</p>
          <div class="feature-grid">
            <div class="feature"><b>${esc(tr('四类研究缺口', 'Four gap types'))}</b><small>${esc(tr('结论冲突 / 方法与数据 / 未来工作 / 跨文献空白', 'Conclusion conflict / method & data / future work / cross-literature'))}</small></div>
            <div class="feature"><b>${esc(tr('证据可回溯', 'Traceable evidence'))}</b><small>${esc(tr('点击证据回到原文页码并高亮原句', 'Open the exact page and highlight the original quote'))}</small></div>
            <div class="feature"><b>${esc(tr('选题可比较', 'Comparable topics'))}</b><small>${esc(tr('证据强度、可行性、创新性、工作量', 'Evidence strength, feasibility, novelty and workload'))}</small></div>
          </div>
          <div class="guide-steps">
            <div class="guide-step"><i>1</i><b>${esc(tr('新建会话', 'Create'))}</b><span>${esc(tr('填名称与主题', 'Name and topic'))}</span></div>
            <div class="guide-step"><i>2</i><b>${esc(tr('导入 3–60 篇', 'Import 3–60 papers'))}</b><span>${esc(tr('PDF / 粘贴 / 检索', 'PDF / paste / search'))}</span></div>
            <div class="guide-step"><i>3</i><b>${esc(tr('分析并导出', 'Analyze and export'))}</b><span>${esc(tr('看选题、核证据', 'Review topics and evidence'))}</span></div>
          </div>
          <button class="btn primary" type="button" data-action="focus-new-session">${esc(tr('开始新建会话 →', 'Start a new session →'))}</button>
        </div>
      </div>
      <div class="panel">
        <div class="panel-head">
          <div><h2>${esc(tr('新建分析会话', 'Create analysis session'))}</h2><p>${esc(tr('输出语言决定分析结果与 AI 对话语言；界面语言切换不会重跑结果。', 'Output language controls analysis and AI chat. Switching the interface language does not rerun results.'))}</p></div>
          <span class="badge session-only">${esc(tr('PDF/全文不保存', 'No PDF/full text retained'))}</span>
        </div>
        <div class="grid-2">
          <label class="field">${esc(tr('会话名称', 'Session name'))}
            <input id="new-name" maxlength="80" placeholder="${esc(tr('例如：AI 就业开题调研', 'e.g. AI and employment research'))}">
          </label>
          <label class="field">${esc(tr('研究主题 / 关键词', 'Research topic / keywords'))}
            <input id="new-topic" maxlength="200" placeholder="${esc(tr('例如：AI 对就业结构的影响', 'e.g. impact of AI on labor markets'))}">
          </label>
        </div>
        <label class="field">${esc(tr('输出语言', 'Output language'))}
          <select id="new-language">
            <option value="zh" ${language === 'zh' ? 'selected' : ''}>${esc(tr('简体中文', 'Simplified Chinese'))}</option>
            <option value="en" ${language === 'en' ? 'selected' : ''}>English</option>
          </select>
        </label>
        <p class="hint">${esc(tr('请勿上传涉密或未公开材料；分析会调用 DeepSeek 与云 OCR，AI 对话会把相关上下文发送至 DeepSeek。', 'Do not upload confidential or unpublished material. Analysis calls DeepSeek and cloud OCR; AI chat sends relevant context to DeepSeek.'))}</p>
        <p class="error-text hidden" id="new-error"></p>
        <div class="action-bar">
          <div class="left">${esc(tr('第 1 / 6 步', 'Step 1 / 6'))}</div>
          <div class="btn-row"><button class="btn primary" type="button" data-action="create-conversation">${esc(tr('创建会话', 'Create session'))}</button></div>
        </div>
      </div>`;
  }

  async function createConversationFromForm() {
    const name = ($('#new-name')?.value || '').trim();
    const topic = ($('#new-topic')?.value || '').trim();
    const language = $('#new-language')?.value || 'zh';
    const errorElement = $('#new-error');
    if (errorElement) errorElement.classList.add('hidden');
    if (!name || !topic) {
      if (errorElement) {
        errorElement.textContent = tr('请填写会话名称与研究主题。', 'Please fill in the session name and research topic.');
        errorElement.classList.remove('hidden');
      }
      return;
    }
    try {
      await createConversation(name, topic, language);
      toast(tr('会话已创建。请导入至少 3 篇文献。', 'Session created. Import at least 3 papers.'));
    } catch (error) {
      if (errorElement) {
        errorElement.textContent = error.message;
        errorElement.classList.remove('hidden');
      }
      toast(error.message, 'error');
    }
  }

  function paperMeta(paper) {
    const pieces = [];
    const authors = Array.isArray(paper.authors) ? paper.authors.filter(Boolean) : [];
    if (authors.length) pieces.push(authors.join('; '));
    if (paper.year) pieces.push(String(paper.year));
    if (paper.journal) pieces.push(paper.journal);
    if (paper.volume || paper.issue || paper.pages) {
      const volumeIssue = [paper.volume, paper.issue].filter(Boolean).join('(') + (paper.issue ? ')' : '');
      pieces.push([volumeIssue, paper.pages].filter(Boolean).join(': '));
    }
    if (paper.doi) pieces.push(`DOI ${paper.doi}`);
    return pieces.join(' · ');
  }

  function paperRows(includeActions) {
    if (!state.papers.length) {
      return `<div class="empty">${esc(tr('还没有文献。导入 PDF、粘贴文本，或从在线检索结果导入。', 'No papers yet. Upload PDFs, paste text, or import search results.'))}</div>`;
    }
    return state.papers.map((paper) => {
      const operation = state.paperOps[paper.id] || {};
      const isAnalyzable = paper.status === 'success' || paper.status === 'ocr';
      const meta = paperMeta(paper);
      const details = [
        sourceLabel(paper.source_type),
        paper.size_label || '',
        `${num(paper.page_count)} ${tr('页', 'pages')}`,
        isAnalyzable ? tr('可分析', 'Analyzable') : tr('不计入可分析', 'Not analyzable'),
      ].filter(Boolean).join(' · ');
      const attempts = operation.attempts != null ? ` · ${tr('尝试', 'attempts')} ${operation.attempts}` : '';
      const operationError = operation.error ? `<div class="error-text">${esc(operation.error)}</div>` : '';
      const actions = [];
      if (includeActions) {
        if (paper.status === 'failed' && paper.source_type === 'pdf') {
          actions.push(`<button class="btn small" type="button" data-action="retry-paper" data-id="${paper.id}">${esc(tr('重试', 'Retry'))}</button>`);
        }
        if (paper.status === 'failed' || paper.status === 'metadata') {
          actions.push(`<button class="btn small" type="button" data-action="supplement-paper" data-id="${paper.id}">${esc(tr('补全文', 'Add text'))}</button>`);
        }
        actions.push(`<button class="btn small danger" type="button" data-action="delete-paper" data-id="${paper.id}">${esc(tr('删除', 'Delete'))}</button>`);
      } else {
        actions.push(`<button class="btn small" type="button" data-action="delete-paper" data-id="${paper.id}">${esc(tr('移除', 'Remove'))}</button>`);
      }
      return `<div class="row">
        <div class="grow">
          <div class="name">${esc(paper.title || tr('未命名文献', 'Untitled paper'))}</div>
          <div class="meta-wrap">
            <span class="meta-line">${esc(meta || details)}</span>
            <span class="meta-line">${esc(details)}${esc(attempts)}</span>
          </div>
          ${operationError}
        </div>
        ${statusPill(paper.status)}
        <div class="actions">${actions.join('')}</div>
      </div>`;
    }).join('');
  }

  function renderUploadResults() {
    if (!state.uploadResults.length) return '';
    return `<div class="upload-results">${state.uploadResults.map((result) => `
      <div class="upload-result">
        <div class="grow">
          <div>${esc(result.filename || tr('文件', 'File'))}</div>
          <div class="meta">${result.ok ? esc(tr('已导入并完成解析', 'Imported and parsed')) : esc(result.error || tr('导入失败', 'Import failed'))}${result.attempts != null ? ` · ${esc(tr('尝试', 'attempts'))} ${result.attempts}` : ''}</div>
        </div>
        <span class="pill ${result.ok ? 'ok' : 'err'}">${esc(result.ok ? tr('成功', 'OK') : tr('失败', 'Failed'))}</span>
      </div>`).join('')}</div>`;
  }

  function renderImportPane() {
    const pane = $('#import-pane');
    if (!pane) return;
    $$('.tabs [data-action="import-tab"]').forEach((button) => {
      button.classList.toggle('active', button.dataset.tab === state.importTab);
    });
    if (state.importTab === 'file') {
      pane.innerHTML = `
        <div class="upload-box" id="upload-box">
          <p class="muted" style="margin-top:0">${esc(tr('选择一个或多个 PDF（每篇 ≤50MB、≤200 页）。上传后会立即校验并解析。', 'Choose one or more PDFs (≤50MB and ≤200 pages each). Files are validated and parsed immediately.'))}</p>
          <input id="file-input" type="file" accept=".pdf,application/pdf" multiple class="hidden">
          <button class="btn primary" type="button" data-action="pick-files" ${state.uploadBusy ? 'disabled' : ''}>${esc(tr('选择 PDF 文件', 'Choose PDF files'))}</button>
          <p class="hint">${esc(tr('仅接受 PDF；Word/CAJ/图片请先转为 PDF 或粘贴文本。', 'PDF only. Convert Word/CAJ/images to PDF or paste text.'))}</p>
        </div>
        ${state.uploadBusy ? `<div class="upload-status">
          <div class="progress"><i id="upload-progress-fill" style="width:${state.uploadProgress}%"></i></div>
          <p class="hint" id="upload-status-text">${esc(state.uploadStatus || tr('上传/解析中…', 'Uploading / parsing…'))}</p>
        </div>` : ''}
        ${renderUploadResults()}`;
    } else if (state.importTab === 'paste') {
      pane.innerHTML = `
        <label class="field">${esc(tr('标题（可选）', 'Title (optional)'))}
          <input id="paste-title" maxlength="300" placeholder="${esc(tr('例如：一篇未发表的手稿', 'e.g. an unpublished manuscript'))}">
        </label>
        <label class="field">${esc(tr('正文', 'Text'))}
          <textarea id="paste-text" placeholder="${esc(tr('粘贴摘要或全文；按空行分段，页码视为段落。', 'Paste an abstract or full text. Blank lines separate paragraphs.'))}"></textarea>
        </label>
        <button class="btn primary" type="button" data-action="add-paste" ${state.pasteBusy ? 'disabled' : ''}>${esc(tr(state.pasteBusy ? '保存中…' : '加入文献', state.pasteBusy ? 'Saving…' : 'Add paper'))}</button>`;
    } else {
      const errors = Object.entries(state.searchSourcesErrors || {});
      pane.innerHTML = `
        <div class="grid-2">
          <label class="field">${esc(tr('关键词 / DOI / 标题', 'Keyword / DOI / title'))}
            <input id="search-query" maxlength="500" value="${esc(state.searchQuery)}" placeholder="${esc(tr('例如：生成式人工智能 就业', 'e.g. generative AI employment'))}">
          </label>
          <label class="field">${esc(tr('检索类型', 'Search type'))}
            <select id="search-kind">
              <option value="keyword" ${state.searchKind === 'keyword' ? 'selected' : ''}>${esc(tr('关键词', 'Keyword'))}</option>
              <option value="doi" ${state.searchKind === 'doi' ? 'selected' : ''}>DOI</option>
              <option value="title" ${state.searchKind === 'title' ? 'selected' : ''}>${esc(tr('标题', 'Title'))}</option>
            </select>
          </label>
        </div>
        <p class="hint">${esc(tr('五个开放学术源：OpenAlex / Crossref / Semantic Scholar / arXiv / PubMed。只下载开放获取 PDF，不接 CNKI / Google Scholar，不绕过付费墙。', 'Five open sources: OpenAlex / Crossref / Semantic Scholar / arXiv / PubMed. Only OA PDFs are downloaded; CNKI and Google Scholar are not supported.'))}</p>
        <button class="btn primary" type="button" data-action="search-papers" ${state.searchBusy ? 'disabled' : ''}>${esc(tr(state.searchBusy ? '检索中…' : '开始检索', state.searchBusy ? 'Searching…' : 'Search'))}</button>
        ${errors.length ? `<div class="warning-box">${errors.map(([source, message]) => `${esc(source)}: ${esc(message)}`).join('<br>')}</div>` : ''}
        <div id="search-results" style="margin-top:12px">${renderSearchResults()}</div>`;
    }
  }

  function importSearchResultsHtml() {
    if (!state.searchImportResults.length) return '';
    return `<div class="upload-results">${state.searchImportResults.map((item) => `<div class="upload-result"><div class="grow"><div>${esc(item.title || '')}</div><div class="meta">${esc(item.error || item.message || (item.ok ? tr('已导入', 'Imported') : tr('失败', 'Failed')))}</div></div><span class="pill ${item.ok ? 'ok' : 'err'}">${esc(item.ok ? tr('成功', 'OK') : tr('失败', 'Failed'))}</span></div>`).join('')}</div>`;
  }

  function renderSearchResults() {
    if (!state.searchResults.length) {
      return `<div class="empty">${esc(tr('尚无检索结果。输入关键词、DOI 或标题后开始检索。', 'No search results. Enter a keyword, DOI or title to begin.'))}</div>${importSearchResultsHtml()}`;
    }
    const rows = state.searchResults.map((result, index) => {
      const authors = Array.isArray(result.authors) ? result.authors.join('; ') : (result.authors || '');
      const link = safeHttpUrl(result.url);
      const oa = safeHttpUrl(result.oa_pdf_url);
      return `<div class="row">
        <input type="checkbox" data-search-pick="${index}" aria-label="${esc(tr('选择', 'Select'))}">
        <div class="grow">
          <div class="name">${esc(result.title || tr('未命名', 'Untitled'))}</div>
          <div class="meta">${esc(authors)}${result.year ? ' · ' + esc(result.year) : ''}${result.journal ? ' · ' + esc(result.journal) : ''} · ${esc(result.source || '')}</div>
          <div class="meta-wrap">
            <span class="pill ${oa ? 'ok' : 'warn'}">${esc(oa ? tr('OA PDF 可下载', 'OA PDF available') : tr('无 OA，仅元数据', 'No OA, metadata only'))}</span>
            ${link ? `<a class="source-link" href="${esc(link)}" target="_blank" rel="noopener noreferrer">${esc(tr('来源链接', 'Source link'))}</a>` : ''}
            ${result.doi ? `<span class="muted-small">DOI ${esc(result.doi)}</span>` : ''}
          </div>
        </div>
      </div>`;
    }).join('');
    return `${rows}<div class="btn-row" style="margin-top:10px"><button class="btn primary small" type="button" data-action="import-search">${esc(tr('导入勾选结果', 'Import selected'))}</button></div>${importSearchResultsHtml()}`;
  }

  function renderStep2() {
    updateMaxStep();
    const count = state.papers.length;
    const max = currentMaxPapers();
    const gate = count >= 3 && count <= max;
    $('#step-content').innerHTML = `
      <div class="panel">
        <div class="panel-head">
          <div><h2>${esc(tr('导入文献', 'Import papers'))}</h2><p>${esc(tr('支持 PDF 多选、粘贴文本和在线检索。解析与 OCR 在上传后立即进行；失败文献可在下一步重试或补录。', 'Upload multiple PDFs, paste text, or import search results. Parsing and OCR run immediately after import; failures can be retried or completed in the next step.'))}</p></div>
          <span class="pill ${gate ? 'ok' : 'warn'}">${esc(tr(`${count} / ${max} 篇`, `${count} / ${max} papers`))}</span>
        </div>
        <div class="tabs">
          <button class="tab ${state.importTab === 'file' ? 'active' : ''}" type="button" data-action="import-tab" data-tab="file">${esc(tr('本地 PDF', 'Local PDF'))}</button>
          <button class="tab ${state.importTab === 'paste' ? 'active' : ''}" type="button" data-action="import-tab" data-tab="paste">${esc(tr('粘贴文本', 'Paste text'))}</button>
          <button class="tab ${state.importTab === 'search' ? 'active' : ''}" type="button" data-action="import-tab" data-tab="search">${esc(tr('在线检索', 'Online search'))}</button>
        </div>
        <div id="import-pane"></div>
        <div class="action-bar">
          <div class="left">${esc(tr(`第 2 / 6 步 · ${gate ? '已达到解析条件' : '至少 3 篇、最多 ' + max + ' 篇'}`, `Step 2 / 6 · ${gate ? 'Ready to parse' : 'Requires 3–' + max + ' papers'}`))}</div>
          <div class="btn-row">
            <button class="btn" type="button" data-action="goto-step" data-step="1">${esc(tr('上一步', 'Back'))}</button>
            <button class="btn primary" type="button" data-action="goto-step" data-step="3" ${gate ? '' : 'disabled'}>${esc(tr('进入解析', 'Review parsing'))}</button>
          </div>
        </div>
      </div>
      <div class="panel">
        <div class="panel-head">
          <div><h2>${esc(tr('文献清单', 'Paper list'))}</h2><p>${esc(tr(`可分析 ${analyzableCount()} 篇；状态和元数据来自服务器。`, `${analyzableCount()} analyzable; status and metadata come from the server.`))}</p></div>
        </div>
        <div class="list">${paperRows(false)}</div>
      </div>`;
    renderImportPane();
    renderSteps();
    updateStatusbar();
  }

  function renderStep3() {
    updateMaxStep();
    const gate = analyzableCount() >= 3;
    const failed = state.papers.filter((paper) => paper.status === 'failed' || paper.status === 'metadata');
    $('#step-content').innerHTML = `
      <div class="panel">
        <div class="panel-head">
          <div><h2>${esc(tr('解析文献', 'Parsing status'))}</h2><p>${esc(tr('导入时已完成 PyMuPDF 抽取与必要的 OCR。扫描件会标记 OCR；失败文献可重试或粘贴全文补录，保留原文献 ID。', 'PyMuPDF extraction and necessary OCR are completed at import time. Scanned pages are marked OCR; failed papers can be retried or supplemented with text while keeping the same paper ID.'))}</p></div>
          <span class="pill ${gate ? 'ok' : 'warn'}">${esc(tr(`可分析 ${analyzableCount()} 篇`, `${analyzableCount()} analyzable`))}</span>
        </div>
        ${failed.length ? `<div class="warning-box">${esc(tr(`有 ${failed.length} 篇文献未进入可分析状态；请重试或补全文。`, `${failed.length} paper(s) are not analyzable. Retry or add text.`))}</div>` : ''}
        <div class="list">${paperRows(true)}</div>
        <div class="action-bar">
          <div class="left">${esc(tr(gate ? '已达到进入分析条件' : '至少 3 篇可分析文献', gate ? 'Ready for analysis' : 'At least 3 analyzable papers required'))}</div>
          <div class="btn-row">
            <button class="btn" type="button" data-action="goto-step" data-step="2">${esc(tr('上一步', 'Back'))}</button>
            <button class="btn primary" type="button" data-action="goto-step" data-step="4" ${gate ? '' : 'disabled'}>${esc(tr('进入分析', 'Go to analysis'))}</button>
          </div>
        </div>
      </div>`;
    renderSteps();
    updateStatusbar();
  }

  // ---- import actions ----

  function rememberImportDrafts() {
    const query = $('#search-query');
    const kind = $('#search-kind');
    if (query) state.searchQuery = query.value;
    if (kind) state.searchKind = kind.value;
  }

  function chooseFiles() {
    $('#file-input')?.click();
  }

  async function uploadPdfFiles(fileList) {
    if (state.uploadBusy || !state.conversation) return;
    const files = Array.from(fileList || []);
    if (!files.length) return;
    const max = currentMaxPapers();
    const invalid = [];
    const valid = [];
    for (const file of files) {
      if (!file.name.toLowerCase().endsWith('.pdf')) {
        invalid.push({ filename: file.name, ok: false, error: tr('仅支持 PDF（.pdf）', 'Only PDF files are supported') });
      } else if (file.size > 50 * 1024 * 1024) {
        invalid.push({ filename: file.name, ok: false, error: tr('文件超过 50MB', 'File exceeds 50MB') });
      } else {
        valid.push(file);
      }
    }
    if (state.papers.length + valid.length > max) {
      toast(tr(`本次最多还能导入 ${Math.max(0, max - state.papers.length)} 篇。`, `You can import at most ${Math.max(0, max - state.papers.length)} more paper(s).`), 'warn');
      return;
    }
    if (!valid.length) {
      state.uploadResults = invalid;
      renderStep2();
      if (invalid.length) toast(invalid[0].error, 'warn');
      return;
    }

    state.uploadBusy = true;
    state.uploadProgress = 0;
    state.uploadStatus = tr('准备上传…', 'Preparing upload…');
    state.uploadResults = invalid;
    renderStep2();
    const form = new FormData();
    valid.forEach((file) => form.append('files', file, file.name));
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `/api/conversations/${encodeURIComponent(state.conversation.id)}/papers`);
    xhr.withCredentials = true;
    xhr.upload.onprogress = (event) => {
      if (!event.lengthComputable) return;
      state.uploadProgress = Math.max(1, Math.min(99, Math.round((event.loaded / event.total) * 100)));
      const fill = $('#upload-progress-fill');
      const text = $('#upload-status-text');
      if (fill) fill.style.width = `${state.uploadProgress}%`;
      if (text) text.textContent = tr(`上传中 ${state.uploadProgress}%…`, `Uploading ${state.uploadProgress}%…`);
    };
    xhr.onload = async () => {
      state.uploadProgress = 100;
      state.uploadBusy = false;
      state.uploadStatus = '';
      let payload = null;
      try { payload = JSON.parse(xhr.responseText || '{}'); } catch (_) { payload = null; }
      if (xhr.status === 401) {
        handleUnauthorized();
        return;
      }
      if (xhr.status < 200 || xhr.status >= 300) {
        const detail = payload && payload.detail;
        state.uploadResults = [...invalid, { filename: '', ok: false, error: detailMessage(detail) || tr('上传失败', 'Upload failed') }];
        try { await loadPapers(); } catch (_) { /* ignore */ }
        renderStep2();
        toast(detailMessage(detail) || tr('上传失败', 'Upload failed'), 'error');
        return;
      }
      const results = Array.isArray(payload && payload.results) ? payload.results : [];
      state.uploadResults = [...invalid, ...results];
      results.forEach((result) => {
        const document = result && result.document;
        if (document && document.id != null) {
          state.paperOps[document.id] = {
            attempts: result.attempts,
            error: result.ok ? '' : (result.error || ''),
          };
        }
      });
      try { await loadPapers(); } catch (error) { toast(error.message, 'error'); }
      state.uploadBusy = false;
      if (state.step === 2) renderStep2();
      const success = results.filter((result) => result.ok).length;
      const failed = results.length - success;
      if (success) toast(tr(`成功导入 ${success} 篇${failed ? `，失败 ${failed} 篇` : ''}。`, `Imported ${success} paper(s)${failed ? `, ${failed} failed` : ''}.`), failed ? 'warn' : '');
      else if (failed) toast(tr('没有 PDF 导入成功，请查看失败原因。', 'No PDF was imported. Check the errors.'), 'error');
    };
    xhr.onerror = async () => {
      state.uploadBusy = false;
      state.uploadStatus = '';
      state.uploadResults = [...invalid, { filename: '', ok: false, error: tr('网络错误，上传失败', 'Network error while uploading') }];
      renderStep2();
      toast(tr('网络错误，上传失败。', 'Network error while uploading.'), 'error');
    };
    xhr.send(form);
  }

  async function addPasteAndRefresh() {
    if (!state.conversation || state.pasteBusy) return;
    const title = ($('#paste-title')?.value || '').trim();
    const text = ($('#paste-text')?.value || '').trim();
    if (!text) {
      toast(tr('请粘贴正文。', 'Please paste some text.'), 'warn');
      return;
    }
    const button = $('[data-action="add-paste"]');
    state.pasteBusy = true;
    if (button) {
      button.disabled = true;
      button.textContent = tr('保存中…', 'Saving…');
    }
    try {
      await api(`/api/conversations/${encodeURIComponent(state.conversation.id)}/text`, {
        method: 'POST',
        body: { title: title || null, text },
      });
      state.pasteBusy = false;
      await loadPapers();
      updateMaxStep();
      renderStep2();
      toast(tr('粘贴文本已按段落计入文献。', 'Pasted text was added as a paper.'));
    } catch (error) {
      state.pasteBusy = false;
      if (button) {
        button.disabled = false;
        button.textContent = tr('加入文献', 'Add paper');
      }
      toast(error.message, 'error');
    }
  }

  async function runAcademicSearch() {
    if (!state.conversation || state.searchBusy) return;
    rememberImportDrafts();
    const query = (state.searchQuery || '').trim();
    if (!query) {
      toast(tr('请输入关键词、DOI 或标题。', 'Enter a keyword, DOI or title.'), 'warn');
      return;
    }
    state.searchBusy = true;
    state.searchImportResults = [];
    renderStep2();
    try {
      const data = await api(`/api/conversations/${encodeURIComponent(state.conversation.id)}/search`, {
        method: 'POST',
        body: { query, kind: state.searchKind, limit: 20 },
      });
      state.searchResults = Array.isArray(data.items) ? data.items : [];
      state.searchSourcesErrors = data.sources_errors || {};
      state.searchBusy = false;
      if (state.step === 2 && state.importTab === 'search') renderStep2();
      if (!state.searchResults.length) toast(tr('没有检索到结果，请调整检索词。', 'No results. Try another query.'), 'warn');
    } catch (error) {
      state.searchBusy = false;
      if (state.step === 2) renderStep2();
      toast(error.message, 'error');
    }
  }

  async function importSelectedSearchResults() {
    if (!state.conversation) return;
    const selected = $$('[data-search-pick]:checked')
      .map((checkbox) => state.searchResults[Number(checkbox.dataset.searchPick)])
      .filter(Boolean);
    if (!selected.length) {
      toast(tr('请先勾选检索结果。', 'Select at least one result.'), 'warn');
      return;
    }
    const button = $('[data-action="import-search"]');
    if (button) {
      button.disabled = true;
      button.textContent = tr('导入中…', 'Importing…');
    }
    try {
      const data = await api(`/api/conversations/${encodeURIComponent(state.conversation.id)}/search/import`, {
        method: 'POST',
        body: { items: selected },
      });
      state.searchImportResults = Array.isArray(data.results) ? data.results : [];
      state.searchImportResults.forEach((result) => {
        const document = result && result.document;
        if (document && document.id != null) {
          state.paperOps[document.id] = { attempts: result.attempts, error: result.error || '' };
        }
      });
      state.searchResults = [];
      await loadPapers();
      updateMaxStep();
      renderStep2();
      const okCount = state.searchImportResults.filter((item) => item.ok).length;
      toast(tr(`检索结果导入完成：成功 ${okCount} 条。`, `Search import complete: ${okCount} successful.`), okCount ? '' : 'warn');
    } catch (error) {
      toast(error.message, 'error');
      if (button) {
        button.disabled = false;
        button.textContent = tr('导入勾选结果', 'Import selected');
      }
      renderStep2();
    }
  }

  async function deletePaper(paperId) {
    if (!state.conversation) return;
    const paper = paperById(paperId);
    const message = tr(
      `删除《${paper?.title || ''}》及其解析文本？该操作不可恢复。已有分析结果不会自动重算。`,
      `Delete “${paper?.title || ''}” and its parsed text? This cannot be undone. Existing analysis results will not be recalculated.`
    );
    await confirmDialog(tr('删除文献', 'Delete paper'), message, async () => {
      try {
        await api(`/api/conversations/${encodeURIComponent(state.conversation.id)}/papers/${paperId}`, { method: 'DELETE' });
        delete state.paperOps[paperId];
        await loadPapers();
        updateMaxStep();
        if (state.step === 3 && analyzableCount() < 3) state.step = 2;
        if (state.step === 3) renderStep3();
        else if (state.step === 2) renderStep2();
        else render();
        toast(tr('文献已删除。', 'Paper deleted.'));
      } catch (error) {
        toast(error.message, 'error');
      }
    }, tr('删除', 'Delete'));
  }

  async function retryPaper(paperId) {
    if (!state.conversation) return;
    const button = $(`[data-action="retry-paper"][data-id="${paperId}"]`);
    if (button) {
      button.disabled = true;
      button.textContent = tr('重试中…', 'Retrying…');
    }
    try {
      const data = await api(`/api/conversations/${encodeURIComponent(state.conversation.id)}/papers/${paperId}/retry`, { method: 'POST' });
      state.paperOps[paperId] = { attempts: data.attempts, error: data.error || '' };
      await loadPapers();
      updateMaxStep();
      renderStep3();
      toast(data.ok ? tr('解析成功。', 'Parsing succeeded.') : (data.error || tr('仍解析失败。', 'Still failed.')), data.ok ? '' : 'error');
    } catch (error) {
      state.paperOps[paperId] = { ...(state.paperOps[paperId] || {}), error: error.message };
      renderStep3();
      toast(error.message, 'error');
    }
  }

  function openSupplementModal(paperId) {
    const paper = paperById(paperId);
    if (!paper) return;
    showModal(tr('粘贴全文补录', 'Add full text'), `
      <p class="muted">${esc(tr(`为《${paper.title}》补录全文；保留原文献 ID 与标题，并转为可分析。`, `Add full text for “${paper.title}”. The paper ID and title are preserved, and the paper becomes analyzable.`))}</p>
      <label class="field">${esc(tr('正文', 'Text'))}<textarea id="supplement-text" placeholder="${esc(tr('按空行分段。', 'Separate paragraphs with blank lines.'))}"></textarea></label>
      <p class="error-text hidden" id="supplement-error"></p>`,
      `<button class="btn" type="button" data-action="close-modal">${esc(tr('取消', 'Cancel'))}</button>
       <button class="btn primary" type="button" id="supplement-save">${esc(tr('保存并转为可分析', 'Save and make analyzable'))}</button>`);
    $('#supplement-save').addEventListener('click', async () => {
      const text = ($('#supplement-text')?.value || '').trim();
      const errorElement = $('#supplement-error');
      if (!text) {
        if (errorElement) {
          errorElement.textContent = tr('请粘贴正文。', 'Please paste text.');
          errorElement.classList.remove('hidden');
        }
        return;
      }
      const button = $('#supplement-save');
      if (button) { button.disabled = true; button.textContent = tr('保存中…', 'Saving…'); }
      try {
        const data = await api(`/api/conversations/${encodeURIComponent(state.conversation.id)}/papers/${paperId}/text`, {
          method: 'POST',
          body: { text },
        });
        closeModal();
        await loadPapers();
        updateMaxStep();
        renderStep3();
        toast(tr('补录成功，文献已转为可分析。', 'Full text saved. The paper is now analyzable.'));
      } catch (error) {
        if (errorElement) {
          errorElement.textContent = error.message;
          errorElement.classList.remove('hidden');
        }
        if (button) { button.disabled = false; button.textContent = tr('保存并转为可分析', 'Save and make analyzable'); }
      }
    });
  }

  // ---- analysis ----

  function stopAnalysisPolling() {
    if (state.pollTimer) {
      clearInterval(state.pollTimer);
      state.pollTimer = null;
    }
    state.pollBusy = false;
  }

  function startAnalysisPolling() {
    if (state.pollTimer) return;
    state.pollTimer = setInterval(() => {
      refreshAnalysisStatus({ poll: true }).catch(() => {});
    }, 2000);
  }

  async function refreshAnalysisStatus(options = {}) {
    if (!state.conversation) return null;
    if (state.pollBusy && options.poll) return state.analysis;
    state.pollBusy = true;
    try {
      const status = await api(`/api/conversations/${encodeURIComponent(state.conversation.id)}/analysis`);
      state.analysis = status;
      if (status.status !== 'failed') state.analysisError = '';
      if (status.status === 'completed') {
        stopAnalysisPolling();
        if (options.loadResult || !state.result) {
          try {
            state.result = await api(`/api/conversations/${encodeURIComponent(state.conversation.id)}/results`);
            afterResultLoaded();
          } catch (error) {
            if (!(error instanceof ApiError) || error.statusCode !== 404) throw error;
          }
        }
        updateMaxStep();
        updateStatusbar();
        if (state.step === 4) renderStep4();
        else if (state.step === 5) renderStep5();
      } else if (status.status === 'failed') {
        stopAnalysisPolling();
        state.analysisError = status.error || tr('分析失败，请重试。', 'Analysis failed. Please retry.');
        updateStatusbar();
        if (state.step === 4) renderStep4();
      } else if (status.status === 'queued' || status.status === 'running') {
        startAnalysisPolling();
        updateStatusbar();
        if (state.step === 4) renderStep4();
      } else {
        stopAnalysisPolling();
        updateStatusbar();
      }
      return status;
    } finally {
      state.pollBusy = false;
    }
  }

  async function startAnalysis() {
    if (!state.conversation || !canEnterStep(4)) return;
    if (state.analysis && ['queued', 'running'].includes(state.analysis.status)) return;
    state.analysisError = '';
    try {
      const status = await api(`/api/conversations/${encodeURIComponent(state.conversation.id)}/analysis`, { method: 'POST' });
      state.analysis = status;
      updateMaxStep();
      state.step = 4;
      startAnalysisPolling();
      render();
      toast(tr('分析任务已启动。', 'Analysis started.'));
    } catch (error) {
      state.analysisError = error.message;
      if (error instanceof ApiError && error.statusCode === 503) {
        showModal(tr('分析不可用', 'Analysis unavailable'), `<p>${esc(error.message)}</p>`, `<button class="btn primary" data-action="close-modal">${esc(tr('知道了', 'OK'))}</button>`);
      } else {
        toast(error.message, 'error');
      }
      if (state.step === 4) renderStep4();
    }
  }

  function analysisProgress(status) {
    if (!status) return 0;
    if (status.status === 'completed') return 100;
    if (status.status === 'queued') return 2;
    const phase = status.phase || 'extract';
    if (phase === 'extract') {
      const total = Math.max(1, num(status.total));
      return Math.min(72, Math.round(8 + (num(status.completed) / total) * 62));
    }
    if (phase === 'gaps') return 76;
    if (phase === 'topics') return 86;
    if (phase === 'finalizing') return 95;
    return status.status === 'failed' ? 0 : 5;
  }

  function analysisStageRows(status) {
    const phases = [
      ['extract', tr('逐篇深读', 'Paper extraction'), tr('抽取研究问题、方法、数据、结论与证据', 'Extract questions, methods, data, conclusions and evidence')],
      ['gaps', tr('缺口归并', 'Gap synthesis'), tr('跨篇校验四类研究缺口', 'Validate four research-gap types across papers')],
      ['topics', tr('选题与设计', 'Topics and design'), tr('生成并校验 3–5 个带证据选题', 'Generate and validate 3–5 evidence-backed topics')],
      ['finalizing', tr('保存结果', 'Save results'), tr('写入对话记忆结果快照', 'Persist the analysis result snapshot')],
    ];
    const order = { extract: 0, gaps: 1, topics: 2, finalizing: 3 };
    const current = status && status.status === 'completed' ? 4 : (order[status?.phase] ?? 0);
    return phases.map(([key, name, detail], index) => {
      const done = status && status.status === 'completed' ? true : index < current;
      const active = status && ['queued', 'running'].includes(status.status) && index === current;
      const value = key === 'extract'
        ? `${num(status?.completed)} / ${num(status?.total)}`
        : (done ? tr('完成', 'Done') : active ? tr('进行中', 'Running') : '—');
      const width = done ? 100 : active ? (key === 'extract' ? Math.max(4, Math.min(99, Math.round((num(status?.completed) / Math.max(1, num(status?.total))) * 100))) : 55) : 0;
      return `<div class="stage ${done ? 'done' : ''} ${active ? 'active' : ''}">
        <span class="dotmark">${done ? '✓' : active ? '…' : index + 1}</span>
        <span class="stage-name">${esc(name)}<br><span class="muted-small">${esc(detail)}</span></span>
        <span class="grow"><i style="width:${width}%"></i></span>
        <span class="val">${esc(value)}</span>
      </div>`;
    }).join('');
  }

  function renderStep4() {
    updateMaxStep();
    const status = state.analysis;
    const active = Boolean(status && ['queued', 'running'].includes(status.status));
    const completed = Boolean(status && status.status === 'completed');
    const failed = Boolean(status && status.status === 'failed');
    const resultReady = Boolean(state.result);
    const progress = analysisProgress(status);
    const total = num(status?.total, analyzableCount());
    const completedCount = num(status?.completed, 0);
    const language = state.conversation?.language || 'zh';
    $('#step-content').innerHTML = `
      <div class="panel">
        <div class="panel-head">
          <div><h2>${esc(tr('分析文献', 'Analyze papers'))}</h2><p>${esc(tr('分析在服务端后台执行；关闭页面后重新进入仍可查询同一进程内的任务。', 'Analysis runs on the server. You can leave the page and reopen it to check the same in-process job.'))}</p></div>
          <span class="pill ${completed ? 'ok' : active ? 'warn' : failed ? 'err' : 'neutral'}">${esc(completed ? tr('已完成', 'Completed') : active ? tr('进行中', 'Running') : failed ? tr('失败', 'Failed') : tr('未开始', 'Not started'))}</span>
        </div>
        ${state.analysisError || (failed && status?.error) ? `<div class="warning-box">${esc(state.analysisError || status?.error || '')}</div>` : ''}
        <div class="analysis-hero">
          ${scoreRing(progress, tr('总进度', 'Progress'), true)}
          <div class="grid-4" style="flex:1; min-width:280px">
            <div class="stat"><div class="k">${esc(tr('可分析文献', 'Analyzable papers'))}</div><div class="v">${analyzableCount()} <small>${esc(tr('篇', 'papers'))}</small></div></div>
            <div class="stat"><div class="k">${esc(tr('完成 / 总数', 'Completed / total'))}</div><div class="v">${completedCount} / ${total}</div></div>
            <div class="stat"><div class="k">${esc(tr('当前篇名', 'Current paper'))}</div><div class="v" style="font-size:15px;line-height:1.4">${esc(status?.current_title || tr('—', '—'))}</div></div>
            <div class="stat"><div class="k">Token</div><div class="v">${num(status?.tokens, 0)}</div></div>
          </div>
        </div>
        <div class="viz-grid">
          <div class="chart-card"><h3>${esc(tr('分析阶段', 'Analysis phases'))}</h3><div class="stage-list">${analysisStageRows(status)}</div></div>
          <div class="chart-card">
            <h3>${esc(tr('输出', 'Output'))}</h3>
            ${resultReady ? `<div class="grid-4">
              <div class="stat"><div class="k">${esc(tr('缺口', 'Gaps'))}</div><div class="v">${resultGaps().length}</div></div>
              <div class="stat"><div class="k">${esc(tr('选题', 'Topics'))}</div><div class="v">${resultTopics().length}</div></div>
              <div class="stat"><div class="k">${esc(tr('证据', 'Evidence'))}</div><div class="v">${resultEvidence().length}</div></div>
              <div class="stat"><div class="k">${esc(tr('语言', 'Language'))}</div><div class="v" style="font-size:17px">${esc(language === 'zh' ? tr('简体中文', 'Chinese') : 'English')}</div></div>
            </div>` : `<div class="empty">${esc(tr('分析完成后展示缺口、选题与证据数量。', 'Gap, topic and evidence counts appear after analysis completes.'))}</div>`}
            <p class="hint">${esc(tr('限额：单账号同时 1 个任务；每日最多 3 次完整分析。', 'Limits: one active analysis per account; up to 3 complete analyses per day.'))}</p>
          </div>
        </div>
        <div class="action-bar">
          <div class="left">${esc(tr(active ? `当前阶段：${phaseName(status?.phase)}` : completed ? '分析完成' : failed ? '分析失败，可重试' : '准备开始分析', active ? `Current phase: ${phaseName(status?.phase)}` : completed ? 'Analysis complete' : failed ? 'Analysis failed; you can retry' : 'Ready to analyze'))}</div>
          <div class="btn-row">
            <button class="btn" type="button" data-action="goto-step" data-step="3">${esc(tr('上一步', 'Back'))}</button>
            <button class="btn primary" type="button" data-action="start-analysis" ${active ? 'disabled' : ''}>${esc(tr(resultReady ? '重新分析' : '开始分析', resultReady ? 'Analyze again' : 'Start analysis'))}</button>
            <button class="btn primary" type="button" data-action="goto-step" data-step="5" ${resultReady ? '' : 'disabled'}>${esc(tr('查看结果', 'View results'))}</button>
          </div>
        </div>
      </div>`;
    renderSteps();
    updateStatusbar();
  }

  // ---- result rendering ----

  function donutChart(segments, centerLabel) {
    const total = segments.reduce((sum, item) => sum + item.value, 0);
    if (!total) return `<div class="empty">${esc(tr('本次没有可展示的缺口。', 'No gaps to display.'))}</div>`;
    let accumulator = 0;
    const stops = segments.map((segment) => {
      const start = (accumulator / total) * 360;
      accumulator += segment.value;
      const end = (accumulator / total) * 360;
      return `${segment.color} ${start}deg ${end}deg`;
    }).join(', ');
    return `<div class="donut" style="background: conic-gradient(${stops})"><div class="donut-hole"><b>${total}</b><span>${esc(centerLabel)}</span></div></div>`;
  }

  function legendRows(segments) {
    const total = segments.reduce((sum, item) => sum + item.value, 0) || 1;
    return segments.map((segment) => `<div class="legend-row"><i style="background:${segment.color}"></i>${esc(segment.label)}<b>${segment.value} · ${Math.round(segment.value / total * 100)}%</b></div>`).join('');
  }

  function barList(items) {
    return `<div class="bar-list">${items.map((item) => `
      <div class="bar-row"><span title="${esc(item.label)}">${esc(item.label)}</span>
        <div class="bar-track"><div class="bar-fill ${item.cls || ''}" style="width:${Math.max(0, Math.min(100, num(item.value)))}%"></div></div>
        <b style="color:var(--ink);font-size:11px;text-align:right">${esc(item.display !== undefined ? item.display : item.value)}</b>
      </div>`).join('')}</div>`;
  }

  function scoreRing(value, label, large = false) {
    const safe = Math.max(0, Math.min(100, Math.round(num(value))));
    const deg = safe * 3.6;
    return `<div class="score-ring ${large ? 'large' : ''}" style="background: conic-gradient(from -90deg, #22d3ee 0deg, #a78bfa ${deg}deg, rgba(255,255,255,.08) ${deg}deg)">
      <div class="inner"><b>${safe}</b><span>${esc(label)}</span></div>
    </div>`;
  }

  function radarChart(metrics, id) {
    const labels = [metricName('evidence'), metricName('feasibility'), metricName('novelty'), metricName('effort')];
    const values = [num(metrics?.evidence), num(metrics?.feasibility), num(metrics?.novelty), num(metrics?.effort)];
    const cx = 100, cy = 104, radius = 68;
    const point = (index, ratio) => {
      const angle = (-90 + index * 90) * Math.PI / 180;
      return [cx + Math.cos(angle) * radius * ratio, cy + Math.sin(angle) * radius * ratio];
    };
    const rings = [0.25, 0.5, 0.75, 1].map((ratio) => {
      const points = labels.map((_, index) => point(index, ratio).map((n) => n.toFixed(1)).join(',')).join(' ');
      return `<polygon points="${points}" fill="none" stroke="rgba(255,255,255,.12)" stroke-width="1"/>`;
    }).join('');
    const axes = labels.map((_, index) => {
      const [x, y] = point(index, 1);
      return `<line x1="${cx}" y1="${cy}" x2="${x.toFixed(1)}" y2="${y.toFixed(1)}" stroke="rgba(255,255,255,.1)"/>`;
    }).join('');
    const polygon = labels.map((_, index) => point(index, values[index] / 100).map((n) => n.toFixed(1)).join(',')).join(' ');
    const dots = labels.map((_, index) => {
      const [x, y] = point(index, values[index] / 100);
      return `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="3.2" fill="#22d3ee" stroke="#06101f" stroke-width="1.5"/>`;
    }).join('');
    const texts = labels.map((label, index) => {
      const [x, y] = point(index, 1.26);
      return `<text x="${x.toFixed(1)}" y="${y.toFixed(1)}" fill="#93a4bd" font-size="10" text-anchor="middle" dominant-baseline="middle">${esc(label)}</text>`;
    }).join('');
    return `<svg viewBox="0 0 200 210" width="100%" height="210" role="img" aria-label="${esc(tr('选题四维评分', 'Topic metrics radar'))}">
      <defs><linearGradient id="radar-${esc(id)}" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="#22d3ee" stop-opacity=".55"/><stop offset="100%" stop-color="#f472b6" stop-opacity=".35"/>
      </linearGradient></defs>
      ${rings}${axes}
      <polygon points="${polygon}" fill="url(#radar-${esc(id)})" stroke="#a5f3fc" stroke-width="1.6"/>
      ${dots}${texts}
    </svg>`;
  }

  function rankedTopics() {
    return resultTopics().slice().sort((a, b) => {
      const rankA = num(a.rank, 999);
      const rankB = num(b.rank, 999);
      if (rankA !== rankB) return rankA - rankB;
      return num(b.score, num(b.metrics?.overall)) - num(a.score, num(a.metrics?.overall));
    });
  }

  function topicEvidence(topic) {
    const ids = Array.isArray(topic.evidence_ids) && topic.evidence_ids.length
      ? topic.evidence_ids
      : (Array.isArray(topic.refs) ? topic.refs : []).filter((ref) => String(ref).startsWith('E'));
    return ids.map(evidenceById).filter(Boolean);
  }

  function topicFeasibilityLines(topic) {
    if (Array.isArray(topic.feas) && topic.feas.length) return topic.feas;
    const feasibility = topic.feasibility || {};
    return [
      `${tr('数据可得性', 'Data availability')}：${feasibility.data_availability || '—'}`,
      `${tr('方法成熟度', 'Method maturity')}：${feasibility.method_maturity || '—'}`,
      `${tr('工作量', 'Workload')}：${feasibility.workload || '—'}`,
    ];
  }

  function topicMetricCard(topic, compact = false) {
    const metrics = topic.metrics || {};
    const score = num(topic.score, num(metrics.overall));
    const evidenceButtons = topicEvidence(topic).map((evidence) =>
      `<button class="evidence-chip" type="button" data-action="open-evidence" data-id="${esc(evidence.id)}"><span class="q">“${esc(truncate(evidence.quote, 70))}”</span><span>${esc(evidence.id)}</span></button>`
    ).join('');
    return `<div class="card">
      <div class="topic-top">
        <div class="grow">
          <span class="pill blue">${score} ${esc(tr('分 · 综合评分', 'score · overall'))}</span>
          <h3 style="margin-top:6px">${esc(topic.title || tr('未命名选题', 'Untitled topic'))}</h3>
          <div class="desc">${esc(topic.research_question || topic.q || '')}</div>
        </div>
        ${scoreRing(score, tr('综合', 'Overall'))}
      </div>
      <div class="topic-reason">${esc(tr('理由：', 'Why: '))}${esc(topic.reason || (Array.isArray(topic.reasons) ? topic.reasons.join(' ') : ''))}</div>
      <div class="metric-mini">
        ${['evidence', 'feasibility', 'novelty', 'effort'].map((key) => `<div><b>${num(metrics[key])}</b><span>${esc(metricName(key))}</span></div>`).join('')}
      </div>
      <div class="small muted">${esc(tr('研究问题：', 'Research question: '))}${esc(topic.research_question || topic.q || '')}</div>
      <div class="small muted">${esc(tr('切入点：', 'Entry point: '))}${esc(topic.entry_point || topic.entry || '')}</div>
      <div class="small muted">${esc(tr('可行性：', 'Feasibility: '))}${esc(topicFeasibilityLines(topic).join(' · '))}</div>
      <div class="small muted">${esc(tr('研究设计：', 'Design: '))}${esc(tr('方法', 'Method'))}=${esc(topic.design?.method || '')}；${esc(tr('数据', 'Data'))}=${esc(topic.design?.data_source || topic.design?.data || '')}；${esc(tr('创新点', 'Innovation'))}=${esc(topic.design?.innovation || '')}</div>
      <div class="chip-list">${evidenceButtons}</div>
      <div class="foot">
        <button class="btn small" type="button" data-action="open-topic" data-id="${esc(topic.id)}">${esc(tr('查看评分依据', 'View score basis'))}</button>
        <span class="pill neutral">${esc(tr(`第 ${num(topic.rank, '-')} 名`, `Rank ${num(topic.rank, '-')}`))}</span>
      </div>
    </div>`;
  }

  function renderOverview() {
    const docs = resultDocuments();
    const gaps = resultGaps();
    const topics = rankedTopics();
    const evidence = resultEvidence();
    const located = evidence.filter((item) => item.status === 'located').length;
    const manual = evidence.filter((item) => item.status === 'manual_review').length;
    const colors = ['#fb7185', '#fbbf24', '#60a5fa', '#34d399'];
    const typeCounts = [0, 1, 2, 3].map((index) => gaps.filter((gap) => gapTypeIndex(gap) === index).length);
    const segments = typeCounts.map((count, index) => ({ label: gapTypeName(index), value: count, color: colors[index] }));
    const top = topics[0];
    return `<div class="result-main-grid">
      <div class="panel">
        <div class="panel-head"><div><h2>${esc(tr('结果总览', 'Results overview'))}</h2><p>${esc(tr('所有数字均来自当前分析结果，不使用占位数据。', 'All numbers come from the current analysis result; no placeholder values.'))}</p></div><span class="pill ok">${esc(tr('分析完成', 'Analysis complete'))}</span></div>
        <div class="grid-4">
          <div class="stat"><div class="k">${esc(tr('文献', 'Papers'))}</div><div class="v">${docs.length} <small>${esc(tr('篇', 'papers'))}</small></div></div>
          <div class="stat"><div class="k">${esc(tr('缺口', 'Gaps'))}</div><div class="v">${gaps.length} <small>${esc(tr('个', 'gaps'))}</small></div></div>
          <div class="stat"><div class="k">${esc(tr('选题', 'Topics'))}</div><div class="v">${topics.length} <small>${esc(tr('个', 'topics'))}</small></div></div>
          <div class="stat"><div class="k">${esc(tr('证据', 'Evidence'))}</div><div class="v">${evidence.length} <small>${esc(tr('条', 'items'))}</small></div></div>
        </div>
        <div class="viz-grid">
          <div class="chart-card"><h3>${esc(tr('四类缺口分布', 'Gap distribution'))}</h3><div class="chart-flex">${donutChart(segments, tr('缺口', 'gaps'))}<div class="legend">${legendRows(segments)}</div></div></div>
          <div class="chart-card"><h3>${esc(tr('证据定位状态', 'Evidence location status'))}</h3>
            ${evidence.length ? barList([
              { label: tr('已定位', 'Located'), value: Math.round(located / evidence.length * 100), display: `${located} ${tr('条', 'items')}`, cls: 'green' },
              { label: tr('需人工核对', 'Manual review'), value: Math.round(manual / evidence.length * 100), display: `${manual} ${tr('条', 'items')}`, cls: 'violet' },
            ]) : `<div class="empty">${esc(tr('暂无证据。', 'No evidence yet.'))}</div>`}
            <p class="hint">${esc(tr('需人工核对仅作异常兜底，不代表伪造高亮。', 'Manual review is a fallback for exceptions; it never fabricates a highlight.'))}</p>
          </div>
        </div>
        <div class="viz-grid">
          <div class="chart-card"><h3>${esc(tr('选题综合评分', 'Topic scores'))}</h3>
            ${topics.length ? barList(topics.map((topic) => ({ label: `${topic.id || ''} · ${truncate(topic.title, 16)}`, value: num(topic.score, num(topic.metrics?.overall)), display: `${num(topic.score, num(topic.metrics?.overall))} ${tr('分', 'pts')}` }))) : `<div class="empty">${esc(tr('暂无选题。', 'No topics yet.'))}</div>`}
          </div>
          <div class="chart-card"><h3>${esc(tr('优先选题', 'Top topic'))}</h3>
            ${top ? `<div class="chart-flex">${scoreRing(num(top.score, num(top.metrics?.overall)), tr('推荐指数', 'Score'), true)}<div style="flex:1;min-width:180px"><b>${esc(top.title)}</b><p class="small muted" style="margin:6px 0 0">${esc(top.reason || (top.reasons || []).join(' '))}</p></div></div>` : `<div class="empty">${esc(tr('暂无选题。', 'No topics yet.'))}</div>`}
          </div>
        </div>
        ${topics.length ? `<div style="margin-top:18px"><h3 style="font-size:15px;margin:0 0 10px">${esc(tr('优选选题', 'Top topics'))}</h3><div class="cards">${topics.slice(0, 3).map((topic) => topicMetricCard(topic)).join('')}</div></div>` : ''}
      </div>
    </div>`;
  }

  function renderTopics() {
    const topics = rankedTopics();
    return `<div class="panel">
      <div class="panel-head"><div><h2>${esc(tr('选题与研究设计', 'Topics and research design'))}</h2><p>${esc(tr('按综合评分排名；每个选题引用已有缺口与证据。', 'Ranked by overall score; each topic cites existing gaps and evidence.'))}</p></div><span class="pill ok">${topics.length} ${esc(tr('个', 'topics'))}</span></div>
      ${topics.length ? `<div class="cards">${topics.map((topic) => topicMetricCard(topic)).join('')}</div>` : `<div class="empty">${esc(tr('分析结果中没有选题。', 'No topics in the result.'))}</div>`}
    </div>`;
  }

  function gapEvidence(gap) {
    const ids = Array.isArray(gap.evidence_ids) ? gap.evidence_ids : (Array.isArray(gap.refs) ? gap.refs : []);
    return ids.map(evidenceById).filter(Boolean);
  }

  function evidenceLocation(evidence) {
    if (num(evidence.page_no) > 0) return tr(`第 ${evidence.page_no} 页`, `Page ${evidence.page_no}`);
    if (evidence.para_no) return tr(`第 ${evidence.para_no} 段`, `Paragraph ${evidence.para_no}`);
    return tr('位置未知', 'Location unknown');
  }

  function gapCard(gap) {
    const index = gapTypeIndex(gap);
    const evidence = gapEvidence(gap);
    const documentIds = [...new Set(evidence.map((item) => item.document_id))];
    const canConflict = documentIds.length >= 2;
    return `<div class="gap-card">
      <div class="top"><span class="type-badge type-${index}">${esc(gapTypeName(index))}</span><h3>${esc(gap.description || gap.desc || '')}</h3></div>
      <p class="small muted">${esc(tr('涉及文献：', 'Papers: '))}${esc((gap.document_ids || documentIds).map((id) => resultDocuments().find((doc) => Number(doc.id) === Number(id))?.title || paperById(id)?.title || `#${id}`).join('；') || '—')}</p>
      <div>${evidence.map((item) => `<button class="evidence-chip" type="button" data-action="open-evidence" data-id="${esc(item.id)}"><span class="q">“${esc(truncate(item.quote, 80))}”</span><span>${esc(item.id)} · ${esc(evidenceLocation(item))}</span></button>`).join('')}</div>
      <div class="foot" style="margin-top:10px;display:flex;gap:8px;flex-wrap:wrap">
        ${canConflict ? `<button class="btn small" type="button" data-action="open-conflict" data-id="${esc(gap.id)}">${esc(tr('A/B 证据双栏', 'A/B evidence columns'))}</button>` : ''}
        <button class="btn small" type="button" data-action="open-gap-topics" data-id="${esc(gap.id)}">${esc(tr('查看相关选题', 'Related topics'))}</button>
      </div>
    </div>`;
  }

  function renderGaps() {
    const gaps = resultGaps();
    const counts = [0, 1, 2, 3].map((index) => gaps.filter((gap) => gapTypeIndex(gap) === index).length);
    const filtered = state.gapFilter === 'all'
      ? gaps
      : gaps.filter((gap) => gapTypeIndex(gap) === Number(state.gapFilter));
    return `<div class="panel">
      <div class="panel-head"><div><h2>${esc(tr('研究缺口', 'Research gaps'))}</h2><p>${esc(tr('四类缺口；某类为 0 时显示本次未发现，不补造。', 'Four gap types. Zero categories show “not found this time”; no fabrication.'))}</p></div></div>
      <div class="tabs">
        <button class="tab ${state.gapFilter === 'all' ? 'active' : ''}" type="button" data-action="gap-filter" data-type="all">${esc(tr('全部', 'All'))} ${gaps.length}</button>
        ${[0, 1, 2, 3].map((index) => `<button class="tab ${String(state.gapFilter) === String(index) ? 'active' : ''}" type="button" data-action="gap-filter" data-type="${index}">${esc(gapTypeName(index))} ${counts[index]}</button>`).join('')}
      </div>
      ${filtered.length ? filtered.map(gapCard).join('') : `<div class="empty">${esc(tr(
        state.gapFilter === 'all' ? '本次未发现缺口。' : `本次未发现「${gapTypeName(Number(state.gapFilter))}」。`,
        state.gapFilter === 'all' ? 'No gaps found this time.' : `No ${gapTypeName(Number(state.gapFilter))} found this time.`
      ))}</div>`}
    </div>`;
  }

  function evidenceFilteredList() {
    const evidence = resultEvidence();
    if (state.evidenceFilter === 'all') return evidence;
    return evidence.filter((item) => item.status === state.evidenceFilter);
  }

  function renderEvidenceTable() {
    const evidence = resultEvidence();
    const filtered = evidenceFilteredList();
    return `<div class="panel">
      <div class="panel-head"><div><h2>${esc(tr('证据核对', 'Evidence checklist'))}</h2><p>${esc(tr('点击证据打开阅读器；已定位证据会按 char_start/char_end 精确高亮。', 'Click evidence to open the reader. Located evidence is highlighted by char_start/char_end.'))}</p></div></div>
      <div class="tabs">
        <button class="tab ${state.evidenceFilter === 'all' ? 'active' : ''}" type="button" data-action="evidence-filter" data-status="all">${esc(tr('全部', 'All'))} ${evidence.length}</button>
        <button class="tab ${state.evidenceFilter === 'located' ? 'active' : ''}" type="button" data-action="evidence-filter" data-status="located">${esc(tr('已定位', 'Located'))} ${evidence.filter((item) => item.status === 'located').length}</button>
        <button class="tab ${state.evidenceFilter === 'manual_review' ? 'active' : ''}" type="button" data-action="evidence-filter" data-status="manual_review">${esc(tr('需人工核对', 'Manual review'))} ${evidence.filter((item) => item.status === 'manual_review').length}</button>
      </div>
      <div class="table-wrap">
        <table class="data">
          <thead><tr><th>ID</th><th>${esc(tr('文献', 'Paper'))}</th><th>${esc(tr('页码/段落', 'Page/paragraph'))}</th><th>${esc(tr('原句', 'Quote'))}</th><th>${esc(tr('状态', 'Status'))}</th><th></th></tr></thead>
          <tbody>${filtered.map((item) => `<tr>
            <td class="mono">${esc(item.id)}</td>
            <td>${esc(item.document_title || '')}</td>
            <td>${esc(evidenceLocation(item))}${item.ocr ? ' · OCR' : ''}</td>
            <td class="quote-cell">${esc(item.quote || '')}</td>
            <td><span class="pill ${item.status === 'located' ? 'ok' : 'warn'}">${esc(item.status === 'located' ? tr('已定位', 'Located') : tr('需人工核对', 'Manual review'))}</span></td>
            <td><button class="btn small" type="button" data-action="open-evidence" data-id="${esc(item.id)}">${esc(tr('查看', 'Open'))}</button></td>
          </tr>`).join('') || `<tr><td colspan="6"><div class="empty">${esc(tr('该筛选下没有证据。', 'No evidence for this filter.'))}</div></td></tr>`}</tbody>
        </table>
      </div>
    </div>`;
  }

  function extractionForDocument(docId) {
    const extractions = state.result && Array.isArray(state.result.extractions) ? state.result.extractions : [];
    return extractions.find((item) => {
      try { return Number(item.document_id) === Number(docId); } catch (_) { return false; }
    }) || null;
  }

  function resultLanguageCode() {
    const raw = String(state.result?.language || state.conversation?.language || state.lang || 'zh').toLowerCase();
    return raw.startsWith('en') ? 'en' : 'zh';
  }

  function autoTranslationOriginals(docId) {
    const doc = resultDocuments().find((item) => Number(item.id) === Number(docId)) || {};
    const extraction = extractionForDocument(docId) || {};
    const bibliography = extraction.bibliographic || {};
    return {
      title: String(doc.title || extraction.document_title || bibliography.title || '').trim(),
      abstract: String(doc.abstract || bibliography.abstract || '').trim(),
      conclusion: String(extraction.conclusion || '').trim(),
    };
  }

  function analysisTranslationEntry(docId) {
    const extraction = extractionForDocument(docId);
    const raw = extraction && extraction.translations;
    if (!raw || typeof raw !== 'object') return null;
    const translated = {
      title: String(raw.title || '').trim(),
      abstract: String(raw.abstract || '').trim(),
      conclusion: String(raw.conclusion || '').trim(),
    };
    if (!translated.title && !translated.abstract && !translated.conclusion) return null;
    const originals = autoTranslationOriginals(docId);
    return {
      source: 'analysis',
      target: resultLanguageCode(),
      loading: false,
      error: '',
      showOriginal: false,
      items: {
        title: { original: originals.title, translated: translated.title },
        abstract: { original: originals.abstract, translated: translated.abstract },
        conclusion: { original: originals.conclusion, translated: translated.conclusion },
      },
    };
  }

  function autoTargetName(target) {
    return target === 'en' ? 'English' : tr('简体中文', 'Simplified Chinese');
  }

  function renderTranslationIfVisible() {
    if (state.step === 5 && state.resultTab === 'translation') renderStep5();
  }

  async function ensureAutoTranslations(docId, options = {}) {
    const numericId = Number(docId);
    if (!numericId || !state.conversation || !state.result) return;
    const existing = state.translation.auto[numericId];
    const fromAnalysis = analysisTranslationEntry(numericId);
    if (fromAnalysis) {
      if (!existing || existing.source !== 'analysis') {
        state.translation.auto[numericId] = fromAnalysis;
        renderTranslationIfVisible();
      }
      return;
    }
    if (existing && !options.retry) return;

    const originals = autoTranslationOriginals(numericId);
    const scopes = ['title', 'abstract', 'conclusion'].filter((scope) => originals[scope]);
    const target = resultLanguageCode();
    const entry = {
      source: 'api',
      target,
      loading: true,
      error: '',
      showOriginal: false,
      items: {
        title: { original: originals.title, translated: '' },
        abstract: { original: originals.abstract, translated: '' },
        conclusion: { original: originals.conclusion, translated: '' },
      },
    };
    state.translation.auto[numericId] = entry;
    renderTranslationIfVisible();
    if (!scopes.length) {
      entry.loading = false;
      entry.error = tr('没有可自动翻译的标题、摘要或结论。', 'No title, abstract or conclusion is available to translate.');
      renderTranslationIfVisible();
      return;
    }

    const conversationId = state.conversation.id;
    const responses = await Promise.allSettled(scopes.map(async (scope) => {
      const data = await api(`/api/conversations/${encodeURIComponent(conversationId)}/translate`, {
        method: 'POST',
        body: { document_id: numericId, scope, target_language: target },
      });
      return { scope, data };
    }));
    if (!state.conversation || state.conversation.id !== conversationId) return;
    if (state.translation.auto[numericId] !== entry) return;

    let successes = 0;
    const errors = [];
    for (const response of responses) {
      if (response.status === 'fulfilled') {
        const { scope, data } = response.value;
        entry.items[scope] = {
          original: String(data.original || originals[scope] || ''),
          translated: String(data.translated || ''),
        };
        if (String(data.translated || '').trim()) successes += 1;
      } else {
        const error = response.reason;
        errors.push(error && error.message ? error.message : String(error || ''));
      }
    }
    entry.loading = false;
    if (!successes) {
      entry.error = errors[0] || tr('自动翻译失败，请稍后重试。', 'Automatic translation failed. Please try again.');
    }
    renderTranslationIfVisible();
  }

  function renderTranslation() {
    const docs = resultDocuments();
    if (!docs.length) return `<div class="panel"><div class="empty">${esc(tr('暂无可翻译文献。', 'No documents to translate.'))}</div></div>`;
    if (!state.translation.docId || !docs.some((doc) => Number(doc.id) === Number(state.translation.docId))) {
      state.translation.docId = Number(docs[0].id);
    }
    const docId = Number(state.translation.docId);
    const auto = state.translation.auto[docId] || null;
    const autoShowOriginal = Boolean(auto && auto.showOriginal);
    const autoTarget = auto?.target || resultLanguageCode();
    const originals = autoTranslationOriginals(docId);
    const autoItems = (auto && auto.items) || {
      title: { original: originals.title, translated: '' },
      abstract: { original: originals.abstract, translated: '' },
      conclusion: { original: originals.conclusion, translated: '' },
    };
    const autoBox = (scope, label) => {
      const item = autoItems[scope] || { original: originals[scope], translated: '' };
      const value = autoShowOriginal ? item.original : item.translated;
      return `<div class="translation-box auto-translation-box">
        <h4>${esc(label)} <span class="pill ${autoShowOriginal ? 'neutral' : 'blue'}">${esc(autoShowOriginal ? tr('原文', 'Original') : tr('AI 翻译', 'AI translation'))}</span></h4>
        <div class="text">${esc(value || tr('—', '—'))}</div>
      </div>`;
    };
    const hasAutoText = ['title', 'abstract', 'conclusion'].some(
      (scope) => String(autoItems[scope]?.translated || '').trim()
    );
    const hasAutoOriginal = ['title', 'abstract', 'conclusion'].some(
      (scope) => String(autoItems[scope]?.original || '').trim()
    );
    const response = state.translation.response;
    return `<div class="panel">
      <div class="panel-head"><div><h2>${esc(tr('AI 翻译', 'AI translation'))}</h2><p>${esc(tr('标题、摘要与结论在分析时或结果加载时自动生成；正文可按需翻译。译文不改变分析结论。', 'Title, abstract and conclusion are generated automatically during analysis or when a result loads; body translation is on demand. Translations do not change analysis results.'))}</p></div><span class="pill blue">AI 翻译</span></div>
      <div class="translation-controls">
        <label class="field">${esc(tr('文献', 'Paper'))}<select id="translation-doc">
          ${docs.map((doc) => `<option value="${doc.id}" ${Number(doc.id) === docId ? 'selected' : ''}>${esc(truncate(doc.title || `#${doc.id}`, 70))}</option>`).join('')}
        </select></label>
      </div>
      <div class="auto-translation-head">
        <div>
          <h3>${esc(tr('标题 · 摘要 · 结论', 'Title · Abstract · Conclusion'))}</h3>
          <p class="hint">${esc(tr(`自动使用输出语言生成，目标语言：${autoTargetName(autoTarget)}；可切换原文。`, `Generated automatically in the output language (${autoTargetName(autoTarget)}); you can switch to the original.`))}</p>
        </div>
        <div class="btn-row">
          ${auto && !auto.loading && (hasAutoText || hasAutoOriginal || autoShowOriginal) ? `<button class="btn small" type="button" data-action="toggle-auto-translation">${esc(autoShowOriginal ? tr('查看 AI 译文', 'Show AI translation') : tr('查看原文', 'Show original'))}</button>` : ''}
          ${auto && !auto.loading && auto.source === 'api' && auto.error ? `<button class="btn small" type="button" data-action="retry-auto-translation">${esc(tr('重试自动翻译', 'Retry auto translation'))}</button>` : ''}
        </div>
      </div>
      ${auto?.loading ? `<div class="empty"><span class="spinner"></span> ${esc(tr('正在自动补译标题、摘要与结论…', 'Automatically translating title, abstract and conclusion…'))}</div>` : ''}
      ${auto?.error ? `<div class="warning-box">${esc(auto.error)}</div>` : ''}
      <div class="translation-grid auto-translation-grid">
        ${autoBox('title', tr('标题', 'Title'))}
        ${autoBox('abstract', tr('摘要', 'Abstract'))}
        ${autoBox('conclusion', tr('结论', 'Conclusion'))}
      </div>
      <div class="translation-section">
        <h3>${esc(tr('正文翻译（按需）', 'Body translation (on demand)'))}</h3>
        <p class="hint">${esc(tr('正文仅在点击后调用 /translate，最多处理 20000 字符；切回原文不会改动分析结果。', 'Body is sent to /translate only after a click, up to 20,000 characters; switching back to the original does not change results.'))}</p>
        <div class="translation-controls">
          <label class="field">${esc(tr('目标语言', 'Target language'))}<select id="translation-target">
            <option value="zh" ${state.translation.target === 'zh' ? 'selected' : ''}>${esc(tr('简体中文', 'Chinese'))}</option>
            <option value="en" ${state.translation.target === 'en' ? 'selected' : ''}>English</option>
          </select></label>
          <button class="btn primary" type="button" data-action="translate" ${state.translation.loading ? 'disabled' : ''}>${esc(state.translation.loading ? tr('翻译中…', 'Translating…') : tr('翻译正文', 'Translate body'))}</button>
        </div>
        ${state.translation.error ? `<div class="warning-box">${esc(state.translation.error)}</div>` : ''}
        ${response ? `<div class="translation-grid">
          <div class="translation-box"><h4>${esc(state.translation.showOriginal ? `${tr('原文', 'Original')} · ${response.label || 'AI 翻译'}` : `${response.label || 'AI 翻译'}${response.cached ? ` · ${tr('缓存', 'cached')}` : ''}`)}</h4><div class="text">${esc(state.translation.showOriginal ? response.original : response.translated)}</div></div>
          <div class="translation-box"><h4>${esc(tr('操作', 'Actions'))}</h4><p class="small muted">${esc(tr('原文与译文切换不影响分析结果；缓存仅内存。', 'Switching original/translation does not affect results; cache is in memory only.'))}</p><button class="btn small" type="button" data-action="toggle-translation">${esc(state.translation.showOriginal ? tr('查看 AI 译文', 'Show AI translation') : tr('查看原文', 'Show original'))}</button></div>
        </div>` : `<div class="empty">${esc(tr('点击“翻译正文”后显示按需译文。', 'Click “Translate body” to show the on-demand translation.'))}</div>`}
      </div>
    </div>`;
  }

  function renderPlagiarism() {
    if (state.plagiarismLoading) return `<div class="panel"><div class="empty"><span class="spinner"></span> ${esc(tr('正在计算批内查重…', 'Calculating in-batch similarity…'))}</div></div>`;
    const pairs = Array.isArray(state.plagiarism) ? state.plagiarism : [];
    return `<div class="panel">
      <div class="panel-head"><div><h2>${esc(tr('批内查重', 'In-batch similarity'))}</h2><p>${esc(tr('字符 3-gram + 余弦；仅本批文献内部，不代表全网重复率。', 'Character 3-gram + cosine; within this batch only, not a web-wide plagiarism check.'))}</p></div><button class="btn small" type="button" data-action="reload-plagiarism">${esc(tr('重新计算', 'Recalculate'))}</button></div>
      ${pairs.length ? `<div class="table-wrap"><table class="data"><thead><tr><th>${esc(tr('文献 A', 'Paper A'))}</th><th>${esc(tr('文献 B', 'Paper B'))}</th><th>${esc(tr('相似度', 'Similarity'))}</th><th>${esc(tr('相似片段', 'Fragments'))}</th></tr></thead><tbody>
        ${pairs.map((pair) => `<tr><td>${esc(pair.a_title || '')}</td><td>${esc(pair.b_title || '')}</td><td><span class="pill ${num(pair.score) >= 80 ? 'err' : num(pair.score) >= 60 ? 'warn' : 'neutral'}">${num(pair.score)}%</span></td><td class="muted">${esc((pair.fragments || []).join(' / ') || '—')}</td></tr>`).join('')}
      </tbody></table></div><p class="hint">${esc(tr('≥80% 标记为高相似。正常差异仍会列出，方便核对。', '≥80% is marked high similarity. Normal differences are also listed for review.'))}</p>` : `<div class="empty">${esc(tr('本次没有可比较的相似对。', 'No comparable pairs this time.'))}</div>`}
    </div>`;
  }

  function partitionRows() {
    const partition = state.partition;
    if (!partition || !Array.isArray(partition.items) || !partition.items.length) {
      return `<div class="empty">${esc(tr('未配置分区数据，或没有文献可匹配。', 'No partition CSV configured, or no papers to match.'))}</div>`;
    }
    return `<div class="table-wrap"><table class="data"><thead><tr><th>${esc(tr('文献', 'Paper'))}</th><th>${esc(tr('期刊/ISSN', 'Journal/ISSN'))}</th><th>${esc(tr('分区', 'Partition'))}</th><th>${esc(tr('年份', 'Year'))}</th><th>${esc(tr('匹配依据', 'Match basis'))}</th></tr></thead><tbody>
      ${partition.items.map((item) => `<tr>
        <td>${esc(item.title || `#${item.document_id}`)}</td>
        <td>${esc(item.journal || '—')}<br><span class="muted small">${esc(item.issn || '—')}</span></td>
        <td>${item.status === 'matched' ? `<span class="pill ok">${esc(item.partition || '')}</span>` : `<span class="pill warn">${esc(tr('未匹配', 'Unmatched'))}</span>`}</td>
        <td>${esc(item.year || '—')}</td>
        <td class="muted">${esc(item.status === 'matched' ? `${item.match_by || ''}${item.source_row ? ` · ${tr('来源行', 'row')} ${item.source_row}` : ''}` : (item.reason || '—'))}</td>
      </tr>`).join('')}
    </tbody></table></div>`;
  }

  function renderPartition() {
    if (state.partitionLoading) return `<div class="panel"><div class="empty"><span class="spinner"></span> ${esc(tr('正在读取分区状态…', 'Loading partition status…'))}</div></div>`;
    const partition = state.partition;
    return `<div class="panel">
      <div class="panel-head"><div><h2>${esc(tr('期刊分区', 'Journal partition'))}</h2><p>${esc(tr('CSV 表头支持 ISSN / 期刊名 / journal / partition / 分区 / year / 年份；ISSN 优先、刊名兜底。CSV 仅进程内存。', 'CSV headers support ISSN / journal / partition / year. ISSN takes precedence, then journal name. CSV stays in process memory.'))}</p></div>
        <div class="btn-row"><input id="partition-file" type="file" accept=".csv,text/csv" class="hidden"><button class="btn small" type="button" data-action="pick-partition" ${state.partitionBusy ? 'disabled' : ''}>${esc(tr(state.partitionBusy ? '上传中…' : '导入分区 CSV', state.partitionBusy ? 'Uploading…' : 'Import partition CSV'))}</button><button class="btn small" type="button" data-action="reload-partition">${esc(tr('刷新', 'Refresh'))}</button></div>
      </div>
      ${!partition || !partition.configured ? `<div class="warning-box">${esc(tr('未配置分区数据。导入 CSV 后按 ISSN 优先、刊名兜底匹配。', 'Partition data is not configured. Import a CSV to match by ISSN first, then journal.'))}</div>` : `<div class="grid-3"><div class="stat"><div class="k">${esc(tr('已匹配', 'Matched'))}</div><div class="v">${num(partition.matched)}</div></div><div class="stat"><div class="k">${esc(tr('未匹配', 'Unmatched'))}</div><div class="v">${num(partition.unmatched)}</div></div><div class="stat"><div class="k">${esc(tr('CSV 行数', 'CSV rows'))}</div><div class="v">${num(partition.source_rows)}</div></div></div>`}
      ${partitionRows()}
    </div>`;
  }

  function renderCitations() {
    const loaded = state.citations[state.citationFormat];
    return `<div class="panel">
      <div class="panel-head"><div><h2>${esc(tr('引用格式', 'Citation formats'))}</h2><p>${esc(tr('使用当前文献元数据生成；缺失字段会合理降级，不编造。', 'Generated from current metadata. Missing fields are handled conservatively.'))}</p></div>
        <div class="tabs" style="margin:0">
          <button class="tab ${state.citationFormat === 'gbt' ? 'active' : ''}" type="button" data-action="citation-format" data-format="gbt">GB/T 7714-2015</button>
          <button class="tab ${state.citationFormat === 'apa' ? 'active' : ''}" type="button" data-action="citation-format" data-format="apa">APA 7th</button>
        </div>
      </div>
      ${state.citations.loading ? `<div class="empty"><span class="spinner"></span> ${esc(tr('正在生成引用…', 'Generating citations…'))}</div>` : ''}
      ${state.citations.error ? `<div class="warning-box">${esc(state.citations.error)}</div>` : ''}
      ${loaded && Array.isArray(loaded.items) ? (loaded.items.length ? `<div class="citation-list">${loaded.items.map((item) => `<div class="citation-item"><div class="title">${esc(item.title || '')}</div><div class="citation">${esc(item.citation || '')}</div></div>`).join('')}</div>` : `<div class="empty">${esc(tr('没有文献可生成引用。', 'No papers for citations.'))}</div>`) : ''}
    </div>`;
  }

  function renderResultMain() {
    const target = $('#result-main');
    if (!target) return;
    if (state.resultTab === 'overview') target.innerHTML = renderOverview();
    else if (state.resultTab === 'topics') target.innerHTML = renderTopics();
    else if (state.resultTab === 'gaps') target.innerHTML = renderGaps();
    else if (state.resultTab === 'evidence') target.innerHTML = renderEvidenceTable();
    else if (state.resultTab === 'translation') target.innerHTML = renderTranslation();
    else if (state.resultTab === 'plagiarism') target.innerHTML = renderPlagiarism();
    else if (state.resultTab === 'partition') target.innerHTML = renderPartition();
    else if (state.resultTab === 'citations') target.innerHTML = renderCitations();
  }

  function renderStep5() {
    if (!state.result) {
      toast(tr('请先完成分析。', 'Complete analysis first.'), 'warn');
      state.step = 4;
      render();
      return;
    }
    updateMaxStep();
    const gaps = resultGaps();
    const topics = rankedTopics();
    const evidence = resultEvidence();
    const docs = resultDocuments();
    const plagiarismCount = Array.isArray(state.result.plagiarism) ? state.result.plagiarism.length : '—';
    const partitionCount = Array.isArray(state.result.partition_matches) ? state.result.partition_matches.length : '—';
    const tabs = [
      ['overview', tr('概览', 'Overview'), `${gaps.length} / ${topics.length}`],
      ['topics', tr('选题', 'Topics'), `${topics.length}`],
      ['gaps', tr('缺口', 'Gaps'), `${gaps.length}`],
      ['evidence', tr('证据', 'Evidence'), `${evidence.length}`],
      ['translation', tr('翻译', 'Translation'), `${docs.length}`],
      ['plagiarism', tr('查重', 'Similarity'), `${plagiarismCount}`],
      ['partition', tr('分区', 'Partition'), `${partitionCount}`],
      ['citations', tr('引用', 'Citations'), `${docs.length}`],
    ];
    $('#step-content').innerHTML = `
      <div class="result-layout">
        <aside class="result-side">
          <div class="panel">
            <div class="panel-head" style="margin-bottom:10px"><div><h2 style="font-size:15px">${esc(tr('审阅导航', 'Review'))}</h2><p class="small">${esc(tr('当前会话结果', 'Current session result'))}</p></div></div>
            <div class="list">${tabs.map(([key, label, count]) => `<button class="side-item ${state.resultTab === key ? 'active' : ''}" type="button" data-action="result-tab" data-tab="${key}"><span class="t">${esc(label)}</span><span class="m">${esc(count)}</span></button>`).join('')}</div>
            <div style="margin-top:12px" class="btn-row"><button class="btn small" type="button" data-action="open-chat">${esc(tr('AI 对话', 'AI chat'))}</button></div>
          </div>
          <div class="panel" style="margin-top:12px"><p class="small muted" style="margin:0">${esc(tr('证据点击打开阅读器；manual_review 不跳转、不高亮。历史会话只保留引用与页码。', 'Click evidence to open the reader. Manual review does not jump or highlight. History keeps only quotes and page/paragraph references.'))}</p></div>
        </aside>
        <div id="result-main"></div>
      </div>
      <div class="action-bar" style="border-top:0;padding-top:6px">
        <div class="left">${esc(tr('第 5 / 6 步 · 结果可导出；对话记忆保留消息、文献清单与结果。', 'Step 5 / 6 · Results can be exported; conversation memory retains messages, paper metadata and results.'))}</div>
        <div class="btn-row"><button class="btn" type="button" data-action="goto-step" data-step="4">${esc(tr('上一步', 'Back'))}</button><button class="btn primary" type="button" data-action="goto-step" data-step="6">${esc(tr('进入导出', 'Go to export'))}</button></div>
      </div>`;
    renderResultMain();
    renderSteps();
    updateStatusbar();
  }

  async function selectResultTab(tab) {
    state.resultTab = tab;
    if (tab === 'translation' && state.translation.docId) {
      ensureAutoTranslations(Number(state.translation.docId)).catch(() => {});
    }
    if (tab === 'plagiarism' && state.plagiarism == null && !state.plagiarismLoading) {
      await loadPlagiarism();
      return;
    }
    if (tab === 'partition' && state.partition == null && !state.partitionLoading) {
      await loadPartition();
      return;
    }
    if (tab === 'citations' && !state.citations[state.citationFormat]) {
      await loadCitations(state.citationFormat);
      return;
    }
    renderStep5();
  }

  async function loadPlagiarism() {
    if (!state.conversation || state.plagiarismLoading) return;
    state.plagiarismLoading = true;
    state.resultTab = 'plagiarism';
    renderStep5();
    try {
      const pairs = await api(`/api/conversations/${encodeURIComponent(state.conversation.id)}/plagiarism`);
      state.plagiarism = Array.isArray(pairs) ? pairs : [];
      if (state.result) {
        state.result.plagiarism = state.plagiarism;
        state.result.plagiarism_summary = {
          total: state.plagiarism.length,
          high_similarity: state.plagiarism.filter((pair) => pair.high_similarity).length,
          threshold: 80,
        };
      }
      state.plagiarismLoading = false;
      renderStep5();
    } catch (error) {
      state.plagiarismLoading = false;
      renderStep5();
      toast(error.message, 'error');
    }
  }

  async function loadPartition() {
    if (!state.conversation || state.partitionLoading) return;
    state.partitionLoading = true;
    state.resultTab = 'partition';
    renderStep5();
    try {
      state.partition = await api(`/api/conversations/${encodeURIComponent(state.conversation.id)}/partition`);
      if (state.result && state.partition && state.partition.configured) {
        state.result.partition_matches = state.partition.items || [];
        state.result.partition_configured = true;
        state.result.partition_source_rows = state.partition.source_rows;
      }
      state.partitionLoading = false;
      renderStep5();
    } catch (error) {
      state.partitionLoading = false;
      renderStep5();
      toast(error.message, 'error');
    }
  }

  async function uploadPartitionFile(file) {
    if (!state.conversation || !file) return;
    if (!file.name.toLowerCase().endsWith('.csv')) {
      toast(tr('仅支持 CSV 分区表。', 'Only CSV partition files are supported.'), 'warn');
      return;
    }
    state.partitionBusy = true;
    renderStep5();
    const form = new FormData();
    form.append('file', file, file.name);
    try {
      const data = await api(`/api/conversations/${encodeURIComponent(state.conversation.id)}/partition`, {
        method: 'POST',
        body: form,
      });
      state.partition = data;
      if (state.result) {
        state.result.partition_matches = data.items || [];
        state.result.partition_configured = Boolean(data.configured);
        state.result.partition_source_rows = data.source_rows;
      }
      state.partitionBusy = false;
      renderStep5();
      toast(tr('分区 CSV 已导入。', 'Partition CSV imported.'));
    } catch (error) {
      state.partitionBusy = false;
      renderStep5();
      toast(error.message, 'error');
    }
  }

  async function loadCitations(format) {
    if (!state.conversation) return;
    state.citationFormat = format === 'apa' ? 'apa' : 'gbt';
    state.resultTab = 'citations';
    state.citations.loading = true;
    state.citations.error = '';
    if (state.step === 5) renderStep5();
    try {
      const data = await api(`/api/conversations/${encodeURIComponent(state.conversation.id)}/citations?format=${state.citationFormat}`);
      state.citations[state.citationFormat] = data;
      state.citations.loading = false;
      if (state.step === 5) renderStep5();
    } catch (error) {
      state.citations.loading = false;
      state.citations.error = error.message;
      if (state.step === 5) renderStep5();
      toast(error.message, 'error');
    }
  }

  async function runTranslation() {
    if (!state.conversation || state.translation.loading) return;
    const docId = Number($('#translation-doc')?.value);
    const target = $('#translation-target')?.value || 'en';
    if (!docId) return;
    state.translation = {
      ...state.translation,
      docId, target, loading: true, error: '', response: null, showOriginal: false,
    };
    renderStep5();
    try {
      const data = await api(`/api/conversations/${encodeURIComponent(state.conversation.id)}/translate`, {
        method: 'POST',
        body: { document_id: docId, scope: 'body', target_language: target },
      });
      state.translation = {
        ...state.translation, docId, target, response: data, loading: false, error: '', showOriginal: false,
      };
      renderStep5();
    } catch (error) {
      state.translation = {
        ...state.translation, loading: false, error: error.message, response: null,
      };
      renderStep5();
      toast(error.message, 'error');
    }
  }

  // ---- evidence, chat, history, export ----

  function evidenceSequenceFor(id) {
    const base = state.resultTab === 'evidence' ? evidenceFilteredList() : resultEvidence();
    const ids = base.map((item) => item.id);
    if (!ids.includes(id)) ids.push(id);
    return ids;
  }

  function drawerHead(view) {
    const evidence = view.evidence;
    return `<div class="drawer-head">
      <div><h3>${esc(evidence.document_title || tr('证据阅读器', 'Evidence reader'))}</h3>
        <div class="meta">${esc(evidence.id)} · ${esc(evidenceLocation(evidence))}${view.ocr ? ' · <span class="pill blue">' + esc(tr('OCR 来源', 'OCR source')) + '</span>' : ''}</div>
      </div>
      <button class="btn ghost small" type="button" data-action="close-evidence">${esc(tr('关闭', 'Close'))}</button>
    </div>`;
  }

  function drawerFoot(view) {
    const canPrev = view.index > 0;
    const canNext = view.index >= 0 && view.index < view.sequence.length - 1;
    return `<div class="drawer-foot">
      <button class="btn small" type="button" data-action="evidence-prev" ${canPrev ? '' : 'disabled'}>← ${esc(tr('上一条', 'Previous'))}</button>
      <button class="btn small" type="button" data-action="evidence-next" ${canNext ? '' : 'disabled'}>${esc(tr('下一条', 'Next'))} →</button>
      <button class="btn" type="button" data-action="close-evidence">${esc(tr('关闭', 'Close'))}</button>
    </div>`;
  }

  function renderEvidenceDrawer() {
    const drawer = $('#evidence-drawer');
    const view = state.evidence;
    if (!drawer || !view) return;
    const evidence = view.evidence;
    drawer.classList.remove('hidden');
    if (view.loading) {
      drawer.innerHTML = `${drawerHead(view)}<div class="drawer-body"><div class="empty"><span class="spinner"></span> ${esc(tr('正在读取原页文本…', 'Loading source page…'))}</div></div>${drawerFoot(view)}`;
      return;
    }
    const statusBadge = evidence.status === 'located'
      ? `<span class="pill ok">${esc(tr('已定位', 'Located'))}</span>`
      : `<span class="pill warn">${esc(tr('需人工核对', 'Manual review'))}</span>`;
    const tag = view.pageLabel || evidenceLocation(evidence);
    const note = view.note ? `<p class="hint">${esc(view.note)}</p>` : '';
    let content;
    if (evidence.status !== 'located') {
      content = `<div class="reader"><span class="page-tag">${esc(tag)}</span><div class="reader-text">${esc(evidence.quote || '')}</div></div>
        <div class="warning-box">${esc(tr('该证据未能精确定位，需人工核对；不会伪造高亮。', 'This evidence could not be precisely located and requires manual review. No highlight is fabricated.'))}</div>`;
    } else if (view.readerHtml) {
      content = `<div class="reader"><span class="page-tag">${esc(tag)}</span><div class="reader-text">${view.readerHtml}</div></div>`;
    } else {
      content = `<div class="reader"><span class="page-tag">${esc(tag)}</span><div class="reader-text">${esc(evidence.quote || '')}</div></div>
        <div class="warning-box">${esc(view.note || tr('原文页文本不可用或未能精确高亮。', 'Source text is unavailable or could not be highlighted precisely.'))}</div>`;
    }
    drawer.innerHTML = `${drawerHead(view)}
      <div class="drawer-body">
        ${content}
        <div class="reader-actions">${statusBadge}${view.ocr ? `<span class="pill blue">${esc(tr('OCR 来源', 'OCR source'))}</span>` : ''}<span class="pill neutral">${esc(evidence.id)}</span></div>
        ${note}
        <p class="small muted">${esc(tr('引文：', 'Quote: '))}${esc(evidence.quote || '')}</p>
        <p class="hint">${esc(tr('高亮位置来自服务端 char_start/char_end；定位失败不回退为伪造高亮。', 'Highlighting uses server char_start/char_end; failures never become fabricated highlights.'))}</p>
      </div>
      ${drawerFoot(view)}`;
  }

  function highlightReader(unitText, unitStart, evidence) {
    if (evidence.char_start == null || evidence.char_end == null) return null;
    const localStart = num(evidence.char_start) - num(unitStart);
    const localEnd = num(evidence.char_end) - num(unitStart);
    if (localStart < 0 || localEnd < localStart || localEnd > unitText.length) return null;
    return `${esc(unitText.slice(0, localStart))}<mark>${esc(unitText.slice(localStart, localEnd))}</mark>${esc(unitText.slice(localEnd))}`;
  }

  function findEvidenceUnit(data, evidence) {
    const pages = Array.isArray(data.pages) ? data.pages : [];
    const paragraphs = Array.isArray(data.paragraphs) ? data.paragraphs : [];
    const start = evidence.char_start;
    const end = evidence.char_end;
    if (start != null && end != null) {
      for (const page of pages) {
        if (num(page.char_start) <= num(start) && num(page.char_end) >= num(end)) return { unit: page, kind: 'page' };
      }
      for (const paragraph of paragraphs) {
        if (num(paragraph.char_start) <= num(start) && num(paragraph.char_end) >= num(end)) return { unit: paragraph, kind: 'paragraph' };
      }
    }
    if (num(evidence.page_no) > 0) {
      const page = pages.find((item) => num(item.page_no) === num(evidence.page_no));
      if (page) return { unit: page, kind: 'page' };
    }
    if (evidence.para_no != null) {
      const paragraph = paragraphs.find((item) => num(item.para_no) === num(evidence.para_no));
      if (paragraph) return { unit: paragraph, kind: 'paragraph' };
    }
    return null;
  }

  async function loadActiveEvidence(evidenceId) {
    const evidence = evidenceById(evidenceId);
    if (!evidence) return;
    const sequence = evidenceSequenceFor(evidenceId);
    const index = sequence.indexOf(evidenceId);
    state.evidence = { evidence, sequence, index, loading: evidence.status === 'located', readerHtml: '', pageLabel: '', ocr: Boolean(evidence.ocr), note: '' };
    renderEvidenceDrawer();
    if (evidence.status !== 'located') return;
    try {
      const data = await api(`/api/conversations/${encodeURIComponent(state.conversation.id)}/papers/${evidence.document_id}/pages`);
      const found = findEvidenceUnit(data, evidence);
      if (!found) {
        state.evidence = {
          ...state.evidence,
          loading: false,
          note: tr('原文中未找到对应的可高亮位置；显示引用供人工核对。', 'No highlightable source position was found. The quote is shown for manual review.'),
        };
        renderEvidenceDrawer();
        return;
      }
      const readerHtml = evidence.status === 'located' ? highlightReader(found.unit.text, found.unit.char_start, evidence) : null;
      const label = found.kind === 'page'
        ? tr(`第 ${found.unit.page_no} 页`, `Page ${found.unit.page_no}`)
        : tr(`第 ${found.unit.para_no} 段`, `Paragraph ${found.unit.para_no}`);
      state.evidence = {
        ...state.evidence,
        loading: false,
        readerHtml,
        pageLabel: label,
        ocr: Boolean(evidence.ocr || found.unit.ocr),
        note: readerHtml ? '' : tr('未能按 char_start/char_end 精确高亮；显示原页文本。', 'Could not precisely highlight by char_start/char_end. Showing source text.'),
      };
      renderEvidenceDrawer();
    } catch (error) {
      state.evidence = {
        ...state.evidence,
        loading: false,
        note: tr('原页文本未保留或不可用；仅显示引用与位置。', 'Source page text is unavailable or no longer retained. Showing the quote and location only.'),
      };
      renderEvidenceDrawer();
    }
  }

  function openEvidence(evidenceId) {
    if (!state.result) return;
    loadActiveEvidence(evidenceId).catch(() => {});
  }

  function openHistoryEvidence(evidenceId) {
    const review = state.historyReview;
    if (!review) return;
    const evidence = review?.results?.evidence?.find((item) => item.id === evidenceId);
    if (!evidence) return;
    showModal(tr('历史证据', 'Historical evidence'), `
      <p><strong>${esc(evidence.document_title || '')}</strong> · ${esc(evidenceLocation(evidence))}</p>
      <blockquote style="border-left:3px solid var(--amber);background:rgba(251,191,36,.08);padding:10px 12px;margin:8px 0;border-radius:0 10px 10px 0">${esc(evidence.quote || '')}</blockquote>
      <p class="hint">${esc(tr('PDF 原文与解析全文未保留，历史会话只显示引用与页码，不能打开原文件。', 'The original PDF and parsed full text are not retained. History shows only the quote and page/paragraph reference.'))}</p>`,
      `<button class="btn primary" type="button" data-action="close-modal">${esc(tr('关闭', 'Close'))}</button>`);
  }

  function openConflictModal(gapId) {
    const gap = gapById(gapId);
    if (!gap) return;
    const evidence = gapEvidence(gap);
    const unique = [];
    const seen = new Set();
    evidence.forEach((item) => {
      if (!seen.has(item.document_id)) {
        seen.add(item.document_id);
        unique.push(item);
      }
    });
    if (unique.length < 2) {
      toast(tr('该缺口没有来自两篇文献的可并列证据。', 'This gap has no A/B evidence from two papers.'), 'warn');
      return;
    }
    const [left, right] = unique;
    showModal(tr('证据双栏', 'A/B evidence'), `
      <div class="conflict-grid">
        <div class="conflict-col"><h4>${esc(left.document_title || 'A')}</h4><div class="small">${esc(evidenceLocation(left))}${left.ocr ? ' · OCR' : ''}</div><blockquote>${esc(left.quote || '')}</blockquote></div>
        <div class="conflict-col"><h4>${esc(right.document_title || 'B')}</h4><div class="small">${esc(evidenceLocation(right))}${right.ocr ? ' · OCR' : ''}</div><blockquote>${esc(right.quote || '')}</blockquote></div>
      </div>
      <p class="hint" style="margin-top:12px">${esc(gap.description || gap.desc || '')}</p>`,
      `<button class="btn primary" type="button" data-action="close-modal">${esc(tr('关闭', 'Close'))}</button>`);
  }

  function openTopicModal(id) {
    const topic = topicById(id);
    if (!topic) return;
    const metrics = topic.metrics || {};
    const blocks = (topic.refs || []).map((ref) => {
      const evidence = evidenceById(ref);
      const gap = gapById(ref);
      if (evidence) {
        return `<button class="evidence-chip" type="button" data-action="open-evidence" data-id="${esc(evidence.id)}"><span class="q">“${esc(truncate(evidence.quote, 80))}”</span><span>${esc(evidence.id)}</span></button>`;
      }
      if (gap) return `<span class="pill neutral">${esc(gap.id)} · ${esc(gap.description || gap.desc || '')}</span>`;
      return `<span class="pill neutral">${esc(ref)}</span>`;
    }).join(' ');
    showModal(tr(`选题依据 · ${topic.id}`, `Topic basis · ${topic.id}`), `
      <div class="chart-flex" style="margin-bottom:12px">
        ${scoreRing(num(topic.score, num(metrics.overall)), tr('综合评分', 'Overall'), true)}
        <div style="flex:1;min-width:220px">${radarChart(metrics, topic.id || 'topic')}</div>
      </div>
      <div class="topic-reason" style="margin-bottom:12px">${esc(topic.reason || (topic.reasons || []).join(' '))}</div>
      <h3 style="margin-top:0">${esc(topic.title || '')}</h3>
      <p>${esc(topic.research_question || topic.q || '')}</p>
      <p class="muted">${esc(topic.entry_point || topic.entry || '')}</p>
      <h4 style="font-size:13px">${esc(tr('依据', 'Basis'))}</h4>
      <div class="chip-list">${blocks || '—'}</div>
      <h4 style="font-size:13px">${esc(tr('研究设计', 'Research design'))}</h4>
      <p class="small">${esc(tr('方法', 'Method'))}：${esc(topic.design?.method || '')}<br>${esc(tr('数据', 'Data'))}：${esc(topic.design?.data_source || topic.design?.data || '')}<br>${esc(tr('创新点', 'Innovation'))}：${esc(topic.design?.innovation || '')}</p>`,
      `<button class="btn primary" type="button" data-action="close-modal">${esc(tr('关闭', 'Close'))}</button>`);
  }

  function openGapTopics(gapId) {
    const topics = rankedTopics().filter((topic) => (topic.gap_ids || []).includes(gapId) || (topic.refs || []).includes(gapId));
    showModal(tr('相关选题', 'Related topics'), topics.length
      ? `<div class="cards">${topics.map((topic) => topicMetricCard(topic)).join('')}</div>`
      : `<div class="empty">${esc(tr('没有选题引用该缺口。', 'No topic references this gap.'))}</div>`,
      `<button class="btn primary" type="button" data-action="close-modal">${esc(tr('关闭', 'Close'))}</button>`);
  }

  // ---- chat ----

  function renderChatDrawer() {
    const drawer = $('#chat-drawer');
    if (!drawer || !state.chatOpen) return;
    const messages = state.messages;
    const list = messages == null
      ? `<div class="empty"><span class="spinner"></span> ${esc(tr('正在加载对话记忆…', 'Loading conversation memory…'))}</div>`
      : (messages.length
        ? messages.map((message) => `<div class="msg ${message.role === 'user' ? 'user' : 'ai'}">${esc(message.content)}<div class="muted-small" style="margin-top:4px">${esc(fmtDate(message.created_at))}</div></div>`).join('')
        : `<div class="empty">${esc(tr('还没有对话。你可以问“有哪些缺口”“哪个选题最值得做”或“证据在哪一页”。', 'No messages yet. Ask about gaps, the strongest topic, or where evidence appears.'))}</div>`);
    const pending = state.chatPending
      ? `<div class="msg user">${esc(state.chatPending)}</div><div class="msg ai"><span class="spinner"></span> ${esc(tr('思考中…', 'Thinking…'))}</div>`
      : '';
    drawer.innerHTML = `${drawerHeadForChat()}
      <div class="chat-messages" id="chat-messages">${list}${state.chatError ? `<div class="warning-box">${esc(state.chatError)}</div>` : ''}${pending}</div>
      <div class="chat-input"><input id="chat-input" maxlength="2000" placeholder="${esc(tr('询问当前会话的结果…', 'Ask about this session…'))}" ${state.chatBusy ? 'disabled' : ''}><button class="btn primary" type="button" data-action="send-chat" ${state.chatBusy ? 'disabled' : ''}>${esc(tr('发送', 'Send'))}</button></div>`;
    drawer.classList.remove('hidden');
    setTimeout(() => { const el = $('#chat-messages'); if (el) el.scrollTop = el.scrollHeight; }, 0);
  }

  function drawerHeadForChat() {
    return `<div class="drawer-head">
      <div><h3>${esc(tr('AI 对话', 'AI chat'))}</h3><div class="meta">${esc(tr('上下文包含文献元数据、缺口/选题/证据摘要与最近 50 条消息；不联网检索、不修改结果。', 'Context includes metadata, gap/topic/evidence summaries and the latest 50 messages. No web search and no result changes.'))}</div></div>
      <button class="btn ghost small" type="button" data-action="close-chat">${esc(tr('关闭', 'Close'))}</button>
    </div>`;
  }

  async function openChatDrawer() {
    if (!state.conversation || !state.result) {
      toast(tr('请先完成分析，再使用 AI 对话。', 'Complete analysis before using AI chat.'), 'warn');
      return;
    }
    state.chatOpen = true;
    state.messages = null;
    state.chatError = '';
    state.chatPending = '';
    renderChatDrawer();
    try {
      const data = await api(`/api/conversations/${encodeURIComponent(state.conversation.id)}/messages`);
      state.messages = Array.isArray(data.items) ? data.items : [];
      renderChatDrawer();
    } catch (error) {
      state.messages = [];
      state.chatError = error.message;
      renderChatDrawer();
    }
  }

  async function sendChatMessage() {
    if (!state.conversation || state.chatBusy) return;
    const input = $('#chat-input');
    const text = (input?.value || '').trim();
    if (!text) return;
    if (text.length > 2000) {
      toast(tr('消息最多 2000 字。', 'Messages can be at most 2000 characters.'), 'warn');
      return;
    }
    state.chatBusy = true;
    state.chatPending = text;
    state.chatError = '';
    renderChatDrawer();
    try {
      const data = await api(`/api/conversations/${encodeURIComponent(state.conversation.id)}/chat`, {
        method: 'POST',
        body: { message: text },
      });
      state.chatBusy = false;
      state.chatPending = '';
      const messages = await api(`/api/conversations/${encodeURIComponent(state.conversation.id)}/messages`);
      state.messages = Array.isArray(messages.items) ? messages.items : [];
      renderChatDrawer();
      if (data && data.tokens != null) toast(tr(`本次对话消耗 ${data.tokens} tokens。`, `Chat used ${data.tokens} tokens.`));
    } catch (error) {
      state.chatBusy = false;
      state.chatPending = '';
      state.chatError = error.message;
      renderChatDrawer();
      toast(error.message, 'error');
    }
  }

  // ---- history ----

  async function openHistory() {
    if (!state.authenticated) return;
    showModal(tr('对话历史', 'Conversation history'), `<div class="empty"><span class="spinner"></span> ${esc(tr('正在加载…', 'Loading…'))}</div>`);
    try {
      const [list, config] = await Promise.all([
        api('/api/conversations'),
        api('/api/config').catch(() => null),
      ]);
      if (config) {
        state.config = config;
        renderStorageWarning();
      }
      state.history = list;
      showHistoryModal(list);
    } catch (error) {
      showModal(tr('对话历史', 'Conversation history'), `<div class="warning-box">${esc(error.message)}</div>`, `<button class="btn primary" type="button" data-action="close-modal">${esc(tr('关闭', 'Close'))}</button>`);
    }
  }

  function showHistoryModal(list) {
    const rows = (list || []).length ? list.map((conversation) => `<div class="row">
      <div class="grow">
        <div class="name">${esc(conversation.name || tr('未命名会话', 'Untitled'))}${conversation.topic ? ' · ' + esc(conversation.topic) : ''}</div>
        <div class="meta">${esc(fmtDate(conversation.updated_at))} · ${esc(tr(`文献 ${conversation.document_count} 篇 · 缺口 ${conversation.gap_count} 个 · 选题 ${conversation.topic_count} 个 · token ${conversation.tokens}`, `${conversation.document_count} papers · ${conversation.gap_count} gaps · ${conversation.topic_count} topics · ${conversation.tokens} tokens`))}</div>
      </div>
      <div class="actions"><button class="btn small" type="button" data-action="history-review" data-id="${esc(conversation.id)}">${esc(tr('只读回看', 'View read-only'))}</button><button class="btn small danger" type="button" data-action="history-delete" data-id="${esc(conversation.id)}">${esc(tr('清空', 'Clear'))}</button></div>
    </div>`).join('') : `<div class="empty">${esc(tr('暂无对话记忆。创建会话并分析后会自动保存。', 'No conversation memory yet. New conversations are saved automatically.'))}</div>`;
    showModal(tr('对话历史', 'Conversation history'), `
      ${memoryPersistent() ? '' : `<div class="warning-box">${esc(storageWarningText())}</div>`}
      <p class="muted">${esc(tr('对话记忆保存对话消息、文献清单与分析结果；PDF 原文/解析全文不保存。最多保留最近 20 个会话。', 'Conversation memory stores messages, paper metadata and analysis results. PDFs and parsed full text are not retained. Up to 20 recent conversations are kept.'))}</p>
      <div class="list">${rows}</div>`,
      `<button class="btn danger" type="button" data-action="history-clear-all">${esc(tr('清空全部', 'Clear all'))}</button><button class="btn primary" type="button" data-action="close-modal">${esc(tr('关闭', 'Close'))}</button>`);
  }

  function historyMessagesHtml(conversation) {
    const messages = Array.isArray(conversation.messages) ? conversation.messages : [];
    return messages.length
      ? `<div class="history-messages">${messages.map((message) => `<div class="msg ${message.role === 'user' ? 'user' : 'ai'}">${esc(message.content)}</div>`).join('')}</div>`
      : `<div class="empty">${esc(tr('无对话消息。', 'No messages.'))}</div>`;
  }

  function historyDocumentsHtml(conversation) {
    const docs = Array.isArray(conversation.documents) ? conversation.documents : [];
    return docs.length ? `<div class="list history-docs">${docs.map((doc) => `<div class="row"><div class="grow"><div class="name">${esc(doc.title || '')}</div><div class="meta">${esc(sourceLabel(doc.source_type))} · ${esc(doc.size_label || '')} · ${num(doc.page_count)} ${esc(tr('页', 'pages'))} ${doc.ocr ? '· OCR' : ''}</div></div>${statusPill(doc.status)}</div>`).join('')}</div>` : `<div class="empty">${esc(tr('无文献清单。', 'No paper metadata.'))}</div>`;
  }

  function historyResultsHtml(conversation) {
    const result = conversation.results;
    if (!result) return `<div class="empty">${esc(tr('该会话尚未完成分析，无分析结果。', 'No analysis result for this conversation.'))}</div>`;
    const gaps = Array.isArray(result.gaps) ? result.gaps : [];
    const topics = Array.isArray(result.topics) ? result.topics : [];
    const evidence = Array.isArray(result.evidence) ? result.evidence : [];
    const plagiarism = Array.isArray(result.plagiarism) ? result.plagiarism : [];
    const partitions = Array.isArray(result.partition_matches) ? result.partition_matches : [];
    const gapHtml = gaps.length ? gaps.map((gap) => `<div class="gap-card"><div class="top"><span class="type-badge type-${gapTypeIndex(gap)}">${esc(gapTypeName(gapTypeIndex(gap)))}</span><h3>${esc(gap.description || gap.desc || '')}</h3></div>${(gap.evidence_ids || gap.refs || []).map((id) => {
      const evidenceItem = evidence.find((item) => item.id === id);
      return evidenceItem ? `<button class="evidence-chip" type="button" data-action="history-evidence" data-id="${esc(id)}"><span class="q">“${esc(truncate(evidenceItem.quote, 70))}”</span><span>${esc(id)} · ${esc(evidenceLocation(evidenceItem))}</span></button>` : '';
    }).join('')}</div>`).join('') : `<div class="empty">${esc(tr('无缺口。', 'No gaps.'))}</div>`;
    const topicHtml = topics.length ? topics.map((topic) => `<div class="card" style="margin-bottom:8px"><h3>${esc(topic.title || '')}</h3><div class="desc">${esc(topic.research_question || topic.q || '')}</div><div class="small muted">${esc(tr('依据', 'Basis'))}：${esc((topic.refs || []).join('、'))}</div></div>`).join('') : `<div class="empty">${esc(tr('无选题。', 'No topics.'))}</div>`;
    return `<div class="history-result-block">
      <div class="grid-4"><div class="stat"><div class="k">${esc(tr('文献', 'Papers'))}</div><div class="v">${conversation.documents?.length || 0}</div></div><div class="stat"><div class="k">${esc(tr('缺口', 'Gaps'))}</div><div class="v">${gaps.length}</div></div><div class="stat"><div class="k">${esc(tr('选题', 'Topics'))}</div><div class="v">${topics.length}</div></div><div class="stat"><div class="k">Token</div><div class="v">${num(result.tokens)}</div></div></div>
      <h4>${esc(tr('缺口与证据引用', 'Gaps and evidence references'))}</h4>${gapHtml}
      <h4>${esc(tr('选题', 'Topics'))}</h4>${topicHtml}
      <h4>${esc(tr('查重 / 分区', 'Similarity / partition'))}</h4>
      <p class="small muted">${esc(tr(`查重 ${plagiarism.length} 对；分区 ${partitions.length} 条。`, `${plagiarism.length} similarity pairs; ${partitions.length} partition matches.`))}</p>
      <p class="hint">${esc(tr('历史会话只读；PDF 原文未保留，证据仅显示引用与页码。', 'History is read-only. The original PDFs are not retained; evidence shows quotes and page references only.'))}</p>
    </div>`;
  }

  async function reviewHistoryConversation(conversationId) {
    try {
      const conversation = await api(`/api/conversations/${encodeURIComponent(conversationId)}`);
      state.historyReview = conversation;
      showModal(`${tr('回看会话', 'Read-only history')} · ${conversation.name || ''}`, `
        <p class="muted small">${esc(fmtDate(conversation.created_at))} ${esc(tr('创建', 'created'))} · ${esc(fmtDate(conversation.updated_at))} ${esc(tr('更新', 'updated'))}${conversation.topic ? ' · ' + esc(conversation.topic) : ''}</p>
        <h4>${esc(tr('对话消息', 'Messages'))}</h4>${historyMessagesHtml(conversation)}
        <h4>${esc(tr('上传文献清单', 'Paper metadata'))}</h4>${historyDocumentsHtml(conversation)}
        <h4>${esc(tr('分析结果', 'Analysis result'))}</h4>${historyResultsHtml(conversation)}`,
        `<button class="btn" type="button" data-action="back-history">${esc(tr('返回历史', 'Back to history'))}</button><button class="btn primary" type="button" data-action="close-modal">${esc(tr('关闭', 'Close'))}</button>`);
    } catch (error) {
      toast(error.message, 'error');
    }
  }

  async function deleteHistoryConversation(conversationId) {
    await confirmDialog(tr('清空该会话记忆', 'Clear this conversation'), tr('该会话的消息、文献清单与分析结果将删除，且不可恢复。', 'Messages, paper metadata and analysis results for this conversation will be deleted permanently.'), async () => {
      try {
        await api(`/api/conversations/${encodeURIComponent(conversationId)}`, { method: 'DELETE' });
        if (state.conversation && state.conversation.id === conversationId) {
          setActiveId('');
          resetConversationState();
          state.step = 1;
          render();
        }
        await openHistory();
        toast(tr('该会话记忆已清空。', 'Conversation memory cleared.'));
      } catch (error) {
        toast(error.message, 'error');
      }
    }, tr('清空', 'Clear'));
  }

  async function clearAllHistory() {
    await confirmDialog(tr('清空全部对话记忆', 'Clear all conversation memory'), tr('所有历史会话的消息、文献清单与分析结果将删除，且不可恢复。', 'All conversation memory will be deleted permanently.'), async () => {
      try {
        await api('/api/conversations/clear', { method: 'POST' });
        setActiveId('');
        resetConversationState();
        state.step = 1;
        render();
        closeModal();
        toast(tr('全部对话记忆已清空。', 'All conversation memory cleared.'));
      } catch (error) {
        toast(error.message, 'error');
      }
    }, tr('清空全部', 'Clear all'));
  }

  // ---- export ----

  function safeExportName(name) {
    return String(name || '文献缺口分析').replace(/[\\/:*?"<>|\x00-\x1f]+/g, '_').replace(/\s+/g, ' ').trim().slice(0, 80) || '文献缺口分析';
  }

  function predictedFilename(format) {
    const now = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    // <项目名>_<YYYYMMDD_HHMM>.<ext>
    const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}_${pad(now.getHours())}${pad(now.getMinutes())}`;
    return `${safeExportName(state.conversation?.name)}_${stamp}.${format}`;
  }

  async function loadExportPreviewDependencies() {
    if (!state.conversation || state.previewCitations || state.previewCitationsLoading) return;
    state.previewCitationsLoading = true;
    try {
      state.previewCitations = await api(`/api/conversations/${encodeURIComponent(state.conversation.id)}/citations?format=gbt`);
    } catch (_) {
      state.previewCitations = null;
    } finally {
      state.previewCitationsLoading = false;
      if (state.step === 6) renderStep6();
    }
  }

  function exportPreviewHtml(result) {
    const docs = resultDocuments();
    const gaps = resultGaps();
    const topics = rankedTopics();
    const evidence = resultEvidence();
    const citations = state.previewCitations?.items || [];
    const plagiarism = Array.isArray(result.plagiarism) ? result.plagiarism : [];
    const partitions = Array.isArray(result.partition_matches) ? result.partition_matches : [];
    return `<div class="export-preview">
      <h4>${esc(tr('项目信息', 'Project'))}</h4>
      <p>${esc(state.conversation?.name || '')}${state.conversation?.topic ? ' · ' + esc(state.conversation.topic) : ''}<br>${esc(tr('文献数量', 'Papers'))}：${docs.length} · Token：${num(result.tokens)}</p>
      <h4>${esc(tr('文献与引用', 'Papers and citations'))}</h4>
      ${citations.length ? citations.map((item) => `<p>${esc(item.citation)}</p>`).join('') : `<p>${esc(tr('导出时将包含 GB/T 7714-2015 与 APA 7th 引用。', 'Export includes GB/T 7714-2015 and APA 7th citations.'))}</p>`}
      <h4>${esc(tr('缺口', 'Gaps'))}</h4>
      ${gaps.length ? gaps.map((gap) => `<p>${esc(gap.id)} · ${esc(gap.description || gap.desc || '')}</p>`).join('') : `<p>${esc(tr('本次未发现缺口。', 'No gaps found.'))}</p>`}
      <h4>${esc(tr('选题与研究设计', 'Topics and research design'))}</h4>
      ${topics.length ? topics.map((topic) => `<p>${esc(topic.id)} · ${esc(topic.title || '')}</p>`).join('') : `<p>${esc(tr('暂无选题。', 'No topics.'))}</p>`}
      <h4>${esc(tr('证据', 'Evidence'))}</h4>
      <p>${esc(tr(`共 ${evidence.length} 条；已定位 ${evidence.filter((item) => item.status === 'located').length} 条，需人工核对 ${evidence.filter((item) => item.status === 'manual_review').length} 条。`, `${evidence.length} items; ${evidence.filter((item) => item.status === 'located').length} located, ${evidence.filter((item) => item.status === 'manual_review').length} manual review.`))}</p>
      <h4>${esc(tr('查重摘要', 'Similarity summary'))}</h4>
      <p>${esc(tr(`共 ${plagiarism.length} 对；高相似 ${plagiarism.filter((pair) => pair.high_similarity).length} 对。`, `${plagiarism.length} pairs; ${plagiarism.filter((pair) => pair.high_similarity).length} high similarity.`))}</p>
      <h4>${esc(tr('期刊分区', 'Journal partition'))}</h4>
      <p>${esc(tr(`共 ${partitions.length} 条匹配记录。`, `${partitions.length} partition matches.`))}</p>
      <h4>${esc(tr('Token 用量', 'Token usage'))}</h4>
      <p>${esc(tr(`总计 ${num(result.tokens)}；输入 ${num(result.token_usage?.input)}，输出 ${num(result.token_usage?.output)}。`, `Total ${num(result.tokens)}; input ${num(result.token_usage?.input)}, output ${num(result.token_usage?.output)}.`))}</p>
    </div>`;
  }

  function renderStep6() {
    if (!state.result) {
      toast(tr('请先完成分析。', 'Complete analysis first.'), 'warn');
      state.step = 4;
      render();
      return;
    }
    const manual = resultEvidence().filter((item) => item.status === 'manual_review');
    const formats = [['md', 'Markdown (.md)'], ['pdf', 'PDF (.pdf)'], ['docx', 'Word (.docx)']];
    $('#step-content').innerHTML = `
      <div class="panel">
        <div class="panel-head"><div><h2>${esc(tr('导出结果', 'Export results'))}</h2><p>${esc(tr('选择一种格式；文件包含项目信息、文献与引用、缺口、选题/研究设计、证据、查重摘要、分区与 token，不包含全文或页文本。', 'Choose a format. The file includes project info, papers/citations, gaps, topics/design, evidence, similarity summary, partition and tokens. It does not include full text or page text.'))}</p></div><span class="badge session-only">${esc(tr('不含全文', 'No full text'))}</span></div>
        <div class="grid-2">
          <div>
            <h3 style="font-size:14px;margin:0 0 8px">${esc(tr('选择格式', 'Choose format'))}</h3>
            ${formats.map(([value, label]) => `<label class="field" style="display:flex;align-items:center;gap:8px;margin-bottom:8px"><input type="radio" name="export-format" value="${value}" ${state.exportFormat === value ? 'checked' : ''} style="width:auto;margin:0"> ${esc(label)}</label>`).join('')}
            <p class="hint">${esc(tr('文件名：', 'Filename: '))}${esc(state.exportFilename || predictedFilename(state.exportFormat))}</p>
          </div>
          <div>
            <h3 style="font-size:14px;margin:0 0 8px">${esc(tr('章节预览', 'Chapter preview'))}</h3>
            ${exportPreviewHtml(state.result)}
          </div>
        </div>
        ${manual.length ? `<div class="warning-box">
          <strong>${esc(tr(`有 ${manual.length} 条证据需人工核对`, `${manual.length} evidence item(s) need manual review`))}</strong><br>
          ${esc(tr('待核对 ID：', 'IDs: '))}${manual.map((item) => esc(item.id)).join('、')}<br>
          <label style="display:flex;align-items:center;gap:8px;margin-top:8px"><input type="checkbox" id="export-confirm" ${state.manualConfirmed ? 'checked' : ''} style="width:auto"> ${esc(tr('我已核对并同意在导出中标注「需人工核对」', 'I reviewed these and accept the “manual review” labels in the export'))}</label>
          <p class="hint" style="margin-top:6px">${esc(tr('未确认时前端与后端都会阻止静默导出。', 'Export is blocked until confirmed, both in the UI and by the backend.'))}</p>
        </div>` : ''}
        ${state.exportError ? `<div class="warning-box">${esc(state.exportError)}</div>` : ''}
        <div class="action-bar">
          <div class="left">${esc(tr('第 6 / 6 步 · 导出后可结束会话', 'Step 6 / 6 · You can end the session after exporting'))}</div>
          <div class="btn-row">
            <button class="btn" type="button" data-action="goto-step" data-step="5">${esc(tr('上一步', 'Back'))}</button>
            <button class="btn primary" type="button" data-action="export" ${state.exportBusy ? 'disabled' : ''}>${esc(tr(state.exportBusy ? '生成中…' : '生成并下载', state.exportBusy ? 'Generating…' : 'Generate and download'))}</button>
            <button class="btn danger" type="button" data-action="logout">${esc(tr('结束会话', 'End session'))}</button>
          </div>
        </div>
      </div>`;
    renderSteps();
    updateStatusbar();
  }

  async function exportResults() {
    if (!state.result || !state.conversation || state.exportBusy) return;
    const manual = resultEvidence().filter((item) => item.status === 'manual_review');
    if (manual.length && !state.manualConfirmed) {
      state.exportError = tr(`有 ${manual.length} 条需人工核对证据，请先勾选确认。`, `${manual.length} evidence item(s) need manual review. Confirm them first.`);
      renderStep6();
      toast(state.exportError, 'warn');
      return;
    }
    state.exportBusy = true;
    state.exportError = '';
    state.exportFilename = '';
    renderStep6();
    try {
      const response = await fetch(`/api/conversations/${encodeURIComponent(state.conversation.id)}/export`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          format: state.exportFormat,
          confirm_manual_review: state.manualConfirmed,
        }),
      });
      if (response.status === 401) {
        handleUnauthorized();
        return;
      }
      if (!response.ok) {
        let payload = null;
        try { payload = await response.json(); } catch (_) { payload = null; }
        const detail = payload && payload.detail;
        state.exportError = detailMessage(detail) || tr(`导出失败（HTTP ${response.status}）`, `Export failed (HTTP ${response.status})`);
        if (response.status === 409 && detail && Array.isArray(detail.manual_review_ids)) {
          state.manualConfirmed = false;
          state.exportError = tr(`请先确认需人工核对证据：${detail.manual_review_ids.join('、')}`, `Confirm manual-review evidence first: ${detail.manual_review_ids.join(', ')}`);
        }
        state.exportBusy = false;
        renderStep6();
        toast(state.exportError, 'error');
        return;
      }
      const blob = await response.blob();
      const disposition = response.headers.get('content-disposition') || '';
      let filename = '';
      let match = disposition.match(/filename\*=utf-8''([^;]+)/i);
      if (match) filename = decodeURIComponent(match[1]);
      if (!filename) {
        match = disposition.match(/filename="?([^";]+)"?/i);
        if (match) filename = match[1];
      }
      if (!filename) filename = predictedFilename(state.exportFormat);
      const objectUrl = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = objectUrl;
      anchor.download = filename;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(objectUrl), 4000);
      state.exportFilename = filename;
      state.exportBusy = false;
      renderStep6();
      toast(tr(`已生成 ${filename}`, `Generated ${filename}`));
    } catch (error) {
      state.exportBusy = false;
      state.exportError = error.message || tr('导出失败，请改用其它格式。', 'Export failed. Try another format.');
      renderStep6();
      toast(state.exportError, 'error');
    }
  }

  // ---- event handlers and boot ----

  document.addEventListener('click', (event) => {
    const button = event.target.closest('[data-action]');
    if (!button) return;
    const action = button.dataset.action;
    (async () => {
      try {
        if (action === 'toggle-lang') {
          setLanguage(state.lang === 'zh' ? 'en' : 'zh');
          return;
        }
        if (action === 'logout') {
          confirmDialog(tr('结束会话', 'End session'), tr('退出后当前会话的 PDF 原文、解析全文与临时文件清空；对话记忆（消息+文献清单+分析结果）保留，可在「对话历史」回看或清空。', 'On sign-out, current PDFs, parsed text and temporary files are cleared. Conversation memory (messages + metadata + results) is retained and can be reviewed or cleared in history.'), () => logout(), tr('退出登录', 'Sign out'));
          return;
        }
        if (action === 'close-modal') {
          closeModal();
          return;
        }
        if (action === 'goto-step') {
          goStep(Number(button.dataset.step));
          return;
        }
        if (action === 'focus-new-session') {
          const input = $('#new-name');
          if (input) {
            input.scrollIntoView({ behavior: 'smooth', block: 'center' });
            setTimeout(() => input.focus(), 260);
          }
          return;
        }
        if (action === 'create-conversation') {
          await createConversationFromForm();
          return;
        }
        if (action === 'import-tab') {
          rememberImportDrafts();
          state.importTab = button.dataset.tab || 'file';
          renderStep2();
          return;
        }
        if (action === 'pick-files') {
          chooseFiles();
          return;
        }
        if (action === 'add-paste') {
          await addPasteAndRefresh();
          return;
        }
        if (action === 'search-papers') {
          await runAcademicSearch();
          return;
        }
        if (action === 'import-search') {
          await importSelectedSearchResults();
          return;
        }
        if (action === 'delete-paper') {
          await deletePaper(Number(button.dataset.id));
          return;
        }
        if (action === 'retry-paper') {
          await retryPaper(Number(button.dataset.id));
          return;
        }
        if (action === 'supplement-paper') {
          openSupplementModal(Number(button.dataset.id));
          return;
        }
        if (action === 'start-analysis') {
          await startAnalysis();
          return;
        }
        if (action === 'result-tab') {
          await selectResultTab(button.dataset.tab);
          return;
        }
        if (action === 'gap-filter') {
          state.gapFilter = button.dataset.type;
          renderStep5();
          return;
        }
        if (action === 'evidence-filter') {
          state.evidenceFilter = button.dataset.status;
          renderStep5();
          return;
        }
        if (action === 'open-evidence') {
          closeModal();
          openEvidence(button.dataset.id);
          return;
        }
        if (action === 'close-evidence') {
          closeEvidenceDrawer();
          return;
        }
        if (action === 'evidence-prev' || action === 'evidence-next') {
          if (!state.evidence) return;
          const delta = action === 'evidence-prev' ? -1 : 1;
          const nextIndex = state.evidence.index + delta;
          const nextId = state.evidence.sequence[nextIndex];
          if (nextId) await loadActiveEvidence(nextId);
          return;
        }
        if (action === 'open-conflict') {
          openConflictModal(button.dataset.id);
          return;
        }
        if (action === 'open-topic') {
          openTopicModal(button.dataset.id);
          return;
        }
        if (action === 'open-gap-topics') {
          openGapTopics(button.dataset.id);
          return;
        }
        if (action === 'open-chat') {
          await openChatDrawer();
          return;
        }
        if (action === 'close-chat') {
          closeChatDrawer();
          return;
        }
        if (action === 'send-chat') {
          await sendChatMessage();
          return;
        }
        if (action === 'open-history') {
          await openHistory();
          return;
        }
        if (action === 'history-review') {
          await reviewHistoryConversation(button.dataset.id);
          return;
        }
        if (action === 'history-delete') {
          await deleteHistoryConversation(button.dataset.id);
          return;
        }
        if (action === 'history-clear-all') {
          await clearAllHistory();
          return;
        }
        if (action === 'back-history') {
          await openHistory();
          return;
        }
        if (action === 'history-evidence') {
          openHistoryEvidence(button.dataset.id);
          return;
        }
        if (action === 'citation-format') {
          await loadCitations(button.dataset.format);
          return;
        }
        if (action === 'reload-plagiarism') {
          state.plagiarism = null;
          await loadPlagiarism();
          return;
        }
        if (action === 'reload-partition') {
          state.partition = null;
          await loadPartition();
          return;
        }
        if (action === 'pick-partition') {
          $('#partition-file')?.click();
          return;
        }
        if (action === 'translate') {
          await runTranslation();
          return;
        }
        if (action === 'toggle-translation') {
          state.translation.showOriginal = !state.translation.showOriginal;
          renderStep5();
          return;
        }
        if (action === 'toggle-auto-translation') {
          const entry = state.translation.auto[Number(state.translation.docId)];
          if (entry) {
            entry.showOriginal = !entry.showOriginal;
            renderStep5();
          }
          return;
        }
        if (action === 'retry-auto-translation') {
          await ensureAutoTranslations(Number(state.translation.docId), { retry: true });
          return;
        }
        if (action === 'export') {
          await exportResults();
          return;
        }
      } catch (error) {
        toast(error.message || String(error), 'error');
      }
    })();
  });

  document.addEventListener('change', (event) => {
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;
    if (target.id === 'file-input') {
      const files = Array.from(target.files || []);
      target.value = '';
      uploadPdfFiles(files).catch((error) => toast(error.message, 'error'));
      return;
    }
    if (target.id === 'partition-file') {
      const file = target.files && target.files[0];
      target.value = '';
      if (file) uploadPartitionFile(file).catch((error) => toast(error.message, 'error'));
      return;
    }
    if (target.id === 'translation-doc') {
      const docId = Number(target.value);
      if (!docId) return;
      state.translation.docId = docId;
      state.translation.response = null;
      state.translation.error = '';
      state.translation.showOriginal = false;
      renderStep5();
      ensureAutoTranslations(docId).catch(() => {});
      return;
    }
    if (target.name === 'export-format') {
      state.exportFormat = target.value;
      state.exportFilename = '';
      if (state.step === 6) renderStep6();
      return;
    }
    if (target.id === 'export-confirm') {
      state.manualConfirmed = Boolean(target.checked);
      return;
    }
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && event.target && event.target.id === 'chat-input') {
      event.preventDefault();
      sendChatMessage().catch((error) => toast(error.message, 'error'));
      return;
    }
    if (event.key === 'Escape') {
      closeModal();
      closeEvidenceDrawer();
      closeChatDrawer();
    }
  });

  window.addEventListener('unhandledrejection', (event) => {
    event.preventDefault();
    toast(tr('操作失败，请稍后重试。', 'Action failed. Please try again.'), 'error');
  });

  $('#login-form')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const errorElement = $('#login-error');
    if (errorElement) {
      errorElement.textContent = '';
      errorElement.classList.add('hidden');
    }
    const button = $('#login-submit');
    if (button) button.disabled = true;
    try {
      await login(($('#login-user')?.value || '').trim(), $('#login-pass')?.value || '');
    } catch (error) {
      if (errorElement) {
        errorElement.textContent = error.message;
        errorElement.classList.remove('hidden');
      }
    } finally {
      if (button) button.disabled = false;
      $('#login-pass').value = '';
    }
  });

  render = renderApp;
  applyStaticLanguage();
  boot().catch(() => showLoginScreen());
})();
