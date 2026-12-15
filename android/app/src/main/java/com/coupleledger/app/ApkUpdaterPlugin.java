package com.coupleledger.app;

import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * 应用内更新：下载 GitHub Release 里的 APK，然后打开系统的安装界面。
 *
 * install({ url }) 返回 { status }：
 *   "installing"      已经打开系统安装界面
 *   "needPermission"  还没允许本应用安装应用，已经打开对应的设置页；允许后再调用一次即可（不用重新下载）
 * 下载过程中发出 "progress" 事件：{ done, total }（字节）
 */
@CapacitorPlugin(name = "ApkUpdater")
public class ApkUpdaterPlugin extends Plugin {

    private final ExecutorService executor = Executors.newSingleThreadExecutor();

    @PluginMethod
    public void install(PluginCall call) {
        String url = call.getString("url");
        if (url == null || !url.startsWith("https://")) {
            call.reject("下载地址不对");
            return;
        }
        executor.execute(() -> {
            try {
                File apk = download(url);
                getActivity().runOnUiThread(() -> {
                    try {
                        JSObject ret = new JSObject();
                        ret.put("status", openInstaller(apk));
                        call.resolve(ret);
                    } catch (Exception e) {
                        call.reject("打不开安装界面：" + e.getMessage());
                    }
                });
            } catch (Exception e) {
                call.reject("下载失败：" + e.getMessage());
            }
        });
    }

    /** 下载到缓存目录。同一个地址已经下载完整的话直接复用 */
    private File download(String url) throws Exception {
        File dir = new File(getContext().getCacheDir(), "updates");
        if (!dir.exists() && !dir.mkdirs()) throw new Exception("无法创建缓存目录");
        File apk = new File(dir, "update.apk");
        File marker = new File(dir, "update.url");
        if (apk.exists() && marker.exists() && url.equals(new String(Files.readAllBytes(marker.toPath()), StandardCharsets.UTF_8))) {
            return apk;
        }
        marker.delete();

        HttpURLConnection conn = (HttpURLConnection) new URL(url).openConnection();
        conn.setInstanceFollowRedirects(true); // GitHub 会跳转到下载服务器
        conn.setConnectTimeout(15000);
        conn.setReadTimeout(30000);
        int code = conn.getResponseCode();
        if (code != 200) throw new Exception("HTTP " + code);
        long total = conn.getContentLengthLong();
        File part = new File(dir, "update.apk.part");
        try (InputStream in = conn.getInputStream(); OutputStream out = new FileOutputStream(part)) {
            byte[] buf = new byte[64 * 1024];
            long done = 0;
            long lastSent = 0;
            int n;
            while ((n = in.read(buf)) > 0) {
                out.write(buf, 0, n);
                done += n;
                if (done - lastSent > 128 * 1024 || done == total) {
                    lastSent = done;
                    JSObject p = new JSObject();
                    p.put("done", done);
                    p.put("total", total);
                    notifyListeners("progress", p);
                }
            }
        } finally {
            conn.disconnect();
        }
        if (apk.exists()) apk.delete();
        if (!part.renameTo(apk)) throw new Exception("保存安装包失败");
        Files.write(marker.toPath(), url.getBytes(StandardCharsets.UTF_8));
        return apk;
    }

    private String openInstaller(File apk) {
        Context ctx = getContext();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !ctx.getPackageManager().canRequestPackageInstalls()) {
            Intent settings = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + ctx.getPackageName()));
            settings.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(settings);
            return "needPermission";
        }
        Uri uri = FileProvider.getUriForFile(ctx, ctx.getPackageName() + ".fileprovider", apk);
        Intent intent = new Intent(Intent.ACTION_VIEW);
        intent.setDataAndType(uri, "application/vnd.android.package-archive");
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
        ctx.startActivity(intent);
        return "installing";
    }
}
