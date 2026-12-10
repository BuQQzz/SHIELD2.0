package dev.shield.android

import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.viewModels
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import dev.shield.android.chat.ShieldViewModel
import dev.shield.android.data.ConnState
import dev.shield.android.ui.home.HomeScreen
import dev.shield.android.ui.pair.PairScreen
import dev.shield.android.ui.theme.ShieldTheme

class MainActivity : ComponentActivity() {
    private val vm: ShieldViewModel by viewModels()

    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)
        if (savedInstanceState == null) handleLink(intent)
        setContent {
            ShieldTheme {
                val pairing by vm.pairing.collectAsState()
                val conn by vm.conn.collectAsState()
                val refused = conn as? ConnState.Refused
                if (pairing == null || refused != null) {
                    PairScreen(onLink = vm::pair, refused = refused?.message)
                } else {
                    HomeScreen(vm)
                }
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        handleLink(intent)
    }

    override fun onResume() {
        super.onResume()
        vm.reconnect() // back from the background: don't wait for the next retry
    }

    private fun handleLink(intent: Intent?) {
        val data = intent?.data ?: return
        if (data.scheme == "shield") vm.pair(data.toString())
    }
}
