'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const app = require('../docs/app.js');

let checks = 0;
function check(name, fn) {
  try {
    const result = fn();
    if (result && typeof result.then === 'function') {
      throw new Error('check() is synchronous; use checkAsync()');
    }
    checks += 1;
    console.log('ok -', name);
  } catch (error) {
    console.error('FAIL -', name);
    throw error;
  }
}
async function checkAsync(name, fn) {
  try {
    await fn();
    checks += 1;
    console.log('ok -', name);
  } catch (error) {
    console.error('FAIL -', name);
    throw error;
  }
}

function iso(seconds) {
  return new Date(seconds * 1000).toISOString();
}

const baseTs = Math.floor(Date.parse('2026-01-02T03:04:05Z') / 1000);

function makeSession(overrides) {
  return Object.assign({
    id: '11111111-1111-4111-8111-111111111111',
    title: 'Тестовый чат',
    inserted_at: iso(baseTs),
    updated_at: iso(baseTs + 60),
    pinned: true,
    current_message_id: 4,
    messages: [
      { id: 1, role: 'USER', parent_id: null, inserted_at: iso(baseTs), fragments: [{ type: 'REQUEST', content: 'Привет' }] },
      { id: 2, role: 'ASSISTANT', parent_id: 1, inserted_at: iso(baseTs + 1), fragments: [{ type: 'THINK', content: 'думаю' }, { type: 'RESPONSE', content: 'ответ' }] },
      { id: 3, role: 'USER', parent_id: 2, inserted_at: iso(baseTs + 2), fragments: [{ type: 'FILE', files: [{ file_name: 'doc.pdf' }] }] },
      { id: 4, role: 'ASSISTANT', parent_id: 3, inserted_at: iso(baseTs + 3), fragments: [{ type: 'TEMPLATE_RESPONSE', content: 'Шаблон' }] },
      { id: 9, role: 'ASSISTANT', parent_id: 2, inserted_at: iso(baseTs + 4), fragments: [{ type: 'RESPONSE', content: 'старая ветка' }] },
    ],
  }, overrides || {});
}

function mockFile(name, value, relativePath) {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return {
    name: name,
    webkitRelativePath: relativePath || name,
    text: async function () { return text; },
  };
}

