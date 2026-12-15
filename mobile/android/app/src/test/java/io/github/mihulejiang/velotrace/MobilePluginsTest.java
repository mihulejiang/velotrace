package io.github.mihulejiang.velotrace;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

import android.content.SharedPreferences;
import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.IOException;
import java.lang.reflect.Field;
import java.lang.reflect.Proxy;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

public class MobilePluginsTest {
    @Rule public final TemporaryFolder folder = new TemporaryFolder();
    private final VideoExportPlugin exporter = new VideoExportPlugin();

    @Test
    public void writingChunksPreservesSharedHardLinks() throws Exception {
        String original = "a".repeat(70_000);
        byte[] chunk = "end".getBytes(StandardCharsets.US_ASCII);
        for (boolean append : new boolean[] {false, true}) {
            File target = folder.newFile("export-" + append);
            Files.writeString(target.toPath(), original);
            File shared = new File(folder.getRoot(), "shared-" + append);
            Files.createLink(shared.toPath(), target.toPath());

            if (append) {
                // The local JVM has no Android Os.lstat. Supply the host filesystem's actual link count.
                int links = (int) Files.getAttribute(target.toPath(), "unix:nlink");
                LocalStoragePlugin.writeChunkToFile(target, chunk, true, links);
            } else {
                LocalStoragePlugin.writeChunkToFile(target, chunk, false);
            }

            assertEquals(original, Files.readString(shared.toPath()));
            assertEquals(append ? original + "end" : "end", Files.readString(target.toPath()));
            assertFalse(Files.isSameFile(target.toPath(), shared.toPath()));
            assertEquals(1, Files.getAttribute(target.toPath(), "unix:nlink"));
        }
    }

    @Test
    public void failedSessionStartLeavesCallerSoundtrackIntact() throws IOException {
        File soundtrack = folder.newFile("invalid.wav");
        byte[] invalid = "not a WAV".getBytes(StandardCharsets.US_ASCII);
        Files.write(soundtrack.toPath(), invalid);
        File output = new File(folder.getRoot(), "video.mp4");
        Path staging = exporter.prepareStagingDirectory(folder.getRoot());
        var session = new VideoExportPlugin.Session(staging, output, soundtrack, 2, 2, 30);
        assertThrows(IOException.class, () -> session.start(500_000));
        assertArrayEquals(invalid, Files.readAllBytes(soundtrack.toPath()));
        assertFalse(output.exists());
        assertEquals(Set.of(soundtrack, staging.toFile()), Set.of(folder.getRoot().listFiles()));
        assertEquals(0, staging.toFile().list().length);
    }

    private static byte[] stereoWave() {
        // One stereo PCM16 sample.
        return ByteBuffer.allocate(48).order(ByteOrder.LITTLE_ENDIAN)
            .put("RIFF".getBytes(StandardCharsets.US_ASCII)).putInt(40)
            .put("WAVEfmt ".getBytes(StandardCharsets.US_ASCII)).putInt(16)
            .putShort((short) 1).putShort((short) 2).putInt(48000).putInt(192000).putShort((short) 4).putShort((short) 16)
            .put("data".getBytes(StandardCharsets.US_ASCII)).putInt(4).putInt(0).array();
    }

    @Test
    public void codecFailureRestoresOnlyAnUnoccupiedSoundtrackPath() throws IOException {
        byte[] wav = stereoWave();
        Path source = folder.newFile("soundtrack.wav").toPath();
        File output = new File(folder.getRoot(), "video.mp4");
        Path staging = exporter.prepareStagingDirectory(folder.getRoot());
        for (boolean replaced : new boolean[] {false, true}) {
            Files.write(source, wav);
            var session = new VideoExportPlugin.Session(staging, output, source.toFile(), 2, 2, 30) {
                @Override
                void startCodecs(int bitrate) throws IOException {
                    assertFalse(Files.exists(source));
                    if (replaced) Files.writeString(source, "next export");
                    throw new IOException("codec failed");
                }
            };
            assertEquals("codec failed", assertThrows(IOException.class, () -> session.start(500_000)).getMessage());
            if (replaced) assertEquals("next export", Files.readString(source));
            else assertArrayEquals(wav, Files.readAllBytes(source));
            assertEquals(0, staging.toFile().list().length);
        }
    }

