package br.dia.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ObdProtoTest {
    @Test fun soLeitura() {
        for (ok in listOf("ATZ", "ATRV", "0100", "0101", "03", "07", "0A", "01A6", "ATDPN")) assertTrue(ok, ObdProto.SAFE.matches(ok))
        for (bad in listOf("04", "14FF00", "2E", "ATMA", "ATPP", "0100\r04")) assertFalse(bad, ObdProto.SAFE.matches(bad))
        for ((cmd, _) in ObdProto.INIT + ObdProto.FULL) assertTrue(cmd, ObdProto.SAFE.matches(cmd))
    }

    @Test fun nomes() {
        assertTrue(ObdProto.NAME.containsMatchIn("OBDII"))
        assertTrue(ObdProto.NAME.containsMatchIn("Vgate iCar Pro"))
        assertFalse(ObdProto.NAME.containsMatchIn("Galaxy Buds"))
    }

    @Test fun canais() {
        assertEquals("fff1", ObdProto.short("0000FFF1-0000-1000-8000-00805F9B34FB"))
        assertEquals("e7810a71-73ae-499d-8c15-faa9aef0c3f2", ObdProto.short("E7810A71-73AE-499D-8C15-FAA9AEF0C3F2"))
        assertTrue(ObdProto.standard("2a00"))
        assertFalse(ObdProto.standard("fff2"))
        assertTrue(ObdProto.writeRank("fff2") < ObdProto.writeRank("ffe1"))
        assertTrue(ObdProto.notifyRank("fff1") < ObdProto.notifyRank("abcd"))
    }

    @Test fun respostas() {
        assertTrue(ObdProto.ecuAnswered("SEARCHING...\r41 00 BE 3E B8 13 \r\r>"))
        assertFalse(ObdProto.ecuAnswered("SEARCHING...\rUNABLE TO CONNECT\r\r>"))
        assertFalse(ObdProto.ecuAnswered("NO DATA\r>"))
        assertEquals(12.6, ObdProto.voltage("12.6V\r>")!!, 0.001)
        assertNull(ObdProto.voltage("?\r>"))
        assertEquals("12.6V\r>", ObdProto.clean("ATRV", "ATRV\r12.6V\r>"))
    }

    @Test fun ritmo() {
        val t = 10_000_000L
        // motor ligado (alternador) ou carro respondendo: lê de minuto em minuto
        assertTrue(ObdPace.running(14.1, false))
        assertTrue(ObdPace.running(null, true))
        assertFalse(ObdPace.running(12.5, false))
        assertFalse(ObdPace.running(null, false))
        assertEquals(60_000L, ObdPace.nextFull(true, t, t + 5 * 60_000L, 10))
        // ligado há mais de 30 min parado na garagem: volta ao normal
        assertEquals(10 * 60_000L, ObdPace.nextFull(true, t, t + 31 * 60_000L, 10))
        assertEquals(10 * 60_000L, ObdPace.nextFull(false, 0, t, 10))
        assertEquals(5 * 60_000L, ObdPace.nextFull(false, 0, t, 1))
        // sumiu por 3 min ou mais e voltou: chegada; piscada curta não conta
        assertTrue(ObdPace.arrived(t, t + 3 * 60_000L))
        assertFalse(ObdPace.arrived(t, t + 60_000L))
        assertFalse(ObdPace.arrived(0, t))
        // leitura completa já vem logo: não espia
        assertFalse(ObdPace.peekUseful(t + 60_000L, t))
        assertTrue(ObdPace.peekUseful(t + 5 * 60_000L, t))
    }

    @Test fun chegadaVistaPelaLeituraNormal() {
        val t = 10_000_000L
        assertTrue(ObdPace.forceOnFound(false, t, t + 3 * 60_000L))   // voltou depois de sumir: pergunta ao carro
        assertFalse(ObdPace.forceOnFound(false, t, t + 60_000L))      // piscada curta
        assertFalse(ObdPace.forceOnFound(false, 0, t))                // nunca sumiu: poupa a bateria
        assertTrue(ObdPace.forceOnFound(true, 0, t))                  // "Ler agora"
    }

    @Test fun poupaBateria() {
        assertFalse(ObdPace.askCar(12.4, false))   // parado: só lê a bateria
        assertTrue(ObdPace.askCar(14.0, false))    // motor ligado
        assertTrue(ObdPace.askCar(12.4, true))     // "Ler agora"
        assertTrue(ObdPace.askCar(null, false))    // não leu a tensão: pergunta
    }

    @Test fun tentaDeNovo() {
        assertNull(ObdPace.retryAfterFail(0))
        assertEquals(60_000L, ObdPace.retryAfterFail(1))
        assertEquals(60_000L, ObdPace.retryAfterFail(5))
        assertNull(ObdPace.retryAfterFail(6))   // adaptador estranho: não fica insistindo
        assertEquals(ObdPace.CONNECT_WAIT_MS.size - 1, ObdPace.CONNECT_PAUSE_MS.size)
    }
}
