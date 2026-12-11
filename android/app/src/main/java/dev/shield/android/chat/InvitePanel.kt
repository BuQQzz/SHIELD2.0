package dev.shield.android.chat

/**
 * Pairing another device from this one: the PC makes a one-time code, this
 * phone shows it. The new device pairs with the PC itself and gets its own
 * key, so this phone's key never leaves it.
 */
data class InvitePanel(
    val open: Boolean = false,
    val loading: Boolean = false,
    /** The shield://pair link, to share or copy */
    val uri: String? = null,
    /** The QR code as PNG bytes */
    val qr: ByteArray? = null,
    /** When the code stops working, ISO 8601 */
    val expiresAt: String? = null,
    val error: String? = null,
)
