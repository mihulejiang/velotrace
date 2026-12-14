import Capacitor
import Foundation

extension Notification.Name {
    static let velotraceIncomingFilesAvailable = Notification.Name("velotraceIncomingFilesAvailable")
}

/// Stages OS-delivered `.fit`/`.gpx`/`.tcx`/`.gz`/`.zip` files inside `Library/Application Support/velotrace/incoming/`
/// using coordinated streaming copy so both cold-start launches and warm resumes handle large Strava ZIP exports
/// safely without Base64 memory spikes, expired security-scoped URLs, or leftover `Documents/Inbox/` copies.
final class IncomingFileStore {
    static let shared = IncomingFileStore()

    private static let maxFileBytes: Int64 = 500 * 1024 * 1024
    private static let inlineBase64MaxBytes: Int64 = 4 * 1024 * 1024
    private static let streamChunkBytes = 64 * 1024
    private static let allowedExtensions: Set<String> = ["fit", "gpx", "tcx", "gz", "zip"]
    private let queue = DispatchQueue(label: "io.velotrace.incomingfile.serial")
    private var cleanedStaleParts = false
    /// Files refused since the last `getPending`, reported once so the user learns why nothing was imported.
    private var rejected: [[String: Any]] = []

    private init() {}

    private func incomingDirectory() throws -> URL {
        guard let appSupport = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first else {
            throw NSError(domain: "IncomingFile", code: 1, userInfo: [NSLocalizedDescriptionKey: "Application Support directory unavailable"])
        }
        let dir = appSupport.appendingPathComponent("velotrace/incoming", isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        if !cleanedStaleParts {
            cleanedStaleParts = true
            if let urls = try? FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: nil) {
                for url in urls where url.lastPathComponent.hasSuffix(".part") {
                    try? FileManager.default.removeItem(at: url)
                }
            }
        }
        return dir
    }

    private func removeInboxCopyIfNeeded(_ sourceURL: URL) {
        guard let docs = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first else {
            return
        }
        let inboxPath = docs.appendingPathComponent("Inbox", isDirectory: true).standardizedFileURL.path
        let inboxPrefix = inboxPath.hasSuffix("/") ? inboxPath : inboxPath + "/"
        let sourcePath = sourceURL.standardizedFileURL.path
        if sourcePath.hasPrefix(inboxPrefix) {
            try? FileManager.default.removeItem(at: sourceURL)
        }
    }

    private func detectFormatExtension(header: Data, originalExt: String) -> String? {
        if header.count >= 4,
           header[0] == 0x50,
           header[1] == 0x4B,
           ((header[2] == 0x03 && header[3] == 0x04) ||
            (header[2] == 0x05 && header[3] == 0x06) ||
            (header[2] == 0x07 && header[3] == 0x08)) {
            return "zip"
        }
        if header.count >= 14 {
            let hdrSize = Int(header[0])
            if hdrSize >= 12 &&
                header[8] == 0x2E && header[9] == 0x46 && header[10] == 0x49 && header[11] == 0x54 {
                return "fit"
            }
        }
        if header.count >= 2 && header[0] == 0x1F && header[1] == 0x8B {
            return "gz"
        }
        let prefix = header.prefix(512)
        if let text = String(data: prefix, encoding: .utf8) {
            let trimmed = text.trimmingCharacters(in: CharacterSet.whitespacesAndNewlines.union(CharacterSet(charactersIn: "\u{FEFF}")))
            if trimmed.hasPrefix("<") {
                if trimmed.range(of: "<TrainingCenterDatabase", options: .caseInsensitive) != nil || originalExt == "tcx" {
                    return "tcx"
                }
                if trimmed.range(of: "<gpx", options: .caseInsensitive) != nil || originalExt == "gpx" {
                    return "gpx"
                }
            }
        }
        return nil
    }

    private func sanitizeFilename(_ raw: String, fallbackExt: String) -> String {
        let base = URL(fileURLWithPath: raw).lastPathComponent
        var cleaned = base.replacingOccurrences(of: "[^A-Za-z0-9._-]", with: "_", options: .regularExpression)
        while cleaned.hasPrefix(".") {
            cleaned.removeFirst()
        }
        if cleaned.isEmpty {
            return "activity.\(fallbackExt)"
        }
        let ext = URL(fileURLWithPath: cleaned).pathExtension.lowercased()
        if Self.allowedExtensions.contains(ext) && cleaned.count > ext.count + 1 {
            return cleaned
        }
        return "\(cleaned).\(fallbackExt)"
    }

