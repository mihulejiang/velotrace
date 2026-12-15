package io.github.mihulejiang.velotrace;

import android.media.Image;
import android.media.MediaCodec;
import android.media.MediaCodecInfo;
import android.media.MediaFormat;
import android.media.MediaMuxer;
import android.os.SystemClock;
import android.util.Log;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebView;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.WebViewListener;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.IOException;
import java.io.RandomAccessFile;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.charset.StandardCharsets;
import java.nio.file.AtomicMoveNotSupportedException;
import java.nio.file.DirectoryStream;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.util.ArrayDeque;
import java.util.Base64;
import java.util.HashMap;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** Streams RGBA frames and an optional WAV soundtrack into an H.264/AAC MP4. */
@CapacitorPlugin(name = "VideoExport")
public class VideoExportPlugin extends Plugin {
    static final String STAGING_DIRECTORY_NAME = ".video-export-staging";
    private final ExecutorService executor = Executors.newSingleThreadExecutor();
    private final Object sessionLock = new Object();
    private final Map<String, Session> sessions = new HashMap<>();

    private interface Operation {
        JSObject run() throws IOException;
    }

    private interface SessionOperation {
        JSObject run(String id, Session session) throws IOException;
    }

    // Submission and shutdown share a lock so no new session can follow the final cleanup.
    private synchronized void submit(PluginCall call, Operation operation) {
        if (executor.isShutdown()) {
            call.reject("Video exporter shut down");
            return;
        }
        executor.execute(() -> {
            try {
                if (executor.isShutdown()) throw new IOException("Video exporter shut down");
                JSObject result = operation.run();
                if (result == null) call.resolve();
                else call.resolve(result);
            } catch (Exception e) {
                call.reject(e.getMessage() != null ? e.getMessage() : "Video export failed", e);
            }
        });
    }

    private synchronized void submitSession(PluginCall call, boolean finishing, SessionOperation operation) {
        String id = call.getString("sessionId");
        synchronized (sessionLock) {
            Session session = sessions.get(id);
            if (session == null || session.finishing || session.cancelled) {
                call.reject("Unknown or inactive video session");
                return;
            }
            session.finishing = finishing;
        }
        submit(call, () -> {
            // An earlier queued frame can fail and close the session before this operation runs.
            Session session;
            synchronized (sessionLock) {
                session = sessions.get(id);
            }
            if (session == null) throw new IOException("Unknown video session");
            return operation.run(id, session);
        });
    }

    private Session removeSession(String id) {
        synchronized (sessionLock) {
            return sessions.remove(id);
        }
    }

    @Override
    public void load() {
        executor.execute(() -> {
            try {
                prepareStagingDirectory(LocalStoragePlugin.getSandboxRoot(getContext()));
            } catch (IOException e) {
                Log.w("VideoExport", "Unable to prepare video staging directory", e);
            }
        });
        // Bridge.Builder replaces the listener list after loading plugins, so register on the next main-loop turn.
        getBridge().executeOnMainThread(() -> getBridge().addWebViewListener(new WebViewListener() {
            @Override
            public void onPageStarted(WebView webView) {
                abortSessions();
            }

            @Override
            public boolean onRenderProcessGone(WebView webView, RenderProcessGoneDetail detail) {
                abortSessions();
                return false; // Renderer recovery belongs to the WebView host.
            }
        }));
    }

    private synchronized void abortSessions() {
        if (executor.isShutdown()) return;
        synchronized (sessionLock) {
            for (Session session : sessions.values()) session.markCancelled();
        }
        executor.execute(() -> {
            Session[] remaining;
            synchronized (sessionLock) {
                remaining = sessions.values().toArray(new Session[0]);
                sessions.clear();
            }
            for (Session session : remaining) session.abort();
        });
    }

    @Override
    protected synchronized void handleOnDestroy() {
        abortSessions();
        executor.shutdown();
        super.handleOnDestroy();
    }

    // Only the executor adds or removes sessions, so the idle check remains valid throughout the sweep.
    Path prepareStagingDirectory(File root) throws IOException {
        Path staging = root.toPath().resolve(STAGING_DIRECTORY_NAME);
        if (Files.isSymbolicLink(staging)) throw new IOException("Invalid video staging directory");
        Files.createDirectories(staging);
        synchronized (sessionLock) {
            if (!sessions.isEmpty()) return staging;
        }
        clearDirectory(staging);
        return staging;
    }

