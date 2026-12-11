package dev.shield.android.ui.chat

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import com.mikepenz.markdown.compose.components.markdownComponents
import com.mikepenz.markdown.compose.elements.MarkdownHighlightedCodeBlock
import com.mikepenz.markdown.compose.elements.MarkdownHighlightedCodeFence
import com.mikepenz.markdown.m3.Markdown
import com.mikepenz.markdown.m3.markdownColor
import com.mikepenz.markdown.m3.markdownTypography
import com.mikepenz.markdown.model.rememberStreamingMarkdownState
import dev.shield.android.ui.chart.ChartBlock
import dev.shield.android.ui.chart.chartFence
import dev.snipme.highlights.Highlights
import org.intellij.markdown.ast.getTextInNode
import dev.snipme.highlights.model.SyntaxThemes

/**
 * The reply's text as Markdown: bold, headings, lists, code, tables, links.
 * Fed the typewriter's revealed prefix, appended as it grows, so only the
 * end of the document is parsed again.
 */
@Composable
fun ReplyMarkdown(id: String, text: String, shown: Int, complete: Boolean) {
    // Append-only: when what was fed is no longer the start of the document
    // (the desktop replaced the reply, even with a longer one) start over.
    // Appending the new text's tail to the old text's start garbled a chart
    // into half its JSON and an empty code box (2026-12-10).
    var generation by remember(id) { mutableIntStateOf(0) }
    var fedText by remember(id) { mutableStateOf("") }
    val end = TypewriterPace.safeEnd(text, shown)
    val done = complete && end >= text.length
    val doc = remember(text, end, done) { MarkdownTidy.tidy(text.substring(0, end), done) }
    if (doc.length < fedText.length || !doc.startsWith(fedText)) {
        generation++
        fedText = ""
    }

    key(id, generation) {
        val state = rememberStreamingMarkdownState(true)
        LaunchedEffect(doc) {
            if (doc.length > fedText.length && doc.startsWith(fedText)) {
                state.append(doc.substring(fedText.length))
                fedText = doc
            }
        }

        val scheme = MaterialTheme.colorScheme
        val type = MaterialTheme.typography
        val dark = isSystemInDarkTheme()
        val highlights = remember(dark) {
            Highlights.Builder().theme(SyntaxThemes.atom(darkMode = dark))
        }
        Markdown(
            streamingMarkdownState = state,
            colors = markdownColor(text = scheme.onBackground),
            typography = markdownTypography(
                h1 = type.headlineSmall,
                h2 = type.titleLarge,
                h3 = type.titleMedium,
                h4 = type.titleSmall,
                h5 = type.titleSmall,
                h6 = type.titleSmall,
                text = type.bodyLarge,
                paragraph = type.bodyLarge,
                bullet = type.bodyLarge,
                list = type.bodyLarge,
                ordered = type.bodyLarge,
            ),
            components = markdownComponents(
                codeBlock = {
                    MarkdownHighlightedCodeBlock(
                        content = it.content,
                        node = it.node,
                        highlightsBuilder = highlights,
                        showHeader = true,
                    )
                },
                codeFence = {
                    val fence = chartFence(it.node.getTextInNode(it.content).toString())
                    if (fence != null) {
                        ChartBlock(fence.body, fence.complete)
                    } else {
                        MarkdownHighlightedCodeFence(
                            content = it.content,
                            node = it.node,
                            highlightsBuilder = highlights,
                            showHeader = true,
                        )
                    }
                },
            ),
        )
    }
}
