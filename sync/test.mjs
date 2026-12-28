/**
 * 共有の試験。Code.gs と src/share/merge.ts を本物のまま使い、
 * 複数人の手元と通信のずれだけを再現する。  npm run share:test
 */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import { createBackend } from './mock-server.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))
const vite = await createServer({ root, server: { middlewareMode: true }, appType: 'custom', logLevel: 'error' })
const { diff, merge, initialBase, snapshot } = await vite.ssrLoadModule('/src/share/merge.ts')
const { encodeInvite, decodeInvite } = await vite.ssrLoadModule('/src/share/invite.ts')
const { contentAt, phaseStart, segments } = await vite.ssrLoadModule('/src/lib/switches.ts')
const { normalizeProject, buildScriptCsv } = await vite.ssrLoadModule('/src/lib/projectFile.ts')
const { emptyProject, newCut } = await vite.ssrLoadModule('/src/types.ts')

let backend
const post = (body) => JSON.parse(backend.post(JSON.stringify(body)))
const admin = (action, body = {}) => post({ action, adminToken: 'test-admin', ...body })
const allSheets = () => [...backend.books.values()].flat()
/** いまの試験で使っている案件の { caseId, key } */
let auth

class Person {
  constructor(name, projectId, project = emptyProject()) {
    Object.assign(this, { name, projectId, project, base: initialBase(project), rev: 0, removed: new Map(), conflicts: [], uploaded: new Map() })
    this.ref = (src) => (src.startsWith('vcon-image:') ? src.slice(11) : this.uploaded.get(src))
  }
  upload(src) {
    const hash = createHash('sha256').update(src).digest('hex').slice(0, 32)
    const [, mime, data] = /^data:([^;]+);base64,(.*)$/.exec(src)
    assert.deepEqual(post({ ...auth, action: 'putImage', hash, mime, data }), { ok: true })
    this.uploaded.set(src, hash)
    return hash
  }
  /** 送信だけ行い、返事は受け取る関数として返す（通信待ちを再現するため） */
  send() {
    const sent = snapshot(this.project, this.ref)
    const res = post({
      ...auth, action: 'sync', project: this.projectId, since: this.rev, changes: diff(sent.project, this.base, this.ref, this.outgoing),
      clientId: this.name, name: this.name, cutId: this.cutId,
    })
    assert.equal(res.error, undefined)
    return () => {
      const m = merge(this.project, sent, this.base, res.rows, this.removed, this.ref)
      this.project = m.project
      this.base = m.base
      this.rev = res.rev
      this.conflicts.push(...res.conflicts)
      this.members = res.members
    }
  }
  sync() { this.send()() }
  set(id, patch) {
    const cuts = this.project.cuts.map((c) => (c.id === id ? { ...c, ...patch } : c))
    this.project = { ...this.project, cuts: cuts.sort((a, b) => a.start - b.start) }
  }
  add(cut) { this.project = { ...this.project, cuts: [...this.project.cuts, cut] } }
  remove(id) { this.project = { ...this.project, cuts: this.project.cuts.filter((c) => c.id !== id) } }
  cut(id) { return this.project.cuts.find((c) => c.id === id) }
}

/** A が 2 カットの作品を共有し、B が入ったところから始める */
function setup() {
  backend = createBackend()
  const project = {
    ...emptyProject(),
    title: '作品',
    cuts: [{ ...newCut('a', 0), text: 'イントロ' }, { ...newCut('b', 2), text: 'Aメロ' }],
  }
  const made = admin('adminCreate', { caseName: '案件1' })
  auth = { caseId: made.id, key: made.key }
  const { id } = post({ ...auth, action: 'create', clientId: 'A', name: 'A', meta: initialBase(project).meta })
  const A = new Person('A', id, project)
  const B = new Person('B', id)
  A.sync()
  B.sync()
  return { A, B }
}
const sw = (id, at, kind, value) => ({ id, at, kind, value })
const settle = (...people) => { for (let i = 0; i < 2; i++) people.forEach((p) => p.sync()) }
// 「画像なし」は、項目が無いのも undefined なのも同じ。保存される形でくらべる
const saved = (p) => JSON.parse(JSON.stringify(p.project.cuts))
const same = (A, B) => assert.deepEqual(saved(A), saved(B))