    private static void clearDirectory(Path directory) throws IOException {
        try (DirectoryStream<Path> entries = Files.newDirectoryStream(directory)) {
            for (Path entry : entries) {
                if (Files.isDirectory(entry, LinkOption.NOFOLLOW_LINKS)) clearDirectory(entry);
                Files.deleteIfExists(entry);
            }
        }
    }

    private static boolean inStagingDirectory(Path staging, File file) {
        Path relative = staging.getParent().relativize(file.toPath().normalize());
        return staging.getFileName().toString().equalsIgnoreCase(relative.getName(0).toString());
    }

    private static void checkOutput(File output) throws IOException {
        if (!Files.notExists(output.toPath(), LinkOption.NOFOLLOW_LINKS)
            && !Files.isRegularFile(output.toPath(), LinkOption.NOFOLLOW_LINKS)) {
            throw new IOException("Invalid video output file");
        }
    }

    static void validateSessionPaths(Path staging, File output, File soundtrack, Session... activeSessions)
        throws IOException {
        if (inStagingDirectory(staging, output) || (soundtrack != null && inStagingDirectory(staging, soundtrack))) {
            throw new IOException("Video staging directory is reserved");
        }
        checkOutput(output);
        if (soundtrack != null && (soundtrack.equals(output)
            || !Files.isRegularFile(soundtrack.toPath(), LinkOption.NOFOLLOW_LINKS))) {
            throw new IOException("Expected a separate soundtrack file");
        }
        for (Session active : activeSessions) {
            if (active.uses(output) || (soundtrack != null && active.uses(soundtrack))) {
                throw new IOException("File already in use by a video export");
            }
        }
    }

    Session createSession(File root, String outputPath, String audioPath, int width, int height, int fps)
        throws IOException {
        File output = LocalStoragePlugin.resolveSandboxFile(root, outputPath);
        File soundtrack = audioPath == null || audioPath.isEmpty() ? null
            : LocalStoragePlugin.resolveSandboxFile(root, audioPath);
        Session[] active;
        synchronized (sessionLock) {
            active = sessions.values().toArray(new Session[0]);
        }
        validateSessionPaths(root.toPath().resolve(STAGING_DIRECTORY_NAME), output, soundtrack, active);
        Path staging = prepareStagingDirectory(root);
        return new Session(staging, output, soundtrack, width, height, fps);
    }

    @PluginMethod
    public void beginSession(PluginCall call) {
        submit(call, () -> {
            int width = call.getInt("width", 0);
            int height = call.getInt("height", 0);
            int fps = call.getInt("fps", 0);
            int bitrate = call.getInt("videoBitrate", 0);
            if (width <= 0 || height <= 0 || width % 2 != 0 || height % 2 != 0 || fps <= 0 || bitrate <= 0) {
                throw new IOException("Expected positive even dimensions, positive fps and videoBitrate");
            }
            Session session = createSession(LocalStoragePlugin.getSandboxRoot(getContext()),
                call.getString("outputPath"), call.getString("soundtrackPath"), width, height, fps);
            session.start(bitrate);
            String id = UUID.randomUUID().toString();
            synchronized (sessionLock) {
                sessions.put(id, session);
            }
            return new JSObject().put("sessionId", id);
        });
    }

    @PluginMethod
    public void appendFrame(PluginCall call) {
        submitSession(call, false, (id, session) -> {
            try {
                session.append(call.getInt("index", -1), call.getString("rgbaBase64"));
            } catch (IOException | RuntimeException e) {
                removeSession(id);
                session.abort();
                throw e;
            }
            return null;
        });
    }

    @PluginMethod
    public void finishSession(PluginCall call) {
        submitSession(call, true, (id, session) -> {
            try (session) {
                session.finish();
            } finally {
                removeSession(id);
            }
            return new JSObject().put("path", session.path).put("size", session.output.length());
        });
    }

    @PluginMethod
    public void cancelSession(PluginCall call) {
        String id = call.getString("sessionId");
        synchronized (sessionLock) {
            Session session = sessions.get(id);
            if (session != null) session.markCancelled();
        }
        submit(call, () -> {
            Session session = removeSession(id);
            if (session != null) session.close();
            return null;
        });
    }

    private static final class Track implements AutoCloseable {
        final MediaCodec codec;
        final MediaCodec.BufferInfo info = new MediaCodec.BufferInfo();
        int index = -1;
        boolean inputEnded;
        boolean outputEnded;
        boolean hasSamples;

        Track(MediaCodec codec, MediaFormat format) {
            this.codec = codec;
            try {
                codec.configure(format, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE);
                codec.start();
            } catch (RuntimeException e) {
                codec.release();
                throw e;
            }
        }