    @Test
    public void startedSessionOwnsOnlyItsStagedSoundtrack() throws Exception {
        byte[] wav = stereoWave();
        File soundtrack = folder.newFile("temporary.WAV");
        File output = new File(folder.getRoot(), "video.mp4");
        Path staging = exporter.prepareStagingDirectory(folder.getRoot());
        for (boolean finish : new boolean[] {false, true}) {
            Files.write(soundtrack.toPath(), wav);
            var session = new VideoExportPlugin.Session(staging, output, soundtrack, 2, 2, 30) {
                // Run the actual staging and WAV reader without Android's codecs or muxer on the local JVM.
                @Override
                void startCodecs(int bitrate) {}
            };
            session.start(500_000);
            assertFalse(soundtrack.exists());
            assertFalse(session.uses(soundtrack));
            File[] staged = staging.toFile().listFiles((dir, name) -> name.endsWith(".soundtrack.WAV"));
            assertEquals(1, staged.length);
            assertTrue(session.uses(staged[0]));
            assertArrayEquals(wav, Files.readAllBytes(staged[0].toPath()));
            Files.writeString(soundtrack.toPath(), "next export");
            if (finish) {
                simulateFinalDrain(session, staging);
                session.close();
                assertEquals("replacement", Files.readString(output.toPath()));
            } else {
                session.abort();
                assertFalse(output.exists());
            }
            assertEquals("next export", Files.readString(soundtrack.toPath()));
            assertEquals(0, staging.toFile().list().length);
        }
    }

    @Test
    public void abortedReexportPreservesPreviousVideoAndRemovesPartialFile() throws IOException {
        File output = folder.newFile("video.mp4");
        byte[] original = "previous video".getBytes(StandardCharsets.US_ASCII);
        Files.write(output.toPath(), original);
        Path staging = exporter.prepareStagingDirectory(folder.getRoot());
        var session = new VideoExportPlugin.Session(staging, output, null, 2, 2, 30);
        try {
            // Stand in for MediaMuxer on the local JVM, with an incomplete file already on disk.
            File[] parts = staging.toFile().listFiles((dir, name) -> name.endsWith(".part.mp4"));
            assertEquals(1, parts.length);
            assertTrue(session.uses(output));
            assertTrue(session.uses(parts[0]));
            Files.writeString(parts[0].toPath(), "partial");
            assertArrayEquals(original, Files.readAllBytes(output.toPath()));
            assertThrows(IOException.class, session::finish);
        } finally {
            session.abort();
        }
        assertArrayEquals(original, Files.readAllBytes(output.toPath()));
        assertEquals(Set.of(output, staging.toFile()), Set.of(folder.getRoot().listFiles()));
        assertEquals(0, staging.toFile().list().length);
    }

    @Test
    public void idleExportSweepsOnlyItsStagingDirectory() throws IOException {
        File output = folder.newFile("video.mp4");
        Files.writeString(output.toPath(), "previous video");
        File other = folder.newFile("user.part.mp4");
        Path staging = folder.newFolder(".video-export-staging").toPath();
        Path orphan = Files.writeString(staging.resolve("crashed.part.mp4"), "abandoned");
        Path orphanAudio = Files.writeString(staging.resolve("crashed.soundtrack.wav"), "abandoned audio");
        Path nested = Files.createDirectories(staging.resolve("nested"));
        Files.createSymbolicLink(nested.resolve("link"), output.toPath());
        assertEquals(staging, exporter.prepareStagingDirectory(folder.getRoot()));
        try (var session = new VideoExportPlugin.Session(staging, output, null, 2, 2, 30)) {
            assertFalse(Files.exists(orphan));
            assertFalse(Files.exists(orphanAudio));
            assertFalse(Files.exists(nested));
            assertTrue(other.isFile());
            assertEquals("previous video", Files.readString(output.toPath()));
            File[] parts = staging.toFile().listFiles();
            assertEquals(1, parts.length);
            assertTrue(parts[0].getName().endsWith(".part.mp4"));
            assertTrue(session.uses(parts[0]));
        }
        assertEquals(0, staging.toFile().list().length);
    }

