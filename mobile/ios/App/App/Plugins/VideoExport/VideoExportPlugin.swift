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
        let soundtrackURL: URL?
        var finishCall: CAPPluginCall?

        func removeSoundtrack() {
            if let soundtrackURL { try? FileManager.default.removeItem(at: soundtrackURL) }
        }

        func cancel() {
            encoder.cancel()
            removeSoundtrack()
            finishCall?.reject("Video export cancelled")
        }
    }

    private static let stagingDirectoryName = ".video-export-staging"
    private let queue = DispatchQueue(label: "io.velotrace.videoexport.serial", qos: .userInitiated)
    private var sessions: [String: Session] = [:]
    private var reservedFiles: Set<URL> = []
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
            self.queue.async { self.cancelAllSessions() }
        }
    }

    deinit {
        loadingObservation?.invalidate()
        cancelAllSessions()
    }

    private func cancelAllSessions() {
        for session in sessions.values { session.cancel() }
        sessions.removeAll()
        reservedFiles.removeAll()
    }

    private func activeSession(for call: CAPPluginCall) -> (String, Session)? {
        guard let id = call.getString("sessionId"), let session = sessions[id], session.finishCall == nil else {
            call.reject("Unknown video session")
            return nil
        }
        return (id, session)
    }

    private func removeSession(_ id: String) -> Session? {
        guard let session = sessions.removeValue(forKey: id) else { return nil }
        reservedFiles.remove(session.encoder.outputURL)
        if let soundtrackURL = session.soundtrackURL { reservedFiles.remove(soundtrackURL) }
        return session
    }

    private func prepareStagingDirectory() throws -> URL {
        let directory = try LocalStoragePlugin.resolveSandboxFile(Self.stagingDirectoryName)
        let files = FileManager.default
        try files.createDirectory(at: directory, withIntermediateDirectories: true)
        // A killed writer can leave both its MP4 and companion files behind.
        if sessions.isEmpty && reservedFiles.isEmpty {
            for entry in try files.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil) {
                try files.removeItem(at: entry)
            }
        }
        return directory
    }

    private static func resolveExportFile(_ path: String, root: URL) throws -> URL {
        let url = try LocalStoragePlugin.resolveSandboxFile(path)
        guard url.pathComponents.dropFirst(root.pathComponents.count).first?.lowercased() != stagingDirectoryName else {
            throw FilmEncoderError.unsupported("Video staging directory is reserved")
        }
        return url
    }

    @objc public func beginSession(_ call: CAPPluginCall) {
        queue.async {
            do {
                let staging = try self.prepareStagingDirectory()
                guard let path = call.getString("outputPath"),
                      let width = call.getInt("width"), let height = call.getInt("height"),
                      let fps = call.getInt("fps"), let bitrate = call.getInt("videoBitrate") else {
                    throw FilmEncoderError.unsupported("Missing output path or video settings")
                }
                let root = try LocalStoragePlugin.rootDirectory()
                let outputURL = try Self.resolveExportFile(path, root: root)
                let relativePath = outputURL.pathComponents.dropFirst(root.pathComponents.count).joined(separator: "/")
                guard !self.reservedFiles.contains(outputURL) else {
                    throw FilmEncoderError.unsupported("Output path is in use")
                }
                var soundtrackURL: URL?
                if let audioPath = call.getString("soundtrackPath"), !audioPath.isEmpty {
                    let url = try Self.resolveExportFile(audioPath, root: root)
                    guard url != outputURL, !self.reservedFiles.contains(url),
                          try url.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile == true else {
                        throw FilmEncoderError.unsupported("Invalid or busy soundtrack path")
                    }
                    soundtrackURL = url
                }
                let encoder = try FilmEncoder(outputURL: outputURL, stagingDirectory: staging, width: width,
                                              height: height, fps: fps, bitrate: bitrate, soundtrackURL: soundtrackURL)
                let id = UUID().uuidString
                self.sessions[id] = Session(encoder: encoder, outputRelPath: relativePath, soundtrackURL: soundtrackURL)
                self.reservedFiles.insert(outputURL)
                if let soundtrackURL { self.reservedFiles.insert(soundtrackURL) }
                call.resolve(["sessionId": id])
            } catch {
                call.reject(error.localizedDescription)
            }
        }
    }

    @objc public func appendFrame(_ call: CAPPluginCall) {
        queue.async {
            guard let (id, session) = self.activeSession(for: call) else { return }
            do {
                let expectedBytes = session.encoder.width * session.encoder.height * 4
                guard let index = call.getInt("index"), let encoded = call.getString("rgbaBase64"),
                      encoded.utf8.count == (expectedBytes + 2) / 3 * 4,
                      !encoded.hasSuffix("==="), let data = Data(base64Encoded: encoded) else {
                    throw FilmEncoderError.invalidFrame("Invalid frame index or base64 data")
                }
                try data.withUnsafeBytes { try session.encoder.appendFrame(index: index, rgba: $0) }
                call.resolve()
            } catch {
                self.removeSession(id)?.cancel()
                call.reject(error.localizedDescription)
            }
        }
    }

    @objc public func finishSession(_ call: CAPPluginCall) {
        queue.async { [self] in
            guard let (id, session) = activeSession(for: call) else { return }
            // Keep the session reserved and cancellable until the completion runs on this queue.
            do {
                try session.encoder.finishWriting(on: queue) { [weak self] in
                    self?.publish(id)
                }
                sessions[id]?.finishCall = call
            } catch {
                removeSession(id)?.cancel()
                call.reject(error.localizedDescription)
            }
        }
    }

    private func publish(_ id: String) {
        guard let session = removeSession(id), let call = session.finishCall else { return }
        session.removeSoundtrack()
        do {
            let size = try session.encoder.publish()
            call.resolve(["path": session.outputRelPath, "size": size])
        } catch {
            session.encoder.cancel()
            call.reject(error.localizedDescription)
        }
    }

    @objc public func cancelSession(_ call: CAPPluginCall) {
        queue.async {
            if let id = call.getString("sessionId") { self.removeSession(id)?.cancel() }
            call.resolve()
        }
    }
}
