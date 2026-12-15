import Capacitor
import Foundation

extension Notification.Name {
    static let velotraceIncomingFilesAvailable = Notification.Name("velotraceIncomingFilesAvailable")
}

/// Stages OS-delivered `.fit`/`.gpx`/`.tcx`/`.gz`/`.zip` files inside `Library/Application Support/velotrace/incoming/`
/// using coordinated streaming copy so both cold-start launches and warm resumes handle large Strava ZIP exports
/// safely without Base64 memory spikes, expired security-scoped URLs, or leftover system inbox copies.
final class IncomingFileStore {
    static let shared = IncomingFileStore()

    private static let maxFileBytes: Int64 = 500 * 1024 * 1024
    private static let inlineBase64MaxBytes: Int64 = 4 * 1024 * 1024
    private static let streamChunkBytes = 64 * 1024
    private static let maxPendingNotices = 32
    private static let allowedExtensions: Set<String> = ["fit", "gpx", "tcx", "gz", "zip"]
    private let queue = DispatchQueue(label: "io.velotrace.incomingfile.serial")
    private var cleanedStaleParts = false
    /// Files refused since the last `getPending`, reported once so the user learns why nothing was imported.
    private var rejected: [[String: Any]] = []
    /// Entries without a readable payload go through the JS per-file error handler.
    private var failedStaging: [[String: Any]] = []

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

    private func isSystemInboxFile(_ url: URL) -> Bool {
        let fm = FileManager.default
        let source = url.resolvingSymlinksInPath().pathComponents
        if let docs = fm.urls(for: .documentDirectory, in: .userDomainMask).first {
            let inbox = docs.appendingPathComponent("Inbox", isDirectory: true).resolvingSymlinksInPath().pathComponents
            if source.count > inbox.count && source.starts(with: inbox) { return true }
        }
        let tmp = fm.temporaryDirectory.resolvingSymlinksInPath().pathComponents
        guard source.count > tmp.count + 1, source.starts(with: tmp) else { return false }
        let directory = source[tmp.count]
        return directory == "Inbox" || directory.hasSuffix("-Inbox")
    }

    private func removeInboxCopyIfNeeded(_ sourceURL: URL) {
        if isSystemInboxFile(sourceURL) {
            try? FileManager.default.removeItem(at: sourceURL)
        }
    }

    private func isPrivateFile(_ coordinatedURL: URL) -> Bool {
        let home = URL(fileURLWithPath: NSHomeDirectory(), isDirectory: true).resolvingSymlinksInPath()
        let source = coordinatedURL.resolvingSymlinksInPath().pathComponents
        return source.starts(with: home.pathComponents) && !isSystemInboxFile(coordinatedURL)
    }

    private enum Format {
        case detected(String), unsupported, needMore
    }

    private func detectFormatExtension(header: Data) -> String? {
        var xml = XMLRootScanner()
        if case let .detected(ext) = detectFormat(header: header, xml: &xml) { return ext }
        return nil
    }

    private func detectFormat(header: Data, xml: inout XMLRootScanner) -> Format {
        if header.count >= 4,
           header[0] == 0x50,
           header[1] == 0x4B,
           ((header[2] == 0x03 && header[3] == 0x04) ||
            (header[2] == 0x05 && header[3] == 0x06) ||
            (header[2] == 0x07 && header[3] == 0x08)) {
            return .detected("zip")
        }
        if header.count >= 14 {
            let hdrSize = Int(header[0])
            if hdrSize >= 12 &&
                header[8] == 0x2E && header[9] == 0x46 && header[10] == 0x49 && header[11] == 0x54 {
                return .detected("fit")
            }
        }
        if header.count >= 2 && header[0] == 0x1F && header[1] == 0x8B {
            return .detected("gz")
        }
        return xml.feed(header)
    }

    /// Scan only the prolog and root name. Never load a DTD or buffer comments, PIs or a namespace prefix.
    private struct XMLRootScanner {
        private enum State {
            case start, prolog, open, declaration, commentOpen, comment, commentDash, end
            case piStart, piTarget, pi, piEnd
            case doctype, doctypeSpace, doctypeName, dtd, quoted, name, selfClose
        }

        private static let doctype = Array("DOCTYPE".utf8)
        private var state = State.start
        private var scalar: UInt32 = 0
        private var remaining = 0
        private var minimum: UInt32 = 0
        private var doctypeIndex = 0
        private var subsetDepth = 0
        private var quote: Unicode.Scalar = " "
        private var prefixed = false
        private var name = ""

        private func nameStart(_ c: Unicode.Scalar) -> Bool {
            switch c.properties.generalCategory {
            case .uppercaseLetter, .lowercaseLetter, .titlecaseLetter, .modifierLetter, .otherLetter: return true
            default: return c == "_"
            }
        }

