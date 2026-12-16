package dev.shield.android.ui.home

import android.Manifest
import android.app.Activity
import android.content.pm.PackageManager
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import dev.shield.android.protocol.PermissionMode
import dev.shield.android.ui.settings.SettingsScreen
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.AnimatedContent
import dev.shield.android.ui.theme.Glass
import dev.shield.android.ui.theme.glassPartIn
import dev.shield.android.ui.theme.glassPartOut
import dev.shield.android.ui.theme.glassPlacement
import dev.shield.android.ui.theme.glassRise
import dev.shield.android.ui.theme.glassSink
import dev.shield.android.ui.theme.glassSpring
import dev.shield.android.ui.theme.glassTurn
import kotlinx.coroutines.delay
import androidx.compose.animation.core.Animatable
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.RoundRect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Outline
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.spring
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.isImeVisible
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.unit.Dp
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.ui.layout.layout
import kotlin.math.roundToInt
import androidx.compose.animation.slideInVertically
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.interaction.DragInteraction
import androidx.compose.foundation.gestures.scrollBy
import androidx.compose.runtime.snapshotFlow
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowForward
import androidx.compose.material.icons.rounded.Add
import androidx.compose.material.icons.rounded.Edit
import androidx.compose.material.icons.rounded.LinkOff
import androidx.compose.material.icons.rounded.Menu
import androidx.compose.material.icons.rounded.Stop
import androidx.compose.material3.DrawerValue
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.LocalMinimumInteractiveComponentSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalDrawerSheet
import androidx.compose.material3.ModalNavigationDrawer
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.rememberDrawerState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.scale
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import dev.shield.android.chat.ShieldViewModel
import dev.shield.android.chat.contextNote
import dev.shield.android.chat.phoneNote
import dev.shield.android.chat.statusNote
import dev.shield.android.local.FileState
import dev.shield.android.ui.brand.ShieldMark
import dev.shield.android.data.ConnState
import dev.shield.android.ui.chat.ApprovalCard
import dev.shield.android.ui.chat.MessageRow
import dev.shield.android.ui.code.DrawerContent
import dev.shield.android.ui.code.FolderChip
import dev.shield.android.ui.code.NewSessionSheet
import dev.shield.android.ui.code.PlanCard
import dev.shield.android.ui.theme.LocalShieldColors
import dev.shield.android.ui.theme.lifted
import dev.shield.android.ui.theme.blurredBy
import dev.shield.android.ui.theme.blurredScrim
import dev.shield.android.ui.theme.openFraction
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.foundation.layout.fillMaxHeight
import dev.shield.android.ui.theme.isWide
import dev.shield.android.ui.theme.reading
import kotlinx.coroutines.launch

/**
 * Home and chat in one screen, as in the v3 mockup: a centered greeting with
 * suggestions until the first message, then the
 * conversation. The drawer holds the chat list; on a wide screen the list
 * stays out beside the conversation instead (see SideRail), and the
 * conversation keeps a reading width.
 */
