package dev.shield.android.data

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class KeyProofTest {
    private val token = "k3J9xq2LmP8vR4tW7yZ1aB5c"
    private val nonce = "q7Hc2mN9vX4pL1sR8tY3wZ"

    /** Values from electron/gateway/pairing.ts, so both sides agree */
    @Test
    fun matchesTheDesktop() {
        assertEquals("e10762efd314ebe97fbf3e7187dddd8f", KeyProof.keyId(token))
        assertTrue(KeyProof.verify(token, nonce, "41f521e38fd18964fca09fbfb1762eea681cbb49176b41326011a7aaadaf07da"))
    }

    @Test
    fun rejectsAProofForAnotherNonceOrKey() {
        val proof = KeyProof.expected(token, nonce)
        assertFalse(KeyProof.verify(token, KeyProof.nonce(), proof))
        assertFalse(KeyProof.verify("another-token-entirely", nonce, proof))
        assertFalse(KeyProof.verify(token, nonce, "0".repeat(64)))
    }

    @Test
    fun noncesAreFresh() {
        assertNotEquals(KeyProof.nonce(), KeyProof.nonce())
        assertTrue(KeyProof.nonce().matches(Regex("^[A-Za-z0-9_-]{32}$")))
    }
}
