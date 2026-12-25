/*******************************************************************
 * Vコンメーカー — 共有の機関部分（Google Apps Script ウェブアプリ）
 * 設置の手順は SETUP.md を参照。設置は最初の1回だけ。
 *
 * ここには作品の中身を置かない。案件ごとに専用のスプレッドシートを自動で作り、
 * 案件の名前・スプレッドシートの ID・招待の鍵だけをスクリプト プロパティに控える。
 *
 * 案件 ＝ スプレッドシート1つ。作品 ＝ その中のシート1枚（シート名は p_作品ID）。
 *   A列 data … 1行ぶんの JSON（最初の __meta__ が作品名と fps、以降がカット）
 *   B列 rev  … その行が最後に変わったときの通し番号
 *
 * 新着の判定には時刻を使わない。時刻だと、書き込みが終わる前に受信した人や
 * 時計のずれた PC で変更を取りこぼす。必ずサーバーが振る rev で判定する。
 *
 * JSON にして入れるのは、「=」で始まる文字が数式になったり、
 * 数字だけの文字が数値に化けたりするのを防ぐため。シートを手で編集しないこと。
 *******************************************************************/

// ▼ 代表用の合言葉（必須・8文字以上）。案件を作る人だけが使う。参加する人には渡さない。
var ADMIN_TOKEN = '';

var CASE_PREFIX = 'case_';
var PREFIX = 'p_';
var META_ID = '__meta__';
var META_FIELDS = ['title', 'fps', 'audioName', 'audioDuration'];
var CUT_FIELDS = ['start', 'text', 'note', 'bgColor', 'textColor'];
var PRESENCE_MS = 40 * 1000;
var CELL_LIMIT = 49000; // シートの上限は1セル5万文字

function doGet() {
  return json({ ok: true, app: 'vconmaker' });
}

// 合言葉や鍵を URL に載せないよう、通信はすべて POST で受ける
function doPost(e) {
  var lock = LockService.getScriptLock();
  try {
    var body = JSON.parse(e.postData.contents);

    if (/^admin/.test(String(body.action))) {
      if (ADMIN_TOKEN.length < 8) return json({ error: 'no_token_set' });
      if (String(body.adminToken || '') !== ADMIN_TOKEN) return json({ error: 'unauthorized' });
      lock.waitLock(20000);
      if (body.action === 'adminList') return json({ cases: listCases() });
      if (body.action === 'adminCreate') return json(createCase(body));
      if (body.action === 'adminResetKey') return json(resetKey(body));
      return json({ error: 'unknown_action' });
    }

    // 書き込みと受信を1つのロックの中で済ませる。途中の状態を誰にも見せないため
    lock.waitLock(20000);
    var info = readCase(body.caseId);
    // 案件が無いのか鍵が違うのかは区別して返さない
    if (!info || String(body.key || '') !== info.key) return json({ error: 'invalid_invite' });
    var book;
    try {
      book = SpreadsheetApp.openById(info.sheetId);
    } catch (err) {
      return json({ error: 'case_not_found' });
    }
    if (body.action === 'list') return json({ projects: listProjects(book) });
    if (body.action === 'create') return json(createProject(book, body));
    if (body.action === 'sync') return json(syncProject(book, body));
    return json({ error: 'unknown_action' });
  } catch (err) {
    return json({ error: String((err && err.message) || err) });
  } finally {
    try { lock.releaseLock(); } catch (e2) {}
  }
}

/* ---------- 案件（代表だけが作れる） ---------- */

function readCase(id) {
  if (!/^[0-9a-f]{16}$/.test(String(id || ''))) return null;
  var raw = PropertiesService.getScriptProperties().getProperty(CASE_PREFIX + id);
  return raw ? JSON.parse(raw) : null;
}

function writeCase(id, info) {
  PropertiesService.getScriptProperties().setProperty(CASE_PREFIX + id, JSON.stringify(info));
  return { id: id, name: info.name, key: info.key };
}

function listCases() {
  var all = PropertiesService.getScriptProperties().getProperties();
  return Object.keys(all).filter(function (k) { return k.indexOf(CASE_PREFIX) === 0; }).map(function (k) {
    var info = JSON.parse(all[k]);
    return { id: k.slice(CASE_PREFIX.length), name: info.name, key: info.key };
  });
}

function createCase(body) {
  var name = String(body.caseName || '').trim().slice(0, 80);
  if (!name) return { error: '案件名を入れてください' };
  var book = SpreadsheetApp.create('Vコン共有_' + name);
  var first = book.getSheets()[0];
  first.setName('はじめに');
  first.getRange(1, 1, 1, 1).setValues([['Vコンメーカーの共有データです。手で編集すると壊れることがあります。']]);
  return writeCase(randomId(), { name: name, sheetId: book.getId(), key: randomKey() });
}

/** 招待コードを作り直す。前のコードはその場で使えなくなる */
function resetKey(body) {
  var info = readCase(body.caseId);
  if (!info) return { error: 'case_not_found' };
  info.key = randomKey();
  return writeCase(body.caseId, info);
}

function randomId() {
  return Utilities.getUuid().replace(/-/g, '').slice(0, 16);
}

function randomKey() {
  return Utilities.getUuid().replace(/-/g, '');
}

/* ---------- 作品 ---------- */

