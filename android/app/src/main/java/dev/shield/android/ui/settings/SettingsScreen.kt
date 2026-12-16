package dev.shield.android.ui.settings

import dev.shield.android.ui.home.ApprovalModes
import androidx.compose.ui.graphics.Color
import dev.shield.android.ui.theme.BlurBehind
import dev.shield.android.ui.theme.Glass
import dev.shield.android.protocol.PermissionMode
import androidx.compose.material3.RadioButton
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.selection.selectable
import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.animateColorAsState
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.LinkOff
import androidx.compose.material.icons.rounded.Computer
import androidx.compose.material.icons.rounded.QrCode2
import dev.shield.android.chat.InvitePanel
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import dev.shield.android.chat.PhonePanel
import dev.shield.android.chat.SettingsPanel
import dev.shield.android.local.PhoneModel
import dev.shield.android.data.ConnState
import dev.shield.android.data.Pairing
import dev.shield.android.ui.home.statusColor
import dev.shield.android.ui.home.statusText
import dev.shield.android.ui.theme.LocalShieldColors
import dev.shield.android.ui.theme.glassPartIn
import dev.shield.android.ui.theme.glassPartOut
import dev.shield.android.ui.theme.lifted
import dev.shield.android.ui.theme.IconBadge
import dev.shield.android.ui.theme.RoundIconButton
import dev.shield.android.ui.home.BottomGlow
import androidx.compose.ui.text.font.FontWeight

/**
 * The phone's settings. Chat sharing and the default tool approvals for
 * new chats are the desktop's own settings: changing them here changes them
 * there. Each chat's own approvals are in the composer.
 */
