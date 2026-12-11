package dev.bordr.app

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.net.http.SslError
import android.os.Build
import android.os.Bundle
import android.view.Gravity
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.view.WindowInsets
import android.webkit.SslErrorHandler
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import android.window.OnBackInvokedDispatcher
import dev.bordr.app.data.InstanceUrl
import dev.bordr.app.data.Store
import dev.bordr.app.sync.RefreshWorker
import java.security.MessageDigest

/**
 * bordr itself: the person's own instance in a full-screen web view.
 *
 * Everything bordr can do it already does as a web page, so the app adds only
 * what a browser tab cannot be: an icon of its own, a home-screen widget, and
 * notifications that open here instead of in Chrome.
 */
class MainActivity : Activity() {
    private lateinit var instance: String
    private lateinit var web: WebView
    private lateinit var problem: LinearLayout
    private lateinit var problemDetail: TextView

    /** The page's pending `<input type=file>`, answered when the picker returns. */
    private var filePicker: ValueCallback<Array<Uri>>? = null

    /** Set by a failed load, so the page that finishes loading afterwards (the error page) stays hidden. */
    private var failed = false

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val saved = Store(this).instance
        if (saved == null || intent?.action == ACTION_SETUP) {
            startActivity(Intent(this, SetupActivity::class.java))
            // With no address there is nothing to come back to.
            if (saved == null) {
                finish()
                return
            }
        }
        instance = saved ?: return

        setContentView(buildLayout())
        registerBack()
        RefreshWorker.schedule(this)
        askToNotify()

        if (savedInstanceState == null || web.restoreState(savedInstanceState) == null) {
            load(trustedPath(intent))
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        if (intent.action == ACTION_SETUP) {
            startActivity(Intent(this, SetupActivity::class.java))
            return
        }
        // A widget row or a notification names the conversation to open. A plain
        // launcher tap names nothing, and must leave the page where it was.
        trustedPath(intent)?.let(::load)
    }

    /**
     * The page an intent asks for, if this app made the intent.
     *
     * This activity is the launcher entry, so it is exported and any app can
     * start it with extras of its choosing. Only an intent carrying the token
     * from this app's private storage names a page; any other just opens bordr.
     */
    private fun trustedPath(intent: Intent?): String? {
        if (intent?.action != ACTION_OPEN) return null
        val offered = intent.getStringExtra(EXTRA_TOKEN) ?: return null
        val expected = Store(this).openToken
        val matches = MessageDigest.isEqual(offered.toByteArray(), expected.toByteArray())
        return if (matches) intent.getStringExtra(EXTRA_PATH) else null
    }

    override fun onStart() {
        super.onStart()
        // Whatever was read or answered in here, the widget should know soon after.
        RefreshWorker.refreshNow(this)
    }

    override fun onStop() {
        super.onStop()
        if (::web.isInitialized) RefreshWorker.refreshNow(this)
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        if (::web.isInitialized) web.saveState(outState)
    }

    override fun onDestroy() {
        if (::web.isInitialized) web.destroy()
        super.onDestroy()
    }

    private fun load(path: String?) {
        failed = false
        problem.visibility = View.GONE
        web.visibility = View.VISIBLE
        web.loadUrl(InstanceUrl.resolve(instance, path))
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun buildLayout(): View {
        val root = FrameLayout(this)
        root.setBackgroundColor(getColor(R.color.page))

        web = WebView(this)
        web.setBackgroundColor(getColor(R.color.page))
        web.settings.javaScriptEnabled = true
        web.settings.domStorageEnabled = true
        // So the page can tell it is inside the app, should it ever need to.
        web.settings.userAgentString += " bordr-android/${appVersion()}"
        web.webViewClient = Pages()
        web.webChromeClient = Chrome()
        // A file bordr serves for download belongs to the browser's download manager.
        web.setDownloadListener { url, _, _, _, _ -> openOutside(Uri.parse(url)) }
        root.addView(web, FrameLayout.LayoutParams(MATCH_PARENT, MATCH_PARENT))

        problem = buildProblem()
        root.addView(problem, FrameLayout.LayoutParams(MATCH_PARENT, MATCH_PARENT))

        // Android 15 draws every app behind the system bars. The page knows
        // nothing of them or of the keyboard, so the frame steps inside all three.
        root.setOnApplyWindowInsetsListener { view, insets ->
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                val edges = insets.getInsets(
                    WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout() or WindowInsets.Type.ime(),
                )
                view.setPadding(edges.left, edges.top, edges.right, edges.bottom)
            } else {
                @Suppress("DEPRECATION")
                view.setPadding(
                    insets.systemWindowInsetLeft,
                    insets.systemWindowInsetTop,
                    insets.systemWindowInsetRight,
                    insets.systemWindowInsetBottom,
                )
            }
            insets
        }
        return root
    }