    @Test
    public void stagingCannotBeRedirectedOrUsedForExportInputsAndOutputs() throws IOException {
        File userDir = folder.newFolder("user");
        File output = new File(userDir, "video.mp4");
        Files.writeString(output.toPath(), "previous video");
        Path link = Files.createSymbolicLink(folder.getRoot().toPath().resolve(".video-export-staging"), userDir.toPath());
        assertThrows(IOException.class, () -> exporter.prepareStagingDirectory(folder.getRoot()));
        assertEquals("previous video", Files.readString(output.toPath()));
        Files.delete(link);
        Path staging = exporter.prepareStagingDirectory(folder.getRoot());
        File reserved = staging.resolve("nested/video.mp4").toFile();
        assertThrows(IOException.class, () -> new VideoExportPlugin.Session(staging, reserved, null, 2, 2, 30));
        assertThrows(IOException.class, () -> new VideoExportPlugin.Session(staging, output, reserved, 2, 2, 30));
        assertThrows(IOException.class, () -> new VideoExportPlugin.Session(staging, output, output, 2, 2, 30));
        assertThrows(IOException.class, () -> new VideoExportPlugin.Session(staging, userDir, output, 2, 2, 30));
        assertThrows(IOException.class, () -> new VideoExportPlugin.Session(staging, output, userDir, 2, 2, 30));
        assertEquals("previous video", Files.readString(output.toPath()));
        assertEquals(0, staging.toFile().list().length);
    }

    private static Path simulateFinalDrain(VideoExportPlugin.Session session, Path staging) throws Exception {
        // Stand in for a drained MediaMuxer on the local JVM.
        Field finished = VideoExportPlugin.Session.class.getDeclaredField("finished");
        finished.setAccessible(true);
        finished.setBoolean(session, true);
        File[] parts = staging.toFile().listFiles((dir, name) -> name.endsWith(".part.mp4"));
        assertEquals(1, parts.length);
        return Files.writeString(parts[0].toPath(), "replacement");
    }

    @Test
    public void cancellationAfterFinalDrainPreventsPublication() throws Exception {
        File output = folder.newFile("video.mp4");
        Files.writeString(output.toPath(), "previous video");
        Path staging = exporter.prepareStagingDirectory(folder.getRoot());
        var session = new VideoExportPlugin.Session(staging, output, null, 2, 2, 30);
        Path part = simulateFinalDrain(session, staging);
        session.markCancelled();
        assertEquals("Video export cancelled", assertThrows(IOException.class, session::close).getMessage());
        assertFalse(Files.exists(part));
        assertEquals("previous video", Files.readString(output.toPath()));
    }

    @Test
    public void completedExportReplacesNestedOutputFromSandboxStaging() throws Exception {
        File output = new File(folder.newFolder("rides"), "video.mp4");
        Files.writeString(output.toPath(), "previous video");
        Path staging = exporter.prepareStagingDirectory(folder.getRoot());
        try (var session = new VideoExportPlugin.Session(staging, output, null, 2, 2, 30)) {
            assertEquals("rides/video.mp4", session.path);
            simulateFinalDrain(session, staging);
        }
        assertEquals("replacement", Files.readString(output.toPath()));
        assertEquals(0, staging.toFile().list().length);
    }

    @Test
    public void videoInputIncludesPaddingButNeverExceedsCapacity() throws IOException {
        int padded = 1088 * (1920 + 960);
        for (int pixelStride : new int[] {1, 2}) {
            int row = 540 * pixelStride;
            int stride = 544 * pixelStride;
            int lastByte = padded - (stride - row);
            for (int capacity : new int[] {0, padded + 4096, padded, padded - 1, lastByte}) {
                assertEquals(capacity == 0 ? padded : Math.min(padded, capacity),
                    VideoExportPlugin.yuvInputBufferSize(1080, 1920, 1088, 1920, stride, stride, pixelStride, capacity));
            }
            assertThrows(IOException.class, () -> VideoExportPlugin.yuvInputBufferSize(
                1080, 1920, 1088, 1920, stride, stride, pixelStride, lastByte - 1));
        }
    }

    @Test
    public void videoInputAccountsForSlicePaddingAndDistinctPlanarStrides() throws IOException {
        int lastByte = 1088 * 1921 + 544 * 961 + 560 * 959 + 540;
        assertEquals(lastByte, VideoExportPlugin.yuvInputBufferSize(1080, 1920, 1088, 1921, 544, 560, 1, lastByte));
        assertEquals(1088 * 1921 + (544 + 560) * 961,
            VideoExportPlugin.yuvInputBufferSize(1080, 1920, 1088, 1921, 544, 560, 1, 0));
        assertThrows(IOException.class, () -> VideoExportPlugin.yuvInputBufferSize(
            1080, 1920, 1088, 1921, 544, 560, 1, lastByte - 1));
        assertThrows(IOException.class, () -> VideoExportPlugin.yuvInputBufferSize(
            1080, 1920, 1088, 1920, 1088, 1088, 3, 0));
    }

