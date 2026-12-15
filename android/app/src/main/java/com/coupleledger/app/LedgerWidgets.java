package com.coupleledger.app;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.RectF;
import android.net.Uri;
import android.widget.RemoteViews;
import java.util.Calendar;
import java.util.Locale;
import org.json.JSONObject;

/**
 * 桌面小组件的公共部分：数据由 App 算好后通过 LedgerWidgetPlugin 存进来，这里只负责画。
 * 存的数据：{ month: "2026-12", mine: {out, in}, couple: {me, ta}, names: {me, ta}, colors: {me, ta, out, in} }，金额是分。
 * 到了新的月份而 App 还没打开过，就显示新月份、金额从 0 开始。
 */
final class LedgerWidgets {

    static final String PREFS = "ledger_widget";
    static final String KEY = "data";
    private static final String SCHEME = "com.coupleledger.app://";

    private LedgerWidgets() {}

    static void save(Context ctx, String json) {
        ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString(KEY, json).apply();
        refreshAll(ctx);
    }

    static void refreshAll(Context ctx) {
        AppWidgetManager mgr = AppWidgetManager.getInstance(ctx);
        int[] ids = mgr.getAppWidgetIds(new ComponentName(ctx, MineWidget.class));
        if (ids.length > 0) mgr.updateAppWidget(ids, mineViews(ctx, false));
        ids = mgr.getAppWidgetIds(new ComponentName(ctx, MineWidgetSmall.class));
        if (ids.length > 0) mgr.updateAppWidget(ids, mineViews(ctx, true));
        ids = mgr.getAppWidgetIds(new ComponentName(ctx, CoupleWidget.class));
        if (ids.length > 0) mgr.updateAppWidget(ids, coupleViews(ctx, false));
        ids = mgr.getAppWidgetIds(new ComponentName(ctx, CoupleWidgetSmall.class));
        if (ids.length > 0) mgr.updateAppWidget(ids, coupleViews(ctx, true));
    }

    /* ---------- 数据 ---------- */

