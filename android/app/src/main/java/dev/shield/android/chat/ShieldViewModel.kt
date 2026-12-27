package dev.shield.android.chat

import android.app.Application
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.os.Build
import android.provider.Settings
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import dev.shield.android.data.ChatCache
import dev.shield.android.data.ConnState
import dev.shield.android.data.Connection
import dev.shield.android.data.Pairing
import dev.shield.android.data.PairingRepository
import dev.shield.android.local.PhoneModel
import dev.shield.android.protocol.Frame
import dev.shield.android.protocol.ApprovalAnswer
import dev.shield.android.protocol.ApprovalDecision
import dev.shield.android.protocol.Chat
import dev.shield.android.protocol.ChatGet
import dev.shield.android.protocol.ChatKind
import dev.shield.android.protocol.ErrorCode
import dev.shield.android.protocol.FolderItem
import dev.shield.android.protocol.Folders
import dev.shield.android.protocol.FoldersBrowse
import dev.shield.android.protocol.ProjectSummary
import dev.shield.android.protocol.Projects
import dev.shield.android.protocol.ProjectsList
import dev.shield.android.protocol.ChatOrigin
import dev.shield.android.protocol.ChatMode
import dev.shield.android.protocol.ChatModeSet
import dev.shield.android.protocol.PairCode
import dev.shield.android.protocol.PairInvite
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
import dev.shield.android.protocol.PermissionMode
import dev.shield.android.protocol.SettingsSet
import dev.shield.android.protocol.SettingsValues
import dev.shield.android.protocol.TurnEnded
import dev.shield.android.protocol.Settings as SettingsFrame
import dev.shield.android.protocol.TurnStop
import java.io.File
import java.time.Instant
import java.util.UUID
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull

class ShieldViewModel(app: Application) : AndroidViewModel(app) {
    private val pairings = PairingRepository(app)
    private val connection = Connection(viewModelScope, deviceName(app), appVersion(app))

    /** Chats saved on the phone; read and written one at a time, off the main thread */
    private val cache = ChatCache(File(app.filesDir, "chat-cache"))
    private val disk = Dispatchers.IO.limitedParallelism(1)

    /** Chats on the phone's own model, for people without a PC */
    private val phone = PhoneChats(app, viewModelScope)
    val phonePanel: StateFlow<PhonePanel> = phone.panel

    val conn: StateFlow<ConnState> = connection.state

    private val _chat = MutableStateFlow(ChatState())
    val chat: StateFlow<ChatState> = _chat.asStateFlow()

    /** Notifications for a reply written while SHIELD is in the background */
    private val notifier = TurnNotifier(app, viewModelScope, chat)

    private val _chats = MutableStateFlow<List<ChatSummary>>(emptyList())

    /** The drawer's chats: the phone's own while chats run on the phone, else the PC's */
    val chats: StateFlow<List<ChatSummary>> = combine(_chats, phone.chats, phone.panel) { pc, mine, p ->
        if (p.active != null || p.phoneOnly) mine else pc
    }.stateIn(viewModelScope, SharingStarted.Eagerly, emptyList())

    /** Code sessions on the PC, newest first */
    private val _sessions = MutableStateFlow<List<ChatSummary>>(emptyList())
    val sessions: StateFlow<List<ChatSummary>> = _sessions.asStateFlow()

    /** The PC can list and start code sessions (welcome.pc.code); the toggle shows only then */
    private val _codeSupported = MutableStateFlow(false)
    val codeSupported: StateFlow<Boolean> = _codeSupported.asStateFlow()

    /** The drawer shows Code, not Chat; kept per PC */
    private val _codeView = MutableStateFlow(false)
    val codeView: StateFlow<Boolean> = _codeView.asStateFlow()

    /** Projects to start a session in; null until asked */
    private val _projects = MutableStateFlow(ProjectsPanel())
    val projects: StateFlow<ProjectsPanel> = _projects.asStateFlow()
    private var projectsRequest: String? = null

    /** The PC's folders, while the browser is open */
    private val _folders = MutableStateFlow<FolderPanel?>(null)
    val folders: StateFlow<FolderPanel?> = _folders.asStateFlow()
    private var foldersRequest: String? = null
    private var sessionsRequest: String? = null

