package br.dia.app

import android.Manifest
import android.annotation.SuppressLint
import android.app.NotificationManager
import android.app.Service
import android.bluetooth.BluetoothDevice
import android.bluetooth.BluetoothGatt
import android.bluetooth.BluetoothGattCallback
import android.bluetooth.BluetoothGattCharacteristic
import android.bluetooth.BluetoothGattDescriptor
import android.bluetooth.BluetoothManager
import android.bluetooth.BluetoothProfile
import android.bluetooth.le.ScanCallback
import android.bluetooth.le.ScanResult
import android.bluetooth.le.ScanSettings
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.os.IBinder
import android.os.PowerManager
import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.util.UUID

/**
 * Ponte do carro: a cada N minutos procura o adaptador OBD2 (Bluetooth LE), conversa só para LER
 * (bateria; com a ignição ligada, luz de defeito, códigos, motor, tanque, km), solta o adaptador e manda as
 * respostas cruas para a Luna (/api/car/obd, com o token do tablet). Quem entende as respostas é o servidor.
 * Entre uma leitura e outra, espia a cada minuto se o adaptador está por perto (sem conectar): se ele some e
 * volta (chegada ou partida), lê na hora; com o motor ligado, lê de minuto em minuto (ver ObdPace).
 */
class ObdService : Service() {
    companion object {
        private const val CHANNEL = "carro"
        private const val NOTIF_ID = 9
        const val ACTION_NOW = "br.dia.app.OBD_NOW"
        private val CCCD: UUID = UUID.fromString("00002902-0000-1000-8000-00805f9b34fb")

        @Volatile var running = false
            private set
        /** parado | procurando | conectando | lendo | enviando | esperando */
        @Volatile var state = "parado"
            private set
        @Volatile var next: Long = 0
            private set

        fun perms(): List<String> =
            if (Build.VERSION.SDK_INT >= 31) listOf(Manifest.permission.BLUETOOTH_SCAN, Manifest.permission.BLUETOOTH_CONNECT)
            else listOf(Manifest.permission.ACCESS_FINE_LOCATION)

        fun hasPerms(ctx: Context) = perms().all { ctx.checkSelfPermission(it) == PackageManager.PERMISSION_GRANTED }

        fun bleAvailable(ctx: Context) = ctx.packageManager.hasSystemFeature(PackageManager.FEATURE_BLUETOOTH_LE)

        fun bleOn(ctx: Context) = try { ctx.getSystemService(BluetoothManager::class.java)?.adapter?.isEnabled == true } catch (_: Exception) { false }

        fun start(ctx: Context) {
            if (!hasPerms(ctx) || !bleAvailable(ctx)) return
            try { Compat.startForegroundService(ctx, Intent(ctx, ObdService::class.java)) } catch (_: Exception) {}
        }

        fun now(ctx: Context) {
            if (!hasPerms(ctx)) return
            try { Compat.startForegroundService(ctx, Intent(ctx, ObdService::class.java).setAction(ACTION_NOW)) } catch (_: Exception) {}
        }

        fun stop(ctx: Context) {
            state = "parado"
            next = 0
            if (running) ctx.stopService(Intent(ctx, ObdService::class.java))
        }
    }

