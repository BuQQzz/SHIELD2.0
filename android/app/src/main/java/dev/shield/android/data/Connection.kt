package dev.shield.android.data

import dev.shield.android.protocol.ErrorCode
import dev.shield.android.protocol.ErrorFrame
import dev.shield.android.protocol.Frame
import dev.shield.android.protocol.Hello
import dev.shield.android.protocol.PROTOCOL_VERSION
import dev.shield.android.protocol.Ping
import dev.shield.android.protocol.Pong
import dev.shield.android.protocol.ProtocolJson
import dev.shield.android.protocol.Welcome
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener

sealed interface ConnState {
    data object Unpaired : ConnState
    data class Connecting(val host: String) : ConnState
    data class Connected(val welcome: Welcome, val host: String) : ConnState
    /** Couldn't reach the PC; tries again by itself */
    data class Offline(val reason: String, val retryInSeconds: Int) : ConnState
    /** The desktop refused this phone: pair again */
    data class Refused(val message: String) : ConnState
}

/**
 * One WebSocket to the desktop gateway. Says hello with the paired token,
 * answers the desktop's pings, and reconnects with backoff, trying the
 * home address and then the Tailscale one.
 */
class Connection(private val scope: CoroutineScope, private val deviceName: String, private val appVersion: String) {
    private val client = OkHttpClient.Builder()
        .connectTimeout(5, TimeUnit.SECONDS)
        .pingInterval(0, TimeUnit.SECONDS) // the desktop pings; protocol-level
        .build()

    private val _state = MutableStateFlow<ConnState>(ConnState.Unpaired)
    val state: StateFlow<ConnState> = _state

    private val _frames = MutableSharedFlow<Frame>(extraBufferCapacity = 256)
    val frames: SharedFlow<Frame> = _frames

    private var socket: WebSocket? = null
    private var pairing: Pairing? = null
    private var retry: Job? = null
    private var attempt = 0
    private var generation = 0

    fun connect(pairing: Pairing) {
        this.pairing = pairing
        attempt = 0
        open()
    }

    /** Try now instead of waiting for the next retry */
    fun reconnect() {
        if (pairing != null && _state.value !is ConnState.Connected) {
            attempt = 0
            open()
        }
    }

    fun disconnect() {
        pairing = null
        retry?.cancel()
        generation++
        socket?.close(1000, "bye")
        socket = null
        _state.value = ConnState.Unpaired
    }

    fun send(frame: Frame): Boolean {
        val s = socket ?: return false
        if (_state.value !is ConnState.Connected) return false
        return s.send(ProtocolJson.encodeToString(Frame.serializer(), frame))
    }

    private fun open() {
        val p = pairing ?: return
        retry?.cancel()
        socket?.cancel()
        val gen = ++generation
        val host = p.hosts[attempt % p.hosts.size]
        _state.value = ConnState.Connecting(host)
        val url = "ws://${if (host.contains(':')) "[$host]" else host}:${p.port}/v0"
        socket = client.newWebSocket(Request.Builder().url(url).build(), Listener(gen, host, p))
    }

    private fun scheduleRetry(gen: Int, reason: String) {
        if (gen != generation || pairing == null) return
        attempt++
        val seconds = minOf(30, 1 shl minOf(attempt - 1, 5)).coerceAtLeast(1)
        // Two addresses: try the other one at once before backing off
        val now = pairing!!.hosts.size > 1 && attempt % 2 == 1
        val wait = if (now) 0 else seconds
        _state.value = ConnState.Offline(reason, wait)
        retry = scope.launch {
            delay(wait * 1000L)
            if (gen == generation) open()
        }
    }

    private inner class Listener(private val gen: Int, private val host: String, private val pairing: Pairing) : WebSocketListener() {
        override fun onOpen(webSocket: WebSocket, response: Response) {
            if (gen != generation) return
            val hello = Hello(PROTOCOL_VERSION, pairing.token, Hello.Device(deviceName, appVersion))
            webSocket.send(ProtocolJson.encodeToString(Frame.serializer(), hello))
        }

        override fun onMessage(webSocket: WebSocket, text: String) {
            if (gen != generation) return
            val frame = runCatching { ProtocolJson.decodeFromString(Frame.serializer(), text) }.getOrNull() ?: return
            when (frame) {
                is Ping -> webSocket.send(ProtocolJson.encodeToString(Frame.serializer(), Pong(frame.requestId)))
                is Welcome -> {
                    attempt = 0
                    _state.value = ConnState.Connected(frame, host)
                }
                is ErrorFrame -> if (frame.code == ErrorCode.Unauthorized || frame.code == ErrorCode.UnsupportedProtocol) {
                    generation++ // stop retrying
                    _state.value = ConnState.Refused(frame.message)
                } else {
                    _frames.tryEmit(frame)
                }
                else -> _frames.tryEmit(frame)
            }
        }

        override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
            if (gen == generation) scheduleRetry(gen, if (reason.isNotBlank()) reason else "Disconnected")
        }

        override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
            if (gen == generation) scheduleRetry(gen, "Can't reach ${pairing.pcName}")
        }
    }
}
