package dev.shield.android.data

import org.junit.Assert.assertEquals
import org.junit.Test

class PairingFollowTest {
    private val lan = listOf("192.168.1.167")
    private val tailscale = listOf("100.95.54.108")
    private fun pairing(host: String, alt: String? = null) = Pairing(host, 8765, "t".repeat(32), "PC", alt)

    @Test
    fun aPhonePairedOverTailscaleGetsTheHomeAddress() {
        val moved = pairing("100.95.54.108").following(lan, tailscale)
        assertEquals("192.168.1.167", moved.host)
        assertEquals("100.95.54.108", moved.altHost)
    }

    @Test
    fun currentAddressesAreKept() {
        val p = pairing("192.168.1.167", "100.95.54.108")
        assertEquals(p, p.following(lan, tailscale))
    }

    @Test
    fun aNewHomeAddressReplacesTheOldOne() {
        val moved = pairing("192.168.1.50", "100.95.54.108").following(lan, tailscale)
        assertEquals(pairing("192.168.1.167", "100.95.54.108"), moved)
    }

    @Test
    fun tailscaleSetUpLaterIsAddedAsTheFallback() {
        val moved = pairing("192.168.1.167").following(lan, tailscale)
        assertEquals(pairing("192.168.1.167", "100.95.54.108"), moved)
    }

    @Test
    fun nothingGivenChangesNothing() {
        val p = pairing("192.168.1.167", "100.95.54.108")
        assertEquals(p, p.following(emptyList(), emptyList()))
    }
}
