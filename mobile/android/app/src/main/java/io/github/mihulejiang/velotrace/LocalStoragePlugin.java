package io.github.mihulejiang.velotrace;

import android.app.Activity;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.ClipData;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.SharedPreferences;
import android.database.Cursor;
import android.database.sqlite.SQLiteCursor;
import android.database.sqlite.SQLiteDatabase;
import android.database.sqlite.SQLiteProgram;
import android.database.sqlite.SQLiteStatement;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.system.ErrnoException;
import android.system.Os;
import android.util.Base64;
import android.util.Log;
import android.webkit.MimeTypeMap;
import androidx.activity.result.ActivityResult;
import androidx.core.content.ContextCompat;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.RandomAccessFile;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.StandardCopyOption;
import java.security.InvalidKeyException;
import java.security.KeyStore;
import java.security.KeyStoreException;
import java.security.UnrecoverableKeyException;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.RejectedExecutionException;
import javax.crypto.BadPaddingException;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Zero-dependency Android native SQLite (WAL mode), sandboxed file storage
 * (`filesDir/velotrace/`), and Android Keystore AES-256-GCM secret storage,
 * sharing an identical JS contract with iOS `LocalStoragePlugin.swift`.
 */
@CapacitorPlugin(name = "LocalStorage")
public class LocalStoragePlugin extends Plugin {

    private static final String KEYSTORE_PROVIDER = "AndroidKeyStore";
    private static final String KEY_ALIAS = "velotrace_local_secrets_key_v1";
    private static final String PREFS_NAME = "velotrace_local_secrets";
    private static final String AES_GCM_TRANSFORMATION = "AES/GCM/NoPadding";
    private static final int GCM_TAG_BITS = 128;
    private static final int MAX_READ_BYTES = 16 * 1024 * 1024;
    private static final long SHARE_STAGE_TTL_MS = 60L * 60L * 1000L;
    private static final String SHARE_CACHE = "velotrace-share";

    private final ExecutorService executor = Executors.newSingleThreadExecutor();
    private SQLiteDatabase database;
    private String openedDbPath;

    // Capacitor stores one lastPluginCallId per plugin. Present queued shares one at a time on the main thread.
    private final Map<String, Share> shares = new LinkedHashMap<>();
    private final Handler shareHandler = new Handler(Looper.getMainLooper());
    private final BroadcastReceiver shareReceiver = new BroadcastReceiver() {
        @Override
        public void onReceive(Context context, Intent intent) {
            Share share = shares.get(intent.getStringExtra("shareId"));
            if (share != null && share.pendingIntent != null) share.markChosen();
        }
    };

    @Override
    public void load() {
        super.load();
        Context appContext = getContext().getApplicationContext();
        IntentFilter filter = new IntentFilter(appContext.getPackageName() + ".SHARE_CHOSEN");
        filter.addDataScheme(SHARE_CACHE);
        ContextCompat.registerReceiver(appContext, shareReceiver, filter, ContextCompat.RECEIVER_NOT_EXPORTED);
        runOnExecutor(null, () -> {
            try {
                prepareShareCache(appContext);
            } catch (IOException e) {
                Log.w("LocalStorage", "Could not prepare the share cache", e);
            }
        });
    }

    private synchronized void runOnExecutor(PluginCall call, Runnable task) {
        try {
            executor.execute(task);
        } catch (RejectedExecutionException e) {
            if (call != null) {
                call.reject("Storage executor shut down");
            }
        }
    }

    @Override
    protected synchronized void handleOnDestroy() {
        getContext().getApplicationContext().unregisterReceiver(shareReceiver);
        shareHandler.removeCallbacksAndMessages(null);
        for (Share share : shares.values()) {
            releaseShare(share, new IllegalStateException("Share presenter destroyed"));
        }
        shares.clear();
        runOnExecutor(null, () -> {
            if (database != null && database.isOpen()) {
                database.close();
            }
            database = null;
        });
        executor.shutdown();
        super.handleOnDestroy();
    }

    static File getSandboxRoot(Context context) throws IOException {
        File root = new File(context.getFilesDir(), "velotrace");
        if (Files.isSymbolicLink(root.toPath())) {
            throw new IOException("Invalid sandbox directory");
        }
        Files.createDirectories(root.toPath());
        return root.getCanonicalFile();
    }

