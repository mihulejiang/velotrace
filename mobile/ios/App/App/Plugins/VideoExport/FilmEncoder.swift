import Accelerate
import AVFoundation
import CoreMedia
import CoreVideo
import Darwin

/// Why a film could not be encoded.
enum FilmEncoderError: LocalizedError, Equatable {
    /// The size, frame rate or soundtrack format is one the H.264/AAC encoders cannot take.
    case unsupported(String)
    /// A frame's pixel data does not match the film's size, or frames arrived out of order.
    case invalidFrame(String)
    /// AVAssetWriter stopped; carries its error description.
    case writerFailed(String)
    case cancelled

    var errorDescription: String? {
        switch self {
        case .unsupported(let message), .invalidFrame(let message), .writerFailed(let message):
            return message
        case .cancelled:
            return "Video export cancelled"
        }
    }
}

/// Encodes a film to an H.264/AAC MP4 on disk, one RGBA frame at a time.
///
/// Frames go straight from the caller's buffer into a pooled pixel buffer and on to the hardware encoder, so
/// memory stays flat however long the film is. The optional soundtrack is a PCM audio file exactly as long as
/// the film; it is read in small chunks and interleaved with the video as frames arrive.
final class FilmEncoder {
    let outputURL: URL
    let width: Int
    let height: Int
    let fps: Int

    private let temporaryURL: URL
    private let stagedSoundtrackURL: URL?
    private let writer: AVAssetWriter
    private let videoInput: AVAssetWriterInput
    private let adaptor: AVAssetWriterInputPixelBufferAdaptor
    private let audio: Soundtrack?
    private var nextFrameIndex = 0
    private let cancellationLock = NSLock()
    private var cancelled = false

    /// Starts writing a film in staging, leaving the previous export available until publication.
    ///
    /// - Parameters:
    ///   - outputURL: Where the MP4 is written.
    ///   - stagingDirectory: A private directory on the same filesystem as the output.
    ///   - width: Frame width in pixels; even, as H.264 needs.
    ///   - height: Frame height in pixels; even, as H.264 needs.
    ///   - fps: Whole frames per second.
    ///   - bitrate: Average video bitrate in bits per second.
    ///   - soundtrackURL: A temporary mono or stereo PCM file (WAV, CAF or AIFF), consumed on successful start.
    /// - Throws: `FilmEncoderError.unsupported` for a size, rate or soundtrack the encoders cannot take,
    ///   `FilmEncoderError.writerFailed` when the writer cannot start.
    convenience init(outputURL: URL, stagingDirectory: URL, width: Int, height: Int, fps: Int, bitrate: Int,
                     soundtrackURL: URL?) throws {
        guard width > 0, height > 0, width % 2 == 0, height % 2 == 0,
              width <= Int(Int32.max) / height / 4 else {
            throw FilmEncoderError.unsupported("invalid RGBA frame size \(width)x\(height)")
        }
        guard fps > 0, fps <= Int(Int32.max), bitrate > 0, bitrate <= Int(Int32.max) else {
            throw FilmEncoderError.unsupported("invalid fps \(fps) or bitrate \(bitrate)")
        }
        let files = FileManager.default
        let directory = outputURL.deletingLastPathComponent()
        try files.createDirectory(at: directory, withIntermediateDirectories: true)
        try Self.validateOutput(outputURL)
        let staged = try soundtrackURL.map { source in
            var url = stagingDirectory.appendingPathComponent("\(UUID().uuidString).soundtrack")
            if !source.pathExtension.isEmpty { url.appendPathExtension(source.pathExtension) }
            try files.moveItem(at: source, to: url)
            return url
        }
        // Unwind the writer and audio reader before returning ownership to the caller on startup failure.
        do {
            try self.init(outputURL: outputURL, stagingDirectory: stagingDirectory, width: width, height: height,
                          fps: fps, bitrate: bitrate, stagedSoundtrackURL: staged)
        } catch {
            if let staged, let soundtrackURL {
                if files.fileExists(atPath: soundtrackURL.path) {
                    try files.removeItem(at: staged)
                } else {
                    try files.moveItem(at: staged, to: soundtrackURL)
                }
            }
            throw error
        }
    }

