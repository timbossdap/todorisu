package com.mizusuite.app

import android.Manifest
import android.app.Activity
import android.app.AlarmManager
import android.app.NotificationManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.media.RingtoneManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Message
import android.provider.Settings
import android.webkit.CookieManager
import android.webkit.JavascriptInterface
import android.webkit.WebChromeClient
import android.webkit.WebView
import android.webkit.WebViewClient
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import androidx.core.app.ActivityCompat
import androidx.core.content.IntentCompat
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import org.json.JSONObject
import java.util.concurrent.TimeUnit

class MainActivity : Activity() {

    private lateinit var webView: WebView
    private var backRequestInFlight = false
    private val pickAlarmSoundRequest = 2002

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)

        NotificationHelper.ensureChannel(this)
        requestNotificationPermissionIfNeeded()

        webView = findViewById(R.id.webView)
        webView.setBackgroundColor(android.graphics.Color.parseColor("#171015"))
        webView.settings.javaScriptEnabled = true
        webView.settings.domStorageEnabled = true
        webView.settings.useWideViewPort = true
        webView.settings.loadWithOverviewMode = true
        webView.settings.setSupportZoom(true)
        webView.settings.setBuiltInZoomControls(true)
        webView.settings.setDisplayZoomControls(false)
        webView.settings.setCacheMode(WebSettings.LOAD_DEFAULT)
        // Google signs the account in with its own cookies and finishes in a
        // popup on some account types. Without both of these the Google step
        // completes and the app is handed nothing back, which looks like a
        // blank page after the password/2FA screen.
        val cookies = CookieManager.getInstance()
        cookies.setAcceptCookie(true)
        cookies.setAcceptThirdPartyCookies(webView, true)
        webView.settings.javaScriptCanOpenWindowsAutomatically = true
        webView.webChromeClient = object : WebChromeClient() {
            // Google Identity Services (Gmail connect) and some Google sign-in
            // pages open their own window. A WebView with no WebChromeClient
            // drops that window silently, which leaves the Google step looking
            // finished with nothing on screen afterwards.
            override fun onCreateWindow(
                view: WebView,
                isDialog: Boolean,
                isUserGesture: Boolean,
                resultMsg: Message
            ): Boolean {
                val popup = WebView(this@MainActivity)
                popup.settings.javaScriptEnabled = true
                popup.settings.domStorageEnabled = true
                CookieManager.getInstance().setAcceptThirdPartyCookies(popup, true)
                popup.webViewClient = object : WebViewClient() {
                    override fun onPageStarted(v: WebView, url: String, favicon: android.graphics.Bitmap?) {
                        super.onPageStarted(v, url, favicon)
                        // Google and Supabase pages stay in the popup. The
                        // moment the popup comes back to Mizusuite it is done:
                        // finish in the real page so supabase-js sees the
                        // tokens on its own URL instead of a stray window.
                        if (!url.startsWith(Constants.WEB_APP_URL)) return
                        webView.loadUrl(url)
                        webView.post { try { v.destroy() } catch (_: Exception) {} }
                    }
                }
                (resultMsg.obj as WebView.WebViewTransport).webView = popup
                resultMsg.sendToTarget()
                return true
            }
        }
        webView.webViewClient = object : WebViewClient() {
            override fun onPageFinished(view: WebView, url: String) {
                super.onPageFinished(view, url)
                view.loadUrl("javascript:(function() { " +
                    "var m = document.querySelector('meta[name=viewport]'); " +
                    "if (m) { m.setAttribute('content', 'width=device-width, initial-scale=1.0, maximum-scale=5.0'); } " +
                    "document.documentElement.style.height = '100%'; " +
                    "document.body.style.height = '100vh'; " +
                    "document.body.style.overflow = 'hidden'; " +
                    "})()")
            }
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                return false
            }
        }
        webView.addJavascriptInterface(JsBridge(), "AndroidBridge")
        webView.settings.setUserAgentString(String.format("Mozilla/5.0 (Linux; Android %s) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36", Build.VERSION.RELEASE))
        // A per-tool launcher icon (or a mizusuite:// link) opens that tool on a
        // cold start; without one the app opens on Tasks as before.
        webView.loadUrl(Constants.webUrlForTool(resolveRequestedTool(intent)))

        // If we already have a saved session from a previous run, make sure
        // the periodic sync is scheduled (covers the case where the app was
        // reinstalled or data cleared and then the WebView restores login).
        // Also run an immediate one-time sync so the persistent notification
        // is up to date as soon as the app is opened, not just every 15 min.
        if (TokenStore.accessToken(this) != null) {
            schedulePeriodicSync()
            requestImmediateSync()
        }
    }

    /**
     * The app is singleTask, so tapping another tool's launcher icon while it is
     * already open lands here instead of starting a second WebView. Hand the new
     * tool to the page that is already running; fall back to a fresh load with
     * the tool in the URL if the page cannot switch on its own.
     */
    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        val tool = resolveRequestedTool(intent) ?: return
        if (!::webView.isInitialized) return
        // "missing" means the running page predates this feature (cached build),
        // so fall back to a fresh load with the tool in the URL. A page that
        // answers "ok" switched tools itself; "queued" is waiting for sign-in.
        val js = "(function(){try{if(typeof window.mizusuiteOpenTool!=='function')return 'missing';" +
            "window.mizusuiteOpenTool(${JSONObject.quote(tool)});return 'ok';}catch(e){return 'missing';}})()"
        webView.evaluateJavascript(js) { result ->
            if (result != null && result.contains("missing")) {
                webView.loadUrl(Constants.webUrlForTool(tool))
            }
        }
    }

    /**
     * Which suite tool this launch asked for, if any. Three sources, in order:
     * an explicit intent extra, a mizusuite://<tool> deep link, and the tool
     * name stored in the launched activity-alias' meta-data.
     */
    @Suppress("DEPRECATION")
    private fun resolveRequestedTool(intent: Intent?): String? {
        if (intent == null) return null

        intent.getStringExtra(Constants.TOOL_EXTRA)?.let { extra ->
            val tool = extra.lowercase()
            if (Constants.TOOLS.contains(tool)) return tool
        }

        intent.data?.let { uri ->
            val fromLink = (uri.host ?: uri.path?.trimStart('/'))?.lowercase()
            val tool = fromLink?.takeIf { Constants.TOOLS.contains(it) }
                ?: uri.getQueryParameter("tool")?.lowercase()
            if (tool != null && Constants.TOOLS.contains(tool)) return tool
        }

        val component = intent.component ?: return null

        // Belt and braces: the alias class names are ToolTasks / ToolCalendar /
        // ToolMail / ToolWord, so the tool can be recovered even if meta-data is
        // missing. MainActivity itself maps to nothing here.
        val aliasTool = component.className.substringAfterLast('.')
            .removePrefix("Tool")
            .lowercase()
        if (component.className.contains("Tool") && Constants.TOOLS.contains(aliasTool)) return aliasTool

        return try {
            val info = packageManager.getActivityInfo(component, PackageManager.GET_META_DATA)
            val tool = info.metaData?.getString("mizusuite.tool")?.lowercase()
            if (tool != null && Constants.TOOLS.contains(tool)) tool else null
        } catch (_: Exception) {
            null
        }
    }

    override fun onResume() {
        super.onResume()
        TokenStore.setForeground(this, true)
        if (TokenStore.accessToken(this) != null) {
            requestImmediateSync()
        }
        // Ask the web app to pull remote changes as soon as the app comes
        // back to the foreground, even if the WebView missed visibilitychange.
        if (::webView.isInitialized) {
            webView.postDelayed({
                webView.evaluateJavascript("window.dispatchEvent(new Event('focus'));", null)
            }, 500)
        }
    }

    override fun onPause() {
        TokenStore.setForeground(this, false)
        super.onPause()
    }

    /**
     * Let the web app unwind its own pages first (settings detail -> settings
     * list, open sheets, drawer, previous view). Only exit when it reports
     * that there is nothing left to go back to.
     */
    @Suppress("DEPRECATION", "OVERRIDE_DEPRECATION")
    override fun onBackPressed() {
        if (!::webView.isInitialized || backRequestInFlight) {
            return
        }
        backRequestInFlight = true
        webView.evaluateJavascript(
            "(function(){try{return !!(window.handleAndroidBack && window.handleAndroidBack());}catch(e){return false;}})()"
        ) { result ->
            backRequestInFlight = false
            if (result == "true") return@evaluateJavascript
            if (webView.canGoBack()) webView.goBack() else finish()
        }
    }

    @Deprecated("Deprecated in Android, but this activity hosts the system ringtone picker")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode != pickAlarmSoundRequest || resultCode != RESULT_OK) return

        val picked = data?.let {
            IntentCompat.getParcelableExtra(it, RingtoneManager.EXTRA_RINGTONE_PICKED_URI, Uri::class.java)
        }
        // null is the picker's "Silent" choice; "" stores that explicitly
        // instead of changing it back to the system default.
        TokenStore.setAlarmSoundUri(applicationContext, picked?.toString() ?: "")
        notifyAlarmSoundChanged()
    }

    private fun notifyAlarmSoundChanged() {
        if (!::webView.isInitialized) return
        val label = NotificationHelper.alarmSoundLabel(this)
        webView.evaluateJavascript(
            "window.onNativeAlarmSoundChanged && window.onNativeAlarmSoundChanged(${JSONObject.quote(label)});",
            null
        )
    }

    private fun requestNotificationPermissionIfNeeded() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            if (ActivityCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS)
                != PackageManager.PERMISSION_GRANTED
            ) {
                ActivityCompat.requestPermissions(this, arrayOf(Manifest.permission.POST_NOTIFICATIONS), 1001)
            }
        }
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode == 1001) {
            requestImmediateSync()
        }
    }

    private fun requestImmediateSync() {
        WorkManager.getInstance(applicationContext).enqueue(
            OneTimeWorkRequestBuilder<SyncWorker>().build()
        )
    }

    private fun schedulePeriodicSync() {
        // 15 minutes is the shortest interval WorkManager allows for periodic work.
        val request = PeriodicWorkRequestBuilder<SyncWorker>(15, TimeUnit.MINUTES).build()
        WorkManager.getInstance(applicationContext).enqueueUniquePeriodicWork(
            Constants.SYNC_WORK_NAME,
            ExistingPeriodicWorkPolicy.KEEP,
            request
        )
    }

    /** Exposed to the web app's JS so it can hand off the logged-in session. */
    inner class JsBridge {
        @JavascriptInterface
        fun onAuth(accessToken: String, refreshToken: String, userId: String) {
            onAuthSession(accessToken, refreshToken, userId, "0")
        }

        @JavascriptInterface
        fun onAuthSession(accessToken: String, refreshToken: String, userId: String, expiresAt: String) {
            val expiryMillis = expiresAt.toLongOrNull()?.let { seconds ->
                if (seconds > 10_000_000_000L) seconds else seconds * 1000L
            } ?: 0L
            TokenStore.save(applicationContext, accessToken, refreshToken, userId, expiryMillis)
            schedulePeriodicSync()
            requestImmediateSync()
        }

        /** Returns the native copy of the session, including tokens refreshed in the background. */
        @JavascriptInterface
        fun getSession(): String = TokenStore.sessionJson(applicationContext)

        @JavascriptInterface
        fun requestSync() {
            if (TokenStore.accessToken(applicationContext) != null) {
                requestImmediateSync()
            }
        }

        @JavascriptInterface
        fun onSignOut() {
            SyncWorker.cancelAllScheduledAlarms(applicationContext)
            TokenStore.clear(applicationContext)
            WorkManager.getInstance(applicationContext).cancelUniqueWork(Constants.SYNC_WORK_NAME)
            NotificationHelper.cancelSummaryNotification(applicationContext)
        }

        @JavascriptInterface
        fun getNotificationStatus(): String {
            val manager = getSystemService(Context.ALARM_SERVICE) as AlarmManager
            val exact = Build.VERSION.SDK_INT < Build.VERSION_CODES.S || manager.canScheduleExactAlarms()
            val notifications = NotificationHelper.hasNotificationPermission(this@MainActivity)
            return JSONObject()
                .put("appNotificationsEnabled", notifications)
                .put("exactAlarmsAllowed", exact)
                .put("channelEnabled", NotificationHelper.isChannelEnabled(this@MainActivity, Constants.NOTIF_CHANNEL_ID))
                .put("notificationsEnabled", TokenStore.notificationsEnabled(this@MainActivity))
                .put("bypassSilentEnabled", TokenStore.bypassSilentEnabled(this@MainActivity))
                .put("silencedNow", NotificationHelper.isSilenced(this@MainActivity))
                .put("alarmSoundLabel", NotificationHelper.alarmSoundLabel(this@MainActivity))
                .toString()
        }

        @JavascriptInterface
        fun requestNotificationPermission() {
            runOnUiThread { requestNotificationPermissionIfNeeded() }
        }

        @JavascriptInterface
        fun setNotificationsEnabled(enabled: Boolean) {
            TokenStore.setNotificationsEnabled(applicationContext, enabled)
            if (enabled) {
                requestImmediateSync()
            } else {
                SyncWorker.cancelAllScheduledAlarms(applicationContext)
                NotificationHelper.cancelSummaryNotification(applicationContext)
                NotificationHelper.stopTone()
            }
        }

        @JavascriptInterface
        fun setBypassSilent(enabled: Boolean) {
            TokenStore.setBypassSilentEnabled(applicationContext, enabled)
            if (!enabled) NotificationHelper.stopTone()
        }

        @JavascriptInterface
        fun testNotification(): Boolean {
            return NotificationHelper.showTestNotification(this@MainActivity)
        }

        @JavascriptInterface
        fun pickAlarmSound() {
            runOnUiThread {
                try {
                    val stored = TokenStore.alarmSoundUri(this@MainActivity)
                    val existing = when {
                        stored == null -> RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM)
                        stored.isEmpty() -> null
                        else -> Uri.parse(stored)
                    }
                    val intent = Intent(RingtoneManager.ACTION_RINGTONE_PICKER).apply {
                        putExtra(RingtoneManager.EXTRA_RINGTONE_TYPE, RingtoneManager.TYPE_ALARM)
                        putExtra(RingtoneManager.EXTRA_RINGTONE_TITLE, "Reminder sound")
                        putExtra(RingtoneManager.EXTRA_RINGTONE_SHOW_DEFAULT, true)
                        putExtra(RingtoneManager.EXTRA_RINGTONE_SHOW_SILENT, true)
                        putExtra(
                            RingtoneManager.EXTRA_RINGTONE_DEFAULT_URI,
                            RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM)
                        )
                        if (existing != null) {
                            putExtra(RingtoneManager.EXTRA_RINGTONE_EXISTING_URI, existing)
                        }
                    }
                    startActivityForResult(intent, pickAlarmSoundRequest)
                } catch (_: Exception) {
                    openAppDetails()
                }
            }
        }

        @JavascriptInterface
        fun previewAlarmSound(): Boolean {
            return NotificationHelper.previewTone(this@MainActivity)
        }

        @JavascriptInterface
        fun openNotificationSettings() {
            runOnUiThread {
                try {
                    startActivity(
                        Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).apply {
                            putExtra(Settings.EXTRA_APP_PACKAGE, packageName)
                        }
                    )
                } catch (_: Exception) {
                    openAppDetails()
                }
            }
        }

        @JavascriptInterface
        fun openExactAlarmSettings() {
            runOnUiThread {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                    try {
                        startActivity(
                            Intent(
                                Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM,
                                Uri.parse("package:$packageName")
                            )
                        )
                        return@runOnUiThread
                    } catch (_: Exception) {
                    }
                }
                openAppDetails()
            }
        }

        private fun openAppDetails() {
            try {
                startActivity(
                    Intent(
                        Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                        Uri.parse("package:$packageName")
                    )
                )
            } catch (_: Exception) {
            }
        }
    }
}
