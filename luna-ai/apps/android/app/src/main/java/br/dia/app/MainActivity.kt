package br.dia.app

import java.util.Locale
import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Bundle
import android.os.PowerManager
import android.provider.Settings
import android.speech.tts.TextToSpeech
import android.view.Gravity
import android.view.WindowInsets
import android.view.WindowInsetsController
import android.view.View
import android.view.WindowManager
import android.webkit.CookieManager
import android.webkit.JavascriptInterface
import android.webkit.PermissionRequest
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.TextView
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import kotlin.concurrent.thread

/**
 * Tela do app: a própria Luna (as mesmas telas do servidor, que se atualizam sozinhas) dentro de
 * um WebView, mais a ponte “DiaAndroid” para a tela ligar a escuta do chamado “Oi, Luna” no tablet.
 */
class MainActivity : Activity() {
    companion object {
        /** A Luna está na frente, com a tela acesa */
        @Volatile var visible = false
    }

    private lateinit var prefs: Prefs
    private var web: WebView? = null
    private var fileCallback: ValueCallback<Array<Uri>>? = null
    private var pendingPermission: PermissionRequest? = null
    @Volatile private var currentUrl: String = ""
    /** Voz para avisos da Luna (ex.: “A roupa está pronta”); criada só quando o primeiro aviso chega */
    private var tts: TextToSpeech? = null
    private var ttsReady = false
    private var pendingSpeech: String? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        prefs = Prefs(this)
        AppDiag.init(prefs)
        AppDiag.log("app aberto (onCreate) · Android ${Build.VERSION.RELEASE} · WebView ${if (Build.VERSION.SDK_INT >= 26) try { android.webkit.WebView.getCurrentWebViewPackage()?.versionName } catch (_: Exception) { "?" } else "?"}")
        // Ao chegar alguém com a tela apagada, a Luna aparece por cima do bloqueio e acende a tela
        if (Build.VERSION.SDK_INT >= 27) { setShowWhenLocked(true); setTurnScreenOn(true) }
        // Android 15 desenha o app por baixo das barras do sistema: quando elas estão à vista (ou o teclado
        // aberto), a tela recua para não ficar nada por baixo. Em tela cheia as barras somem e o recuo é zero.
        if (Build.VERSION.SDK_INT >= 30) {
            findViewById<View>(android.R.id.content).setOnApplyWindowInsetsListener { v, insets ->
                val i = insets.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout() or WindowInsets.Type.ime())
                v.setPadding(i.left, i.top, i.right, i.bottom)
                WindowInsets.CONSUMED
            }
        }
        requestRuntimePermissions()
        if (prefs.url.isBlank()) showSetup() else showWeb()
        handleIntent(intent)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        handleIntent(intent)
    }

    override fun onPause() {
        AppDiag.log("onPause")
        visible = false
        super.onPause()
    }

    /** Saiu do app (sem ser a Luna apagando a tela): solta a câmera para os outros apps */
    override fun onStop() {
        AppDiag.log("onStop (sleeping=$sleeping)")
        if (!sleeping) PresenceService.stop(this)
        ListenService.onScreen = false
        super.onStop()
    }

    /** Devolve o brilho normal (a tela pode ter ficado escurecida sem ninguém por perto) */
    private fun restoreBrightness(): Boolean {
        val lp = window.attributes
        if (lp.screenBrightness == WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_NONE) return false
        window.attributes = lp.also { it.screenBrightness = WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_NONE }
        return true
    }

    /** Qualquer toque com a tela escurecida acende de novo, mesmo se a página tiver esquecido que escureceu */
    override fun dispatchTouchEvent(ev: android.view.MotionEvent): Boolean {
        if (ev.actionMasked == android.view.MotionEvent.ACTION_DOWN && restoreBrightness()) {
            web?.evaluateJavascript("window.dispatchEvent(new CustomEvent('dia-native-undim'))", null)
        }
        return super.dispatchTouchEvent(ev)
    }

    override fun onResume() {
        super.onResume()
        AppDiag.log("onResume · brilho=${window.attributes.screenBrightness} · sleeping=$sleeping · web=${web != null}")
        visible = true
        ListenService.onScreen = true
        // Abriu o app: sempre com o brilho normal
        if (restoreBrightness()) web?.evaluateJavascript("window.dispatchEvent(new CustomEvent('dia-native-undim'))", null)
        applyKeepOn()
        applyFullscreen()
        // Voltou para a frente (alguém chegou, ou tocaram/ligaram a tela)
        PresenceService.sleepMode = false
        if (presenceWanted) PresenceService.start(this)
        if (sleeping) {
            sleeping = false
            web?.evaluateJavascript("window.dispatchEvent(new CustomEvent('dia-native-wake'))", null)
        }
        // Versão nova no servidor? (no máximo a cada 3 h)
        AppUpdater.check(this, prefs)
        if (prefs.obdOn && !ObdService.running) ObdService.start(this)
        // App em primeiro plano: o Android permite (re)ligar o microfone em segundo plano a partir daqui
        if (prefs.wake && hasMic()) ListenService.send(this, ListenService.ACTION_START)
    }

    /** Botão “Falar com a Luna” (cortina), assistente do sistema ou atalho: ouve um pedido agora. */
    private fun handleIntent(i: Intent?) {
        if (i?.action == Intent.ACTION_ASSIST || i?.getBooleanExtra("listen", false) == true) {
            if (hasMic()) ListenService.send(this, ListenService.ACTION_LISTEN_NOW)
        }
    }

    private fun hasMic() = checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED

    /** Bluetooth para a ponte do carro (Android 12+: “Dispositivos próximos”; antes disso, localização) */
    private fun requestObdPermissions() {
        val missing = ObdService.perms().filter { checkSelfPermission(it) != PackageManager.PERMISSION_GRANTED }
        if (missing.isNotEmpty()) requestPermissions(missing.toTypedArray(), 2) else ObdService.start(this)
    }

    private fun requestRuntimePermissions() {
        val want = mutableListOf(Manifest.permission.RECORD_AUDIO, Manifest.permission.CAMERA)
        if (Build.VERSION.SDK_INT >= 33) want += Manifest.permission.POST_NOTIFICATIONS
        val missing = want.filter { checkSelfPermission(it) != PackageManager.PERMISSION_GRANTED }
        if (missing.isNotEmpty()) requestPermissions(missing.toTypedArray(), 1)
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        pendingPermission?.let { req ->
            val ok = req.resources.filter {
                (it == PermissionRequest.RESOURCE_AUDIO_CAPTURE && hasMic()) ||
                    (it == PermissionRequest.RESOURCE_VIDEO_CAPTURE && checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED)
            }
            if (ok.isNotEmpty()) req.grant(ok.toTypedArray()) else req.deny()
            pendingPermission = null
        }
        if (prefs.wake && hasMic()) ListenService.send(this, ListenService.ACTION_START)
        if (prefs.obdOn && ObdService.hasPerms(this)) ObdService.start(this)
    }

    /** Voltou o foco (fechou a cortina, um aviso, o teclado): esconde as barras de novo */
    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus) applyFullscreen()
    }

    /** Tela cheia: só a Luna, sem a barra de status nem os botões do Android (deslizar da borda mostra por um instante). */
    @Suppress("DEPRECATION")
    private fun applyFullscreen() {
        val on = prefs.fullscreen && web != null
        if (Build.VERSION.SDK_INT >= 28) {
            window.attributes = window.attributes.also {
                it.layoutInDisplayCutoutMode = if (on) WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES else WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_DEFAULT
            }
        }
        if (Build.VERSION.SDK_INT >= 30) {
            val c = window.insetsController ?: return
            if (on) {
                c.systemBarsBehavior = WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
                c.hide(WindowInsets.Type.systemBars())
            } else c.show(WindowInsets.Type.systemBars())
        } else {
            window.decorView.systemUiVisibility = if (on) (View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY or View.SYSTEM_UI_FLAG_FULLSCREEN or View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                or View.SYSTEM_UI_FLAG_LAYOUT_STABLE or View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN or View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION) else View.SYSTEM_UI_FLAG_VISIBLE
        }
    }

    private fun applyKeepOn() {
        if (prefs.keepOn) window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        else window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    }

    // ---------------- Primeira vez: endereço da Luna ----------------

    private fun showSetup(error: String? = null) {
        web?.destroy()
        web = null
        WebEvents.attach(null)
        applyFullscreen()
        val pad = (24 * resources.displayMetrics.density).toInt()
        val box = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            setPadding(pad, pad, pad, pad)
            setBackgroundColor(Color.parseColor("#06070D"))
        }
        box.addView(TextView(this).apply {
            text = "Luna"
            textSize = 34f
            setTextColor(Color.parseColor("#22D3EE"))
            gravity = Gravity.CENTER
        })
        box.addView(TextView(this).apply {
            text = "Endereço da Luna na sua casa (o mesmo que você abre no navegador):"
            textSize = 16f
            setTextColor(Color.WHITE)
            setPadding(0, pad, 0, pad / 3)
        })
        val input = EditText(this).apply {
            hint = "http://192.168.15.6:8787"
            setText(prefs.url.ifBlank { "http://" })
            setTextColor(Color.WHITE)
            setHintTextColor(Color.GRAY)
            isSingleLine = true
        }
        box.addView(input)
        val msg = TextView(this).apply {
            text = error ?: ""
            setTextColor(Color.parseColor("#FB7185"))
            setPadding(0, pad / 3, 0, pad / 3)
        }
        box.addView(msg)
        box.addView(Button(this).apply {
            text = "Conectar"
            setOnClickListener {
                val url = input.text.toString().trim().trimEnd('/')
                msg.setTextColor(Color.WHITE)
                msg.text = "Testando…"
                thread {
                    val ok = try {
                        val c = URL("$url/api/health").openConnection() as HttpURLConnection
                        c.connectTimeout = 5000
                        c.readTimeout = 5000
                        (c.responseCode == 200).also { c.disconnect() }
                    } catch (_: Exception) { false }
                    runOnUiThread {
                        if (ok) { prefs.url = url; showWeb() }
                        else { msg.setTextColor(Color.parseColor("#FB7185")); msg.text = "Não encontrei a Luna nesse endereço. Confira o IP e a porta." }
                    }
                }
            }
        })
        // Rolável: com o tablet deitado e o teclado aberto, nada fica escondido
        setContentView(android.widget.ScrollView(this).apply {
            isFillViewport = true
            setBackgroundColor(Color.parseColor("#06070D"))
            addView(box)
        })
    }

    // ---------------- A Luna no WebView ----------------

    @SuppressLint("SetJavaScriptEnabled")
    private fun showWeb() {
        val w = WebView(this)
        web = w
        WebEvents.attach(w)
        CookieManager.getInstance().setAcceptCookie(true)
        w.setBackgroundColor(Color.parseColor("#06070D"))
        w.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            mediaPlaybackRequiresUserGesture = false
            databaseEnabled = true
            setSupportZoom(false)
            userAgentString = "$userAgentString DiaAndroid/${BuildConfig.VERSION_NAME}"
        }
        w.addJavascriptInterface(Bridge(), "DiaAndroid")
        w.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, req: WebResourceRequest): Boolean {
                // Só a Luna abre aqui dentro; links de fora vão para o navegador
                if (sameOrigin(req.url.toString())) return false
                try { startActivity(Intent(Intent.ACTION_VIEW, req.url)) } catch (_: Exception) {}
                return true
            }
            override fun onPageStarted(view: WebView, url: String, favicon: android.graphics.Bitmap?) { currentUrl = url; AppDiag.log("página começou: ${url.take(80)}") }
            override fun onPageFinished(view: WebView, url: String) { AppDiag.log("página carregou: ${url.take(80)}"); if (moving) moveStep(view, url) }
            /** O navegador interno travou ou foi fechado pelo Android: recria a tela em vez de ficar preta */
            override fun onRenderProcessGone(view: WebView, detail: android.webkit.RenderProcessGoneDetail): Boolean {
                AppDiag.log("navegador interno caiu (crash=${if (Build.VERSION.SDK_INT >= 26) detail.didCrash() else "?"}): recriando a tela")
                if (web === view) { web = null; view.destroy(); runOnUiThread { showWeb() } }
                return true
            }
            override fun onReceivedError(view: WebView, req: WebResourceRequest, err: android.webkit.WebResourceError) {
                if (!req.isForMainFrame) return
                AppDiag.log("erro ao carregar ${req.url.toString().take(80)}: ${err.errorCode} ${err.description}")
                // A ponte local não respondeu: abre a Luna pelo endereço direto (só a câmera fica indisponível)
                if (req.url.host == "127.0.0.1" && !LocalRelay.broken && prefs.url.startsWith("http://")) {
                    LocalRelay.broken = true
                    moving = false
                    view.loadUrl(prefs.url)
                    return
                }
                view.loadDataWithBaseURL(null, offlinePage(), "text/html", "utf-8", null)
            }
        }
        w.webChromeClient = object : WebChromeClient() {
            override fun onConsoleMessage(m: android.webkit.ConsoleMessage): Boolean {
                if (m.messageLevel() == android.webkit.ConsoleMessage.MessageLevel.ERROR) AppDiag.log("console: ${m.message().take(200)} @${m.sourceId().substringAfterLast('/')}:${m.lineNumber()}")
                return false
            }
            override fun onPermissionRequest(request: PermissionRequest) {
                runOnUiThread {
                    if (!sameOrigin(request.origin.toString())) return@runOnUiThread request.deny()
                    val needMic = PermissionRequest.RESOURCE_AUDIO_CAPTURE in request.resources && !hasMic()
                    val needCam = PermissionRequest.RESOURCE_VIDEO_CAPTURE in request.resources && checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED
                    if (needMic || needCam) { pendingPermission = request; requestRuntimePermissions() }
                    else request.grant(request.resources)
                }
            }
            // Escolher foto (ex.: foto do robô aspirador)
            override fun onShowFileChooser(view: WebView, cb: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean {
                fileCallback?.onReceiveValue(null)
                fileCallback = cb
                return try { startActivityForResult(params.createIntent(), 2); true } catch (_: Exception) { fileCallback = null; false }
            }
        }
        // Com endereço http, a Luna abre pela ponte local (127.0.0.1), que o Android trata como página
        // segura e por isso libera a câmera. Na primeira vez, leva junto o login e as preferências.
        val local = LocalRelay.start(prefs.url)
        moving = local && !prefs.localMoved
        if (moving) copyCookies()
        w.loadUrl(if (local && !moving) LocalRelay.ORIGIN else prefs.url)
        setContentView(w)
        applyFullscreen()
        applyKeepOn()
    }

    @Deprecated("API do Android")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode == 2) {
            // Várias fotos escolhidas de uma vez chegam em clipData (o parseResult só entrega uma)
            val clip = if (resultCode == RESULT_OK) data?.clipData else null
            val many = clip?.let { c -> Array(c.itemCount) { c.getItemAt(it).uri } }
            fileCallback?.onReceiveValue(many ?: WebChromeClient.FileChooserParams.parseResult(resultCode, data))
            fileCallback = null
        }
    }

    private fun offlinePage() = """<html><body style="background:#06070d;color:#fff;font-family:sans-serif;display:flex;flex-direction:column;align-items:center;justify-content:center;height:100vh;margin:0;text-align:center">
        <h2 style="color:#22d3ee">Sem conexão com a Luna</h2><p>Confira se o servidor está ligado e o tablet no Wi-Fi de casa.</p>
        <p><button style="font-size:18px;padding:12px 24px;border-radius:24px;border:0" onclick="location.href='${if (prefs.localMoved && prefs.url.startsWith("http://") && !LocalRelay.broken) LocalRelay.ORIGIN else prefs.url}'">Tentar de novo</button></p>
        <p><button style="font-size:14px;padding:8px 16px;border-radius:16px;border:0;opacity:.7" onclick="DiaAndroid.changeServer()">Trocar endereço</button></p></body></html>"""

    private fun sameOrigin(url: String): Boolean {
        val a = Uri.parse(url)
        if (prefs.url.startsWith("http://") && a.scheme == "http" && a.host == "127.0.0.1" && a.port == LocalRelay.PORT) return true
        val b = Uri.parse(prefs.url)
        return a.scheme == b.scheme && a.host == b.host && a.port == b.port
    }

    // ---- Mudança única do endereço direto para a ponte local (login e preferências vão junto) ----
    private var moving = false
    /** A tela foi apagada pela Luna (avisa a página quando voltar) */
    @Volatile private var sleeping = false
    /** A página pediu a presença pela câmera do app */
    @Volatile private var presenceWanted = false
    private var movedPrefs: String? = null

    private fun copyCookies() {
        val cm = CookieManager.getInstance()
        cm.getCookie(prefs.url)?.split(";")?.map { it.trim() }?.filter { it.contains("=") }?.forEach {
            // O cookie de sessão continua invisível para a página; o do CSRF a página precisa ler
            val httpOnly = if (it.startsWith("luna_csrf=")) "" else "; HttpOnly"
            cm.setCookie(LocalRelay.ORIGIN, "$it; Path=/; Max-Age=2592000; SameSite=Strict$httpOnly")
        }
        cm.flush()
    }

    private fun moveStep(view: WebView, url: String) {
        val onLocal = Uri.parse(url).host == "127.0.0.1"
        if (!onLocal && movedPrefs == null) {
            // 1) página aberta no endereço antigo: lê as preferências guardadas nela e segue para a ponte
            if (!sameOrigin(url)) { moving = false; return } // sem conexão agora: tenta na próxima abertura
            view.evaluateJavascript("JSON.stringify(localStorage)") { json ->
                movedPrefs = json ?: "\"{}\""
                view.loadUrl(LocalRelay.ORIGIN)
            }
        } else if (onLocal) {
            // 2) já na ponte: grava as preferências (sem passar por cima do que existir) e recarrega
            moving = false
            prefs.localMoved = true
            val data = movedPrefs ?: return
            movedPrefs = null
            view.evaluateJavascript("(function(d){try{d=JSON.parse(d);for(var k in d)if(localStorage.getItem(k)===null)localStorage.setItem(k,d[k]);}catch(e){}location.reload();})($data)", null)
        }
    }

    @Deprecated("API do Android")
    override fun onBackPressed() {
        val w = web
        if (w != null && w.canGoBack()) w.goBack() else @Suppress("DEPRECATION") super.onBackPressed()
    }

    private fun speakNotice(text: String) {
        LunaVoice.play(this, prefs, text, onDone = {}, onFail = { speakNoticeAndroid(text) })
    }

    private fun speakNoticeAndroid(text: String) {
        val t = tts
        if (t != null && ttsReady) {
            t.speak(text, TextToSpeech.QUEUE_ADD, null, "aviso")
            return
        }
        pendingSpeech = text
        if (t != null) return
        tts = AndroidVoice.create(this, prefs) { t ->
            ttsReady = true
            pendingSpeech?.let { t.speak(it, TextToSpeech.QUEUE_ADD, null, "aviso") }
            pendingSpeech = null
        }
    }

    override fun onDestroy() {
        tts?.shutdown()
        WebEvents.attach(null)
        web?.destroy()
        super.onDestroy()
    }

    /**
     * Ponte chamada pela tela da Luna (Configurações › App Android). Só responde quando a página
     * aberta é a própria Luna — nenhum outro site consegue usar estas funções.
     */
    inner class Bridge {
        private fun allowed() = currentUrl.isEmpty() || sameOrigin(currentUrl)

        @JavascriptInterface fun version(): String = BuildConfig.VERSION_NAME
        @JavascriptInterface fun versionCode(): Int = BuildConfig.VERSION_CODE

        @JavascriptInterface
        fun status(): String {
            if (!allowed()) return "{}"
            val pm = getSystemService(PowerManager::class.java)
            return JSONObject()
                .put("version", BuildConfig.VERSION_NAME)
                .put("versionCode", BuildConfig.VERSION_CODE)
                .put("wake", prefs.wake)
                .put("token", prefs.token.isNotBlank())
                .put("listening", ListenService.status)
                .put("modelReady", ModelManager.ready(this@MainActivity))
                .put("mic", hasMic())
                .put("autostart", prefs.autostart)
                .put("overlay", Settings.canDrawOverlays(this@MainActivity))
                .put("battery", pm.isIgnoringBatteryOptimizations(packageName))
                .put("keepOn", prefs.keepOn)
                .put("fullscreen", prefs.fullscreen)
                .put("sensitivity", prefs.sensitivity)
                .toString()
        }

        /** Ponte do carro (OBD2): situação para a tela de Configurações */
        @JavascriptInterface
        fun obdStatus(): String {
            if (!allowed()) return "{}"
            val ctx = this@MainActivity
            val last = prefs.obdLast.takeIf { it.isNotBlank() }?.let { try { JSONObject(it) } catch (_: Exception) { null } }
            return JSONObject()
                .put("on", prefs.obdOn)
                .put("every", prefs.obdEvery)
                .put("ble", ObdService.bleAvailable(ctx))
                .put("bleOn", ObdService.bleOn(ctx))
                .put("perms", ObdService.hasPerms(ctx))
                .put("token", prefs.token.isNotBlank())
                .put("state", if (prefs.obdOn && ObdService.running) ObdService.state else "parado")
                .put("next", if (prefs.obdOn && ObdService.running && ObdService.next > 0) ObdService.next else JSONObject.NULL)
                .put("last", last ?: JSONObject.NULL)
                .toString()
        }

        @JavascriptInterface
        fun setObd(on: Boolean, everyMin: Int) {
            if (!allowed()) return
            prefs.obdOn = on
            if (everyMin in 5..60) prefs.obdEvery = everyMin
            runOnUiThread {
                if (!on) ObdService.stop(this@MainActivity)
                else if (!ObdService.hasPerms(this@MainActivity)) requestObdPermissions()
                else { ObdService.stop(this@MainActivity); ObdService.start(this@MainActivity) }
            }
        }

        @JavascriptInterface fun obdNow() { if (allowed() && prefs.obdOn) runOnUiThread { ObdService.now(this@MainActivity) } }

        @JavascriptInterface
        fun obdPermit() {
            if (!allowed()) return
            runOnUiThread {
                if (!ObdService.hasPerms(this@MainActivity)) requestObdPermissions()
                else if (!ObdService.bleOn(this@MainActivity)) try { startActivity(Intent(android.bluetooth.BluetoothAdapter.ACTION_REQUEST_ENABLE)) } catch (_: Exception) { try { startActivity(Intent(Settings.ACTION_BLUETOOTH_SETTINGS)) } catch (_: Exception) {} }
            }
        }

        @JavascriptInterface fun setToken(token: String) { if (allowed() && (token.startsWith("luna_") || token.startsWith("dia_"))) prefs.token = token }

        @JavascriptInterface
        fun setWake(on: Boolean) {
            if (!allowed()) return
            prefs.wake = on
            runOnUiThread {
                if (on) { requestRuntimePermissions(); if (hasMic()) ListenService.send(this@MainActivity, ListenService.ACTION_START) }
                else ListenService.send(this@MainActivity, ListenService.ACTION_STOP)
            }
        }

        @JavascriptInterface
        fun setSensitivity(s: String) {
            if (!allowed() || s !in listOf("alta", "normal", "baixa")) return
            prefs.sensitivity = s
            // Reinicia a escuta para valer o novo nível
            if (prefs.wake) runOnUiThread { ListenService.send(this@MainActivity, ListenService.ACTION_PAUSE); ListenService.send(this@MainActivity, ListenService.ACTION_RESUME) }
        }

        /** Vozes cadastradas (só nomes e quantidade de amostras — as assinaturas não saem do app) */
        @JavascriptInterface
        fun voiceIdStatus(): String {
            if (!allowed()) return "{}"
            val people = VoiceId.parse(prefs.voiceProfiles)
            return JSONObject()
                .put("mode", prefs.voiceMode)
                .put("rigor", prefs.voiceRigor)
                .put("minSamples", VoiceId.MIN_SAMPLES)
                .put("ready", ModelManager.spkReady(this@MainActivity))
                .put("people", org.json.JSONArray().apply { people.forEach { (n, l) -> put(JSONObject().put("name", n).put("count", l.size)) } })
                .toString()
        }

        /** Grava uma amostra de “Oi, Luna” desta pessoa (resultado chega no evento dia-native-enroll) */
        @JavascriptInterface
        fun voiceEnroll(name: String) {
            if (!allowed() || name.isBlank() || name.length > 30) return
            runOnUiThread { ListenService.send(this@MainActivity, ListenService.ACTION_ENROLL, name.trim()) }
        }

        @JavascriptInterface
        fun voiceDelete(name: String) {
            if (!allowed()) return
            val all = VoiceId.parse(prefs.voiceProfiles)
            all.remove(name)
            prefs.voiceProfiles = VoiceId.serialize(all)
            AppDiag.log("voz: cadastro de $name apagado")
        }

        @JavascriptInterface
        fun setVoiceMode(m: String) {
            if (!allowed() || m !in listOf("off", "observe", "block")) return
            prefs.voiceMode = m
            AppDiag.log("voz: modo $m")
            // Recarrega a escuta (carrega o modelo de assinatura se preciso)
            if (prefs.wake) runOnUiThread { ListenService.send(this@MainActivity, ListenService.ACTION_PAUSE); ListenService.send(this@MainActivity, ListenService.ACTION_RESUME) }
        }

        @JavascriptInterface
        fun setVoiceRigor(r: String) {
            if (allowed() && r in listOf("leve", "normal", "rigido")) prefs.voiceRigor = r
        }

        @JavascriptInterface fun setAutostart(on: Boolean) { if (allowed()) prefs.autostart = on }
        /** Presença pela câmera feita pelo app (a página recebe “dia-native-motion”) */
        @JavascriptInterface
        fun startPresence() {
            if (!allowed()) return
            runOnUiThread { presenceWanted = true; PresenceService.start(this@MainActivity) }
        }

        @JavascriptInterface
        fun stopPresence() {
            if (!allowed()) return
            runOnUiThread { presenceWanted = false; PresenceService.stop(this@MainActivity) }
        }

        /** A tela precisa da câmera (recado em vídeo, gestos): a vigia do app solta a câmera enquanto isso */
        @JavascriptInterface fun pausePresence(on: Boolean) { if (allowed()) PresenceService.setPaused(on) }

        /** Tira a permissão de administrador (para desinstalar o app ou parar de apagar a tela) */
        @JavascriptInterface
        fun disableScreenOff() {
            if (!allowed()) return
            runOnUiThread { try { getSystemService(android.app.admin.DevicePolicyManager::class.java).removeActiveAdmin(ScreenAdmin.component(this@MainActivity)) } catch (_: Exception) {} }
        }

        /** A Luna pode apagar a tela de verdade? (permissão de administrador liberada) */
        @JavascriptInterface fun screenOffReady(): Boolean = allowed() && ScreenAdmin.active(this@MainActivity)

        /** Abre o pedido do Android para a Luna poder apagar a tela */
        @JavascriptInterface
        fun enableScreenOff() {
            if (!allowed()) return
            runOnUiThread {
                try {
                    startActivity(Intent(android.app.admin.DevicePolicyManager.ACTION_ADD_DEVICE_ADMIN)
                        .putExtra(android.app.admin.DevicePolicyManager.EXTRA_DEVICE_ADMIN, ScreenAdmin.component(this@MainActivity))
                        .putExtra(android.app.admin.DevicePolicyManager.EXTRA_ADD_EXPLANATION, "Para apagar a tela quando não houver ninguém por perto. A Luna acende de novo quando alguém chegar."))
                } catch (_: Exception) {}
            }
        }

        /**
         * Ninguém por perto: a câmera passa para o vigia do app, e a tela apaga. Quando alguém chegar,
         * o vigia acende a tela e a página recebe “dia-native-wake”. Devolve false se não deu.
         */
        @JavascriptInterface
        fun sleepScreen(): Boolean {
            if (!allowed() || !ScreenAdmin.active(this@MainActivity)) return false
            AppDiag.log("sleepScreen: apagando a tela")
            runOnUiThread {
                sleeping = true
                PresenceService.sleepMode = true
                PresenceService.start(this@MainActivity)
                Handler(mainLooper).postDelayed({
                    // Alguém tocou na tela nesse meio-tempo: não apaga
                    if (sleeping) try { getSystemService(android.app.admin.DevicePolicyManager::class.java).lockNow() } catch (_: Exception) {}
                }, 1500)
            }
            return true
        }

        /** Tocaram na tela antes de apagar: cancela e devolve a câmera para a página */
        @JavascriptInterface
        fun wakeScreen() {
            if (!allowed()) return
            runOnUiThread {
                PresenceService.sleepMode = false
                if (sleeping) {
                    sleeping = false
                    web?.evaluateJavascript("window.dispatchEvent(new CustomEvent('dia-native-wake'))", null)
                }
            }
        }

        /** Tela quase apagada quando não há ninguém por perto (volta ao brilho do sistema ao desligar) */
        @JavascriptInterface
        fun setDim(on: Boolean) {
            if (!allowed()) return
            AppDiag.log("setDim($on)")
            runOnUiThread { window.attributes = window.attributes.also { it.screenBrightness = if (on) 0f else WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_NONE } }
        }

        /** Pausa a escuta do “Oi, Luna” enquanto a tela grava um recado (o microfone é um só) */
        @JavascriptInterface
        fun pauseWake(on: Boolean) {
            if (!allowed() || !prefs.wake) return
            runOnUiThread { ListenService.send(this@MainActivity, if (on) ListenService.ACTION_PAUSE else ListenService.ACTION_RESUME) }
        }

        /** A tela usa a voz em tempo real (OpenAI): o “Oi, Luna” passa a conversa para ela */
        /** Respostas faladas pelo app com a voz da Luna (Dii) ou com a voz do Android */
        @JavascriptInterface fun setLunaVoice(on: Boolean) { if (allowed()) prefs.lunaVoice = on }

        /** Vozes do Android para escolher nos ajustes da Luna (JSON). A primeira chamada prepara a voz. */
        @JavascriptInterface
        fun androidVoices(): String {
            if (!allowed()) return "{}"
            if (tts == null) runOnUiThread { if (tts == null) tts = AndroidVoice.create(this@MainActivity, prefs) { ttsReady = true } }
            return AndroidVoice.describe(this@MainActivity, if (ttsReady) tts else null, prefs)
        }

        @JavascriptInterface
        fun setAndroidVoice(name: String, rate: Float) {
            if (!allowed()) return
            prefs.ttsVoice = name
            prefs.ttsRate = rate.coerceIn(0.5f, 2f)
            runOnUiThread { tts?.let { AndroidVoice.configure(it, prefs) } }
        }

        /** Ouve como fica a voz escolhida */
        @JavascriptInterface
        fun testAndroidVoice(text: String) {
            if (!allowed()) return
            runOnUiThread { val t = tts; if (t != null && ttsReady) { AndroidVoice.configure(t, prefs); t.speak(text.take(300), TextToSpeech.QUEUE_FLUSH, null, "teste") } }
        }

        /** Baixar mais vozes (Google) ou instalar o mecanismo de voz do Google pela Play Store */
        @JavascriptInterface
        fun installAndroidVoices() {
            if (!allowed()) return
            runOnUiThread {
                val i = if (AndroidVoice.googleInstalled(this@MainActivity)) Intent(TextToSpeech.Engine.ACTION_INSTALL_TTS_DATA).setPackage(AndroidVoice.GOOGLE)
                else Intent(Intent.ACTION_VIEW, Uri.parse("market://details?id=${AndroidVoice.GOOGLE}"))
                try { startActivity(i) } catch (_: Exception) {
                    try { startActivity(Intent("com.android.settings.TTS_SETTINGS")) } catch (_: Exception) {}
                }
            }
        }

        /** Atualização automática: estado, ligar/desligar, verificar agora e liberar a instalação */
        @JavascriptInterface
        fun updateStatus(): String = if (!allowed()) "{}" else JSONObject()
            .put("auto", prefs.autoUpdate).put("canInstall", AppUpdater.canInstall(this@MainActivity))
            .put("status", AppUpdater.status).put("version", BuildConfig.VERSION_NAME).toString()

        @JavascriptInterface fun setAutoUpdate(on: Boolean) { if (allowed()) { prefs.autoUpdate = on; if (on) AppUpdater.check(this@MainActivity, prefs, force = true) } }

        @JavascriptInterface fun checkUpdate() { if (allowed()) AppUpdater.check(this@MainActivity, prefs, force = true) }

        @JavascriptInterface
        fun allowInstall() {
            if (!allowed()) return
            runOnUiThread { try { startActivity(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:$packageName"))) } catch (_: Exception) {} }
        }

        /** Descanso de tela ou tela escurecida: o “Oi, Luna” não atende até alguém chegar perto */
        @JavascriptInterface fun setResting(on: Boolean) { if (allowed()) ListenService.resting = on }
        @JavascriptInterface fun setVoiceHandoff(on: Boolean) { if (allowed()) ListenService.handoff = on }

        @JavascriptInterface fun setFullscreen(on: Boolean) { if (allowed()) { prefs.fullscreen = on; runOnUiThread { applyFullscreen() } } }
        @JavascriptInterface fun setKeepOn(on: Boolean) { if (allowed()) { prefs.keepOn = on; runOnUiThread { applyKeepOn() } } }

        /** Botão de microfone da tela: ouve o pedido pelo app (o WebView não reconhece fala). */
        @JavascriptInterface fun listen() { if (allowed()) runOnUiThread { if (hasMic()) ListenService.send(this@MainActivity, ListenService.ACTION_LISTEN_NOW) else requestRuntimePermissions() } }

        @SuppressLint("BatteryLife")
        @JavascriptInterface
        fun openBattery() {
            if (!allowed()) return
            runOnUiThread {
                try { startActivity(Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:$packageName"))) }
                catch (_: Exception) { startActivity(Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS)) }
            }
        }

        /** “Aparecer sobre outros apps”: necessário para a Luna abrir sozinha quando o tablet liga. */
        @JavascriptInterface
        fun openOverlay() {
            if (allowed()) runOnUiThread { startActivity(Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:$packageName"))) }
        }

        @JavascriptInterface fun openAppSettings() { if (allowed()) runOnUiThread { startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:$packageName"))) } }

        @JavascriptInterface fun changeServer() { runOnUiThread { showSetup() } }

        /** Atalhos de aplicativos (TV): lista os apps instalados e abre o escolhido */
        @JavascriptInterface fun listApps(): String = if (allowed()) AppLauncher.list(this@MainActivity) else "[]"
        @JavascriptInterface fun launchApp(pkg: String): Boolean = allowed() && pkg.matches(Regex("[A-Za-z0-9_.]{1,200}")) && AppLauncher.launch(this@MainActivity, pkg)

        /** Aviso falado (ex.: lava e seca terminou). Texto curto, só da própria Luna. */
        @JavascriptInterface
        fun speak(text: String) {
            if (!allowed() || text.isBlank()) return
            val t = text.take(200)
            runOnUiThread { speakNotice(t) }
        }

        /**
         * Atualização: baixa o APK novo pela própria Luna (com o login do app) para a pasta Downloads.
         * Ao terminar, tocar no aviso abre o instalador do Android, que pede confirmação.
         */
        @JavascriptInterface
        fun update() {
            if (!allowed()) return
            runOnUiThread {
                val url = "${prefs.url}/api/android/apk"
                val req = android.app.DownloadManager.Request(Uri.parse(url))
                    // O login pode estar na ponte local (127.0.0.1) ou no endereço direto
                    .addRequestHeader("Cookie", CookieManager.getInstance().let { it.getCookie(LocalRelay.ORIGIN) ?: it.getCookie(url) } ?: "")
                    .setMimeType("application/vnd.android.package-archive")
                    .setTitle("Luna — atualização")
                    .setDescription("Toque para instalar a nova versão")
                    .setNotificationVisibility(android.app.DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
                    .setDestinationInExternalPublicDir(android.os.Environment.DIRECTORY_DOWNLOADS, "Luna-${System.currentTimeMillis()}.apk")
                getSystemService(android.app.DownloadManager::class.java).enqueue(req)
            }
        }
    }
}