        static Track video(int width, int height, int fps, int bitrate) throws IOException {
            MediaFormat format = MediaFormat.createVideoFormat(MediaFormat.MIMETYPE_VIDEO_AVC, width, height);
            format.setInteger(MediaFormat.KEY_BIT_RATE, bitrate);
            format.setInteger(MediaFormat.KEY_FRAME_RATE, fps);
            format.setInteger(MediaFormat.KEY_I_FRAME_INTERVAL, 2);
            int[] colors = {
                MediaCodecInfo.CodecCapabilities.COLOR_FormatYUV420Flexible,
                MediaCodecInfo.CodecCapabilities.COLOR_FormatYUV420SemiPlanar,
                MediaCodecInfo.CodecCapabilities.COLOR_FormatYUV420Planar
            };
            IOException unsupported = new IOException("No supported H.264 YUV420 encoder configuration");
            for (int color : colors) {
                format.setInteger(MediaFormat.KEY_COLOR_FORMAT, color);
                try {
                    return new Track(MediaCodec.createEncoderByType(MediaFormat.MIMETYPE_VIDEO_AVC), format);
                } catch (IllegalArgumentException | MediaCodec.CodecException e) {
                    unsupported.addSuppressed(e);
                }
            }
            throw unsupported;
        }

        static Track audio(Wave wave) throws IOException {
            MediaFormat format = MediaFormat.createAudioFormat(
                MediaFormat.MIMETYPE_AUDIO_AAC, wave.sampleRate, wave.channels
            );
            format.setInteger(MediaFormat.KEY_AAC_PROFILE, MediaCodecInfo.CodecProfileLevel.AACObjectLC);
            format.setInteger(MediaFormat.KEY_BIT_RATE, 192_000);
            return new Track(MediaCodec.createEncoderByType(MediaFormat.MIMETYPE_AUDIO_AAC), format);
        }

        @Override
        public void close() {
            try {
                codec.stop();
            } finally {
                codec.release();
            }
        }
    }

    /** Codec buffers cease to be valid on release. Only packets waiting for the other track need a copy. */
    private static final class Packet {
        final Track track;
        final ByteBuffer bytes;
        final MediaCodec.BufferInfo info = new MediaCodec.BufferInfo();

        Packet(Track track, ByteBuffer source) {
            this.track = track;
            bytes = ByteBuffer.allocateDirect(track.info.size);
            bytes.put(source);
            bytes.flip();
            info.set(0, track.info.size, track.info.presentationTimeUs, track.info.flags);
        }
    }

    interface PlaneWriter {
        // Opening the Image invalidates the original buffer. Return a fresh view after closing it.
        ByteBuffer write(byte[] markers) throws IOException;
    }

    /** Locate the three plane origins in the codec's linear input, if both APIs share storage. */
    static int[] probeImagePlaneOffsets(ByteBuffer raw, PlaneWriter writer) throws IOException {
        if (raw == null) return null;
        raw.clear();
        byte[] zeros = new byte[8192];
        while (raw.hasRemaining()) raw.put(zeros, 0, Math.min(raw.remaining(), zeros.length));
        raw.rewind();
        ByteBuffer view = writer.write(new byte[] {1, 2, 3});
        if (view == null) return null;
        view.clear();
        int[] offsets = {-1, -1, -1};
        int found = 0;
        for (int i = 0; i < view.limit(); i++) {
            int marker = view.get(i);
            if (marker == 0) continue;
            if (marker < 1 || marker > 3 || offsets[marker - 1] != -1) return null;
            view.put(i, (byte) 0);
            offsets[marker - 1] = i;
            found++;
        }
        return found == 3 ? offsets : null;
    }

    /** A linear buffer uses the same offsets that the converter binds below. */
    static int yuvInputBufferSize(
        int width, int height, int yRowStride, int sliceHeight, int uRowStride, int vRowStride,
        int chromaPixelStride, int bufferCapacity
    ) throws IOException {
        long uOffset = (long) yRowStride * sliceHeight;
        long vOffset = uOffset + (chromaPixelStride == 1 ? uRowStride * ((sliceHeight + 1L) / 2) : 1);
        if (sliceHeight < height || uOffset > Integer.MAX_VALUE || vOffset > Integer.MAX_VALUE) {
            throw new IOException("Invalid YUV plane dimensions");
        }
        return yuvImageInputBufferSize(width, height, sliceHeight, 0, yRowStride, (int) uOffset, uRowStride,
            (int) vOffset, vRowStride, chromaPixelStride, bufferCapacity);
    }

