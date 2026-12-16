package dev.shield.android.ui.home

import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.MutableTransitionState
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Check
import androidx.compose.material.icons.rounded.Cloud
import androidx.compose.material.icons.rounded.KeyboardArrowDown
import androidx.compose.material.icons.rounded.Memory
import androidx.compose.material3.Button
import dev.shield.android.ui.theme.Loading
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Popup
import androidx.compose.ui.window.PopupProperties
import dev.shield.android.chat.EngineState
import dev.shield.android.chat.ModelPanel
import dev.shield.android.chat.PhonePanel
import dev.shield.android.local.FileState
import dev.shield.android.local.PhoneModel
import dev.shield.android.protocol.ModelInfo
import dev.shield.android.protocol.ModelLoadState
import dev.shield.android.ui.theme.BlurBehind
import dev.shield.android.ui.theme.Glass
import dev.shield.android.ui.theme.LocalShieldColors
import dev.shield.android.ui.theme.glassFold
import dev.shield.android.ui.theme.glassTurn
import dev.shield.android.ui.theme.glassUnfold
import dev.shield.android.ui.theme.lifted

/** What the phone side of the picker can do */
class PhoneActions(
    val download: (PhoneModel) -> Unit,
    /** null: back to the PC's model */
    val use: (PhoneModel?) -> Unit,
    val cancel: (PhoneModel) -> Unit,
    val delete: (PhoneModel) -> Unit,
)

/** The choice the card asks about before acting */
private sealed interface Ask {
    data class Load(val model: ModelInfo) : Ask
    data class Download(val model: PhoneModel) : Ask
    data class Delete(val model: PhoneModel) : Ask
}

/**
 * The model's name as the top bar's title, with a small chevron. Tapping it
 * opens a card of the PC's models right under it, as Gemini's model picker
 * does, and the models that run on the phone itself. Loading a PC model
 * asks first, because it takes the PC's GPU, which other projects share; so
 * does downloading a phone model, which is gigabytes.
 */