    private func mimeType(for ext: String) -> String {
        switch ext {
        case "fit": return "application/vnd.ant.fit"
        case "gpx": return "application/gpx+xml"
        case "tcx": return "application/vnd.garmin.tcx+xml"
        case "gz": return "application/gzip"
        case "zip": return "application/zip"
        default: return "application/octet-stream"
        }
    }

    /// Validates magic bytes and stream-copies an incoming `file://` URL into the app's incoming staging folder.
    func enqueue(url: URL) {
        guard url.isFileURL else { return }
        queue.async {
            let scoped = url.startAccessingSecurityScopedResource()
            defer {
                if scoped { url.stopAccessingSecurityScopedResource() }
            }
            var coordinationError: NSError?
            let coordinator = NSFileCoordinator(filePresenter: nil)
            coordinator.coordinate(readingItemAt: url, options: [], error: &coordinationError) { coordinatedURL in
                var tempDest: URL?
                do {
                    let values = try coordinatedURL.resourceValues(forKeys: [.fileSizeKey])
                    if let fileSize = values.fileSize, fileSize == 0 || Int64(fileSize) > Self.maxFileBytes {
                        if fileSize > 0 {
                            self.rejectOnQueue(url, reason: "tooLarge")
                        }
                        return
                    }

                    let reader = try FileHandle(forReadingFrom: coordinatedURL)
                    defer { try? reader.close() }

                    guard let headerData = try reader.read(upToCount: 512), !headerData.isEmpty else {
                        return
                    }

                    let rawExt = coordinatedURL.pathExtension.lowercased()
                    guard let detectedExt = self.detectFormatExtension(header: headerData, originalExt: rawExt) else {
                        self.rejectOnQueue(url, reason: "unsupported")
                        return
                    }

                    let safeName = self.sanitizeFilename(coordinatedURL.lastPathComponent, fallbackExt: detectedExt)
                    let id = UUID().uuidString.lowercased()
                    let dir = try self.incomingDirectory()
                    let dest = dir.appendingPathComponent("\(id)__\(safeName)")
                    let part = dir.appendingPathComponent("\(id)__\(safeName).part")
                    tempDest = part

                    FileManager.default.createFile(atPath: part.path, contents: nil)
                    let writer = try FileHandle(forWritingTo: part)
                    var totalBytes: Int64 = 0
                    do {
                        try writer.write(contentsOf: headerData)
                        totalBytes += Int64(headerData.count)
                        while true {
                            guard let chunk = try reader.read(upToCount: Self.streamChunkBytes), !chunk.isEmpty else {
                                break
                            }
                            totalBytes += Int64(chunk.count)
                            if totalBytes > Self.maxFileBytes {
                                try? writer.close()
                                try? FileManager.default.removeItem(at: part)
                                self.rejectOnQueue(url, reason: "tooLarge")
                                return
                            }
                            try writer.write(contentsOf: chunk)
                        }
                        try writer.close()
                    } catch {
                        try? writer.close()
                        throw error
                    }

                    try FileManager.default.moveItem(at: part, to: dest)
                    tempDest = nil
                    self.removeInboxCopyIfNeeded(url)
                    let count = max(1, self.pendingCountOnQueue())
                    // Post asynchronously on the main queue outside `self.queue`: `NotificationCenter.post`
                    // synchronously waits for `OperationQueue.main` observers, which would deadlock if
                    // invoked while holding `self.queue`.
                    DispatchQueue.main.async {
                        NotificationCenter.default.post(
                            name: .velotraceIncomingFilesAvailable,
                            object: nil,
                            userInfo: ["count": count]
                        )
                    }
                } catch {
                    if let part = tempDest {
                        try? FileManager.default.removeItem(at: part)
                    }
                    // Unreadable external file URLs are ignored without crashing launch.
                }
            }
        }
    }

    /// Records a refused file, drops its `Documents/Inbox` copy and wakes the JS drain, which reads the refusal.
    private func rejectOnQueue(_ url: URL, reason: String) {
        rejected.append(["name": url.lastPathComponent, "reason": reason])
        removeInboxCopyIfNeeded(url)
        DispatchQueue.main.async {
            NotificationCenter.default.post(name: .velotraceIncomingFilesAvailable, object: nil, userInfo: ["count": 1])
        }
    }

    /// The refusals since the last call, each returned once.
    func takeRejected() -> [[String: Any]] {
        queue.sync {
            let taken = rejected
            rejected = []
            return taken
        }
    }