    private var thread: HandlerThread? = null
    private var handler: Handler? = null
    private lateinit var prefs: Prefs
    private var busy = false
    private val tick = Runnable { runOnce() }
    private val peek = Runnable { peekOnce() }
    /** Desde quando o adaptador sumiu (0 = está por perto) */
    private var absentSince = 0L
    /** Desde quando está lendo de minuto em minuto (0 = ritmo normal) */
    private var fastSince = 0L
    /** "Ler agora": pergunta ao carro mesmo com o motor desligado */
    @Volatile private var forced = false
    /** A última leitura teve resposta do carro (ignição ligada) */
    private var lastEcu = false
    /** Tentativas seguidas que acharam o adaptador e não conectaram */
    private var failStreak = 0

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        prefs = Prefs(this)
        Compat.channel(this, CHANNEL, "Ponte do carro (OBD2)", NotificationManager.IMPORTANCE_MIN)
        val n = Compat.builder(this, CHANNEL).setSmallIcon(R.drawable.ic_stat_dia).setContentTitle("Luna").setContentText("Lê o carro na garagem (só leitura)").setOngoing(true).build()
        try {
            if (Build.VERSION.SDK_INT >= 29) startForeground(NOTIF_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE) else startForeground(NOTIF_ID, n)
        } catch (e: Exception) {
            AppDiag.log("carro: não iniciou (${e.message})")
            stopSelf()
            return
        }
        running = true
        thread = HandlerThread("luna-carro").also { it.start() }
        handler = Handler(thread!!.looper)
        schedule(20_000)
        schedulePeek(ObdPace.PEEK_MS)
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (!prefs.obdOn) { stopSelf(); return START_NOT_STICKY }
        if (intent?.action == ACTION_NOW) { forced = true; schedule(0) }
        return START_STICKY
    }

    override fun onDestroy() {
        running = false
        state = "parado"
        handler?.removeCallbacksAndMessages(null)
        thread?.quitSafely()
        super.onDestroy()
    }

    private fun schedule(delay: Long) {
        val h = handler ?: return
        h.removeCallbacks(tick)
        next = System.currentTimeMillis() + delay
        h.postDelayed(tick, delay)
    }

    private fun schedulePeek(delay: Long) {
        val h = handler ?: return
        h.removeCallbacks(peek)
        h.postDelayed(peek, delay)
    }

    /** Espiada leve: só procura o adaptador. Se ele voltou depois de sumir, lê agora. */
    private fun peekOnce() {
        val now = System.currentTimeMillis()
        if (busy || !bleOn(this) || !ObdPace.peekUseful(next, now)) { schedulePeek(ObdPace.PEEK_MS); return }
        val wl = getSystemService(PowerManager::class.java).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "luna:carro-espia")
        wl.acquire(30_000L)
        val found = try { scan(ObdPace.PEEK_SCAN_MS) != null } catch (_: Exception) { null } finally { if (wl.isHeld) wl.release() }
        when (found) {
            true -> if (ObdPace.arrived(absentSince, System.currentTimeMillis())) {
                AppDiag.log("carro: adaptador voltou, lendo agora")
                absentSince = 0
                forced = true // chegada ou partida: o motor deve estar ligado, pergunta ao carro mesmo com a tensão baixa
                schedule(0)
            } else absentSince = 0
            false -> if (absentSince == 0L) absentSince = System.currentTimeMillis()
            null -> {}
        }
        schedulePeek(ObdPace.PEEK_MS)
    }

    private fun runOnce() {
        if (busy) return
        busy = true
        val wl = getSystemService(PowerManager::class.java).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "luna:carro")
        wl.acquire(4 * 60_000L)
        var result: JSONObject
        try {
            result = session()
        } catch (e: Exception) {
            result = JSONObject().put("ok", false).put("msg", e.message ?: "Falhou")
        } finally {
            if (wl.isHeld) wl.release()
            busy = false
        }
        // Pedido do usuário ou chegada continuam valendo nas novas tentativas (achou e não conectou)
        if (result.optBoolean("ok") || !result.has("name")) forced = false
        lastEcu = result.optBoolean("ok") && result.optBoolean("ecu")
        result.put("at", System.currentTimeMillis())
        prefs.obdLast = result.toString()
        AppDiag.log("carro: ${result.optString("msg")}")
        state = "esperando"
        val now = System.currentTimeMillis()
        if (result.has("name")) absentSince = 0 else if (result.optString("msg") == "Carro fora de alcance" && absentSince == 0L) absentSince = now
        val running = result.optBoolean("ok") && ObdPace.running(result.optDouble("volts").takeIf { !it.isNaN() }, result.optBoolean("ecu"))
        fastSince = if (!running) 0L else if (fastSince == 0L) now else fastSince
        // Achou o adaptador mas não conectou: tenta de novo em 1 min (a janela com o motor ligado é curta)
        failStreak = if (!result.optBoolean("ok") && result.has("name")) failStreak + 1 else 0
        schedule(ObdPace.retryAfterFail(failStreak) ?: ObdPace.nextFull(running, fastSince, now, prefs.obdEvery))
    }

    // ---------------- Bluetooth ----------------

    private class Link : BluetoothGattCallback() {
        @Volatile var conn = -1 // -1 esperando · 1 conectado · 0 caiu
        /** Código do Bluetooth quando não conecta (133 = erro genérico, 8 = sumiu, 62 = não respondeu) */
        @Volatile var status = 0
        @Volatile var services = -1
        @Volatile var desc = -1
        @Volatile var write = -1
        val buf = StringBuffer()

        override fun onConnectionStateChange(g: BluetoothGatt, status: Int, newState: Int) {
            this.status = status
            conn = if (status == BluetoothGatt.GATT_SUCCESS && newState == BluetoothProfile.STATE_CONNECTED) 1 else 0
        }
        override fun onServicesDiscovered(g: BluetoothGatt, status: Int) { services = status }
        override fun onDescriptorWrite(g: BluetoothGatt, d: BluetoothGattDescriptor, status: Int) { desc = status }
        override fun onCharacteristicWrite(g: BluetoothGatt, c: BluetoothGattCharacteristic, status: Int) { write = status }
        override fun onCharacteristicChanged(g: BluetoothGatt, c: BluetoothGattCharacteristic, value: ByteArray) { buf.append(String(value, Charsets.ISO_8859_1)) }
        @Deprecated("Android 12 ou anterior")
        @Suppress("DEPRECATION")
        override fun onCharacteristicChanged(g: BluetoothGatt, c: BluetoothGattCharacteristic) {
            if (Build.VERSION.SDK_INT < 33) buf.append(String(c.value ?: ByteArray(0), Charsets.ISO_8859_1))
        }
    }

    private fun waitFor(ms: Long, ok: () -> Boolean): Boolean {
        val end = System.currentTimeMillis() + ms
        while (System.currentTimeMillis() < end) {
            if (ok()) return true
            Thread.sleep(40)
        }
        return ok()
    }

    /** Procura o adaptador anunciando agora (até 12 s): pelo endereço guardado ou pelo nome */
    @SuppressLint("MissingPermission")
    private fun scan(maxMs: Long = 12_000): Pair<BluetoothDevice, Int>? {
        val scanner = getSystemService(BluetoothManager::class.java).adapter.bluetoothLeScanner ?: throw Exception("Bluetooth do tablet desligado")
        var hit: Pair<BluetoothDevice, Int>? = null
        val mac = prefs.obdMac
        val cb = object : ScanCallback() {
            override fun onScanResult(type: Int, r: ScanResult) {
                val name = try { r.device.name } catch (_: Exception) { null } ?: r.scanRecord?.deviceName ?: ""
                val match = if (mac.isNotBlank()) r.device.address.equals(mac, true) || (ObdProto.NAME.containsMatchIn(name)) else ObdProto.NAME.containsMatchIn(name)
                if (match && (hit == null || r.rssi > hit!!.second)) hit = r.device to r.rssi
            }
        }
        scanner.startScan(null, ScanSettings.Builder().setScanMode(ScanSettings.SCAN_MODE_LOW_LATENCY).build(), cb)
        try {
            // achou pelo endereço guardado: não precisa esperar o resto
            waitFor(maxMs) { hit != null && (mac.isBlank() || hit!!.first.address.equals(mac, true)) }
            if (hit == null) waitFor(500) { false }
        } finally {
            try { scanner.stopScan(cb) } catch (_: Exception) {}
        }
        return hit
    }

    @SuppressLint("MissingPermission")
    private fun session(): JSONObject {
        if (!bleOn(this)) return JSONObject().put("ok", false).put("msg", "Bluetooth do tablet desligado")
        if (prefs.url.isBlank() || prefs.token.isBlank()) return JSONObject().put("ok", false).put("msg", "Falta ativar o tablet (Configurações › Ponte do carro)")
        state = "procurando"
        val (dev, rssi) = scan() ?: return JSONObject().put("ok", false).put("msg", "Carro fora de alcance")
        // A leitura normal pode achar o carro antes da espiada: a chegada vale do mesmo jeito
        if (!forced && ObdPace.forceOnFound(false, absentSince, System.currentTimeMillis())) {
            AppDiag.log("carro: adaptador voltou (leitura normal), perguntando ao carro")
            forced = true
        }
        val name = try { dev.name } catch (_: Exception) { null } ?: "OBDII"
        prefs.obdMac = dev.address
        var lastErr = ""
        // Logo depois da busca o Bluetooth de alguns tablets ainda está ocupado: respira antes de conectar
        Thread.sleep(600)
        for (attempt in 1..ObdPace.CONNECT_WAIT_MS.size) {
            if (attempt > 1) Thread.sleep(ObdPace.CONNECT_PAUSE_MS[attempt - 2])
            state = "conectando"
            val link = Link()
            // Última tentativa: conexão “paciente” (o próprio Android espera o adaptador aparecer)
            val auto = attempt == ObdPace.CONNECT_WAIT_MS.size
            val gatt = if (Build.VERSION.SDK_INT >= 23) dev.connectGatt(this, auto, link, BluetoothDevice.TRANSPORT_LE) else dev.connectGatt(this, auto, link)
            try {
                if (!waitFor(ObdPace.CONNECT_WAIT_MS[attempt - 1]) { link.conn != -1 } || link.conn != 1) {
                    lastErr = if (link.conn == -1) "não respondeu" else "não conectou, código ${link.status}"
                    continue
                }
                gatt.discoverServices()
                if (!waitFor(10_000) { link.services != -1 } || link.services != BluetoothGatt.GATT_SUCCESS) { lastErr = "não mostrou os canais"; continue }
                state = "lendo"
                // Carro respondeu na leitura anterior: continua perguntando até ele desligar
                val answers = talk(gatt, link, forced || lastEcu)
                if (answers == null) { lastErr = "não respondeu"; continue }
                state = "enviando"
                val battery = firstVoltage(answers)
                val volts = maxVoltage(answers)
                val ecu = (0 until answers.length()).any { answers.getJSONObject(it).let { a -> a.getString("cmd") == "0100" && ObdProto.ecuAnswered(a.getString("out")) } }
                val sent = post(answers, name, rssi)
                return JSONObject().put("ok", sent == null).put("msg", sent ?: ((if (ecu) "Leitura completa" else "Bateria lida") + (volts?.let { " · " + String.format(java.util.Locale("pt", "BR"), "%.1f V", it) } ?: "")))
                    .put("name", name).put("rssi", rssi).put("battery", battery ?: JSONObject.NULL).put("volts", volts ?: JSONObject.NULL).put("ecu", ecu)
            } catch (e: Exception) {
                lastErr = e.message ?: "erro"
            } finally {
                try { gatt.disconnect() } catch (_: Exception) {}
                try { gatt.close() } catch (_: Exception) {}
            }
        }
        return JSONObject().put("ok", false).put("msg", "Não conectou no adaptador ($lastErr)").put("name", name).put("rssi", rssi)
    }

    /** Maior tensão lida (a do fim, com o alternador carregando, diz se o motor está ligado) */
    private fun maxVoltage(a: JSONArray): Double? =
        (0 until a.length()).map { a.getJSONObject(it) }.filter { it.getString("cmd") == "ATRV" }.mapNotNull { ObdProto.voltage(it.getString("out")) }.maxOrNull()

    private fun firstVoltage(a: JSONArray): Double? {
        for (i in 0 until a.length()) { val o = a.getJSONObject(i); if (o.getString("cmd") == "ATRV") return ObdProto.voltage(o.getString("out")) }
        return null
    }

    /** Liga o canal de resposta, descobre por onde mandar e faz as perguntas (só as da lista) */
    @SuppressLint("MissingPermission")
    @Suppress("DEPRECATION")
    private fun talk(gatt: BluetoothGatt, link: Link, force: Boolean): JSONArray? {
        data class Ch(val c: BluetoothGattCharacteristic, val short: String)
        val chars = gatt.services.flatMap { it.characteristics }.map { Ch(it, ObdProto.short(it.uuid.toString())) }.filter { !ObdProto.standard(it.short) }
        val notify = chars.filter { it.c.properties and (BluetoothGattCharacteristic.PROPERTY_NOTIFY or BluetoothGattCharacteristic.PROPERTY_INDICATE) != 0 }.minByOrNull { ObdProto.notifyRank(it.short) } ?: return null
        gatt.setCharacteristicNotification(notify.c, true)
        notify.c.getDescriptor(CCCD)?.let { d ->
            val v = if (notify.c.properties and BluetoothGattCharacteristic.PROPERTY_NOTIFY != 0) BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE else BluetoothGattDescriptor.ENABLE_INDICATION_VALUE
            link.desc = -1
            if (Build.VERSION.SDK_INT >= 33) gatt.writeDescriptor(d, v) else { d.value = v; gatt.writeDescriptor(d) }
            waitFor(5_000) { link.desc != -1 }
        }
        // Cada canal que aceita escrita, primeiro sem confirmação (as cópias de ELM327 preferem)
        val writes = chars.filter { it.c.properties and (BluetoothGattCharacteristic.PROPERTY_WRITE or BluetoothGattCharacteristic.PROPERTY_WRITE_NO_RESPONSE) != 0 }
            .sortedBy { ObdProto.writeRank(it.short) }
            .flatMap { ch ->
                listOfNotNull(
                    if (ch.c.properties and BluetoothGattCharacteristic.PROPERTY_WRITE_NO_RESPONSE != 0) ch.c to BluetoothGattCharacteristic.WRITE_TYPE_NO_RESPONSE else null,
                    if (ch.c.properties and BluetoothGattCharacteristic.PROPERTY_WRITE != 0) ch.c to BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT else null,
                )
            }
        fun writeRaw(c: BluetoothGattCharacteristic, type: Int, cmd: String): Boolean {
            val data = (cmd + "\r").toByteArray(Charsets.ISO_8859_1)
            var i = 0
            while (i < data.size) {
                val chunk = data.copyOfRange(i, minOf(i + 20, data.size))
                link.write = -1
                val ok = if (Build.VERSION.SDK_INT >= 33) gatt.writeCharacteristic(c, chunk, type) == BluetoothGatt.GATT_SUCCESS
                else { c.writeType = type; c.value = chunk; gatt.writeCharacteristic(c) }
                if (!ok) return false
                waitFor(3_000) { link.write != -1 }
                i += 20
            }
            return true
        }
        var chosen: Pair<BluetoothGattCharacteristic, Int>? = null
        for ((c, type) in writes) {
            link.buf.setLength(0)
            if (!writeRaw(c, type, "ATI")) continue
            if (waitFor(2_500) { link.buf.contains(">") } || link.buf.isNotBlank()) { chosen = c to type; break }
        }
        val (wc, wt) = chosen ?: return null
        val out = JSONArray()
        var fails = 0
        fun ask(cmd: String, ms: Long): String? {
            if (!ObdProto.SAFE.matches(cmd)) throw IllegalStateException("Pedido não permitido: $cmd")
            link.buf.setLength(0)
            if (!writeRaw(wc, wt, cmd)) { if (++fails >= 3) throw Exception("a conexão caiu"); return null }
            fails = 0
            waitFor(ms) { link.buf.contains(">") }
            val ans = ObdProto.clean(cmd, link.buf.toString())
            out.put(JSONObject().put("cmd", cmd).put("out", ans.take(3900)))
            return ans
        }
        var ecu = false
        var volts: Double? = null
        for ((cmd, ms) in ObdProto.INIT) {
            // Motor desligado: não chama o carro (acordar as centrais gasta a bateria parada)
            if (cmd == "0100" && !ObdPace.askCar(volts, force)) continue
            val a = ask(cmd, ms)
            if (cmd == "ATRV") volts = a?.let { ObdProto.voltage(it) }
            if (cmd == "0100") ecu = a != null && ObdProto.ecuAnswered(a)
        }
        if (ecu) for ((cmd, ms) in ObdProto.FULL) ask(cmd, ms)
        try { gatt.setCharacteristicNotification(notify.c, false) } catch (_: Exception) {}
        return out
    }

    /** Manda para a Luna. Devolve null se deu certo, ou o motivo. */
    private fun post(answers: JSONArray, name: String, rssi: Int): String? {
        val conn = try { URL("${prefs.url}/api/car/obd").openConnection() as HttpURLConnection } catch (_: Exception) { return "Endereço da Luna inválido" }
        return try {
            conn.requestMethod = "POST"
            conn.connectTimeout = 8_000
            conn.readTimeout = 15_000
            conn.doOutput = true
            conn.setRequestProperty("Authorization", "Bearer ${prefs.token}")
            conn.setRequestProperty("Content-Type", "application/json; charset=utf-8")
            conn.outputStream.use { it.write(JSONObject().put("answers", answers).put("name", name.take(40)).put("rssi", rssi.coerceIn(-127, 20)).toString().toByteArray()) }
            when (conn.responseCode) {
                in 200..299 -> null
                401 -> "A Luna não aceitou o token do tablet: ative de novo nos Ajustes"
                else -> "A Luna recusou a leitura (${conn.responseCode})"
            }
        } catch (_: Exception) {
            "Não consegui falar com o servidor da Luna"
        } finally {
            conn.disconnect()
        }
    }
}
