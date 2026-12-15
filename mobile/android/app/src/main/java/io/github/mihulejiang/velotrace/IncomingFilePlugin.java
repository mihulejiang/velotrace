package io.github.mihulejiang.velotrace;

import android.content.ContentResolver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.provider.OpenableColumns;
import android.util.Base64;
import android.util.Log;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.lang.ref.WeakReference;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.Comparator;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Receives `.fit`/`.gpx`/`.tcx`/`.gz`/`.zip` files via Android `ACTION_VIEW` / `ACTION_SEND` intents
 * (`content://` and `file://` URIs), validates extension and magic bytes via `ContentResolver`,
 * stream-copies into app-private `filesDir/velotrace/incoming/` (up to 500 MiB), and exposes the
 * exact same `IncomingFile` JS contract as iOS `IncomingFilePlugin.swift` (`nativePath` for zero-base64
 * binary reads of large archives, plus inline `dataBase64` for small files).
 */
@CapacitorPlugin(name = "IncomingFile")
public class IncomingFilePlugin extends Plugin {

    private static final long MAX_FILE_BYTES = 500L * 1024L * 1024L;
    private static final long INLINE_BASE64_MAX_BYTES = 4L * 1024L * 1024L;
    private static final long STALE_PART_MAX_AGE_MS = 10L * 60L * 1000L;
    private static final int STREAM_CHUNK_BYTES = 64 * 1024;
    private static final int MAX_PENDING_NOTICES = 32;
    private static final Set<String> ALLOWED_EXTENSIONS = new HashSet<>(Arrays.asList("fit", "gpx", "tcx", "gz", "zip"));
    private static final Object STORE_LOCK = new Object();
    private static final ExecutorService IO_EXECUTOR = Executors.newSingleThreadExecutor();
    private static final FileBatches IN_FLIGHT_BATCHES = new FileBatches();
    private static final int MAX_SAVED_BATCHES = 32;
    private static final String BATCH_MANIFESTS = "velotrace_incoming_manifests";
    private static final String BATCH_PROGRESS = "velotrace_incoming_progress";
    private static volatile WeakReference<IncomingFilePlugin> activeInstance = new WeakReference<>(null);
    /** Files refused since the last `getPending`, reported once so the user learns why nothing was imported. */
    private static final List<JSObject> REJECTED = new ArrayList<>();
    /** A file without a readable payload goes through the JS per-file error handler. */
    private static final List<JSObject> FAILED_STAGING = new ArrayList<>();
    private final ExecutorService drainExecutor = Executors.newSingleThreadExecutor();

    @Override
    public void load() {
        super.load();
        activeInstance = new WeakReference<>(this);
        final Context appContext = getContext().getApplicationContext();
        // Check before queuing: restoration may register work behind this cleanup before it runs.
        if (!IN_FLIGHT_BATCHES.hasActive()) {
            IO_EXECUTOR.execute(() -> cleanupStaleParts(appContext, true));
        }
    }

    @Override
    protected synchronized void handleOnDestroy() {
        IncomingFilePlugin current = activeInstance.get();
        if (current == this) {
            activeInstance = new WeakReference<>(null);
        }
        drainExecutor.shutdown();
        super.handleOnDestroy();
    }

    private synchronized void submitDrain(PluginCall call, Runnable task) {
        if (drainExecutor.isShutdown()) {
            call.reject("Incoming file plugin shut down");
            return;
        }
        drainExecutor.execute(task);
    }

    static final class FileBatches {
        private final Map<String, LinkedHashSet<String>> pending = new LinkedHashMap<>();

        synchronized List<String> register(String id, List<String> uris) {
            if (id == null || uris == null || uris.isEmpty() || pending.containsKey(id)) {
                return Collections.emptyList();
            }
            LinkedHashSet<String> files = new LinkedHashSet<>(uris);
            pending.put(id, files);
            return new ArrayList<>(files);
        }

        synchronized boolean hasActive() {
            return pending.values().stream().anyMatch(files -> !files.isEmpty());
        }

