package com.coupleledger.app;

import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.Context;

/** 桌面小组件：个人账本（本月支出、收入、结余） */
public class MineWidget extends AppWidgetProvider {

    @Override
    public void onUpdate(Context ctx, AppWidgetManager mgr, int[] ids) {
        mgr.updateAppWidget(ids, LedgerWidgets.mineViews(ctx, false));
    }
}
