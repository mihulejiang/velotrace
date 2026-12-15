import Capacitor
import Foundation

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

        func removeSoundtrack() {
            if let soundtrackURL { try? FileManager.default.removeItem(at: soundtrackURL) }
        }

        func cancel() {
            encoder.cancel()
            removeSoundtrack()
        }
    }

    private let queue = DispatchQueue(label: "io.velotrace.videoexport.serial", qos: .userInitiated)
    private var sessions: [String: Session] = [:]
    // Keep paths reserved while finishWriting runs asynchronously, even after the session is claimed.
    private var reservedFiles: Set<URL> = []

    deinit {
        for session in sessions.values { session.cancel() }
    }

    private func releaseFiles(_ session: Session) {
        reservedFiles.remove(session.encoder.outputURL)
        if let soundtrackURL = session.soundtrackURL { reservedFiles.remove(soundtrackURL) }
    }

    @objc public func beginSession(_ call: CAPPluginCall) {
        queue.async {
            do {
                guard let path = call.getString("outputPath"),
                      let width = call.getInt("width"), let height = call.getInt("height"),
                      let fps = call.getInt("fps"), let bitrate = call.getInt("videoBitrate") else {
                    throw FilmEncoderError.unsupported("Missing output path or video settings")
                }
                let outputURL = try LocalStoragePlugin.resolveSandboxFile(path)
                let root = try LocalStoragePlugin.rootDirectory()
                let relativePath = outputURL.pathComponents.dropFirst(root.pathComponents.count).joined(separator: "/")
                guard !self.reservedFiles.contains(outputURL) else {
                    throw FilmEncoderError.unsupported("Output path is in use")
                }
                var soundtrackURL: URL?
                if let audioPath = call.getString("soundtrackPath"), !audioPath.isEmpty {
                    let url = try LocalStoragePlugin.resolveSandboxFile(audioPath)
                    guard url != outputURL, !self.reservedFiles.contains(url),
                          try url.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile == true else {
                        throw FilmEncoderError.unsupported("Invalid or busy soundtrack path")
                    }
                    soundtrackURL = url
                }
                let encoder = try FilmEncoder(outputURL: outputURL, width: width, height: height,
                                              fps: fps, bitrate: bitrate, soundtrackURL: soundtrackURL)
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
            guard let id = call.getString("sessionId"), let session = self.sessions[id] else {
                call.reject("Unknown video session")
                return
            }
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
                self.sessions.removeValue(forKey: id)
                session.cancel()
                self.releaseFiles(session)
                call.reject(error.localizedDescription)
            }
        }
    }

    @objc public func finishSession(_ call: CAPPluginCall) {
        queue.async {
            guard let id = call.getString("sessionId"), let session = self.sessions.removeValue(forKey: id) else {
                call.reject("Unknown video session")
                return
            }
            Task {
                do {
                    let fileSize = try await self.finish(session)
                    call.resolve(["path": session.outputRelPath, "size": fileSize])
                } catch {
                    call.reject(error.localizedDescription)
                }
            }
        }
    }

    private func finish(_ session: Session) async throws -> Int {
        defer {
            session.removeSoundtrack()
            queue.sync { releaseFiles(session) }
        }
        do {
            let url = try await session.encoder.finish()
            guard let size = try url.resourceValues(forKeys: [.fileSizeKey]).fileSize, size > 0 else {
                throw FilmEncoderError.writerFailed("No MP4 was written")
            }
            return size
        } catch {
            session.encoder.cancel()
            throw error
        }
    }

    @objc public func cancelSession(_ call: CAPPluginCall) {
        queue.async {
            if let id = call.getString("sessionId"), let session = self.sessions.removeValue(forKey: id) {
                session.cancel()
                self.releaseFiles(session)
            }
            call.resolve()
        }
    }
}
