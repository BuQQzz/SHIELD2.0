package dev.shield.android.ui.theme

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.ColorScheme
import androidx.compose.material3.ExperimentalMaterial3ExpressiveApi
import androidx.compose.material3.MaterialExpressiveTheme
import androidx.compose.material3.MotionScheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.dynamicDarkColorScheme
import androidx.compose.material3.dynamicLightColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext

/*
 * SHIELD design system (tracker 1.6). Follows the system light/dark setting;
 * light is the reference. Wallpaper colors (dynamic color) drive the accent;
 * the fallback palette below matches the v3 mockups. No borders: depth comes
 * from tonal surfaces plus soft shadows (see Elevation.kt).
 */

private val LightFallback = lightColorScheme(
    primary = Color(0xFF2D5BD8),
    onPrimary = Color.White,
    primaryContainer = Color(0xFFDCE5FF),
    onPrimaryContainer = Color(0xFF163A99),
    background = Color(0xFFF7F8FA),
    onBackground = Color(0xFF1B1C1F),
    surface = Color(0xFFF7F8FA),
    onSurface = Color(0xFF1B1C1F),
    onSurfaceVariant = Color(0xFF5E6068),
    surfaceContainerLowest = Color.White,
    surfaceContainerLow = Color.White,
    surfaceContainer = Color(0xFFEFF1F5),
    surfaceContainerHigh = Color(0xFFE8EBF0),
    outline = Color(0xFF8C8E96),
)

private val DarkFallback = darkColorScheme(
    primary = Color(0xFFB3C5FF),
    onPrimary = Color(0xFF0E2C80),
    primaryContainer = Color(0xFF26437F),
    onPrimaryContainer = Color(0xFFDCE5FF),
    background = Color(0xFF121316),
    onBackground = Color(0xFFE3E3E8),
    surface = Color(0xFF121316),
    onSurface = Color(0xFFE3E3E8),
    onSurfaceVariant = Color(0xFFA9ABB3),
    surfaceContainerLowest = Color(0xFF1B1C20),
    surfaceContainerLow = Color(0xFF1E1F23),
    surfaceContainer = Color(0xFF26282D),
    surfaceContainerHigh = Color(0xFF2E3036),
    outline = Color(0xFF75777F),
)

/** Colors the Material scheme has no slot for. */
@Immutable
data class ShieldColors(
    /** The breathing glow at the bottom of the screen */
    val glow: Color,
    /** Shadow tint for floating cards and chips */
    val shadow: Color,
    /** Floating cards, chips and the composer: white in light, a lifted tone in dark */
    val card: Color,
)

val LocalShieldColors = staticCompositionLocalOf { ShieldColors(Color.Unspecified, Color.Unspecified, Color.Unspecified) }

@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
fun ShieldTheme(
    darkTheme: Boolean = isSystemInDarkTheme(),
    dynamicColor: Boolean = true,
    content: @Composable () -> Unit,
) {
    val context = LocalContext.current
    val scheme: ColorScheme = when {
        dynamicColor && darkTheme -> dynamicDarkColorScheme(context)
        dynamicColor -> dynamicLightColorScheme(context)
        darkTheme -> DarkFallback
        else -> LightFallback
    }
    val extra = ShieldColors(
        glow = scheme.primary.copy(alpha = if (darkTheme) 0.22f else 0.28f),
        shadow = if (darkTheme) Color.Black.copy(alpha = 0.5f) else Color(0xFF1E2D5A).copy(alpha = 0.10f),
        card = if (darkTheme) scheme.surfaceContainerHigh else scheme.surfaceContainerLowest,
    )
    androidx.compose.runtime.CompositionLocalProvider(LocalShieldColors provides extra) {
        MaterialExpressiveTheme(
            colorScheme = scheme,
            motionScheme = MotionScheme.expressive(),
            content = content,
        )
    }
}