    // Android's local JVM stubs have no SharedPreferences implementation. Keep the preference
    // values across FileBatches instances, including the progress written after the Activity saved.
    private final Map<String, Object> stored = new HashMap<>();
    private final SharedPreferences progress = (SharedPreferences) Proxy.newProxyInstance(
        getClass().getClassLoader(), new Class<?>[] {SharedPreferences.class, SharedPreferences.Editor.class},
        (proxy, method, args) -> {
            switch (method.getName()) {
                case "getInt", "getString": return stored.getOrDefault(args[0], args[1]);
                case "contains": return stored.containsKey(args[0]);
                case "edit": return proxy;
                case "clear": stored.clear(); return proxy;
                case "putInt", "putString": stored.put((String) args[0], args[1]); return proxy;
                case "remove": stored.remove(args[0]); return proxy;
                case "apply": return null;
                case "commit": return true;
                default: throw new AssertionError(method);
            }
        });

    @Test
    public void savedActivityStateContainsOnlyBoundedBatchIds() {
        var batches = new IncomingFilePlugin.FileBatches();
        var ids = new ArrayList<String>();
        String large = "content://rides/" + "a".repeat(32_768);
        stored.put("stale", 1);
        for (int i = 0; i < 33; i++) {
            String id = MainActivity.newFileBatchId();
            ids.add(id);
            batches.register(id, List.of(large + i + ".zip"));
        }
        // This is the entire file payload passed to Bundle.putStringArrayList.
        ArrayList<String> saved = batches.save(progress);
        assertEquals(ids.subList(0, 32), saved);
        assertTrue(saved.stream().allMatch(id -> id.matches("[a-zA-Z0-9_-]{22}")));
        assertFalse(stored.containsKey("stale"));
        var restarted = new IncomingFilePlugin.FileBatches();
        assertTrue(restarted.restore(ids.get(32), progress).isEmpty());
        for (int i = 0; i < saved.size(); i++) {
            assertEquals(List.of(large + i + ".zip"), restarted.restore(saved.get(i), progress));
        }
        // The saved-state limit does not discard the next queued share in this process.
        batches.finish(ids.get(0), large + "0.zip", progress);
        assertEquals(ids.subList(1, 33), batches.save(progress));
        assertEquals(List.of(large + "32.zip"), restarted.restore(ids.get(32), progress));
    }

    @Test
    public void recreationDoesNotRequeueAnActiveOrJustCompletedBatch() {
        var batches = new IncomingFilePlugin.FileBatches();
        var files = List.of("content://rides/large.zip", "file:///rides/next.gpx");
        assertEquals(files, batches.register("batch", files));
        var saved = batches.save(progress);
        assertTrue(batches.hasActive());
        assertTrue(batches.restore(saved.get(0), progress).isEmpty());
        batches.finish("batch", files.get(0), progress);
        batches.finish("batch", files.get(1), progress);
        assertFalse(batches.hasActive());
        // The worker can finish after onSaveInstanceState but before the new Activity loads.
        assertTrue(batches.restore(saved.get(0), progress).isEmpty());
        assertTrue(batches.save(progress).isEmpty());
        assertEquals(files, batches.register("new-intent", files));
    }

    @Test
    public void laterIntentsKeepEarlierUnfinishedFilesInTheSavedState() {
        var batches = new IncomingFilePlugin.FileBatches();
        String first = "content://rides/first.zip";
        String second = "file:///rides/next.gpx";
        batches.register("first", List.of(first));
        batches.register("second", List.of(second));
        var saved = batches.save(progress);
        assertEquals(List.of("first", "second"), saved);
        batches.finish("first", first, progress);
        var restarted = new IncomingFilePlugin.FileBatches();
        assertTrue(restarted.restore(saved.get(0), progress).isEmpty());
        assertEquals(List.of(second), restarted.restore(saved.get(1), progress));
        assertEquals(List.of("second"), batches.save(progress));
        assertTrue(batches.hasActive());
    }

    @Test
    public void completedBatchHasNothingToRestoreInANewProcess() {
        var batches = new IncomingFilePlugin.FileBatches();
        String file = "content://rides/ride.fit";
        batches.register("batch", List.of(file));
        var saved = batches.save(progress);
        batches.finish("batch", file, progress);
        assertTrue(stored.isEmpty());
        var restarted = new IncomingFilePlugin.FileBatches();
        assertTrue(restarted.restore(saved.get(0), progress).isEmpty());
        assertFalse(restarted.hasActive());
    }

