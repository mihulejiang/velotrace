import Capacitor
import Foundation
import Security
import SQLite3
import UIKit

private let sqliteTransient = unsafeBitCast(-1, to: sqlite3_destructor_type.self)

/// Zero-dependency native SQLite (WAL mode), sandbox file I/O (`Library/Application Support/velotrace/`),
/// and iOS Keychain credential plugin sharing an identical JS contract with Android.
@objc(LocalStoragePlugin)
public final class LocalStoragePlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "LocalStoragePlugin"
    public let jsName = "LocalStorage"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "open", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "execute", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "query", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "executeBatch", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "writeFile", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "writeFileChunk", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "readFileChunk", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "shareFile", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "readFile", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "deleteFile", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "existsFile", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setSecret", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getSecret", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "deleteSecret", returnType: CAPPluginReturnPromise),
    ]

    private static let keychainService = "io.github.mihulejiang.velotrace.secrets"
    private static let shareStageTTL: TimeInterval = 60 * 60
    private let queue = DispatchQueue(label: "io.velotrace.localstorage.serial")
    private var db: OpaquePointer?

    override public func load() {
        queue.async {
            do {
                _ = try Self.prepareShareCache()
            } catch {
                NSLog("LocalStorage: could not prepare the share cache: %@", error.localizedDescription)
            }
        }
    }

    deinit {
        if let handle = db {
            sqlite3_close(handle)
        }
    }

    private static let sandboxDirectory = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)
        .first?.appendingPathComponent("velotrace", isDirectory: true)

    static func rootDirectory() throws -> URL {
        guard let dir = sandboxDirectory else {
            throw NSError(domain: "LocalStorage", code: 1, userInfo: [NSLocalizedDescriptionKey: "Application Support directory unavailable"])
        }
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        guard try dir.resourceValues(forKeys: [.isSymbolicLinkKey]).isSymbolicLink != true else {
            throw NSError(domain: "LocalStorage", code: 3, userInfo: [NSLocalizedDescriptionKey: "Invalid sandbox directory"])
        }
        _ = migrateLegacyDocumentsDirectoryIfNeeded
        return dir.resolvingSymlinksInPath()
    }

    /// Static initialization runs the migration once, even when VideoExport and LocalStorage start concurrently.
    private static let migrateLegacyDocumentsDirectoryIfNeeded: Void = {
        guard let targetDir = sandboxDirectory else { return }
        let fm = FileManager.default
        guard let docs = fm.urls(for: .documentDirectory, in: .userDomainMask).first else { return }
        let legacyDir = docs.appendingPathComponent("velotrace", isDirectory: true)
        let legacyDb = legacyDir.appendingPathComponent("velotrace.db")
        let targetDb = targetDir.appendingPathComponent("velotrace.db")
        guard fm.fileExists(atPath: legacyDb.path), !fm.fileExists(atPath: targetDb.path) else { return }
        guard let items = try? fm.contentsOfDirectory(at: legacyDir, includingPropertiesForKeys: nil) else { return }
        for item in items {
            let name = item.lastPathComponent
            if name == "incoming" { continue }
            let dest = targetDir.appendingPathComponent(name)
            if !fm.fileExists(atPath: dest.path) {
                try? fm.moveItem(at: item, to: dest)
            }
        }
    }()

    static func resolveSandboxFile(_ relPath: String) throws -> URL {
        let normalized = relPath.replacingOccurrences(of: "\\", with: "/")
        let segments = normalized.split(separator: "/", omittingEmptySubsequences: false)
        if normalized.isEmpty || normalized.contains("\0") ||
            segments.first?.lowercased() == VideoExportPlugin.stagingDirectoryName ||
            segments.contains(where: { $0.isEmpty || $0 == "." || $0 == ".." }) {
            throw NSError(domain: "LocalStorage", code: 2, userInfo: [NSLocalizedDescriptionKey: "Invalid sandbox path"])
        }
        var target = try rootDirectory()
        // A missing last component prevents resolvingSymlinksInPath from resolving its parents.
        for segment in segments {
            target.appendPathComponent(String(segment))
            if (try? target.resourceValues(forKeys: [.isSymbolicLinkKey]).isSymbolicLink) == true {
                throw NSError(domain: "LocalStorage", code: 3, userInfo: [NSLocalizedDescriptionKey: "Invalid sandbox link"])
            }
        }
        return target
    }

    private func ensureOpen(dbName: String = "velotrace.db") throws -> (OpaquePointer, String, Bool) {
        let safeName = dbName.replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "..", with: "_")
        let dbURL = try Self.rootDirectory().appendingPathComponent(safeName.isEmpty ? "velotrace.db" : safeName)
        if let existing = db {
            return (existing, dbURL.path, true)
        }
        var handle: OpaquePointer?
        let flags = SQLITE_OPEN_CREATE | SQLITE_OPEN_READWRITE | SQLITE_OPEN_FULLMUTEX
        let rc = sqlite3_open_v2(dbURL.path, &handle, flags, nil)
        guard rc == SQLITE_OK, let opened = handle else {
            let msg = handle.flatMap { String(cString: sqlite3_errmsg($0)) } ?? "sqlite3_open_v2 failed"
            if let handle { sqlite3_close(handle) }
            throw NSError(domain: "LocalStorage", code: Int(rc), userInfo: [NSLocalizedDescriptionKey: msg])
        }
        sqlite3_busy_timeout(opened, 5000)
        var walEnabled = false
        var stmt: OpaquePointer?
        if sqlite3_prepare_v2(opened, "PRAGMA journal_mode = WAL;", -1, &stmt, nil) == SQLITE_OK {
            if sqlite3_step(stmt) == SQLITE_ROW, let cStr = sqlite3_column_text(stmt, 0) {
                walEnabled = String(cString: cStr).lowercased() == "wal"
            }
        }
        sqlite3_finalize(stmt)
        sqlite3_exec(opened, "PRAGMA foreign_keys = ON; PRAGMA synchronous = NORMAL;", nil, nil, nil)
        db = opened
        return (opened, dbURL.path, walEnabled)
    }

    private func bindParams(_ stmt: OpaquePointer, params: [Any]) throws {
        for (idx, value) in params.enumerated() {
            let bindIndex = Int32(idx + 1)
            if value is NSNull {
                sqlite3_bind_null(stmt, bindIndex)
            } else if let str = value as? String {
                sqlite3_bind_text(stmt, bindIndex, str, -1, sqliteTransient)
            } else if let num = value as? NSNumber {
                if CFGetTypeID(num) == CFBooleanGetTypeID() {
                    sqlite3_bind_int64(stmt, bindIndex, num.boolValue ? 1 : 0)
                } else if CFNumberIsFloatType(num) {
                    sqlite3_bind_double(stmt, bindIndex, num.doubleValue)
                } else {
                    sqlite3_bind_int64(stmt, bindIndex, num.int64Value)
                }
            } else {
                sqlite3_bind_text(stmt, bindIndex, String(describing: value), -1, sqliteTransient)
            }
        }
    }

    private func executeStatement(_ handle: OpaquePointer, sql: String, params: [Any]) throws -> (Int, Int64) {
        var stmt: OpaquePointer?
        guard sqlite3_prepare_v2(handle, sql, -1, &stmt, nil) == SQLITE_OK, let prepared = stmt else {
            throw NSError(domain: "LocalStorage", code: 10, userInfo: [NSLocalizedDescriptionKey: String(cString: sqlite3_errmsg(handle))])
        }
        defer { sqlite3_finalize(prepared) }
        try bindParams(prepared, params: params)
        let stepRc = sqlite3_step(prepared)
        if stepRc != SQLITE_DONE && stepRc != SQLITE_ROW {
            throw NSError(domain: "LocalStorage", code: Int(stepRc), userInfo: [NSLocalizedDescriptionKey: String(cString: sqlite3_errmsg(handle))])
        }
        let changes = Int(sqlite3_changes(handle))
        let lastRowId = sqlite3_last_insert_rowid(handle)
        return (changes, lastRowId)
    }

    @objc public func open(_ call: CAPPluginCall) {
        let dbName = call.getString("dbName") ?? "velotrace.db"
        queue.async {
            do {
                let (_, path, wal) = try self.ensureOpen(dbName: dbName)
                call.resolve(["path": path, "walMode": wal])
            } catch {
                call.reject(error.localizedDescription)
            }
        }
    }

    @objc public func execute(_ call: CAPPluginCall) {
        guard let sql = call.getString("sql") else {
            call.reject("Missing sql parameter")
            return
        }
        let params = call.getArray("params") ?? []
        queue.async {
            do {
                let (handle, _, _) = try self.ensureOpen()
                let (changes, lastRowId) = try self.executeStatement(handle, sql: sql, params: params)
                call.resolve(["changes": changes, "lastInsertRowid": lastRowId])
            } catch {
                call.reject(error.localizedDescription)
            }
        }
    }

    @objc public func query(_ call: CAPPluginCall) {
        guard let sql = call.getString("sql") else {
            call.reject("Missing sql parameter")
            return
        }
        let params = call.getArray("params") ?? []
        queue.async {
            do {
                let (handle, _, _) = try self.ensureOpen()
                var stmt: OpaquePointer?
                guard sqlite3_prepare_v2(handle, sql, -1, &stmt, nil) == SQLITE_OK, let prepared = stmt else {
                    throw NSError(domain: "LocalStorage", code: 11, userInfo: [NSLocalizedDescriptionKey: String(cString: sqlite3_errmsg(handle))])
                }
                defer { sqlite3_finalize(prepared) }
                try self.bindParams(prepared, params: params)

                var rows: [[String: Any]] = []
                let colCount = sqlite3_column_count(prepared)
                while true {
                    let rc = sqlite3_step(prepared)
                    if rc == SQLITE_ROW {
                        var row: [String: Any] = [:]
                        for i in 0..<colCount {
                            guard let namePtr = sqlite3_column_name(prepared, i) else { continue }
                            let colName = String(cString: namePtr)
                            switch sqlite3_column_type(prepared, i) {
                            case SQLITE_NULL:
                                row[colName] = NSNull()
                            case SQLITE_INTEGER:
                                row[colName] = sqlite3_column_int64(prepared, i)
                            case SQLITE_FLOAT:
                                row[colName] = sqlite3_column_double(prepared, i)
                            case SQLITE_TEXT:
                                if let textPtr = sqlite3_column_text(prepared, i) {
                                    row[colName] = String(cString: textPtr)
                                } else {
                                    row[colName] = ""
                                }
                            default:
                                row[colName] = NSNull()
                            }
                        }
                        rows.append(row)
                    } else if rc == SQLITE_DONE {
                        break
                    } else {
                        throw NSError(domain: "LocalStorage", code: Int(rc), userInfo: [NSLocalizedDescriptionKey: String(cString: sqlite3_errmsg(handle))])
                    }
                }
                call.resolve(["rows": rows])
            } catch {
                call.reject(error.localizedDescription)
            }
        }
    }

    @objc public func executeBatch(_ call: CAPPluginCall) {
        guard let statements = call.getArray("statements") else {
            call.reject("Missing statements array")
            return
        }
        queue.async {
            do {
                let (handle, _, _) = try self.ensureOpen()
                guard sqlite3_exec(handle, "BEGIN IMMEDIATE;", nil, nil, nil) == SQLITE_OK else {
                    throw NSError(domain: "LocalStorage", code: 12, userInfo: [NSLocalizedDescriptionKey: String(cString: sqlite3_errmsg(handle))])
                }
                var totalChanges = 0
                do {
                    for (index, raw) in statements.enumerated() {
                        guard let dict = raw as? [String: Any], let sql = dict["sql"] as? String,
                              !sql.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
                            throw NSError(domain: "LocalStorage", code: 14, userInfo: [
                                NSLocalizedDescriptionKey: "Invalid statement or missing sql at index \(index)",
                            ])
                        }
                        let params = (dict["params"] as? [Any]) ?? []
                        let (changes, _) = try self.executeStatement(handle, sql: sql, params: params)
                        totalChanges += changes
                    }
                    guard sqlite3_exec(handle, "COMMIT;", nil, nil, nil) == SQLITE_OK else {
                        throw NSError(domain: "LocalStorage", code: 13, userInfo: [NSLocalizedDescriptionKey: String(cString: sqlite3_errmsg(handle))])
                    }
                } catch {
                    sqlite3_exec(handle, "ROLLBACK;", nil, nil, nil)
                    throw error
                }
                call.resolve(["totalChanges": totalChanges])
            } catch {
                call.reject(error.localizedDescription)
            }
        }
    }

    @objc public func writeFile(_ call: CAPPluginCall) {
        writeFile(call, append: false)
    }

    @objc public func writeFileChunk(_ call: CAPPluginCall) {
        writeFile(call, append: call.getBool("append", false))
    }

    private static func withWriteHandle<T>(at url: URL, _ write: (FileHandle) throws -> T) throws -> T {
        let handle = try FileHandle(forWritingTo: url)
        let result: T
        do {
            result = try write(handle)
        } catch {
            try? handle.close()
            throw error
        }
        try handle.close()
        return result
    }

    private static func copyContents(of source: URL, to output: FileHandle) throws {
        let input = try FileHandle(forReadingFrom: source)
        defer { try? input.close() }
        while let chunk = try input.read(upToCount: 64 * 1024), !chunk.isEmpty {
            try output.write(contentsOf: chunk)
        }
    }

    private static func appendChunk(_ data: Data, to url: URL) throws -> UInt64 {
        let fm = FileManager.default
        let links = try fm.attributesOfItem(atPath: url.path)[.referenceCount] as? Int ?? 1
        if links == 1 {
            return try withWriteHandle(at: url) { handle in
                try handle.seekToEnd()
                try handle.write(contentsOf: data)
                return try handle.offset()
            }
        }

        // A staged share still references this inode. Publish a new one only after the full append succeeds.
        let tmp = url.deletingLastPathComponent().appendingPathComponent("write-\(UUID().uuidString).tmp")
        try Data().write(to: tmp, options: .withoutOverwriting)
        defer { try? fm.removeItem(at: tmp) }
        let size = try withWriteHandle(at: tmp) { handle in
            try copyContents(of: url, to: handle)
            try handle.write(contentsOf: data)
            return try handle.offset()
        }
        _ = try fm.replaceItemAt(url, withItemAt: tmp)
        return size
    }

    private func writeFile(_ call: CAPPluginCall, append: Bool) {
        guard let relPath = call.getString("path"), let b64 = call.getString("dataBase64") else {
            call.reject("Missing path or dataBase64")
            return
        }
        queue.async {
            do {
                let url = try Self.resolveSandboxFile(relPath)
                // Foundation accepts excess trailing padding, including an all-padding string.
                guard !b64.hasSuffix("==="), let data = Data(base64Encoded: b64) else {
                    throw NSError(domain: "LocalStorage", code: 20, userInfo: [NSLocalizedDescriptionKey: "Invalid base64 payload"])
                }
                try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
                if append && FileManager.default.fileExists(atPath: url.path) {
                    let size = try Self.appendChunk(data, to: url)
                    call.resolve(["size": size])
                } else {
                    try data.write(to: url, options: .atomic)
                    call.resolve(["size": data.count])
                }
            } catch {
                call.reject(error.localizedDescription)
            }
        }
    }

    private static func isRegularFile(_ url: URL) throws -> Bool {
        guard FileManager.default.fileExists(atPath: url.path) else { return false }
        return try url.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile == true
    }

    @objc public func readFileChunk(_ call: CAPPluginCall) {
        guard let relPath = call.getString("path"),
              let offset = call.getInt("offset"), offset >= 0,
              let length = call.getInt("length"), length > 0 else {
            call.reject("Expected a path, non-negative offset and positive length")
            return
        }
        queue.async {
            do {
                let url = try Self.resolveSandboxFile(relPath)
                guard try Self.isRegularFile(url) else {
                    call.resolve(["exists": false, "totalSize": 0, "dataBase64": NSNull(), "eof": true])
                    return
                }
                let handle = try FileHandle(forReadingFrom: url)
                defer { try? handle.close() }
                let totalSize = try handle.seekToEnd()
                guard UInt64(offset) < totalSize else {
                    call.resolve(["exists": true, "totalSize": totalSize, "dataBase64": "", "eof": true])
                    return
                }
                let count = min(UInt64(length), totalSize - UInt64(offset), 16 * 1024 * 1024)
                try handle.seek(toOffset: UInt64(offset))
                let data = try handle.read(upToCount: Int(count)) ?? Data()
                call.resolve([
                    "exists": true,
                    "totalSize": totalSize,
                    "dataBase64": data.base64EncodedString(),
                    "eof": UInt64(offset) + UInt64(data.count) >= totalSize,
                ])
            } catch {
                call.reject(error.localizedDescription)
            }
        }
    }

    private static func removeShareDirectory(_ directory: URL) {
        do {
            try FileManager.default.removeItem(at: directory)
        } catch CocoaError.fileNoSuchFile {
            // A completed share or the system cache sweep already removed it.
        } catch {
            NSLog("LocalStorage: could not remove share directory: %@", error.localizedDescription)
        }
    }

    private static func prepareShareCache() throws -> URL {
        let fm = FileManager.default
        let legacy = try rootDirectory().appendingPathComponent(".share-staging", isDirectory: true)
        if fm.fileExists(atPath: legacy.path) {
            removeShareDirectory(legacy)
        }
        let cache = try fm.url(for: .cachesDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
            .appendingPathComponent("velotrace-share", isDirectory: true)
        try fm.createDirectory(at: cache, withIntermediateDirectories: true)
        guard try cache.resourceValues(forKeys: [.isSymbolicLinkKey]).isSymbolicLink != true else {
            throw NSError(domain: "LocalStorage", code: 3, userInfo: [NSLocalizedDescriptionKey: "Invalid share directory"])
        }
        let cutoff = Date().addingTimeInterval(-shareStageTTL)
        for item in try fm.contentsOfDirectory(at: cache, includingPropertiesForKeys: [.contentModificationDateKey]) {
            if let modified = try? item.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate,
               modified < cutoff {
                removeShareDirectory(item)
            }
        }
        return cache
    }

    private static func stageShareFile(_ target: URL, filename: String?, shareDir: URL) throws -> URL {
        let forbidden = CharacterSet.controlCharacters.union(CharacterSet(charactersIn: "/\\"))
        let clean = String((filename ?? "").components(separatedBy: forbidden).joined()
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .drop(while: { $0 == "." || $0.isWhitespace }))
        let safeFilename = clean.isEmpty ? target.lastPathComponent : clean

        let fm = FileManager.default
        let staged = shareDir.appendingPathComponent(safeFilename)
        do {
            try fm.linkItem(at: target, to: staged)
        } catch {
            try Data().write(to: staged, options: .withoutOverwriting)
            try withWriteHandle(at: staged) { output in
                try copyContents(of: target, to: output)
            }
        }
        return staged
    }

    @objc public func shareFile(_ call: CAPPluginCall) {
        let paths = (call.getArray("paths") as? [String]) ?? [call.getString("path")].compactMap { $0 }
        guard !paths.isEmpty else {
            call.reject("Missing share paths")
            return
        }
        let filename = call.getString("filename")
        queue.async {
            do {
                let shareDir = try Self.prepareShareCache().appendingPathComponent(UUID().uuidString, isDirectory: true)
                try FileManager.default.createDirectory(at: shareDir, withIntermediateDirectories: false)
                do {
                    let urls = try paths.map { path -> URL in
                        let target = try Self.resolveSandboxFile(path)
                        guard try Self.isRegularFile(target) else {
                            throw NSError(domain: "LocalStorage", code: 3, userInfo: [
                                NSLocalizedDescriptionKey: "File to share does not exist or is not a regular file",
                            ])
                        }
                        return try Self.stageShareFile(target, filename: filename, shareDir: shareDir)
                    }
                    DispatchQueue.main.async {
                        self.presentShareSheet(urls, shareDir: shareDir, call: call)
                    }
                } catch {
                    Self.removeShareDirectory(shareDir)
                    throw error
                }
            } catch {
                call.reject(error.localizedDescription)
            }
        }
    }

    @MainActor private func presentShareSheet(_ urls: [URL], shareDir: URL, call: CAPPluginCall) {
        func presentationFailed() {
            Self.removeShareDirectory(shareDir)
            call.reject("Share presenter unavailable")
        }
        guard var presenter = bridge?.viewController else {
            presentationFailed()
            return
        }
        while let next = presenter.presentedViewController, !next.isBeingDismissed {
            presenter = next
        }
        guard !presenter.isBeingDismissed, !presenter.isBeingPresented,
              presenter.presentedViewController == nil, presenter.viewIfLoaded?.window != nil else {
            presentationFailed()
            return
        }
        let sheet = UIActivityViewController(activityItems: urls, applicationActivities: nil)
        if let popover = sheet.popoverPresentationController {
            popover.sourceView = presenter.view
            popover.sourceRect = CGRect(x: presenter.view.bounds.midX, y: presenter.view.bounds.midY, width: 1, height: 1)
            popover.permittedArrowDirections = []
        }
        var didComplete = false
        sheet.completionWithItemsHandler = { _, completed, _, activityError in
            guard !didComplete else { return }
            didComplete = true
            Self.removeShareDirectory(shareDir)
            if let activityError {
                call.reject(activityError.localizedDescription, nil, activityError)
            } else {
                call.resolve(["shared": completed])
            }
        }
        presenter.present(sheet, animated: true)
        if sheet.presentingViewController == nil && !didComplete {
            sheet.completionWithItemsHandler = nil
            presentationFailed()
        }
    }

    @objc public func readFile(_ call: CAPPluginCall) {
        guard let relPath = call.getString("path") else {
            call.reject("Missing path")
            return
        }
        queue.async {
            do {
                let url = try Self.resolveSandboxFile(relPath)
                guard FileManager.default.fileExists(atPath: url.path) else {
                    call.resolve(["exists": false, "dataBase64": NSNull()])
                    return
                }
                let data = try Data(contentsOf: url)
                call.resolve(["exists": true, "dataBase64": data.base64EncodedString()])
            } catch {
                call.reject(error.localizedDescription)
            }
        }
    }

    @objc public func deleteFile(_ call: CAPPluginCall) {
        guard let relPath = call.getString("path") else {
            call.reject("Missing path")
            return
        }
        queue.async {
            do {
                let url = try Self.resolveSandboxFile(relPath)
                if FileManager.default.fileExists(atPath: url.path) {
                    try FileManager.default.removeItem(at: url)
                    call.resolve(["deleted": true])
                } else {
                    call.resolve(["deleted": false])
                }
            } catch {
                call.reject(error.localizedDescription)
            }
        }
    }

    @objc public func existsFile(_ call: CAPPluginCall) {
        guard let relPath = call.getString("path") else {
            call.reject("Missing path")
            return
        }
        queue.async {
            do {
                let url = try Self.resolveSandboxFile(relPath)
                call.resolve(["exists": FileManager.default.fileExists(atPath: url.path)])
            } catch {
                call.reject(error.localizedDescription)
            }
        }
    }

    @objc public func setSecret(_ call: CAPPluginCall) {
        guard let key = call.getString("key"), let value = call.getString("value"), !key.isEmpty else {
            call.reject("Missing key or value")
            return
        }
        queue.async {
            let encoded = Data(value.utf8)
            let query: [String: Any] = [
                kSecClass as String: kSecClassGenericPassword,
                kSecAttrService as String: Self.keychainService,
                kSecAttrAccount as String: key,
            ]
            SecItemDelete(query as CFDictionary)
            var addQuery = query
            addQuery[kSecValueData as String] = encoded
            addQuery[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
            let status = SecItemAdd(addQuery as CFDictionary, nil)
            if status == errSecSuccess {
                call.resolve()
            } else {
                call.reject("Keychain write failed with status \(status)")
            }
        }
    }

    @objc public func getSecret(_ call: CAPPluginCall) {
        guard let key = call.getString("key"), !key.isEmpty else {
            call.reject("Missing key")
            return
        }
        queue.async {
            let query: [String: Any] = [
                kSecClass as String: kSecClassGenericPassword,
                kSecAttrService as String: Self.keychainService,
                kSecAttrAccount as String: key,
                kSecReturnData as String: true,
                kSecMatchLimit as String: kSecMatchLimitOne,
            ]
            var result: AnyObject?
            let status = SecItemCopyMatching(query as CFDictionary, &result)
            if status == errSecItemNotFound {
                call.resolve(["value": NSNull()])
            } else if status == errSecSuccess, let data = result as? Data, let value = String(data: data, encoding: .utf8) {
                call.resolve(["value": value])
            } else {
                call.reject("Keychain read failed with status \(status)")
            }
        }
    }

    @objc public func deleteSecret(_ call: CAPPluginCall) {
        guard let key = call.getString("key"), !key.isEmpty else {
            call.reject("Missing key")
            return
        }
        queue.async {
            let query: [String: Any] = [
                kSecClass as String: kSecClassGenericPassword,
                kSecAttrService as String: Self.keychainService,
                kSecAttrAccount as String: key,
            ]
            SecItemDelete(query as CFDictionary)
            call.resolve()
        }
    }
}
