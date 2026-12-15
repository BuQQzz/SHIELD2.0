package dev.shield.android.ui.theme

import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.wrapContentWidth
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp

/*
 * Sizes for big screens. A phone keeps the layout it always had; from
 * Material's expanded width (a tablet in landscape, an open foldable) the
 * chat list stays out beside the conversation, and on any screen wider than
 * a phone the text keeps a width that's comfortable to read.
 */

/** Material's expanded window width: the chat list stays out from here */
val ExpandedWidth = 840.dp

/** The widest the conversation, its cards and the composer grow */
val ReadingWidth = 720.dp

/** The window's width, which split screen and free-form windows change */
@Composable
fun windowWidth(): Dp = with(LocalDensity.current) { LocalWindowInfo.current.containerSize.width.toDp() }

/** True from the expanded width up */
@Composable
fun isWide(): Boolean = windowWidth() >= ExpandedWidth

/** Centred, and no wider than [ReadingWidth]: a phone's full width is narrower */
fun Modifier.reading(): Modifier =
    fillMaxWidth().wrapContentWidth(Alignment.CenterHorizontally).widthIn(max = ReadingWidth)
