package br.dia.app

/**
 * Ponte do carro: regras do adaptador OBD2 (ELM327) que não dependem do Bluetooth — testadas em ObdProtoTest.
 * Só LEITURA: qualquer pedido fora da lista é recusado aqui e de novo no servidor (nunca o modo 04, apagar códigos).
 */
object ObdProto {
    val SAFE = Regex("^(AT(Z|E0|L0|S1|H0|SP0|I|RV|DPN|AT1|ST[0-9A-F]{2})|01[0-9A-F]{2}|03|07|0A)$")
    val NAME = Regex("obd|elm|v-?link|vgate|konnwei|icar|veepeak|carista|obdlink", RegexOption.IGNORE_CASE)

    /** Pedidos com o carro desligado: só conhece o adaptador e a bateria; 0100 diz se o carro responde */
    val INIT = listOf("ATZ" to 3000L, "ATE0" to 1500L, "ATL0" to 1500L, "ATS1" to 1500L, "ATH0" to 1500L, "ATSP0" to 1500L, "ATI" to 1500L, "ATRV" to 1500L, "0100" to 15000L)
    /** Com o carro respondendo: protocolo, luz, códigos, motor, o que ele informa, tanque, km e a bateria de novo (alternador) */
    val FULL = listOf("ATDPN" to 1500L, "0101" to 4000L, "03" to 6000L, "07" to 6000L, "0A" to 6000L, "0105" to 4000L, "0120" to 4000L, "012F" to 4000L, "0131" to 4000L, "0121" to 4000L, "01A6" to 4000L, "ATRV" to 1500L)

    /** UUID curto (fff1) para os padrões do Bluetooth; o longo nos demais */
    fun short(uuid: String): String {
        val m = Regex("^0000([0-9a-f]{4})-0000-1000-8000-00805f9b34fb$", RegexOption.IGNORE_CASE).find(uuid)
        return (m?.groupValues?.get(1) ?: uuid).lowercase()
    }

    /** Serviços padrão (nome do aparelho, bateria…) não servem para conversar: 2a00–2aff */
    fun standard(short: String) = Regex("^2a[0-9a-f]{2}$").matches(short)

    /** Ordem de preferência: canal de resposta e canal de envio das cópias de ELM327 */
    fun notifyRank(short: String) = listOf("fff1", "ffe1").indexOf(short).let { if (it < 0) 9 else it }
    fun writeRank(short: String) = listOf("fff2", "ffe1", "fff1").indexOf(short).let { if (it < 0) 9 else it }

    /** O carro respondeu ao 0100 (tem “41 00”) */
    fun ecuAnswered(raw: String): Boolean {
        if (Regex("NO DATA|UNABLE TO CONNECT|CAN ERROR|BUS ERROR|STOPPED", RegexOption.IGNORE_CASE).containsMatchIn(raw)) return false
        return raw.replace(Regex("\\s"), "").uppercase().contains("4100")
    }

    /** "12.6V" → 12.6 */
    fun voltage(raw: String): Double? {
        val m = Regex("(\\d{1,2}[.,]\\d)\\s*V", RegexOption.IGNORE_CASE).find(raw) ?: return null
        val v = m.groupValues[1].replace(',', '.').toDoubleOrNull() ?: return null
        return if (v > 3 && v < 30) v else null
    }

    /** Tira o eco do pedido do começo da resposta */
    fun clean(cmd: String, raw: String) = raw.replace(Regex("^" + Regex.escape(cmd) + "\\s*", RegexOption.IGNORE_CASE), "").trim()
}

/**
 * Ritmo da ponte: o tanque só aparece com o motor ligado, que na garagem dura pouco (chegada e saída).
 * Uma espiada leve (só procura o adaptador, sem conectar) a cada minuto: se ele some e volta, é chegada
 * ou partida — lê na hora. Com o motor ligado, lê de minuto em minuto (até 30 min seguidos).
 */
object ObdPace {
    const val PEEK_MS = 60_000L
    const val PEEK_SCAN_MS = 6_000L
    const val AWAY_MS = 3 * 60_000L
    const val FAST_MS = 60_000L
    const val FAST_MAX_MS = 30 * 60_000L
    const val RUNNING_V = 13.2

    /** Alternador carregando (motor ligado) ou o carro respondendo (ignição ligada) */
    fun running(volts: Double?, ecu: Boolean) = ecu || (volts != null && volts >= RUNNING_V)

    /** O adaptador reapareceu depois de sumir por um tempo */
    fun arrived(absentSince: Long, now: Long) = absentSince > 0 && now - absentSince >= AWAY_MS

    /** Quem achou o adaptador foi a leitura normal, antes da espiada: se é chegada, também pergunta ao carro */
    fun forceOnFound(forced: Boolean, absentSince: Long, now: Long) = forced || arrived(absentSince, now)

    /** Espera até a próxima leitura completa */
    fun nextFull(running: Boolean, fastSince: Long, now: Long, everyMin: Int): Long =
        if (running && (fastSince <= 0 || now - fastSince < FAST_MAX_MS)) FAST_MS else everyMin.coerceIn(5, 60) * 60_000L

    /** Bateria acima disso = motor ligado (alternador): só então chama o carro, a não ser no "Ler agora" */
    const val WAKE_V = 13.0
    fun askCar(volts: Double?, force: Boolean) = force || volts == null || volts >= WAKE_V

    /** Conexão: espera de cada tentativa e pausa entre elas (a última é a “paciente”) */
    val CONNECT_WAIT_MS = longArrayOf(12_000L, 12_000L, 25_000L)
    val CONNECT_PAUSE_MS = longArrayOf(2_500L, 5_000L)
    const val RETRY_MS = 60_000L
    const val RETRY_MAX = 5

    /** Achou e não conectou: tenta de novo logo, até RETRY_MAX vezes seguidas; depois volta ao ritmo normal */
    fun retryAfterFail(streak: Int): Long? = if (streak in 1..RETRY_MAX) RETRY_MS else null

    /** Não vale espiar se a leitura completa já vem logo */
    fun peekUseful(nextFullAt: Long, now: Long) = nextFullAt - now > PEEK_MS + 30_000L
}
