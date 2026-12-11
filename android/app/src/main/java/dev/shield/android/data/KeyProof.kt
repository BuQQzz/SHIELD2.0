package dev.shield.android.data

import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Base64
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec

/**
 * Checks that whoever answers is the paired PC before the phone sends it
 * the token. The PC stores only H, the SHA-256 of the token; it proves it
 * holds H with an HMAC over a fresh nonce. Matches electron/gateway/pairing.ts.
 */
object KeyProof {
    private val random = SecureRandom()

    private fun sha256(bytes: ByteArray) = MessageDigest.getInstance("SHA-256").digest(bytes)
    private fun hex(bytes: ByteArray) = bytes.joinToString("") { "%02x".format(it) }

    /** H, as hex */
    fun hash(token: String): String = hex(sha256(token.toByteArray()))

    /** Names the key without revealing it */
    fun keyId(token: String): String = hex(sha256("shield-key-id:${hash(token)}".toByteArray())).take(32)

    fun nonce(): String = Base64.getUrlEncoder().withoutPadding().encodeToString(ByteArray(24).also(random::nextBytes))

    fun expected(token: String, nonce: String): String {
        val mac = Mac.getInstance("HmacSHA256")
        mac.init(SecretKeySpec(sha256(token.toByteArray()), "HmacSHA256"))
        return hex(mac.doFinal("shield-pc-proof:$nonce".toByteArray()))
    }

    fun verify(token: String, nonce: String, proof: String): Boolean =
        MessageDigest.isEqual(expected(token, nonce).toByteArray(), proof.lowercase().toByteArray())
}