    /** Count native plane padding, allowing the codec to omit padding after the last active sample. */
    static int yuvImageInputBufferSize(
        int width, int height, int formatSliceHeight, int yOffset, int yRowStride,
        int uOffset, int uRowStride, int vOffset, int vRowStride, int chromaPixelStride, int bufferCapacity
    ) throws IOException {
        if (chromaPixelStride != 1 && chromaPixelStride != 2) {
            throw new IOException("Unsupported YUV chroma pixel stride");
        }
        int activeRowBytes = width / 2 * chromaPixelStride;
        if (width <= 0 || height <= 0 || width % 2 != 0 || height % 2 != 0 || formatSliceHeight < 0
            || yOffset < 0 || yRowStride < width || uRowStride < activeRowBytes || vRowStride < activeRowBytes) {
            throw new IOException("Invalid YUV plane dimensions");
        }
        long yEnd = yOffset + (height - 1L) * yRowStride + width;
        long lastChromaSample = (width / 2L - 1) * chromaPixelStride + 1;
        long uEnd = uOffset + (height / 2L - 1) * uRowStride + lastChromaSample;
        long vEnd = vOffset + (height / 2L - 1) * vRowStride + lastChromaSample;
        int chromaOffset = Math.min(uOffset, vOffset);
        boolean planar = chromaPixelStride == 1;
        if (chromaOffset < yEnd || uOffset == vOffset
            || (planar && (uOffset < vOffset ? uEnd > vOffset : vEnd > uOffset))) {
            throw new IOException("Overlapping YUV planes");
        }
        long minWrittenBytes = Math.max(yEnd, Math.max(uEnd, vEnd));
        if (bufferCapacity > 0 && bufferCapacity < minWrittenBytes) throw new IOException("Video input buffer too small");

        long slice = Math.max(Math.max(height, formatSliceHeight), (chromaOffset - yOffset) / yRowStride);
        long chromaRows = (slice + 1) / 2;
        long chromaStride = Math.max(uRowStride, vRowStride);
        if (planar) {
            int firstStride = uOffset < vOffset ? uRowStride : vRowStride;
            chromaRows = Math.max(chromaRows, Math.abs(vOffset - uOffset) / firstStride);
            chromaStride = (long) uRowStride + vRowStride;
        }
        long fullPaddedBytes = yOffset + slice * yRowStride + chromaRows * chromaStride;
        long size = Math.max(minWrittenBytes, fullPaddedBytes);
        if (bufferCapacity > 0) size = Math.min(bufferCapacity, size);
        if (size > Integer.MAX_VALUE) throw new IOException("Video input buffer too small");
        return (int) size;
    }

    static class Session implements AutoCloseable {
        private static final long WAIT_US = 10_000;
        private static final long STALL_MS = 15_000;
        private record ImageLayout(int width, int height, int formatStride, int formatSlice, int capacity,
                                   int yStride, int uStride, int vStride, int chromaPixelStride) {}

        final File output;
        private final Path temporary;
        final String path;
        private File soundtrackSource;
        private File soundtrack;
        final int width;
        final int height;
        final int fps;
        private final int frameBytes;
        private final Plane y = new Plane();
        private final Plane u = new Plane();
        private final Plane v = new Plane();
        private ImageLayout imageLayout;
        private int imageInputSize;
        private final ArrayDeque<Packet> pending = new ArrayDeque<>();
        private byte[] encoded;
        private byte[] rgba;
        private int nextFrameIndex;
        private RandomAccessFile input;
        private Wave wave;
        private Track video;
        private Track audio;
        private MediaMuxer muxer;
        private boolean muxerStarted;
        private boolean finishing;
        private boolean finished;
        private volatile boolean cancelled;

        Session(Path staging, File output, File soundtrack, int width, int height, int fps) throws IOException {
            validateSessionPaths(staging, output, soundtrack);
            this.output = output;
            this.path = staging.getParent().relativize(output.toPath()).toString();
            soundtrackSource = soundtrack;
            this.width = width;
            this.height = height;
            this.fps = fps;
            frameBytes = Math.multiplyExact(Math.multiplyExact(width, height), 4);
            Files.createDirectories(output.getParentFile().toPath());
            temporary = Files.createFile(staging.resolve(UUID.randomUUID() + ".part.mp4"));
        }

        synchronized void markCancelled() {
            cancelled = true;
        }

        private void checkCancelled() throws IOException {
            if (cancelled) throw new IOException("Video export cancelled");
        }

        boolean uses(File file) {
            return file.equals(output) || file.equals(soundtrack) || temporary.equals(file.toPath());
        }

