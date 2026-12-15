package com.coupleledger.app;

import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.Context;

/** 桌面小组件：双人账本（本月一共、我和 TA 各付了多少） */
public class CoupleWidget extends AppWidgetProvider {

    @Override
    public void onUpdate(Context ctx, AppWidgetManager mgr, int[] ids) {
        mgr.updateAppWidget(ids, LedgerWidgets.coupleViews(ctx, false));
    }
}