    private static JSONObject data(Context ctx) {
        try {
            String s = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY, null);
            if (s != null) return new JSONObject(s);
        } catch (Exception ignored) {}
        return new JSONObject();
    }

    private static String currentMonth() {
        Calendar c = Calendar.getInstance();
        return String.format(Locale.US, "%04d-%02d", c.get(Calendar.YEAR), c.get(Calendar.MONTH) + 1);
    }

    private static String monthLabel() {
        return (Calendar.getInstance().get(Calendar.MONTH) + 1) + "月";
    }

    /** 本月的数：存的不是本月（跨月了），就当 0 */
    private static long amount(JSONObject d, String book, String key) {
        if (!currentMonth().equals(d.optString("month"))) return 0;
        JSONObject b = d.optJSONObject(book);
        return b == null ? 0 : b.optLong(key, 0);
    }

    private static int color(JSONObject d, String key, String fallback) {
        JSONObject c = d.optJSONObject("colors");
        try {
            return Color.parseColor(c != null ? c.optString(key, fallback) : fallback);
        } catch (Exception e) {
            return Color.parseColor(fallback);
        }
    }

    private static String name(JSONObject d, String key, String fallback) {
        JSONObject n = d.optJSONObject("names");
        String s = n != null ? n.optString(key, "") : "";
        return s.isEmpty() ? fallback : s;
    }

    static String money(long cents) {
        String s = String.format(Locale.US, "$%,.2f", Math.abs(cents) / 100.0);
        return cents < 0 ? "-" + s : s;
    }

    /* ---------- 点击：打开 App 的对应页面 ---------- */

    private static PendingIntent open(Context ctx, int code, String path) {
        Intent i = new Intent(Intent.ACTION_VIEW, Uri.parse(SCHEME + path), ctx, MainActivity.class);
        i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        return PendingIntent.getActivity(ctx, code, i, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    /* ---------- 个人账本（small = 4x1：没有标题行，只有两个数和两个按钮） ---------- */

    static RemoteViews mineViews(Context ctx, boolean small) {
        JSONObject d = data(ctx);
        long out = amount(d, "mine", "out");
        long in = amount(d, "mine", "in");
        long bal = in - out;
        int cOut = color(d, "out", "#ef7d3c");
        int cIn = color(d, "in", "#17a673");

        RemoteViews v = new RemoteViews(ctx.getPackageName(), small ? R.layout.widget_mine_small : R.layout.widget_mine);
        if (small) {
            v.setTextViewText(R.id.w_left_label, monthLabel() + "支出");
            v.setTextViewText(R.id.w_right_label, "收入");
        } else {
            v.setTextViewText(R.id.w_title, monthLabel() + " 结余");
            v.setTextViewText(R.id.w_total, money(bal));
            v.setTextColor(R.id.w_total, bal < 0 ? Color.parseColor("#e0475a") : bal > 0 ? cIn : Color.parseColor("#7a8095"));
        }
        v.setTextViewText(R.id.w_left, money(out));
        v.setTextViewText(R.id.w_right, money(in));
        v.setTextColor(R.id.w_left_label, cOut);
        v.setTextColor(R.id.w_right_label, cIn);
        v.setInt(R.id.w_btn_left_bg, "setColorFilter", cOut);
        v.setInt(R.id.w_btn_right_bg, "setColorFilter", cIn);
        v.setOnClickPendingIntent(R.id.w_root, open(ctx, 10, "open?book=mine"));
        v.setOnClickPendingIntent(R.id.w_btn_left, open(ctx, 11, "new?book=mine&who=out"));
        v.setOnClickPendingIntent(R.id.w_btn_right, open(ctx, 12, "new?book=mine&who=in"));
        return v;
    }

    /* ---------- 双人账本（small = 4x1：没有标题行和比例条） ---------- */

    static RemoteViews coupleViews(Context ctx, boolean small) {
        JSONObject d = data(ctx);
        long me = amount(d, "couple", "me");
        long ta = amount(d, "couple", "ta");
        int cMe = color(d, "me", "#3b7cf0");
        int cTa = color(d, "ta", "#ec5a96");
        String nMe = name(d, "me", "我");
        String nTa = name(d, "ta", "TA");

        RemoteViews v = new RemoteViews(ctx.getPackageName(), small ? R.layout.widget_couple_small : R.layout.widget_couple);
        if (!small) {
            v.setTextViewText(R.id.w_title, monthLabel() + " 一共");
            v.setTextViewText(R.id.w_total, money(me + ta));
            v.setImageViewBitmap(R.id.w_bar, splitBar(ctx, me, ta, cMe, cTa));
        }
        v.setTextViewText(R.id.w_left_label, nMe);
        v.setTextViewText(R.id.w_right_label, nTa);
        v.setTextColor(R.id.w_left_label, cMe);
        v.setTextColor(R.id.w_right_label, cTa);
        v.setTextViewText(R.id.w_left, money(me));
        v.setTextViewText(R.id.w_right, money(ta));
        v.setTextViewText(R.id.w_btn_left_text, nMe + "付了");
        v.setTextViewText(R.id.w_btn_right_text, nTa + "付了");
        v.setInt(R.id.w_btn_left_bg, "setColorFilter", cMe);
        v.setInt(R.id.w_btn_right_bg, "setColorFilter", cTa);
        v.setOnClickPendingIntent(R.id.w_root, open(ctx, 20, "open?book=couple"));
        v.setOnClickPendingIntent(R.id.w_btn_left, open(ctx, 21, "new?book=couple&who=me"));
        v.setOnClickPendingIntent(R.id.w_btn_right, open(ctx, 22, "new?book=couple&who=ta"));
        return v;
    }

    /** 我 / TA 比例条：圆角，两段中间留一点空 */
    private static Bitmap splitBar(Context ctx, long a, long b, int ca, int cb) {
        float dp = ctx.getResources().getDisplayMetrics().density;
        int w = Math.round(320 * dp), h = Math.round(6 * dp);
        float r = h / 2f, gap = 2 * dp;
        Bitmap bmp = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888);
        Canvas cv = new Canvas(bmp);
        Paint p = new Paint(Paint.ANTI_ALIAS_FLAG);
        if (a + b <= 0) {
            p.setColor(Color.parseColor("#eceef4"));
            cv.drawRoundRect(new RectF(0, 0, w, h), r, r, p);
            return bmp;
        }
        float split = w * (a / (float) (a + b));
        if (a > 0) {
            p.setColor(ca);
            cv.drawRoundRect(new RectF(0, 0, b > 0 ? split - gap / 2 : w, h), r, r, p);
        }
        if (b > 0) {
            p.setColor(cb);
            cv.drawRoundRect(new RectF(a > 0 ? split + gap / 2 : 0, 0, w, h), r, r, p);
        }
        return bmp;
    }
}
