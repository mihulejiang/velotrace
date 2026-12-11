package io.github.mihulejiang.velotrace;

import android.content.Context;
import android.content.SharedPreferences;
import android.database.Cursor;
import android.database.sqlite.SQLiteCursor;
import android.database.sqlite.SQLiteDatabase;
import android.database.sqlite.SQLiteProgram;
import android.database.sqlite.SQLiteStatement;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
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
import java.nio.charset.StandardCharsets;
import java.security.InvalidKeyException;
import java.security.KeyStore;
import java.security.KeyStoreException;
import java.security.UnrecoverableKeyException;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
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

    private final ExecutorService executor = Executors.newSingleThreadExecutor();
    private SQLiteDatabase database;
    private String openedDbPath;

    @Override
    protected void handleOnDestroy() {
        executor.execute(() -> {
            if (database != null && database.isOpen()) {
                database.close();
            }
            database = null;
        });
        executor.shutdown();
        super.handleOnDestroy();
    }

    private File getSandboxRoot() throws IOException {
        File root = new File(getContext().getFilesDir(), "velotrace");
        if (!root.exists() && !root.mkdirs()) {
            throw new IOException("Unable to create velotrace sandbox directory");
        }
        return root;
    }

    private File resolveSandboxFile(String relPath) throws IOException {
        if (relPath == null || relPath.isEmpty() || relPath.indexOf('\0') >= 0) {
            throw new IOException("Invalid sandbox path");
        }
        String normalized = relPath.replace('\\', '/').replaceAll("^/+", "");
        if (normalized.isEmpty()) {
            throw new IOException("Invalid sandbox path");
        }
        for (String seg : normalized.split("/", -1)) {
            if (seg.isEmpty() || ".".equals(seg) || "..".equals(seg)) {
                throw new IOException("Invalid sandbox path segment");
            }
        }
        File root = getSandboxRoot().getCanonicalFile();
        File target = new File(root, normalized).getCanonicalFile();
        String rootPrefix = root.getPath().endsWith(File.separator)
            ? root.getPath()
            : root.getPath() + File.separator;
        if (!target.getPath().startsWith(rootPrefix)) {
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

    private static int executeSingle(SQLiteDatabase db, String sql, JSONArray params) throws JSONException {
        String trimmed = sql.trim();
        String upper = trimmed.toUpperCase();
        if (upper.startsWith("PRAGMA")) {
            try (Cursor cursor = db.rawQuery(trimmed, null)) {
                cursor.moveToFirst();
                return 0;
            }
        }
        try (SQLiteStatement stmt = db.compileStatement(trimmed)) {
            bindArgs(stmt, params);
            if (upper.startsWith("INSERT")) {
                long rowId = stmt.executeInsert();
                return rowId >= 0 ? 1 : 0;
            }
            if (upper.startsWith("UPDATE") || upper.startsWith("DELETE")) {
                return stmt.executeUpdateDelete();
            }
            stmt.execute();
            return 0;
        }
    }

    @PluginMethod
    public void open(final PluginCall call) {
        final String dbName = call.getString("dbName", "velotrace.db");
        executor.execute(() -> {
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
        executor.execute(() -> {
            try {
                SQLiteDatabase db = ensureOpen("velotrace.db");
                String trimmed = sql.trim();
                String upper = trimmed.toUpperCase();
                int changes = 0;
                long lastRowId = 0;
                if (upper.startsWith("PRAGMA")) {
                    try (Cursor cursor = db.rawQuery(trimmed, null)) {
                        cursor.moveToFirst();
                    }
                } else {
                    try (SQLiteStatement stmt = db.compileStatement(trimmed)) {
                        bindArgs(stmt, params);
                        if (upper.startsWith("INSERT")) {
                            lastRowId = stmt.executeInsert();
                            changes = lastRowId >= 0 ? 1 : 0;
                        } else if (upper.startsWith("UPDATE") || upper.startsWith("DELETE")) {
                            changes = stmt.executeUpdateDelete();
                        } else {
                            stmt.execute();
                        }
                    }
                }
                JSObject result = new JSObject();
                result.put("changes", changes);
                result.put("lastInsertRowid", lastRowId);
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
        executor.execute(() -> {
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
        final JSONArray statements = call.getArray("statements", new JSArray());
        executor.execute(() -> {
            try {
                SQLiteDatabase db = ensureOpen("velotrace.db");
                int totalChanges = 0;
                db.beginTransactionNonExclusive();
                try {
                    for (int i = 0; i < statements.length(); i++) {
                        JSONObject stmtObj = statements.getJSONObject(i);
                        String sql = stmtObj.optString("sql", "");
                        if (sql.isEmpty()) continue;
                        JSONArray params = stmtObj.optJSONArray("params");
                        totalChanges += executeSingle(db, sql, params);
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

    @PluginMethod
    public void writeFile(final PluginCall call) {
        final String relPath = call.getString("path");
        final String b64 = call.getString("dataBase64");
        if (relPath == null || b64 == null) {
            call.reject("Missing path or dataBase64");
            return;
        }
        executor.execute(() -> {
            File tmp = null;
            try {
                byte[] data = Base64.decode(b64, Base64.DEFAULT);
                File target = resolveSandboxFile(relPath);
                File parent = target.getParentFile();
                if (parent != null && !parent.exists() && !parent.mkdirs()) {
                    throw new IOException("Unable to create parent directory");
                }
                tmp = new File(parent, target.getName() + "." + UUID.randomUUID().toString() + ".tmp");
                try (FileOutputStream out = new FileOutputStream(tmp)) {
                    out.write(data);
                    out.getFD().sync();
                }
                // Atomic same-directory rename on POSIX; only fall back to delete+rename if renameTo refuses overwrite.
                if (!tmp.renameTo(target)) {
                    if (target.exists() && (!target.delete() || !tmp.renameTo(target))) {
                        throw new IOException("Unable to finalize target file");
                    }
                    if (!target.exists() && !tmp.renameTo(target)) {
                        throw new IOException("Unable to finalize target file");
                    }
                }
                tmp = null;
                JSObject result = new JSObject();
                result.put("size", data.length);
                call.resolve(result);
            } catch (Exception e) {
                if (tmp != null && tmp.exists()) {
                    tmp.delete();
                }
                call.reject(e.getMessage(), e);
            }
        });
    }

    @PluginMethod
    public void readFile(final PluginCall call) {
        final String relPath = call.getString("path");
        if (relPath == null) {
            call.reject("Missing path");
            return;
        }
        executor.execute(() -> {
            try {
                File target = resolveSandboxFile(relPath);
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
        executor.execute(() -> {
            try {
                File target = resolveSandboxFile(relPath);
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
        executor.execute(() -> {
            try {
                File target = resolveSandboxFile(relPath);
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
        executor.execute(() -> {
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
        executor.execute(() -> {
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
        executor.execute(() -> {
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