    static File resolveSandboxFile(Context context, String relPath) throws IOException {
        return resolveSandboxFile(getSandboxRoot(context), relPath);
    }

    static File resolveSandboxFile(File root, String relPath) throws IOException {
        if (relPath == null || relPath.isEmpty() || relPath.indexOf('\0') >= 0) {
            throw new IOException("Invalid sandbox path");
        }
        String normalized = relPath.replace('\\', '/');
        File target = root;
        for (String seg : normalized.split("/", -1)) {
            if (seg.isEmpty() || ".".equals(seg) || "..".equals(seg)) {
                throw new IOException("Invalid sandbox path segment");
            }
            if (target.equals(root) && VideoExportPlugin.STAGING_DIRECTORY_NAME.equalsIgnoreCase(seg)) {
                throw new IOException("Video staging directory is reserved");
            }
            target = new File(target, seg);
            // A dangling link may survive canonicalization and be followed on the first write.
            if (Files.isSymbolicLink(target.toPath())) {
                throw new IOException("Invalid sandbox link");
            }
        }
        target = target.getCanonicalFile();
        if (!target.getPath().startsWith(root.getPath() + File.separator)) {
            throw new IOException("Path escapes sandbox");
        }
        return target;
    }

    private SQLiteDatabase ensureOpen(String dbName) throws IOException {
        if (database != null && database.isOpen()) {
            return database;
        }
        String safeName = (dbName == null || dbName.isEmpty())
            ? "velotrace.db"
            : dbName.replace('/', '_').replace("..", "_");
        File dbFile = getContext().getDatabasePath(safeName);
        File parent = dbFile.getParentFile();
        if (parent != null && !parent.exists() && !parent.mkdirs()) {
            throw new IOException("Unable to create database directory");
        }
        int flags = SQLiteDatabase.CREATE_IF_NECESSARY
            | SQLiteDatabase.OPEN_READWRITE
            | SQLiteDatabase.ENABLE_WRITE_AHEAD_LOGGING;
        database = SQLiteDatabase.openDatabase(dbFile.getAbsolutePath(), null, flags);
        database.enableWriteAheadLogging();
        database.setForeignKeyConstraintsEnabled(true);
        try (Cursor cursor = database.rawQuery("PRAGMA busy_timeout = 5000;", null)) {
            cursor.moveToFirst();
        }
        openedDbPath = dbFile.getAbsolutePath();
        return database;
    }

    private static void bindArgs(SQLiteProgram program, JSONArray params) throws JSONException {
        if (params == null) {
            return;
        }
        for (int i = 0; i < params.length(); i++) {
            int bindIdx = i + 1;
            if (params.isNull(i)) {
                program.bindNull(bindIdx);
                continue;
            }
            Object value = params.get(i);
            if (value instanceof Boolean) {
                program.bindLong(bindIdx, ((Boolean) value) ? 1L : 0L);
            } else if (value instanceof Integer) {
                program.bindLong(bindIdx, ((Integer) value).longValue());
            } else if (value instanceof Long) {
                program.bindLong(bindIdx, (Long) value);
            } else if (value instanceof Number) {
                double d = ((Number) value).doubleValue();
                if (d == Math.rint(d) && !Double.isInfinite(d) && d >= Long.MIN_VALUE && d <= Long.MAX_VALUE) {
                    program.bindLong(bindIdx, (long) d);
                } else {
                    program.bindDouble(bindIdx, d);
                }
            } else {
                program.bindString(bindIdx, String.valueOf(value));
            }
        }
    }

    private record StatementResult(long changes, long lastInsertRowid) {}

