/**
 * Cross-platform storage driver interface + native Capacitor SQLite bridge + browser fallback.
 *
 * On iOS and Android, calls the zero-dependency native `LocalStorage` Capacitor plugin backed
 * by system SQLite (WAL mode), sandboxed files (`Documents/velotrace/` or `filesDir/velotrace/`),
 * and Keychain / Android Keystore. Outside Capacitor (web preview), falls back to an in-memory
 * driver with optional `localStorage` persistence.
 */

import { base64ToUint8, uint8ToBase64 } from './crypto'

export type SqlValue = string | number | null
export type SqlRow = Record<string, SqlValue>

/** Each call passes ownership of a chunk to the sink, starting with append=false. */
export type FileChunkWriter = (chunk: Uint8Array, append: boolean) => Promise<void>
export type FileStreamSource = (writeChunk: FileChunkWriter) => Promise<unknown>

export interface SqlStatement {
  sql: string
  params?: readonly SqlValue[]
}

export interface LocalSqlDriver {
  open(dbName?: string): Promise<{ path: string; walMode: boolean }>
  execute(
    sql: string,
    params?: readonly SqlValue[],
  ): Promise<{ changes: number; lastInsertRowid: number }>
  query<T extends SqlRow = SqlRow>(sql: string, params?: readonly SqlValue[]): Promise<T[]>
  executeBatch(statements: readonly SqlStatement[]): Promise<{ totalChanges: number }>
  writeFile(relPath: string, data: Uint8Array): Promise<{ size: number }>
  writeFileStream(relPath: string, produce: FileStreamSource): Promise<{ size: number }>
  readFile(relPath: string, maxBytes?: number): Promise<Uint8Array | null>
  deleteFile(relPath: string): Promise<boolean>
  existsFile(relPath: string): Promise<boolean>
  setSecret(key: string, value: string): Promise<void>
  getSecret(key: string): Promise<string | null>
  deleteSecret(key: string): Promise<void>
}

/** Maximum binary payload per native file bridge call. */
export const NATIVE_FILE_CHUNK_BYTES = 512 * 1024

/** Sandbox path shared by the local profile export and the native share sheet. */
export const PROFILE_EXPORT_PATH = 'exports/profile-export.zip'

export interface NativeLocalStoragePlugin {
  open(options: { dbName?: string }): Promise<{ path: string; walMode: boolean }>
  execute(options: {
    sql: string
    params?: SqlValue[]
  }): Promise<{ changes: number; lastInsertRowid: number }>
  query(options: { sql: string; params?: SqlValue[] }): Promise<{ rows: SqlRow[] }>
  executeBatch(options: {
    statements: Array<{ sql: string; params?: SqlValue[] }>
  }): Promise<{ totalChanges: number }>
  writeFile(options: { path: string; dataBase64: string }): Promise<{ size: number }>
  writeFileChunk?(options: {
    path: string
    dataBase64: string
    append?: boolean
  }): Promise<{ size: number }>
  readFile(options: { path: string }): Promise<{ exists: boolean; dataBase64: string | null }>
  readFileChunk?(options: {
    path: string
    offset: number
    length: number
  }): Promise<{ exists: boolean; totalSize: number; dataBase64: string | null; eof: boolean }>
  shareFile?(
    options:
      | { path: string; filename?: string; mimeType?: string }
      | { paths: string[]; mimeType: 'image/png' },
  ): Promise<{ shared: boolean }>
  deleteFile(options: { path: string }): Promise<{ deleted: boolean }>
  existsFile(options: { path: string }): Promise<{ exists: boolean }>
  setSecret(options: { key: string; value: string }): Promise<void>
  getSecret(options: { key: string }): Promise<{ value: string | null }>
  deleteSecret(options: { key: string }): Promise<void>
}

/** Returns the installed Capacitor storage bridge, or null outside the native app. */
export function getNativeLocalStoragePlugin(): NativeLocalStoragePlugin | null {
  const cap = (
    globalThis as { Capacitor?: { Plugins?: { LocalStorage?: NativeLocalStoragePlugin } } }
  ).Capacitor
  return cap?.Plugins?.LocalStorage ?? null
}