    /** The PC's model and what it could switch to, kept current by model.status */
    private val _model = MutableStateFlow(ModelPanel())
    val model: StateFlow<ModelPanel> = _model.asStateFlow()

    val pairing: StateFlow<Pairing?> = pairings.pairing.stateIn(viewModelScope, SharingStarted.Eagerly, null)

    private var chatsRequest: String? = null

    /** Settings shared with the desktop: from welcome, then kept current by settings frames */
    private val _settings = MutableStateFlow(SettingsPanel())
    val settings: StateFlow<SettingsPanel> = _settings.asStateFlow()
    private var settingsRequest: String? = null

    /** The phone got a network back (Wi-Fi rejoined, mobile data on): retry now, not at the next timer */
    private val connectivity = app.getSystemService(ConnectivityManager::class.java)
    private val onNetwork = object : ConnectivityManager.NetworkCallback() {
        override fun onAvailable(network: Network) {
            viewModelScope.launch { connection.reconnect() }
        }
    }

    /**
     * Wi-Fi networks the phone is on. Tracked apart from the default network,
     * which stays the VPN while Tailscale is on, so joining home Wi-Fi with
     * Tailscale running is still seen.
     */
    private val wifiNetworks = mutableSetOf<Network>()
    private val onWifi = object : ConnectivityManager.NetworkCallback() {
        override fun onAvailable(network: Network) {
            viewModelScope.launch {
                wifiNetworks += network
                connection.onWifi(true)
            }
        }

        override fun onLost(network: Network) {
            viewModelScope.launch {
                wifiNetworks -= network
                if (wifiNetworks.isEmpty()) connection.onWifi(false)
            }
        }
    }
    private var modelsRequest: String? = null
    /** A chat mode change waiting for the PC: its request, chat and the mode to put back */
    private var modeChange: Triple<String, String, PermissionMode?>? = null
    private var loadRequest: String? = null

    /** A code for pairing another device, while its sheet is open */
    private val _invite = MutableStateFlow(InvitePanel())
    val invite: StateFlow<InvitePanel> = _invite.asStateFlow()
    private var inviteRequest: String? = null