        // Only the first URI of a batch can be published with its cursor still outstanding.
        // This also covers a drain that runs before the worker reconciles a restored batch.
        synchronized Set<String> uncommittedFileIds() {
            Set<String> ids = new HashSet<>();
            pending.forEach((id, files) -> {
                if (!files.isEmpty()) ids.add(stagingId(id, files.iterator().next()));
            });
            return ids;
        }

        // A length in UTF-16 code units leaves the URI itself intact, including colons and newlines.
        private static String encodeManifest(Set<String> files) {
            StringBuilder encoded = new StringBuilder();
            for (String uri : files) encoded.append(uri.length()).append(':').append(uri);
            return encoded.toString();
        }

        private static List<String> decodeManifest(String encoded) {
            List<String> files = new ArrayList<>();
            int start = 0;
            while (start < encoded.length()) {
                int colon = encoded.indexOf(':', start);
                if (colon < 0) return Collections.emptyList();
                long length = 0;
                for (int i = start; i < colon; i++) {
                    int digit = encoded.charAt(i) - '0';
                    if (digit < 0 || digit > 9) return Collections.emptyList();
                    length = length * 10 + digit;
                    if (length > encoded.length() - colon - 1) return Collections.emptyList();
                }
                if (length == 0) return Collections.emptyList();
                start = colon + 1 + (int) length;
                files.add(encoded.substring(colon + 1, start));
            }
            return files;
        }

        synchronized ArrayList<String> save(SharedPreferences manifests, SharedPreferences progress) {
            ArrayList<String> ids = new ArrayList<>();
            SharedPreferences.Editor cursors = progress.edit().clear();
            SharedPreferences.Editor updates = manifests.edit();
            boolean changed = false;
            for (String id : manifests.getAll().keySet()) {
                if (!pending.containsKey(id)) {
                    updates.remove(id);
                    changed = true;
                }
            }
            for (var batch : pending.entrySet()) {
                if (batch.getValue().isEmpty()) continue;
                String id = batch.getKey();
                if (!manifests.contains(id)) {
                    updates.putString(id, encodeManifest(batch.getValue()));
                    changed = true;
                }
                cursors.putInt(id, batch.getValue().size());
                ids.add(id);
                if (ids.size() == MAX_SAVED_BATCHES) break;
            }
            if (changed) updates.apply();
            cursors.apply();
            return ids;
        }

        synchronized List<String> restore(String id, SharedPreferences manifests, SharedPreferences progress) {
            if (id == null || pending.containsKey(id)) return Collections.emptyList();
            int remaining = progress.getInt(id, 0);
            String manifest = manifests.getString(id, null);
            if (remaining <= 0 || manifest == null) return Collections.emptyList();
            List<String> uris = decodeManifest(manifest);
            if (remaining > uris.size()) return Collections.emptyList();
            return register(id, uris.subList(uris.size() - remaining, uris.size()));
        }

        void finish(String id, String uri, SharedPreferences manifests, SharedPreferences progress) {
            int remaining;
            boolean persisted;
            synchronized (this) {
                LinkedHashSet<String> files = pending.get(id);
                files.remove(uri);
                remaining = files.size();
                persisted = progress.contains(id);
            }
            // Keep the ID registered until commit so a concurrent Activity recreation cannot requeue it.
            if (persisted) {
                SharedPreferences.Editor editor = progress.edit();
                if (remaining == 0) editor.remove(id);
                else editor.putInt(id, remaining);
                if (!editor.commit()) Log.w("IncomingFile", "Could not save incoming file progress");
                if (remaining == 0) manifests.edit().remove(id).apply();
            }
            if (remaining == 0) {
                synchronized (this) {
                    pending.remove(id);
                }
            }
        }
    }

    private static SharedPreferences batchManifests(Context context) {
        return context.getApplicationContext().getSharedPreferences(BATCH_MANIFESTS, Context.MODE_PRIVATE);
    }

