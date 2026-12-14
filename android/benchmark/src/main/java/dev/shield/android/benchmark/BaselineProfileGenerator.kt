package dev.shield.android.benchmark

import androidx.benchmark.macro.junit4.BaselineProfileRule
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/**
 * Collects the code SHIELD runs at startup and on its main paths, so it's
 * compiled ahead of time on install instead of interpreted at first use.
 * The result goes to app/src/main/baseline-prof.txt (see README.md).
 */
@RunWith(AndroidJUnit4::class)
class BaselineProfileGenerator {
    @get:Rule
    val rule = BaselineProfileRule()

    @Test
    fun generate() = rule.collect(PACKAGE, includeInStartupProfile = false) {
        pressHome()
        launchConnected()
        openLongChat()
        flingChat(times = 2)
        openDrawer()
        closeDrawer()
        streamReply()
    }
}