@Composable
fun ModelPicker(
    panel: ModelPanel,
    connected: Boolean,
    busy: Boolean,
    pcName: String?,
    onOpen: () -> Unit,
    onLoad: (ModelInfo) -> Unit,
    phone: PhonePanel,
    phoneActions: PhoneActions,
    modifier: Modifier = Modifier,
    /** Bumped from outside (the no-model card) to open the card */
    openRequests: Int = 0,
) {
    var open by remember { mutableStateOf(false) }
    LaunchedEffect(openRequests) {
        if (openRequests > 0 && !open) {
            open = true
            onOpen()
        }
    }
    val scheme = MaterialTheme.colorScheme
    val onPhone = phone.model
    val loading = if (onPhone != null) {
        phone.engine == EngineState.Loading || phone.file(onPhone) is FileState.Downloading
    } else panel.state == ModelLoadState.Loading
    val title = when {
        onPhone != null -> onPhone.name
        !connected -> "SHIELD"
        loading -> panel.current?.name ?: "Loading a model"
        else -> panel.current?.name ?: "No model loaded"
    }
    val turn by animateFloatAsState(if (open) 180f else 0f, Glass.press(), label = "chevron")
    Box(modifier) {
        Row(
            Modifier
                .clip(RoundedCornerShape(50))
                .clickable {
                    open = !open
                    if (open) onOpen()
                }
                .padding(start = 14.dp, end = 8.dp, top = 8.dp, bottom = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            if (loading) {
                Loading(20.dp)
                Spacer(Modifier.width(8.dp))
            }
            Text(
                title,
                Modifier.widthIn(max = 220.dp),
                style = MaterialTheme.typography.titleMedium,
                fontWeight = FontWeight.SemiBold,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            Icon(
                Icons.Rounded.KeyboardArrowDown,
                contentDescription = "Change model",
                Modifier.size(20.dp).graphicsLayer { rotationZ = turn },
                tint = scheme.onSurfaceVariant,
            )
        }
        val close = { open = false }
        ModelCard(
            open, panel, connected, busy, pcName, phone,
            onLoad = { close(); phoneActions.use(null); onLoad(it) },
            phoneActions = PhoneActions(
                // Chats move to it once it's there, unless the PC has a model ready
                download = {
                    close()
                    phoneActions.download(it)
                    if (!connected || panel.current == null) phoneActions.use(it)
                },
                use = { close(); phoneActions.use(it) },
                cancel = phoneActions.cancel,
                delete = phoneActions.delete,
            ),
            onDismiss = close,
        )
    }
}

@Composable
private fun ModelCard(
    open: Boolean,
    panel: ModelPanel,
    connected: Boolean,
    busy: Boolean,
    pcName: String?,
    phone: PhonePanel,
    onLoad: (ModelInfo) -> Unit,
    phoneActions: PhoneActions,
    onDismiss: () -> Unit,
) {
    // The screen behind goes soft while the card is open
    BlurBehind(open)
    val shown = remember { MutableTransitionState(false) }
    shown.targetState = open
    if (!shown.currentState && !shown.targetState) return
    // The choice waiting for a yes; cleared whenever the card opens afresh
    var asking by remember { mutableStateOf<Ask?>(null) }
    LaunchedEffect(open) { if (open) asking = null }
    val below = with(LocalDensity.current) { IntOffset(0, 48.dp.roundToPx()) }
    Popup(
        alignment = Alignment.TopCenter,
        offset = below,
        onDismissRequest = onDismiss,
        properties = PopupProperties(focusable = true),
    ) {
        val top = TransformOrigin(0.5f, 0f)
        AnimatedVisibility(visibleState = shown, enter = glassUnfold(top), exit = glassFold(top)) {
            val shape = RoundedCornerShape(28.dp)
            Surface(
                shape = shape,
                color = LocalShieldColors.current.card,
                modifier = Modifier.padding(bottom = 16.dp).width(320.dp).lifted(shape, 16.dp),
            ) {
                // The list turns into the question like a page, and back
                AnimatedContent(asking, transitionSpec = { glassTurn() }, label = "model card") { choice ->
                    when (choice) {
                        null -> Column(Modifier.heightIn(max = 520.dp).verticalScroll(rememberScrollState())) {
                            if (connected) {
                                ModelList(
                                    panel, busy, pcName,
                                    // Back from the phone to the model the PC has loaded: no reload
                                    onPhone = phone.active != null,
                                    onPick = { asking = Ask.Load(it) },
                                    onBack = { phoneActions.use(null) },
                                )
                            } else if (pcName != null) {
                                Text(
                                    "Can't reach $pcName, so its models aren't listed.",
                                    Modifier.padding(start = 20.dp, end = 20.dp, top = 16.dp, bottom = 6.dp),
                                    style = MaterialTheme.typography.bodyMedium,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                            }
                            PhoneSection(
                                phone, busy,
                                onDownload = { asking = Ask.Download(it) },
                                onUse = phoneActions.use,
                                onCancel = phoneActions.cancel,
                                onDelete = { asking = Ask.Delete(it) },
                            )
                            Spacer(Modifier.size(10.dp))
                        }
                        is Ask.Load -> Confirm(
                            choice.model, panel.current?.takeIf { panel.state == ModelLoadState.Loaded }, pcName,
                            onCancel = { asking = null }, onConfirm = { onLoad(choice.model) },
                        )
                        is Ask.Download -> DownloadConfirm(
                            choice.model,
                            onCancel = { asking = null },
                            onConfirm = { phoneActions.download(choice.model) },
                        )
                        is Ask.Delete -> DeleteConfirm(
                            choice.model,
                            // Deleting the model in use goes back to the PC, unless there's none
                            deleteText(choice.model, phone, paired = !phone.phoneOnly),
                            onCancel = { asking = null },
                            onConfirm = {
                                phoneActions.delete(choice.model)
                                asking = null
                            },
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun ModelList(
    panel: ModelPanel,
    busy: Boolean,
    pcName: String?,
    onPhone: Boolean,
    onPick: (ModelInfo) -> Unit,
    onBack: () -> Unit,
) {
    val scheme = MaterialTheme.colorScheme
    val loading = panel.state == ModelLoadState.Loading
    Column(Modifier.padding(top = 10.dp, bottom = 4.dp)) {
        Text(
            if (pcName != null) "Models on $pcName" else "Models on your PC",
            Modifier.padding(horizontal = 20.dp, vertical = 6.dp),
            style = MaterialTheme.typography.labelLarge,
            color = scheme.onSurfaceVariant,
        )
        panel.error?.let {
            Text(
                it,
                Modifier.padding(horizontal = 20.dp, vertical = 4.dp),
                style = MaterialTheme.typography.bodyMedium,
                color = scheme.error,
            )
        }
        val choices = panel.choices
        when {
            choices == null -> Box(Modifier.fillMaxWidth().padding(24.dp), contentAlignment = Alignment.Center) {
                Loading(40.dp)
            }
            choices.isEmpty() -> Text(
                "No models installed. Download one in SHIELD on the desktop.",
                Modifier.padding(horizontal = 20.dp, vertical = 10.dp),
                style = MaterialTheme.typography.bodyMedium,
                color = scheme.onSurfaceVariant,
            )
            else -> Column {
                for (m in choices) {
                    val loaded = m.id == panel.current?.id
                    val inUse = loaded && !onPhone
                    val enabled = !inUse && !busy && !loading
                    ModelRow(
                        m,
                        trailing = when {
                            loaded && loading -> Trailing.Loading
                            inUse -> Trailing.InUse
                            else -> Trailing.None
                        },
                        enabled = enabled,
                        onClick = { if (loaded) onBack() else onPick(m) },
                    )
                }
            }
        }
        if (busy && !loading) {
            Text(
                "Switch when the reply is done.",
                Modifier.padding(horizontal = 20.dp, vertical = 6.dp),
                style = MaterialTheme.typography.bodySmall,
                color = scheme.outline,
            )
        }
    }
}

private enum class Trailing { None, InUse, Loading }

@Composable
private fun ModelRow(m: ModelInfo, trailing: Trailing, enabled: Boolean, onClick: () -> Unit) {
    val scheme = MaterialTheme.colorScheme
    Row(
        Modifier
            .fillMaxWidth()
            .clickable(enabled = enabled, onClick = onClick)
            .padding(horizontal = 20.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        RowBadge(if (m.remote == true) Icons.Rounded.Cloud else Icons.Rounded.Memory, trailing != Trailing.None)
        Spacer(Modifier.width(14.dp))
        Column(Modifier.weight(1f)) {
            Text(m.name, style = MaterialTheme.typography.titleMedium, color = scheme.onSurface, maxLines = 1, overflow = TextOverflow.Ellipsis)
            detail(m, trailing)?.let {
                Text(it, style = MaterialTheme.typography.bodyMedium, color = scheme.onSurfaceVariant, maxLines = 1)
            }
        }
        when (trailing) {
            Trailing.InUse -> Icon(Icons.Rounded.Check, "In use", tint = scheme.primary)
            Trailing.Loading -> Loading(26.dp)
            Trailing.None -> {}
        }
    }
}

private fun detail(m: ModelInfo, trailing: Trailing): String? {
    val parts = buildList {
        if (trailing == Trailing.Loading) add("Loading…")
        if (m.remote == true) add("Hosted") else m.sizeBytes?.let { add("%.1f GB".format(it / 1e9)) }
        if (m.fitsInGpu == true) add("fits in the GPU")
    }
    return parts.joinToString(" · ").ifEmpty { null }
}

@Composable
private fun Confirm(choice: ModelInfo, current: ModelInfo?, pcName: String?, onCancel: () -> Unit, onConfirm: () -> Unit) {
    val scheme = MaterialTheme.colorScheme
    val pc = pcName ?: "your PC"
    Column(Modifier.padding(start = 24.dp, end = 16.dp, top = 20.dp, bottom = 12.dp)) {
        Text("Load ${choice.name}?", style = MaterialTheme.typography.titleLarge, color = scheme.onSurface)
        Spacer(Modifier.size(10.dp))
        Text(
            if (choice.remote == true) {
                "It runs at its provider, so your messages leave $pc."
            } else {
                (current?.let { "${it.name} is unloaded, then this one loads on $pc. " } ?: "This loads on $pc. ") +
                    "It takes the GPU and memory, which other apps on the PC share."
            },
            style = MaterialTheme.typography.bodyMedium,
            color = scheme.onSurfaceVariant,
        )
        Spacer(Modifier.size(16.dp))
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
            TextButton(onClick = onCancel) { Text("Cancel") }
            Spacer(Modifier.width(8.dp))
            Button(onClick = onConfirm) { Text("Load") }
        }
    }
}
