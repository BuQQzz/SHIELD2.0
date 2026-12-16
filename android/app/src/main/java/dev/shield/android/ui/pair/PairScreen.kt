package dev.shield.android.ui.pair

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.PhoneAndroid
import androidx.compose.material.icons.rounded.QrCodeScanner
import androidx.compose.material3.Button
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.google.mlkit.vision.barcode.common.Barcode
import com.google.mlkit.vision.codescanner.GmsBarcodeScannerOptions
import com.google.mlkit.vision.codescanner.GmsBarcodeScanning
import dev.shield.android.data.ConnState
import dev.shield.android.ui.home.BottomGlow
import dev.shield.android.ui.brand.ShieldMark

/**
 * First run: scan the QR code from SHIELD on the PC (Settings, Phone). The
 * scanner is Google's: no camera permission for this app. A pasted link
 * works too. Without a PC, SHIELD runs a model on the phone instead.
 */
@Composable
fun PairScreen(
    onLink: (String) -> Boolean,
    refused: ConnState.Refused? = null,
    pcName: String? = null,
    onPhoneOnly: () -> Unit = {},
) {
    // The PC no longer knows this phone: say so plainly instead of in red
    val again = refused?.unpaired == true
    val context = LocalContext.current
    var error by rememberSaveable { mutableStateOf<String?>(null) }
    var showPaste by rememberSaveable { mutableStateOf(false) }
    var pasted by rememberSaveable { mutableStateOf("") }
    val scheme = MaterialTheme.colorScheme

    fun use(link: String) {
        error = if (onLink(link)) null else "That isn't a SHIELD pairing code."
    }

    Surface(Modifier.fillMaxSize(), color = scheme.background) {
        Box(Modifier.fillMaxSize()) {
            BottomGlow(Modifier.align(Alignment.BottomCenter))
            Column(
                Modifier.fillMaxSize().statusBarsPadding().navigationBarsPadding().imePadding().padding(28.dp),
                verticalArrangement = Arrangement.Center,
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                ShieldMark(Modifier.size(52.dp))
                Spacer(Modifier.height(20.dp))
                Text(
                    if (again) "Pair again with ${pcName ?: "your PC"}" else "Pair with your PC",
                    style = MaterialTheme.typography.headlineMedium,
                    color = scheme.onBackground,
                    textAlign = TextAlign.Center,
                )
                Spacer(Modifier.height(12.dp))
                Text(
                    if (again) {
                        "${pcName ?: "Your PC"} no longer lets this phone in: it was unpaired there, or its pairing was reset. " +
                            "On the PC, open SHIELD, then Settings, Phone, and tap Show pairing code."
                    } else {
                        "On your PC, open SHIELD, then Settings, Phone. Turn it on and tap Show pairing code. Or, on a device that's already paired, open Settings and tap Pair another device."
                    },
                    style = MaterialTheme.typography.bodyLarge,
                    color = scheme.onSurfaceVariant,
                    textAlign = TextAlign.Center,
                )
                Spacer(Modifier.height(28.dp))
                Button(onClick = {
                    val options = GmsBarcodeScannerOptions.Builder().setBarcodeFormats(Barcode.FORMAT_QR_CODE).build()
                    GmsBarcodeScanning.getClient(context, options).startScan()
                        .addOnSuccessListener { code -> code.rawValue?.let(::use) }
                        .addOnFailureListener { error = "The scanner couldn't start. Paste the link instead." }
                }) {
                    Icon(Icons.Rounded.QrCodeScanner, null)
                    Spacer(Modifier.size(8.dp))
                    Text("Scan the code")
                }
                TextButton(onClick = { showPaste = !showPaste }) { Text("Paste a link instead") }
                if (showPaste) {
                    OutlinedTextField(
                        value = pasted,
                        onValueChange = { pasted = it },
                        placeholder = { Text("shield://pair?…") },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth(),
                    )
                    TextButton(onClick = { use(pasted) }, enabled = pasted.isNotBlank()) { Text("Pair") }
                }
                (error ?: refused?.message?.takeUnless { again })?.let {
                    Spacer(Modifier.height(12.dp))
                    Text(it, color = scheme.error, style = MaterialTheme.typography.bodyMedium, textAlign = TextAlign.Center)
                }
                Spacer(Modifier.height(36.dp))
                Text(
                    "No PC? SHIELD can run a smaller model on this phone, offline.",
                    style = MaterialTheme.typography.bodyMedium,
                    color = scheme.onSurfaceVariant,
                    textAlign = TextAlign.Center,
                )
                OutlinedButton(onClick = onPhoneOnly, modifier = Modifier.padding(top = 10.dp).testTag("phone-only")) {
                    Icon(Icons.Rounded.PhoneAndroid, null)
                    Spacer(Modifier.size(8.dp))
                    Text("Use on this phone")
                }
            }
        }
    }
}
