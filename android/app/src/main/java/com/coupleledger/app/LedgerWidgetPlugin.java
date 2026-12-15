package com.coupleledger.app;

import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.view.inputmethod.InputMethodManager;
import android.webkit.WebView;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * 桌面小组件和 App 之间：
 *   update  App 每次改了账，把本月的汇总交给小组件
 *   take    App 取走「从小组件点进来要做什么」（比如直接打开记支出），取一次就清掉
 * 点小组件时 App 可能是冷启动，也可能在后台：两种情况都先存下来，等页面准备好了再取，
 * 同时发一个 action 事件，页面已经在前台时马上处理。
 */
@CapacitorPlugin(name = "LedgerWidget")
public class LedgerWidgetPlugin extends Plugin {

    private static final String SCHEME = "com.coupleledger.app";
    private String pending;

    @Override
    public void load() {
        Intent i = getActivity().getIntent();
        if (i != null) keep(i);
    }

    @Override
    protected void handleOnNewIntent(Intent intent) {
        super.handleOnNewIntent(intent);
        if (keep(intent)) {
            JSObject ret = new JSObject();
            ret.put("url", pending);
            notifyListeners("action", ret);
        }
    }

    private boolean keep(Intent intent) {
        // 从「最近任务」重新打开时系统会带上当初的 intent，那不是新的点击，忽略
        if ((intent.getFlags() & Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0) return false;
        Uri u = intent.getData();
        if (!Intent.ACTION_VIEW.equals(intent.getAction()) || u == null || !SCHEME.equals(u.getScheme())) return false;
        pending = u.toString();
        return true;
    }

    @PluginMethod
    public void take(PluginCall call) {
        JSObject ret = new JSObject();
        if (pending != null) ret.put("url", pending);
        pending = null;
        call.resolve(ret);
    }

    /** 金额框已经有光标了，把键盘弹出来（窗口刚回到前台时可能还没拿到焦点，稍后再试一次） */
    @PluginMethod
    public void showKeyboard(PluginCall call) {
        WebView wv = getBridge().getWebView();
        Runnable show = () -> {
            wv.requestFocus();
            InputMethodManager imm = (InputMethodManager) getContext().getSystemService(Context.INPUT_METHOD_SERVICE);
            if (imm != null) imm.showSoftInput(wv, InputMethodManager.SHOW_IMPLICIT);
        };
        wv.post(show);
        wv.postDelayed(show, 300);
        call.resolve();
    }

    @PluginMethod
    public void update(PluginCall call) {
        LedgerWidgets.save(getContext(), call.getData().toString());
        call.resolve();
    }
}
