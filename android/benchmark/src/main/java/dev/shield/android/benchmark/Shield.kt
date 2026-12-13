package dev.shield.android.benchmark

import android.content.Intent
import android.net.Uri
import java.net.InetSocketAddress
import java.net.Socket
import androidx.benchmark.macro.CompilationMode
import androidx.benchmark.macro.ExperimentalMacrobenchmarkApi
import androidx.benchmark.macro.MacrobenchmarkScope
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assume.assumeFalse
import androidx.test.uiautomator.By
import androidx.test.uiautomator.Direction
import androidx.test.uiautomator.Until

/** The app's benchmark build: release code under its own id, so the real app is never touched */
const val PACKAGE = "dev.shield.android.bench"

private const val LONG_CHAT = "Benchmark: long chat"

/**
 * The compilation a test asks for, or none at all with `-P...skipCompilation=true`:
 * for phones whose dex2oat fails (as on the OnePlus 8T's ROM), where Macrobenchmark
 * can't compile the app. Tests then measure the app as that phone runs it, and the
 * no-compilation variants are skipped as duplicates.
 */
@OptIn(ExperimentalMacrobenchmarkApi::class)
fun compilation(wanted: CompilationMode): CompilationMode {
    if (!skipCompilation) return wanted
    assumeFalse("skipCompilation: duplicate of the baseline-profile run", wanted is CompilationMode.None)
    return CompilationMode.Ignore()
}

private val skipCompilation =
    InstrumentationRegistry.getArguments().getString("skipCompilation")?.toBoolean() == true

/** Shown only while connected */
private val connected = By.desc("Change model")

/**
 * Launches SHIELD and waits until it's connected to the bench desktop, pairing
 * first when it isn't paired yet.
 */
fun MacrobenchmarkScope.launchConnected() {
    // Asked for on the first send otherwise, and its dialog would block the run
    device.executeShellCommand("pm grant $packageName android.permission.POST_NOTIFICATIONS")
    startActivityAndWait()
    if (device.wait(Until.hasObject(connected), 10_000)) return
    val link = pairingLink()
    startActivityAndWait(Intent(Intent.ACTION_VIEW, Uri.parse(link)).setPackage(packageName))
    check(device.wait(Until.hasObject(connected), 20_000)) { "Couldn't connect with the pairing link" }
}

/**
 * A fresh pairing link from the bench desktop's control port: the emulator
 * reaches the PC at 10.0.2.2, a phone on USB at 127.0.0.1 through adb reverse.
 */
private fun pairingLink(): String {
    val errors = mutableListOf<String>()
    for (host in listOf("10.0.2.2", "127.0.0.1")) {
        val link = runCatching {
            // A plain socket: the control port answers one line, and Android's
            // cleartext rule (for HTTP clients) doesn't apply to it
            Socket().use { socket ->
                socket.connect(InetSocketAddress(host, 8799), 2_000)
                socket.soTimeout = 2_000
                socket.getOutputStream().write("GET /link?host=$host HTTP/1.0\r\n\r\n".toByteArray())
                socket.getInputStream().bufferedReader().readLines().last { it.startsWith("shield://") }
            }
        }.onFailure { errors += "$host: $it" }.getOrNull()
        if (link != null) return link
    }
    error("Not paired, and the bench desktop isn't reachable on port 8799 (see README.md): $errors")
}

/** Opens the drawer and then the long chat, a page turn to a full message list */
fun MacrobenchmarkScope.openLongChat() {
    openDrawer()
    // A tap as the drawer's list refreshes is sometimes lost: tap again while it stays open
    var opened = false
    for (attempt in 1..3) {
        device.findObject(By.text(LONG_CHAT))?.click()
        opened = device.wait(Until.gone(By.text(LONG_CHAT)), 3_000)
        if (opened) break
    }
    expect(opened && device.wait(Until.hasObject(By.res("messages")), 10_000)) { "The long chat didn't open" }
    settle()
}

fun MacrobenchmarkScope.openDrawer() {
    device.findObject(By.desc("Chats")).click()
    expect(device.wait(Until.hasObject(By.text(LONG_CHAT)), 5_000)) { "The drawer didn't open" }
    settle()
}

fun MacrobenchmarkScope.closeDrawer() {
    device.pressBack()
    expect(device.wait(Until.gone(By.text(LONG_CHAT)), 5_000)) { "The drawer didn't close" }
    settle()
}

/**
 * Like check, but a failure leaves a screenshot (failed-step.png, beside the
 * results) and names what was on screen
 */
private fun MacrobenchmarkScope.expect(ok: Boolean, what: () -> String) {
    if (ok) return
    val dir = InstrumentationRegistry.getInstrumentation().context.externalMediaDirs.first()
        .resolve("additional_test_output").apply { mkdirs() }
    device.takeScreenshot(dir.resolve("failed-step.png"))
    val seen = device.findObjects(By.pkg(packageName))
        .mapNotNull { it.text ?: it.contentDescription ?: it.resourceName }
        .distinct()
        .take(40)
    error("${what()}. On screen: $seen")
}

/** Lets an animation run out: Compose's springs don't count toward waitForIdle */
private fun MacrobenchmarkScope.settle() {
    device.waitForIdle()
    Thread.sleep(600)
}

/** Flings the open chat up toward its start, then back down to the newest message */
fun MacrobenchmarkScope.flingChat(times: Int = 3) {
    val list = device.findObject(By.res("messages"))
    // Clear of the system gesture areas at the edges
    list.setGestureMarginPercentage(0.2f)
    repeat(times) {
        list.fling(Direction.UP)
        device.waitForIdle()
    }
    repeat(times) {
        list.fling(Direction.DOWN)
        device.waitForIdle()
    }
}

/** Starts a new chat and sends a message; returns once the streamed reply has ended */
fun MacrobenchmarkScope.streamReply() {
    device.findObject(By.desc("New chat")).click()
    settle()
    device.findObject(By.res("composer")).text = "Check my drives"
    device.wait(Until.findObject(By.desc("Send")), 2_000)!!.click()
    check(device.wait(Until.hasObject(By.desc("Stop")), 5_000)) { "The reply didn't start" }
    check(device.wait(Until.gone(By.desc("Stop")), 60_000)) { "The reply didn't end" }
    settle()
}