    private static StatementResult executeSingle(SQLiteDatabase db, String sql, JSONArray params) throws JSONException {
        String trimmed = sql.trim();
        String upper = trimmed.toUpperCase(Locale.ROOT);
        if (upper.startsWith("PRAGMA")) {
            try (Cursor cursor = db.rawQuery(trimmed, null)) {
                cursor.moveToFirst();
                return new StatementResult(0, 0);
            }
        }
        try (SQLiteStatement stmt = db.compileStatement(trimmed)) {
            bindArgs(stmt, params);
            if (upper.startsWith("INSERT") || upper.startsWith("REPLACE")) {
                // changes() is connection-local. A transaction pins the WAL connection for both statements.
                boolean ownTransaction = !db.inTransaction();
                if (ownTransaction) db.beginTransactionNonExclusive();
                try (SQLiteStatement count = db.compileStatement("SELECT changes()")) {
                    long rowId = stmt.executeInsert();
                    long changes = count.simpleQueryForLong();
                    if (ownTransaction) db.setTransactionSuccessful();
                    return new StatementResult(changes, rowId);
                } finally {
                    if (ownTransaction) db.endTransaction();
                }
            }
            if (upper.startsWith("UPDATE") || upper.startsWith("DELETE")) {
                return new StatementResult(stmt.executeUpdateDelete(), 0);
            }
            stmt.execute();
            return new StatementResult(0, 0);
        }
    }

    @PluginMethod
    public void open(final PluginCall call) {
        final String dbName = call.getString("dbName", "velotrace.db");
        runOnExecutor(call, () -> {
            try {
                SQLiteDatabase db = ensureOpen(dbName);
                JSObject result = new JSObject();
                result.put("path", openedDbPath);
                result.put("walMode", db.isWriteAheadLoggingEnabled());
                call.resolve(result);
            } catch (Exception e) {
                call.reject(e.getMessage(), e);
            }
        });
    }

    @PluginMethod
    public void execute(final PluginCall call) {
        final String sql = call.getString("sql");
        if (sql == null) {
            call.reject("Missing sql parameter");
            return;
        }
        final JSONArray params = call.getArray("params", new JSArray());
        runOnExecutor(call, () -> {
            try {
                SQLiteDatabase db = ensureOpen("velotrace.db");
                StatementResult statement = executeSingle(db, sql, params);
                JSObject result = new JSObject();
                result.put("changes", statement.changes());
                result.put("lastInsertRowid", statement.lastInsertRowid());
                call.resolve(result);
            } catch (Exception e) {
                call.reject(e.getMessage(), e);
            }
        });
    }

    @PluginMethod
    public void query(final PluginCall call) {
        final String sql = call.getString("sql");
        if (sql == null) {
            call.reject("Missing sql parameter");
            return;
        }
        final JSONArray params = call.getArray("params", new JSArray());
        runOnExecutor(call, () -> {
            try {
                SQLiteDatabase db = ensureOpen("velotrace.db");
                JSArray rows = new JSArray();
                try (
                    Cursor cursor = db.rawQueryWithFactory(
                        (sqLiteDatabase, masterQuery, editTable, query) -> {
                            try {
                                bindArgs(query, params);
                            } catch (JSONException e) {
                                throw new RuntimeException(e);
                            }
                            return new SQLiteCursor(masterQuery, editTable, query);
                        },
                        sql,
                        null,
                        null
                    )
                ) {
                    int colCount = cursor.getColumnCount();
                    while (cursor.moveToNext()) {
                        JSObject row = new JSObject();
                        for (int i = 0; i < colCount; i++) {
                            String colName = cursor.getColumnName(i);
                            switch (cursor.getType(i)) {
                                case Cursor.FIELD_TYPE_NULL:
                                    row.put(colName, JSONObject.NULL);
                                    break;
                                case Cursor.FIELD_TYPE_INTEGER:
                                    row.put(colName, cursor.getLong(i));
                                    break;
                                case Cursor.FIELD_TYPE_FLOAT:
                                    row.put(colName, cursor.getDouble(i));
                                    break;
                                case Cursor.FIELD_TYPE_STRING:
                                    row.put(colName, cursor.getString(i));
                                    break;
                                default:
                                    row.put(colName, JSONObject.NULL);
                                    break;
                            }
                        }
                        rows.put(row);
                    }
                }
                JSObject result = new JSObject();
                result.put("rows", rows);
                call.resolve(result);
            } catch (Exception e) {
                call.reject(e.getMessage(), e);
            }
        });
    }