async function main() {
  check('sha1/uuid5 matches Python uuid.uuid5(NAMESPACE_URL, name)', function () {
    assert.equal(
      app.messageUuid('11111111-1111-4111-8111-111111111111', 1),
      '7d0437cf-2b1a-5ed1-93d1-01503ab63ad4'
    );
  });

  check('randomUuid returns valid uuid v4', function () {
    const value = app.randomUuid();
    assert.match(value, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    assert.notEqual(value, app.randomUuid());
  });

  check('active path follows current_message_id and drops obsolete branches', function () {
    const messages = app.activeMessages(makeSession());
    assert.deepEqual(messages.map(function (m) { return m.id; }), [1, 2, 3, 4]);
  });

  check('buildQwenChat maps roles, thinking, placeholder and unpins by default', function () {
    const chat = app.buildQwenChat(makeSession());
    assert.equal(chat.pinned, false);
    assert.equal(chat.title, 'Тестовый чат');
    assert.equal(chat.created_at, baseTs);
    assert.equal(chat.updated_at, baseTs + 60);
    assert.equal(chat.user_id, '00000000-0000-0000-0000-000000000000');
    assert.equal(chat.meta.timestamp, baseTs * 1000);
    assert.equal(chat.chat.messages.length, 4);
    assert.deepEqual(chat.chat.messages.map(function (m) { return m.role; }), ['user', 'assistant', 'user', 'assistant']);
    assert.equal(chat.chat.messages[0].content, 'Привет');
    assert.equal(chat.chat.messages[2].content, '[Вложение: doc.pdf]');
    assert.equal(chat.chat.messages[1].content, '');
    assert.deepEqual(chat.chat.messages[1].content_list.map(function (i) { return i.phase; }), ['think', 'answer']);
    assert.equal(chat.chat.messages[1].content_list[0].content, 'думаю');
    assert.equal(chat.chat.messages[1].content_list[1].content, 'ответ');
    assert.deepEqual(chat.chat.messages[3].content_list.map(function (i) { return i.phase; }), ['answer']);
    assert.equal(chat.chat.messages[3].content_list[0].content, 'Шаблон');
    assert.equal(chat.currentId, chat.chat.messages[3].id);
    assert.deepEqual(chat.currentResponseIds, [chat.chat.messages[3].id]);
    assert.equal(chat.chat.history.currentId, chat.currentId);
    assert.equal(chat.chat.history.messages[chat.chat.messages[0].id].parentId, null);
    assert.deepEqual(chat.chat.messages[0].childrenIds, [chat.chat.messages[1].id]);
    assert.equal(chat.chat.messages[1].parentId, chat.chat.messages[0].id);
    assert.equal(chat.chat.messages[3].childrenIds.length, 0);
    assert.equal(chat.chat.history.messages[chat.chat.messages[1].id].content_list[0].phase, 'think');
  });

  check('buildQwenChat preserves pinned only when requested', function () {
    const chat = app.buildQwenChat(makeSession(), { preservePinned: true });
    assert.equal(chat.pinned, true);
    const chatOverride = app.buildQwenChat(makeSession(), { preservePinned: true, pinned: false });
    assert.equal(chatOverride.pinned, false);
  });

  await checkAsync('buildBatches splits by chats and size and writes valid envelopes', async function () {
    const chats = [
      { id: 'a', session: makeSession({ id: 'a' }), active: app.activeMessages(makeSession({ id: 'a' })), pinned: true, title: 'A', messageCount: 4 },
      { id: 'b', session: makeSession({ id: 'b', title: 'B' }), active: app.activeMessages(makeSession({ id: 'b', title: 'B' })), pinned: false, title: 'B', messageCount: 4 },
    ];
    const byCount = await app.buildBatches(chats, { maxChats: 1, maxBytes: 10 * 1024 * 1024, preservePinned: false });
    assert.equal(byCount.length, 2);
    assert.equal(byCount[0].name, 'qwen-import-001.json');
    assert.equal(byCount[1].name, 'qwen-import-002.json');
    assert.equal(byCount[0].chats, 1);
    assert.equal(byCount[0].messages, 4);
    const payload0 = JSON.parse(await byCount[0].blob.text());
    assert.equal(payload0.success, true);
    assert.match(payload0.request_id, /^[0-9a-f-]{36}$/);
    assert.equal(payload0.data.length, 1);
    assert.equal(payload0.data[0].pinned, false);
    assert.equal(payload0.data[0].title, 'A');

    const bySize = await app.buildBatches(chats, { maxChats: 50, maxBytes: 1, preservePinned: true });
    assert.equal(bySize.length, 2);
    const payload1 = JSON.parse(await bySize[1].blob.text());
    assert.equal(payload1.data[0].pinned, false);
    const payload0p = JSON.parse(await bySize[0].blob.text());
    assert.equal(payload0p.data[0].pinned, true);
  });

  await checkAsync('parseArchiveFiles reads v3 export, ignores user.json and counts broken JSON', async function () {
    const s1 = makeSession({ id: 's1', updated_at: iso(baseTs + 100), pinned: false, title: 'Первый' });
    const s2 = makeSession({ id: 's2', updated_at: iso(baseTs + 200), pinned: true, title: '' });
    s2.title = '';
    delete s2.pinned;
    const manifest = { export_format_version: 3 };
    const index = [
      { id: 's1', title: 'Первый', pinned: false, updated_at: iso(baseTs + 100) },
      { id: 's2', title: 'Второй из индекса', pinned: true, updated_at: iso(baseTs + 200) },
    ];
    const files = [
      mockFile('manifest.json', manifest, 'deepseek_data/manifest.json'),
      mockFile('chat_session_index.json', index, 'deepseek_data/chat_session_index.json'),
      mockFile('s1.json', s1, 'deepseek_data/chat_sessions/s1.json'),
      mockFile('s2.json', s2, 'deepseek_data/chat_sessions/s2.json'),
      mockFile('broken.json', '{not-json', 'deepseek_data/chat_sessions/broken.json'),
      mockFile('user.json', { id: 'u', name: 'ignored' }, 'deepseek_data/user.json'),
    ];
    const progress = [];
    const result = await app.parseArchiveFiles(files, function (done, total) { progress.push([done, total]); });
    assert.equal(result.chats.length, 2);
    assert.equal(result.readFailures, 1);
    assert.equal(result.stats.messages, 8);
    assert.equal(result.stats.pinned, 1);
    assert.deepEqual(result.chats.map(function (c) { return c.id; }), ['s2', 's1']);
    assert.equal(result.chats[0].title, 'Второй из индекса');
    assert.equal(result.chats[0].pinned, true);
    assert.ok(progress.length > 0);
    assert.equal(progress[progress.length - 1][1], 6);
  });

  await checkAsync('parseArchiveFiles rejects missing manifest, wrong version and empty sessions', async function () {
    await assert.rejects(
      app.parseArchiveFiles([mockFile('a.json', {})]),
      /manifest\.json/
    );
    await assert.rejects(
      app.parseArchiveFiles([mockFile('manifest.json', { export_format_version: 2 })]),
      /версии 3/
    );
    await assert.rejects(
      app.parseArchiveFiles([mockFile('manifest.json', { export_format_version: 3 }), mockFile('bad.json', '{')]),
      /чат/
    );
    await assert.rejects(app.parseArchiveFiles([]), /нет JSON/i);
    const oversized = {
      name: 'huge.json',
      size: app.LIMITS.maxFileBytes + 1,
      text: async function () { return '{}'; },
    };
    await assert.rejects(app.parseArchiveFiles([oversized]), /больше/i);
  });

  check('page files reference local assets only and no raw timers outside JS', function () {
    const root = path.join(__dirname, '..', 'docs');
    const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
    assert.match(html, /href="tokens\.css"/);
    assert.match(html, /href="styles\.css"/);
    assert.match(html, /src="app\.js"/);
    assert.match(html, /http-equiv="Content-Security-Policy"/);
    assert.match(html, /connect-src 'none'/);
    assert.match(html, /name="referrer" content="no-referrer"/);
    assert.doesNotMatch(html, /https?:\/\//);
    assert.doesNotMatch(html, /<script[^>]+src="(?!app\.js)/);
    assert.doesNotMatch(html, /<link[^>]+href="(?!tokens\.css|styles\.css|favicon\.svg)/);
    const appSource = fs.readFileSync(path.join(root, 'app.js'), 'utf8');
    assert.doesNotMatch(appSource, /\b(fetch|XMLHttpRequest|WebSocket|sendBeacon|importScripts)\b/);
    assert.doesNotMatch(appSource, /\b(innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval)\b/);
    assert.doesNotMatch(appSource, /new Function\b/);
    for (const file of ['index.html', 'styles.css', 'app.js', 'tokens.css', 'favicon.svg']) {
      assert.ok(fs.existsSync(path.join(root, file)), file + ' exists');
    }
  });

  check('every DOM id used by app.js exists in index.html and ids are unique', function () {
    const root = path.join(__dirname, '..', 'docs');
    const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
    const appSource = fs.readFileSync(path.join(root, 'app.js'), 'utf8');
    const htmlIds = Array.from(html.matchAll(/\bid="([^"]+)"/g), function (m) { return m[1]; });
    assert.equal(new Set(htmlIds).size, htmlIds.length, 'duplicate ids in index.html');
    const usedIds = new Set(Array.from(appSource.matchAll(/byId\('([^']+)'\)/g), function (m) { return m[1]; }));
    assert.ok(usedIds.size > 20);
    for (const id of usedIds) {
      assert.ok(htmlIds.includes(id), 'missing id in index.html: ' + id);
    }
  });

  console.log('checks passed:', checks);
}

main().catch(function (error) {
  console.error(error);
  process.exit(1);
});
