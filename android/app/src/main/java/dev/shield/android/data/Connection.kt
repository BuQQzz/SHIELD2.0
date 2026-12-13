package dev.shield.android.data

import dev.shield.android.protocol.Auth
import dev.shield.android.protocol.AuthProof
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
    /**
     * Couldn't reach the PC; tries again by itself. [unreachable]: nothing
     * answered at all (asleep, off, another network, phone access off), as
     * opposed to the PC answering and closing.
     */
    data class Offline(val reason: String, val retryInSeconds: Int, val unreachable: Boolean = false) : ConnState
    /**
     * The desktop refused this phone: pair again. [unpaired]: it no longer
     * knows this phone, as opposed to speaking another protocol version.
     */
    data class Refused(val message: String, val unpaired: Boolean = false) : ConnState
}

/**
 * One WebSocket to the desktop gateway. Says hello with the paired token,
 * answers the desktop's pings, and reconnects with backoff.
 *
 * Two addresses: the PC's home address (on Wi-Fi only; a private address
 * can't be reached over mobile data) and its Tailscale one. Connected over
 * Tailscale when Wi-Fi comes up, it tries home in the background and moves
 * over only once the PC has answered there, so a reply in progress isn't
 * cut. Connected at home when Wi-Fi goes, it moves to Tailscale at once
 * instead of waiting for the dead socket to time out.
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

    /** Called when the PC's addresses changed, to save them */
    var onPairingChanged: ((Pairing) -> Unit)? = null

    private var socket: WebSocket? = null
    private var pairing: Pairing? = null
    private var retry: Job? = null
    private var attempt = 0
    private var generation = 0

    /** Whether the phone is on Wi-Fi (a real one, not the VPN), from [onWifi] */
    private var wifi = true
    /** A try of the home address while connected over Tailscale */
    private var probe: WebSocket? = null
    private var probeGen = 0
    /** When the PC last said anything; it pings every 20 s */
    @Volatile private var heardAt = 0L
    private val watchdog = scope.launch {
        while (true) {
            delay(10_000)
            val quiet = System.currentTimeMillis() - heardAt
            if (_state.value is ConnState.Connected && quiet > SILENCE_MS) {
                // Retry from here: cancelling a socket whose reader has
                // already stopped reports nothing
                val gen = ++generation
                socket?.cancel()
                scheduleRetry(gen, "Lost touch with the PC", unreachable = true)
            }
        }
    }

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

    /**
     * The phone joined or left Wi-Fi. Joining while connected over
     * Tailscale tries the home address; leaving while connected at home
     * reconnects over Tailscale right away.
     */
    fun onWifi(up: Boolean) {
        val was = wifi
        wifi = up
        val p = pairing ?: return
        val now = _state.value
        when {
            up && !was && now is ConnState.Connected && now.host != p.host -> tryHome(p)
            !up && now is ConnState.Connected && now.host == p.host && p.altHost != null -> {
                attempt = 0
                open()
            }
            now !is ConnState.Connected && now !is ConnState.Refused -> reconnect()
        }
    }

    fun disconnect() {
        pairing = null
        dropProbe()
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

    /** The addresses worth trying now: home only on Wi-Fi, when there's another */
    private fun hosts(p: Pairing): List<String> =
        if (!wifi && p.altHost != null) listOf(p.altHost) else p.hosts

    private fun open() {
        val p = pairing ?: return
        retry?.cancel()
        socket?.cancel()
        dropProbe()
        val gen = ++generation
        val hosts = hosts(p)
        val host = hosts[attempt % hosts.size]
        _state.value = ConnState.Connecting(host)
        socket = client.newWebSocket(Request.Builder().url(url(host, p)).build(), Listener(gen, host, p))
    }

    private fun scheduleRetry(gen: Int, reason: String, unreachable: Boolean = false) {
        if (gen != generation || pairing == null) return
        attempt++
        val seconds = minOf(30, 1 shl minOf(attempt - 1, 5)).coerceAtLeast(1)
        // Two addresses: try the other one at once before backing off
        val now = hosts(pairing!!).size > 1 && attempt % 2 == 1
        val wait = if (now) 0 else seconds
        _state.value = ConnState.Offline(reason, wait, unreachable)
        retry = scope.launch {
            delay(wait * 1000L)
            if (gen == generation) open()
        }
    }

    private fun url(host: String, p: Pairing) = "ws://${if (host.contains(':')) "[$host]" else host}:${p.port}/v0"

    private fun auth(p: Pairing, nonce: String) =
        ProtocolJson.encodeToString(Frame.serializer(), Auth(KeyProof.keyId(p.token), nonce))

    /**
     * The PC's addresses changed (a new address from the router, Tailscale
     * set up later): keep using the ones it gives now. Only from a welcome,
     * which comes after the PC proved itself.
     */
    private fun follow(welcome: Welcome, p: Pairing) {
        val a = welcome.pc.addresses ?: return
        val moved = p.following(a.lan.orEmpty(), a.tailscale.orEmpty())
        if (moved == p) return
        if (pairing === p) pairing = moved
        onPairingChanged?.invoke(moved)
    }

    private fun hello(p: Pairing) =
        ProtocolJson.encodeToString(Frame.serializer(), Hello(PROTOCOL_VERSION, p.token, Hello.Device(deviceName, appVersion)))

    /** Opens a second socket to the home address; it replaces the current one only once welcomed */
    private fun tryHome(p: Pairing) {
        dropProbe()
        val gen = ++probeGen
        probe = client.newWebSocket(Request.Builder().url(url(p.host, p)).build(), Probe(gen, generation, p))
        // A home address that doesn't answer soon isn't worth waiting on
        scope.launch {
            delay(PROBE_MS)
            if (gen == probeGen) dropProbe()
        }
    }

    private fun dropProbe() {
        probeGen++
        probe?.cancel()
        probe = null
    }

    /**
     * A try of the home address. Once the PC welcomes it, it becomes the
     * connection: from then on its frames go to a normal [Listener].
     */
    private inner class Probe(private val gen: Int, private val main: Int, private val p: Pairing) : WebSocketListener() {
        @Volatile private var adopted: Listener? = null
        private val nonce = KeyProof.nonce()
        @Volatile private var verified = false

        override fun onOpen(webSocket: WebSocket, response: Response) {
            if (gen == probeGen) webSocket.send(auth(p, nonce))
        }

        override fun onMessage(webSocket: WebSocket, text: String) {
            adopted?.let { return it.onMessage(webSocket, text) }
            if (gen != probeGen) return
            val frame = runCatching { ProtocolJson.decodeFromString(Frame.serializer(), text) }.getOrNull()
            if (!verified && frame is AuthProof && KeyProof.verify(p.token, nonce, frame.proof)) {
                verified = true
                webSocket.send(hello(p))
                return
            }
            // Anything else: not our PC here, or it isn't ready. Stay on Tailscale.
            if (!verified || frame !is Welcome) {
                webSocket.cancel()
                return
            }
            // Only if nothing else moved the connection meanwhile
            if (main != generation || pairing !== p) {
                webSocket.cancel()
                return
            }
            probe = null
            probeGen++
            val old = socket
            val promoted = ++generation
            adopted = Listener(promoted, p.host, p, verified = true)
            socket = webSocket
            heardAt = System.currentTimeMillis()
            attempt = 0
            follow(frame, p)
            _state.value = ConnState.Connected(frame, p.host)
            old?.close(1000, "moved to the home network")
        }

        override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
            adopted?.let { return it.onClosing(webSocket, code, reason) }
            webSocket.close(1000, null)
        }

        override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
            adopted?.onClosed(webSocket, code, reason)
        }

        override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
            adopted?.let { return it.onFailure(webSocket, t, response) }
            if (gen == probeGen) probe = null
        }
    }

    /**
     * One connection attempt. It first asks the PC to prove it holds this
     * phone's key, and sends the token only once it has; until then it
     * believes nothing the other side says.
     */
    private inner class Listener(
        private val gen: Int,
        private val host: String,
        private val pairing: Pairing,
        @Volatile private var verified: Boolean = false,
    ) : WebSocketListener() {
        private val nonce = KeyProof.nonce()
        /** Closing and then closed, or failing, is still one ending */
        @Volatile private var ended = false

        private fun end(reason: String, unreachable: Boolean = false) {
            if (ended) return
            ended = true
            if (gen == generation) scheduleRetry(gen, reason, unreachable)
        }

        override fun onOpen(webSocket: WebSocket, response: Response) {
            if (gen != generation) return
            webSocket.send(auth(pairing, nonce))
        }

        override fun onMessage(webSocket: WebSocket, text: String) {
            if (gen != generation) return
            heardAt = System.currentTimeMillis()
            val frame = runCatching { ProtocolJson.decodeFromString(Frame.serializer(), text) }.getOrNull() ?: return
            if (!verified) {
                when {
                    frame is AuthProof && KeyProof.verify(pairing.token, nonce, frame.proof) -> {
                        verified = true
                        webSocket.send(hello(pairing))
                    }
                    frame is ErrorFrame && frame.code == ErrorCode.BadRequest -> {
                        // A desktop from before auth existed
                        webSocket.cancel()
                        scheduleRetry(gen, "Update SHIELD on ${pairing.pcName} to connect")
                    }
                    frame is ErrorFrame -> refused(webSocket, frame)
                    else -> {
                        // A wrong proof, or anything else first: not this phone's PC
                        webSocket.cancel()
                        scheduleRetry(gen, "Something else answered at $host")
                    }
                }
                return
            }
            when (frame) {
                is Ping -> webSocket.send(ProtocolJson.encodeToString(Frame.serializer(), Pong(frame.requestId)))
                is Welcome -> {
                    attempt = 0
                    follow(frame, pairing)
                    _state.value = ConnState.Connected(frame, host)
                }
                is ErrorFrame -> if (frame.code == ErrorCode.Unauthorized || frame.code == ErrorCode.UnsupportedProtocol) {
                    refused(webSocket, frame)
                } else {
                    _frames.tryEmit(frame)
                }
                else -> _frames.tryEmit(frame)
            }
        }

        private fun refused(webSocket: WebSocket, frame: ErrorFrame) {
            if (frame.code != ErrorCode.Unauthorized && frame.code != ErrorCode.UnsupportedProtocol) {
                webSocket.cancel()
                scheduleRetry(gen, frame.message)
                return
            }
            if (host == pairing.host && pairing.altHost != null && _state.value !is ConnState.Connected) {
                // Refused at the home address: on another network that address
                // can be some other machine. Only Tailscale's answer is final.
                webSocket.cancel()
                scheduleRetry(gen, "Not answering at home; trying Tailscale")
            } else {
                generation++ // stop retrying
                _state.value = ConnState.Refused(frame.message, unpaired = frame.code == ErrorCode.Unauthorized)
            }
        }

        // The PC closing on purpose (quitting, or phone access turned off):
        // answer it, or the socket waits half-closed and reports nothing
        override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
            webSocket.close(1000, null)
            end(closedReason(code, reason))
        }

        override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
            end(closedReason(code, reason))
        }

        override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
            // Which address failed, and how (the system's words name the phone's own address too)
            end("Can't reach $host" + (t.message?.let { ": $it" } ?: ""), unreachable = true)
        }
    }

    private fun closedReason(code: Int, reason: String) = when {
        code == 1001 -> "SHIELD on the PC was closed, or its phone access was turned off."
        reason.isNotBlank() -> reason
        else -> "The PC closed the connection."
    }

    private companion object {
        /** Three missed pings: the socket is dead even if it hasn't said so */
        const val SILENCE_MS = 50_000L
        const val PROBE_MS = 6_000L
    }
}