    private init(outputURL: URL, stagingDirectory: URL, width: Int, height: Int, fps: Int, bitrate: Int,
                 stagedSoundtrackURL: URL?) throws {
        self.outputURL = outputURL
        self.width = width
        self.height = height
        self.fps = fps
        self.stagedSoundtrackURL = stagedSoundtrackURL

        let soundtrack = try stagedSoundtrackURL.map { try Soundtrack(url: $0) }
        let files = FileManager.default
        let temporaryURL = stagingDirectory.appendingPathComponent("\(UUID().uuidString).part.mp4")
        self.temporaryURL = temporaryURL
        var started = false
        defer {
            if !started { try? files.removeItem(at: temporaryURL) }
        }
        do {
            writer = try AVAssetWriter(outputURL: temporaryURL, fileType: .mp4)
        } catch {
            throw FilmEncoderError.writerFailed(error.localizedDescription)
        }
        // Moves the index to the front of the file so the video starts playing before it fully loads.
        writer.shouldOptimizeForNetworkUse = true

        videoInput = AVAssetWriterInput(
            mediaType: .video,
            outputSettings: [
                AVVideoCodecKey: AVVideoCodecType.h264,
                AVVideoWidthKey: width,
                AVVideoHeightKey: height,
                AVVideoCompressionPropertiesKey: [
                    AVVideoAverageBitRateKey: bitrate,
                    // A key frame every two seconds, as the browser export does.
                    AVVideoMaxKeyFrameIntervalKey: fps * 2,
                    AVVideoProfileLevelKey: AVVideoProfileLevelH264HighAutoLevel,
                ],
            ]
        )
        videoInput.expectsMediaDataInRealTime = false
        guard writer.canAdd(videoInput) else {
            throw FilmEncoderError.unsupported("H.264 \(width)x\(height)")
        }
        writer.add(videoInput)
        adaptor = AVAssetWriterInputPixelBufferAdaptor(
            assetWriterInput: videoInput,
            sourcePixelBufferAttributes: [
                kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA,
                kCVPixelBufferWidthKey as String: width,
                kCVPixelBufferHeightKey as String: height,
            ]
        )

        if let soundtrack {
            guard writer.canAdd(soundtrack.input) else {
                throw FilmEncoderError.unsupported("AAC soundtrack")
            }
            writer.add(soundtrack.input)
            audio = soundtrack
        } else {
            audio = nil
        }

        guard writer.startWriting() else {
            throw FilmEncoderError.writerFailed(writer.error?.localizedDescription ?? "could not start writing")
        }
        writer.startSession(atSourceTime: .zero)
        started = true
    }

    private static func validateOutput(_ url: URL) throws {
        do {
            let attributes = try FileManager.default.attributesOfItem(atPath: url.path)
            guard attributes[.type] as? FileAttributeType == .typeRegular else {
                throw FilmEncoderError.unsupported("output must be a regular file")
            }
        } catch CocoaError.fileReadNoSuchFile {
            return
        }
    }

    /// This flag is the only encoder state touched outside the session queue.
    func requestCancel() {
        cancellationLock.withLock { cancelled = true }
    }

    private var isCancelled: Bool {
        cancellationLock.withLock { cancelled }
    }

    private func checkCancelled() throws {
        if isCancelled { throw FilmEncoderError.cancelled }
    }

    /// Encodes the next frame.
    ///
    /// - Parameters:
    ///   - index: The frame's place in the film; frames must arrive in order, starting at 0.
    ///   - rgba: The frame's pixels, top row first, 4 bytes per pixel in RGBA order (as `getImageData` gives).
    /// - Throws: `FilmEncoderError.invalidFrame` for a frame out of order or of the wrong size,
    ///   `FilmEncoderError.writerFailed` when the writer stops.
    func appendFrame(index: Int, rgba: UnsafeRawBufferPointer) throws {
        try checkCancelled()
        guard index == nextFrameIndex else {
            throw FilmEncoderError.invalidFrame("expected frame \(nextFrameIndex), got \(index)")
        }
        guard rgba.count == width * height * 4, let source = rgba.baseAddress else {
            throw FilmEncoderError.invalidFrame("frame has \(rgba.count) bytes, expected \(width * height * 4)")
        }
        // Keep the soundtrack level with the video, as far as the writer takes it now, so the two interleave.
        try audio?.write(until: Double(index + 1) / Double(fps), into: writer, checkCancelled: checkCancelled)

        guard let pool = adaptor.pixelBufferPool else {
            throw FilmEncoderError.writerFailed(writer.error?.localizedDescription ?? "no pixel buffer pool")
        }
        var pixelBuffer: CVPixelBuffer?
        let status = CVPixelBufferPoolCreatePixelBuffer(nil, pool, &pixelBuffer)
        guard status == kCVReturnSuccess, let pixelBuffer else {
            throw FilmEncoderError.writerFailed("pixel buffer allocation failed (\(status))")
        }
        try Self.copy(rgba: source, width: width, height: height, into: pixelBuffer)

        try waitUntilVideoReady()
        let time = CMTime(value: CMTimeValue(index), timescale: CMTimeScale(fps))
        guard adaptor.append(pixelBuffer, withPresentationTime: time) else {
            throw FilmEncoderError.writerFailed(writer.error?.localizedDescription ?? "frame \(index) was refused")
        }
        try checkCancelled()
        nextFrameIndex += 1
    }