    @PluginMethod
    public void executeBatch(final PluginCall call) {
        final JSONArray statements = call.getArray("statements");
        if (statements == null) {
            call.reject("Missing statements array");
            return;
        }
        runOnExecutor(call, () -> {
            try {
                SQLiteDatabase db = ensureOpen("velotrace.db");
                long totalChanges = 0;
                db.beginTransactionNonExclusive();
                try {
                    for (int i = 0; i < statements.length(); i++) {
                        JSONObject stmtObj = statements.getJSONObject(i);
                        if (!(stmtObj.opt("sql") instanceof String sql) || sql.trim().isEmpty()) {
                            throw new JSONException("Missing or blank sql at index " + i);
                        }
                        JSONArray params = stmtObj.optJSONArray("params");
                        totalChanges += executeSingle(db, sql, params).changes();
                    }
                    db.setTransactionSuccessful();
                } finally {
                    db.endTransaction();
                }
                JSObject result = new JSObject();
                result.put("totalChanges", totalChanges);
                call.resolve(result);
            } catch (Exception e) {
                call.reject(e.getMessage(), e);
            }
        });
    }

    static void writeChunkToFile(File target, byte[] data, boolean append) throws IOException, ErrnoException {
        long links = append && target.exists() ? Os.lstat(target.getPath()).st_nlink : 1;
        writeChunkToFile(target, data, append, links);
    }

    static void writeChunkToFile(File target, byte[] data, boolean append, long links) throws IOException {
        Files.createDirectories(target.toPath().getParent());
        // A shared export must keep its original inode even if more chunks arrive.
        boolean copyOnWrite = append && links > 1;
        boolean inPlace = append && !copyOnWrite;
        File output = inPlace ? target : File.createTempFile("write-", ".tmp", target.getParentFile());
        try {
            try (FileOutputStream out = new FileOutputStream(output, inPlace)) {
                if (copyOnWrite) Files.copy(target.toPath(), out);
                out.write(data);
                out.getFD().sync();
            }
            if (!inPlace) {
                Files.move(
                    output.toPath(), target.toPath(), StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING
                );
            }
        } finally {
            if (!inPlace) Files.deleteIfExists(output.toPath());
        }
    }

    @PluginMethod
    public void writeFile(final PluginCall call) {
        final String relPath = call.getString("path");
        final String b64 = call.getString("dataBase64");
        if (relPath == null || b64 == null) {
            call.reject("Missing path or dataBase64");
            return;
        }
        runOnExecutor(call, () -> {
            try {
                byte[] data = Base64.decode(b64, Base64.DEFAULT);
                File target = resolveSandboxFile(getContext(), relPath);
                writeChunkToFile(target, data, false);
                JSObject result = new JSObject();
                result.put("size", data.length);
                call.resolve(result);
            } catch (Exception e) {
                call.reject(e.getMessage(), e);
            }
        });
    }

    @PluginMethod
    public void writeFileChunk(final PluginCall call) {
        String relPath = call.getString("path");
        String b64 = call.getString("dataBase64");
        if (relPath == null || b64 == null) {
            call.reject("Missing path or dataBase64");
            return;
        }
        boolean append = call.getBoolean("append", false);
        runOnExecutor(call, () -> {
            try {
                File target = resolveSandboxFile(getContext(), relPath);
                if (b64.length() % 4 != 0) {
                    throw new IllegalArgumentException("Invalid base64 payload");
                }
                // android.util.Base64 silently skips non-alphabet characters.
                byte[] data = java.util.Base64.getDecoder().decode(b64);
                writeChunkToFile(target, data, append);
                call.resolve(new JSObject().put("size", target.length()));
            } catch (Exception e) {
                call.reject(e.getMessage(), e);
            }
        });
    }

    // Capacitor's getLong ignores small integers and getInt ignores offsets past 2 GiB.
    private static long byteCount(PluginCall call, String key) {
        Object value = call.getData().opt(key);
        if (value instanceof Number number && number.doubleValue() == number.longValue()) {
            return number.longValue();
        }
        return -1;
    }

