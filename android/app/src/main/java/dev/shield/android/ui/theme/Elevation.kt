package dev.shield.android.ui.theme

import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.runtime.Composable

/** Soft, tinted shadow in place of a border: how cards and chips lift. */
@Composable
fun Modifier.lifted(shape: Shape = RoundedCornerShape(24.dp), elevation: Dp = 10.dp): Modifier {
    val tint = LocalShieldColors.current.shadow
    return shadow(elevation, shape, clip = false, ambientColor = tint, spotColor = tint)
}
