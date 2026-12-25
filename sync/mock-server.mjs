/**
 * 手元で共有を試すためのサーバー。Google には一切つながらない。
 * Code.gs をそのまま読み込み、Apps Script の機能だけを偽物に差し替えて動かす。
 *
 *   npm run share:mock   →  URL: http://localhost:5190/exec  代表用の合言葉: test-admin
 *
 * データはメモリ上だけ。止めると消える。
 */
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import vm from 'node:vm'

export function createBackend(token = 'test-admin') {
  /** スプレッドシートの ID → シートの配列 */
  const books = new Map()
  class Sheet {
    constructor(name) {
      this.name = name
      this.cells = []
      this.max = 1000
    }
    getName() { return this.name }
    setName(name) { this.name = name }
    getLastRow() { return this.cells.length }
    getMaxRows() { return this.max }
    insertRowsAfter(_after, n) { this.max += n }
    getRange(row, col, h, w) {
      if (row + h - 1 > this.max) throw new Error('範囲外です')
      return {
        getValues: () =>
          Array.from({ length: h }, (_, y) =>
            Array.from({ length: w }, (_, x) => this.cells[row - 1 + y]?.[col - 1 + x] ?? '')),
        setValues: (values) => {
          if (values.length !== h || values.some((v) => v.length !== w)) throw new Error('行数か列数が違います')
          values.forEach((v, y) => {
            const line = (this.cells[row - 1 + y] ??= [])
            v.forEach((cell, x) => {
              if (typeof cell === 'string' && cell.length > 50000) throw new Error('セルの文字数上限です')
              line[col - 1 + x] = cell
            })
          })
        },
      }
    }
  }
  const openBook = (id) => {
    const sheets = books.get(id)
    if (!sheets) throw new Error('ファイルがありません')
    return {
      getId: () => id,
      getSheets: () => sheets,
      getSheetByName: (n) => sheets.find((s) => s.name === n) ?? null,
      insertSheet: (n) => {
        const s = new Sheet(n)
        sheets.push(s)
        return s
      },
    }
  }
  const cache = new Map()
  const files = new Map()
  const folder = (id) => ({
    getId: () => id,
    createFile: (blob) => {
      const fileId = randomUUID()
      files.set(fileId, blob)
      return { getId: () => fileId }
    },
  })
  const properties = new Map()
  const context = vm.createContext({
    SpreadsheetApp: {
      flush() {},
      create: () => {
        const id = randomUUID()
        books.set(id, [new Sheet('シート1')])
        return openBook(id)
      },
      openById: openBook,
    },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: (k) => properties.get(k) ?? null,
        setProperty: (k, v) => properties.set(k, v),
        getProperties: () => Object.fromEntries(properties),
      }),
    },
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    CacheService: {
      getScriptCache: () => ({ get: (k) => cache.get(k) ?? null, put: (k, v) => cache.set(k, v) }),
    },
    ContentService: {
      MimeType: { JSON: 'application/json' },
      createTextOutput: (text) => ({ text, setMimeType() { return this } }),
    },
    DriveApp: {
      createFolder: () => folder(randomUUID()),
      getFolderById: folder,
      getFileById: (id) => {
        if (!files.has(id)) throw new Error('ファイルがありません')
        return { getBlob: () => files.get(id) }
      },
    },
    Utilities: {
      getUuid: () => randomUUID(),
      base64Decode: (s) => Buffer.from(s, 'base64'),
      base64Encode: (b) => Buffer.from(b).toString('base64'),
      newBlob: (bytes, mime) => ({ getBytes: () => bytes, getContentType: () => mime }),
    },
  })
  vm.runInContext(readFileSync(new URL('./Code.gs', import.meta.url), 'utf8'), context)
  context.ADMIN_TOKEN = token
  return {
    books,
    files,
    post: (contents) => context.doPost({ postData: { contents } }).text,
    get: () => context.doGet().text,
  }
}

if (process.argv[1] && import.meta.url === new URL(`file://${encodeURI(process.argv[1])}`).href) {
  const backend = createBackend()
  const port = 5190
  createServer((req, res) => {
    const chunks = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', () => {
      res.setHeader('Access-Control-Allow-Origin', '*')
      res.setHeader('Content-Type', 'application/json; charset=utf-8')
      // 本物は往復に1秒前後かかるので、少し待たせて近づける
      setTimeout(() => {
        res.end(req.method === 'POST' ? backend.post(Buffer.concat(chunks).toString('utf8')) : backend.get())
      }, 400)
    })
  }).listen(port, '127.0.0.1', () => console.log(`共有のテスト用サーバー: http://localhost:${port}/exec （代表用の合言葉 test-admin）`))
}
