package dev.shield.android.chat

import android.app.Application
import android.net.ConnectivityManager
import android.net.Network
import android.os.Build
import android.provider.Settings
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import dev.shield.android.data.ConnState
import dev.shield.android.data.Connection
import dev.shield.android.data.Pairing
import dev.shield.android.data.PairingRepository
import dev.shield.android.protocol.ApprovalAnswer
import dev.shield.android.protocol.ApprovalDecision
import dev.shield.android.protocol.ChatGet
import dev.shield.android.protocol.ChatSend
import dev.shield.android.protocol.ChatSummary
import dev.shield.android.protocol.Chats
import dev.shield.android.protocol.ChatsList
import dev.shield.android.protocol.ErrorFrame
import dev.shield.android.protocol.ModelInfo
import dev.shield.android.protocol.ModelList
import dev.shield.android.protocol.ModelLoad
import dev.shield.android.protocol.ModelLoadState
import dev.shield.android.protocol.ModelStatus
import dev.shield.android.protocol.Models
import dev.shield.android.protocol.TurnEnded
import dev.shield.android.protocol.TurnStop
import java.util.UUID
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

class ShieldViewModel(app: Application) : AndroidViewModel(app) {
    private val pairings = PairingRepository(app)
    private val connection = Connection(viewModelScope, deviceName(app), appVersion(app))

    val conn: StateFlow<ConnState> = connection.state

    private val _chat = MutableStateFlow(ChatState())
    val chat: StateFlow<ChatState> = _chat.asStateFlow()

    private val _chats = MutableStateFlow<List<ChatSummary>>(emptyList())
    val chats: StateFlow<List<ChatSummary>> = _chats.asStateFlow()

    /** The PC's model and what it could switch to, kept current by model.status */
    private val _model = MutableStateFlow(ModelPanel())
    val model: StateFlow<ModelPanel> = _model.asStateFlow()

    val pairing: StateFlow<Pairing?> = pairings.pairing.stateIn(viewModelScope, SharingStarted.Eagerly, null)

    private var chatsRequest: String? = null

    /** The phone got a network back (Wi-Fi rejoined, mobile data on): retry now, not at the next timer */
    private val connectivity = app.getSystemService(ConnectivityManager::class.java)
    private val onNetwork = object : ConnectivityManager.NetworkCallback() {
        override fun onAvailable(network: Network) {
            viewModelScope.launch { connection.reconnect() }
        }
    }
    private var modelsRequest: String? = null
    private var loadRequest: String? = null

    init {
        connectivity.registerDefaultNetworkCallback(onNetwork)
        viewModelScope.launch {
            pairings.pairing.first()?.let { connection.connect(it) }
        }
        viewModelScope.launch {
            connection.frames.collect { frame ->
                when (frame) {
                    is Chats -> if (frame.requestId == chatsRequest) _chats.value = frame.items
                    is ModelStatus -> onModelStatus(frame)
                    is Models -> if (frame.requestId == modelsRequest) _model.update { it.copy(choices = frame.items) }
                    is ErrorFrame -> when (frame.requestId) {
                        null -> _chat.update { it.apply(frame) }
                        modelsRequest -> _model.update { it.copy(choices = emptyList(), error = frame.message) }
                        loadRequest -> loadFailed(frame.message)
                        else -> _chat.update { it.apply(frame) }
                    }
                    else -> {
                        val wasStale = _chat.value.stale
                        _chat.update { it.apply(frame) }
                        // A turn that lost frames ended: the saved chat has its whole text
                        if (frame is TurnEnded && wasStale && !_chat.value.busy) {
                            _chat.update { it.copy(stale = false) }
                            _chat.value.chatId?.let { refreshChat(it) }
                        }
                    }
                }
            }
        }
        viewModelScope.launch {
            connection.state.collect { s ->
                if (s is ConnState.Connected) {
                    val m = s.welcome.model
                    _model.update { it.copy(state = m.state, current = m.model, error = m.error) }
                    refreshChats()
                    // Catch up on a chat that was open when the connection dropped,
                    // including a reply that finished while the phone was away
                    _chat.update { it.reconnected(s.welcome.activeTurn?.turnId) }
                    _chat.value.chatId?.let { if (!_chat.value.busy) refreshChat(it) }
                }
            }
        }
    }

