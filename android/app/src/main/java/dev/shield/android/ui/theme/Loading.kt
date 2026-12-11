package dev.shield.android.ui.theme

import androidx.compose.foundation.layout.size
import androidx.compose.material3.ExperimentalMaterial3ExpressiveApi
import androidx.compose.material3.LoadingIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.Dp

/**
 * Material 3 Expressive's loading indicator: a shape that morphs through
 * the Expressive shape set as it turns, in place of the old arc spinner.
 */
@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
fun Loading(size: Dp, modifier: Modifier = Modifier, color: Color = MaterialTheme.colorScheme.primary) {
    LoadingIndicator(modifier.size(size), color = color)
}
