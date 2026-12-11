package dev.shield.android.data

import android.content.Context
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.intPreferencesKey
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import java.net.URI
import java.net.URLDecoder
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.map

/** The PC this phone is paired with, from the QR code on the desktop (Settings, Phone). */
data class Pairing(
    val host: String,
    val port: Int,
    val token: String,
    val pcName: String,
    /** A second address, usually Tailscale, for when the first can't be reached */
    val altHost: String? = null,
) {
    val hosts: List<String> get() = listOfNotNull(host, altHost).distinct()

    /**
     * Uses the addresses the PC gives now: a home address first, Tailscale
     * as the fallback. A phone paired with only the Tailscale address gets
     * the home one this way, so it can connect on Wi-Fi with Tailscale off.
     */
    fun following(lan: List<String>, tailscale: List<String>): Pairing {
        val home = if (host in lan) host else altHost?.takeIf { it in lan } ?: lan.firstOrNull()
        val far = listOf(altHost, host).firstOrNull { it != null && it in tailscale } ?: tailscale.firstOrNull()
        val newHost = home ?: far ?: host
        val newAlt = (if (home != null) far else null)?.takeIf { it != newHost }
            ?: altHost?.takeIf { it != newHost && home == null && far == null }
        return copy(host = newHost, altHost = newAlt)
    }

    companion object {
        /** Reads `shield://pair?host=…&port=…&token=…&name=…&alt=…`; null if it isn't one. */
        fun parse(text: String): Pairing? {
            val uri = runCatching { URI(text.trim()) }.getOrNull() ?: return null
            if (uri.scheme != "shield" || uri.host != "pair") return null
            val q = (uri.rawQuery ?: return null).split("&").mapNotNull { part ->
                val i = part.indexOf('=')
                if (i <= 0) null else part.substring(0, i) to URLDecoder.decode(part.substring(i + 1), "UTF-8")
            }.toMap()
            val host = q["host"]?.takeIf { it.isNotBlank() } ?: return null
            val port = q["port"]?.toIntOrNull()?.takeIf { it in 1..65535 } ?: return null
            val token = q["token"]?.takeIf { it.length >= 16 } ?: return null
            return Pairing(host, port, token, q["name"]?.takeIf { it.isNotBlank() } ?: host, q["alt"]?.takeIf { it.isNotBlank() })
        }
    }
}

private val Context.pairingStore by preferencesDataStore("pairing")

class PairingRepository(private val context: Context) {
    private object Keys {
        val host = stringPreferencesKey("host")
        val alt = stringPreferencesKey("alt")
        val port = intPreferencesKey("port")
        val token = stringPreferencesKey("token")
        val name = stringPreferencesKey("name")
    }

    val pairing: Flow<Pairing?> = context.pairingStore.data.map { p ->
        val host = p[Keys.host] ?: return@map null
        val token = p[Keys.token] ?: return@map null
        Pairing(host, p[Keys.port] ?: 8765, token, p[Keys.name] ?: host, p[Keys.alt])
    }

    suspend fun save(pairing: Pairing) {
        context.pairingStore.edit {
            it[Keys.host] = pairing.host
            it[Keys.port] = pairing.port
            it[Keys.token] = pairing.token
            it[Keys.name] = pairing.pcName
            if (pairing.altHost != null) it[Keys.alt] = pairing.altHost else it.remove(Keys.alt)
        }
    }

    suspend fun clear() {
        context.pairingStore.edit { it.clear() }
    }
}