    private static SharedPreferences batchProgress(Context context) {
        return context.getApplicationContext().getSharedPreferences(BATCH_PROGRESS, Context.MODE_PRIVATE);
    }

    static ArrayList<String> saveBatchIds(Context context) {
        return IN_FLIGHT_BATCHES.save(batchManifests(context), batchProgress(context));
    }

    static void enqueueFromIntent(Context context, Intent intent, String batchId) {
        enqueue(context, intent, batchId, IN_FLIGHT_BATCHES.register(batchId, extractIncomingUris(intent)), false);
    }

    static void resumeIfProcessRecreated(Context context, Intent intent, String batchId) {
        List<String> remaining = IN_FLIGHT_BATCHES.restore(batchId, batchManifests(context), batchProgress(context));
        enqueue(context, intent, batchId, remaining, true);
    }

    private static List<String> extractIncomingUris(Intent intent) {
        if (intent == null) return Collections.emptyList();
        String action = intent.getAction();

        List<Uri> uris = new ArrayList<>();
        if (Intent.ACTION_VIEW.equals(action)) {
            Uri data = intent.getData();
            if (data != null) {
                uris.add(data);
            }
        } else if (Intent.ACTION_SEND.equals(action)) {
            Uri stream = getSingleStreamUri(intent);
            if (stream != null) {
                uris.add(stream);
            }
        } else if (Intent.ACTION_SEND_MULTIPLE.equals(action)) {
            uris.addAll(getMultipleStreamUris(intent));
        }

        // Deep links go to Capacitor App, never to the file import queue.
        uris.removeIf(uri -> uri == null ||
            (!ContentResolver.SCHEME_CONTENT.equalsIgnoreCase(uri.getScheme()) &&
             !ContentResolver.SCHEME_FILE.equalsIgnoreCase(uri.getScheme())));
        List<String> files = new ArrayList<>();
        for (Uri uri : uris) files.add(uri.normalizeScheme().toString());
        return files;
    }

    private static void enqueue(Context context, Intent intent, String batchId, List<String> uris, boolean restored) {
        if (uris.isEmpty()) return;

        final Context appContext = context.getApplicationContext();
        final boolean persistableGrant = intent != null &&
            (intent.getFlags() & Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION) != 0;
        if (persistableGrant) {
            ContentResolver resolver = appContext.getContentResolver();
            for (String value : uris) {
                Uri uri = Uri.parse(value);
                if (!ContentResolver.SCHEME_CONTENT.equals(uri.getScheme())) continue;
                try {
                    resolver.takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION);
                } catch (SecurityException ignored) {
                    // Temporary grant remains valid for the lifetime of the Activity.
                }
            }
        }