        void start(int bitrate) throws IOException {
            try {
                if (soundtrackSource != null) {
                    String name = soundtrackSource.getName();
                    int dot = name.lastIndexOf('.');
                    String suffix = dot < 0 ? "" : name.substring(dot);
                    Path staged = temporary.resolveSibling(UUID.randomUUID() + ".soundtrack" + suffix);
                    soundtrack = Files.move(soundtrackSource.toPath(), staged).toFile();
                    input = new RandomAccessFile(soundtrack, "r");
                    wave = new Wave(input);
                }
                startCodecs(bitrate);
                soundtrackSource = null; // The caller can now reuse the original path.
            } catch (IOException | RuntimeException failure) {
                try {
                    close();
                } catch (IOException | RuntimeException cleanup) {
                    failure.addSuppressed(cleanup);
                }
                throw failure;
            }
        }

        void startCodecs(int bitrate) throws IOException {
            if (wave != null) audio = Track.audio(wave);
            video = Track.video(width, height, fps, bitrate);
            muxer = new MediaMuxer(temporary.toString(), MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4);
        }

        void append(int index, String base64) throws IOException {
            checkCancelled();
            if (index != nextFrameIndex) throw new IOException("Expected frame " + nextFrameIndex);
            if (base64 == null || base64.length() != (frameBytes + 2L) / 3 * 4) {
                throw new IOException("Incorrect RGBA frame size");
            }
            if (rgba == null) {
                encoded = new byte[base64.length()];
                rgba = new byte[frameBytes];
            }
            for (int i = 0; i < encoded.length; i++) {
                char c = base64.charAt(i);
                if (c > 127) throw new IOException("Invalid base64 frame");
                encoded[i] = (byte) c;
            }
            if (Base64.getDecoder().decode(encoded, rgba) != frameBytes) {
                throw new IOException("Incorrect RGBA frame size");
            }

            int slot = acquire(video);
            int size = writeVideoInput(slot);
            video.codec.queueInputBuffer(slot, 0, size, index * 1_000_000L / fps, 0);
            nextFrameIndex++;
            drain(video, false);
            if (audio != null) feedAudio();
        }

        private int writeVideoInput(int slot) throws IOException {
            MediaFormat format = video.codec.getInputFormat();
            int formatStride = format.containsKey(MediaFormat.KEY_STRIDE) ? format.getInteger(MediaFormat.KEY_STRIDE) : 0;
            int formatSlice = format.containsKey(MediaFormat.KEY_SLICE_HEIGHT) ? format.getInteger(MediaFormat.KEY_SLICE_HEIGHT) : 0;
            // Each getInputImage/getInputBuffer invalidates the previous view of this slot.
            ByteBuffer raw = video.codec.getInputBuffer(slot);
            int capacity = raw != null ? raw.capacity() : 0;
            ImageLayout layout;
            try (Image image = video.codec.getInputImage(slot)) {
                if (image == null) {
                    return writeLinearInput(slot, format, Math.max(width, formatStride), Math.max(height, formatSlice));
                }
                Image.Plane[] planes = image.getPlanes();
                if (planes.length != 3 || planes[0].getPixelStride() != 1
                    || planes[1].getPixelStride() != planes[2].getPixelStride()) {
                    throw new IOException("Unsupported YUV image layout");
                }
                layout = new ImageLayout(image.getWidth(), image.getHeight(), formatStride, formatSlice, capacity,
                    planes[0].getRowStride(), planes[1].getRowStride(), planes[2].getRowStride(), planes[1].getPixelStride());
                if (layout.equals(imageLayout)) return writeImage(planes);
            }

            imageInputSize = measureImageInput(slot, layout);
            imageLayout = layout;
            try (Image image = video.codec.getInputImage(slot)) {
                if (image == null) throw new IOException("Missing video input image");
                return writeImage(image.getPlanes());
            }
        }

        private int measureImageInput(int slot, ImageLayout layout) throws IOException {
            ByteBuffer buffer = layout.capacity == 0 ? null : video.codec.getInputBuffer(slot);
            int[] offsets = probeImagePlaneOffsets(buffer, markers -> {
                try (Image image = video.codec.getInputImage(slot)) {
                    if (image == null) throw new IOException("Missing video input image");
                    Image.Plane[] planes = image.getPlanes();
                    for (int i = 0; i < markers.length; i++) {
                        ByteBuffer plane = planes[i].getBuffer();
                        plane.put(plane.position(), markers[i]);
                    }
                }
                return video.codec.getInputBuffer(slot);
            });
            if (offsets != null) {
                return yuvImageInputBufferSize(width, height, layout.formatSlice, offsets[0], layout.yStride,
                    offsets[1], layout.uStride, offsets[2], layout.vStride, layout.chromaPixelStride, layout.capacity);
            }
            // Without a shared view or a declared slice, don't truncate a vertically aligned image.
            int span = yuvInputBufferSize(width, height, Math.max(layout.formatStride, layout.yStride),
                Math.max(height, layout.formatSlice), layout.uStride, layout.vStride,
                layout.chromaPixelStride, layout.capacity);
            return layout.formatSlice == 0 ? Math.max(span, layout.capacity) : span;
        }

