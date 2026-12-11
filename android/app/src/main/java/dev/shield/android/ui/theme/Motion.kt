package dev.shield.android.ui.theme

import androidx.compose.animation.ContentTransform
import androidx.compose.animation.EnterTransition
import androidx.compose.animation.ExitTransition
import androidx.compose.animation.core.FiniteAnimationSpec
import androidx.compose.animation.core.SpringSpec
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.scaleOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.togetherWith
import androidx.compose.material3.ExperimentalMaterial3ExpressiveApi
import androidx.compose.material3.MotionScheme
import androidx.compose.ui.Alignment
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntSize

/*
 * The app's motion, taken from Liquid Glass UI (liquidglass.onemorethink.dev,
 * MIT): every movement is a damped spring with a speed `omega` (rad/s) and a
 * damping ratio `zeta` (under 1 bounces). Things that move land a touch past
 * where they're going and settle; fades never bounce.
 */

/** A spring in Liquid Glass terms. Compose wants stiffness, which is omega squared. */
fun <T> glassSpring(omega: Float, zeta: Float): SpringSpec<T> =
    spring(dampingRatio = zeta, stiffness = omega * omega)

/** The kit's named springs, by what they do. */
object Glass {
    /** A press: a button swelling under the finger. */
    fun <T> press() = glassSpring<T>(16f, 0.6f)
    /** Something sliding to a new place (a selection, a list item). */
    fun <T> slide() = glassSpring<T>(14f, 0.75f)
    /** A surface unfolding out of the control that opened it. */
    fun <T> unfold() = glassSpring<T>(15f, 0.62f)
    /** A pane rising into view: a little past its size, then settled. */
    fun <T> rise() = glassSpring<T>(12f, 0.62f)
    /** A pill opening into a card while the rest makes room. */
    fun <T> part() = glassSpring<T>(14f, 0.82f)
    /** Melting back in: quick, no bounce. */
    fun <T> meltIn() = glassSpring<T>(31.46f, 1f)
    /** A fade: never bounces. */
    fun <T> fade(): FiniteAnimationSpec<T> = spring(dampingRatio = 1f, stiffness = 700f)
}

/**
 * Material's own components (the drawer, menus, buttons) move on the same
 * springs as everything else.
 */
@OptIn(ExperimentalMaterial3ExpressiveApi::class)
object GlassMotionScheme : MotionScheme {
    override fun <T> defaultSpatialSpec(): FiniteAnimationSpec<T> = Glass.slide()
    override fun <T> fastSpatialSpec(): FiniteAnimationSpec<T> = Glass.press()
    override fun <T> slowSpatialSpec(): FiniteAnimationSpec<T> = glassSpring(10f, 0.72f)
    override fun <T> defaultEffectsSpec(): FiniteAnimationSpec<T> = Glass.fade()
    override fun <T> fastEffectsSpec(): FiniteAnimationSpec<T> = spring(dampingRatio = 1f, stiffness = 1400f)
    override fun <T> slowEffectsSpec(): FiniteAnimationSpec<T> = spring(dampingRatio = 1f, stiffness = 350f)
}

/** A pane coming up into view (a card, a greeting): rises a little, swells past its size and settles. */
fun glassRise(from: TransformOrigin = TransformOrigin.Center): EnterTransition =
    fadeIn(Glass.fade()) +
        scaleIn(Glass.rise(), initialScale = 0.92f, transformOrigin = from) +
        slideInVertically(Glass.rise()) { it / 10 }

/** The way out: a quick shrink and fade, no bounce. */
fun glassSink(to: TransformOrigin = TransformOrigin.Center): ExitTransition =
    fadeOut(tween(140)) + scaleOut(tween(160), targetScale = 0.95f, transformOrigin = to)

/** Opening in place, the rest of the page making room. */
fun glassPartIn(): EnterTransition =
    expandVertically(Glass.part<IntSize>(), expandFrom = Alignment.Top) + fadeIn(tween(180, delayMillis = 40))

fun glassPartOut(): ExitTransition =
    shrinkVertically(Glass.meltIn<IntSize>(), shrinkTowards = Alignment.Top) + fadeOut(tween(110))

/** Out of the control that opened it, from [origin] (its corner). */
fun glassUnfold(origin: TransformOrigin): EnterTransition =
    scaleIn(Glass.unfold(), initialScale = 0.6f, transformOrigin = origin) + fadeIn(tween(120))

fun glassFold(origin: TransformOrigin): ExitTransition =
    scaleOut(tween(160), targetScale = 0.7f, transformOrigin = origin) + fadeOut(tween(140))

/**
 * One page giving way to the next: the new one swells in from slightly
 * small while the old one leans away, growing a little as it fades.
 */
fun glassTurn(): ContentTransform =
    (fadeIn(tween(220, delayMillis = 60)) + scaleIn(Glass.rise(), initialScale = 0.94f)) togetherWith
        (fadeOut(tween(160)) + scaleOut(tween(220), targetScale = 1.04f))

/** List items: placement and fades on the kit's springs. */
val glassPlacement: FiniteAnimationSpec<IntOffset> = glassSpring(14f, 0.75f)