    @Test
    public void processRestartResumesOnlyUnfinishedUrisInOrder() {
        var batches = new IncomingFilePlugin.FileBatches();
        String first = "content://rides/first.fit";
        String second = "content://rides/large.zip";
        String third = "file:///rides/third.gpx";
        assertEquals(List.of(first, second, third), batches.register("batch", List.of(first, second, second, third)));
        batches.finish("batch", first, progress);
        var saved = batches.save(progress);
        assertFalse(stored.containsValue(first));
        var restarted = new IncomingFilePlugin.FileBatches();
        assertEquals(List.of(second, third), restarted.restore(saved.get(0), progress));
        // A second process death can occur before Android rewrites the saved Bundle.
        restarted.finish("batch", second, progress);
        assertFalse(stored.containsValue(second));
        assertTrue(restarted.restore(saved.get(0), progress).isEmpty());
        var again = new IncomingFilePlugin.FileBatches();
        assertEquals(List.of(third), again.restore(saved.get(0), progress));
        assertEquals(saved, again.save(progress));
    }

    @Test
    public void staleSnapshotSkipsConsumedAndJustPublishedFilesButNotPartialCopies() throws IOException {
        var files = List.of("content://rides/first.fit", "file:///rides/second.gpx", "content://rides/third.zip");
        var batches = new IncomingFilePlugin.FileBatches();
        batches.register("batch", files);
        var saved = batches.save(progress);
        batches.finish("batch", files.get(0), progress);
        File dir = folder.newFolder();
        // The first file was already consumed, the second published just before process death.
        var restarted = new IncomingFilePlugin.FileBatches();
        var remaining = restarted.restore(saved.get(0), progress);
        assertEquals(files.subList(1, 3), remaining);
        String id = IncomingFilePlugin.stagingId("batch", files.get(1));
        Files.writeString(dir.toPath().resolve(id + ".part"), "partial");
        assertFalse(IncomingFilePlugin.isPublished(dir, "batch", remaining.get(0)));
        assertNull(IncomingFilePlugin.copyIncomingFile(new ByteArrayInputStream("<gpx/>".getBytes(StandardCharsets.UTF_8)),
            dir, "second.gpx", id));
        assertTrue(IncomingFilePlugin.isPublished(dir, "batch", remaining.get(0)));
        assertFalse(IncomingFilePlugin.isPublished(dir, "new-intent", remaining.get(0)));
    }

    private static String format(String xml) {
        byte[] header = xml.getBytes(StandardCharsets.UTF_8);
        return IncomingFilePlugin.detectFormatExtension(header, header.length);
    }

    private void checkStagedXml(String xml, String extension) throws IOException {
        File dir = folder.newFolder();
        byte[] data = xml.getBytes(StandardCharsets.UTF_8);
        String refusal = IncomingFilePlugin.copyIncomingFile(new ByteArrayInputStream(data), dir, "ride", "test-id");
        File[] entries = dir.listFiles();
        if (extension == null) {
            assertEquals("unsupported", refusal);
            assertEquals(0, entries.length);
        } else {
            assertNull(refusal);
            assertEquals(1, entries.length);
            assertTrue(entries[0].getName().endsWith("__ride." + extension));
            assertArrayEquals(data, Files.readAllBytes(entries[0].toPath()));
        }
    }

    @Test
    public void streamsPastLongXmlCommentsAndDiscardsUnsupportedParts() throws IOException {
        // Split the closing "-->" between the first two 64 KiB chunks after the header.
        String comment = "<!--" + "x".repeat(4096 + 64 * 1024 - 6);
        checkStagedXml(comment + "--><gpx/>", "gpx");
        checkStagedXml(comment + "--><ns:TrainingCenterDatabase/>", "tcx");
        checkStagedXml(comment + "--><kml><gpx/></kml>", null);
        checkStagedXml(comment, null);
    }

    @Test
    public void streamsProcessingInstructionsDoctypesAndSplitRootNames() throws IOException {
        checkStagedXml("<?style " + "x".repeat(4087) + "?><gpx/>", "gpx");
        checkStagedXml("<!DOCTYPE gpx [<!ENTITY value '" + "]>".repeat(40_000) + "'>]><gpx/>", "gpx");
        checkStagedXml("<!DOCTYPE gpx [<!-- ]> --><?note ]> ?>]><gpx/>", "gpx");
        checkStagedXml(" ".repeat(4090) + "<ns:TrainingCenterDatabase/>", "tcx");
        checkStagedXml(" ".repeat(4094) + "<活动:gpx/>", "gpx");
        checkStagedXml(" ".repeat(4092) + "<gpxExtra/>", null);
    }

