package dev.shield.android.ui.home

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.animation.core.RepeatMode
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
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowForward
import androidx.compose.material.icons.rounded.Add
import androidx.compose.material.icons.rounded.KeyboardArrowDown
import androidx.compose.material.icons.rounded.Menu
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextField
import androidx.compose.material3.TextFieldDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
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
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import dev.shield.android.ui.theme.LocalShieldColors
import dev.shield.android.ui.theme.lifted

/**
 * Home, as in the v3 mockup: a centered greeting, the connection chip, three
 * suggestions and a floating composer over a soft glow. Not wired to the
 * desktop yet; pairing (tracker 3.1) comes with the gateway.
 */
@Composable
fun HomeScreen() {
    var draft by remember { mutableStateOf("") }
    var notice by remember { mutableStateOf<String?>(null) }
    val scheme = MaterialTheme.colorScheme

    Surface(Modifier.fillMaxSize(), color = scheme.background) {
    Box(Modifier.fillMaxSize()) {
        BottomGlow(Modifier.align(Alignment.BottomCenter))

        Column(Modifier.fillMaxSize().statusBarsPadding().navigationBarsPadding().imePadding()) {
            TopBar()
            Column(
                Modifier.weight(1f).fillMaxWidth().padding(horizontal = 24.dp),
                verticalArrangement = Arrangement.Center,
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                Greeting()
                Spacer(Modifier.height(20.dp))
                ConnectionChip(onClick = { notice = "Pairing with your PC arrives with the desktop gateway." })
                Spacer(Modifier.height(28.dp))
                Suggestions(onPick = { draft = it })
                AnimatedVisibility(notice != null) {
                    Text(
                        notice.orEmpty(),
                        Modifier.padding(top = 20.dp),
                        color = scheme.onSurfaceVariant,
                        style = MaterialTheme.typography.bodyMedium,
                    )
                }
            }
            Composer(
                text = draft,
                onText = { draft = it },
                onSend = {
                    notice = "Not connected yet. Chat starts working once the phone is paired with SHIELD on your PC."
                    draft = ""
                },
            )
        }
    }
    }
}

@Composable
private fun TopBar() {
    Row(
        Modifier.fillMaxWidth().padding(horizontal = 8.dp, vertical = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        IconButton(onClick = {}) { Icon(Icons.Rounded.Menu, contentDescription = "Chats") }
        Spacer(Modifier.weight(1f))
        Row(
            Modifier.clickable(onClick = {}).padding(horizontal = 12.dp, vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text("SHIELD", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold)
            Icon(Icons.Rounded.KeyboardArrowDown, contentDescription = "Choose model", Modifier.size(20.dp))
        }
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
private fun ConnectionChip(onClick: () -> Unit) {
    val scheme = MaterialTheme.colorScheme
    val shape = RoundedCornerShape(50)
    PressScale { interaction ->
        Surface(
            onClick = onClick,
            shape = shape,
            color = LocalShieldColors.current.card,
            interactionSource = interaction,
            modifier = Modifier.lifted(shape, 6.dp),
        ) {
            Row(Modifier.padding(horizontal = 16.dp, vertical = 10.dp), verticalAlignment = Alignment.CenterVertically) {
                Box(Modifier.size(8.dp).background(scheme.outline, CircleShape))
                Spacer(Modifier.width(10.dp))
                Text("Not paired · Pair with your PC", style = MaterialTheme.typography.labelLarge, color = scheme.onSurface)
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

@Composable
private fun Composer(text: String, onText: (String) -> Unit, onSend: () -> Unit) {
    val scheme = MaterialTheme.colorScheme
    val shape = RoundedCornerShape(32.dp)
    val haptics = LocalHapticFeedback.current
    Surface(
        shape = shape,
        color = LocalShieldColors.current.card,
        modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 10.dp).lifted(shape, 12.dp),
    ) {
        Row(Modifier.padding(6.dp), verticalAlignment = Alignment.CenterVertically) {
            IconButton(onClick = {}) { Icon(Icons.Rounded.Add, contentDescription = "Add") }
            TextField(
                value = text,
                onValueChange = onText,
                placeholder = { Text("Ask SHIELD") },
                modifier = Modifier.weight(1f),
                maxLines = 6,
                colors = TextFieldDefaults.colors(
                    focusedContainerColor = Color.Transparent,
                    unfocusedContainerColor = Color.Transparent,
                    focusedIndicatorColor = Color.Transparent,
                    unfocusedIndicatorColor = Color.Transparent,
                ),
            )
            val canSend = text.isNotBlank()
            val sendScale by animateFloatAsState(
                if (canSend) 1f else 0.85f,
                MaterialTheme.motionScheme.fastSpatialSpec(),
                label = "send",
            )
            PressScale { interaction ->
                Surface(
                    onClick = {
                        haptics.performHapticFeedback(HapticFeedbackType.Confirm)
                        onSend()
                    },
                    enabled = canSend,
                    shape = CircleShape,
                    color = if (canSend) scheme.primary else scheme.surfaceContainer,
                    contentColor = if (canSend) scheme.onPrimary else scheme.onSurfaceVariant,
                    interactionSource = interaction,
                    modifier = Modifier.size(48.dp).scale(sendScale),
                ) {
                    Box(contentAlignment = Alignment.Center) {
                        Icon(Icons.AutoMirrored.Rounded.ArrowForward, contentDescription = "Send")
                    }
                }
            }
        }
    }
}

/** Springy squish on press, from the Expressive motion scheme. */
@Composable
private fun PressScale(content: @Composable (MutableInteractionSource) -> Unit) {
    val interaction = remember { MutableInteractionSource() }
    val pressed by interaction.collectIsPressedAsState()
    val scale by animateFloatAsState(
        if (pressed) 0.94f else 1f,
        MaterialTheme.motionScheme.fastSpatialSpec(),
        label = "press",
    )
    Box(Modifier.scale(scale)) { content(interaction) }
}

/** The wallpaper-colored glow; breathes slowly. Calm at rest. */
@Composable
private fun BottomGlow(modifier: Modifier = Modifier) {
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
