package dev.shield.android.ui.chart

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ChartSpecTest {
    @Test
    fun readsTheDocumentedShape() {
        val spec = ChartSpec.parse(
            """{"type":"line","title":"Papers","unit":"million","labels":["1950","2020"],
               "series":[{"name":"Papers","values":[0.3,3.3]}]}"""
        )!!
        assertEquals(ChartType.Line, spec.type)
        assertEquals("Papers", spec.title)
        assertEquals("million", spec.unit)
        assertEquals(listOf("1950", "2020"), spec.labels)
        assertEquals(listOf(0.3, 3.3), spec.series[0].values)
    }

    @Test
    fun toleratesWhatSmallModelsWrite() {
        // Unquoted keys and values are read too
        val loose = ChartSpec.parse("""{type:"column",x:["a","b","c"],data:["1,200","45%",${'$'}3.5],}""")!!
        assertEquals(listOf(1200.0, 45.0, 3.5), loose.series[0].values)
        val ok = ChartSpec.parse("""{"type":"column","x":["a","b","c"],"data":["1,200","45%","${'$'}3.5"]}""")!!
        assertEquals(ChartType.Bar, ok.type)
        assertEquals(listOf(1200.0, 45.0, 3.5), ok.series[0].values)
    }

    @Test
    fun padsShortSeriesAndMissingLabels() {
        val spec = ChartSpec.parse("""{"type":"bar","series":[{"values":[1,2,3]},{"values":[4]}]}""")!!
        assertEquals(listOf("1", "2", "3"), spec.labels)
        assertTrue(spec.series[1].values[2].isNaN())
    }

    @Test
    fun rejectsWhatCannotBeDrawn() {
        assertNull(ChartSpec.parse("not json"))
        assertNull(ChartSpec.parse("""{"type":"bar","series":[]}"""))
        assertNull(ChartSpec.parse("""{"type":"pie","labels":["a"],"values":[0]}"""))
    }

    @Test
    fun findsChartFencesCompleteOrStreaming() {
        val done = chartFence("```chart\n{\"values\":[1]}\n```")!!
        assertTrue(done.complete)
        assertEquals("{\"values\":[1]}", done.body.trim())
        val streaming = chartFence("```chart\n{\"values\":[1")!!
        assertFalse(streaming.complete)
        assertNull(chartFence("```kotlin\nfun x() = 1\n```"))
    }

    @Test
    fun picksRoundAxisSteps() {
        assertEquals(4.0 to 1.0, ChartScale.niceMax(3.3))
        assertEquals(250.0 to 50.0, ChartScale.niceMax(212.0))
        assertEquals(50.0 to 10.0, ChartScale.niceMax(41.0))
        assertEquals("1.5M", ChartScale.format(1_500_000.0))
    }
}