    /// Finish submitting samples on the session queue before starting asynchronous finalization.
    func finishWriting(on queue: DispatchQueue, completion: @escaping () -> Void) throws {
        try checkCancelled()
        guard nextFrameIndex > 0 else {
            throw FilmEncoderError.invalidFrame("cannot finish a film with no frames")
        }
        guard writer.status == .writing else {
            throw FilmEncoderError.writerFailed(writer.error?.localizedDescription ?? "writer stopped")
        }
        let end = CMTime(value: CMTimeValue(nextFrameIndex), timescale: CMTimeScale(fps))
        // With the video closed the writer no longer holds audio back for it, so the rest can be written in full.
        videoInput.markAsFinished()
        try audio?.writeRemaining(until: end.seconds, into: writer, checkCancelled: checkCancelled)
        try checkCancelled()
        // Cut anything past the last frame, e.g. a soundtrack a few samples longer than the film.
        writer.endSession(atSourceTime: end)
        writer.finishWriting { queue.async { completion() } }
    }

    /// Publish only after the session queue confirms that the completed export is still wanted.
    func publish() throws -> Int {
        try checkCancelled()
        guard writer.status == .completed else {
            throw FilmEncoderError.writerFailed(writer.error?.localizedDescription ?? "status \(writer.status.rawValue)")
        }
        let info = try temporaryURL.resourceValues(forKeys: [.isRegularFileKey, .fileSizeKey])
        guard info.isRegularFile == true, let size = info.fileSize, size > 0 else {
            throw FilmEncoderError.writerFailed("No MP4 was written")
        }
        try Self.validateOutput(outputURL)
        removeSoundtrack()
        // Serialize just the final check and replacement with requestCancel().
        try cancellationLock.withLock {
            guard !cancelled else { throw FilmEncoderError.cancelled }
            guard rename(temporaryURL.path, outputURL.path) == 0 else {
                throw NSError(domain: NSPOSIXErrorDomain, code: Int(errno))
            }
        }
        return size
    }

    private func removeSoundtrack() {
        if let stagedSoundtrackURL { try? FileManager.default.removeItem(at: stagedSoundtrackURL) }
    }

    /// Stops encoding and deletes the unfinished file.
    func cancel() {
        requestCancel()
        if writer.status == .writing {
            writer.cancelWriting()
        }
        try? FileManager.default.removeItem(at: temporaryURL)
        removeSoundtrack()
    }

    /// Converts RGBA rows into the BGRA pixel buffer the encoder takes, honouring the buffer's row padding.
    private static func copy(rgba: UnsafeRawPointer, width: Int, height: Int, into pixelBuffer: CVPixelBuffer) throws {
        CVPixelBufferLockBaseAddress(pixelBuffer, [])
        defer { CVPixelBufferUnlockBaseAddress(pixelBuffer, []) }
        guard let destination = CVPixelBufferGetBaseAddress(pixelBuffer) else {
            throw FilmEncoderError.writerFailed("pixel buffer has no memory")
        }
        var sourceBuffer = vImage_Buffer(
            data: UnsafeMutableRawPointer(mutating: rgba),
            height: vImagePixelCount(height),
            width: vImagePixelCount(width),
            rowBytes: width * 4
        )
        var destinationBuffer = vImage_Buffer(
            data: destination,
            height: vImagePixelCount(height),
            width: vImagePixelCount(width),
            rowBytes: CVPixelBufferGetBytesPerRow(pixelBuffer)
        )
        // RGBA -> BGRA: destination channel i takes source channel map[i].
        let map: [UInt8] = [2, 1, 0, 3]
        let error = vImagePermuteChannels_ARGB8888(&sourceBuffer, &destinationBuffer, map, vImage_Flags(kvImageNoFlags))
        guard error == kvImageNoError else {
            throw FilmEncoderError.writerFailed("pixel conversion failed (\(error))")
        }
    }