@Composable
@OptIn(ExperimentalLayoutApi::class)
fun HomeScreen(vm: ShieldViewModel) {
    val conn by vm.conn.collectAsState()
    val chat by vm.chat.collectAsState()
    val chats by vm.chats.collectAsState()
    val model by vm.model.collectAsState()
    val pairing by vm.pairing.collectAsState()
    val settings by vm.settings.collectAsState()
    val invite by vm.invite.collectAsState()
    val sessions by vm.sessions.collectAsState()
    val codeSupported by vm.codeSupported.collectAsState()
    val codeView by vm.codeView.collectAsState()
    val projects by vm.projects.collectAsState()
    val folders by vm.folders.collectAsState()
    val phone by vm.phonePanel.collectAsState()
    // Chats run on the phone's own model; its file is there to answer
    val onPhone = phone.active != null
    val phoneReady = phone.model?.let { phone.file(it) == FileState.Ready && phone.fits(it) } == true
    var newSessionOpen by rememberSaveable { mutableStateOf(false) }
    var draft by rememberSaveable { mutableStateOf("") }
    // A retry under way keeps the can't-reach card and its reason up
    var lastOffline by remember { mutableStateOf<ConnState.Offline?>(null) }
    LaunchedEffect(conn) {
        when (val c = conn) {
            // A quick try at the other address (no wait) doesn't count on its own
            is ConnState.Offline -> if (c.retryInSeconds > 0) lastOffline = c
            is ConnState.Connecting -> Unit
            else -> lastOffline = null
        }
    }
    var pickModel by remember { mutableStateOf(0) }
    // With no PC paired, or chats on the phone, the phone's model is what counts
    val contextSeen by vm.contextNotesSeen.collectAsState()
    val note = (
        if (onPhone || pairing == null) phoneNote(phone, chat.busy)
        else statusNote(conn, lastOffline, model, pairing?.pcName, chat.busy)
    ) ?: if (chat.busy) null else contextNote(chat.chatId, chat.context, contextSeen)
    var settingsOpen by rememberSaveable { mutableStateOf(false) }
    var contextOpen by rememberSaveable { mutableStateOf(false) }
    // How full the phone's model is with this chat, as a ring by its name
    val ring = chat.context?.takeIf { !chat.isCode }
    val scheme = MaterialTheme.colorScheme
    val drawer = rememberDrawerState(DrawerValue.Closed)
    // The drawer sheet's width, for how far out it is
    var drawerWidth by remember { mutableFloatStateOf(0f) }
    val scope = rememberCoroutineScope()
    // A tablet in landscape or an open foldable: the chat list stays out
    val wide = isWide()
    var railFolded by rememberSaveable { mutableStateOf(false) }
    val connected = conn is ConnState.Connected
    LaunchedEffect(wide) { if (wide) drawer.snapTo(DrawerValue.Closed) }
    // The side list is always in view, so it's reread when it shows, when
    // the PC answers, and after each turn (a new chat gets its title then)
    LaunchedEffect(wide, codeView, connected, chat.busy, chat.chatId) {
        if (wide && connected && !chat.busy) {
            vm.refreshChats()
            if (codeView) vm.listProjects()
        }
    }

    LaunchedEffect(drawer.currentValue, codeView) {
        if (drawer.currentValue == DrawerValue.Open) {
            vm.refreshChats()
            // Project names head the session groups
            if (codeView) vm.listProjects()
        }
    }
    // New in Code view is a new session, which needs a folder first
    val startNew = {
        if (codeSupported && codeView) {
            vm.listProjects()
            newSessionOpen = true
        } else {
            vm.newChat()
        }
    }
    val springs = rememberKeyboardSprings()
    val context = LocalContext.current
    // While a reply runs, back puts SHIELD in the background instead of
    // closing it, so the reply keeps coming (and notifies when it's done).
    // Declared first, so the drawer and sheets still take back before it.
    BackHandler(enabled = chat.busy) { (context as? Activity)?.moveTaskToBack(true) }
    // The drawer doesn't take back on its own: without this, back with the
    // chat list open closed SHIELD instead of the list
    BackHandler(enabled = drawer.targetValue == DrawerValue.Open) { scope.launch { drawer.close() } }
    // Asked once, on the first send: the finished-reply notifications need it
    val askNotify = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) {}

    Box(Modifier.fillMaxSize()) {
    ModalNavigationDrawer(
        drawerState = drawer,
        // Wide, the list is beside the conversation and the drawer never opens
        gesturesEnabled = !wide,
        scrimColor = blurredScrim,
        drawerContent = {
            ModalDrawerSheet(Modifier.onSizeChanged { drawerWidth = it.width.toFloat() }) {
                DrawerContent(
                    codeSupported = codeSupported && !onPhone,
                    codeView = codeView,
                    onCodeView = vm::setCodeView,
                    chats = chats,
                    sessions = sessions,
                    projects = projects.items,
                    sharing = settings.values?.syncChats != false,
                    openId = chat.chatId,
                    onOpen = {
                        vm.openChat(it)
                        scope.launch { drawer.close() }
                    },
                    onNewSession = {
                        vm.listProjects()
                        newSessionOpen = true
                    },
                    onSettings = {
                        settingsOpen = true
                        scope.launch { drawer.close() }
                    },
                )
            }
        },
    ) {
        // Home goes soft as the drawer comes out, following the finger
        Surface(
            Modifier.fillMaxSize().blurredBy { drawer.openFraction(drawerWidth) },
            color = scheme.background,
        ) {
            Box(Modifier.fillMaxSize()) {
                BottomGlow(Modifier.align(Alignment.BottomCenter))
                Row(Modifier.fillMaxSize()) {
                if (wide) {
                    SideRail(
                        folded = railFolded,
                        onFold = { railFolded = it },
                        onSettings = { settingsOpen = true },
                    ) {
                        DrawerContent(
                            codeSupported = codeSupported && !onPhone,
                            codeView = codeView,
                            onCodeView = vm::setCodeView,
                            chats = chats,
                            sessions = sessions,
                            projects = projects.items,
                            sharing = settings.values?.syncChats != false,
                            openId = chat.chatId,
                            onOpen = vm::openChat,
                            onNewSession = {
                                vm.listProjects()
                                newSessionOpen = true
                            },
                            onSettings = { settingsOpen = true },
                            footer = false,
                        )
                    }
                }
                Column(Modifier.weight(1f).fillMaxHeight().statusBarsPadding().navigationBarsPadding().imePadding()) {
                    TopBar(
                        title = {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                            // Balances the ring, so the name stays centred
                            if (ring != null) Spacer(Modifier.size(40.dp))
                            ModelPicker(
                                panel = model,
                                connected = conn is ConnState.Connected,
                                busy = chat.busy,
                                pcName = pairing?.pcName,
                                onOpen = vm::listModels,
                                onLoad = vm::loadModel,
                                phone = phone,
                                phoneActions = PhoneActions(
                                    download = vm::downloadPhoneModel,
                                    use = vm::usePhoneModel,
                                    cancel = vm::cancelPhoneDownload,
                                    delete = vm::deletePhoneModel,
                                ),
                                openRequests = pickModel,
                            )
                            if (ring != null) ContextRing(ring, onClick = { contextOpen = true })
                            }
                        },
                        onMenu = if (wide) null else ({ scope.launch { drawer.open() } }),
                        hosts = { if (pairing != null) HostPicker(conn, pairing, onRetry = vm::reconnect) },
                        newChat = !chat.busy,
                        onNewChat = startNew,
                        springs = springs,
                    )
                    // Where the session works, under the model
                    if (chat.isCode) chat.folder?.let {
                        FolderChip(it, Modifier.align(Alignment.CenterHorizontally).padding(bottom = 4.dp))
                    }
                    // The greeting gives way to the conversation, and one chat to
                    // another, as a page turn. Keyed on the chat view, which only
                    // changes when a chat is started or opened (not when it's reread).
                    val page = if (chat.messages.isEmpty() && !chat.loading) "" else chat.page.toString()
                    AnimatedContent(
                        page,
                        Modifier.weight(1f).fillMaxWidth(),
                        transitionSpec = { glassTurn() },
                        label = "page",
                    ) { key ->
                    if (key.isEmpty()) {
                        Column(
                            Modifier.fillMaxSize().padding(horizontal = 24.dp).reading(),
                            verticalArrangement = Arrangement.Center,
                            horizontalAlignment = Alignment.CenterHorizontally,
                        ) {
                            if (chat.isCode) {
                                Greeting("What should SHIELD build?")
                                Spacer(Modifier.height(12.dp))
                                Text(
                                    chat.folder?.let { "Working in $it" } ?: "Working in the project's folder",
                                    style = MaterialTheme.typography.bodyMedium,
                                    color = scheme.onSurfaceVariant,
                                    textAlign = androidx.compose.ui.text.style.TextAlign.Center,
                                )
                            } else {
                                Greeting()
                                Spacer(Modifier.height(32.dp))
                                Suggestions(onPick = { draft = it }, onPhone = onPhone || pairing == null)
                            }
                        }
                    } else {
                        val list = rememberLazyListState()
                        // Follow the reply as it's written: pinned to the bottom while
                        // the text grows, until a drag up to read; back at the bottom,
                        // it follows again.
                        var follow by remember { mutableStateOf(true) }
                        LaunchedEffect(list) {
                            list.interactionSource.interactions.collect {
                                if (it is DragInteraction.Start) follow = false
                            }
                        }
                        LaunchedEffect(list) {
                            // Keyed on both, so the end of a scroll re-checks too
                            snapshotFlow { list.canScrollForward to list.isScrollInProgress }.collect { (more, scrolling) ->
                                if (!more) follow = true
                                else if (follow && !scrolling) list.scrollBy(10_000f)
                            }
                        }
                        LaunchedEffect(chat.messages.size) {
                            if (chat.messages.isNotEmpty()) {
                                follow = true
                                list.animateScrollToItem(chat.messages.size + 1)
                            }
                        }
                        LazyColumn(
                            Modifier.fillMaxSize().testTag("messages"),
                            state = list,
                            verticalArrangement = Arrangement.spacedBy(14.dp),
                        ) {
                            item { Spacer(Modifier.height(4.dp)) }
                            items(chat.messages, key = { it.id }) { m ->
                                // New messages fade in; the rest glide to make room
                                Box(Modifier.animateItem(Glass.fade(), glassPlacement, Glass.fade()).reading()) { MessageRow(m) }
                            }
                            item { Spacer(Modifier.height(8.dp)) }
                        }
                    }
                    }
                    // The session's plan, folded to one line until opened
                    chat.plan?.takeIf { chat.isCode && it.steps.isNotEmpty() }?.let { PlanCard(it, Modifier.reading()) }
                    // Rises in like a dialog pane; the last one stays drawn while it sinks away
                    var lastApproval by remember { mutableStateOf(chat.approval) }
                    if (chat.approval != null) lastApproval = chat.approval
                    AnimatedVisibility(chat.approval != null, enter = glassRise(), exit = glassSink()) {
                        lastApproval?.let { Box(Modifier.reading()) { ApprovalCard(it, onAllow = { vm.answer(true) }, onDeny = { vm.answer(false) }) } }
                    }
                    // The last note stays drawn while it folds away
                    var lastNote by remember { mutableStateOf(note) }
                    if (note != null) lastNote = note
                    AnimatedVisibility(note != null && chat.approval == null, enter = glassPartIn(), exit = glassPartOut()) {
                        lastNote?.let { Box(Modifier.reading()) { StatusCard(it, onRetry = vm::reconnect, onChooseModel = { pickModel++ }, onNewChat = startNew, onDismiss = vm::dismissContextNote) } }
                    }
                    AnimatedVisibility(chat.notice != null, enter = glassPartIn(), exit = glassPartOut()) {
                        Text(
                            chat.notice.orEmpty(),
                            Modifier.reading().clickable { vm.dismissNotice() }.padding(horizontal = 24.dp, vertical = 6.dp),
                            color = scheme.error,
                            style = MaterialTheme.typography.bodyMedium,
                        )
                    }
                    Box(Modifier.reading()) {
                    Composer(
                        text = draft,
                        onText = { draft = it },
                        busy = chat.busy,
                        enabled = if (onPhone) phoneReady else conn is ConnState.Connected,
                        onSend = {
                            if (context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                                askNotify.launch(Manifest.permission.POST_NOTIFICATIONS)
                            }
                            vm.send(draft)
                            draft = ""
                        },
                        onStop = vm::stop,
                        onNewChat = startNew,
                        springs = springs,
                        // The folder is in the chip above: short enough to fit beside the buttons
                        placeholder = if (chat.isCode) "Ask SHIELD to work here" else "Ask SHIELD",
                        mode =chat.mode ?: settings.values?.permissionMode,
                        modeEnabled = !onPhone && conn is ConnState.Connected && settings.values != null,
                        onMode = vm::setChatMode,
                    )
                    }
                }
                }
            }
        }
    }
    // Settings slides over home, which stays as it was underneath (draft, open chat)
    AnimatedVisibility(
        settingsOpen,
        enter = slideInHorizontally(Glass.slide()) { it } + fadeIn(Glass.fade()),
        exit = slideOutHorizontally(tween(240)) { it } + fadeOut(tween(200)),
    ) {
        SettingsScreen(
            conn = conn,
            pairing = pairing,
            settings = settings,
            onSyncChats = vm::setSyncChats,
            onDefaultMode = vm::setDefaultMode,
            onDismissError = vm::dismissSettingsError,
            onUnpair = vm::unpair,
            invite = invite,
            onInvite = vm::inviteDevice,
            onCloseInvite = vm::closeInvite,
            onBack = {
                vm.closeInvite()
                settingsOpen = false
            },
            phone = phone,
            onDeletePhoneModel = vm::deletePhoneModel,
            onPairPc = vm::pairWithPc,
        )
    }
    if (contextOpen && ring != null) {
        ContextSheet(ring, chat.messages, phone.model?.name, onNewChat = startNew, onClose = { contextOpen = false })
    }
    // Closed with its chat, so it doesn't come back with the next one
    LaunchedEffect(ring == null) { if (ring == null) contextOpen = false }
    if (newSessionOpen) {
        NewSessionSheet(
            projects = projects,
            sessions = sessions,
            folders = folders,
            onPick = { folder, projectId ->
                vm.newSession(folder, projectId)
                vm.closeFolders()
                newSessionOpen = false
                scope.launch { drawer.close() }
            },
            onBrowse = vm::browseFolders,
            onCloseBrowser = vm::closeFolders,
            onClose = {
                vm.closeFolders()
                newSessionOpen = false
            },
        )
    }
    }
}