        private func nameChar(_ c: Unicode.Scalar) -> Bool {
            switch c.properties.generalCategory {
            case .nonspacingMark, .spacingMark, .enclosingMark, .decimalNumber, .letterNumber, .otherNumber: return true
            default: return nameStart(c) || c == "-" || c == "." || c == "·"
            }
        }

        private func root() -> Format {
            switch name.lowercased() {
            case "gpx": return .detected("gpx")
            case "trainingcenterdatabase": return .detected("tcx")
            default: return .unsupported
            }
        }

        mutating func feed(_ bytes: Data) -> Format {
            for byte in bytes {
                // Keep at most one incomplete UTF-8 scalar when a namespace straddles chunks.
                let c: Unicode.Scalar
                if remaining > 0 {
                    guard byte & 0xc0 == 0x80 else { return .unsupported }
                    scalar = (scalar << 6) | UInt32(byte & 0x3f)
                    remaining -= 1
                    if remaining > 0 { continue }
                    guard scalar >= minimum, let value = Unicode.Scalar(scalar) else { return .unsupported }
                    c = value
                } else if byte >= 0x80 {
                    guard byte >= 0xc2 && byte <= 0xf4 else { return .unsupported }
                    remaining = byte < 0xe0 ? 1 : byte < 0xf0 ? 2 : 3
                    minimum = remaining == 1 ? 0x80 : remaining == 2 ? 0x800 : 0x10000
                    scalar = UInt32(byte & (0x3f >> remaining))
                    continue
                } else {
                    c = Unicode.Scalar(byte)
                }
                let space = c == " " || c == "\t" || c == "\n" || c == "\r"
                if byte < 0x20 && !space { return .unsupported }
                switch state {
                case .start, .prolog:
                    if space || (state == .start && c == "\u{FEFF}") { state = .prolog }
                    else if c == "<" { state = .open }
                    else { return .unsupported }
                case .open:
                    if c == "?" { state = .piStart }
                    else if c == "!" { state = .declaration }
                    else if subsetDepth == 0 && nameStart(c) {
                        name.unicodeScalars.append(c)
                        state = .name
                    } else { return .unsupported }
                case .declaration:
                    if c == "-" { state = .commentOpen }
                    else if subsetDepth > 0 && nameStart(c) { state = .dtd }
                    else if c == "D" && doctypeIndex == 0 {
                        doctypeIndex = 1
                        state = .doctype
                    } else { return .unsupported }
                case .commentOpen:
                    guard c == "-" else { return .unsupported }
                    state = .comment
                case .comment:
                    if c == "-" { state = .commentDash }
                case .commentDash:
                    state = c == "-" ? .end : .comment
                case .end:
                    guard c == ">" else { return .unsupported }
                    state = subsetDepth > 0 ? .dtd : .prolog
                case .piStart:
                    guard nameStart(c) else { return .unsupported }
                    state = .piTarget
                case .piTarget:
                    if c == "?" { state = .end }
                    else if space { state = .pi }
                    else if c != ":" && !nameChar(c) { return .unsupported }
                case .pi:
                    if c == "?" { state = .piEnd }
                case .piEnd:
                    if c == ">" { state = subsetDepth > 0 ? .dtd : .prolog }
                    else if c != "?" { state = .pi }
                case .doctype:
                    guard byte == Self.doctype[doctypeIndex] else { return .unsupported }
                    doctypeIndex += 1
                    if doctypeIndex == Self.doctype.count { state = .doctypeSpace }
                case .doctypeSpace:
                    guard space else { return .unsupported }
                    state = .doctypeName
                case .doctypeName:
                    if space { continue }
                    guard nameStart(c) else { return .unsupported }
                    state = .dtd
                case .dtd:
                    if c == "\"" || c == "'" {
                        quote = c
                        state = .quoted
                    } else if c == "[" {
                        subsetDepth += 1
                    } else if c == "]" {
                        guard subsetDepth > 0 else { return .unsupported }
                        subsetDepth -= 1
                    } else if c == "<" {
                        guard subsetDepth > 0 else { return .unsupported }
                        state = .open
                    } else if c == ">" && subsetDepth == 0 {
                        state = .prolog
                    }
                case .quoted:
                    if c == quote { state = .dtd }
                case .name:
                    if space || c == ">" { return root() }
                    if c == "/" { state = .selfClose }
                    else if c == ":" && !prefixed {
                        prefixed = true
                        name.removeAll(keepingCapacity: true)
                    } else if name.isEmpty ? nameStart(c) : nameChar(c) {
                        // One extra character distinguishes an overlong name from an exact match.
                        if name.utf8.count <= "trainingcenterdatabase".utf8.count { name.unicodeScalars.append(c) }
                    } else { return .unsupported }
                case .selfClose:
                    return c == ">" ? root() : .unsupported
                }
            }
            return .needMore
        }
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
                self.removeInboxCopyIfNeeded(url)
                if scoped { url.stopAccessingSecurityScopedResource() }
                let count = max(1, self.pendingCountOnQueue())
                // A synchronous main-queue observer could deadlock while we hold the store queue.
                DispatchQueue.main.async {
                    NotificationCenter.default.post(
                        name: .velotraceIncomingFilesAvailable,
                        object: nil,
                        userInfo: ["count": count]
                    )
                }
            }
            var coordinationError: NSError?
            var didCoordinate = false
            let coordinator = NSFileCoordinator(filePresenter: nil)
            coordinator.coordinate(readingItemAt: url, options: [], error: &coordinationError) { coordinatedURL in
                didCoordinate = true
                var tempDest: URL?
                defer {
                    if let part = tempDest {
                        try? FileManager.default.removeItem(at: part)
                    }
                }
                do {
                    guard !self.isPrivateFile(coordinatedURL) else {
                        self.rejectOnQueue(url, reason: "unsupported")
                        return
                    }
                    let values = try coordinatedURL.resourceValues(forKeys: [.fileSizeKey])
                    if let fileSize = values.fileSize, fileSize == 0 || Int64(fileSize) > Self.maxFileBytes {
                        self.rejectOnQueue(url, reason: fileSize == 0 ? "unsupported" : "tooLarge")
                        return
                    }

                    let reader = try FileHandle(forReadingFrom: coordinatedURL)
                    defer { try? reader.close() }

                    var headerData = Data()
                    while headerData.count < 4096,
                          let bytes = try reader.read(upToCount: 4096 - headerData.count), !bytes.isEmpty {
                        headerData.append(bytes)
                    }
                    var xml = XMLRootScanner()
                    var format = self.detectFormat(header: headerData, xml: &xml)
                    if case .unsupported = format {
                        self.rejectOnQueue(url, reason: "unsupported")
                        return
                    }

                    let id = UUID().uuidString.lowercased()
                    let dir = try self.incomingDirectory()
                    let part = dir.appendingPathComponent("\(id).part")
                    tempDest = part

                    guard FileManager.default.createFile(atPath: part.path, contents: nil) else {
                        throw CocoaError(.fileWriteUnknown)
                    }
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
                                self.rejectOnQueue(url, reason: "tooLarge")
                                return
                            }
                            if case .needMore = format {
                                format = xml.feed(chunk)
                                if case .unsupported = format { break }
                            }
                            try writer.write(contentsOf: chunk)
                        }
                        try writer.close()
                    } catch {
                        try? writer.close()
                        throw error
                    }

                    guard case let .detected(ext) = format else {
                        self.rejectOnQueue(url, reason: "unsupported")
                        return
                    }
                    let safeName = self.sanitizeFilename(coordinatedURL.lastPathComponent, fallbackExt: ext)
                    let dest = dir.appendingPathComponent("\(id)__\(safeName)")
                    try FileManager.default.moveItem(at: part, to: dest)
                    tempDest = nil
                } catch {
                    self.recordFailedStagingOnQueue(url)
                }
            }
            if !didCoordinate {
                self.recordFailedStagingOnQueue(url)
            }
        }
    }

    private func rejectOnQueue(_ url: URL, reason: String) {
        if rejected.count == Self.maxPendingNotices {
            rejected.removeFirst()
        }
        rejected.append(["name": url.lastPathComponent, "reason": reason])
    }

    private func recordFailedStagingOnQueue(_ url: URL) {
        if failedStaging.count == Self.maxPendingNotices {
            failedStaging.removeFirst()
        }
        failedStaging.append([
            "id": "ioerror-" + UUID().uuidString.lowercased(),
            "name": url.lastPathComponent,
            "mimeType": "application/octet-stream",
            "size": 0,
        ])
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

    func getPending() throws -> (files: [[String: Any]], rejected: [[String: Any]]) {
        try queue.sync {
            let urls: [URL]
            do {
                urls = try FileManager.default.contentsOfDirectory(
                    at: incomingDirectory(),
                    includingPropertiesForKeys: [.creationDateKey, .fileSizeKey],
                    options: [.skipsHiddenFiles]
                )
            } catch {
                // If staging ran out of space creating the directory, still deliver its per-file errors.
                guard !failedStaging.isEmpty else { throw error }
                urls = []
            }
            var out: [[String: Any]] = []
            for fileURL in urls.sorted(by: { lhs, rhs in
                let ld = (try? lhs.resourceValues(forKeys: [.creationDateKey]).creationDate) ?? .distantPast
                let rd = (try? rhs.resourceValues(forKeys: [.creationDateKey]).creationDate) ?? .distantPast
                return ld < rd
            }) {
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
            out.append(contentsOf: failedStaging)
            failedStaging.removeAll()
            defer { rejected.removeAll() }
            return (out, rejected)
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
                let pending = try IncomingFileStore.shared.getPending()
                call.resolve(["files": pending.files, "rejected": pending.rejected])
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
