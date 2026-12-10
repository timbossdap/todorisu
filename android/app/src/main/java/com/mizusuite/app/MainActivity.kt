package com.mizusuite.app

import android.Manifest
import android.app.Activity
import android.app.AlarmManager
import android.app.Dialog
import android.app.NotificationManager
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.media.RingtoneManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Message
import android.provider.Settings
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.Window
import android.webkit.CookieManager
import android.webkit.JavascriptInterface
import android.webkit.WebChromeClient
import android.webkit.WebView
import android.webkit.WebViewClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.widget.LinearLayout
import android.widget.TextView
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

    /** Google's sign-in window: the WebView and the dialog that shows it. */
    private var authWindow: WebView? = null
    private var authDialog: Dialog? = null
    private var authWindowTitle: TextView? = null
    private var authWindowUrl: String = ""
    /** True once Google's answer has been handed to the page, so closing the
     *  window afterwards is not reported to the app as a cancellation. */
    private var authWindowAnswered = false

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
        // window.open() only works at all once multiple windows are allowed;
        // without this, Google's sign-in window was never created and Google
        // fell back to driving this page, which ends on an empty screen.
        webView.settings.setSupportMultipleWindows(true)
        webView.webChromeClient = object : WebChromeClient() {
            // Google Identity Services (Gmail connect) opens its own window.
            // It is a WebView the app has to show itself: a window nobody can
            // see completes the password and 2FA steps and then hands the app
            // nothing, which is the dead purple page the phone was left on.
            override fun onCreateWindow(
                view: WebView,
                isDialog: Boolean,
                isUserGesture: Boolean,
                resultMsg: Message
            ): Boolean {
                val popup = createAuthWindow(view)
                (resultMsg.obj as WebView.WebViewTransport).webView = popup
                resultMsg.sendToTarget()
                showAuthWindow(popup)
                return true
            }

            // Google closes its own window when the token has been handed over.
            override fun onCloseWindow(window: WebView) {
                closeAuthWindow(cancelled = false)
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

            // A cold start with no connection used to leave Chromium's own
            // "Webpage not available" in the app. Say it in the app's own
            // voice instead, and offer the retry the browser page never did.
            override fun onReceivedError(
                view: WebView,
                request: WebResourceRequest,
                error: WebResourceError
            ) {
                if (!request.isForMainFrame) return
                showOfflinePage(view)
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
     * The bundled "no connection" page, shown when the app cannot be fetched at
     * all. It is local, so it always renders; its button asks this activity to
     * load the app again.
     */
    private fun showOfflinePage(view: WebView) {
        val current = view.url ?: ""
        if (current.startsWith("file:///android_asset/offline.html")) return
        try {
            view.loadUrl("file:///android_asset/offline.html")
        } catch (_: Exception) {
        }
    }

    // ---------- Google sign-in window ----------

    /**
     * The WebView Google opens for its own sign-in. It needs the parent's user
     * agent (Google refuses to sign in a stock WebView) and the same cookie
     * policy, otherwise the account it just signed in is not there afterwards.
     */
    private fun createAuthWindow(parent: WebView): WebView {
        val popup = WebView(this)
        popup.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            javaScriptCanOpenWindowsAutomatically = true
            useWideViewPort = true
            loadWithOverviewMode = true
            setSupportZoom(true)
            builtInZoomControls = true
            displayZoomControls = false
            userAgentString = parent.settings.userAgentString
        }
        CookieManager.getInstance().apply {
            setAcceptCookie(true)
            setAcceptThirdPartyCookies(popup, true)
        }
        popup.webChromeClient = object : WebChromeClient() {
            override fun onCloseWindow(window: WebView) {
                window.post { closeAuthWindow(cancelled = false) }
            }
        }
        popup.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                if (!request.isForMainFrame) return false
                val url = request.url.toString()
                updateAuthWindowTitle(url)
                if (isAppUrl(url)) {
                    // Google is back with the answer. The page needs it on its
                    // own JS, not in a window that is about to close.
                    if (hasAuthAnswer(url)) {
                        deliverAuthReturn(url)
                        return true
                    }
                    // Our own page asked for a window of its own (the idle
                    // game popout): leave it in here instead of replacing the
                    // app with it.
                    return false
                }
                if (isGoogleAuthHost(url) || url.startsWith(Constants.SUPABASE_URL)) return false
                // Anything else (the Cloud Console links in Mail setup, and so
                // on) belongs in the real browser, not in this window. Tearing
                // the window down is left to the next loop turn so the WebView
                // is never destroyed from inside its own callback.
                openInBrowser(url)
                view.post { closeAuthWindow(cancelled = true) }
                return true
            }
        }
        return popup
    }

    private fun showAuthWindow(popup: WebView) {
        if (isFinishing || isDestroyed) return
        authWindowAnswered = false
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(Color.parseColor("#171015"))
        }
        // Google's page has no way out on Android, so the window carries its
        // own close control; without it the only exit is the system back key.
        val header = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(18), dp(12), dp(8), dp(12))
            setBackgroundColor(Color.parseColor("#1f1620"))
        }
        val title = TextView(this).apply {
            text = "Google sign-in"
            setTextColor(Color.parseColor("#f4ecf1"))
            textSize = 16f
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
        }
        authWindowTitle = title
        updateAuthWindowTitle("")
        val close = TextView(this).apply {
            text = "Close"
            setTextColor(Color.parseColor("#ddaacc"))
            setPadding(dp(14), dp(8), dp(14), dp(8))
            setOnClickListener { closeAuthWindow(cancelled = true) }
        }
        header.addView(title)
        header.addView(close)
        root.addView(header)
        root.addView(popup, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))

        val dialog = Dialog(this)
        dialog.requestWindowFeature(Window.FEATURE_NO_TITLE)
        dialog.setContentView(root)
        dialog.setCancelable(true)
        dialog.setOnDismissListener {
            val answered = authWindowAnswered
            authDialog = null
            releaseAuthWindow(popup)
            if (!answered) notifyAuthWindowCancelled()
        }
        dialog.show()
        dialog.window?.setLayout(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.MATCH_PARENT
        )
        authDialog = dialog
        authWindow = popup
    }

    private fun closeAuthWindow(cancelled: Boolean) {
        if (cancelled) authWindowAnswered = false
        val dialog = authDialog ?: return
        authDialog = null
        try {
            dialog.dismiss()
        } catch (_: Exception) {
        }
    }

    /** "Google sign-in" while Google is on screen, plain "Mizusuite" otherwise. */
    private fun updateAuthWindowTitle(url: String) {
        if (url.isNotEmpty()) authWindowUrl = url
        val title = authWindowTitle ?: return
        val host = Uri.parse(authWindowUrl).host ?: ""
        title.text = if (host.contains("google")) "Google sign-in" else "Mizusuite"
    }

    private fun releaseAuthWindow(popup: WebView) {
        if (authWindow === popup) authWindow = null
        authWindowTitle = null
        authWindowUrl = ""
        try {
            popup.stopLoading()
            (popup.parent as? ViewGroup)?.removeView(popup)
            popup.destroy()
        } catch (_: Exception) {
        }
    }

    /**
     * Hand Google's answer to the page, which finishes the connect there. A
     * cached build that predates the hand-off at least gets the URL loaded, so
     * the reason is visible instead of an empty screen.
     */
    private fun deliverAuthReturn(url: String) {
        authWindowAnswered = true
        val js = "(function(){try{return (window.mizusuiteGmailAuth && window.mizusuiteGmailAuth(" +
            JSONObject.quote(url) + ")) || 'missing';}catch(e){return 'error';}})()"
        webView.evaluateJavascript(js) { result ->
            if (result != null && result.contains("missing")) webView.loadUrl(url)
        }
        webView.post { closeAuthWindow(cancelled = false) }
    }

    private fun notifyAuthWindowCancelled() {
        if (!::webView.isInitialized) return
        webView.evaluateJavascript(
            "(function(){try{return (window.mizusuiteGmailAuthCancel && " +
                "window.mizusuiteGmailAuthCancel()) || 'missing';}catch(e){return 'error';}})()",
            null
        )
    }

    /** The page that asked for the token, wherever Google chose to send it back. */
    private fun isAppUrl(url: String): Boolean {
        val app = Uri.parse(Constants.WEB_APP_URL)
        val target = Uri.parse(url)
        if (target.host != app.host) return false
        val appPath = app.path ?: "/"
        val path = target.path ?: ""
        if (path.startsWith(appPath)) return true
        // Some account types finish on the bare origin of the site.
        return path == "/" && Regex("(access_token|error|code)=").containsMatchIn(url)
    }

    private fun hasAuthAnswer(url: String): Boolean =
        Regex("(access_token|error|code)=").containsMatchIn(url)

    /**
     * Pages Google's own sign-in walks through. Everything else that is not
     * the app is handed to the real browser, so the Cloud Console links in Mail
     * setup do not end up inside a window meant for signing in.
     */
    private fun isGoogleAuthHost(url: String): Boolean {
        val host = Uri.parse(url).host ?: return false
        if (host == "console.cloud.google.com" || host == "cloud.google.com") return false
        return host == "accounts.google.com" ||
            host.startsWith("accounts.") ||
            host.endsWith("googleusercontent.com") ||
            host.endsWith("gstatic.com") ||
            host.endsWith("googleapis.com")
    }

    private fun openInBrowser(url: String) {
        try {
            startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)))
        } catch (_: ActivityNotFoundException) {
        }
    }

    private fun dp(value: Int): Int = (value * resources.displayMetrics.density).toInt()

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

    override fun onDestroy() {
        authDialog?.let { dialog ->
            authDialog = null
            try {
                dialog.dismiss()
            } catch (_: Exception) {
            }
        }
        authWindow?.let { releaseAuthWindow(it) }
        super.onDestroy()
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

        /** The offline page's "Try again": reload the real app. */
        @JavascriptInterface
        fun retryLoad() {
            runOnUiThread { webView.loadUrl(Constants.WEB_APP_URL) }
        }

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