    /// Waits until the writer takes the next frame.
    ///
    /// The writer interleaves its inputs and holds video back while the audio lags (the AAC encoder keeps some
    /// audio buffered), so while video is refused it is handed audio instead; waiting on video alone would block
    /// both inputs. Only when neither input can take data, while the encoder drains, does it pause briefly.
    private func waitUntilVideoReady() throws {
        try waitForWriter(writer, checkCancelled: checkCancelled, until: { videoInput.isReadyForMoreMediaData }) {
            try audio?.writeChunk(into: writer) == true
        }
    }
}

/// Bound the time without progress, including when the writer stays in the writing state indefinitely.
private func waitForWriter(_ writer: AVAssetWriter, checkCancelled: () throws -> Void,
                           until ready: () -> Bool, writeAudio: () throws -> Bool) throws {
    let stallTimeout = 15.0
    var deadline = ProcessInfo.processInfo.systemUptime + stallTimeout
    while true {
        try checkCancelled()
        if ready() { return }
        guard writer.status == .writing else {
            throw FilmEncoderError.writerFailed(writer.error?.localizedDescription ?? "writer stopped")
        }
        if try writeAudio() {
            deadline = ProcessInfo.processInfo.systemUptime + stallTimeout
            continue
        }
        guard ProcessInfo.processInfo.systemUptime < deadline else {
            throw FilmEncoderError.writerFailed("Video encoder stalled")
        }
        Thread.sleep(forTimeInterval: 0.002)
    }
}

/// A PCM soundtrack read from disk in chunks and handed to an AAC writer input.
private final class Soundtrack {
    /// Frames read per chunk; small enough that the soundtrack never sits in memory whole.
    private static let chunkFrames: AVAudioFrameCount = 4096

    let input: AVAssetWriterInput
    private let file: AVAudioFile
    private let formatDescription: CMAudioFormatDescription
    private let buffer: AVAudioPCMBuffer
    private var framesWritten: AVAudioFramePosition = 0

    init(url: URL) throws {
        do {
            file = try AVAudioFile(forReading: url, commonFormat: .pcmFormatFloat32, interleaved: true)
        } catch {
            throw FilmEncoderError.unsupported("soundtrack \(url.lastPathComponent): \(error.localizedDescription)")
        }
        let format = file.processingFormat
        guard format.channelCount == 1 || format.channelCount == 2 else {
            throw FilmEncoderError.unsupported("soundtrack has \(format.channelCount) channels; AAC export takes 1 or 2")
        }
        guard let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: Self.chunkFrames) else {
            throw FilmEncoderError.unsupported("soundtrack format \(format)")
        }
        self.buffer = buffer

        var description: CMAudioFormatDescription?
        let status = CMAudioFormatDescriptionCreate(
            allocator: kCFAllocatorDefault,
            asbd: format.streamDescription,
            layoutSize: 0,
            layout: nil,
            magicCookieSize: 0,
            magicCookie: nil,
            extensions: nil,
            formatDescriptionOut: &description
        )
        guard status == noErr, let description else {
            throw FilmEncoderError.unsupported("soundtrack format description (\(status))")
        }
        formatDescription = description

