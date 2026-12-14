package io.github.mihulejiang.velotrace;

import android.content.ContentResolver;
import android.content.Context;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.provider.OpenableColumns;
import android.util.Base64;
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
    private static final Set<String> ALLOWED_EXTENSIONS = new HashSet<>(Arrays.asList("fit", "gpx", "tcx", "gz", "zip"));
    private static final Object STORE_LOCK = new Object();
    private static final ExecutorService IO_EXECUTOR = Executors.newSingleThreadExecutor();
    private static volatile WeakReference<IncomingFilePlugin> activeInstance = new WeakReference<>(null);
    /** Files refused since the last `getPending`, reported once so the user learns why nothing was imported. */
    private static final List<JSObject> REJECTED = new ArrayList<>();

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

        if (uris.isEmpty()) {
            return;
        }

        final Context appContext = context.getApplicationContext();
        final List<Uri> uriSnapshot = new ArrayList<>(uris);
        final boolean persistableGrant = (intent.getFlags() & Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION) != 0;
        if (persistableGrant) {
            ContentResolver resolver = appContext.getContentResolver();
            for (Uri uri : uriSnapshot) {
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
            for (Uri uri : uriSnapshot) {
                if (stageUri(appContext, uri)) {
                    stagedCount += 1;
                }
            }

            boolean hasRejected;
            synchronized (STORE_LOCK) {
                hasRejected = !REJECTED.isEmpty();
            }
            if (stagedCount > 0 || hasRejected) {
                IncomingFilePlugin plugin = activeInstance.get();
                if (plugin != null) {
                    JSObject payload = new JSObject();
                    payload.put("count", stagedCount);
                    plugin.notifyListeners("incomingFilesAvailable", payload, true);
                }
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

    private static File incomingDir(Context context) throws IOException {
        File dir = new File(context.getFilesDir(), "velotrace/incoming");
        if (!dir.exists() && !dir.mkdirs()) {
            throw new IOException("Unable to create incoming staging folder");
        }
        return dir;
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

    private static String detectFormatExtension(byte[] header, int headerLen, String originalExt) {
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
        int prefixLen = Math.min(headerLen, 512);
        String prefix = new String(header, 0, prefixLen, StandardCharsets.UTF_8)
            .replace("\uFEFF", "")
            .trim();
        if (prefix.startsWith("<")) {
            String lower = prefix.toLowerCase(Locale.ROOT);
            if (lower.contains("<trainingcenterdatabase") || "tcx".equals(originalExt)) {
                return "tcx";
            }
            if (lower.contains("<gpx") || "gpx".equals(originalExt)) {
                return "gpx";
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
        synchronized (STORE_LOCK) {
            REJECTED.add(item);
        }
    }

    private static boolean stageUri(Context context, Uri uri) {
        ContentResolver resolver = context.getContentResolver();
        File partFile = null;
        try (InputStream in = resolver.openInputStream(uri)) {
            if (in == null) {
                return false;
            }
            byte[] headerBuf = new byte[512];
            int headerLen = 0;
            while (headerLen < headerBuf.length) {
                int n = in.read(headerBuf, headerLen, headerBuf.length - headerLen);
                if (n < 0) break;
                headerLen += n;
            }
            if (headerLen == 0) {
                return false;
            }

            String displayName = resolveDisplayName(resolver, uri);
            String detectedExt = detectFormatExtension(headerBuf, headerLen, extractExtension(displayName));
            if (detectedExt == null) {
                recordRejection(displayName, "unsupported");
                return false;
            }
            String safeName = sanitizeFilename(displayName, detectedExt);
            String id = UUID.randomUUID().toString().toLowerCase(Locale.ROOT);

            File dir;
            synchronized (STORE_LOCK) {
                dir = incomingDir(context);
            }
            File dest = new File(dir, id + "__" + safeName);
            partFile = new File(dir, id + "__" + safeName + ".part");

            long total = 0;
            try (FileOutputStream out = new FileOutputStream(partFile)) {
                out.write(headerBuf, 0, headerLen);
                total += headerLen;
                byte[] chunk = new byte[STREAM_CHUNK_BYTES];
                int read;
                while ((read = in.read(chunk)) >= 0) {
                    total += read;
                    if (total > MAX_FILE_BYTES) {
                        out.close();
                        partFile.delete();
                        recordRejection(displayName, "tooLarge");
                        return false;
                    }
                    out.write(chunk, 0, read);
                }
            }

            synchronized (STORE_LOCK) {
                if (!partFile.renameTo(dest)) {
                    partFile.delete();
                    return false;
                }
            }
            partFile = null;
            return true;
        } catch (Exception ignored) {
            if (partFile != null && partFile.exists()) {
                partFile.delete();
            }
            return false;
        }
    }

    @PluginMethod
    public void getPending(final PluginCall call) {
        final Context appContext = getContext().getApplicationContext();
        IO_EXECUTOR.execute(() -> {
            try {
                JSArray files = new JSArray();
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
                                byte[] bytes = readAllBytes(file);
                                item.put("dataBase64", Base64.encodeToString(bytes, Base64.NO_WRAP));
                            }
                            files.put(item);
                        }
                    }
                }
                JSArray rejected = new JSArray();
                synchronized (STORE_LOCK) {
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