        // Offload ContentResolver streaming copy onto a single background worker to avoid ANR on large ZIPs.
        IO_EXECUTOR.execute(() -> {
            cleanupStaleParts(appContext, false);
            SharedPreferences manifests = batchManifests(appContext);
            SharedPreferences progress = batchProgress(appContext);
            // A kill between publishing and committing progress can leave the first URI already staged.
            int completed = restored && isPublished(incomingDir(appContext), batchId, uris.get(0)) ? 1 : 0;
            int stagedCount = completed;
            for (int i = 0; i < uris.size(); i++) {
                String uri = uris.get(i);
                try {
                    if (i >= completed && stageUri(appContext, Uri.parse(uri), stagingId(batchId, uri))) {
                        stagedCount += 1;
                    }
                } finally {
                    synchronized (STORE_LOCK) {
                        IN_FLIGHT_BATCHES.finish(batchId, uri, manifests, progress);
                    }
                }
            }

            // A batch with only refusals or I/O failures still needs a JS drain.
            IncomingFilePlugin plugin = activeInstance.get();
            if (plugin != null) {
                JSObject payload = new JSObject();
                payload.put("count", Math.max(1, stagedCount));
                plugin.notifyListeners("incomingFilesAvailable", payload, true);
            }
        });
    }

    static String stagingId(String batchId, String uri) {
        return UUID.nameUUIDFromBytes((batchId + ":" + uri).getBytes(StandardCharsets.UTF_8)).toString();
    }

    static boolean isPublished(File dir, String batchId, String uri) {
        String prefix = stagingId(batchId, uri) + "__";
        File[] published = dir.listFiles(file -> file.isFile() && file.getName().startsWith(prefix));
        return published != null && published.length > 0;
    }

    private static void cleanupStaleParts(Context context, boolean removeAll) {
        synchronized (STORE_LOCK) {
            try {
                File dir = incomingDir(context);
                File[] listed = dir.listFiles();
                if (listed == null) {
                    return;
                }
                long cutoff = System.currentTimeMillis() - STALE_PART_MAX_AGE_MS;
                for (File file : listed) {
                    if (file.isFile() && file.getName().endsWith(".part")) {
                        if (removeAll || file.lastModified() < cutoff) {
                            file.delete();
                        }
                    }
                }
            } catch (Exception ignored) {
                // Best-effort cleanup of abandoned staging files.
            }
        }
    }

    @SuppressWarnings("deprecation")
    private static Uri getSingleStreamUri(Intent intent) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            return intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri.class);
        }
        return intent.getParcelableExtra(Intent.EXTRA_STREAM);
    }

    @SuppressWarnings("deprecation")
    private static List<Uri> getMultipleStreamUris(Intent intent) {
        ArrayList<Uri> list;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            list = intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM, Uri.class);
        } else {
            list = intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM);
        }
        return list != null ? list : new ArrayList<>();
    }

    private static File incomingDir(Context context) {
        return new File(context.getFilesDir(), "velotrace/incoming");
    }

    private static String resolveDisplayName(ContentResolver resolver, Uri uri) {
        String name = null;
        if (ContentResolver.SCHEME_CONTENT.equals(uri.getScheme())) {
            try (Cursor cursor = resolver.query(uri, new String[] { OpenableColumns.DISPLAY_NAME }, null, null, null)) {
                if (cursor != null && cursor.moveToFirst()) {
                    int idx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                    if (idx >= 0) {
                        name = cursor.getString(idx);
                    }
                }
            } catch (Exception ignored) {
                // Fall back to URI segment.
            }
        }
        if (name == null || name.isEmpty()) {
            String segment = uri.getLastPathSegment();
            if (segment != null) {
                int slash = segment.lastIndexOf('/');
                name = slash >= 0 ? segment.substring(slash + 1) : segment;
            }
        }
        return name != null ? name : "activity";
    }

    private static String extractExtension(String filename) {
        int dot = filename.lastIndexOf('.');
        return dot >= 0 ? filename.substring(dot + 1).toLowerCase(Locale.ROOT) : "";
    }

    private enum Format {
        ZIP, FIT, GZ, GPX, TCX, UNSUPPORTED, NEED_MORE;

        String extension() {
            return this == UNSUPPORTED || this == NEED_MORE ? null : name().toLowerCase(Locale.ROOT);
        }
    }

    static String detectFormatExtension(byte[] header, int headerLen) {
        return detectFormat(header, headerLen, new XmlRootScanner()).extension();
    }

    private static Format detectFormat(byte[] header, int headerLen, XmlRootScanner xml) {
        if (headerLen >= 4
            && (header[0] & 0xFF) == 0x50
            && (header[1] & 0xFF) == 0x4B
            && (((header[2] & 0xFF) == 0x03 && (header[3] & 0xFF) == 0x04)
                || ((header[2] & 0xFF) == 0x05 && (header[3] & 0xFF) == 0x06)
                || ((header[2] & 0xFF) == 0x07 && (header[3] & 0xFF) == 0x08))) {
            return Format.ZIP;
        }
        if (headerLen >= 14) {
            int hdrSize = header[0] & 0xFF;
            if (hdrSize >= 12
                && header[8] == '.'
                && header[9] == 'F'
                && header[10] == 'I'
                && header[11] == 'T') {
                return Format.FIT;
            }
        }
        if (headerLen >= 2 && (header[0] & 0xFF) == 0x1F && (header[1] & 0xFF) == 0x8B) {
            return Format.GZ;
        }
        return xml.feed(header, headerLen);
    }

    /** Scan only the prolog and root name. Never load a DTD or buffer comments, PIs or a namespace prefix. */
    private static final class XmlRootScanner {
        private enum State {
            START, PROLOG, OPEN, DECLARATION, COMMENT_OPEN, COMMENT, COMMENT_DASH, END,
            PI_START, PI_TARGET, PI, PI_END,
            DOCTYPE, DOCTYPE_SPACE, DOCTYPE_NAME, DTD, QUOTED, NAME, SELF_CLOSE
        }

        private State state = State.START;
        private int scalar;
        private int remaining;
        private int minimum;
        private int doctypeIndex;
        private int subsetDepth;
        private int quote;
        private boolean prefixed;
        private final StringBuilder name = new StringBuilder();

        private static boolean nameStart(int c) {
            return c == '_' || Character.isLetter(c);
        }

        private static boolean nameChar(int c) {
            return nameStart(c) || c == '-' || c == '.' || c == '·' || switch (Character.getType(c)) {
                case Character.NON_SPACING_MARK, Character.COMBINING_SPACING_MARK, Character.ENCLOSING_MARK,
                    Character.DECIMAL_DIGIT_NUMBER, Character.LETTER_NUMBER, Character.OTHER_NUMBER -> true;
                default -> false;
            };
        }

        private Format root() {
            return switch (name.toString()) {
                case "gpx" -> Format.GPX;
                case "trainingcenterdatabase" -> Format.TCX;
                default -> Format.UNSUPPORTED;
            };
        }

        Format feed(byte[] bytes, int length) {
            for (int i = 0; i < length; i++) {
                // Keep at most one incomplete UTF-8 scalar when a namespace straddles chunks.
                int c = bytes[i] & 0xff;
                if (remaining > 0) {
                    if ((c & 0xc0) != 0x80) return Format.UNSUPPORTED;
                    scalar = (scalar << 6) | (c & 0x3f);
                    if (--remaining > 0) continue;
                    if (scalar < minimum || scalar > 0x10ffff || (scalar >= 0xd800 && scalar <= 0xdfff)) {
                        return Format.UNSUPPORTED;
                    }
                    c = scalar;
                } else if (c >= 0x80) {
                    if (c < 0xc2 || c > 0xf4) return Format.UNSUPPORTED;
                    remaining = c < 0xe0 ? 1 : c < 0xf0 ? 2 : 3;
                    minimum = remaining == 1 ? 0x80 : remaining == 2 ? 0x800 : 0x10000;
                    scalar = c & (0x3f >> remaining);
                    continue;
                }
                boolean space = c == ' ' || c == '\t' || c == '\n' || c == '\r';
                if (c < ' ' && !space) return Format.UNSUPPORTED;
                switch (state) {
                    case START, PROLOG -> {
                        if (space || (state == State.START && c == 0xfeff)) state = State.PROLOG;
                        else if (c == '<') state = State.OPEN;
                        else return Format.UNSUPPORTED;
                    }
                    case OPEN -> {
                        if (c == '?') state = State.PI_START;
                        else if (c == '!') state = State.DECLARATION;
                        else if (subsetDepth == 0 && nameStart(c)) {
                            name.appendCodePoint(Character.toLowerCase(c));
                            state = State.NAME;
                        } else return Format.UNSUPPORTED;
                    }
                    case DECLARATION -> {
                        if (c == '-') state = State.COMMENT_OPEN;
                        else if (subsetDepth > 0 && nameStart(c)) state = State.DTD;
                        else if (c == 'D' && doctypeIndex == 0) {
                            doctypeIndex = 1;
                            state = State.DOCTYPE;
                        } else return Format.UNSUPPORTED;
                    }
                    case COMMENT_OPEN -> {
                        if (c != '-') return Format.UNSUPPORTED;
                        state = State.COMMENT;
                    }
                    case COMMENT -> {
                        if (c == '-') state = State.COMMENT_DASH;
                    }
                    case COMMENT_DASH -> state = c == '-' ? State.END : State.COMMENT;
                    case END -> {
                        if (c != '>') return Format.UNSUPPORTED;
                        state = subsetDepth > 0 ? State.DTD : State.PROLOG;
                    }
                    case PI_START -> {
                        if (!nameStart(c)) return Format.UNSUPPORTED;
                        state = State.PI_TARGET;
                    }
                    case PI_TARGET -> {
                        if (c == '?') state = State.END;
                        else if (space) state = State.PI;
                        else if (c != ':' && !nameChar(c)) return Format.UNSUPPORTED;
                    }
                    case PI -> {
                        if (c == '?') state = State.PI_END;
                    }
                    case PI_END -> {
                        if (c == '>') state = subsetDepth > 0 ? State.DTD : State.PROLOG;
                        else if (c != '?') state = State.PI;
                    }
                    case DOCTYPE -> {
                        if (c != "DOCTYPE".charAt(doctypeIndex++)) return Format.UNSUPPORTED;
                        if (doctypeIndex == "DOCTYPE".length()) state = State.DOCTYPE_SPACE;
                    }
                    case DOCTYPE_SPACE -> {
                        if (!space) return Format.UNSUPPORTED;
                        state = State.DOCTYPE_NAME;
                    }
                    case DOCTYPE_NAME -> {
                        if (space) continue;
                        if (!nameStart(c)) return Format.UNSUPPORTED;
                        state = State.DTD;
                    }
                    case DTD -> {
                        if (c == '"' || c == '\'') {
                            quote = c;
                            state = State.QUOTED;
                        } else if (c == '[') subsetDepth++;
                        else if (c == ']') {
                            if (subsetDepth == 0) return Format.UNSUPPORTED;
                            subsetDepth--;
                        } else if (c == '<') {
                            if (subsetDepth == 0) return Format.UNSUPPORTED;
                            state = State.OPEN;
                        } else if (c == '>' && subsetDepth == 0) state = State.PROLOG;
                    }
                    case QUOTED -> {
                        if (c == quote) state = State.DTD;
                    }
                    case NAME -> {
                        if (space || c == '>') return root();
                        if (c == '/') state = State.SELF_CLOSE;
                        else if (c == ':' && !prefixed) {
                            prefixed = true;
                            name.setLength(0);
                        } else if (name.length() == 0 ? nameStart(c) : nameChar(c)) {
                            // One extra character distinguishes an overlong name from an exact match.
                            if (name.length() <= "trainingcenterdatabase".length()) {
                                name.appendCodePoint(Character.toLowerCase(c));
                            }
                        } else return Format.UNSUPPORTED;
                    }
                    case SELF_CLOSE -> {
                        return c == '>' ? root() : Format.UNSUPPORTED;
                    }
                }
            }
            return Format.NEED_MORE;
        }
    }

    private static String sanitizeFilename(String raw, String fallbackExt) {
        String cleaned = raw.replaceAll("[^A-Za-z0-9._-]", "_").replaceFirst("^\\.+", "");
        if (cleaned.isEmpty()) {
            return "activity." + fallbackExt;
        }
        String ext = extractExtension(cleaned);
        if (ALLOWED_EXTENSIONS.contains(ext) && cleaned.length() > ext.length() + 1) {
            return cleaned;
        }
        return cleaned + "." + fallbackExt;
    }

    private static String mimeTypeForExt(String ext) {
        switch (ext) {
            case "fit":
                return "application/vnd.ant.fit";
            case "gpx":
                return "application/gpx+xml";
            case "tcx":
                return "application/vnd.garmin.tcx+xml";
            case "gz":
                return "application/gzip";
            case "zip":
                return "application/zip";
            default:
                return "application/octet-stream";
        }
    }

    private static void recordRejection(String name, String reason) {
        JSObject item = new JSObject();
        item.put("name", name);
        item.put("reason", reason);
        recordNotice(REJECTED, item);
    }

    private static void recordFailedStaging(String name) {
        JSObject item = new JSObject();
        item.put("id", "ioerror-" + UUID.randomUUID());
        item.put("name", name);
        item.put("mimeType", "application/octet-stream");
        item.put("size", 0);
        recordNotice(FAILED_STAGING, item);
    }

    private static void recordNotice(List<JSObject> queue, JSObject item) {
        synchronized (STORE_LOCK) {
            if (queue.size() == MAX_PENDING_NOTICES) {
                queue.remove(0);
            }
            queue.add(item);
        }
    }

    private static InputStream openIncomingStream(Context context, Uri uri) throws IOException {
        if (ContentResolver.SCHEME_CONTENT.equalsIgnoreCase(uri.getScheme())) {
            InputStream stream = context.getContentResolver().openInputStream(uri);
            if (stream == null) throw new IOException("Content provider did not return a stream");
            return stream;
        }
        String path = uri.getPath();
        if (!ContentResolver.SCHEME_FILE.equalsIgnoreCase(uri.getScheme()) || path == null || !new File(path).isAbsolute()) {
            throw new IOException("Invalid incoming file path");
        }
        // Resolve links before comparing directory components and open the same canonical target.
        File target = new File(path).getCanonicalFile();
        File dataDir = new File(context.getApplicationInfo().dataDir).getCanonicalFile();
        File filesParent = context.getFilesDir().getParentFile().getCanonicalFile();
        if (target.toPath().startsWith(dataDir.toPath()) || target.toPath().startsWith(filesParent.toPath())) {
            return null;
        }
        return new FileInputStream(target);
    }

    private static boolean stageUri(Context context, Uri uri, String id) {
        String displayName = resolveDisplayName(context.getContentResolver(), uri);
        try {
            String refusal = copyIncomingFile(openIncomingStream(context, uri), incomingDir(context), displayName, id);
            if (refusal == null) return true;
            recordRejection(displayName, refusal);
        } catch (IOException | RuntimeException e) {
            recordFailedStaging(displayName);
        }
        return false;
    }

    /** Return a refusal reason or null on success, and propagate stream errors before reporting the result. */
    static String copyIncomingFile(InputStream in, File dir, String displayName, String id) throws IOException {
        File partFile = null;
        try {
            File dest;
            try (in) {
                if (in == null) return "unsupported";
                byte[] headerBuf = new byte[4096];
                int headerLen = 0;
                while (headerLen < headerBuf.length) {
                    int n = in.read(headerBuf, headerLen, headerBuf.length - headerLen);
                    if (n < 0) break;
                    if (n == 0) throw new IOException("Incoming file stream stalled");
                    headerLen += n;
                }
                XmlRootScanner xml = new XmlRootScanner();
                Format format = detectFormat(headerBuf, headerLen, xml);
                if (format == Format.UNSUPPORTED) return "unsupported";
                if (!dir.isDirectory() && !dir.mkdirs()) {
                    throw new IOException("Unable to create incoming staging folder");
                }
                partFile = new File(dir, id + ".part");
                try (FileOutputStream out = new FileOutputStream(partFile)) {
                    out.write(headerBuf, 0, headerLen);
                    long total = headerLen;
                    byte[] chunk = new byte[STREAM_CHUNK_BYTES];
                    int read;
                    while ((read = in.read(chunk)) >= 0) {
                        if (read == 0) throw new IOException("Incoming file stream stalled");
                        total += read;
                        if (total > MAX_FILE_BYTES) return "tooLarge";
                        if (format == Format.NEED_MORE) {
                            format = xml.feed(chunk, read);
                            if (format == Format.UNSUPPORTED) return "unsupported";
                        }
                        out.write(chunk, 0, read);
                    }
                }
                if (format == Format.NEED_MORE) return "unsupported";
                dest = new File(dir, id + "__" + sanitizeFilename(displayName, format.extension()));
            }
            // Publish only after both streams close successfully.
            synchronized (STORE_LOCK) {
                if (!partFile.renameTo(dest)) {
                    throw new IOException("Unable to finish staging the incoming file");
                }
            }
            partFile = null;
            return null;
        } finally {
            if (partFile != null) {
                partFile.delete();
            }
        }
    }

    @PluginMethod
    public void getPending(final PluginCall call) {
        final Context appContext = getContext().getApplicationContext();
        submitDrain(call, () -> {
            try {
                JSArray files = new JSArray();
                JSArray rejected = new JSArray();
                synchronized (STORE_LOCK) {
                    File dir = incomingDir(appContext);
                    File[] listed = dir.listFiles();
                    if (listed != null) {
                        Set<String> uncommitted = IN_FLIGHT_BATCHES.uncommittedFileIds();
                        Arrays.sort(listed, Comparator.comparingLong(File::lastModified));
                        for (File file : listed) {
                            if (!file.isFile()) continue;
                            String fileName = file.getName();
                            if (fileName.endsWith(".part")) continue;
                            int sep = fileName.indexOf("__");
                            if (sep <= 0) continue;
                            long size = file.length();
                            if (size <= 0) continue;

                            String id = fileName.substring(0, sep);
                            if (uncommitted.contains(id)) continue;
                            String originalName = fileName.substring(sep + 2);
                            String ext = extractExtension(originalName);

                            JSObject item = new JSObject();
                            item.put("id", id);
                            item.put("name", originalName);
                            item.put("mimeType", mimeTypeForExt(ext));
                            item.put("size", size);
                            item.put("nativePath", file.getAbsolutePath());
                            // Keep inline base64 only for small non-ZIP files; large archives read via Capacitor.convertFileSrc.
                            if (!"zip".equals(ext) && size <= INLINE_BASE64_MAX_BYTES) {
                                try {
                                    byte[] bytes = readAllBytes(file);
                                    item.put("dataBase64", Base64.encodeToString(bytes, Base64.NO_WRAP));
                                } catch (IOException | SecurityException e) {
                                    Log.w("IncomingFile", "Optional inline data unavailable, using nativePath");
                                }
                            }
                            files.put(item);
                        }
                    }
                    for (JSObject item : FAILED_STAGING) files.put(item);
                    FAILED_STAGING.clear();
                    for (JSObject item : REJECTED) rejected.put(item);
                    REJECTED.clear();
                }
                JSObject result = new JSObject();
                result.put("files", files);
                result.put("rejected", rejected);
                call.resolve(result);
            } catch (Exception e) {
                call.reject(e.getMessage(), e);
            }
        });
    }

    @PluginMethod
    public void deletePending(final PluginCall call) {
        final String id = call.getString("id");
        if (id == null || id.isEmpty() || id.contains("/") || id.contains("..")) {
            call.reject("Invalid id");
            return;
        }
        final Context appContext = getContext().getApplicationContext();
        submitDrain(call, () -> {
            try {
                boolean deleted = false;
                synchronized (STORE_LOCK) {
                    File dir = incomingDir(appContext);
                    File[] listed = dir.listFiles();
                    if (listed != null && !IN_FLIGHT_BATCHES.uncommittedFileIds().contains(id)) {
                        for (File file : listed) {
                            if (file.getName().startsWith(id + "__")) {
                                if (file.delete()) {
                                    deleted = true;
                                }
                            }
                        }
                    }
                }
                JSObject result = new JSObject();
                result.put("deleted", deleted);
                call.resolve(result);
            } catch (Exception e) {
                call.reject(e.getMessage(), e);
            }
        });
    }

    private static byte[] readAllBytes(File file) throws IOException {
        try (FileInputStream in = new FileInputStream(file); ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            byte[] buf = new byte[16384];
            int n;
            while ((n = in.read(buf)) >= 0) {
                out.write(buf, 0, n);
            }
            return out.toByteArray();
        }
    }
}