    @PluginMethod
    public void readFileChunk(final PluginCall call) {
        String relPath = call.getString("path");
        long offset = byteCount(call, "offset");
        long length = byteCount(call, "length");
        if (offset < 0 || length <= 0) {
            call.reject("Expected a non-negative offset and positive length");
            return;
        }
        runOnExecutor(call, () -> {
            try {
                File target = resolveSandboxFile(getContext(), relPath);
                JSObject result = new JSObject();
                if (!target.isFile()) {
                    result.put("exists", false);
                    result.put("totalSize", 0);
                    result.put("dataBase64", JSONObject.NULL);
                    result.put("eof", true);
                    call.resolve(result);
                    return;
                }
                try (RandomAccessFile raf = new RandomAccessFile(target, "r")) {
                    long totalSize = raf.length();
                    result.put("exists", true);
                    result.put("totalSize", totalSize);
                    if (offset >= totalSize) {
                        result.put("dataBase64", "");
                        result.put("eof", true);
                    } else {
                        int count = (int) Math.min(MAX_READ_BYTES, Math.min(length, totalSize - offset));
                        byte[] data = new byte[count];
                        raf.seek(offset);
                        int bytesRead = Math.max(0, raf.read(data));
                        result.put("dataBase64", Base64.encodeToString(data, 0, bytesRead, Base64.NO_WRAP));
                        result.put("eof", offset + bytesRead >= totalSize);
                    }
                }
                call.resolve(result);
            } catch (Exception e) {
                call.reject(e.getMessage(), e);
            }
        });
    }

    private static String shareFilename(String filename, File target) {
        if (filename == null) return target.getName();
        String clean = filename.replaceAll("[/\\\\\\p{Cc}]", "").replaceFirst("^[.\\p{Z}]+", "").trim();
        return clean.isEmpty() ? target.getName() : clean;
    }

    private static void removeShareDirectory(File entry) {
        if (!Files.isSymbolicLink(entry.toPath()) && entry.isDirectory()) {
            File[] files = entry.listFiles();
            if (files != null) {
                for (File child : files) removeShareDirectory(child);
            }
        }
        if (!entry.delete() && entry.exists()) {
            Log.w("LocalStorage", "Could not remove a share cache entry");
        }
    }

    private static File prepareShareCache(Context context) throws IOException {
        removeShareDirectory(new File(getSandboxRoot(context), ".share-staging"));
        File cache = new File(context.getCacheDir(), SHARE_CACHE);
        if (Files.isSymbolicLink(cache.toPath())) {
            throw new IOException("Invalid share staging directory");
        }
        Files.createDirectories(cache.toPath());
        long cutoff = System.currentTimeMillis() - SHARE_STAGE_TTL_MS;
        File[] entries = cache.listFiles();
        if (entries != null) {
            for (File entry : entries) {
                if (entry.lastModified() < cutoff) removeShareDirectory(entry);
            }
        }
        return cache;
    }

    private static File stageShareFile(File shareDir, File target, String safeFilename) throws IOException {
        File staged = new File(shareDir, safeFilename);
        if (staged.exists()) throw new IOException("Duplicate share filename");
        try {
            Os.link(target.getPath(), staged.getPath());
        } catch (ErrnoException linkFailure) {
            try (FileInputStream in = new FileInputStream(target); FileOutputStream out = new FileOutputStream(staged)) {
                byte[] buffer = new byte[64 * 1024];
                int n;
                while ((n = in.read(buffer)) != -1) {
                    out.write(buffer, 0, n);
                }
                out.getFD().sync();
            }
        }
        return staged;
    }