        private int writeImage(Image.Plane[] planes) {
            y.bind(planes[0]);
            u.bind(planes[1]);
            v.bind(planes[2]);
            convert(rgba, width, height, y, u, v);
            return imageInputSize;
        }

        private int writeLinearInput(int slot, MediaFormat format, int stride, int slice) throws IOException {
            ByteBuffer buffer = video.codec.getInputBuffer(slot);
            if (buffer == null) throw new IOException("No video input buffer");
            int color = format.getInteger(MediaFormat.KEY_COLOR_FORMAT);
            boolean semi = color == MediaCodecInfo.CodecCapabilities.COLOR_FormatYUV420SemiPlanar;
            int chromaStride = semi ? stride : (stride + 1) / 2;
            int size = yuvInputBufferSize(
                width, height, stride, slice, chromaStride, chromaStride, semi ? 2 : 1, buffer.capacity()
            );
            int ySize = Math.multiplyExact(stride, slice);
            int vOffset = semi ? 1 : Math.multiplyExact(chromaStride, (slice + 1) / 2);
            y.bind(buffer, 0, stride, 1);
            u.bind(buffer, ySize, chromaStride, semi ? 2 : 1);
            v.bind(buffer, ySize + vOffset, chromaStride, semi ? 2 : 1);
            convert(rgba, width, height, y, u, v);
            return size;
        }

        private void feedAudio() throws IOException {
            long limit = Math.min(wave.frames, (long) nextFrameIndex * wave.sampleRate / fps);
            while (wave.framesRead < limit) {
                int slot = acquire(audio);
                ByteBuffer buffer = audio.codec.getInputBuffer(slot);
                if (buffer == null) throw new IOException("No audio input buffer");
                long pts = wave.timeUs();
                int size = wave.read(buffer, limit);
                audio.codec.queueInputBuffer(slot, 0, size, pts, 0);
            }
            if (wave.framesRead == wave.frames) endInput(audio, wave.timeUs());
            drain(audio, false);
        }

        // A codec can hold all its input buffers while waiting for its output to be consumed.
        private int acquire(Track track) throws IOException {
            long deadline = SystemClock.elapsedRealtime() + STALL_MS;
            do {
                checkCancelled();
                drain(track, false);
                int slot = track.codec.dequeueInputBuffer(WAIT_US);
                if (slot >= 0) return slot;
            } while (SystemClock.elapsedRealtime() < deadline);
            throw new IOException("Timed out waiting for encoder input");
        }

        private void endInput(Track track, long timeUs) throws IOException {
            if (track.inputEnded) return;
            int slot = acquire(track);
            track.codec.queueInputBuffer(slot, 0, 0, timeUs, MediaCodec.BUFFER_FLAG_END_OF_STREAM);
            track.inputEnded = true;
        }