function json(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function listProjects(book) {
  var out = [];
  book.getSheets().forEach(function (sheet) {
    var name = sheet.getName();
    if (name.indexOf(PREFIX) !== 0 || sheet.getLastRow() < 2) return;
    try {
      var meta = JSON.parse(sheet.getRange(2, 1, 1, 1).getValues()[0][0]);
      out.push({ id: name.slice(PREFIX.length), title: meta.fields.title || 'untitled' });
    } catch (err) {} // 関係のないシートは無視する
  });
  return out;
}

function createProject(book, body) {
  var id = randomId();
  var sheet = book.insertSheet(PREFIX + id);
  var meta = { id: META_ID, fields: {}, fr: {}, fb: {} };
  mergeFields(meta, body.meta || {}, META_FIELDS, 1, 0, clientOf(body), []);
  sheet.getRange(1, 1, 2, 2).setValues([['data', 'rev'], [encode(meta), 1]]);
  SpreadsheetApp.flush();
  return { id: id };
}

function syncProject(book, body) {
  var id = String(body.project || '');
  var sheet = /^[0-9a-f]{16}$/.test(id)
    ? book.getSheetByName(PREFIX + id)
    : null;
  if (!sheet) return { error: 'project_not_found' };

  var client = clientOf(body);
  var since = Number(body.since) || 0;
  var last = sheet.getLastRow();
  var rows = last < 2 ? [] : sheet.getRange(2, 1, last - 1, 2).getValues().map(function (v) {
    return { data: JSON.parse(v[0]), rev: Number(v[1]) || 0, dirty: false };
  });
  var stored = rows.length;
  var byId = {};
  var maxRev = 0;
  rows.forEach(function (r) {
    byId[r.data.id] = r;
    maxRev = Math.max(maxRev, r.rev);
  });
  if (since > maxRev) since = 0;

  var next = maxRev + 1;
  var conflicts = [];
  var missing = [];
  (body.changes || []).forEach(function (ch) {
    var cid = String(ch.id);
    var row = byId[cid];
    if (ch.op === 'delete') {
      if (cid === META_ID || !row || row.data.deleted) return;
      row.data.deleted = true;
      touch(row, next);
      return;
    }
    if (!row) {
      if (ch.op !== 'put') { missing.push({ id: cid, deleted: true }); return; }
      row = { data: { id: cid, fields: {}, fr: {}, fb: {} }, rev: 0, dirty: true };
      rows.push(row);
      byId[cid] = row;
    } else if (row.data.deleted) {
      // 消されたカットへの編集は受けない。「元に戻す」で作り直したとき（put）だけ復活させる
      if (ch.op !== 'put') return;
      row.data.deleted = false;
    }
    mergeFields(row.data, ch.fields || {}, cid === META_ID ? META_FIELDS : CUT_FIELDS,
      next, since, client, conflicts);
    touch(row, next);
  });

  writeRows(sheet, rows, stored);

  return {
    rev: rows.some(function (r) { return r.dirty; }) ? next : maxRev,
    rows: rows.filter(function (r) { return r.rev > since; }).map(function (r) {
      return r.data.deleted ? { id: r.data.id, deleted: true } : { id: r.data.id, fields: r.data.fields };
    }).concat(missing),
    conflicts: conflicts,
    members: updatePresence(id, client, body.cutId)
  };
}

function clientOf(body) {
  return { id: String(body.clientId || ''), name: String(body.name || '').slice(0, 40) };
}

function touch(row, rev) {
  row.rev = rev;
  row.dirty = true;
}

/** 項目ごとに「後の保存を残す」。別の人の未受信の変更を上書きしたときは conflicts に控える */
function mergeFields(data, fields, allowed, rev, since, client, conflicts) {
  allowed.forEach(function (f) {
    if (!Object.prototype.hasOwnProperty.call(fields, f)) return;
    var by = data.fb[f];
    if ((data.fr[f] || 0) > since && by && by[0] !== client.id && data.fields[f] !== fields[f]) {
      conflicts.push({ id: data.id, field: f, was: data.fields[f], by: by[1] });
    }
    data.fields[f] = fields[f];
    data.fr[f] = rev;
    data.fb[f] = [client.id, client.name];
  });
}

function encode(data) {
  var s = JSON.stringify(data);
  if (s.length > CELL_LIMIT) throw new Error('1つのカットの文字が多すぎて共有できません');
  return s;
}

function writeRows(sheet, rows, stored) {
  var dirty = [];
  rows.forEach(function (r, i) { if (r.dirty) dirty.push(i); });
  if (!dirty.length) return;

  // 先に全部 JSON にしておく。途中で失敗して半端に書かれるのを避けるため
  var values = rows.map(function (r) { return [r.dirty ? encode(r.data) : JSON.stringify(r.data), r.rev]; });
  var lack = rows.length + 1 - sheet.getMaxRows();
  if (lack > 0) sheet.insertRowsAfter(sheet.getMaxRows(), lack);

  if (dirty.length > 5) {
    sheet.getRange(2, 1, values.length, 2).setValues(values);
  } else {
    dirty.forEach(function (i) { sheet.getRange(i + 2, 1, 1, 2).setValues([values[i]]); });
  }
  SpreadsheetApp.flush();
}

/** いま誰がどのカットを開いているか。消えて困らないのでシートではなくキャッシュに置く */
function updatePresence(projectId, client, cutId) {
  var cache = CacheService.getScriptCache();
  var key = 'presence_' + projectId;
  var now = Date.now();
  var all = {};
  try { all = JSON.parse(cache.get(key) || '{}'); } catch (err) {}
  Object.keys(all).forEach(function (k) { if (now - all[k].ts > PRESENCE_MS) delete all[k]; });
  if (client.id) all[client.id] = { name: client.name, cutId: cutId ? String(cutId) : null, ts: now };
  cache.put(key, JSON.stringify(all), 120);
  return Object.keys(all).filter(function (k) { return k !== client.id; }).map(function (k) {
    return { id: k, name: all[k].name, cutId: all[k].cutId };
  });
}