    private static String shareMimeType(String mimeType, String filename) {
        if (mimeType != null && !mimeType.trim().isEmpty()) return mimeType.trim();
        int dot = filename.lastIndexOf('.');
        String ext = dot < 0 ? "" : filename.substring(dot + 1).toLowerCase(Locale.ROOT);
        String mime = MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext);
        return mime != null ? mime : "application/octet-stream";
    }

    @PluginMethod
    public void shareFile(final PluginCall call) {
        runOnExecutor(call, () -> {
            File shareDir = null;
            try {
                Context context = getContext().getApplicationContext();
                File cache = prepareShareCache(context);
                JSONArray paths = call.getArray("paths");
                if (paths == null) paths = new JSONArray().put(call.getString("path"));
                if (paths.length() == 0) throw new IOException("Missing share paths");
                String shareId = UUID.randomUUID().toString();
                shareDir = Files.createDirectory(new File(cache, shareId).toPath()).toFile();
                ArrayList<Uri> uris = new ArrayList<>();
                for (int i = 0; i < paths.length(); i++) {
                    File target = resolveSandboxFile(context, paths.getString(i));
                    if (!target.isFile()) throw new IOException("File to share does not exist or is not a regular file");
                    String safeFilename = shareFilename(call.getString("filename"), target);
                    File staged = stageShareFile(shareDir, target, safeFilename);
                    uris.add(FileProvider.getUriForFile(context, context.getPackageName() + ".fileprovider", staged));
                }
                String mime = shareMimeType(call.getString("mimeType"), uris.get(0).getLastPathSegment());
                Share share = new Share(call, shareDir, uris, mime);
                getBridge().executeOnMainThread(() -> {
                    shares.put(shareId, share);
                    if (shares.size() == 1) presentNextShare();
                });
            } catch (Exception e) {
                if (shareDir != null) removeShareDirectory(shareDir);
                call.reject(e.getMessage(), e);
            }
        });
    }

    private static final class Share {
        final PluginCall call;
        final File directory;
        final ArrayList<Uri> uris;
        final String mime;
        PendingIntent pendingIntent;
        boolean chooserOpened;
        boolean chosen;

        Share(PluginCall call, File directory, ArrayList<Uri> uris, String mime) {
            this.call = call;
            this.directory = directory;
            this.uris = uris;
            this.mime = mime;
        }

        void markChosen() {
            if (chosen) return;
            chosen = true;
            call.resolve(new JSObject().put("shared", true));
        }
    }

    private void presentNextShare() {
        if (shares.isEmpty()) return;
        Map.Entry<String, Share> first = shares.entrySet().iterator().next();
        String shareId = first.getKey();
        Share share = first.getValue();
        Activity activity = getActivity();
        if (executor.isShutdown() || activity == null || activity.isFinishing() || activity.isDestroyed()) {
            finishShare(share, new IllegalStateException("Share presenter unavailable"));
            return;
        }
        try {
            Context appContext = getContext().getApplicationContext();
            Intent callbackIntent = new Intent(appContext.getPackageName() + ".SHARE_CHOSEN");
            callbackIntent.setPackage(appContext.getPackageName());
            callbackIntent.addFlags(Intent.FLAG_RECEIVER_FOREGROUND);
            // Extras alone don't distinguish PendingIntents.
            callbackIntent.setData(Uri.fromParts(SHARE_CACHE, shareId, null));
            callbackIntent.putExtra("shareId", shareId);
            int flags = PendingIntent.FLAG_ONE_SHOT | PendingIntent.FLAG_UPDATE_CURRENT;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) flags |= PendingIntent.FLAG_MUTABLE;
            share.pendingIntent = PendingIntent.getBroadcast(appContext, 0, callbackIntent, flags);
            Uri firstUri = share.uris.get(0);
            String safeFilename = firstUri.getLastPathSegment();
            boolean multiple = share.uris.size() > 1;
            Intent send = new Intent(multiple ? Intent.ACTION_SEND_MULTIPLE : Intent.ACTION_SEND);
            send.setType(share.mime);
            if (multiple) send.putParcelableArrayListExtra(Intent.EXTRA_STREAM, share.uris);
            else send.putExtra(Intent.EXTRA_STREAM, firstUri);
            ClipData clip = ClipData.newRawUri(safeFilename, firstUri);
            for (int i = 1; i < share.uris.size(); i++) clip.addItem(new ClipData.Item(share.uris.get(i)));
            send.setClipData(clip);
            send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            Intent chooser = Intent.createChooser(send, safeFilename, share.pendingIntent.getIntentSender());
            chooser.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            startActivityForResult(share.call, chooser, "onShareActivityResult");
            share.chooserOpened = true;
        } catch (RuntimeException e) {
            finishShare(share, e);
        }
    }

    @ActivityCallback
    private void onShareActivityResult(PluginCall call, ActivityResult result) {
        if (shares.isEmpty()) return;
        Share share = shares.values().iterator().next();
        // Resolving from the broadcast releases Capacitor's saved call before the chooser returns.
        if (share.pendingIntent == null || (call != null && call != share.call && !share.chosen)) return;
        if (result.getResultCode() == Activity.RESULT_OK || share.chosen) {
            share.markChosen();
            finishShare(share, null);
        } else {
            // Queue behind the chooser's foreground selection broadcast before deciding it was cancelled.
            Context appContext = getContext().getApplicationContext();
            Intent barrier = new Intent(appContext.getPackageName() + ".SHARE_SETTLED")
                .setPackage(appContext.getPackageName())
                .addFlags(Intent.FLAG_RECEIVER_FOREGROUND);
            try {
                appContext.sendOrderedBroadcast(barrier, null, new BroadcastReceiver() {
                    @Override
                    public void onReceive(Context context, Intent intent) {
                        finishShare(share, null);
                    }
                }, shareHandler, Activity.RESULT_OK, null, null);
            } catch (RuntimeException e) {
                finishShare(share, null);
            }
        }
    }

    private void finishShare(Share share, RuntimeException error) {
        if (!shares.remove(share.directory.getName(), share)) return;
        releaseShare(share, error);
        if (!shares.isEmpty()) shareHandler.post(this::presentNextShare);
    }

    private void releaseShare(Share share, RuntimeException error) {
        if (share.pendingIntent != null) share.pendingIntent.cancel();
        // Even RESULT_CANCELED can leave a recipient reading the URI. The TTL sweep owns opened shares.
        if (!share.chooserOpened) {
            for (Uri uri : share.uris) {
                getContext().getApplicationContext().revokeUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION);
            }
            removeShareDirectory(share.directory);
        }
        if (share.chosen) return;
        if (error != null) share.call.reject(error.getMessage(), error);
        else share.call.resolve(new JSObject().put("shared", false));
    }

    @PluginMethod
    public void readFile(final PluginCall call) {
        final String relPath = call.getString("path");
        if (relPath == null) {
            call.reject("Missing path");
            return;
        }
        runOnExecutor(call, () -> {
            try {
                File target = resolveSandboxFile(getContext(), relPath);
                JSObject result = new JSObject();
                if (!target.exists() || !target.isFile()) {
                    result.put("exists", false);
                    result.put("dataBase64", JSONObject.NULL);
                    call.resolve(result);
                    return;
                }
                byte[] data = readAllBytes(target);
                result.put("exists", true);
                result.put("dataBase64", Base64.encodeToString(data, Base64.NO_WRAP));
                call.resolve(result);
            } catch (Exception e) {
                call.reject(e.getMessage(), e);
            }
        });
    }

    @PluginMethod
    public void deleteFile(final PluginCall call) {
        final String relPath = call.getString("path");
        if (relPath == null) {
            call.reject("Missing path");
            return;
        }
        runOnExecutor(call, () -> {
            try {
                File target = resolveSandboxFile(getContext(), relPath);
                boolean deleted = target.exists() && target.delete();
                JSObject result = new JSObject();
                result.put("deleted", deleted);
                call.resolve(result);
            } catch (Exception e) {
                call.reject(e.getMessage(), e);
            }
        });
    }

    @PluginMethod
    public void existsFile(final PluginCall call) {
        final String relPath = call.getString("path");
        if (relPath == null) {
            call.reject("Missing path");
            return;
        }
        runOnExecutor(call, () -> {
            try {
                File target = resolveSandboxFile(getContext(), relPath);
                JSObject result = new JSObject();
                result.put("exists", target.exists() && target.isFile());
                call.resolve(result);
            } catch (Exception e) {
                call.reject(e.getMessage(), e);
            }
        });
    }

    private static void deleteKeyAliasQuietly(KeyStore ks) {
        try {
            if (ks.containsAlias(KEY_ALIAS)) {
                ks.deleteEntry(KEY_ALIAS);
            }
        } catch (Exception ignored) {
            // Best-effort cleanup of corrupted Keystore entry.
        }
    }

    private SecretKey generateSecretKey() throws Exception {
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE_PROVIDER);
        KeyGenParameterSpec spec = new KeyGenParameterSpec.Builder(
            KEY_ALIAS,
            KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT
        )
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .build();
        generator.init(spec);
        return generator.generateKey();
    }

    private SecretKey getOrCreateSecretKey(boolean forceRecreate) throws Exception {
        KeyStore ks = KeyStore.getInstance(KEYSTORE_PROVIDER);
        ks.load(null);
        if (forceRecreate) {
            deleteKeyAliasQuietly(ks);
            return generateSecretKey();
        }
        if (ks.containsAlias(KEY_ALIAS)) {
            try {
                KeyStore.Entry entry = ks.getEntry(KEY_ALIAS, null);
                if (entry instanceof KeyStore.SecretKeyEntry) {
                    SecretKey secretKey = ((KeyStore.SecretKeyEntry) entry).getSecretKey();
                    if (secretKey != null) {
                        return secretKey;
                    }
                }
            } catch (UnrecoverableKeyException | KeyStoreException | RuntimeException ignored) {
                // Corrupted or invalidated Keystore alias; recreate below.
            }
            deleteKeyAliasQuietly(ks);
        }
        return generateSecretKey();
    }

    private String encryptSecret(String value, boolean forceRecreateKey) throws Exception {
        Cipher cipher = Cipher.getInstance(AES_GCM_TRANSFORMATION);
        cipher.init(Cipher.ENCRYPT_MODE, getOrCreateSecretKey(forceRecreateKey));
        byte[] iv = cipher.getIV();
        byte[] encrypted = cipher.doFinal(value.getBytes(StandardCharsets.UTF_8));
        return Base64.encodeToString(iv, Base64.NO_WRAP)
            + ":"
            + Base64.encodeToString(encrypted, Base64.NO_WRAP);
    }

    @PluginMethod
    public void setSecret(final PluginCall call) {
        final String key = call.getString("key");
        final String value = call.getString("value");
        if (key == null || key.isEmpty() || value == null) {
            call.reject("Missing key or value");
            return;
        }
        runOnExecutor(call, () -> {
            try {
                String encoded;
                try {
                    encoded = encryptSecret(value, false);
                } catch (InvalidKeyException | UnrecoverableKeyException e) {
                    encoded = encryptSecret(value, true);
                }
                SharedPreferences prefs = getContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
                prefs.edit().putString(key, encoded).apply();
                call.resolve();
            } catch (Exception e) {
                call.reject(e.getMessage(), e);
            }
        });
    }

    @PluginMethod
    public void getSecret(final PluginCall call) {
        final String key = call.getString("key");
        if (key == null || key.isEmpty()) {
            call.reject("Missing key");
            return;
        }
        runOnExecutor(call, () -> {
            SharedPreferences prefs = getContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
            JSObject result = new JSObject();
            try {
                String stored = prefs.getString(key, null);
                if (stored == null) {
                    result.put("value", JSONObject.NULL);
                    call.resolve(result);
                    return;
                }
                int sep = stored.indexOf(':');
                if (sep <= 0) {
                    prefs.edit().remove(key).apply();
                    result.put("value", JSONObject.NULL);
                    call.resolve(result);
                    return;
                }
                byte[] iv = Base64.decode(stored.substring(0, sep), Base64.NO_WRAP);
                byte[] ciphertext = Base64.decode(stored.substring(sep + 1), Base64.NO_WRAP);
                Cipher cipher = Cipher.getInstance(AES_GCM_TRANSFORMATION);
                cipher.init(
                    Cipher.DECRYPT_MODE,
                    getOrCreateSecretKey(false),
                    new GCMParameterSpec(GCM_TAG_BITS, iv)
                );
                byte[] plain = cipher.doFinal(ciphertext);
                result.put("value", new String(plain, StandardCharsets.UTF_8));
                call.resolve(result);
            } catch (
                BadPaddingException
                | InvalidKeyException
                | UnrecoverableKeyException
                | IllegalArgumentException e
            ) {
                // Keystore key rotated/invalidated or ciphertext corrupted: heal cleanly and return NULL.
                prefs.edit().remove(key).apply();
                result.put("value", JSONObject.NULL);
                call.resolve(result);
            } catch (Exception e) {
                call.reject(e.getMessage(), e);
            }
        });
    }

    @PluginMethod
    public void deleteSecret(final PluginCall call) {
        final String key = call.getString("key");
        if (key == null || key.isEmpty()) {
            call.reject("Missing key");
            return;
        }
        runOnExecutor(call, () -> {
            SharedPreferences prefs = getContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
            prefs.edit().remove(key).apply();
            call.resolve();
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
