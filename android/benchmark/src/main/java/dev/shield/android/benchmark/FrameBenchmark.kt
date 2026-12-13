package dev.shield.android.benchmark

import androidx.benchmark.macro.BaselineProfileMode
import androidx.benchmark.macro.CompilationMode
import androidx.benchmark.macro.FrameTimingMetric
import androidx.benchmark.macro.MacrobenchmarkScope
import androidx.benchmark.macro.junit4.MacrobenchmarkRule
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.uiautomator.By
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/**
 * Frame timing for the three things that have to stay smooth: scrolling a
 * long chat, a reply streaming in, and moving between screens. Each runs with
 * the baseline profile (as users get it) and without (the worst case).
 */
@RunWith(AndroidJUnit4::class)
class FrameBenchmark {
    @get:Rule
    val rule = MacrobenchmarkRule()

    @Test
    fun scroll() = frames(baseline, setup = { openLongChat() }) { flingChat() }

    @Test
    fun scrollNoCompilation() = frames(CompilationMode.None(), setup = { openLongChat() }) { flingChat() }

    @Test
    fun stream() = frames(baseline) { streamReply() }

    @Test
    fun streamNoCompilation() = frames(CompilationMode.None()) { streamReply() }

    /** Drawer in and out, a chat opening as a page turn, and a new chat turning back */
    @Test
    fun transitions() = frames(baseline) { moveAround() }

    @Test
    fun transitionsNoCompilation() = frames(CompilationMode.None()) { moveAround() }

    private fun MacrobenchmarkScope.moveAround() {
        openDrawer()
        closeDrawer()
        openLongChat()
        device.findObject(By.desc("New chat")).click()
        device.waitForIdle()
    }

    private val baseline = CompilationMode.Partial(BaselineProfileMode.Require)

    private fun frames(
        mode: CompilationMode,
        setup: MacrobenchmarkScope.() -> Unit = {},
        measure: MacrobenchmarkScope.() -> Unit,
    ) = rule.measureRepeated(
        packageName = PACKAGE,
        metrics = listOf(FrameTimingMetric()),
        compilationMode = compilation(mode),
        // The app stays open between iterations, connected, like in use
        startupMode = null,
        iterations = 5,
        setupBlock = {
            launchConnected()
            setup()
        },
        measureBlock = measure,
    )
}