    @Test
    public void onlyXmlRootLocalNameDeterminesActivityFormat() {
        assertEquals("gpx", format("<ns0:gpx xmlns:ns0='urn:test'>"));
        assertEquals("tcx", format("<tcx:TrainingCenterDatabase>"));
        assertEquals("gpx", format("\uFEFF \n<?xml version='1.0'?><?style a?> <!-- <TrainingCenterDatabase> -->"
            + "<!DOCTYPE ns:gpx [<!ELEMENT ns:gpx ANY><!ENTITY t ']>'>]>\n<ns:GPX/>"));
        assertEquals("tcx", format("<!DOCTYPE TrainingCenterDatabase SYSTEM 'activity.dtd'><TrainingCenterDatabase/>"));
        assertEquals("gpx", format("<a·1:gpx/>"));
        for (String invalid : new String[] {"<html><gpx/></html>", "<!-- <gpx> --><kml/>", "<gpxExtra/>",
            "<kml><TrainingCenterDatabase/></kml>", "<1:gpx/>", "<:gpx/>", "<x:y:gpx/>", "<!-- <gpx>",
            "<·:gpx/>", "<\u00a0:gpx/>", "<?style!bad?><gpx/>", "<!DOCTYPE><gpx/>", "<gpx/bad>"}) {
            assertNull(invalid, format(invalid));
        }
    }

    @Test
    public void restoredLinksKeepEscapesAndRejectInvalidPaths() {
        String saved = "/rides/a%20b?q=a+b&tab=map#lap";
        assertEquals(saved, MainActivity.normalizeRestoredAppPath(saved));
        for (String path : new String[] {null, "", "home", "//other", "/%61pi/v1", "/%2e%2e/rides", "/%FF", "/%ZZ"}) {
            assertNull(MainActivity.normalizeRestoredAppPath(path));
        }
    }

    @Test
    public void appLinksKeepTheRouteQueryAndFragment() {
        assertEquals("/activities/42?tab=map&units=km#lap",
            MainActivity.appLinkPath("VeloTrace://OPEN?path=%2Factivities%2F42%3Ftab%3Dmap%26units%3Dkm%23lap"));
        assertEquals("/rides/a%20b?q=a+b", MainActivity.appLinkPath("velotrace://open?x=1&path=/rides/a%2520b%3Fq=a%2Bb"));
        assertEquals("/rides/42", MainActivity.appLinkPath("velotrace://open?path=/rides/./42"));
        assertEquals("/rides//42", MainActivity.appLinkPath("velotrace://open?path=/%252e/rides//42"));
        assertEquals("/rides/%E9%9B%AA?text=%22foo%22",
            MainActivity.appLinkPath("velotrace://open?path=/rides/%E9%9B%AA%3Ftext=%22foo%22"));
        assertEquals("/foo%20bar?q=a%20b", MainActivity.appLinkPath("velotrace://open?path=/foo+bar%3Fq%3Da+b"));
        assertEquals("/", MainActivity.appLinkPath("velotrace://open?path=/"));
    }

    @Test
    public void appLinksRejectInvalidAuthorityAndUnsafePaths() {
        for (String url : new String[] {"https://open?path=/home", "velotrace://elsewhere?path=/home",
            "velotrace://open:443?path=/home", "velotrace://user@open?path=/home", "velotrace://open?other=/"}) {
            assertNull(url, MainActivity.appLinkPath(url));
        }
        for (String path : new String[] {"", "home", "//evil", "/%252Fevil", "/%5Cevil", "/a%255Cb", "/%00",
            "/%0A", "/%257F", "/%25ZZ", "/%25FF", "/../home", "/a/%252E%252E/b", "/a..b",
            "/api", "/API/v1", "/%2561pi", "/api%252Fv1", "/%252e/API", "/%252E%252Fapi/users",
            "/%25252e/api", "/%25252e%25252e/api", "/.//evil", "/%252e//evil", "/api%253Ffoo", "/api%2523bar"}) {
            assertNull(path, MainActivity.appLinkPath("velotrace://open?path=" + path));
        }
    }
}
