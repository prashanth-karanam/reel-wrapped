package com.reelwrapped.app;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.database.MatrixCursor;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.provider.OpenableColumns;

import java.io.File;
import java.io.FileNotFoundException;

/**
 * Serves only the downloaded update APK from cache/updates/ to Android's
 * package installer without needing AndroidX FileProvider.
 */
public class ApkFileProvider extends ContentProvider {
    public static final String UPDATE_FILE_NAME = "instaone-update.apk";

    @Override
    public boolean onCreate() {
        return true;
    }

    private File resolveApkFile(Uri uri) {
        Context ctx = getContext();
        if (ctx == null || uri == null) return null;
        String last = uri.getLastPathSegment();
        if (!UPDATE_FILE_NAME.equals(last)) return null;
        File dir = new File(ctx.getCacheDir(), "updates");
        return new File(dir, UPDATE_FILE_NAME);
    }

    @Override
    public ParcelFileDescriptor openFile(Uri uri, String mode) throws FileNotFoundException {
        if (mode == null || !mode.equals("r")) {
            throw new FileNotFoundException("Read-only provider");
        }
        File file = resolveApkFile(uri);
        if (file == null || !file.exists()) {
            throw new FileNotFoundException("APK not found");
        }
        return ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY);
    }

    @Override
    public Cursor query(Uri uri, String[] projection, String selection, String[] selectionArgs, String sortOrder) {
        File file = resolveApkFile(uri);
        String[] cols = projection != null
                ? projection
                : new String[]{OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE};
        MatrixCursor cursor = new MatrixCursor(cols, 1);
        Object[] row = new Object[cols.length];
        for (int i = 0; i < cols.length; i++) {
            if (OpenableColumns.DISPLAY_NAME.equals(cols[i])) {
                row[i] = UPDATE_FILE_NAME;
            } else if (OpenableColumns.SIZE.equals(cols[i])) {
                row[i] = (file != null && file.exists()) ? file.length() : 0L;
            }
        }
        cursor.addRow(row);
        return cursor;
    }

    @Override
    public String getType(Uri uri) {
        return resolveApkFile(uri) != null ? "application/vnd.android.package-archive" : null;
    }

    @Override
    public Uri insert(Uri uri, ContentValues values) {
        return null;
    }

    @Override
    public int delete(Uri uri, String selection, String[] selectionArgs) {
        return 0;
    }

    @Override
    public int update(Uri uri, ContentValues values, String selection, String[] selectionArgs) {
        return 0;
    }
}