/** Validates a sandbox-relative path so neither native nor fallback drivers allow traversal. */
export function normalizeSandboxPath(relPath: string): string {
  const cleaned = relPath.replace(/\\/g, '/').replace(/^\/+/, '')
  if (
    !cleaned ||
    cleaned.includes('\0') ||
    cleaned.split('/').some((seg) => seg === '' || seg === '.' || seg === '..')
  ) {
    throw new Error(`Invalid sandbox path: ${relPath}`)
  }
  return cleaned
}

async function collectChunks(produce: FileStreamSource) {
  const chunks: Uint8Array[] = []
  let size = 0
  await produce(async (chunk) => {
    chunks.push(chunk)
    size += chunk.byteLength
  })
  return { chunks, size }
}

function joinChunks(chunks: Uint8Array[], size: number): Uint8Array {
  const bytes = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return bytes
}

/** Native iOS / Android driver calling Capacitor's `LocalStorage` plugin. */
export class CapacitorLocalSqlDriver implements LocalSqlDriver {
  constructor(private readonly plugin: NativeLocalStoragePlugin) {}

  async open(dbName = 'velotrace.db'): Promise<{ path: string; walMode: boolean }> {
    return this.plugin.open({ dbName })
  }

  async execute(
    sql: string,
    params: readonly SqlValue[] = [],
  ): Promise<{ changes: number; lastInsertRowid: number }> {
    return this.plugin.execute({ sql, params: [...params] })
  }

  async query<T extends SqlRow = SqlRow>(
    sql: string,
    params: readonly SqlValue[] = [],
  ): Promise<T[]> {
    const res = await this.plugin.query({ sql, params: [...params] })
    return (res.rows ?? []) as T[]
  }

  async executeBatch(statements: readonly SqlStatement[]): Promise<{ totalChanges: number }> {
    return this.plugin.executeBatch({
      statements: statements.map((stmt) => ({
        sql: stmt.sql,
        params: stmt.params ? [...stmt.params] : [],
      })),
    })
  }

  async writeFile(relPath: string, data: Uint8Array): Promise<{ size: number }> {
    const safePath = normalizeSandboxPath(relPath)
    const write = this.plugin.writeFileChunk?.bind(this.plugin)
    if (!write) {
      return this.plugin.writeFile({ path: safePath, dataBase64: uint8ToBase64(data) })
    }
    const writeChunks = async (bytes: Uint8Array) => {
      let offset = 0
      let result: { size: number }
      do {
        const chunk = bytes.subarray(offset, offset + NATIVE_FILE_CHUNK_BYTES)
        result = await write({
          path: safePath,
          dataBase64: uint8ToBase64(chunk),
          append: offset > 0,
        })
        offset += chunk.byteLength
      } while (offset < bytes.byteLength)
      return result
    }
    // The first chunk truncates the destination even if a later append fails.
    const previous = (await this.existsFile(safePath)) ? await this.readFile(safePath) : null
    try {
      return await writeChunks(data)
    } catch (error) {
      if (previous === null) await this.deleteFile(safePath).catch(() => false)
      else await writeChunks(previous)
      throw error
    }
  }

  async writeFileStream(relPath: string, produce: FileStreamSource): Promise<{ size: number }> {
    const path = normalizeSandboxPath(relPath)
    const write = this.plugin.writeFileChunk?.bind(this.plugin)
    if (!write) {
      const { chunks, size } = await collectChunks(produce)
      return this.plugin.writeFile({ path, dataBase64: uint8ToBase64(joinChunks(chunks, size)) })
    }
    let size = 0
    let started = false
    try {
      await produce(async (chunk, append) => {
        started = true
        const result = await write({ path, append, dataBase64: uint8ToBase64(chunk) })
        size = result.size
      })
      return { size }
    } catch (error) {
      if (started) await this.deleteFile(path)
      throw error
    }
  }

