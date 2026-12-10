package dev.shield.android.chat

import android.app.Application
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
import dev.shield.android.protocol.ModelStatus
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

    /** The model the desktop has loaded, kept current by model.status */
    private val _modelName = MutableStateFlow<String?>(null)
    val modelName: StateFlow<String?> = _modelName.asStateFlow()

    val pairing: StateFlow<Pairing?> = pairings.pairing.stateIn(viewModelScope, SharingStarted.Eagerly, null)

    private var chatsRequest: String? = null

    init {
        viewModelScope.launch {
            pairings.pairing.first()?.let { connection.connect(it) }
        }
        viewModelScope.launch {
            connection.frames.collect { frame ->
                when (frame) {
                    is Chats -> if (frame.requestId == chatsRequest) _chats.value = frame.items
                    is ModelStatus -> _modelName.value = frame.model?.name
                    else -> _chat.update { it.apply(frame) }
                }
            }
        }
        viewModelScope.launch {
            connection.state.collect { s ->
                if (s is ConnState.Connected) {
                    _modelName.value = s.welcome.model.model?.name
                    refreshChats()
                    // Catch up on a chat that was open when the connection dropped
                    _chat.value.chatId?.let { if (!_chat.value.busy) openChat(it) }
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

    fun refreshChats() {
        val r = id()
        chatsRequest = r
        connection.send(ChatsList(r, limit = 50))
    }

    fun dismissNotice() = _chat.update { it.copy(notice = null) }

    private fun id() = UUID.randomUUID().toString()

    private companion object {
        fun deviceName(app: Application): String =
            Settings.Global.getString(app.contentResolver, Settings.Global.DEVICE_NAME)?.takeIf { it.isNotBlank() }
                ?: "${Build.MANUFACTURER} ${Build.MODEL}"

        fun appVersion(app: Application): String =
            runCatching { app.packageManager.getPackageInfo(app.packageName, 0).versionName }.getOrNull() ?: "0"
    }
}
