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
import android.graphics.PorterDuff;
import android.graphics.PorterDuffXfermode;
import android.graphics.RectF;
import android.net.Uri;
import android.widget.RemoteViews;
import java.util.Calendar;
import java.util.Locale;
import org.json.JSONObject;

/**
 * 桌面小组件的公共部分：数据由 App 算好后通过 LedgerWidgetPlugin 存进来，这里只负责画。
 * 存的数据：{ month: "2026-12", mine: {out, in}, couple: {me, ta, shareMe, shareTa, gap, prevGap, allGap}, names: {me, ta}, colors: {me, ta, out, in} }，金额是分。
 * couple.me / ta 是实际付的；shareMe / shareTa 是付出占比用的分量（只给对方的算两倍）；
 * gap / prevGap / allGap 是本月、上月累计、全部累计的差额（要扯平还多出多少），都由 App 算好。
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
            v.setTextViewText(R.id.w_title, monthLabel());
            v.setTextViewText(R.id.w_total, money(me + ta));
            // 本月差额（和 App 首页「本月」那行一样）：写在付出多的一方的金额下面
            long gap = has(d, "gap") ? amount(d, "couple", "gap") : me - ta;
            v.setTextViewText(R.id.w_left_gap, gap > 0 ? "+" + money(gap) : "");
            v.setTextViewText(R.id.w_right_gap, gap < 0 ? "+" + money(-gap) : "");
            v.setTextColor(R.id.w_left_gap, cMe);
            v.setTextColor(R.id.w_right_gap, cTa);
            // 付出占比：只给对方的算两倍（App 算好的分量），没有记录时比例条两边一样长
            long sMe = has(d, "shareMe") ? amount(d, "couple", "shareMe") : me;
            long sTa = has(d, "shareTa") ? amount(d, "couple", "shareTa") : ta;
            long sum = sMe + sTa;
            double pm = sum > 0 ? sMe * 100.0 / sum : 50;
            v.setTextViewText(R.id.w_left_pct, sum > 0 ? Math.round(pm) + "%" : "");
            v.setTextViewText(R.id.w_right_pct, sum > 0 ? Math.round(100 - pm) + "%" : "");
            v.setImageViewBitmap(R.id.w_ratio, ratioBar(pm / 100, cMe, cTa));
            long[] cum = cumulativeGaps(d);
            setGap(v, R.id.w_cum1, cum[0], cMe, cTa);
            setGap(v, R.id.w_cum2, cum[1], cMe, cTa);
        }
        v.setTextViewText(R.id.w_left_label, nMe);
        v.setTextViewText(R.id.w_right_label, nTa);
        v.setTextColor(R.id.w_left_label, cMe);
        v.setTextColor(R.id.w_right_label, cTa);
        v.setTextViewText(R.id.w_left, money(me));
        v.setTextViewText(R.id.w_right, money(ta));
        v.setTextViewText(R.id.w_btn_left_text, nMe + "付");
        v.setTextViewText(R.id.w_btn_right_text, nTa + "付");
        v.setInt(R.id.w_btn_left_bg, "setColorFilter", cMe);
        v.setInt(R.id.w_btn_right_bg, "setColorFilter", cTa);
        v.setOnClickPendingIntent(R.id.w_root, open(ctx, 20, "open?book=couple"));
        v.setOnClickPendingIntent(R.id.w_btn_left, open(ctx, 21, "new?book=couple&who=me"));
        v.setOnClickPendingIntent(R.id.w_btn_right, open(ctx, 22, "new?book=couple&who=ta"));
        return v;
    }

    /** 旧版本 App 存的数据没有 gap / shareMe / shareTa，这时退回用实际付的金额 */
    private static boolean has(JSONObject d, String key) {
        JSONObject c = d.optJSONObject("couple");
        return c != null && c.has(key);
    }

    /**
     * 比例条：左边 left（0 到 1）是我的颜色，右边是 TA 的颜色，中间留一道缝，两头圆角。
     * RemoteViews 不能动态改宽度比例，所以直接画成图片，ImageView 横向拉满。
     */
    private static Bitmap ratioBar(double left, int cLeft, int cRight) {
        final int w = 600, h = 12;
        final float r = h / 2f, seam = 3f;
        Bitmap b = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888);
        Canvas c = new Canvas(b);
        RectF all = new RectF(0, 0, w, h);
        Paint p = new Paint(Paint.ANTI_ALIAS_FLAG);
        p.setColor(cRight);
        c.drawRoundRect(all, r, r, p);
        float split = (float) (w * Math.max(0, Math.min(1, left)));
        if (split > 0) {
            c.save();
            c.clipRect(0, 0, split, h);
            p.setColor(cLeft);
            c.drawRoundRect(all, r, r, p);
            c.restore();
        }
        if (split > 0 && split < w) {
            Paint clear = new Paint();
            clear.setXfermode(new PorterDuffXfermode(PorterDuff.Mode.CLEAR));
            c.drawRect(split - seam / 2, 0, split + seam / 2, h, clear);
        }
        return b;
    }

    /** 只写金额，颜色表示谁付出多；持平是灰色 $0.00 */
    private static void setGap(RemoteViews v, int id, long gap, int cMe, int cTa) {
        v.setTextViewText(id, money(Math.abs(gap)));
        v.setTextColor(id, gap > 0 ? cMe : gap < 0 ? cTa : Color.parseColor("#7a8095"));
    }

    /**
     * { 上月累计, 全部累计 }（要扯平我还多出多少，负数是 TA 多出；和 App 首页一样）。
     * 跨月了而 App 还没打开：没有新记录，全部累计不变；
     * 存的那个月正好是上个月，它的差额就成了新的「上月累计」，否则是 0。
     */
    private static long[] cumulativeGaps(JSONObject d) {
        JSONObject c = d.optJSONObject("couple");
        if (c == null) return new long[] { 0, 0 };
        long all = c.optLong("allGap", 0);
        String stored = d.optString("month");
        if (currentMonth().equals(stored)) return new long[] { c.optLong("prevGap", 0), all };
        Calendar prev = Calendar.getInstance();
        prev.add(Calendar.MONTH, -1);
        String prevMonth = String.format(Locale.US, "%04d-%02d", prev.get(Calendar.YEAR), prev.get(Calendar.MONTH) + 1);
        long monthGap = c.has("gap") ? c.optLong("gap", 0) : c.optLong("me", 0) - c.optLong("ta", 0);
        long last = prevMonth.equals(stored) ? monthGap : 0;
        return new long[] { last, all };
    }
}