  async readFile(relPath: string, maxBytes = Infinity): Promise<Uint8Array | null> {
    const safePath = normalizeSandboxPath(relPath)
    if (typeof this.plugin.readFileChunk === 'function') {
      let bytes: Uint8Array | undefined
      let offset = 0
      for (;;) {
        const res = await this.plugin.readFileChunk({
          path: safePath,
          offset,
          length: Math.min(NATIVE_FILE_CHUNK_BYTES, maxBytes - offset),
        })
        if (!res.exists || res.dataBase64 === null) {
          if (offset === 0) return null
          throw new Error('File disappeared during native read')
        }
        if (res.totalSize > maxBytes) throw new RangeError('File exceeds maximum size')
        bytes ??= new Uint8Array(res.totalSize)
        if (res.totalSize !== bytes.length) throw new Error('File size changed during native read')
        if (!bytes.length && res.dataBase64 === '') return bytes
        const chunk = base64ToUint8(res.dataBase64)
        if (!chunk.byteLength && !res.eof) throw new Error('Empty native file chunk before EOF')
        bytes.set(chunk, offset)
        offset += chunk.byteLength
        if (offset === bytes.length) return bytes
        if (res.eof) throw new Error('File truncated during native read')
      }
    }
    const res = await this.plugin.readFile({ path: safePath })
    if (!res.exists || res.dataBase64 === null) return null
    const bytes = base64ToUint8(res.dataBase64)
    if (bytes.length > maxBytes) throw new RangeError('File exceeds maximum size')
    return bytes
  }

  async deleteFile(relPath: string): Promise<boolean> {
    const safePath = normalizeSandboxPath(relPath)
    const res = await this.plugin.deleteFile({ path: safePath })
    return res.deleted
  }

  async existsFile(relPath: string): Promise<boolean> {
    const safePath = normalizeSandboxPath(relPath)
    const res = await this.plugin.existsFile({ path: safePath })
    return res.exists
  }

  async setSecret(key: string, value: string): Promise<void> {
    await this.plugin.setSecret({ key, value })
  }

  async getSecret(key: string): Promise<string | null> {
    const res = await this.plugin.getSecret({ key })
    return res.value ?? null
  }

  async deleteSecret(key: string): Promise<void> {
    await this.plugin.deleteSecret({ key })
  }
}

interface TableSchema {
  primaryKeys: string[]
  uniqueCols: string[]
  partialUnique?: { column: string; value: string }[]
  rows: Readonly<SqlRow>[]
}

interface PersistedMemoryState {
  tables: Record<string, TableSchema>
  files: Record<string, string>
  secrets: Record<string, string>
}

function isTemporaryExport(path: string): boolean {
  return path.startsWith('exports/')
}

function splitTopLevelCommas(input: string): string[] {
  const parts: string[] = []
  let depth = 0
  let current = ''
  for (const ch of input) {
    if (ch === '(') depth += 1
    else if (ch === ')') depth -= 1
    if (ch === ',' && depth === 0) {
      parts.push(current.trim())
      current = ''
    } else {
      current += ch
    }
  }
  if (current.trim()) parts.push(current.trim())
  return parts
}

/**
 * Minimal SQL-compatible in-memory driver (with optional `localStorage` persistence) for browser
 * previews when Capacitor native plugins are absent. Supports the parameterized SQL subset issued
 * by VeloTrace's local repository (`CREATE TABLE`, `CREATE INDEX`, `INSERT [OR REPLACE|OR IGNORE]`,
 * `UPDATE`, `DELETE`, `SELECT` with simple `WHERE` AND-conjunctions and `ORDER BY`).
 */
export class MemoryLocalSqlDriver implements LocalSqlDriver {
  private tables = new Map<string, TableSchema>()
  private files = new Map<string, { chunks: Uint8Array[]; size: number }>()
  private secrets = new Map<string, string>()
  private readonly persistKey: string | null

  constructor(options: { persistKey?: string | null } = {}) {
    this.persistKey = options.persistKey ?? null
  }

  async open(dbName = 'velotrace.db'): Promise<{ path: string; walMode: boolean }> {
    if (this.persistKey && typeof globalThis.localStorage !== 'undefined') {
      try {
        const raw = globalThis.localStorage.getItem(this.persistKey)
        if (raw) {
          const parsed = JSON.parse(raw) as PersistedMemoryState
          this.tables = new Map(Object.entries(parsed.tables ?? {}))
          this.files = new Map(
            Object.entries(parsed.files ?? {})
              .filter(([path]) => !isTemporaryExport(path))
              .map(([path, data]) => {
                const bytes = base64ToUint8(data)
                return [path, { chunks: [bytes], size: bytes.byteLength }]
              }),
          )
          this.secrets = new Map(Object.entries(parsed.secrets ?? {}))
        }
      } catch {
        // Start clean if stored JSON is corrupted or inaccessible.
      }
    }
    return { path: `memory://${dbName}`, walMode: false }
  }

