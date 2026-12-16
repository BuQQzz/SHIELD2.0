package dev.shield.android

import dev.shield.android.ui.intro.Intro
import androidx.compose.runtime.setValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.animation.AnimatedContent
import dev.shield.android.ui.theme.glassTurn
import android.content.Intent
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTagsAsResourceId
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.viewModels
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import dev.shield.android.chat.ShieldViewModel
import dev.shield.android.chat.TurnNotifier
import dev.shield.android.data.ConnState
import dev.shield.android.ui.home.HomeScreen
import dev.shield.android.ui.pair.PairScreen
import dev.shield.android.ui.theme.BackdropRoot
import dev.shield.android.ui.theme.ShieldTheme

private enum class Screen { Intro, Pair, Home }

class MainActivity : ComponentActivity() {
    private val vm: ShieldViewModel by viewModels()

    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)
        if (savedInstanceState == null) handleLink(intent)
        setContent {
            ShieldTheme {
                // Test tags double as view ids, for the :benchmark module's UiAutomator.
                // The root goes soft behind whatever opens in front of it.
                BackdropRoot(Modifier.semantics { testTagsAsResourceId = true }) {
                    val pairing by vm.pairing.collectAsState()
                    val conn by vm.conn.collectAsState()
                    val refused = conn as? ConnState.Refused
                    val phone by vm.phonePanel.collectAsState()
                    // The intro plays once per launch; then pairing or home, each
                    // giving way to the next as a page turn
                    var intro by rememberSaveable { mutableStateOf(true) }
                    // Or no PC at all: chats on the phone's own model
                    val paired = (pairing != null && refused == null) || phone.phoneOnly
                    val screen = when {
                        intro -> Screen.Intro
                        paired -> Screen.Home
                        else -> Screen.Pair
                    }
                    AnimatedContent(screen, transitionSpec = { glassTurn() }, label = "screen") { s ->
                        when (s) {
                            Screen.Intro -> Intro(onDone = { intro = false })
                            Screen.Home -> HomeScreen(vm)
                            Screen.Pair -> PairScreen(onLink = vm::pair, refused = refused, pcName = pairing?.pcName, onPhoneOnly = vm::usePhoneOnly)
                        }
                    }
                }
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        handleLink(intent)
    }

    override fun onStart() {
        super.onStart()
        vm.setForeground(true)
    }

    override fun onStop() {
        vm.setForeground(false)
        super.onStop()
    }

    override fun onResume() {
        super.onResume()
        vm.reconnect() // back from the background: don't wait for the next retry
    }

    private fun handleLink(intent: Intent?) {
        if (intent?.action == TurnNotifier.ACTION_OPEN_CHAT) {
            vm.openFromNotification(intent.getStringExtra(TurnNotifier.EXTRA_CHAT_ID))
            return
        }
        val data = intent?.data ?: return
        if (data.scheme == "shield") vm.pair(data.toString())
    }
}