    /** What to show instead of the web view's own error page, with the two ways out. */
    private fun buildProblem(): LinearLayout {
        val column = LinearLayout(this)
        column.orientation = LinearLayout.VERTICAL
        column.gravity = Gravity.CENTER
        column.setBackgroundColor(getColor(R.color.page))
        val gap = (resources.displayMetrics.density * 24).toInt()
        column.setPadding(gap, gap, gap, gap)
        column.visibility = View.GONE

        val title = TextView(this)
        title.setText(R.string.problem_title)
        title.textSize = 22f
        title.setTextColor(getColor(R.color.ink))
        title.gravity = Gravity.CENTER
        column.addView(title, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT))

        problemDetail = TextView(this)
        problemDetail.textSize = 15f
        problemDetail.setTextColor(getColor(R.color.muted))
        problemDetail.gravity = Gravity.CENTER
        problemDetail.setPadding(0, gap / 2, 0, gap)
        column.addView(problemDetail, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT))

        val retry = Button(this)
        retry.setText(R.string.problem_retry)
        retry.setOnClickListener { load(null) }
        column.addView(retry, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT))

        val change = Button(this)
        change.setText(R.string.problem_change)
        change.setOnClickListener { startActivity(Intent(this, SetupActivity::class.java)) }
        column.addView(change, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT))
        return column
    }

    private fun showProblem(reason: String) {
        failed = true
        problemDetail.text = getString(R.string.problem_detail, instance, reason)
        web.visibility = View.INVISIBLE
        problem.visibility = View.VISIBLE
    }

    private inner class Pages : WebViewClient() {
        /** Only the instance's own pages load in here; a link that leaves goes to the browser. */
        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
            if (InstanceUrl.sameOrigin(instance, request.url.toString())) return false
            openOutside(request.url)
            return true
        }

        override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
            if (request.isForMainFrame) showProblem(error.description?.toString().orEmpty())
        }

        /** Never proceed past a certificate the phone does not trust: say so instead. */
        override fun onReceivedSslError(view: WebView, handler: SslErrorHandler, error: SslError) {
            handler.cancel()
            showProblem("This phone does not trust the certificate at ${error.url}.")
        }

        override fun onPageFinished(view: WebView, url: String) {
            if (!failed) {
                problem.visibility = View.GONE
                web.visibility = View.VISIBLE
            }
        }
    }

    private inner class Chrome : WebChromeClient() {
        /** bordr's "attach a photo" is an ordinary file input; hand it the system picker. */
        override fun onShowFileChooser(
            view: WebView,
            callback: ValueCallback<Array<Uri>>,
            params: WebChromeClient.FileChooserParams,
        ): Boolean {
            filePicker?.onReceiveValue(null)
            filePicker = callback
            return try {
                startActivityForResult(params.createIntent(), REQUEST_FILE)
                true
            } catch (missing: ActivityNotFoundException) {
                filePicker = null
                false
            }
        }
    }

    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        if (requestCode != REQUEST_FILE) {
            super.onActivityResult(requestCode, resultCode, data)
            return
        }
        // The page waits on this callback: it must be answered even when the picker was dismissed.
        filePicker?.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(resultCode, data))
        filePicker = null
    }

    private fun openOutside(uri: Uri) {
        try {
            startActivity(Intent(Intent.ACTION_VIEW, uri).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        } catch (missing: ActivityNotFoundException) {
            // No app claims this link; staying on the page is the honest result.
        }
    }

    /** Back walks the page's own history first, as the installed web app does. */
    private fun goBack() {
        if (::web.isInitialized && web.visibility == View.VISIBLE && web.canGoBack()) web.goBack()
        else finish()
    }

    private fun registerBack() {
        // Android 13 and later deliver back here (the manifest opts in); older ones call onBackPressed.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            onBackInvokedDispatcher.registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT) { goBack() }
        }
    }

    @Deprecated("Still what Android 12 and older call.")
    override fun onBackPressed() = goBack()

    /** Ask once. Someone who said no can change their mind in the system's settings. */
    private fun askToNotify() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return
        val store = Store(this)
        if (!store.alerts || store.askedToNotify) return
        if (checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED) return
        store.askedToNotify = true
        requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), REQUEST_NOTIFY)
    }

    private fun appVersion(): String =
        runCatching { packageManager.getPackageInfo(packageName, 0).versionName }.getOrNull() ?: "0"

    companion object {
        const val ACTION_OPEN = "dev.bordr.app.OPEN"
        const val ACTION_SETUP = "dev.bordr.app.SETUP"
        const val EXTRA_PATH = "path"
        private const val EXTRA_TOKEN = "token"
        private const val REQUEST_FILE = 1
        private const val REQUEST_NOTIFY = 2

        /**
         * An intent that opens the app on one page of the instance.
         *
         * The path also goes into the data URI, which carries no meaning of its
         * own: Android tells two pending intents apart by their data, not their
         * extras, so without it every widget row would open the same agent.
         */
        fun open(context: Context, path: String): Intent =
            Intent(context, MainActivity::class.java)
                .setAction(ACTION_OPEN)
                .setData(Uri.Builder().scheme("bordr").authority("open").appendPath(path).build())
                .putExtra(EXTRA_PATH, path)
                .putExtra(EXTRA_TOKEN, Store(context).openToken)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
    }
}
