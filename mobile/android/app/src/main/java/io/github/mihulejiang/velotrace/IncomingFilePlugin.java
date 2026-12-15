package io.github.mihulejiang.velotrace;

import android.content.ContentResolver;
import android.content.Context;
import android.content.Intent;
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
import java.util.Comparator;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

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
    private static final Pattern XML_START_TAG = Pattern.compile(
        "<(?:[\\p{L}_][\\p{L}\\p{M}\\p{N}_.·-]*:)?([a-zA-Z]+)(?=[\\s/>])"
    );
    private static final Set<String> ALLOWED_EXTENSIONS = new HashSet<>(Arrays.asList("fit", "gpx", "tcx", "gz", "zip"));
    private static final Object STORE_LOCK = new Object();
    private static final ExecutorService IO_EXECUTOR = Executors.newSingleThreadExecutor();
    private static volatile WeakReference<IncomingFilePlugin> activeInstance = new WeakReference<>(null);
    /** Files refused since the last `getPending`, reported once so the user learns why nothing was imported. */
    private static final List<JSObject> REJECTED = new ArrayList<>();
    /** A file without a readable payload goes through the JS per-file error handler. */
    private static final List<JSObject> FAILED_STAGING = new ArrayList<>();

    @Override
    public void load() {
        super.load();
        activeInstance = new WeakReference<>(this);
        final Context appContext = getContext().getApplicationContext();
        IO_EXECUTOR.execute(() -> cleanupStaleParts(appContext, true));
    }

    @Override
    protected void handleOnDestroy() {
        IncomingFilePlugin current = activeInstance.get();
        if (current == this) {
            activeInstance = new WeakReference<>(null);
        }
        super.handleOnDestroy();
    }

    /** Extracts and stages incoming activity files and ZIP archives from an Android launch or `onNewIntent` Intent. */
    public static void enqueueFromIntent(Context context, Intent intent) {
        if (context == null || intent == null) {
            return;
        }
        String action = intent.getAction();
        if (action == null) {
            return;
        }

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
        if (uris.isEmpty()) {
            return;
        }
        uris.replaceAll(Uri::normalizeScheme);

        final Context appContext = context.getApplicationContext();
        final boolean persistableGrant = (intent.getFlags() & Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION) != 0;
        if (persistableGrant) {
            ContentResolver resolver = appContext.getContentResolver();
            for (Uri uri : uris) {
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
            int stagedCount = 0;
            for (Uri uri : uris) {
                if (stageUri(appContext, uri)) {
                    stagedCount += 1;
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

    static String detectFormatExtension(byte[] header, int headerLen) {
        if (headerLen >= 4
            && (header[0] & 0xFF) == 0x50
            && (header[1] & 0xFF) == 0x4B
            && (((header[2] & 0xFF) == 0x03 && (header[3] & 0xFF) == 0x04)
                || ((header[2] & 0xFF) == 0x05 && (header[3] & 0xFF) == 0x06)
                || ((header[2] & 0xFF) == 0x07 && (header[3] & 0xFF) == 0x08))) {
            return "zip";
        }
        if (headerLen >= 14) {
            int hdrSize = header[0] & 0xFF;
            if (hdrSize >= 12
                && header[8] == '.'
                && header[9] == 'F'
                && header[10] == 'I'
                && header[11] == 'T') {
                return "fit";
            }
        }
        if (headerLen >= 2 && (header[0] & 0xFF) == 0x1F && (header[1] & 0xFF) == 0x8B) {
            return "gz";
        }
        String root = xmlRootLocalName(new String(header, 0, headerLen, StandardCharsets.UTF_8));
        if ("gpx".equals(root)) return "gpx";
        if ("trainingcenterdatabase".equals(root)) return "tcx";
        return null;
    }

    /** Scan the bounded header without expanding entities or loading external DTDs. */
    private static String xmlRootLocalName(String text) {
        int cursor = text.startsWith("\uFEFF") ? 1 : 0;
        boolean inDoctype = false;
        int subsetDepth = 0;
        while (cursor < text.length()) {
            char ch = text.charAt(cursor);
            if (Character.isWhitespace(ch)) {
                cursor++;
            } else if (text.startsWith("<!--", cursor) || text.startsWith("<?", cursor)) {
                boolean comment = text.startsWith("<!--", cursor);
                String terminator = comment ? "-->" : "?>";
                int end = text.indexOf(terminator, cursor + (comment ? 4 : 2));
                if (end < 0) return null;
                cursor = end + terminator.length();
            } else if (inDoctype) {
                if (ch == '"' || ch == '\'') {
                    cursor = text.indexOf(ch, cursor + 1);
                    if (cursor < 0) return null;
                } else if (ch == '[') {
                    subsetDepth++;
                } else if (ch == ']' && subsetDepth > 0) {
                    subsetDepth--;
                } else if (ch == '>' && subsetDepth == 0) {
                    inDoctype = false;
                }
                cursor++;
            } else if (text.startsWith("<!DOCTYPE", cursor)) {
                cursor += "<!DOCTYPE".length();
                if (cursor == text.length() || !Character.isWhitespace(text.charAt(cursor))) return null;
                inDoctype = true;
            } else {
                Matcher root = XML_START_TAG.matcher(text).region(cursor, text.length());
                return root.lookingAt() ? root.group(1).toLowerCase(Locale.ROOT) : null;
            }
        }
        return null;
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

    private static boolean stageUri(Context context, Uri uri) {
        String displayName = resolveDisplayName(context.getContentResolver(), uri);
        try {
            String refusal = copyIncomingFile(context, uri, displayName);
            if (refusal == null) return true;
            recordRejection(displayName, refusal);
        } catch (IOException | RuntimeException e) {
            recordFailedStaging(displayName);
        }
        return false;
    }

    /** Return a refusal reason or null on success, and propagate stream errors before reporting the result. */
    private static String copyIncomingFile(Context context, Uri uri, String displayName) throws IOException {
        File partFile = null;
        try {
            File dest;
            try (InputStream in = openIncomingStream(context, uri)) {
                if (in == null) return "unsupported";
                byte[] headerBuf = new byte[4096];
                int headerLen = 0;
                while (headerLen < headerBuf.length) {
                    int n = in.read(headerBuf, headerLen, headerBuf.length - headerLen);
                    if (n < 0) break;
                    if (n == 0) throw new IOException("Incoming file stream stalled");
                    headerLen += n;
                }
                String detectedExt = detectFormatExtension(headerBuf, headerLen);
                if (detectedExt == null) return "unsupported";
                String safeName = sanitizeFilename(displayName, detectedExt);
                File dir = incomingDir(context);
                if (!dir.isDirectory() && !dir.mkdirs()) {
                    throw new IOException("Unable to create incoming staging folder");
                }
                String filename = UUID.randomUUID() + "__" + safeName;
                dest = new File(dir, filename);
                partFile = new File(dir, filename + ".part");
                try (FileOutputStream out = new FileOutputStream(partFile)) {
                    out.write(headerBuf, 0, headerLen);
                    long total = headerLen;
                    byte[] chunk = new byte[STREAM_CHUNK_BYTES];
                    int read;
                    while ((read = in.read(chunk)) >= 0) {
                        if (read == 0) throw new IOException("Incoming file stream stalled");
                        total += read;
                        if (total > MAX_FILE_BYTES) return "tooLarge";
                        out.write(chunk, 0, read);
                    }
                }
            }
            // Publish only after both streams close successfully.
            if (!partFile.renameTo(dest)) {
                throw new IOException("Unable to finish staging the incoming file");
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
        IO_EXECUTOR.execute(() -> {
            try {
                JSArray files = new JSArray();
                JSArray rejected = new JSArray();
                synchronized (STORE_LOCK) {
                    File dir = incomingDir(appContext);
                    File[] listed = dir.listFiles();
                    if (listed != null) {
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
        IO_EXECUTOR.execute(() -> {
            try {
                boolean deleted = false;
                synchronized (STORE_LOCK) {
                    File dir = incomingDir(appContext);
                    File[] listed = dir.listFiles();
                    if (listed != null) {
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