        private void drain(Track track, boolean waitForEnd) throws IOException {
            long deadline = SystemClock.elapsedRealtime() + STALL_MS;
            MediaCodec.BufferInfo info = track.info;
            while (!track.outputEnded) {
                checkCancelled();
                int slot = track.codec.dequeueOutputBuffer(info, waitForEnd ? WAIT_US : 0);
                if (slot == MediaCodec.INFO_TRY_AGAIN_LATER) {
                    if (!waitForEnd) return;
                    if (SystemClock.elapsedRealtime() >= deadline) throw new IOException("Encoder did not finish");
                    continue;
                }
                if (slot == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
                    addTrack(track);
                    continue;
                }
                if (slot < 0) continue; // INFO_OUTPUT_BUFFERS_CHANGED
                try {
                    track.outputEnded = (info.flags & MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0;
                    if (info.size == 0 || (info.flags & MediaCodec.BUFFER_FLAG_CODEC_CONFIG) != 0) continue;
                    // AAC can include encoder priming or padding outside the submitted PCM interval.
                    if (track == audio && (info.presentationTimeUs < 0 || info.presentationTimeUs >= wave.timeUs())) continue;
                    ByteBuffer data = track.codec.getOutputBuffer(slot);
                    if (data == null) throw new IOException("No encoded sample data");
                    data.position(info.offset);
                    data.limit(info.offset + info.size);
                    info.flags &= ~MediaCodec.BUFFER_FLAG_END_OF_STREAM;
                    if (muxerStarted) muxer.writeSampleData(track.index, data, info);
                    else pending.addLast(new Packet(track, data));
                    track.hasSamples = true;
                } finally {
                    track.codec.releaseOutputBuffer(slot, false);
                }
            }
        }

        private void addTrack(Track track) throws IOException {
            if (track.index >= 0) throw new IOException("Encoder changed format during export");
            track.index = muxer.addTrack(track.codec.getOutputFormat());
            if (video.index < 0 || (audio != null && audio.index < 0)) return;
            muxer.start();
            muxerStarted = true;
            while (!pending.isEmpty()) {
                checkCancelled();
                Packet packet = pending.removeFirst();
                muxer.writeSampleData(packet.track.index, packet.bytes, packet.info);
            }
        }

        void finish() throws IOException {
            checkCancelled();
            if (nextFrameIndex == 0) throw new IOException("No video frames");
            long endUs = nextFrameIndex * 1_000_000L / fps;
            endInput(video, endUs);
            if (audio != null) endInput(audio, wave.timeUs());
            drain(video, true);
            if (audio != null) drain(audio, true);
            checkCancelled();
            if (!muxerStarted || !video.hasSamples || (audio != null && !audio.hasSamples)) {
                throw new IOException("Missing encoded track");
            }
            // Explicit final timestamps also give single-frame films and partial AAC packets their duration.
            ByteBuffer empty = ByteBuffer.allocate(0);
            video.info.set(0, 0, endUs, MediaCodec.BUFFER_FLAG_END_OF_STREAM);
            muxer.writeSampleData(video.index, empty, video.info);
            if (audio != null) {
                audio.info.set(0, 0, wave.timeUs(), MediaCodec.BUFFER_FLAG_END_OF_STREAM);
                muxer.writeSampleData(audio.index, empty, audio.info);
            }
            finished = true;
        }

        void abort() {
            try {
                close();
            } catch (Exception e) {
                Log.w("VideoExport", "Unable to clean up video export", e);
            }
        }

        private void releaseSoundtrack() throws IOException {
            if (soundtrack == null) return;
            if (soundtrackSource != null && !Files.exists(soundtrackSource.toPath(), LinkOption.NOFOLLOW_LINKS)) {
                Files.move(soundtrack.toPath(), soundtrackSource.toPath());
            } else {
                Files.deleteIfExists(soundtrack.toPath());
            }
        }

        @Override
        public void close() throws IOException {
            boolean published = false;
            try {
                try (Track videoTrack = video; Track audioTrack = audio; RandomAccessFile file = input) {
                    if (muxer != null) {
                        try {
                            if (muxerStarted) muxer.stop();
                        } finally {
                            muxer.release();
                        }
                    }
                } finally {
                    releaseSoundtrack();
                }
                if (!finished) return;
                if (!Files.isRegularFile(temporary, LinkOption.NOFOLLOW_LINKS) || Files.size(temporary) == 0) {
                    throw new IOException("Missing MP4 output");
                }
                checkOutput(output);
                // Cancellation can still win during muxer.stop(). Only the final check and rename share its lock.
                synchronized (this) {
                    checkCancelled();
                    try {
                        Files.move(
                            temporary, output.toPath(), StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING
                        );
                    } catch (AtomicMoveNotSupportedException unsupported) {
                        Files.move(temporary, output.toPath(), StandardCopyOption.REPLACE_EXISTING);
                    }
                    published = true;
                }
            } finally {
                if (!published) Files.deleteIfExists(temporary);
            }
        }
    }

    private static final class Plane {
        private ByteBuffer data;
        private int offset;
        private int rowStride;
        private int pixelStride;

        void bind(Image.Plane plane) {
            ByteBuffer buffer = plane.getBuffer();
            bind(buffer, buffer.position(), plane.getRowStride(), plane.getPixelStride());
        }

        void bind(ByteBuffer buffer, int start, int row, int pixel) {
            data = buffer;
            offset = start;
            rowStride = row;
            pixelStride = pixel;
        }

        void put(int col, int row, int value) {
            data.put(offset + row * rowStride + col * pixelStride, (byte) value);
        }
    }

