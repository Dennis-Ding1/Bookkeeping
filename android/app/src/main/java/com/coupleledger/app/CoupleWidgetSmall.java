package com.coupleledger.app;

import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.Context;

/** 桌面小组件 4x1：双人账本的两个数 + 两个按钮 */
public class CoupleWidgetSmall extends AppWidgetProvider {

    @Override
    public void onUpdate(Context ctx, AppWidgetManager mgr, int[] ids) {
        mgr.updateAppWidget(ids, LedgerWidgets.coupleViews(ctx, true));
    }
}
