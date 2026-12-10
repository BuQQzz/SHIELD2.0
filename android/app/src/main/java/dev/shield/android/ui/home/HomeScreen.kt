package dev.shield.android.ui.home

import androidx.compose.animation.AnimatedVisibility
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
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LocalMinimumInteractiveComponentSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalDrawerSheet
import androidx.compose.material3.ModalNavigationDrawer
import androidx.compose.material3.NavigationDrawerItem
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
import dev.shield.android.data.ConnState
import dev.shield.android.ui.chat.ApprovalCard
import dev.shield.android.ui.chat.MessageRow
import dev.shield.android.ui.theme.LocalShieldColors
import dev.shield.android.ui.theme.lifted
import kotlinx.coroutines.launch

/**
 * Home and chat in one screen, as in the v3 mockup: a centered greeting with
 * the connection chip and suggestions until the first message, then the
 * conversation. The drawer holds the chat list.
 */
@Composable
fun HomeScreen(vm: ShieldViewModel) {
    val conn by vm.conn.collectAsState()
    val chat by vm.chat.collectAsState()
    val chats by vm.chats.collectAsState()
    val model by vm.modelName.collectAsState()
    var draft by rememberSaveable { mutableStateOf("") }
    val scheme = MaterialTheme.colorScheme
    val drawer = rememberDrawerState(DrawerValue.Closed)
    val scope = rememberCoroutineScope()

    LaunchedEffect(drawer.currentValue) {
        if (drawer.currentValue == DrawerValue.Open) vm.refreshChats()
    }

    ModalNavigationDrawer(
        drawerState = drawer,
        drawerContent = {
            ModalDrawerSheet {
                Spacer(Modifier.height(12.dp))
                NavigationDrawerItem(
                    label = { Text("New chat") },
                    icon = { Icon(Icons.Rounded.Edit, null) },
                    selected = false,
                    onClick = {
                        vm.newChat()
                        scope.launch { drawer.close() }
                    },
                    modifier = Modifier.padding(horizontal = 12.dp),
                )
                Text(
                    "Chats",
                    Modifier.padding(start = 28.dp, top = 16.dp, bottom = 8.dp),
                    style = MaterialTheme.typography.labelLarge,
                    color = scheme.onSurfaceVariant,
                )
                LazyColumn(Modifier.weight(1f)) {
                    items(chats, key = { it.id }) { c ->
                        NavigationDrawerItem(
                            label = { Text(c.title, maxLines = 1, overflow = TextOverflow.Ellipsis) },
                            selected = c.id == chat.chatId,
                            onClick = {
                                vm.openChat(c.id)
                                scope.launch { drawer.close() }
                            },
                            modifier = Modifier.padding(horizontal = 12.dp),
                        )
                    }
                }
                HorizontalDivider()
                NavigationDrawerItem(
                    label = { Text("Unpair this phone") },
                    icon = { Icon(Icons.Rounded.LinkOff, null) },
                    selected = false,
                    onClick = { vm.unpair() },
                    modifier = Modifier.padding(12.dp),
                )
            }
        },
    ) {
        Surface(Modifier.fillMaxSize(), color = scheme.background) {
            Box(Modifier.fillMaxSize()) {
                BottomGlow(Modifier.align(Alignment.BottomCenter))
                Column(Modifier.fillMaxSize().statusBarsPadding().navigationBarsPadding().imePadding()) {
                    TopBar(title = model ?: "SHIELD", onMenu = { scope.launch { drawer.open() } })
                    if (chat.messages.isEmpty() && !chat.loading) {
                        Column(
                            Modifier.weight(1f).fillMaxWidth().padding(horizontal = 24.dp),
                            verticalArrangement = Arrangement.Center,
                            horizontalAlignment = Alignment.CenterHorizontally,
                        ) {
                            Greeting()
                            Spacer(Modifier.height(20.dp))
                            ConnectionChip(conn, onClick = vm::reconnect)
                            Spacer(Modifier.height(28.dp))
                            Suggestions(onPick = { draft = it })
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
                            Modifier.weight(1f).fillMaxWidth(),
                            state = list,
                            verticalArrangement = Arrangement.spacedBy(14.dp),
                        ) {
                            item { Spacer(Modifier.height(4.dp)) }
                            items(chat.messages, key = { it.id }) { m -> MessageRow(m) }
                            item { Spacer(Modifier.height(8.dp)) }
                        }
                        if (conn !is ConnState.Connected) {
                            Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
                                ConnectionChip(conn, onClick = vm::reconnect)
                            }
                        }
                    }
                    chat.approval?.let { ApprovalCard(it, onAllow = { vm.answer(true) }, onDeny = { vm.answer(false) }) }
                    AnimatedVisibility(chat.notice != null) {
                        Text(
                            chat.notice.orEmpty(),
                            Modifier.fillMaxWidth().clickable { vm.dismissNotice() }.padding(horizontal = 24.dp, vertical = 6.dp),
                            color = scheme.error,
                            style = MaterialTheme.typography.bodyMedium,
                        )
                    }
                    Composer(
                        text = draft,
                        onText = { draft = it },
                        busy = chat.busy,
                        enabled = conn is ConnState.Connected,
                        onSend = {
                            vm.send(draft)
                            draft = ""
                        },
                        onStop = vm::stop,
                    )
                }
            }
        }
    }
}