    init {
        connection.onPairingChanged = { moved -> viewModelScope.launch { pairings.save(moved) } }
        connectivity.registerDefaultNetworkCallback(onNetwork)
        // Off Wi-Fi until told otherwise: the callback reports the Wi-Fi the phone is on at once
        connection.onWifi(false)
        connectivity.registerNetworkCallback(
            NetworkRequest.Builder().addTransportType(NetworkCapabilities.TRANSPORT_WIFI).build(),
            onWifi,
        )
        viewModelScope.launch {
            pairings.pairing.first()?.let { p ->
                // Saved chats first, so the drawer has them before the PC answers
                loadSaved(p.token)
                connection.connect(p)
            }
        }
        viewModelScope.launch {
            connection.frames.collect { frame ->
                when (frame) {
                    is Chats -> when (frame.requestId) {
                        chatsRequest -> {
                            _chats.value = frame.items
                            viewModelScope.launch(disk) { cache.saveChats(frame.items) }
                        }
                        sessionsRequest -> {
                            _sessions.value = frame.items
                            viewModelScope.launch(disk) { cache.saveSessions(frame.items) }
                        }
                    }
                    is Projects -> if (frame.requestId == projectsRequest) {
                        projectsRequest = null
                        _projects.value = ProjectsPanel(items = frame.items)
                    }
                    is Folders -> if (frame.requestId == foldersRequest) {
                        foldersRequest = null
                        _folders.update { it?.showing(frame) }
                    }
                    is ModelStatus -> onModelStatus(frame)
                    is Models -> if (frame.requestId == modelsRequest) _model.update { it.copy(choices = frame.items) }
                    is SettingsFrame -> onSettings(frame)
                    is ChatMode -> onChatMode(frame)
                    is PairCode -> if (frame.requestId == inviteRequest) {
                        inviteRequest = null
                        val png = frame.qr.substringAfter("base64,", "")
                        val bytes = runCatching { android.util.Base64.decode(png, android.util.Base64.DEFAULT) }.getOrNull()
                        _invite.update { it.copy(loading = false, uri = frame.uri, qr = bytes, expiresAt = frame.expiresAt, error = null) }
                    }
                    is ErrorFrame -> when (frame.requestId) {
                        // First: a pending request's id is null when there is none, and would match
                        null -> _chat.update { it.apply(frame) }
                        inviteRequest -> {
                            inviteRequest = null
                            // A desktop from before this feature doesn't know the frame
                            val message = if (frame.code == dev.shield.android.protocol.ErrorCode.BadRequest) {
                                "Update SHIELD on the PC to pair from here, or pair from the desktop: Settings, Phone."
                            } else frame.message
                            _invite.update { it.copy(loading = false, error = message) }
                        }
                        modeChange?.first -> modeFailed(
                            // A desktop from before per-chat modes doesn't know the frame
                            if (frame.code == dev.shield.android.protocol.ErrorCode.BadRequest) "Update SHIELD on the PC to change a chat's approvals." else frame.message,
                        )
                        settingsRequest -> {
                            settingsRequest = null
                            _settings.update { it.failed(frame.message) }
                            _chat.update { it.copy(notice = frame.message) }
                        }
                        projectsRequest -> {
                            projectsRequest = null
                            _projects.value = ProjectsPanel(items = emptyList(), error = codeError(frame))
                        }
                        foldersRequest -> {
                            foldersRequest = null
                            _folders.update { it?.copy(loading = false, error = codeError(frame)) }
                        }
                        sessionsRequest -> sessionsRequest = null
                        modelsRequest -> _model.update { it.copy(choices = emptyList(), error = frame.message) }
                        loadRequest -> loadFailed(frame.message)
                        else -> _chat.update { it.apply(frame) }
                    }
                    else -> {
                        val wasStale = _chat.value.stale
                        val runningTurn = _chat.value.turnId
                        val opening = _chat.value.loading
                        _chat.update { it.apply(frame) }
                        if (frame is Chat) {
                            viewModelScope.launch(disk) { cache.saveChat(frame.chat, frame.messages) }
                            // A chat being opened (from a notification, say) shows in its own view;
                            // a reread after a reconnect leaves the view as picked
                            if (opening && frame.chat.id == _chat.value.chatId && _codeSupported.value) {
                                setCodeView(frame.chat.isCode)
                            }
                        }
                        // The open chat's reply finished: save it as it stands
                        if (frame is TurnEnded && frame.turnId == runningTurn) saveOpenChat()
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
                    settingsRequest = null
                    _settings.value = SettingsPanel(values = s.welcome.settings)
                    _model.update { it.copy(state = m.state, current = m.model, error = m.error) }
                    _codeSupported.value = s.welcome.pc.code == true
                    // A PC without Code (an older SHIELD) has only chats
                    if (!_codeSupported.value && _codeView.value && !_chat.value.isCode) _codeView.value = false
                    refreshChats()
                    // Catch up on a chat that was open when the connection dropped,
                    // including a reply that finished while the phone was away
                    // (A phone chat's reply isn't the PC's to close)
                    if (!PhoneChats.owns(_chat.value.chatId)) _chat.update { it.reconnected(s.welcome.activeTurn?.turnId) }
                    _chat.value.chatId?.let { if (!_chat.value.busy) refreshChat(it) }
                }
            }
        }
    }

    /** From a scanned QR code or a pasted link; false if it isn't a SHIELD pairing link */
    fun pair(link: String): Boolean {
        val p = Pairing.parse(link) ?: return false
        phone.setPhoneOnly(false)
        viewModelScope.launch {
            pairings.save(p)
            // Another PC (or a fresh pairing) starts with no saved chats
            _chats.value = emptyList()
            _sessions.value = emptyList()
            loadSaved(p.token)
            connection.connect(p)
        }
        return true
    }

    fun unpair() {
        connection.disconnect()
        viewModelScope.launch { pairings.clear() }
        viewModelScope.launch(disk) { cache.forget() }
        _chat.value = ChatState()
        _chats.value = emptyList()
        _sessions.value = emptyList()
        _codeSupported.value = false
        _codeView.value = false
    }

    /** What the phone saved for the PC paired with [token], before the PC answers */
    private suspend fun loadSaved(token: String) {
        val (chats, sessions, code) = withContext(disk) {
            cache.open(token)
            Triple(cache.chats(), cache.sessions(), cache.codeView())
        }
        if (_chats.value.isEmpty()) _chats.value = chats
        if (_sessions.value.isEmpty()) _sessions.value = sessions
        _codeView.value = code
    }

    fun reconnect() {
        connection.reconnect()
        // A model download may have finished while SHIELD was away
        phone.refresh()
    }

    /** Buttons on the notifications, sent through this connection */
    private val actions = object : NotificationActions.Handler {
        override suspend fun reply(chatId: String, text: String): Boolean {
            if (_chat.value.chatId != chatId) return false
            notifier.hold(true)
            try {
                // Not busy as well: a reply that finished offline lands on reconnect
                if (!connected { !_chat.value.busy }) return false
                if (_chat.value.chatId != chatId) return false
                send(text)
                if (!_chat.value.busy) return false // the send didn't go
                notifier.repliedFromNotification(_chat.value)
                return true
            } finally {
                notifier.hold(false)
            }
        }

        override suspend fun approve(approvalId: String, allow: Boolean): Boolean {
            notifier.hold(true)
            try {
                if (!connected { true }) return false
                if (_chat.value.approval?.approvalId != approvalId) return false
                return connection.send(ApprovalAnswer(approvalId, if (allow) ApprovalDecision.AllowOnce else ApprovalDecision.Deny))
            } finally {
                notifier.hold(false)
            }
        }

        /** Connected to the PC (reconnecting now if not) with [ready] true, within 20 s */
        private suspend fun connected(ready: () -> Boolean): Boolean {
            connection.reconnect()
            return withTimeoutOrNull(20_000) {
                combine(conn, _chat) { c, _ -> c is ConnState.Connected && ready() }.first { it }
            } != null
        }
    }.also { NotificationActions.handler = it }

    /** The app came on screen or left it: decides whether a finished reply gets a notification */
    fun setForeground(on: Boolean) {
        notifier.setForeground(on)
        phone.foreground(on)
    }

    /** "Not now" on a chat's nearly-full card: hidden for that chat at that stage */
    private val _contextNotesSeen = MutableStateFlow<Set<String>>(emptySet())
    val contextNotesSeen: StateFlow<Set<String>> = _contextNotesSeen.asStateFlow()

    fun dismissContextNote(key: String) = _contextNotesSeen.update { it + key }

    /** From a notification: the chat it was about, unless it's already open */
    fun openFromNotification(chatId: String?) {
        if (chatId != null && chatId != _chat.value.chatId) openChat(chatId)
    }

    /** Opens the sheet and asks the PC for a fresh one-time pairing code */
    fun inviteDevice() {
        val r = id()
        inviteRequest = r
        _invite.value = InvitePanel(open = true, loading = true)
        if (!connection.send(PairInvite(r))) {
            inviteRequest = null
            _invite.value = InvitePanel(open = true, error = "Connect to your PC to pair another device.")
        }
    }

    fun closeInvite() {
        inviteRequest = null
        _invite.value = InvitePanel()
    }

    override fun onCleared() {
        if (NotificationActions.handler === actions) NotificationActions.handler = null
        TurnService.stop(getApplication())
        // The phone's model holds gigabytes of memory
        phone.close()
        connectivity.unregisterNetworkCallback(onNetwork)
        connectivity.unregisterNetworkCallback(onWifi)
    }

    fun send(text: String) {
        val t = text.trim()
        if (t.isEmpty() || _chat.value.busy) return
        val requestId = id()
        val clientId = id()
        val before = _chat.value
        _chat.update { it.sent(requestId, clientId, t) }
        // A phone chat, or a new chat while chats run on the phone, never goes to the PC
        if (PhoneChats.owns(before.chatId) || (before.chatId == null && !before.isCode && phone.onPhone)) {
            phone.send(_chat.value, requestId, clientId, t, ::applyPhone) { id, context ->
                _chat.update { if (it.chatId == id) it.copy(context = context) else it }
            }
            return
        }
        // A new chat's pick goes with its first message; an existing chat's
        // mode is already on the PC
        val chat = _chat.value
        val mode = if (chat.chatId == null) chat.mode else null
        // A new code session says where it works; only then, so an older PC never sees the fields
        val code = chat.chatId == null && chat.isCode
        val frame = ChatSend(
            requestId, chat.chatId, t, clientId, mode,
            kind = if (code) ChatKind.Code else null,
            folder = if (code) chat.folder else null,
            projectId = if (code) chat.projectId else null,
        )
        if (!connection.send(frame)) {
            _chat.update {
                it.apply(dev.shield.android.protocol.ErrorFrame(requestId, dev.shield.android.protocol.ErrorCode.Internal, "Not connected to your PC."))
            }
        }
    }

    fun stop() {
        val turn = _chat.value.turnId ?: return
        if (PhoneChats.owns(_chat.value.chatId)) phone.stop(turn) else connection.send(TurnStop(turn))
    }

    /** A frame of a reply written on the phone, from whichever thread wrote it */
    private fun applyPhone(frame: Frame) {
        _chat.update { it.apply(frame) }
        if (frame is TurnEnded) saveOpenChat()
    }

    /**
     * Chats run on [m] from now on, on the phone; null hands them back to
     * the PC. Switching sides starts a new chat there.
     */
    fun usePhoneModel(m: PhoneModel?) {
        if (_chat.value.busy) return
        val was = phone.onPhone
        phone.use(m)
        if (was != phone.onPhone) {
            _chat.value = ChatState()
            if (phone.onPhone) setCodeView(false)
        }
    }

    fun downloadPhoneModel(m: PhoneModel) = phone.download(m)

    fun cancelPhoneDownload(m: PhoneModel) = phone.cancelDownload(m)

    /**
     * Frees a downloaded model's space. Chats go back to the PC if it was
     * in use; with no PC, it stays picked, to download again.
     */
    fun deletePhoneModel(m: PhoneModel) {
        if (_chat.value.busy) {
            _chat.update { it.copy(notice = "Wait for the reply to finish, then delete ${m.name}.") }
            return
        }
        val p = phone.panel.value
        if (p.active == m.id && !p.phoneOnly) usePhoneModel(null)
        phone.delete(m) { why -> _chat.update { it.copy(notice = "Couldn't delete ${m.name}: $why") } }
    }

    /** No PC: SHIELD on the phone alone, until a PC is paired */
    fun usePhoneOnly() = phone.setPhoneOnly(true)

    /** From phone-only: back to the pairing screen */
    fun pairWithPc() = phone.setPhoneOnly(false)

    fun answer(allow: Boolean) {
        val a = _chat.value.approval ?: return
        if (PhoneChats.owns(_chat.value.chatId)) {
            phone.answer(a.approvalId, allow)
            return
        }
        connection.send(ApprovalAnswer(a.approvalId, if (allow) ApprovalDecision.AllowOnce else ApprovalDecision.Deny))
    }

    fun newChat() = _chat.update { it.startNew() }

    /**
     * A new code session in [folder], or in the project's folder: empty
     * until its first message, which starts it on the PC.
     */
    fun newSession(folder: String?, projectId: String?) {
        _chat.update { it.startSession(folder, projectId) }
        if (_chat.value.isCode && _chat.value.chatId == null) setCodeView(true)
    }

    /** Chat or Code in the drawer. The open chat stays open until another is picked. */
    fun setCodeView(on: Boolean) {
        if (on && !_codeSupported.value) return
        if (_codeView.value == on) return
        _codeView.value = on
        viewModelScope.launch(disk) { cache.saveCodeView(on) }
    }

    /** Asks the PC for its projects, for a new session */
    fun listProjects() {
        val r = id()
        projectsRequest = r
        _projects.update { it.copy(loading = true, error = null) }
        if (!connection.send(ProjectsList(r))) {
            projectsRequest = null
            _projects.update { it.copy(loading = false, error = "Connect to your PC to see its projects.") }
        }
    }

    /** Opens the folder browser at [path], or where to start without one */
    fun browseFolders(path: String? = null) {
        val r = id()
        foldersRequest = r
        _folders.update { (it ?: FolderPanel()).copy(loading = true, error = null) }
        if (!connection.send(FoldersBrowse(r, path))) {
            foldersRequest = null
            _folders.update { it?.copy(loading = false, error = "Connect to your PC to browse its folders.") }
        }
    }

    fun closeFolders() {
        foldersRequest = null
        _folders.value = null
    }

    /** A desktop from before Code doesn't know the frames */
    private fun codeError(frame: ErrorFrame) =
        if (frame.code == ErrorCode.BadRequest) "Update SHIELD on the PC to use Code." else frame.message

    fun openChat(chatId: String) {
        if (_chat.value.busy && _chat.value.chatId != chatId) return
        if (PhoneChats.owns(chatId)) return openPhoneChat(chatId)
        _chat.value = ChatState(chatId = chatId).loadingChat()
        val asked = connection.send(ChatGet(id(), chatId))
        viewModelScope.launch {
            val saved = withContext(disk) { cache.chat(chatId) }
            // Only if the PC hasn't answered yet: its copy is newer
            val open = _chat.value
            if (open.chatId != chatId || !open.loading) return@launch
            _chat.value = when {
                saved != null -> open.apply(Chat("", saved.chat, saved.messages))
                !asked -> open.copy(loading = false, notice = "Connect to your PC to open this chat.")
                else -> open
            }
        }
    }

    private fun openPhoneChat(chatId: String) {
        _chat.value = ChatState(chatId = chatId).loadingChat()
        viewModelScope.launch {
            val saved = phone.open(chatId)
            _chat.update {
                if (it.chatId != chatId || !it.loading) it
                else saved?.let { (frame, context) -> it.apply(frame).copy(context = context) }
                    ?: it.copy(loading = false, notice = "This chat isn't on the phone any more.")
            }
        }
    }

    /**
     * Saves the open chat once its reply is done, and puts it first in the
     * drawer: a new chat shows up there without asking the PC.
     */
    private fun saveOpenChat() {
        val c = _chat.value
        val chatId = c.chatId ?: return
        if (c.busy) return
        val now = Instant.now().toString()
        val preview = c.messages.lastOrNull { it.role == dev.shield.android.protocol.Role.Assistant && it.text.isNotBlank() }
            ?.text?.take(160)
        val onPhone = PhoneChats.owns(chatId)
        val list = if (c.isCode) _sessions else _chats
        val known = (if (onPhone) phone.chats.value else list.value).firstOrNull { it.id == chatId }
        val untitled = if (c.isCode) "New session" else "New chat"
        val summary = (known ?: ChatSummary(chatId, c.title ?: untitled, now, ChatOrigin.Phone)).copy(
            title = c.title ?: known?.title ?: untitled,
            updatedAt = now,
            preview = preview ?: known?.preview,
            permissionMode = c.mode ?: known?.permissionMode,
            kind = c.kind ?: known?.kind,
            projectId = c.projectId ?: known?.projectId,
            folder = c.folder ?: known?.folder,
        )
        val messages = c.saved(now)
        if (onPhone) return phone.save(summary, messages, c.context)
        list.update { l -> listOf(summary) + l.filterNot { it.id == chatId } }
        viewModelScope.launch(disk) { cache.saveChat(summary, messages) }
    }

    /** Rereads the open chat, keeping what's on screen until the answer comes */
    private fun refreshChat(chatId: String) {
        // The PC has never seen a phone chat
        if (PhoneChats.owns(chatId)) return
        connection.send(ChatGet(id(), chatId))
    }

    fun refreshChats() {
        val r = id()
        chatsRequest = r
        if (!_codeSupported.value) {
            connection.send(ChatsList(r, limit = 50))
            return
        }
        // A PC with Code lists chats in projects too, and the sessions apart
        connection.send(ChatsList(r, limit = 50, kind = ChatKind.Chat))
        val s = id()
        sessionsRequest = s
        connection.send(ChatsList(s, limit = 50, kind = ChatKind.Code))
    }

    fun setSyncChats(on: Boolean) = changeSettings(SettingsValues(syncChats = on))

    /** The default a new chat starts with */
    fun setDefaultMode(mode: PermissionMode) = changeSettings(SettingsValues(permissionMode = mode))

    /**
     * The open chat's mode. A new chat keeps it until its first message
     * carries it; an existing one changes on the PC, and goes back if the
     * PC says no. A reply already running keeps the mode it started with.
     */
    fun setChatMode(mode: PermissionMode) {
        val chat = _chat.value
        val chatId = chat.chatId ?: return _chat.update { it.copy(mode = mode) }
        val r = id()
        _chat.update { it.copy(mode = mode) }
        if (!connection.send(ChatModeSet(r, chatId, mode))) {
            modeChange = Triple(r, chatId, chat.mode)
            return modeFailed("Connect to the PC to change this.")
        }
        // A second change before the first answer keeps the first one's mode to put back
        modeChange = Triple(r, chatId, modeChange?.takeIf { it.second == chatId }?.third ?: chat.mode)
    }

    private fun onChatMode(f: ChatMode) {
        if (f.requestId != null && f.requestId == modeChange?.first) modeChange = null
        // A change of ours still waiting wins over an older one passing by
        if (modeChange?.second != f.chatId) _chat.update { if (it.chatId == f.chatId) it.copy(mode = f.permissionMode) else it }
        _chats.update { list -> list.map { if (it.id == f.chatId) it.copy(permissionMode = f.permissionMode) else it } }
    }

    private fun modeFailed(message: String) {
        val (_, chatId, before) = modeChange ?: return
        modeChange = null
        _chat.update { if (it.chatId == chatId) it.copy(mode = before, notice = message) else it.copy(notice = message) }
    }

    /** Shows the change at once; the PC's answer confirms it, an error puts it back */
    private fun changeSettings(change: SettingsValues) {
        val r = id()
        if (_settings.value.values == null || !connection.send(SettingsSet(r, change))) {
            _settings.update { it.copy(error = "Connect to the PC to change this.") }
            _chat.update { it.copy(notice = "Connect to the PC to change this.") }
            return
        }
        settingsRequest = r
        _settings.update { it.changing(change) }
    }

    private fun onSettings(frame: SettingsFrame) {
        val syncBefore = _settings.value.values?.syncChats
        if (frame.requestId != null && frame.requestId == settingsRequest) settingsRequest = null
        _settings.update { it.confirmed(frame.values) }
        // Sharing turned on or off: the chat list the PC gives changes
        if (_settings.value.values?.syncChats != syncBefore) refreshChats()
    }

    fun dismissSettingsError() = _settings.update { it.copy(error = null) }

    fun dismissNotice() = _chat.update { it.copy(notice = null) }

    /** Asks the PC which models it has; the answer fills [ModelPanel.choices] */
    fun listModels() {
        // The picker shows the phone's models too
        phone.refresh()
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
/**
 * The desktop settings the phone shows: chat sharing and tool approvals.
 * [before] holds the values from before a change the PC hasn't confirmed.
 */
data class SettingsPanel(
    val values: SettingsValues? = null,
    val before: SettingsValues? = null,
    val error: String? = null,
) {
    fun changing(change: SettingsValues) =
        copy(values = values?.merged(change) ?: change, before = before ?: values, error = null)

    fun confirmed(from: SettingsValues) = copy(values = values?.merged(from) ?: from, before = null)

    fun failed(message: String) = copy(values = before ?: values, before = null, error = message)
}

fun SettingsValues.merged(change: SettingsValues) =
    SettingsValues(change.syncChats ?: syncChats, change.permissionMode ?: permissionMode)

/** Projects for a new session */
data class ProjectsPanel(
    /** Null until the PC answers */
    val items: List<ProjectSummary>? = null,
    val loading: Boolean = false,
    val error: String? = null,
)

/** The folder browser: where it is, what's in it, and the folder above */
data class FolderPanel(
    /** Null: the starting points (home, drives, known folders) */
    val path: String? = null,
    val parent: String? = null,
    val items: List<FolderItem> = emptyList(),
    val truncated: Boolean = false,
    val loading: Boolean = false,
    val error: String? = null,
) {
    fun showing(f: Folders) = FolderPanel(f.path, f.parent, f.items, f.truncated == true)
}

data class ModelPanel(
    val state: ModelLoadState = ModelLoadState.None,
    /** Loaded, or being loaded */
    val current: ModelInfo? = null,
    /** What the PC offers; null until asked */
    val choices: List<ModelInfo>? = null,
    /** Why the last load failed */
    val error: String? = null,
)
