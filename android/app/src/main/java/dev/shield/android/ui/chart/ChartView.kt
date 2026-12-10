package dev.shield.android.ui.chart

import androidx.compose.animation.core.Animatable
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.clipRect
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.drawText
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlin.math.max
import kotlin.math.min

/** The colours series take, in order, from the theme */
@Composable
private fun palette(): List<Color> {
    val s = MaterialTheme.colorScheme
    return listOf(s.primary, s.tertiary, s.secondary, s.error, s.inversePrimary, s.onSurfaceVariant)
}

/** A ```chart block: drawn when it parses, a placeholder while it streams */
@Composable
fun ChartBlock(source: String, complete: Boolean) {
    val spec = remember(source) { ChartSpec.parse(source) }
    when {
        spec != null -> ChartCard(spec)
        !complete -> ChartPlaceholder("Drawing chart…", busy = true)
        else -> ChartPlaceholder("This chart couldn't be drawn.", busy = false)
    }
}

@Composable
private fun ChartPlaceholder(text: String, busy: Boolean) {
    Surface(
        Modifier.fillMaxWidth().padding(vertical = 6.dp),
        shape = RoundedCornerShape(20.dp),
        color = MaterialTheme.colorScheme.surfaceContainer,
    ) {
        Row(Modifier.padding(18.dp), verticalAlignment = Alignment.CenterVertically) {
            if (busy) {
                CircularProgressIndicator(Modifier.size(16.dp), strokeWidth = 2.dp)
                Spacer(Modifier.width(12.dp))
            }
            Text(text, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
}

@Composable
fun ChartCard(spec: ChartSpec) {
    val colors = palette()
    // Grows in once, when first shown
    val progress = remember(spec) { Animatable(0f) }
    LaunchedEffect(spec) { progress.animateTo(1f, GrowIn) }

    Surface(
        Modifier.fillMaxWidth().padding(vertical = 6.dp),
        shape = RoundedCornerShape(20.dp),
        color = MaterialTheme.colorScheme.surfaceContainer,
    ) {
        Column(Modifier.padding(16.dp)) {
            spec.title?.let {
                Text(it, style = MaterialTheme.typography.titleMedium, color = MaterialTheme.colorScheme.onSurface)
            }
            spec.unit?.let {
                Text(it, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            Spacer(Modifier.height(12.dp))
            when (spec.type) {
                ChartType.Pie -> PieChart(spec, colors, progress.value)
                else -> AxisChart(spec, colors, progress.value)
            }
            Legend(spec, colors)
        }
    }
}

private val GrowIn =
    androidx.compose.animation.core.tween<Float>(durationMillis = 900, easing = androidx.compose.animation.core.FastOutSlowInEasing)

@Composable
private fun Legend(spec: ChartSpec, colors: List<Color>) {
    val entries: List<Pair<String, Color>> = when {
        spec.type == ChartType.Pie -> {
            val values = spec.series[0].values
            val total = values.filter { it.isFinite() && it > 0 }.sum()
            spec.labels.mapIndexedNotNull { i, label ->
                val v = values.getOrNull(i)?.takeIf { it.isFinite() && it > 0 } ?: return@mapIndexedNotNull null
                "$label · ${"%.0f".format(v / total * 100)}%" to colors[i % colors.size]
            }
        }
        spec.series.size > 1 -> spec.series.mapIndexed { i, s -> (s.name ?: "Series ${i + 1}") to colors[i % colors.size] }
        else -> emptyList()
    }
    if (entries.isEmpty()) return
    FlowRow(
        Modifier.padding(top = 12.dp),
        horizontalArrangement = Arrangement.spacedBy(14.dp),
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        entries.forEach { (name, color) ->
            Row(verticalAlignment = Alignment.CenterVertically) {
                Box(Modifier.size(10.dp).background(color, CircleShape))
                Spacer(Modifier.width(6.dp))
                Text(name, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
    }
}

@Composable
private fun AxisChart(spec: ChartSpec, colors: List<Color>, progress: Float) {
    val measurer = rememberTextMeasurer()
    val axisColor = MaterialTheme.colorScheme.outlineVariant
    val labelStyle = TextStyle(fontSize = 11.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
    val finite = spec.series.flatMap { it.values }.filter { it.isFinite() }
    val (top, step) = ChartScale.niceMax(max(finite.maxOrNull() ?: 1.0, 0.0))
    val bottom = (finite.minOrNull() ?: 0.0).let { if (it < 0) -ChartScale.niceMax(-it).first else 0.0 }
    val range = (top - bottom).takeIf { it > 0 } ?: 1.0

    Canvas(Modifier.fillMaxWidth().height(200.dp)) {
        val yLabels = generateSequence(bottom) { it + step }.takeWhile { it <= top + step / 2 }.toList()
        val yWidth = yLabels.maxOf { measurer.measure(ChartScale.format(it), labelStyle).size.width }.toFloat()
        val left = yWidth + 8.dp.toPx()
        val bottomPad = 22.dp.toPx()
        val plot = Size(size.width - left, size.height - bottomPad)
        fun y(v: Double) = (plot.height * (1 - (v - bottom) / range)).toFloat()

        // Grid and value labels
        yLabels.forEach { v ->
            val yy = y(v)
            drawLine(axisColor, Offset(left, yy), Offset(size.width, yy), strokeWidth = 1.dp.toPx())
            val t = measurer.measure(ChartScale.format(v), labelStyle)
            drawText(t, topLeft = Offset(yWidth - t.size.width, yy - t.size.height / 2))
        }

        val n = spec.labels.size
        val slot = plot.width / n
        // Category labels, thinned so they don't overlap
        val widest = spec.labels.maxOf { measurer.measure(it, labelStyle).size.width }.toFloat()
        val every = max(1, kotlin.math.ceil((widest + 8.dp.toPx()) / slot).toInt())
        spec.labels.forEachIndexed { i, label ->
            if (i % every != 0 && i != n - 1) return@forEachIndexed
            val t = measurer.measure(label, labelStyle, maxLines = 1, overflow = TextOverflow.Ellipsis)
            val cx = left + slot * (i + 0.5f)
            drawText(t, topLeft = Offset((cx - t.size.width / 2).coerceIn(left, size.width - t.size.width), plot.height + 6.dp.toPx()))
        }

        if (spec.type == ChartType.Bar) drawBars(spec, colors, progress, left, slot, ::y)
        else drawLines(spec, colors, progress, left, slot, plot, ::y)
    }
}

private fun DrawScope.drawBars(
    spec: ChartSpec, colors: List<Color>, progress: Float, left: Float, slot: Float, y: (Double) -> Float,
) {
    val groups = spec.series.size
    val gap = slot * 0.22f
    val barW = (slot - gap) / groups
    val zero = y(0.0)
    spec.series.forEachIndexed { s, series ->
        series.values.forEachIndexed { i, v ->
            if (!v.isFinite()) return@forEachIndexed
            val x = left + slot * i + gap / 2 + barW * s
            val full = y(v)
            val top = zero + (full - zero) * progress
            val r = min(barW / 2, 6.dp.toPx())
            drawRoundRect(
                colors[s % colors.size],
                topLeft = Offset(x + 1, min(top, zero)),
                size = Size(barW - 2, kotlin.math.abs(zero - top)),
                cornerRadius = CornerRadius(r, r),
            )
        }
    }
}

private fun DrawScope.drawLines(
    spec: ChartSpec, colors: List<Color>, progress: Float, left: Float, slot: Float, plot: Size, y: (Double) -> Float,
) {
    // Drawn left to right as it grows in
    clipRect(right = left + plot.width * progress + 6.dp.toPx()) {
        spec.series.forEachIndexed { s, series ->
            val color = colors[s % colors.size]
            val path = Path()
            var started = false
            series.values.forEachIndexed { i, v ->
                if (!v.isFinite()) { started = false; return@forEachIndexed }
                val p = Offset(left + slot * (i + 0.5f), y(v))
                if (started) path.lineTo(p.x, p.y) else path.moveTo(p.x, p.y)
                started = true
            }
            drawPath(path, color, style = Stroke(3.dp.toPx(), cap = StrokeCap.Round, join = StrokeJoin.Round))
            if (series.values.size <= 24) {
                series.values.forEachIndexed { i, v ->
                    if (v.isFinite()) drawCircle(color, 4.dp.toPx(), Offset(left + slot * (i + 0.5f), y(v)))
                }
            }
        }
    }
}

@Composable
private fun PieChart(spec: ChartSpec, colors: List<Color>, progress: Float) {
    val values = spec.series[0].values.map { if (it.isFinite() && it > 0) it else 0.0 }
    val total = values.sum().takeIf { it > 0 } ?: 1.0
    val gapColor = MaterialTheme.colorScheme.surfaceContainer
    Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
        Canvas(Modifier.size(180.dp)) {
            val stroke = size.minDimension * 0.22f
            val inset = stroke / 2
            var start = -90f
            values.forEachIndexed { i, v ->
                if (v <= 0) return@forEachIndexed
                val sweep = (v / total * 360f).toFloat() * progress
                drawArc(
                    colors[i % colors.size], start, sweep, useCenter = false,
                    topLeft = Offset(inset, inset),
                    size = Size(size.width - stroke, size.height - stroke),
                    style = Stroke(stroke),
                )
                // A thin gap between slices
                drawArc(
                    gapColor, start + sweep - 0.6f, 1.2f, useCenter = false,
                    topLeft = Offset(inset, inset),
                    size = Size(size.width - stroke, size.height - stroke),
                    style = Stroke(stroke + 2f),
                )
                start += sweep
            }
        }
    }
}