        input = AVAssetWriterInput(
            mediaType: .audio,
            outputSettings: [
                AVFormatIDKey: kAudioFormatMPEG4AAC,
                AVSampleRateKey: format.sampleRate,
                AVNumberOfChannelsKey: format.channelCount,
                AVEncoderBitRateKey: 192_000,
            ]
        )
        input.expectsMediaDataInRealTime = false
    }

    /// Whether the whole soundtrack has been written and the input closed.
    private var isFinished = false

    /// Writes the soundtrack up to `seconds`, stopping early, without waiting, when the writer takes no more.
    func write(until seconds: Double, into writer: AVAssetWriter, checkCancelled: () throws -> Void) throws {
        let target = frames(at: seconds)
        while framesWritten < target {
            try checkCancelled()
            if try !writeChunk(into: writer, limit: target) { break }
        }
    }

    /// Writes one chunk if the writer takes audio now.
    ///
    /// - Parameter limit: The frame position not to write past; the whole file when `nil`.
    /// - Returns: Whether a chunk was written.
    @discardableResult
    func writeChunk(into writer: AVAssetWriter, limit: AVAudioFramePosition? = nil) throws -> Bool {
        guard !isFinished, input.isReadyForMoreMediaData else { return false }
        let end = min(limit ?? file.length, file.length)
        guard framesWritten < end else {
            if end == file.length { close() }
            return false
        }
        let frames = AVAudioFrameCount(min(AVAudioFramePosition(Self.chunkFrames), end - framesWritten))
        do {
            try file.read(into: buffer, frameCount: frames)
        } catch {
            throw FilmEncoderError.writerFailed("soundtrack read failed: \(error.localizedDescription)")
        }
        guard buffer.frameLength > 0 else {
            close()
            return false
        }
        let time = CMTime(value: framesWritten, timescale: CMTimeScale(file.processingFormat.sampleRate))
        guard input.append(try makeSampleBuffer(at: time)) else {
            throw FilmEncoderError.writerFailed(writer.error?.localizedDescription ?? "audio was refused")
        }
        framesWritten += AVAudioFramePosition(buffer.frameLength)
        // A soundtrack that ends before the film must close now, or the writer keeps holding video back for it.
        if framesWritten >= file.length { close() }
        return true
    }

    /// Writes the soundtrack up to `seconds` and closes it; called once the video input is closed.
    func writeRemaining(until seconds: Double, into writer: AVAssetWriter, checkCancelled: () throws -> Void) throws {
        let target = min(frames(at: seconds), file.length)
        try waitForWriter(writer, checkCancelled: checkCancelled, until: { isFinished || framesWritten >= target }) {
            try writeChunk(into: writer, limit: target)
        }
        close()
    }

    private func frames(at seconds: Double) -> AVAudioFramePosition {
        AVAudioFramePosition((seconds * file.processingFormat.sampleRate).rounded())
    }

    private func close() {
        guard !isFinished else { return }
        isFinished = true
        input.markAsFinished()
    }

    /// Copies the current chunk into a sample buffer stamped at `time`.
    private func makeSampleBuffer(at time: CMTime) throws -> CMSampleBuffer {
        let frameCount = Int(buffer.frameLength)
        let byteCount = frameCount * Int(file.processingFormat.streamDescription.pointee.mBytesPerFrame)
        guard let data = buffer.audioBufferList.pointee.mBuffers.mData else {
            throw FilmEncoderError.writerFailed("soundtrack chunk has no data")
        }
        var block: CMBlockBuffer?
        var status = CMBlockBufferCreateWithMemoryBlock(
            allocator: kCFAllocatorDefault,
            memoryBlock: nil,
            blockLength: byteCount,
            blockAllocator: kCFAllocatorDefault,
            customBlockSource: nil,
            offsetToData: 0,
            dataLength: byteCount,
            flags: kCMBlockBufferAssureMemoryNowFlag,
            blockBufferOut: &block
        )
        guard status == kCMBlockBufferNoErr, let block else {
            throw FilmEncoderError.writerFailed("audio block allocation failed (\(status))")
        }
        status = CMBlockBufferReplaceDataBytes(with: data, blockBuffer: block, offsetIntoDestination: 0, dataLength: byteCount)
        guard status == kCMBlockBufferNoErr else {
            throw FilmEncoderError.writerFailed("audio copy failed (\(status))")
        }
        var sample: CMSampleBuffer?
        status = CMAudioSampleBufferCreateReadyWithPacketDescriptions(
            allocator: kCFAllocatorDefault,
            dataBuffer: block,
            formatDescription: formatDescription,
            sampleCount: frameCount,
            presentationTimeStamp: time,
            packetDescriptions: nil,
            sampleBufferOut: &sample
        )
        guard status == noErr, let sample else {
            throw FilmEncoderError.writerFailed("audio sample buffer failed (\(status))")
        }
        return sample
    }
}
