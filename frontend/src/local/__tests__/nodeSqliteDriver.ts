/**
 * Real SQLite test driver backed by Node 24's built-in `node:sqlite` (`DatabaseSync`)
 * and a temp filesystem directory, verifying the exact SQL DDL, WAL mode, constraints,
 * transactions, and reopen persistence used on iOS and Android.
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import {
  type FileStreamSource,
  type LocalSqlDriver,
  normalizeSandboxPath,
  type SqlRow,
  type SqlStatement,
  type SqlValue,
} from '../db/driver'

export class NodeSqliteDriver implements LocalSqlDriver {
  private db: DatabaseSync | null = null
  private secrets = new Map<string, string>()
  readonly rootDir: string
  readonly dbPath: string

  constructor(rootDir?: string, dbName = 'velotrace.db') {
    this.rootDir = rootDir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'velotrace-local-test-'))
    fs.mkdirSync(this.rootDir, { recursive: true })
    this.dbPath = path.join(this.rootDir, dbName)
  }

  async open(): Promise<{ path: string; walMode: boolean }> {
    if (!this.db) {
      this.db = new DatabaseSync(this.dbPath)
      this.db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;')
    }
    return { path: this.dbPath, walMode: true }
  }

  close(): void {
    if (this.db) {
      this.db.close()
      this.db = null
    }
  }

  cleanup(): void {
    this.close()
    fs.rmSync(this.rootDir, { recursive: true, force: true })
  }

  private requireDb(): DatabaseSync {
    if (!this.db) throw new Error('Database not opened')
    return this.db
  }

  async execute(
    sql: string,
    params: readonly SqlValue[] = [],
  ): Promise<{ changes: number; lastInsertRowid: number }> {
    const db = this.requireDb()
    const stmt = db.prepare(sql)
    const info = stmt.run(...params)
    return {
      changes: Number(info.changes ?? 0),
      lastInsertRowid: Number(info.lastInsertRowid ?? 0),
    }
  }

  async query<T extends SqlRow = SqlRow>(
    sql: string,
    params: readonly SqlValue[] = [],
  ): Promise<T[]> {
    const db = this.requireDb()
    const stmt = db.prepare(sql)
    const rows = stmt.all(...params) as Array<Record<string, unknown>>
    return rows.map((row) => ({ ...row }) as T)
  }

  async executeBatch(statements: readonly SqlStatement[]): Promise<{ totalChanges: number }> {
    const db = this.requireDb()
    let totalChanges = 0
    db.exec('BEGIN IMMEDIATE')
    try {
      for (const item of statements) {
        const stmt = db.prepare(item.sql)
        const info = stmt.run(...(item.params ?? []))
        totalChanges += Number(info.changes ?? 0)
      }
      db.exec('COMMIT')
      return { totalChanges }
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }

  async writeFile(relPath: string, data: Uint8Array): Promise<{ size: number }> {
    const safe = normalizeSandboxPath(relPath)
    const full = path.join(this.rootDir, safe)
    fs.mkdirSync(path.dirname(full), { recursive: true })
    fs.writeFileSync(full, data)
    return { size: data.byteLength }
  }

  async writeFileStream(relPath: string, produce: FileStreamSource): Promise<{ size: number }> {
    const safe = normalizeSandboxPath(relPath)
    let size = 0
    try {
      await produce(async (chunk, append) => {
        if (append) fs.appendFileSync(path.join(this.rootDir, safe), chunk)
        else await this.writeFile(safe, chunk)
        size += chunk.length
      })
      return { size }
    } catch (error) {
      if (size > 0) await this.deleteFile(safe)
      throw error
    }
  }

  async readFile(relPath: string, maxBytes = Infinity): Promise<Uint8Array | null> {
    const safe = normalizeSandboxPath(relPath)
    const full = path.join(this.rootDir, safe)
    if (!fs.existsSync(full)) return null
    if (fs.statSync(full).size > maxBytes) throw new RangeError('File exceeds maximum size')
    return new Uint8Array(fs.readFileSync(full))
  }

  async deleteFile(relPath: string): Promise<boolean> {
    const safe = normalizeSandboxPath(relPath)
    const full = path.join(this.rootDir, safe)
    if (!fs.existsSync(full)) return false
    fs.unlinkSync(full)
    return true
  }

  async existsFile(relPath: string): Promise<boolean> {
    const safe = normalizeSandboxPath(relPath)
    return fs.existsSync(path.join(this.rootDir, safe))
  }

  async setSecret(key: string, value: string): Promise<void> {
    this.secrets.set(key, value)
  }

  async getSecret(key: string): Promise<string | null> {
    return this.secrets.get(key) ?? null
  }

  async deleteSecret(key: string): Promise<void> {
    this.secrets.delete(key)
  }
}
