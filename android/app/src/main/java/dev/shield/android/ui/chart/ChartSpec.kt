package dev.shield.android.ui.chart

import kotlinx.serialization.ExperimentalSerializationApi
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.doubleOrNull

/**
 * A chart the model wrote in a ```chart block:
 *
 * ```chart
 * {"type":"line","title":"Papers per year","unit":"million",
 *  "labels":["1950","1980","2020"],
 *  "series":[{"name":"Papers","values":[0.3,1.1,3.3]}]}
 * ```
 *
 * Read leniently, since small models drift: `x`/`categories` for labels,
 * `data`/`y` for values, numbers written as strings ("1,200", "45%"), a
 * single series given as top-level `values`. Null when it can't be drawn.
 */
data class ChartSpec(
    val type: ChartType,
    val title: String?,
    val unit: String?,
    val labels: List<String>,
    val series: List<Series>,
) {
    data class Series(val name: String?, val values: List<Double>)

    companion object {
        const val MAX_SERIES = 6
        const val MAX_POINTS = 60

        @OptIn(ExperimentalSerializationApi::class)
        private val json = Json { isLenient = true; ignoreUnknownKeys = true; allowTrailingComma = true }

        fun parse(source: String): ChartSpec? {
            val root = runCatching { json.parseToJsonElement(source.trim()) }.getOrNull() as? JsonObject
                ?: return null
            val type = ChartType.from(root.string("type", "kind", "chart")) ?: ChartType.Bar
            val title = root.string("title")?.takeIf { it.isNotBlank() }
            val unit = root.string("unit", "units")?.takeIf { it.isNotBlank() }

            val series = when (val s = root["series"] ?: root["datasets"]) {
                is JsonArray -> s.mapNotNull { (it as? JsonObject)?.toSeries() }
                is JsonObject -> listOfNotNull(s.toSeries())
                else -> listOfNotNull(root.toSeries())
            }.filter { it.values.isNotEmpty() }.take(MAX_SERIES)
            if (series.isEmpty()) return null

            val longest = series.maxOf { it.values.size }.coerceAtMost(MAX_POINTS)
            val given = root.strings("labels", "x", "categories", "xLabels")
            val labels = List(longest) { i -> given.getOrNull(i) ?: "${i + 1}" }
            val trimmed = series.map { s ->
                // Pad short series with NaN so every series lines up with the labels
                Series(s.name, List(longest) { i -> s.values.getOrElse(i) { Double.NaN } })
            }
            if (type == ChartType.Pie && trimmed[0].values.none { it.isFinite() && it > 0 }) return null
            return ChartSpec(type, title, unit, labels, trimmed)
        }

        private fun JsonObject.toSeries(): Series? {
            val raw = (this["values"] ?: this["data"] ?: this["y"]) as? JsonArray ?: return null
            return Series(string("name", "label"), raw.map { it.number() })
        }

        private fun JsonObject.string(vararg keys: String): String? =
            keys.firstNotNullOfOrNull { (this[it] as? JsonPrimitive)?.content }

        private fun JsonObject.strings(vararg keys: String): List<String> =
            keys.firstNotNullOfOrNull { this[it] as? JsonArray }
                ?.map { (it as? JsonPrimitive)?.content ?: "" }
                ?: emptyList()

        private fun JsonElement.number(): Double {
            val p = this as? JsonPrimitive ?: return Double.NaN
            p.doubleOrNull?.let { return it }
            // "1,200", "45%", "$3.5", "12 GB"
            return Regex("-?\\d+(\\.\\d+)?").find(p.content.replace(",", ""))?.value?.toDoubleOrNull()
                ?: Double.NaN
        }
    }
}

enum class ChartType {
    Bar, Line, Pie;

    companion object {
        fun from(s: String?): ChartType? = when (s?.lowercase()?.trim()) {
            "bar", "column", "bars", "histogram" -> Bar
            "line", "area", "lines", "timeseries" -> Line
            "pie", "donut", "doughnut" -> Pie
            else -> null
        }
    }
}

/** Round axis steps: 1, 2, 2.5 or 5 times a power of ten */
object ChartScale {
    fun niceMax(max: Double, ticks: Int = 4): Pair<Double, Double> {
        if (!max.isFinite() || max <= 0) return 1.0 to 0.25
        val rough = max / ticks
        val pow = Math.pow(10.0, Math.floor(Math.log10(rough)))
        // The smallest round step that fits in at most ticks + 1 gridlines
        val step = listOf(1.0, 2.0, 2.5, 5.0, 10.0, 20.0, 25.0, 50.0).map { it * pow }
            .first { Math.ceil(max / it) <= ticks + 1 }
        return step * Math.ceil(max / step) to step
    }

    fun format(v: Double): String = when {
        v == 0.0 -> "0"
        Math.abs(v) >= 1_000_000_000 -> trim(v / 1_000_000_000) + "B"
        Math.abs(v) >= 1_000_000 -> trim(v / 1_000_000) + "M"
        Math.abs(v) >= 10_000 -> trim(v / 1_000) + "k"
        else -> trim(v)
    }

    private fun trim(v: Double): String =
        if (v == Math.floor(v)) v.toLong().toString() else "%.2f".format(v).trimEnd('0').trimEnd('.')
}

/** A fenced block's body, and whether its closing fence has arrived yet */
data class ChartFence(val body: String, val complete: Boolean)

/** The body of a ```chart fence (raw text including the fences), else null */
fun chartFence(raw: String): ChartFence? {
    val text = raw.trimStart()
    val fence = Regex("^(`{3,}|~{3,})[ \\t]*chart[ \\t]*(\\r?\\n|$)", RegexOption.IGNORE_CASE).find(text) ?: return null
    val marker = fence.groupValues[1]
    val rest = text.substring(fence.range.last + 1)
    val close = Regex("(^|\\n)[ \\t]*" + Regex.escape(marker) + "[ \\t]*$").find(rest.trimEnd())
    return if (close != null) ChartFence(rest.trimEnd().substring(0, close.range.first), true)
    else ChartFence(rest, false)
}