  private persist(): void {
    if (!this.persistKey || typeof globalThis.localStorage === 'undefined') return
    const state: PersistedMemoryState = {
      tables: Object.fromEntries(this.tables.entries()),
      files: Object.fromEntries(
        Array.from(this.files)
          .filter(([path]) => !isTemporaryExport(path))
          .map(([key, { chunks, size }]) => [
            key,
            uint8ToBase64(chunks.length === 1 ? chunks[0]! : joinChunks(chunks, size)),
          ]),
      ),
      secrets: Object.fromEntries(this.secrets.entries()),
    }
    globalThis.localStorage.setItem(this.persistKey, JSON.stringify(state))
  }

  private updateEntry<T>(entries: Map<string, T>, key: string, value?: T): boolean {
    const previous = entries.get(key)
    if (value !== undefined) entries.set(key, value)
    else if (!entries.delete(key)) return false
    if (entries === this.files && isTemporaryExport(key)) return true
    try {
      this.persist()
    } catch (error) {
      if (previous === undefined) entries.delete(key)
      else entries.set(key, previous)
      throw error
    }
    return true
  }

  private getTable(name: string): TableSchema {
    const table = this.tables.get(name.toLowerCase())
    if (!table) throw new Error(`SQL error: no such table: ${name}`)
    return table
  }

  private evalWhere(
    row: SqlRow,
    whereClause: string | undefined,
    params: readonly SqlValue[],
    paramOffset: number,
  ): boolean {
    if (!whereClause) return true
    const conditions = whereClause.split(/\s+AND\s+/i)
    let idx = paramOffset
    for (const rawCond of conditions) {
      const cond = rawCond.trim()
      const values = /^(\w+)\s+IN\s*\((\?(?:,\s*\?)*)\)$/i.exec(cond)
      if (values) {
        const count = values[2]!.split(',').length
        const value = row[values[1]!]
        if (value == null || !params.slice(idx, idx + count).includes(value)) return false
        idx += count
        continue
      }
      if (cond.startsWith('(') && cond.endsWith(')')) {
        let match = false
        for (const part of cond.slice(1, -1).split(/\s+OR\s+/i)) {
          match ||= this.evalWhere(row, part, params, idx)
          idx += (part.match(/\?/g) ?? []).length
        }
        if (!match) return false
        continue
      }
      const isNullMatch = /^([a-zA-Z_]\w*)\s+IS\s+NULL$/i.exec(cond)
      if (isNullMatch) {
        if (row[isNullMatch[1]!] !== null && row[isNullMatch[1]!] !== undefined) return false
        continue
      }
      const isNotNullMatch = /^([a-zA-Z_]\w*)\s+IS\s+NOT\s+NULL$/i.exec(cond)
      if (isNotNullMatch) {
        if (row[isNotNullMatch[1]!] === null || row[isNotNullMatch[1]!] === undefined) return false
        continue
      }
      const cmpMatch = /^([a-zA-Z_]\w*|COALESCE\(\w+, \w+\))\s*(=|!=|<>|>=|<=|>|<)\s*\?$/i.exec(
        cond,
      )
      if (!cmpMatch) {
        throw new Error(`MemoryLocalSqlDriver unsupported WHERE condition: ${cond}`)
      }
      const col = cmpMatch[1]!
      const op = cmpMatch[2]!
      const target = params[idx] ?? null
      idx += 1
      const fallback = /^COALESCE\((\w+), (\w+)\)$/i.exec(col)
      const val = fallback ? (row[fallback[1]!] ?? row[fallback[2]!] ?? null) : (row[col] ?? null)
      if (val === null || target === null) return false
      if (op === '=' && val !== target) return false
      if ((op === '!=' || op === '<>') && val === target) return false
      if (op === '>' && !(val > target)) return false
      if (op === '>=' && !(val >= target)) return false
      if (op === '<' && !(val < target)) return false
      if (op === '<=' && !(val <= target)) return false
    }
    return true
  }

  private matchesPrimaryKey(table: TableSchema, a: SqlRow, b: SqlRow): boolean {
    if (table.primaryKeys.length === 0) return false
    return table.primaryKeys.every((pk) => a[pk] === b[pk] && a[pk] !== null && a[pk] !== undefined)
  }