@Composable
private fun TopBar(
    title: @Composable () -> Unit,
    /** Opens the drawer; null where the chat list is already out */
    onMenu: (() -> Unit)?,
    hosts: @Composable () -> Unit,
    newChat: Boolean,
    onNewChat: () -> Unit,
    springs: KeyboardSprings,
) {
    val haptics = LocalHapticFeedback.current
    Row(
        Modifier.fillMaxWidth().padding(horizontal = 8.dp, vertical = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (onMenu != null) {
            IconButton(onClick = onMenu) { Icon(Icons.Rounded.Menu, contentDescription = "Chats") }
        } else {
            // Keeps the title centred over the conversation
            Spacer(Modifier.size(48.dp))
        }
        Box(Modifier.weight(1f), contentAlignment = Alignment.Center) { title() }
        // While typing, new chat moves up here from beside the message box:
        // it opens a gap and pops in a little past its size, and shrinks away
        // when the keyboard goes. Always composed and only drawn differently,
        // so the first keyboard rise does no new work mid-animation.
        Box(
            Modifier
                .layout { m, c ->
                    val p = m.measure(c.copy(minWidth = 0))
                    val w = (p.width * springs.across.value.coerceIn(0f, 1f)).roundToInt()
                    layout(w, p.height) { p.place(0, 0) }
                }
                .graphicsLayer {
                    val k = springs.pop.value
                    scaleX = 0.3f + 0.7f * k
                    scaleY = 0.3f + 0.7f * k
                    alpha = ((springs.across.value - 0.2f) / 0.6f).coerceIn(0f, 1f)
                },
        ) {
            IconButton(
                onClick = {
                    haptics.performHapticFeedback(HapticFeedbackType.ContextClick)
                    onNewChat()
                },
                // Pressable while a reply runs, so it can say why it waits
                enabled = springs.keyboard,
            ) {
                // Dimmed while a reply runs, like the button beside the message box
                Icon(
                    Icons.Rounded.Edit,
                    contentDescription = "New chat",
                    tint = if (newChat) LocalContentColor.current else MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
        hosts()
    }
}

@Composable
private fun Greeting(title: String = "What should SHIELD do?") {
    var shown by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) { shown = true }
    AnimatedVisibility(
        shown,
        enter = glassRise(),
    ) {
        Column(horizontalAlignment = Alignment.CenterHorizontally) {
            ShieldMark(Modifier.size(44.dp))
            Spacer(Modifier.height(16.dp))
            Text(
                title,
                style = MaterialTheme.typography.headlineMedium.copy(fontSize = 28.sp),
                color = MaterialTheme.colorScheme.onBackground,
            )
        }
    }
}


/**
 * The keyboard's two springs, shared by the message box and the top bar's new
 * chat button so they move as one. Like Gemini: width and height ride
 * different springs, slightly out of phase, so the pill wobbles like a drop
 * as it settles; [pop] overshoots for the top button.
 */
class KeyboardSprings(
    val keyboard: Boolean,
    val across: Animatable<Float, *>,
    val down: Animatable<Float, *>,
    val pop: Animatable<Float, *>,
)

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun rememberKeyboardSprings(): KeyboardSprings {
    val keyboard = WindowInsets.isImeVisible
    val across = remember { Animatable(if (keyboard) 1f else 0f) }
    val down = remember { Animatable(if (keyboard) 1f else 0f) }
    val pop = remember { Animatable(if (keyboard) 1f else 0f) }
    LaunchedEffect(keyboard) {
        val to = if (keyboard) 1f else 0f
        launch { across.animateTo(to, glassSpring(15f, 0.45f)) }
        launch { pop.animateTo(to, if (keyboard) spring(0.5f, 380f) else tween(180)) }
        down.animateTo(to, glassSpring(11f, 0.4f))
    }
    return KeyboardSprings(keyboard, across, down, pop)
}

/** The pill drawn inside the composer's fixed box: [start] and [end] in from its ends, [top] down from its top. */
private class PillShape(private val start: Float, private val end: Float, private val top: Float) : Shape {
    override fun createOutline(size: Size, layoutDirection: LayoutDirection, density: Density): Outline {
        val h = size.height - top
        return Outline.Rounded(RoundRect(start, top, size.width - end, size.height, CornerRadius(h / 2, h / 2)))
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun Composer(
    text: String,
    onText: (String) -> Unit,
    busy: Boolean,
    enabled: Boolean,
    onSend: () -> Unit,
    onStop: () -> Unit,
    onNewChat: () -> Unit,
    springs: KeyboardSprings,
    mode: PermissionMode?,
    modeEnabled: Boolean,
    onMode: (PermissionMode) -> Unit,
    placeholder: String,
) {
    val scheme = MaterialTheme.colorScheme
    val haptics = LocalHapticFeedback.current
    val card = LocalShieldColors.current.card
    val shadow = LocalShieldColors.current.shadow
    // Like Gemini: a roomy pill at rest that tucks in as the keyboard slides
    // up, and back out when it goes. The box never changes size: only the
    // drawn pill and the buttons move, so nothing is laid out again per
    // frame (resizing the box made the keyboard slide choppy). Width and
    // height ride different springs, slightly out of phase, so the pill
    // wobbles like a drop as it settles.
    val keyboard = springs.keyboard
    val across = springs.across
    val down = springs.down
    // Rest: 60 dp tall, 14 dp in from the right, the new chat button on its
    // left. Keyboard: 50 dp tall, 6 dp in from both ends: the button shrinks
    // and fades where it is (it moves up to the top bar), and the pill's left
    // end slides over its place. The box stays full width throughout; only
    // the drawn pill and a placement offset change.
    val restSide = 14.dp
    val tuck = 8.dp
    val restStart = 82.dp
    val typingStart = 6.dp
    val lift = 10.dp
    val startAt = { restStart + (typingStart - restStart) * across.value }
    // Both ends shrink a little with the keyboard
    val edge = Modifier.graphicsLayer {
        val s = 1f - 0.14f * down.value
        scaleX = s
        scaleY = s
    }
    Box(Modifier.fillMaxWidth().padding(start = 4.dp, end = 4.dp, bottom = 8.dp)) {
    // Bottom-aligned, so it stays put as the text grows
    Box(Modifier.align(Alignment.BottomStart).padding(start = 14.dp, bottom = 2.dp)) {
    PressScale(grow = 1.08f) { interaction ->
        Surface(
            onClick = {
                haptics.performHapticFeedback(HapticFeedbackType.ContextClick)
                onNewChat()
            },
            // Pressable while a reply runs, so it can say why it waits
            enabled = !keyboard,
            shape = CircleShape,
            color = card,
            contentColor = if (busy) scheme.onSurfaceVariant else scheme.onSurface,
            interactionSource = interaction,
            modifier = Modifier
                .size(56.dp)
                .graphicsLayer {
                    // Gone a little ahead of the pill, so the pill never runs over it
                    val gone = (across.value * 1.4f).coerceIn(0f, 1f)
                    val s = 1f - 0.65f * gone
                    scaleX = s
                    scaleY = s
                    alpha = 1f - gone
                    translationY = (5.dp * down.value).toPx()
                    shadowElevation = 12.dp.toPx() * (1f - gone)
                    shape = CircleShape
                    ambientShadowColor = shadow
                    spotShadowColor = shadow
                },
        ) {
            Box(contentAlignment = Alignment.Center) {
                Icon(Icons.Rounded.Edit, contentDescription = "New chat")
            }
        }
    }
    }
    Box(Modifier.fillMaxWidth()) {
        Box(
            Modifier.matchParentSize().graphicsLayer {
                shape = PillShape(
                    start = startAt().toPx(),
                    end = (restSide - tuck * across.value).toPx(),
                    top = (4.dp + lift * down.value).toPx(),
                )
                clip = true
                shadowElevation = 12.dp.toPx()
                ambientShadowColor = shadow
                spotShadowColor = shadow
            }.background(card),
        )
        // Buttons as small as drawn, so they can shrink below 48 dp
        CompositionLocalProvider(LocalMinimumInteractiveComponentSize provides Dp.Unspecified) {
            Row(
                Modifier
                    // Starts where the pill does; read while placing, so the
                    // slide re-measures this row only, never recomposes
                    .layout { m, c ->
                        val x = (startAt() + 6.dp).roundToPx()
                        val p = m.measure(c.copy(minWidth = 0, maxWidth = (c.maxWidth - x).coerceAtLeast(0)))
                        layout(c.maxWidth, p.height) { p.place(x, 0) }
                    }
                    .padding(top = 4.dp)
                    .heightIn(min = 60.dp)
                    .padding(end = restSide + 8.dp, top = 6.dp, bottom = 6.dp)
                    .graphicsLayer { translationY = (lift / 2 * down.value).toPx() },
                verticalAlignment = Alignment.CenterVertically,
            ) {
                // Each button follows its end of the pill and shrinks a little
                IconButton(
                    onClick = {},
                    enabled = false,
                    modifier = Modifier.size(44.dp).then(edge),
                ) {
                    Icon(Icons.Rounded.Add, contentDescription = "Add (coming later)")
                }
                ApprovalButton(
                    mode = mode,
                    enabled = modeEnabled,
                    onMode = onMode,
                    modifier = edge,
                )
                val type = MaterialTheme.typography.bodyLarge
                BasicTextField(
                    value = text,
                    onValueChange = onText,
                    modifier = Modifier.weight(1f).padding(horizontal = 6.dp, vertical = 8.dp).testTag("composer"),
                    textStyle = type.copy(color = scheme.onSurface),
                    cursorBrush = SolidColor(scheme.primary),
                    maxLines = 6,
                    decorationBox = { field ->
                        Box(contentAlignment = Alignment.CenterStart) {
                            if (text.isEmpty()) {
                                Text(placeholder, style = type, color = scheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            }
                            field()
                        }
                    },
                )
                val canSend = busy || (enabled && text.isNotBlank())
                // Pops out like a droplet once there's something to send
                val sendScale by animateFloatAsState(
                    if (canSend) 1f else 0.82f,
                    glassSpring(12f, 0.55f),
                    label = "send",
                )
                Box(Modifier.graphicsLayer { translationX = (tuck * across.value).toPx() }.then(edge)) {
                    PressScale(grow = 1.08f) { interaction ->
                        Surface(
                            onClick = {
                                haptics.performHapticFeedback(HapticFeedbackType.Confirm)
                                if (busy) onStop() else onSend()
                            },
                            enabled = canSend,
                            shape = CircleShape,
                            color = if (canSend) scheme.primary else scheme.surfaceContainer,
                            contentColor = if (canSend) scheme.onPrimary else scheme.onSurfaceVariant,
                            interactionSource = interaction,
                            modifier = Modifier.size(44.dp).scale(sendScale),
                        ) {
                            Box(contentAlignment = Alignment.Center) {
                                if (busy) {
                                    Icon(Icons.Rounded.Stop, contentDescription = "Stop")
                                } else {
                                    Icon(Icons.AutoMirrored.Rounded.ArrowForward, contentDescription = "Send")
                                }
                            }
                        }
                    }
                }
            }
        }
    }
    }
}

/**
 * Swells on press, the way Liquid Glass buttons do, instead of squishing:
 * up on its press spring, a small overshoot, and back when let go.
 */
@Composable
fun PressScale(grow: Float = 1.03f, content: @Composable (MutableInteractionSource) -> Unit) {
    val interaction = remember { MutableInteractionSource() }
    val pressed by interaction.collectIsPressedAsState()
    val scale by animateFloatAsState(
        if (pressed) grow else 1f,
        Glass.press(),
        label = "press",
    )
    Box(Modifier.scale(scale)) { content(interaction) }
}

/** The wallpaper-colored glow; breathes slowly. Calm at rest. */
@Composable
fun BottomGlow(modifier: Modifier = Modifier) {
    val glow = LocalShieldColors.current.glow
    val breath by rememberInfiniteTransition(label = "glow").animateFloat(
        0.85f, 1f,
        infiniteRepeatable(tween(4200), RepeatMode.Reverse),
        label = "breath",
    )
    // Drawn offscreen so a vertical mask can fade it out before the top
    // edge: the circle is wider than the box, and unmasked its top was cut
    // off in a hard line. The eased stops keep dark themes from banding.
    Canvas(
        modifier.fillMaxWidth().height(360.dp)
            .graphicsLayer { compositingStrategy = androidx.compose.ui.graphics.CompositingStrategy.Offscreen },
    ) {
        val c = glow.copy(alpha = glow.alpha * breath)
        drawRect(
            Brush.radialGradient(
                0f to c,
                0.35f to c.copy(alpha = c.alpha * 0.7f),
                0.65f to c.copy(alpha = c.alpha * 0.28f),
                0.85f to c.copy(alpha = c.alpha * 0.08f),
                1f to Color.Transparent,
                center = Offset(size.width / 2, size.height * 1.15f),
                radius = size.width * 0.95f,
            ),
        )
        drawRect(
            Brush.verticalGradient(
                0f to Color.Transparent,
                0.45f to Color.Black.copy(alpha = 0.6f),
                0.75f to Color.Black,
            ),
            blendMode = androidx.compose.ui.graphics.BlendMode.DstIn,
        )
    }
}