    /** Limited-range BT.601. Average each 2x2 block before subsampling its chroma. */
    private static void convert(byte[] rgba, int width, int height, Plane y, Plane u, Plane v) {
        for (int row = 0; row < height; row += 2) {
            for (int col = 0; col < width; col += 2) {
                int red = 0;
                int green = 0;
                int blue = 0;
                for (int dy = 0; dy < 2; dy++) {
                    int pos = ((row + dy) * width + col) * 4;
                    for (int dx = 0; dx < 2; dx++, pos += 4) {
                        int r = rgba[pos] & 255;
                        int g = rgba[pos + 1] & 255;
                        int b = rgba[pos + 2] & 255;
                        y.put(col + dx, row + dy, 16 + ((66 * r + 129 * g + 25 * b + 128) >> 8));
                        red += r;
                        green += g;
                        blue += b;
                    }
                }
                u.put(col / 2, row / 2, 128 + ((-38 * red - 74 * green + 112 * blue + 512) >> 10));
                v.put(col / 2, row / 2, 128 + ((112 * red - 94 * green - 18 * blue + 512) >> 10));
            }
        }
    }

    /** A seekable RIFF reader. Chunk lengths exclude the pad byte following odd-length chunks. */
    private static final class Wave {
        final RandomAccessFile file;
        final long frames;
        int channels;
        int sampleRate;
        private int sampleBytes;
        long framesRead;
        private final ByteBuffer samples = ByteBuffer.allocate(1024 * 2 * 4).order(ByteOrder.LITTLE_ENDIAN);

        Wave(RandomAccessFile file) throws IOException {
            this.file = file;
            if (!"RIFF".equals(chunkName())) throw new IOException("Expected RIFF soundtrack");
            long end = 8 + unsignedInt();
            if (!"WAVE".equals(chunkName()) || end > file.length()) throw new IOException("Invalid WAVE file");
            long dataOffset = -1;
            long dataLength = 0;
            while (file.getFilePointer() + 8 <= end && (dataOffset < 0 || sampleBytes == 0)) {
                String name = chunkName();
                long size = unsignedInt();
                long start = file.getFilePointer();
                if (start + size > end) throw new IOException("Truncated WAV chunk");
                if ("fmt ".equals(name)) {
                    if (size < 16) throw new IOException("Invalid WAV format chunk");
                    int format = unsignedShort();
                    channels = unsignedShort();
                    sampleRate = Math.toIntExact(unsignedInt());
                    unsignedInt(); // Average bytes per second.
                    int alignment = unsignedShort();
                    int bits = unsignedShort();
                    if ((format != 1 || bits != 16) && (format != 3 || bits != 32)) {
                        throw new IOException("Expected PCM16 or IEEE float32 WAV");
                    }
                    sampleBytes = bits / 8;
                    if ((channels != 1 && channels != 2) || sampleRate <= 0 || alignment != channels * sampleBytes) {
                        throw new IOException("Invalid mono or stereo WAV format");
                    }
                } else if ("data".equals(name)) {
                    dataOffset = start;
                    dataLength = size;
                }
                file.seek(start + size + (size & 1));
            }
            if (sampleBytes == 0 || dataLength == 0 || dataLength % (channels * sampleBytes) != 0) {
                throw new IOException("Missing WAV format or incomplete audio data");
            }
            frames = dataLength / (channels * sampleBytes);
            file.seek(dataOffset);
        }

        private String chunkName() throws IOException {
            file.readFully(samples.array(), 0, 4);
            return new String(samples.array(), 0, 4, StandardCharsets.US_ASCII);
        }

        private int unsignedShort() throws IOException {
            return Short.toUnsignedInt(Short.reverseBytes(file.readShort()));
        }

        private long unsignedInt() throws IOException {
            return Integer.toUnsignedLong(Integer.reverseBytes(file.readInt()));
        }

        long timeUs() {
            return framesRead * 1_000_000L / sampleRate;
        }

        int read(ByteBuffer buffer, long limit) throws IOException {
            int count = (int) Math.min(limit - framesRead, Math.min(1024, buffer.remaining() / (channels * 2)));
            if (count <= 0) throw new IOException("Audio input buffer too small");
            int n = count * channels;
            file.readFully(samples.array(), 0, n * sampleBytes);
            if (sampleBytes == 2) {
                buffer.put(samples.array(), 0, n * 2);
            } else {
                buffer.order(ByteOrder.LITTLE_ENDIAN);
                for (int i = 0; i < n; i++) {
                    int value = Math.round(samples.getFloat(i * 4) * 32768f);
                    buffer.putShort((short) Math.max(-32768, Math.min(32767, value)));
                }
            }
            framesRead += count;
            return n * 2;
        }
    }
}