@Composable
fun SettingsScreen(
    conn: ConnState,
    pairing: Pairing?,
    settings: SettingsPanel,
    onSyncChats: (Boolean) -> Unit,
    onDefaultMode: (PermissionMode) -> Unit,
    onDismissError: () -> Unit,
    onUnpair: () -> Unit,
    invite: InvitePanel,
    onInvite: () -> Unit,
    onCloseInvite: () -> Unit,
    onBack: () -> Unit,
    phone: PhonePanel = PhonePanel(),
    onDeletePhoneModel: (PhoneModel) -> Unit = {},
    onPairPc: () -> Unit = {},
) {
    BackHandler(onBack = onBack)
    val scheme = MaterialTheme.colorScheme
    val values = settings.values
    val live = values != null && conn is ConnState.Connected
    var confirmUnpair by rememberSaveable { mutableStateOf(false) }

    Surface(Modifier.fillMaxSize(), color = scheme.background) {
        Box(Modifier.fillMaxSize()) {
        // The same wallpaper glow as home, so Settings reads as part of it
        BottomGlow(Modifier.align(Alignment.BottomCenter))
        Column(Modifier.fillMaxSize().statusBarsPadding().navigationBarsPadding()) {
            // Round lifted Back at the left, the title centred like the model title on home
            Box(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp)) {
                RoundIconButton(
                    Icons.AutoMirrored.Rounded.ArrowBack,
                    "Back",
                    onBack,
                    Modifier.align(Alignment.CenterStart),
                    size = 44.dp,
                )
                Text(
                    "Settings",
                    Modifier.align(Alignment.Center),
                    style = MaterialTheme.typography.titleLarge,
                    fontWeight = FontWeight.SemiBold,
                )
            }
            Column(
                Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 16.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                if (pairing == null) {
                    // SHIELD on the phone alone: nothing of a PC's to set
                    Section("Your PC")
                    PairPcCard(onPairPc)
                    PhoneModelsSection(phone, paired = false, onDeletePhoneModel)
                    return@Column
                }
                Section("This PC")
                PcCard(conn, pairing)
                Card(Modifier.alpha(if (conn is ConnState.Connected) 1f else 0.5f)) {
                    Row(
                        Modifier.fillMaxWidth()
                            .clickable(enabled = conn is ConnState.Connected, onClick = onInvite)
                            .padding(horizontal = 20.dp, vertical = 16.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        IconBadge(Icons.Rounded.QrCode2, scheme.secondaryContainer, scheme.onSecondaryContainer)
                        Spacer(Modifier.width(16.dp))
                        Column(Modifier.weight(1f)) {
                            Text("Pair another device", style = MaterialTheme.typography.bodyLarge)
                            Text(
                                "Show a code your tablet or another phone can scan",
                                style = MaterialTheme.typography.bodySmall,
                                color = scheme.onSurfaceVariant,
                            )
                        }
                    }
                }

                AnimatedVisibility(settings.error != null, enter = glassPartIn(), exit = glassPartOut()) {
                    ErrorLine(settings.error.orEmpty(), onDismissError)
                }
                AnimatedVisibility(!live, enter = glassPartIn(), exit = glassPartOut()) {
                    Text(
                        "Connect to the PC to change this. It's the desktop's own setting.",
                        Modifier.padding(horizontal = 8.dp, vertical = 4.dp),
                        style = MaterialTheme.typography.bodySmall,
                        color = scheme.onSurfaceVariant,
                    )
                }

                Section("Chats")
                Card(Modifier.alpha(if (live) 1f else 0.5f)) {
                    val on = values?.syncChats ?: true
                    Row(
                        Modifier.fillMaxWidth()
                            .toggleable(on, enabled = live, role = Role.Switch, onValueChange = onSyncChats)
                            .padding(horizontal = 20.dp, vertical = 16.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Column(Modifier.weight(1f)) {
                            Text("Share chats with the desktop", style = MaterialTheme.typography.bodyLarge)
                            Text(
                                if (on) "The phone and the desktop see the same chats" else "Each keeps its own chats",
                                style = MaterialTheme.typography.bodySmall,
                                color = scheme.onSurfaceVariant,
                            )
                        }
                        Spacer(Modifier.width(12.dp))
                        Switch(on, onCheckedChange = null, enabled = live)
                    }
                }

                Section("Tool approvals for new chats")
                Card(Modifier.alpha(if (live) 1f else 0.5f)) {
                    Column(Modifier.padding(6.dp).selectableGroup()) {
                        val current = values?.permissionMode ?: PermissionMode.Ask
                        ApprovalModes.forEach { m ->
                            val selected = m.mode == current
                            val bg by animateColorAsState(
                                if (selected) scheme.secondaryContainer else Color.Transparent,
                                Glass.fade(),
                                label = "default mode",
                            )
                            Row(
                                Modifier.fillMaxWidth()
                                    .clip(RoundedCornerShape(18.dp))
                                    .background(bg)
                                    .selectable(selected, enabled = live, role = Role.RadioButton) { onDefaultMode(m.mode) }
                                    .padding(horizontal = 14.dp, vertical = 10.dp),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Icon(m.icon, null, tint = scheme.onSurfaceVariant)
                                Spacer(Modifier.width(14.dp))
                                Column(Modifier.weight(1f)) {
                                    Text(m.label, style = MaterialTheme.typography.bodyLarge)
                                    Text(m.detail, style = MaterialTheme.typography.bodySmall, color = scheme.onSurfaceVariant)
                                }
                                RadioButton(selected, onClick = null, enabled = live)
                            }
                        }
                    }
                }
                Text(
                    "Each chat keeps its own, changed from the button next to the message box. Shared with the desktop.",
                    Modifier.padding(start = 8.dp, end = 8.dp, top = 8.dp),
                    style = MaterialTheme.typography.bodySmall,
                    color = scheme.onSurfaceVariant,
                )

                PhoneModelsSection(phone, paired = true, onDeletePhoneModel)

                Spacer(Modifier.height(16.dp))
                Card {
                    Row(
                        Modifier.fillMaxWidth().clickable { confirmUnpair = true }.padding(horizontal = 20.dp, vertical = 16.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        IconBadge(Icons.Rounded.LinkOff, scheme.errorContainer, scheme.onErrorContainer)
                        Spacer(Modifier.width(16.dp))
                        Text("Unpair this phone", color = scheme.error, style = MaterialTheme.typography.bodyLarge)
                    }
                }
                Spacer(Modifier.height(24.dp))
            }
        }
        }
    }

    if (invite.open) InviteSheet(invite, onNewCode = onInvite, onClose = onCloseInvite)

    if (confirmUnpair) {
        BlurBehind()
        val pc = pairing?.pcName ?: "this PC"
        AlertDialog(
            onDismissRequest = { confirmUnpair = false },
            title = { Text("Unpair this phone?") },
            text = { Text("SHIELD on this phone forgets $pc. To use it again, scan a new pairing code from the desktop (Settings, Phone) or from another paired device.") },
            confirmButton = {
                TextButton(onClick = { confirmUnpair = false; onUnpair() }) { Text("Unpair", color = scheme.error) }
            },
            dismissButton = { TextButton(onClick = { confirmUnpair = false }) { Text("Cancel") } },
        )
    }
}

@Composable
internal fun Section(title: String) {
    Text(
        title,
        Modifier.padding(start = 12.dp, top = 14.dp, bottom = 2.dp),
        style = MaterialTheme.typography.labelLarge,
        fontWeight = FontWeight.SemiBold,
        color = MaterialTheme.colorScheme.primary,
    )
}

@Composable
internal fun Card(modifier: Modifier = Modifier, content: @Composable () -> Unit) {
    val shape = RoundedCornerShape(24.dp)
    Box(
        modifier.fillMaxWidth().lifted(shape, 6.dp).clip(shape).background(LocalShieldColors.current.card),
    ) { content() }
}

@Composable
private fun PcCard(conn: ConnState, pairing: Pairing?) {
    val scheme = MaterialTheme.colorScheme
    val dot by animateColorAsState(statusColor(conn), label = "pc dot")
    Card {
        Column(Modifier.padding(20.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                IconBadge(Icons.Rounded.Computer, scheme.primaryContainer, scheme.onPrimaryContainer)
                Spacer(Modifier.width(16.dp))
                Column(Modifier.weight(1f)) {
                    Text(pairing?.pcName ?: "No PC", style = MaterialTheme.typography.titleMedium)
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Box(Modifier.size(8.dp).clip(CircleShape).background(dot))
                        Spacer(Modifier.width(6.dp))
                        Text(statusText(conn, pairing), style = MaterialTheme.typography.bodySmall, color = scheme.onSurfaceVariant)
                    }
                }
            }
            if (pairing != null) {
                Spacer(Modifier.height(12.dp))
                Detail("Home network", pairing.host)
                pairing.altHost?.let { Detail("Tailscale", it) }
                (conn as? ConnState.Connected)?.let { Detail("SHIELD on the PC", it.welcome.pc.appVersion) }
            }
        }
    }
}

@Composable
private fun Detail(label: String, value: String) {
    Row(Modifier.fillMaxWidth().padding(top = 4.dp)) {
        Text(label, Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        Text(value, style = MaterialTheme.typography.bodyMedium)
    }
}

@Composable
private fun ErrorLine(message: String, onDismiss: () -> Unit) {
    val scheme = MaterialTheme.colorScheme
    Row(
        Modifier.fillMaxWidth().clip(RoundedCornerShape(16.dp)).background(scheme.errorContainer).padding(start = 16.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(message, Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium, color = scheme.onErrorContainer)
        IconButton(onClick = onDismiss) { Icon(Icons.Rounded.Close, "Dismiss", tint = scheme.onErrorContainer) }
    }
}