    private func pendingCountOnQueue() -> Int {
        guard let dir = try? incomingDirectory(),
              let urls = try? FileManager.default.contentsOfDirectory(
                  at: dir,
                  includingPropertiesForKeys: nil,
                  options: [.skipsHiddenFiles]
              ) else {
            return 0
        }
        return urls.filter {
            let name = $0.lastPathComponent
            return name.contains("__") && !name.hasSuffix(".part")
        }.count
    }

    func pendingCount() -> Int {
        queue.sync {
            pendingCountOnQueue()
        }
    }

    func listPending() throws -> [[String: Any]] {
        try queue.sync {
            let dir = try incomingDirectory()
            let urls = try FileManager.default.contentsOfDirectory(
                at: dir,
                includingPropertiesForKeys: [.creationDateKey, .fileSizeKey],
                options: [.skipsHiddenFiles]
            ).sorted { lhs, rhs in
                let ld = (try? lhs.resourceValues(forKeys: [.creationDateKey]).creationDate) ?? .distantPast
                let rd = (try? rhs.resourceValues(forKeys: [.creationDateKey]).creationDate) ?? .distantPast
                return ld < rd
            }

            var out: [[String: Any]] = []
            for fileURL in urls {
                let filename = fileURL.lastPathComponent
                if filename.hasSuffix(".part") { continue }
                guard let sep = filename.range(of: "__") else { continue }
                let id = String(filename[..<sep.lowerBound])
                let originalName = String(filename[sep.upperBound...])
                let fileSize = Int64((try? fileURL.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0)
                if fileSize <= 0 { continue }

                let ext = URL(fileURLWithPath: originalName).pathExtension.lowercased()
                var entry: [String: Any] = [
                    "id": id,
                    "name": originalName,
                    "mimeType": mimeType(for: ext),
                    "size": fileSize,
                    "nativePath": fileURL.path,
                ]
                // Keep inline base64 only for small single-activity files; large archives read natively via Capacitor.convertFileSrc.
                if ext != "zip" && fileSize <= Self.inlineBase64MaxBytes,
                   let data = try? Data(contentsOf: fileURL), !data.isEmpty {
                    entry["dataBase64"] = data.base64EncodedString()
                }
                out.append(entry)
            }
            return out
        }
    }

    func deletePending(id: String) throws -> Bool {
        try queue.sync {
            guard !id.isEmpty && !id.contains("/") && !id.contains("..") else { return false }
            let dir = try incomingDirectory()
            let urls = try FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: nil)
            var deleted = false
            for fileURL in urls where fileURL.lastPathComponent.hasPrefix("\(id)__") {
                try FileManager.default.removeItem(at: fileURL)
                deleted = true
            }
            return deleted
        }
    }
}

/// Capacitor plugin exposing OS-delivered activity files and `.zip` exports to the local mobile JS engine.
@objc(IncomingFilePlugin)
public final class IncomingFilePlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "IncomingFilePlugin"
    public let jsName = "IncomingFile"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "getPending", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "deletePending", returnType: CAPPluginReturnPromise),
    ]

    private var observer: NSObjectProtocol?

    override public func load() {
        observer = NotificationCenter.default.addObserver(
            forName: .velotraceIncomingFilesAvailable,
            object: nil,
            queue: .main
        ) { [weak self] notification in
            let count = max(1, (notification.userInfo?["count"] as? Int) ?? 1)
            self?.notifyListeners("incomingFilesAvailable", data: ["count": count], retainUntilConsumed: true)
        }
    }

    deinit {
        if let observer {
            NotificationCenter.default.removeObserver(observer)
        }
    }

    @objc public func getPending(_ call: CAPPluginCall) {
        DispatchQueue.global(qos: .userInitiated).async {
            do {
                let files = try IncomingFileStore.shared.listPending()
                call.resolve(["files": files, "rejected": IncomingFileStore.shared.takeRejected()])
            } catch {
                call.reject(error.localizedDescription)
            }
        }
    }

    @objc public func deletePending(_ call: CAPPluginCall) {
        guard let id = call.getString("id") else {
            call.reject("Missing id")
            return
        }
        DispatchQueue.global(qos: .userInitiated).async {
            do {
                let deleted = try IncomingFileStore.shared.deletePending(id: id)
                call.resolve(["deleted": deleted])
            } catch {
                call.reject(error.localizedDescription)
            }
        }
    }
}