  private uniqueConflict(table: TableSchema, candidate: SqlRow, ignoreIndex = -1) {
    for (let i = 0; i < table.rows.length; i += 1) {
      if (i === ignoreIndex) continue
      const existing = table.rows[i]!
      const column =
        table.uniqueCols.find(
          (col) => candidate[col] != null && existing[col] === candidate[col],
        ) ??
        table.partialUnique?.find(
          ({ column, value }) => candidate[column] === value && existing[column] === value,
        )?.column
      if (column) return { column, index: i }
    }
    return null
  }

  private execSync(
    rawSql: string,
    params: readonly SqlValue[],
  ): { changes: number; lastInsertRowid: number } {
    const sql = rawSql.trim().replace(/;$/, '')
    // A partial unique index can constrain one value while allowing others to repeat.
    const partialIndex =
      /^CREATE\s+UNIQUE\s+INDEX\s+IF\s+NOT\s+EXISTS\s+\w+\s+ON\s+(\w+)\s*\((\w+)\)\s+WHERE\s+\2\s*=\s*'([^']+)'$/i.exec(
        sql,
      )
    if (partialIndex) {
      const table = this.getTable(partialIndex[1]!)
      const column = partialIndex[2]!
      const value = partialIndex[3]!
      const indexes = (table.partialUnique ??= [])
      if (!indexes.some((index) => index.column === column && index.value === value)) {
        indexes.push({ column, value })
      }
      return { changes: 0, lastInsertRowid: 0 }
    }
    if (!sql || /^PRAGMA\b/i.test(sql) || /^CREATE\s+(?:UNIQUE\s+)?INDEX\b/i.test(sql)) {
      return { changes: 0, lastInsertRowid: 0 }
    }

    const createMatch =
      /^CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?([a-zA-Z_]\w*)\s*\(([\s\S]+)\)$/i.exec(sql)
    if (createMatch) {
      const name = createMatch[1]!.toLowerCase()
      if (!this.tables.has(name)) {
        const defs = splitTopLevelCommas(createMatch[2]!)
        const primaryKeys: string[] = []
        const uniqueCols: string[] = []
        for (const def of defs) {
          const tablePk = /^PRIMARY\s+KEY\s*\(([^)]+)\)/i.exec(def)
          if (tablePk) {
            primaryKeys.push(...tablePk[1]!.split(',').map((c) => c.trim()))
            continue
          }
          const colMatch = /^([a-zA-Z_]\w*)\s+(.+)$/i.exec(def)
          if (!colMatch) continue
          const colName = colMatch[1]!
          const rest = colMatch[2]!
          if (/\bPRIMARY\s+KEY\b/i.test(rest)) primaryKeys.push(colName)
          if (/\bUNIQUE\b/i.test(rest)) uniqueCols.push(colName)
        }
        this.tables.set(name, { primaryKeys, uniqueCols, rows: [] })
      }
      return { changes: 0, lastInsertRowid: 0 }
    }

    const addColumn = /^ALTER\s+TABLE\s+(\w+)\s+ADD\s+COLUMN\s+(\w+)\s+\w+$/i.exec(sql)
    if (addColumn) {
      const table = this.getTable(addColumn[1]!)
      const column = addColumn[2]!
      table.rows = table.rows.map((row) => ({ ...row, [column]: null }))
      return { changes: 0, lastInsertRowid: 0 }
    }

    const insertMatch =
      /^INSERT(?:\s+OR\s+(REPLACE|IGNORE))?\s+INTO\s+([a-zA-Z_]\w*)\s*\(([^)]+)\)\s*VALUES\s*\(([^)]+)\)$/i.exec(
        sql,
      )
    if (insertMatch) {
      const mode = insertMatch[1]?.toUpperCase()
      const table = this.getTable(insertMatch[2]!)
      const cols = insertMatch[3]!.split(',').map((c) => c.trim())
      const row: SqlRow = {}
      cols.forEach((col, i) => {
        row[col] = params[i] ?? null
      })

      const pkIdx = table.rows.findIndex((existing) => this.matchesPrimaryKey(table, existing, row))
      if (pkIdx >= 0) {
        if (mode === 'IGNORE') return { changes: 0, lastInsertRowid: 0 }
        if (mode === 'REPLACE') {
          const conflict = this.uniqueConflict(table, row, pkIdx)
          if (conflict) {
            throw new Error('UNIQUE constraint failed: ' + insertMatch[2] + '.' + conflict.column)
          }
          table.rows[pkIdx] = row
          return { changes: 1, lastInsertRowid: pkIdx + 1 }
        }
        throw new Error('UNIQUE constraint failed: primary key')
      }
      const conflict = this.uniqueConflict(table, row)
      if (conflict) {
        if (mode === 'IGNORE') return { changes: 0, lastInsertRowid: 0 }
        if (mode === 'REPLACE') {
          table.rows[conflict.index] = row
          return { changes: 1, lastInsertRowid: conflict.index + 1 }
        }
        throw new Error('UNIQUE constraint failed: ' + insertMatch[2] + '.' + conflict.column)
      }
      table.rows.push(row)
      return { changes: 1, lastInsertRowid: table.rows.length }
    }

    const updateMatch =
      /^UPDATE\s+([a-zA-Z_]\w*)\s+SET\s+([\s\S]+?)(?:\s+WHERE\s+([\s\S]+))?$/i.exec(sql)
    if (updateMatch) {
      const table = this.getTable(updateMatch[1]!)
      const assignments = splitTopLevelCommas(updateMatch[2]!)
      const setCols = assignments.map((a) => {
        const m = /^([a-zA-Z_]\w*)\s*=\s*\?$/.exec(a.trim())
        if (!m) throw new Error(`MemoryLocalSqlDriver unsupported SET clause: ${a}`)
        return m[1]!
      })
      const whereClause = updateMatch[3]
      let changes = 0
      for (let i = 0; i < table.rows.length; i += 1) {
        const row = table.rows[i]!
        if (!this.evalWhere(row, whereClause, params, setCols.length)) continue
        const updated: SqlRow = { ...row }
        setCols.forEach((col, j) => {
          updated[col] = params[j] ?? null
        })
        const conflict = this.uniqueConflict(table, updated, i)
        if (conflict) {
          throw new Error('UNIQUE constraint failed: ' + updateMatch[1] + '.' + conflict.column)
        }
        table.rows[i] = updated
        changes += 1
      }
      return { changes, lastInsertRowid: 0 }
    }

    const deleteMatch = /^DELETE\s+FROM\s+([a-zA-Z_]\w*)(?:\s+WHERE\s+([\s\S]+))?$/i.exec(sql)
    if (deleteMatch) {
      const table = this.getTable(deleteMatch[1]!)
      const whereClause = deleteMatch[2]
      const before = table.rows.length
      table.rows = table.rows.filter((row) => !this.evalWhere(row, whereClause, params, 0))
      return { changes: before - table.rows.length, lastInsertRowid: 0 }
    }

    throw new Error(`MemoryLocalSqlDriver unsupported statement: ${sql}`)
  }

  async execute(
    sql: string,
    params: readonly SqlValue[] = [],
  ): Promise<{ changes: number; lastInsertRowid: number }> {
    const write = () => this.execSync(sql, params)
    return this.persistKey ? this.commitTables(write) : write()
  }

  async executeBatch(statements: readonly SqlStatement[]): Promise<{ totalChanges: number }> {
    return this.commitTables(() => {
      let totalChanges = 0
      for (const stmt of statements) {
        const res = this.execSync(stmt.sql, stmt.params ?? [])
        totalChanges += res.changes
      }
      return { totalChanges }
    })
  }

  private commitTables<T>(write: () => T): T {
    // Writes replace rows, so a rollback snapshot can share the row objects.
    const backup = new Map<string, TableSchema>()
    for (const [k, v] of this.tables.entries()) {
      backup.set(k, {
        primaryKeys: [...v.primaryKeys],
        uniqueCols: [...v.uniqueCols],
        partialUnique: v.partialUnique?.slice(),
        rows: v.rows.slice(),
      })
    }
    try {
      const result = write()
      this.persist()
      return result
    } catch (error) {
      this.tables = backup
      throw error
    }
  }

  async query<T extends SqlRow = SqlRow>(
    rawSql: string,
    params: readonly SqlValue[] = [],
  ): Promise<T[]> {
    const sql = rawSql.trim().replace(/;$/, '')
    const selectMatch =
      /^SELECT\s+([\s\S]+?)\s+FROM\s+([a-zA-Z_]\w*)(?:\s+WHERE\s+([\s\S]+?))?(?:\s+ORDER\s+BY\s+([\s\S]+?))?(?:\s+LIMIT\s+(\?|\d+)(?:\s+OFFSET\s+(\?|\d+))?)?$/i.exec(
        sql,
      )
    if (!selectMatch) {
      throw new Error(`MemoryLocalSqlDriver unsupported SELECT: ${sql}`)
    }
    const selectList = selectMatch[1]!.trim()
    const table = this.getTable(selectMatch[2]!)
    const whereClause = selectMatch[3]
    const orderBy = selectMatch[4]
    const limitToken = selectMatch[5]

    let rows = table.rows
      .filter((row) => this.evalWhere(row, whereClause, params, 0))
      .map((row) => ({ ...row }))

    if (orderBy) {
      const specs = orderBy.split(',').map((part) => {
        const m = /^([a-zA-Z_]\w*)(?:\s+(ASC|DESC))?$/i.exec(part.trim())
        if (!m) throw new Error(`Unsupported ORDER BY: ${part}`)
        return { col: m[1]!, desc: m[2]?.toUpperCase() === 'DESC' }
      })
      rows.sort((a, b) => {
        for (const { col, desc } of specs) {
          const av = a[col] ?? null
          const bv = b[col] ?? null
          if (av === bv) continue
          if (av === null) return desc ? 1 : -1
          if (bv === null) return desc ? -1 : 1
          const cmp = av < bv ? -1 : 1
          return desc ? -cmp : cmp
        }
        return 0
      })
    }

    if (limitToken) {
      const whereParamCount = (whereClause?.match(/\?/g) ?? []).length
      const limit = limitToken === '?' ? Number(params[whereParamCount] ?? 0) : Number(limitToken)
      const offsetToken = selectMatch[6]
      const offset =
        offsetToken === '?'
          ? Number(params[whereParamCount + Number(limitToken === '?')])
          : Number(offsetToken ?? 0)
      rows = rows.slice(offset, offset + Math.max(0, limit))
    }

    if (selectList === '*') {
      return rows as T[]
    }

    const cols = selectList.split(',').map((c) => c.trim())
    return rows.map((row) => {
      const projected: SqlRow = {}
      for (const col of cols) {
        projected[col] = row[col] ?? null
      }
      return projected as T
    })
  }

  async writeFile(relPath: string, data: Uint8Array): Promise<{ size: number }> {
    const safePath = normalizeSandboxPath(relPath)
    const copy = new Uint8Array(data.byteLength)
    copy.set(data)
    this.updateEntry(this.files, safePath, { chunks: [copy], size: copy.byteLength })
    return { size: copy.byteLength }
  }

  async writeFileStream(relPath: string, produce: FileStreamSource): Promise<{ size: number }> {
    const safePath = normalizeSandboxPath(relPath)
    const file = await collectChunks(produce)
    this.updateEntry(this.files, safePath, file)
    return { size: file.size }
  }

  async readFile(relPath: string, maxBytes = Infinity): Promise<Uint8Array | null> {
    const safePath = normalizeSandboxPath(relPath)
    const existing = this.files.get(safePath)
    if (!existing) return null
    if (existing.size > maxBytes) throw new RangeError('File exceeds maximum size')
    return joinChunks(existing.chunks, existing.size)
  }

  async deleteFile(relPath: string): Promise<boolean> {
    return this.updateEntry(this.files, normalizeSandboxPath(relPath))
  }

  async existsFile(relPath: string): Promise<boolean> {
    return this.files.has(normalizeSandboxPath(relPath))
  }

  async setSecret(key: string, value: string): Promise<void> {
    this.updateEntry(this.secrets, key, value)
  }

  async getSecret(key: string): Promise<string | null> {
    return this.secrets.get(key) ?? null
  }

  async deleteSecret(key: string): Promise<void> {
    this.updateEntry(this.secrets, key)
  }
}

/** Creates the active platform driver: native Capacitor SQLite on iOS/Android, browser fallback elsewhere. */
export function createDefaultLocalDriver(): LocalSqlDriver {
  const nativePlugin = getNativeLocalStoragePlugin()
  if (nativePlugin) {
    return new CapacitorLocalSqlDriver(nativePlugin)
  }
  return new MemoryLocalSqlDriver({ persistKey: 'velotrace_local_mobile_v1' })
}
