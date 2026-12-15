import Capacitor
import Foundation
import WebKit

/// Owns the encoder and the temporary soundtrack for each export.
@objc(VideoExportPlugin)
public final class VideoExportPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "VideoExportPlugin"
    public let jsName = "VideoExport"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "beginSession", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "appendFrame", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "finishSession", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "cancelSession", returnType: CAPPluginReturnPromise),
    ]

    private struct Session {
        let encoder: FilmEncoder
        let outputRelPath: String
        var finishCall: CAPPluginCall?

        func cancel() {
            encoder.cancel()
            finishCall?.reject(FilmEncoderError.cancelled.localizedDescription)
        }
    }

    static let stagingDirectoryName = ".video-export-staging"
    private let queue = DispatchQueue(label: "io.velotrace.videoexport.serial", qos: .userInitiated)
    private var sessions: [String: Session] = [:]
    // Only cancellation needs access while the session queue is waiting for a writer input.
    private let encoderLock = NSLock()
    private var activeEncoders: [String: FilmEncoder] = [:]
    private var loadingObservation: NSKeyValueObservation?

    override public func load() {
        queue.async {
            do {
                _ = try self.prepareStagingDirectory()
            } catch {
                NSLog("VideoExport: could not prepare staging directory: %@", error.localizedDescription)
            }
        }
        loadingObservation = bridge?.webView?.observe(\.isLoading, options: [.new]) { [weak self] _, change in
            guard let self, change.newValue == true else { return }
            self.requestCancelAll()
            self.queue.async {
                for id in self.sessions.keys { self.removeSession(id)?.cancel() }
            }
        }
    }

    deinit {
        loadingObservation?.invalidate()
        requestCancelAll()
        let remaining = sessions.values
        queue.async {
            for session in remaining { session.cancel() }
        }
    }

    private func requestCancelAll() {
        encoderLock.withLock {
            for encoder in activeEncoders.values { encoder.requestCancel() }
        }
    }

    private func isReserved(_ url: URL) -> Bool {
        sessions.values.contains { $0.encoder.outputURL == url }
    }

    private func withSession(for call: CAPPluginCall, _ operation: @escaping (String, FilmEncoder) throws -> Void) {
        // Keep the encoder alive during a wait, but let plugin teardown interrupt it.
        queue.async { [weak self] in
            guard let id = call.getString("sessionId"), let session = self?.sessions[id], session.finishCall == nil else {
                call.reject("Unknown video session")
                return
            }
            do {
                try operation(id, session.encoder)
            } catch {
                self?.removeSession(id)?.cancel()
                call.reject(error.localizedDescription)
            }
        }
    }

    @discardableResult
    private func removeSession(_ id: String) -> Session? {
        encoderLock.withLock { activeEncoders[id] = nil }
        return sessions.removeValue(forKey: id)
    }

    private func prepareStagingDirectory() throws -> URL {
        let directory = try LocalStoragePlugin.rootDirectory().appendingPathComponent(Self.stagingDirectoryName)
        let files = FileManager.default
        try files.createDirectory(at: directory, withIntermediateDirectories: true)
        guard try directory.resourceValues(forKeys: [.isSymbolicLinkKey]).isSymbolicLink == false else {
            throw FilmEncoderError.unsupported("Invalid video staging directory")
        }
        // A killed writer can leave both its MP4 and companion files behind.
        if sessions.isEmpty {
            for entry in try files.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil) {
                try files.removeItem(at: entry)
            }
        }
        return directory
    }

    @objc public func beginSession(_ call: CAPPluginCall) {
        queue.async { [weak self] in
            do {
                guard let self else { throw FilmEncoderError.cancelled }
                guard let path = call.getString("outputPath"),
                      let width = call.getInt("width"), let height = call.getInt("height"),
                      let fps = call.getInt("fps"), let bitrate = call.getInt("videoBitrate") else {
                    throw FilmEncoderError.unsupported("Missing output path or video settings")
                }
                let root = try LocalStoragePlugin.rootDirectory()
                let outputURL = try LocalStoragePlugin.resolveSandboxFile(path)
                let relativePath = outputURL.pathComponents.dropFirst(root.pathComponents.count).joined(separator: "/")
                guard !self.isReserved(outputURL) else {
                    throw FilmEncoderError.unsupported("Output path is in use")
                }
                if FileManager.default.fileExists(atPath: outputURL.path),
                   try outputURL.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile != true {
                    throw FilmEncoderError.unsupported("Output must be a regular file")
                }
                var soundtrackURL: URL?
                if let audioPath = call.getString("soundtrackPath"), !audioPath.isEmpty {
                    let url = try LocalStoragePlugin.resolveSandboxFile(audioPath)
                    guard url != outputURL, !self.isReserved(url),
                          try url.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile == true else {
                        throw FilmEncoderError.unsupported("Invalid or busy soundtrack path")
                    }
                    soundtrackURL = url
                }
                let staging = try self.prepareStagingDirectory()
                let encoder = try FilmEncoder(outputURL: outputURL, stagingDirectory: staging, width: width,
                                              height: height, fps: fps, bitrate: bitrate, soundtrackURL: soundtrackURL)
                let id = UUID().uuidString
                self.sessions[id] = Session(encoder: encoder, outputRelPath: relativePath)
                self.encoderLock.withLock { self.activeEncoders[id] = encoder }
                call.resolve(["sessionId": id])
            } catch {
                call.reject(error.localizedDescription)
            }
        }
    }

    @objc public func appendFrame(_ call: CAPPluginCall) {
        withSession(for: call) { _, encoder in
            let expectedBytes = encoder.width * encoder.height * 4
            guard let index = call.getInt("index"), let encoded = call.getString("rgbaBase64"),
                  encoded.utf8.count == (expectedBytes + 2) / 3 * 4,
                  !encoded.hasSuffix("==="), let data = Data(base64Encoded: encoded) else {
                throw FilmEncoderError.invalidFrame("Invalid frame index or base64 data")
            }
            try data.withUnsafeBytes { try encoder.appendFrame(index: index, rgba: $0) }
            call.resolve()
        }
    }

    @objc public func finishSession(_ call: CAPPluginCall) {
        withSession(for: call) { [weak self, queue] id, encoder in
            // Keep the session reserved and cancellable until the completion runs on this queue.
            try encoder.finishWriting(on: queue) { [weak self] in
                self?.publish(id)
            }
            guard let self else { throw FilmEncoderError.cancelled }
            self.sessions[id]?.finishCall = call
        }
    }

    private func publish(_ id: String) {
        guard let session = sessions[id], let call = session.finishCall else { return }
        defer { removeSession(id) }
        do {
            let size = try session.encoder.publish()
            call.resolve(["path": session.outputRelPath, "size": size])
        } catch {
            session.encoder.cancel()
            call.reject(error.localizedDescription)
        }
    }

    @objc public func cancelSession(_ call: CAPPluginCall) {
        guard let id = call.getString("sessionId") else {
            call.resolve()
            return
        }
        encoderLock.withLock { activeEncoders[id]?.requestCancel() }
        queue.async {
            self.removeSession(id)?.cancel()
            call.resolve()
        }
    }
}