    /** From a scanned QR code or a pasted link; false if it isn't a SHIELD pairing link */
    fun pair(link: String): Boolean {
        val p = Pairing.parse(link) ?: return false
        viewModelScope.launch {
            pairings.save(p)
            connection.connect(p)
        }
        return true
    }

    fun unpair() {
        connection.disconnect()
        viewModelScope.launch { pairings.clear() }
        _chat.value = ChatState()
        _chats.value = emptyList()
    }

    fun reconnect() = connection.reconnect()

    override fun onCleared() {
        connectivity.unregisterNetworkCallback(onNetwork)
    }

    fun send(text: String) {
        val t = text.trim()
        if (t.isEmpty() || _chat.value.busy) return
        val requestId = id()
        val clientId = id()
        _chat.update { it.sent(requestId, clientId, t) }
        if (!connection.send(ChatSend(requestId, _chat.value.chatId, t, clientId))) {
            _chat.update {
                it.apply(dev.shield.android.protocol.ErrorFrame(requestId, dev.shield.android.protocol.ErrorCode.Internal, "Not connected to your PC."))
            }
        }
    }

    fun stop() {
        _chat.value.turnId?.let { connection.send(TurnStop(it)) }
    }

    fun answer(allow: Boolean) {
        val a = _chat.value.approval ?: return
        connection.send(ApprovalAnswer(a.approvalId, if (allow) ApprovalDecision.AllowOnce else ApprovalDecision.Deny))
    }

    fun newChat() {
        if (_chat.value.busy) return
        _chat.value = ChatState()
    }

    fun openChat(chatId: String) {
        if (_chat.value.busy && _chat.value.chatId != chatId) return
        _chat.value = ChatState(chatId = chatId).loadingChat()
        connection.send(ChatGet(id(), chatId))
    }

    /** Rereads the open chat, keeping what's on screen until the answer comes */
    private fun refreshChat(chatId: String) {
        connection.send(ChatGet(id(), chatId))
    }

    fun refreshChats() {
        val r = id()
        chatsRequest = r
        connection.send(ChatsList(r, limit = 50))
    }

    fun dismissNotice() = _chat.update { it.copy(notice = null) }

    /** Asks the PC which models it has; the answer fills [ModelPanel.choices] */
    fun listModels() {
        val r = id()
        modelsRequest = r
        if (!connection.send(ModelList(r))) _model.update { it.copy(choices = emptyList()) }
    }

    /** Loads a model on the PC. Only after the user confirmed: the GPU is shared. */
    fun loadModel(choice: ModelInfo) {
        if (_chat.value.busy || _model.value.state == ModelLoadState.Loading) return
        val r = id()
        loadRequest = r
        _model.update { it.copy(state = ModelLoadState.Loading, current = choice, error = null) }
        if (!connection.send(ModelLoad(r, choice.id))) loadFailed("Not connected to your PC.")
    }

    private fun onModelStatus(f: ModelStatus) {
        if (f.state == ModelLoadState.Failed) return loadFailed(f.error ?: "The model didn't load.")
        _model.update {
            it.copy(
                state = f.state,
                // A load that starts on the desktop may not name its model yet
                current = f.model ?: if (f.state == ModelLoadState.Loading) it.current else null,
                // An unload after a failed load keeps the reason in sight
                error = if (f.state == ModelLoadState.None) it.error else null,
            )
        }
    }

    private fun loadFailed(message: String) {
        loadRequest = null
        _model.update { it.copy(state = ModelLoadState.None, current = null, error = message) }
        _chat.update { it.copy(notice = message) }
    }

    private fun id() = UUID.randomUUID().toString()

    private companion object {
        fun deviceName(app: Application): String =
            Settings.Global.getString(app.contentResolver, Settings.Global.DEVICE_NAME)?.takeIf { it.isNotBlank() }
                ?: "${Build.MANUFACTURER} ${Build.MODEL}"

        fun appVersion(app: Application): String =
            runCatching { app.packageManager.getPackageInfo(app.packageName, 0).versionName }.getOrNull() ?: "0"
    }
}

/** The PC's model as the top bar and the model card show it */
data class ModelPanel(
    val state: ModelLoadState = ModelLoadState.None,
    /** Loaded, or being loaded */
    val current: ModelInfo? = null,
    /** What the PC offers; null until asked */
    val choices: List<ModelInfo>? = null,
    /** Why the last load failed */
    val error: String? = null,
)
