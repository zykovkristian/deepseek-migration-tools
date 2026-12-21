/* DeepSeek export v3 -> Qwen Studio import JSON. Runs fully in the browser. */
(function (globalScope) {
  'use strict';

  const NAMESPACE_URL = '6ba7b811-9dad-11d1-80b4-00c04fd430c8';
  const DEFAULT_USER_ID = '00000000-0000-0000-0000-000000000000';
  const ANSWER_TYPES = new Set(['RESPONSE', 'TEMPLATE_RESPONSE', 'CONTENT_RISK']);
  const LIMITS = {
    maxJsonFiles: 5000,
    maxFileBytes: 64 * 1024 * 1024,
    maxTotalBytes: 512 * 1024 * 1024,
    maxSessions: 5000,
  };

  class ArchiveError extends Error {
    constructor(message) {
      super(message);
      this.name = 'ArchiveError';
    }
  }

  function bytesToUuid(bytes) {
    const hex = Array.from(bytes, function (b) { return b.toString(16).padStart(2, '0'); });
    return [
      hex.slice(0, 4).join(''),
      hex.slice(4, 6).join(''),
      hex.slice(6, 8).join(''),
      hex.slice(8, 10).join(''),
      hex.slice(10, 16).join(''),
    ].join('-');
  }

  function uuidToBytes(uuid) {
    const clean = String(uuid).replace(/-/g, '');
    const out = new Uint8Array(16);
    for (let i = 0; i < 16; i += 1) {
      out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
    }
    return out;
  }

  function sha1Bytes(input) {
    const bytes = input;
    const bitLength = bytes.length * 8;
    const paddedLength = (((bytes.length + 8) >> 6) + 1) << 6;
    const data = new Uint8Array(paddedLength);
    data.set(bytes);
    data[bytes.length] = 0x80;
    const view = new DataView(data.buffer);
    view.setUint32(paddedLength - 8, Math.floor(bitLength / 0x100000000));
    view.setUint32(paddedLength - 4, bitLength >>> 0);

    let h0 = 0x67452301;
    let h1 = 0xefcdab89;
    let h2 = 0x98badcfe;
    let h3 = 0x10325476;
    let h4 = 0xc3d2e1f0;
    const w = new Uint32Array(80);

    for (let offset = 0; offset < paddedLength; offset += 64) {
      for (let i = 0; i < 16; i += 1) {
        w[i] = view.getUint32(offset + i * 4);
      }
      for (let i = 16; i < 80; i += 1) {
        const x = w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16];
        w[i] = (x << 1) | (x >>> 31);
      }
      let a = h0;
      let b = h1;
      let c = h2;
      let d = h3;
      let e = h4;
      for (let i = 0; i < 80; i += 1) {
        let f;
        let k;
        if (i < 20) {
          f = (b & c) | (~b & d);
          k = 0x5a827999;
        } else if (i < 40) {
          f = b ^ c ^ d;
          k = 0x6ed9eba1;
        } else if (i < 60) {
          f = (b & c) | (b & d) | (c & d);
          k = 0x8f1bbcdc;
        } else {
          f = b ^ c ^ d;
          k = 0xca62c1d6;
        }
        const temp = ((((a << 5) | (a >>> 27)) + f + e + k + w[i]) | 0);
        e = d;
        d = c;
        c = (b << 30) | (b >>> 2);
        b = a;
        a = temp;
      }
      h0 = (h0 + a) | 0;
      h1 = (h1 + b) | 0;
      h2 = (h2 + c) | 0;
      h3 = (h3 + d) | 0;
      h4 = (h4 + e) | 0;
    }

    const out = new Uint8Array(20);
    const outView = new DataView(out.buffer);
    outView.setUint32(0, h0 >>> 0);
    outView.setUint32(4, h1 >>> 0);
    outView.setUint32(8, h2 >>> 0);
    outView.setUint32(12, h3 >>> 0);
    outView.setUint32(16, h4 >>> 0);
    return out;
  }

  /* UUIDv5 (RFC 4122, URL namespace) must stay byte-identical to
     uuid.uuid5(NAMESPACE_URL, "deepseek:<session>:<message>") in scripts/convert_to_qwen.py;
     tests/test_web_app.cjs pins a golden value so browser and CLI produce the same IDs. */
  function messageUuid(sessionId, messageId) {
    const encoder = new TextEncoder();
    const nameBytes = encoder.encode('deepseek:' + String(sessionId) + ':' + String(messageId));
    const namespace = uuidToBytes(NAMESPACE_URL);
    const joined = new Uint8Array(namespace.length + nameBytes.length);
    joined.set(namespace, 0);
    joined.set(nameBytes, namespace.length);
    const hash = sha1Bytes(joined).slice(0, 16);
    hash[6] = (hash[6] & 0x0f) | 0x50;
    hash[8] = (hash[8] & 0x3f) | 0x80;
    return bytesToUuid(hash);
  }

  function randomUuid() {
    const bytes = new Uint8Array(16);
    if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
      crypto.getRandomValues(bytes);
    } else {
      for (let i = 0; i < bytes.length; i += 1) {
        bytes[i] = Math.floor(Math.random() * 256);
      }
    }
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    return bytesToUuid(bytes);
  }

  function parseTimestamp(value) {
    if (typeof value !== 'string' || !value) {
      return null;
    }
    let text = value;
    if (!/(Z|[+-]\d\d:?\d\d)$/.test(text)) {
      text += 'Z';
    }
    text = text.replace(/([+-]\d\d)(\d\d)$/, '$1:$2');
    const ms = Date.parse(text);
    return Number.isNaN(ms) ? null : Math.floor(ms / 1000);
  }

  function activeMessages(session) {
    const messages = Array.isArray(session && session.messages) ? session.messages : [];
    const byId = new Map();
    for (const message of messages) {
      if (message && message.id !== undefined && message.id !== null) {
        byId.set(message.id, message);
      }
    }
    const chain = [];
    const seen = new Set();
    let cursor = session ? session.current_message_id : undefined;
    while (cursor !== undefined && cursor !== null && byId.has(cursor) && !seen.has(cursor)) {
      seen.add(cursor);
      const node = byId.get(cursor);
      chain.push(node);
      cursor = node.parent_id;
    }
    chain.reverse();
    return chain;
  }

  function userContent(message) {
    const fragments = Array.isArray(message && message.fragments) ? message.fragments : [];
    const parts = [];
    for (const fragment of fragments) {
      if (fragment && fragment.type === 'REQUEST' && typeof fragment.content === 'string' && fragment.content.trim()) {
        parts.push(fragment.content);
      }
    }
    const text = parts.join('\n\n');
    if (text.trim()) {
      return text;
    }
    const names = [];
    for (const fragment of fragments) {
      if (!fragment || fragment.type !== 'FILE') {
        continue;
      }
      for (const item of fragment.files || []) {
        if (item && typeof item.file_name === 'string' && item.file_name.trim()) {
          names.push(item.file_name.trim());
        }
      }
    }
    if (names.length) {
      return names.map(function (name) { return '[Вложение: ' + name + ']'; }).join('\n');
    }
    return text;
  }

  function assistantParts(message) {
    const fragments = Array.isArray(message && message.fragments) ? message.fragments : [];
    const think = [];
    const answer = [];
    for (const fragment of fragments) {
      if (!fragment || typeof fragment.content !== 'string' || !fragment.content.trim()) {
        continue;
      }
      if (fragment.type === 'THINK') {
        think.push(fragment.content);
      } else if (ANSWER_TYPES.has(fragment.type)) {
        answer.push(fragment.content);
      }
    }
    return { think: think.join('\n\n'), answer: answer.join('\n\n') };
  }

  function contentItem(text, phase) {
    return {
      content: text,
      phase: phase,
      status: 'finished',
      extra: null,
      role: 'assistant',
      usage: null,
    };
  }

  function buildQwenChat(session, options) {
    const opts = options || {};
    const sessionId = String(session.id);
    const active = opts.active || activeMessages(session);
    const createdAt = parseTimestamp(session.inserted_at) || 0;
    const updatedAt = parseTimestamp(session.updated_at) || createdAt;
    const qids = active.map(function (message) {
      return messageUuid(sessionId, message.id);
    });
    const qmessages = [];
    let previousTs = createdAt;

    for (let index = 0; index < active.length; index += 1) {
      const message = active[index];
      const qid = qids[index];
      const parentId = index > 0 ? qids[index - 1] : null;
      const children = index + 1 < qids.length ? [qids[index + 1]] : [];
      let timestamp = parseTimestamp(message.inserted_at);
      if (timestamp === null) {
        timestamp = previousTs;
      }
      previousTs = timestamp;

      if (message.role === 'USER') {
        qmessages.push({
          id: qid,
          role: 'user',
          content: userContent(message),
          models: [],
          chat_type: null,
          sub_chat_type: null,
          edited: false,
          error: null,
          extra: null,
          feature_config: null,
          parentId: parentId,
          turn_id: null,
          childrenIds: children,
          files: [],
          timestamp: timestamp,
        });
        continue;
      }

      const parts = assistantParts(message);
      const items = [];
      if (parts.think.trim()) {
        items.push(contentItem(parts.think, 'think'));
      }
      if (parts.answer.trim()) {
        items.push(contentItem(parts.answer, 'answer'));
      }
      qmessages.push({
        role: 'assistant',
        content: '',
        reasoning_content: null,
        chat_type: null,
        sub_chat_type: null,
        model: null,
        modelName: null,
        modelIdx: 0,
        id: qid,
        parentId: parentId,
        childrenIds: children,
        feature_config: null,
        content_list: items,
        is_stop: false,
        edited: false,
        error: null,
        meta: {},
        extra: null,
        feedbackId: null,
        turn_id: null,
        annotation: null,
        done: true,
        info: null,
        timestamp: timestamp,
      });
    }

    const currentId = qids.length ? qids[qids.length - 1] : null;
    const last = qmessages[qmessages.length - 1];
    const currentResponseIds = last && last.role === 'assistant' ? [last.id] : [];
    const historyMessages = {};
    for (const message of qmessages) {
      historyMessages[message.id] = message;
    }
    const preservePinned = Boolean(opts.preservePinned);
    const pinned = preservePinned && Boolean(opts.pinned !== undefined ? opts.pinned : session.pinned);

    return {
      id: sessionId,
      user_id: DEFAULT_USER_ID,
      title: String(opts.title !== undefined ? opts.title : (session.title || 'Untitled Conversation')),
      chat: {
        history: {
          messages: historyMessages,
          currentId: currentId,
          currentResponseIds: currentResponseIds,
        },
        models: null,
        messages: qmessages,
      },
      updated_at: updatedAt,
      created_at: createdAt,
      share_id: null,
      archived: false,
      pinned: pinned,
      meta: createdAt ? { timestamp: createdAt * 1000, tags: [] } : { tags: [] },
      folder_id: null,
      currentResponseIds: currentResponseIds,
      currentId: currentId,
      chat_type: null,
      models: null,
    };
  }

  function byteLength(text) {
    return new TextEncoder().encode(text).length;
  }

  function yieldToUi() {
    return new Promise(function (resolve) { setTimeout(resolve, 0); });
  }

  async function buildBatches(chats, options, onProgress) {
    const opts = options || {};
    const maxChats = Math.max(1, Math.floor(Number(opts.maxChats) || 50));
    const maxBytes = Math.max(1, Math.floor(Number(opts.maxBytes) || 10 * 1024 * 1024));
    const preservePinned = Boolean(opts.preservePinned);
    const result = [];
    let batch = [];
    let batchBytes = 0;
    let batchMessages = 0;

    function flush() {
      if (!batch.length) {
        return;
      }
      const payload = { success: true, request_id: randomUuid(), data: batch };
      const json = JSON.stringify(payload);
      result.push({
        name: 'qwen-import-' + String(result.length + 1).padStart(3, '0') + '.json',
        blob: new Blob([json], { type: 'application/json;charset=utf-8' }),
        chats: batch.length,
        messages: batchMessages,
        bytes: byteLength(json),
      });
      batch = [];
      batchBytes = 0;
      batchMessages = 0;
    }

    for (let index = 0; index < chats.length; index += 1) {
      const chat = chats[index];
      const qchat = buildQwenChat(chat.session, {
        preservePinned: preservePinned,
        pinned: chat.pinned,
        active: chat.active,
        title: chat.title,
      });
      const serialized = JSON.stringify(qchat);
      const size = byteLength(serialized);
      const messageCount = qchat.chat.messages.length;
      if (batch.length && (batch.length >= maxChats || batchBytes + size > maxBytes)) {
        flush();
      }
      batch.push(qchat);
      batchBytes += size;
      batchMessages += messageCount;
      if (onProgress && ((index + 1) % 25 === 0 || index + 1 === chats.length)) {
        onProgress(index + 1, chats.length);
      }
      if (index % 30 === 29) {
        await yieldToUi();
      }
    }
    flush();
    return result;
  }

  function normalizeTitle(value) {
    const text = String(value || '').replace(/\s+/g, ' ').trim();
    return text || 'Без названия';
  }

  function formatDate(epochSeconds) {
    if (!epochSeconds) {
      return '—';
    }
    return new Date(epochSeconds * 1000).toISOString().slice(0, 10);
  }

  function formatBytes(bytes) {
    if (bytes < 1024) {
      return bytes + ' Б';
    }
    if (bytes < 1024 * 1024) {
      return (bytes / 1024).toFixed(1).replace('.', ',') + ' КБ';
    }
    return (bytes / (1024 * 1024)).toFixed(1).replace('.', ',') + ' МБ';
  }

  function formatInt(value) {
    return new Intl.NumberFormat('ru-RU').format(value);
  }

  function relativePathOf(file) {
    return String(file.webkitRelativePath || file.name || '');
  }

  async function parseArchiveFiles(fileList, onProgress) {
    const files = Array.from(fileList || []);
    const jsonFiles = files.filter(function (file) {
      return /\.json$/i.test(relativePathOf(file));
    });
    if (!jsonFiles.length) {
      throw new ArchiveError('Среди выбранных файлов нет JSON. Выберите распакованную папку экспорта DeepSeek с manifest.json и chat_sessions.');
    }
    if (jsonFiles.length > LIMITS.maxJsonFiles) {
      throw new ArchiveError('Слишком много JSON-файлов: ' + jsonFiles.length + ', максимум ' + LIMITS.maxJsonFiles + '.');
    }
    let declaredBytes = 0;
    for (const file of jsonFiles) {
      const fileSize = Number(file.size) || 0;
      declaredBytes += fileSize;
      if (fileSize > LIMITS.maxFileBytes) {
        throw new ArchiveError('JSON-файл больше допустимых ' + formatBytes(LIMITS.maxFileBytes) + '.');
      }
    }
    if (declaredBytes > LIMITS.maxTotalBytes) {
      throw new ArchiveError('Суммарный размер JSON больше допустимых ' + formatBytes(LIMITS.maxTotalBytes) + '.');
    }

    const total = jsonFiles.length;
    let done = 0;
    let readFailures = 0;
    let manifest = null;
    let indexData = null;
    const sessionsById = new Map();
    const seenAsSession = new Set();
    let cursor = 0;

    async function worker() {
      while (cursor < jsonFiles.length) {
        const current = cursor;
        cursor += 1;
        const file = jsonFiles[current];
        try {
          const raw = await file.text();
          const parsed = JSON.parse(raw.replace(/^\uFEFF/, ''));
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            if (typeof parsed.export_format_version !== 'undefined') {
              manifest = parsed;
            } else if (Array.isArray(parsed.messages) && parsed.id !== undefined && parsed.id !== null) {
              if (!seenAsSession.has(parsed.id)) {
                seenAsSession.add(parsed.id);
                sessionsById.set(parsed.id, parsed);
              }
            } else if (file.name === 'user.json') {
              /* account metadata is intentionally ignored */
            }
          } else if (Array.isArray(parsed) && /chat_session_index/i.test(relativePathOf(file))) {
            indexData = parsed;
          }
        } catch (error) {
          readFailures += 1;
        }
        done += 1;
        if (onProgress && (done % 5 === 0 || done === total)) {
          await onProgress(done, total);
        }
        if (done % 12 === 0) {
          await yieldToUi();
        }
      }
    }

    const workerCount = Math.min(8, jsonFiles.length);
    await Promise.all(Array.from({ length: workerCount }, function () { return worker(); }));

    if (!manifest) {
      throw new ArchiveError('Не найден manifest.json. Выберите всю папку экспорта DeepSeek: в ней должны лежать manifest.json, chat_session_index.json и папка chat_sessions.');
    }
    if (Number(manifest.export_format_version) !== 3) {
      throw new ArchiveError('Поддерживается официальный экспорт DeepSeek версии 3. В выбранном manifest.json указана версия: ' + String(manifest.export_format_version) + '. Старые форматы пока не поддерживаются.');
    }
    if (!sessionsById.size) {
      throw new ArchiveError('Не найдено ни одного файла чата. Проверьте, что в выбор попала папка chat_sessions с JSON-файлами экспорта.');
    }
    if (sessionsById.size > LIMITS.maxSessions) {
      throw new ArchiveError('Слишком много чатов в архиве: ' + sessionsById.size + ', максимум ' + LIMITS.maxSessions + '.');
    }

    const indexMap = new Map();
    if (Array.isArray(indexData)) {
      for (const item of indexData) {
        if (item && item.id) {
          indexMap.set(String(item.id), item);
        }
      }
    }

    const chats = Array.from(sessionsById.values()).map(function (session) {
      const meta = indexMap.get(String(session.id)) || {};
      const active = activeMessages(session);
      const rawTitle = (session.title !== undefined && String(session.title).trim()) ? session.title : meta.title;
      const title = normalizeTitle(rawTitle);
      const insertedAt = parseTimestamp(session.inserted_at) || parseTimestamp(meta.inserted_at) || 0;
      const updatedAt = parseTimestamp(session.updated_at) || parseTimestamp(meta.updated_at) || insertedAt;
      const pinned = session.pinned !== undefined ? Boolean(session.pinned) : Boolean(meta.pinned);
      return {
        id: String(session.id),
        session: session,
        active: active,
        title: title,
        searchText: title.toLowerCase(),
        insertedAt: insertedAt,
        updatedAt: updatedAt,
        messageCount: active.length,
        pinned: pinned,
        dateLabel: formatDate(updatedAt),
      };
    });
    chats.sort(function (a, b) {
      return b.updatedAt - a.updatedAt || a.id.localeCompare(b.id);
    });

    return {
      chats: chats,
      readFailures: readFailures,
      stats: {
        files: files.length,
        jsonFiles: total,
        sessions: chats.length,
        pinned: chats.filter(function (chat) { return chat.pinned; }).length,
        messages: chats.reduce(function (sum, chat) { return sum + chat.messageCount; }, 0),
      },
    };
  }

  async function walkEntry(entry, output) {
    if (!entry) {
      return;
    }
    if (entry.isFile) {
      await new Promise(function (resolve) {
        entry.file(function (file) {
          output.push(file);
          resolve();
        }, function () { resolve(); });
      });
      return;
    }
    if (entry.isDirectory) {
      const reader = entry.createReader();
      while (true) {
        const batch = await new Promise(function (resolve) {
          reader.readEntries(function (entries) { resolve(entries); }, function () { resolve([]); });
        });
        if (!batch.length) {
          break;
        }
        for (const child of batch) {
          await walkEntry(child, output);
        }
      }
    }
  }

  async function filesFromDataTransfer(dataTransfer) {
    const entries = [];
    if (dataTransfer.items) {
      for (const item of Array.from(dataTransfer.items)) {
        if (item.kind === 'file' && typeof item.webkitGetAsEntry === 'function') {
          const entry = item.webkitGetAsEntry();
          if (entry) {
            entries.push(entry);
          }
        }
      }
    }
    if (entries.length) {
      const output = [];
      for (const entry of entries) {
        await walkEntry(entry, output);
      }
      return output;
    }
    return Array.from(dataTransfer.files || []);
  }

  function init() {
    const byId = function (id) { return document.getElementById(id); };
    const els = {
      dropzone: byId('dropzone'),
      pickFolder: byId('pick-folder'),
      pickFiles: byId('pick-files'),
      folderInput: byId('folder-input'),
      filesInput: byId('files-input'),
      loading: byId('loading'),
      loadingLabel: byId('loading-label'),
      progressTrack: byId('progress-track'),
      progressBar: byId('progress-bar'),
      errorPanel: byId('error-panel'),
      errorMessage: byId('error-message'),
      retryButton: byId('retry-button'),
      workspace: byId('workspace'),
      parseNote: byId('parse-note'),
      statChats: byId('stat-chats'),
      statMessages: byId('stat-messages'),
      statPinned: byId('stat-pinned'),
      chatSearch: byId('chat-search'),
      onlyPinned: byId('only-pinned'),
      masterSelect: byId('master-select'),
      clearSelection: byId('clear-selection'),
      selectionSummary: byId('selection-summary'),
      visibleSummary: byId('visible-summary'),
      chatList: byId('chat-list'),
      emptyFilter: byId('empty-filter'),
      exportForm: byId('export-form'),
      maxChats: byId('max-chats'),
      maxMb: byId('max-mb'),
      preservePinned: byId('preserve-pinned'),
      generateButton: byId('generate-button'),
      resultSection: byId('result-section'),
      resultSummary: byId('result-summary'),
      resultList: byId('result-list'),
      downloadAll: byId('download-all'),
    };
    if (!els.dropzone || !els.exportForm) {
      return;
    }

    const state = {
      chats: [],
      rows: [],
      selected: new Set(),
      batches: [],
      busy: false,
      loading: false,
    };
    const prefersReducedMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    function setLoading(active, done, total) {
      state.loading = active;
      els.loading.hidden = !active;
      els.pickFolder.disabled = active;
      els.pickFiles.disabled = active;
      if (!active) {
        return;
      }
      const completed = Number(done) || 0;
      const all = Number(total) || 0;
      const percent = all > 0 ? Math.min(100, Math.round((completed / all) * 100)) : 0;
      els.loadingLabel.textContent = all > 0
        ? 'Читаю JSON-файлы: ' + completed + ' из ' + all + '…'
        : 'Читаю архив…';
      els.progressTrack.setAttribute('aria-valuenow', String(percent));
      els.progressBar.style.width = percent + '%';
    }

    function showError(message) {
      els.errorMessage.textContent = message;
      els.errorPanel.hidden = false;
      els.workspace.hidden = true;
      els.loading.hidden = true;
    }

    function invalidateResults() {
      if (!els.resultSection.hidden) {
        els.resultSection.hidden = true;
        els.resultList.textContent = '';
        els.resultSummary.textContent = '';
        state.batches = [];
      }
    }

    function updateSelectionUi() {
      const total = state.chats.length;
      const selectedCount = state.selected.size;
      els.selectionSummary.textContent = 'Выбрано: ' + formatInt(selectedCount) + ' из ' + formatInt(total);
      const visibleRows = state.rows.filter(function (item) { return !item.row.hidden; });
      els.visibleSummary.textContent = 'Показано: ' + formatInt(visibleRows.length) + ' из ' + formatInt(total);
      const visibleSelected = visibleRows.filter(function (item) { return state.selected.has(item.chat.id); }).length;
      els.masterSelect.disabled = visibleRows.length === 0;
      els.masterSelect.checked = visibleRows.length > 0 && visibleSelected === visibleRows.length;
      els.masterSelect.indeterminate = visibleSelected > 0 && visibleSelected < visibleRows.length;
      els.generateButton.disabled = selectedCount === 0 || state.busy;
      els.generateButton.setAttribute('aria-busy', state.busy ? 'true' : 'false');
      els.generateButton.textContent = state.busy ? 'Собираю файлы…' : 'Собрать файлы для Qwen';
    }

    function applyFilters() {
      const query = els.chatSearch.value.trim().toLowerCase();
      const onlyPinned = els.onlyPinned.checked;
      let visible = 0;
      for (const item of state.rows) {
        const matches = (!query || item.chat.searchText.indexOf(query) !== -1) && (!onlyPinned || item.chat.pinned);
        item.row.hidden = !matches;
        if (matches) {
          visible += 1;
        }
      }
      els.emptyFilter.hidden = visible !== 0;
      updateSelectionUi();
    }

    function renderChatList() {
      els.chatList.textContent = '';
      state.rows = [];
      const fragment = document.createDocumentFragment();
      for (const chat of state.chats) {
        const row = document.createElement('label');
        row.className = 'chat-row';
        row.dataset.chatId = chat.id;

        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.dataset.chatId = chat.id;
        checkbox.checked = state.selected.has(chat.id);
        checkbox.addEventListener('change', function () {
          if (checkbox.checked) {
            state.selected.add(chat.id);
          } else {
            state.selected.delete(chat.id);
          }
          row.classList.toggle('is-selected', checkbox.checked);
          invalidateResults();
          updateSelectionUi();
        });

        const body = document.createElement('span');
        body.className = 'chat-row__body';
        const title = document.createElement('span');
        title.className = 'chat-row__title';
        title.textContent = chat.title;
        const meta = document.createElement('span');
        meta.className = 'chat-row__meta';
        const dateText = document.createElement('span');
        dateText.textContent = chat.dateLabel;
        const countText = document.createElement('span');
        countText.textContent = formatInt(chat.messageCount) + ' сообщений';
        meta.appendChild(dateText);
        meta.appendChild(countText);
        if (chat.pinned) {
          const badge = document.createElement('span');
          badge.className = 'badge';
          badge.textContent = 'закреплён';
          meta.appendChild(badge);
        }
        body.appendChild(title);
        body.appendChild(meta);
        row.appendChild(checkbox);
        row.appendChild(body);
        row.classList.toggle('is-selected', checkbox.checked);
        fragment.appendChild(row);
        state.rows.push({ row: row, chat: chat, checkbox: checkbox });
      }
      els.chatList.appendChild(fragment);
    }

    function resetForNewArchive() {
      state.chats = [];
      state.rows = [];
      state.selected.clear();
      state.batches = [];
      els.errorPanel.hidden = true;
      els.workspace.hidden = true;
      els.resultSection.hidden = true;
      els.resultList.textContent = '';
      els.resultSummary.textContent = '';
      els.parseNote.hidden = true;
      els.chatList.textContent = '';
      els.chatSearch.value = '';
      els.onlyPinned.checked = false;
      els.masterSelect.checked = false;
      els.masterSelect.indeterminate = false;
    }

    async function handleFiles(fileList) {
      if (state.busy) {
        return;
      }
      if (!fileList || !fileList.length) {
        return;
      }
      resetForNewArchive();
      setLoading(true, 0, 0);
      try {
        const result = await parseArchiveFiles(fileList, function (done, total) {
          setLoading(true, done, total);
        });
        setLoading(false);
        state.chats = result.chats;
        state.selected = new Set();
        els.statChats.textContent = formatInt(result.stats.sessions);
        els.statMessages.textContent = formatInt(result.stats.messages);
        els.statPinned.textContent = formatInt(result.stats.pinned);
        if (result.readFailures > 0) {
          els.parseNote.textContent = 'Не удалось прочитать файлов JSON: ' + result.readFailures + ' — они пропущены.';
          els.parseNote.hidden = false;
        } else {
          els.parseNote.hidden = true;
        }
        renderChatList();
        els.workspace.hidden = false;
        els.errorPanel.hidden = true;
        applyFilters();
      } catch (error) {
        setLoading(false);
        resetForNewArchive();
        showError(error && error.message ? error.message : String(error));
      }
    }

    function downloadBatch(batch) {
      const url = URL.createObjectURL(batch.blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = batch.name;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(function () { URL.revokeObjectURL(url); }, 2000);
    }

    function renderResults(batches, selectedCount, selectedMessages) {
      els.resultList.textContent = '';
      let totalBytes = 0;
      for (let index = 0; index < batches.length; index += 1) {
        const batch = batches[index];
        totalBytes += batch.bytes;
        const item = document.createElement('li');
        item.className = 'result-item';
        const info = document.createElement('div');
        info.className = 'result-item__info';
        const name = document.createElement('span');
        name.className = 'result-item__name';
        name.textContent = batch.name;
        const meta = document.createElement('span');
        meta.className = 'result-item__meta';
        meta.textContent = formatInt(batch.chats) + ' чатов · ' + formatInt(batch.messages) + ' сообщений · ' + formatBytes(batch.bytes);
        info.appendChild(name);
        info.appendChild(meta);
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'btn btn--primary btn--small';
        button.dataset.batchIndex = String(index);
        button.textContent = 'Скачать';
        item.appendChild(info);
        item.appendChild(button);
        els.resultList.appendChild(item);
      }
      els.resultSummary.textContent = 'Файлов: ' + formatInt(batches.length) + ' · чатов: ' + formatInt(selectedCount) + ' · сообщений: ' + formatInt(selectedMessages) + ' · всего ' + formatBytes(totalBytes);
      els.downloadAll.disabled = batches.length === 0;
      els.resultSection.hidden = false;
    }

    async function generate() {
      if (state.busy || !state.selected.size) {
        return;
      }
      if (!els.exportForm.reportValidity()) {
        return;
      }
      const maxChats = Math.max(1, Math.min(200, parseInt(els.maxChats.value, 10) || 50));
      const maxMb = Math.max(1, Math.min(100, parseFloat(els.maxMb.value) || 10));
      const preservePinned = els.preservePinned.checked;
      const selectedChats = state.chats.filter(function (chat) { return state.selected.has(chat.id); });
      const selectedMessages = selectedChats.reduce(function (sum, chat) { return sum + chat.messageCount; }, 0);
      state.busy = true;
      els.generateButton.textContent = 'Собираю файлы…';
      els.generateButton.setAttribute('aria-busy', 'true');
      els.generateButton.disabled = true;
      els.resultSection.hidden = true;
      await yieldToUi();
      try {
        const batches = await buildBatches(selectedChats, {
          maxChats: maxChats,
          maxBytes: Math.floor(maxMb * 1024 * 1024),
          preservePinned: preservePinned,
        }, function (done, total) {
          els.generateButton.textContent = 'Собираю файлы… ' + done + ' из ' + total;
        });
        state.batches = batches;
        renderResults(batches, selectedChats.length, selectedMessages);
        els.resultSection.scrollIntoView({ behavior: prefersReducedMotion ? 'auto' : 'smooth', block: 'nearest' });
      } catch (error) {
        els.parseNote.textContent = 'Не удалось собрать файлы: ' + (error && error.message ? error.message : String(error));
        els.parseNote.hidden = false;
      } finally {
        state.busy = false;
        updateSelectionUi();
      }
    }

    els.pickFolder.addEventListener('click', function () { els.folderInput.click(); });
    els.pickFiles.addEventListener('click', function () { els.filesInput.click(); });
    els.retryButton.addEventListener('click', function () {
      els.errorPanel.hidden = true;
      els.pickFolder.focus();
    });

    els.folderInput.addEventListener('change', function () {
      const files = Array.from(els.folderInput.files || []);
      els.folderInput.value = '';
      handleFiles(files);
    });
    els.filesInput.addEventListener('change', function () {
      const files = Array.from(els.filesInput.files || []);
      els.filesInput.value = '';
      handleFiles(files);
    });

    els.dropzone.addEventListener('dragover', function (event) {
      event.preventDefault();
      els.dropzone.classList.add('is-dragover');
    });
    els.dropzone.addEventListener('dragleave', function (event) {
      if (!event.relatedTarget || !els.dropzone.contains(event.relatedTarget)) {
        els.dropzone.classList.remove('is-dragover');
      }
    });
    els.dropzone.addEventListener('drop', async function (event) {
      event.preventDefault();
      els.dropzone.classList.remove('is-dragover');
      const files = await filesFromDataTransfer(event.dataTransfer);
      handleFiles(files);
    });
    window.addEventListener('dragover', function (event) { event.preventDefault(); });
    window.addEventListener('drop', function (event) { event.preventDefault(); });

    els.chatSearch.addEventListener('input', applyFilters);
    els.onlyPinned.addEventListener('change', applyFilters);
    els.masterSelect.addEventListener('change', function () {
      const target = els.masterSelect.checked;
      let changed = false;
      for (const item of state.rows) {
        if (item.row.hidden) {
          continue;
        }
        if (target) {
          state.selected.add(item.chat.id);
        } else {
          state.selected.delete(item.chat.id);
        }
        item.checkbox.checked = target;
        item.row.classList.toggle('is-selected', target);
        changed = true;
      }
      if (changed) {
        invalidateResults();
      }
      updateSelectionUi();
    });
    els.clearSelection.addEventListener('click', function () {
      if (!state.selected.size) {
        return;
      }
      state.selected.clear();
      for (const item of state.rows) {
        item.checkbox.checked = false;
        item.row.classList.remove('is-selected');
      }
      invalidateResults();
      updateSelectionUi();
    });

    ['input', 'change'].forEach(function (eventName) {
      els.maxChats.addEventListener(eventName, invalidateResults);
      els.maxMb.addEventListener(eventName, invalidateResults);
      els.preservePinned.addEventListener(eventName, invalidateResults);
    });

    els.exportForm.addEventListener('submit', function (event) {
      event.preventDefault();
      generate();
    });

    els.resultList.addEventListener('click', function (event) {
      const target = event.target instanceof Element ? event.target.closest('button[data-batch-index]') : null;
      if (!target) {
        return;
      }
      const index = Number(target.dataset.batchIndex);
      if (state.batches[index]) {
        downloadBatch(state.batches[index]);
      }
    });

    els.downloadAll.addEventListener('click', async function () {
      if (!state.batches.length) {
        return;
      }
      els.downloadAll.disabled = true;
      const original = els.downloadAll.textContent;
      els.downloadAll.textContent = 'Скачиваю…';
      try {
        for (let index = 0; index < state.batches.length; index += 1) {
          downloadBatch(state.batches[index]);
          if (index + 1 < state.batches.length) {
            await new Promise(function (resolve) { setTimeout(resolve, 350); });
          }
        }
      } finally {
        els.downloadAll.textContent = original;
        els.downloadAll.disabled = false;
      }
    });

    updateSelectionUi();
  }

  const api = {
    ArchiveError: ArchiveError,
    sha1Bytes: sha1Bytes,
    messageUuid: messageUuid,
    randomUuid: randomUuid,
    activeMessages: activeMessages,
    userContent: userContent,
    assistantParts: assistantParts,
    buildQwenChat: buildQwenChat,
    buildBatches: buildBatches,
    parseArchiveFiles: parseArchiveFiles,
    parseTimestamp: parseTimestamp,
    LIMITS: LIMITS,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  if (globalScope) {
    globalScope.DSQwen = api;
  }
  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', init);
    } else {
      init();
    }
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