const tests = {
  '入った人に作品名とカットが届く'() {
    const { A, B } = setup()
    assert.equal(B.project.title, '作品')
    same(A, B)
    assert.deepEqual(diff(B.project, B.base, B.ref), [])
  },
  '同じカットの別の項目は両方残る'() {
    const { A, B } = setup()
    A.set('a', { text: 'A の文字' })
    B.set('a', { bgColor: '#112233', start: 1 })
    settle(A, B)
    same(A, B)
    assert.equal(B.cut('a').text, 'A の文字')
    assert.equal(A.cut('a').bgColor, '#112233')
    assert.equal(A.conflicts.length + B.conflicts.length, 0)
  },
  '同じ項目は後の保存が残り、上書きした側に知らされる'() {
    const { A, B } = setup()
    A.set('a', { text: '先' })
    B.set('a', { text: '後' })
    settle(A, B)
    same(A, B)
    assert.equal(A.cut('a').text, '後')
    assert.deepEqual(B.conflicts, [{ id: 'a', field: 'text', was: '先', by: 'A' }])
  },
  '返事を待つあいだに打った文字は消えない'() {
    const { A, B } = setup()
    A.set('a', { text: 'あ' })
    const receive = A.send()
    A.set('a', { text: 'あい' })
    receive()
    assert.equal(A.cut('a').text, 'あい')
    settle(A, B)
    assert.equal(B.cut('a').text, 'あい')
  },
  '返事が届かなくても、送り直しで二重にならない'() {
    const { A, B } = setup()
    A.add(newCut('c', 5))
    A.set('a', { text: '届いた' })
    A.send() // 返事を捨てる
    A.set('a', { text: '続き' })
    settle(A, B)
    same(A, B)
    assert.equal(B.project.cuts.length, 3)
    assert.equal(B.cut('a').text, '続き')
    assert.equal(A.conflicts.length, 0)
  },
  '返事の順序がずれても他の人の変更を取りこぼさない'() {
    const { A, B } = setup()
    const receive = B.send()
    A.set('a', { text: '間に入った変更' })
    A.sync()
    receive()
    B.sync()
    assert.equal(B.cut('a').text, '間に入った変更')
  },
  '削除と同時の編集は削除が優先される'() {
    const { A, B } = setup()
    A.remove('b')
    B.set('b', { text: '編集' })
    settle(A, B)
    assert.equal(A.cut('b'), undefined)
    assert.equal(B.cut('b'), undefined)
  },
  '削除を元に戻すと全員に復活し、手元の画像も戻る'() {
    const { A, B } = setup()
    B.set('b', { bgImage: 'data:image/png;base64,AA' })
    const kept = A.cut('b')
    A.remove('b')
    settle(A, B)
    assert.equal(B.cut('b'), undefined)
    A.add(kept)
    settle(A, B)
    assert.equal(B.cut('b').text, 'Aメロ')
    assert.equal(B.cut('b').bgImage, 'data:image/png;base64,AA')
  },
  '画像は送り終えてから知らされ、本体も同じものが届く'() {
    const { A, B } = setup()
    const img = 'data:image/jpeg;base64,AAECAw=='
    A.set('a', { bgImage: img, refs: [{ src: img, caption: '説明' }] })
    settle(A, B)
    assert.equal(B.cut('a').bgImage, undefined) // まだ本体を送っていない
    const hash = A.upload(img)
    settle(A, B)
    assert.equal(B.cut('a').bgImage, `vcon-image:${hash}`)
    assert.deepEqual(B.cut('a').refs, [{ src: `vcon-image:${hash}`, caption: '説明' }])
    assert.equal(A.cut('a').bgImage, img)
    assert.deepEqual(post({ ...auth, action: 'getImage', hash }), { mime: 'image/jpeg', data: 'AAECAw==' })
    A.upload(img)
    assert.equal(backend.files.size, 1) // 同じ画像は1回だけ保存する
  },
  '受け取った画像の説明を直したり、外したりできる'() {
    const { A, B } = setup()
    const img = 'data:image/png;base64,AAEC'
    A.set('a', { bgImage: img, refs: [{ src: img, caption: '' }] })
    A.upload(img)
    settle(A, B)
    B.set('a', { bgImage: undefined, refs: [{ ...B.cut('a').refs[0], caption: 'B の説明' }] })
    settle(B, A)
    assert.equal(A.cut('a').bgImage, undefined)
    assert.equal(A.cut('a').refs[0].caption, 'B の説明')
  },
  '送信中の画像は、他の人の変更を受けても消えない'() {
    const { A, B } = setup()
    const img = 'data:image/png;base64,AAEC'
    A.set('a', { bgImage: img })
    B.set('a', { text: 'B' })
    settle(B, A)
    assert.equal(A.cut('a').bgImage, img)
    assert.equal(A.cut('a').text, 'B')
  },
  '画像に対応していない古い機関部分につないでも、手元の画像は消えない'() {
    const { A } = setup()
    const img = 'data:image/png;base64,AAEC'
    A.set('a', { bgImage: img })
    A.uploaded.set(img, 'a'.repeat(32))
    const sent = snapshot(A.project, A.ref)
    const row = { id: 'a', fields: { start: 0, text: '新', note: '', bgColor: '#ffffff', textColor: '#000000' } }
    const m = merge(A.project, sent, A.base, [row], new Map(), A.ref)
    assert.equal(m.project.cuts[0].bgImage, img)
    assert.equal(m.project.cuts[0].text, '新')
  },
  '同じカットの別々の切り替えを同時に足しても、両方残る'() {
    const { A, B } = setup()
    A.set('a', { switches: [sw('s1', 0.5, 'text', { text: 'A', textColor: '#111111' })] })
    B.set('a', { switches: [sw('s2', 1, 'note', { note: 'B' })] })
    settle(A, B)
    same(A, B)
    assert.deepEqual(A.cut('a').switches.map((s) => s.id), ['s1', 's2'])
    assert.equal(A.cut('a').text, 'イントロ')
    assert.equal(A.project.cuts.length, 2)
    assert.deepEqual(diff(A.project, A.base, A.ref), [])
  },
  '切り替えを直す・動かす・消すが相手に届く'() {
    const { A, B } = setup()
    A.set('a', { switches: [sw('s1', 0.5, 'text', { text: '1', textColor: '#000000' }), sw('s2', 1, 'text', { text: '2', textColor: '#000000' })] })
    settle(A, B)
    const [s1, s2] = B.cut('a').switches
    B.set('a', { switches: [s2, { ...s1, at: 1.5, value: { ...s1.value, text: '直した' } }] })
    settle(B, A)
    same(A, B)
    assert.deepEqual(A.cut('a').switches.map((s) => [s.at, s.value.text]), [[1, '2'], [1.5, '直した']])
    A.set('a', { switches: undefined })
    settle(A, B)
    assert.equal(B.cut('a').switches, undefined)
    assert.equal(B.cut('a').text, 'イントロ')
  },
  '切り替えの画像も、送り終えてから届く'() {
    const { A, B } = setup()
    const img = 'data:image/png;base64,AAEC'
    A.set('a', { switches: [sw('s1', 1, 'bg', { bgColor: '#ffffff', bgImage: img }), sw('s2', 1, 'refs', { refs: [{ src: img, caption: 'x' }] })] })
    settle(A, B)
    assert.equal(B.cut('a').switches[0].value.bgImage, undefined)
    const hash = A.upload(img)
    settle(A, B)
    const by = Object.fromEntries(B.cut('a').switches.map((s) => [s.kind, s.value]))
    assert.equal(by.bg.bgImage, `vcon-image:${hash}`)
    assert.deepEqual(by.refs.refs, [{ src: `vcon-image:${hash}`, caption: 'x' }])
    assert.equal(A.cut('a').switches[0].value.bgImage, img)
  },
  'カットを消すと切り替えも消え、元に戻すと切り替えごと戻る'() {
    const { A, B } = setup()
    A.set('a', { switches: [sw('s1', 1, 'text', { text: '後半', textColor: '#000000' })] })
    settle(A, B)
    const kept = A.cut('a')
    B.set('a', { switches: [...B.cut('a').switches, sw('s9', 1.5, 'note', { note: '未送信' })] })
    A.remove('a')
    settle(A, B)
    assert.equal(B.cut('a'), undefined)
    assert.equal(A.project.cuts.length + B.project.cuts.length, 2)
    A.add(kept)
    settle(A, B)
    settle(B, A)
    same(A, B)
    assert.deepEqual(A.cut('a').switches.map((s) => s.id), ['s1', 's9'])
  },
  '消されたカットに足された切り替えは、残らず片づく'() {
    const { A, B } = setup()
    B.set('a', { switches: [sw('s1', 1, 'note', { note: 'x' })] })
    A.remove('a')
    B.sync()
    settle(A, B)
    settle(A, B)
    same(A, B)
    assert.equal(A.cut('a'), undefined)
    assert.deepEqual(Object.keys(A.base.cuts), ['b'])
    assert.deepEqual(diff(A.project, A.base, A.ref), [])
  },
  '時刻ごとの内容と区間は、項目ごとに別々に決まる'() {
    const cut = { ...newCut('a', 1), text: '1', note: 'メモ', switches: [
      sw('out', 0.5, 'text', { text: '前' }), sw('s1', 2, 'text', { text: '2', textColor: '#ff0000' }),
      sw('s2', 3, 'note', { note: '' }), sw('s3', 4, 'text', { text: '', textColor: '#000000' }), sw('over', 6, 'text', { text: '後' }),
    ] }
    const at = (t) => { const c = contentAt(cut, t); return [c.text, c.note] }
    assert.deepEqual([1, 1.9, 2, 3, 4].map(at), [['1', 'メモ'], ['1', 'メモ'], ['2', 'メモ'], ['2', ''], ['', '']])
    assert.deepEqual([1.5, 2.5, 3.5].map((t) => phaseStart(cut, t)), [1, 2, 3])
    assert.deepEqual(segments(cut, 5, 'text').map((s) => [s.from, s.to]), [[1, 2], [2, 4], [4, 5]])
    assert.deepEqual(segments(cut, 5, 'bg').map((s) => [s.from, s.to]), [[1, 5]])
  },
  '保存して読み直しても切り替えと楽曲の目印は変わらず、台本にも出る'() {
    const cut = { ...newCut('a', 1), text: '1', switches: [sw('s1', 2, 'text', { text: '2', textColor: '#ff0000' }), sw('s2', 3, 'note', { note: '' })] }
    const project = { ...emptyProject(), audio: { fileName: 'x.mp3', duration: 9, key: 'k' }, cuts: [cut] }
    const again = normalizeProject(JSON.parse(JSON.stringify(project)))
    assert.deepEqual(JSON.parse(JSON.stringify(again)), JSON.parse(JSON.stringify(project)))
    assert.deepEqual(buildScriptCsv(project).split('\r\n').slice(1), ['1,00:00:01:00,1,', ',00:00:02:00,2,', ',00:00:03:00,,（なし）'])
  },
  '楽曲は送り終えた人のものに替わり、後から入った人にも届く'() {
    const { A, B } = setup()
    const song = { audioName: '曲.mp3', audioDuration: 60, audioKey: 'a'.repeat(32) }
    A.outgoing = song
    settle(A, B)
    A.outgoing = null
    settle(A, B)
    assert.deepEqual({ ...B.base.meta }, { title: '作品', fps: 24, ...song })
    assert.deepEqual(diff(A.project, A.base, A.ref), [])
    const C = new Person('C', A.projectId)
    C.sync()
    assert.equal(C.base.meta.audioKey, song.audioKey)
    const part = { hash: 'b'.repeat(32), mime: 'application/octet-stream', data: 'AAEC' }
    assert.deepEqual(post({ ...auth, action: 'putImage', ...part }), { ok: true })
    assert.equal(post({ ...auth, action: 'getImage', hash: part.hash }).data, 'AAEC')
  },
  '他の案件の画像は受け取れず、画像以外は送れない'() {
    const { A } = setup()
    const hash = A.upload('data:image/png;base64,AAEC')
    const other = admin('adminCreate', { caseName: '案件2' })
    assert.equal(post({ caseId: other.id, key: other.key, action: 'getImage', hash }).error, 'image_not_found')
    assert.equal(post({ ...auth, action: 'putImage', hash, mime: 'text/html', data: 'AA' }).error, 'bad_image')
  },
  '色コードの入力途中は送られず、手元でも消えない'() {
    const { A, B } = setup()
    A.set('a', { bgColor: '#1' })
    B.set('a', { text: 'B' })
    settle(B, A)
    assert.equal(A.cut('a').bgColor, '#1')
    assert.equal(A.cut('a').text, 'B')
    assert.equal(B.cut('a').bgColor, '#ffffff')
  },
  '数式や数字だけの文字もそのまま届く'() {
    const { A, B } = setup()
    A.set('a', { text: '=1+1', note: '0012' })
    settle(A, B)
    assert.equal(B.cut('a').text, '=1+1')
    assert.equal(B.cut('a').note, '0012')
    for (const s of allSheets().filter((x) => x.name.startsWith('p_'))) for (const row of s.cells.slice(1)) assert.ok(row[0].startsWith('{'))
  },
  'シートの行数を超えるカットも共有できる'() {
    const { A, B } = setup()
    for (let i = 0; i < 1100; i++) A.add(newCut(`x${i}`, 10 + i))
    settle(A, B)
    assert.equal(B.project.cuts.length, 1102)
  },
  '誰がどのカットを開いているか分かる'() {
    const { A, B } = setup()
    A.cutId = 'a'
    A.sync()
    B.sync()
    assert.deepEqual(B.members, [{ id: 'A', name: 'A', cutId: 'a' }])
  },
  '代表用の合言葉が違う・未設定・短すぎるなら拒む'() {
    backend = createBackend()
    assert.equal(admin('adminList', { adminToken: 'x' }).error, 'unauthorized')
    for (const weak of ['', 'short']) {
      backend = createBackend(weak)
      assert.equal(admin('adminCreate', { adminToken: weak, caseName: 'a' }).error, 'no_token_set')
    }
    assert.equal(backend.books.size, 0)
  },
  '案件ごとに別のスプレッドシートになり、他の案件には触れない'() {
    const { A } = setup()
    const other = admin('adminCreate', { caseName: '案件2' })
    assert.equal(backend.books.size, 2)
    const auth2 = { caseId: other.id, key: other.key }
    assert.deepEqual(post({ ...auth2, action: 'list' }).projects, [])
    assert.equal(post({ ...auth2, action: 'sync', project: A.projectId }).error, 'project_not_found')
    assert.equal(post({ ...auth2, caseId: auth.caseId, action: 'list' }).error, 'invalid_invite')
    assert.equal(post({ caseId: other.id, action: 'list' }).error, 'invalid_invite')
    // 招待の鍵では案件の一覧も作成もできない
    assert.equal(post({ ...auth2, action: 'adminList' }).error, 'unauthorized')
  },
  '招待コードを作り直すと、前のコードは使えず、新しいコードで続きができる'() {
    const { A, B } = setup()
    const old = auth
    const renewed = admin('adminResetKey', { caseId: auth.caseId })
    assert.equal(post({ ...old, action: 'list' }).error, 'invalid_invite')
    auth = { caseId: renewed.id, key: renewed.key }
    A.set('a', { text: '続き' })
    settle(A, B)
    assert.equal(B.cut('a').text, '続き')
  },
  '招待コードは往復しても変わらず、壊れたものは拒む'() {
    const invite = { id: 'abc', name: '案件「春」🌸', url: 'https://script.google.com/macros/s/x/exec', key: 'k' }
    assert.deepEqual(decodeInvite(` ${encodeInvite(invite).slice(0, 20)}\n${encodeInvite(invite).slice(20)} `), invite)
    assert.equal(decodeInvite('こんにちは'), null)
    assert.equal(decodeInvite(encodeInvite(invite).slice(0, -9)), null)
  },
}

let failed = 0
for (const [name, run] of Object.entries(tests)) {
  try {
    run()
    console.log(`  ok  ${name}`)
  } catch (e) {
    failed++
    console.log(`  NG  ${name}\n${e.stack}`)
  }
}
await vite.close()
console.log(failed ? `${failed} 件失敗` : `${Object.keys(tests).length} 件すべて成功`)
process.exit(failed ? 1 : 0)