@Composable
private fun TopBar(title: String, onMenu: () -> Unit) {
    Row(
        Modifier.fillMaxWidth().padding(horizontal = 8.dp, vertical = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        IconButton(onClick = onMenu) { Icon(Icons.Rounded.Menu, contentDescription = "Chats") }
        Spacer(Modifier.weight(1f))
        Text(
            title,
            Modifier.padding(horizontal = 12.dp),
            style = MaterialTheme.typography.titleMedium,
            fontWeight = FontWeight.SemiBold,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
        Spacer(Modifier.weight(1f))
        Spacer(Modifier.width(48.dp))
    }
}

@Composable
private fun Greeting() {
    var shown by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) { shown = true }
    AnimatedVisibility(
        shown,
        enter = fadeIn(MaterialTheme.motionScheme.slowEffectsSpec()) +
            slideInVertically(MaterialTheme.motionScheme.slowSpatialSpec()) { it / 3 },
    ) {
        Column(horizontalAlignment = Alignment.CenterHorizontally) {
            ShieldMark(Modifier.size(44.dp))
            Spacer(Modifier.height(16.dp))
            Text(
                "What should SHIELD do?",
                style = MaterialTheme.typography.headlineMedium.copy(fontSize = 28.sp),
                color = MaterialTheme.colorScheme.onBackground,
            )
        }
    }
}

@Composable
fun ShieldMark(modifier: Modifier = Modifier, color: Color = MaterialTheme.colorScheme.primary) {
    Canvas(modifier) {
        val w = size.width
        val h = size.height
        val p = Path().apply {
            moveTo(w * 0.5f, 0f)
            lineTo(w * 0.93f, h * 0.15f)
            quadraticTo(w * 0.98f, h * 0.17f, w * 0.98f, h * 0.22f)
            lineTo(w * 0.98f, h * 0.46f)
            cubicTo(w * 0.98f, h * 0.72f, w * 0.78f, h * 0.9f, w * 0.52f, h * 0.995f)
            quadraticTo(w * 0.5f, h * 1.0f, w * 0.48f, h * 0.995f)
            cubicTo(w * 0.22f, h * 0.9f, w * 0.02f, h * 0.72f, w * 0.02f, h * 0.46f)
            lineTo(w * 0.02f, h * 0.22f)
            quadraticTo(w * 0.02f, h * 0.17f, w * 0.07f, h * 0.15f)
            close()
        }
        drawPath(p, color)
    }
}

@Composable
private fun ConnectionChip(conn: ConnState, onClick: () -> Unit) {
    val scheme = MaterialTheme.colorScheme
    val shape = RoundedCornerShape(50)
    val (dot, label) = when (conn) {
        is ConnState.Connected -> Color(0xFF2E9E5B) to "Connected · ${conn.welcome.pc.name}"
        is ConnState.Connecting -> scheme.tertiary to "Connecting…"
        is ConnState.Offline -> scheme.outline to "${conn.reason} · tap to retry"
        is ConnState.Refused -> scheme.error to conn.message
        ConnState.Unpaired -> scheme.outline to "Not paired"
    }
    PressScale { interaction ->
        Surface(
            onClick = onClick,
            shape = shape,
            color = LocalShieldColors.current.card,
            interactionSource = interaction,
            modifier = Modifier.padding(vertical = 4.dp).lifted(shape, 6.dp),
        ) {
            Row(Modifier.padding(horizontal = 16.dp, vertical = 10.dp), verticalAlignment = Alignment.CenterVertically) {
                Box(Modifier.size(8.dp).background(dot, CircleShape))
                Spacer(Modifier.width(10.dp))
                Text(label, style = MaterialTheme.typography.labelLarge, color = scheme.onSurface, maxLines = 2)
            }
        }
    }
}

@Composable
private fun Suggestions(onPick: (String) -> Unit) {
    val items = listOf(
        "What's taking the most space on my D drive?",
        "Summarize what changed in my SHIELD repo today",
        "Search the web for the latest llama.cpp release",
    )
    Column(verticalArrangement = Arrangement.spacedBy(10.dp), modifier = Modifier.fillMaxWidth()) {
        items.forEach { s ->
            val shape = RoundedCornerShape(20.dp)
            PressScale { interaction ->
                Surface(
                    onClick = { onPick(s) },
                    shape = shape,
                    color = LocalShieldColors.current.card,
                    interactionSource = interaction,
                    modifier = Modifier.fillMaxWidth().lifted(shape, 6.dp),
                ) {
                    Text(
                        s,
                        Modifier.padding(horizontal = 18.dp, vertical = 14.dp),
                        style = MaterialTheme.typography.bodyLarge,
                        color = MaterialTheme.colorScheme.onSurface,
                    )
                }
            }
        }
    }
}

/**
 * Springs from Liquid Glass UI (liquidglass.onemorethink.dev): `omega` is
 * speed in rad/s, `zeta` the damping ratio (under 1 bounces). Compose wants
 * stiffness, which is omega squared.
 */
private fun <T> glassSpring(omega: Float, zeta: Float) = spring<T>(dampingRatio = zeta, stiffness = omega * omega)

/** The pill drawn inside the composer's fixed box: [side] in from each end, [top] down from its top. */
private class PillShape(private val side: Float, private val top: Float) : Shape {
    override fun createOutline(size: Size, layoutDirection: LayoutDirection, density: Density): Outline {
        val h = size.height - top
        return Outline.Rounded(RoundRect(side, top, size.width - side, size.height, CornerRadius(h / 2, h / 2)))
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
    val keyboard = WindowInsets.isImeVisible
    val across = remember { Animatable(if (keyboard) 1f else 0f) }
    val down = remember { Animatable(if (keyboard) 1f else 0f) }
    LaunchedEffect(keyboard) {
        val to = if (keyboard) 1f else 0f
        launch { across.animateTo(to, glassSpring(15f, 0.45f)) }
        down.animateTo(to, glassSpring(11f, 0.4f))
    }
    // Rest: 14 dp in from the box's ends and 60 dp tall. Keyboard: 6 dp in, 50 dp tall.
    val restSide = 14.dp
    val tuck = 8.dp
    val lift = 10.dp
    Box(
        Modifier.fillMaxWidth().padding(start = 4.dp, end = 4.dp, bottom = 8.dp),
    ) {
        Box(
            Modifier.matchParentSize().graphicsLayer {
                shape = PillShape(
                    side = (restSide - tuck * across.value).toPx(),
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
                    .padding(top = 4.dp)
                    .heightIn(min = 60.dp)
                    .padding(horizontal = restSide + 8.dp, vertical = 6.dp)
                    .graphicsLayer { translationY = (lift / 2 * down.value).toPx() },
                verticalAlignment = Alignment.CenterVertically,
            ) {
                // Each button follows its end of the pill out and shrinks a little
                val edge = Modifier.graphicsLayer {
                    val s = 1f - 0.14f * down.value
                    scaleX = s
                    scaleY = s
                }
                IconButton(
                    onClick = {},
                    enabled = false,
                    modifier = Modifier.size(44.dp).graphicsLayer { translationX = -(tuck * across.value).toPx() }.then(edge),
                ) {
                    Icon(Icons.Rounded.Add, contentDescription = "Add (coming later)")
                }
                val type = MaterialTheme.typography.bodyLarge
                BasicTextField(
                    value = text,
                    onValueChange = onText,
                    modifier = Modifier.weight(1f).padding(horizontal = 6.dp, vertical = 8.dp),
                    textStyle = type.copy(color = scheme.onSurface),
                    cursorBrush = SolidColor(scheme.primary),
                    maxLines = 6,
                    decorationBox = { field ->
                        Box(contentAlignment = Alignment.CenterStart) {
                            if (text.isEmpty()) Text("Ask SHIELD", style = type, color = scheme.onSurfaceVariant)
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
        glassSpring(16f, 0.6f),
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
    Canvas(modifier.fillMaxWidth().height(320.dp)) {
        drawRect(
            Brush.radialGradient(
                listOf(glow.copy(alpha = glow.alpha * breath), Color.Transparent),
                center = Offset(size.width / 2, size.height * 1.15f),
                radius = size.width * 0.95f,
            ),
        )
    }
}
