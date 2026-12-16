package dev.shield.android.local

import com.google.ai.edge.litertlm.Backend
import com.google.ai.edge.litertlm.Contents
import com.google.ai.edge.litertlm.Conversation
import com.google.ai.edge.litertlm.ConversationConfig
import com.google.ai.edge.litertlm.Engine
import com.google.ai.edge.litertlm.EngineConfig
import com.google.ai.edge.litertlm.ExperimentalApi
import com.google.ai.edge.litertlm.ExperimentalFlags
import com.google.ai.edge.litertlm.Message
import com.google.ai.edge.litertlm.MessageCallback
import com.google.ai.edge.litertlm.ThinkingConfig
import dev.shield.android.protocol.Stats
import java.io.File
import java.util.concurrent.atomic.AtomicBoolean
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable

/** Which part of the phone runs the model */
enum class Chip { Gpu, Cpu }

/** One message of a chat, as the model is given it */
data class Said(val user: Boolean, val text: String)

/**
 * How full a chat is: [used] of the [limit] tokens the model holds at
 * once. [dropped]: its first messages, out of the model's view to make room.
 */
@Serializable
data class ContextUse(val used: Int, val limit: Int, val dropped: Int = 0) {
    val percent: Int get() = if (used <= 0) 0 else (used * 100 / limit).coerceIn(1, 100)
}

/** A reply's end: its stats and the chat's fill, both null when it was stopped */
data class Reply(val stats: Stats?, val context: ContextUse?, val stopped: Boolean)

/**
 * Runs one phone model at a time with Google's LiteRT-LM. Every call into
 * the library happens on one worker thread, since its handles aren't
 * thread-safe; replies stream back on the library's own threads.
 *
 * The open chat keeps its conversation, so the model doesn't reread it for
 * each message. Another chat, or a stopped reply (the library can't reuse a
 * cancelled conversation), starts a new one from the saved messages.
 */
class PhoneEngine(
    private val cacheDir: String,
    /** The most a chat can hold at once: see [windowFor] */
    val window: Int = MAX_TOKENS,
) {
    private val worker = Dispatchers.IO.limitedParallelism(1)
    private var engine: Engine? = null
    private var path: String? = null
    private var chip: Chip? = null
    private var conversation: Conversation? = null

    /** The chat [conversation] holds, and how many of its messages */
    private var holds: Pair<String, Int>? = null

    /** How many of that chat's first messages it left out to fit */
    private var dropped = 0

    /** Loads [file], on the GPU when the phone has one that works, else the CPU */
    @OptIn(ExperimentalApi::class)
    suspend fun load(file: File): Chip = withContext(worker) {
        chip?.takeIf { path == file.path }?.let { return@withContext it }
        close()
        // Exact token counts and speed for each reply
        ExperimentalFlags.enableBenchmark = true
        val gpu = runCatching { start(file, Backend.GPU()) }.getOrNull()
        val e = gpu ?: start(file, Backend.CPU())
        engine = e
        path = file.path
        (if (gpu != null) Chip.Gpu else Chip.Cpu).also { chip = it }
    }

    private fun start(file: File, backend: Backend): Engine {
        val e = Engine(EngineConfig(modelPath = file.path, backend = backend, maxNumTokens = window, cacheDir = cacheDir))
        // A backend that fails halfway gives its memory back before the next one tries
        runCatching { e.initialize() }.onFailure {
            runCatching { e.close() }
            throw it
        }
        return e
    }

    suspend fun unload() = withContext(worker) { close() }

    private fun close() {
        dropConversation()
        runCatching { engine?.close() }
        engine = null
        path = null
        chip = null
    }

    private fun dropConversation() {
        runCatching { conversation?.close() }
        conversation = null
        holds = null
    }

    /**
     * Writes the reply to [text] in [chatId], whose earlier messages are
     * [history], handing each piece to [onText] as it comes. A chat too
     * long for the window loses its first messages from the model's view.
     */
    @OptIn(ExperimentalApi::class)
    suspend fun reply(
        chatId: String,
        history: List<Said>,
        text: String,
        stop: AtomicBoolean,
        onText: (String) -> Unit,
    ): Reply {
        val done = CompletableDeferred<Unit>()
        val conv = withContext(worker) {
            val c = conversationFor(chatId, history, text)
            val cancelled = AtomicBoolean(false)
            c.sendMessageAsync(
                Message.user(text),
                object : MessageCallback {
                    override fun onMessage(message: Message) {
                        // The one place the library allows a stop: inside the stream
                        if (stop.get()) {
                            if (cancelled.compareAndSet(false, true)) runCatching { c.cancelProcess() }
                            return
                        }
                        val piece = message.toString()
                        if (piece.isNotEmpty()) onText(piece)
                    }

                    override fun onDone() {
                        done.complete(Unit)
                    }

                    override fun onError(throwable: Throwable) {
                        done.completeExceptionally(throwable)
                    }
                },
            )
            c
        }
        val failure = runCatching { done.await() }.exceptionOrNull()
        return withContext(worker) {
            when {
                stop.get() -> {
                    dropConversation()
                    Reply(null, null, stopped = true)
                }
                failure != null -> {
                    dropConversation()
                    throw failure
                }
                else -> {
                    holds = chatId to history.size + 2
                    val stats = runCatching { conv.getBenchmarkInfo() }.getOrNull()?.let {
                        Stats(it.lastDecodeTokenCount, it.lastDecodeTokensPerSecond)
                    }
                    val used = runCatching { conv.getTokenCount() }.getOrNull()
                    Reply(stats, used?.let { ContextUse(it, window, dropped) }, stopped = false)
                }
            }
        }
    }

    private fun conversationFor(chatId: String, history: List<Said>, text: String): Conversation {
        val e = engine ?: error("No model is loaded on this phone.")
        conversation?.takeIf { holds == chatId to history.size }?.let { c ->
            // Room for the question and a long answer, else start it again shorter
            val used = runCatching { c.getTokenCount() }.getOrDefault(window)
            if (used + estimate(text) + RESERVE <= window) return c
        }
        dropConversation()
        val from = keepFrom(history, text, window)
        val c = e.createConversation(
            ConversationConfig(
                systemInstruction = Contents.of(INSTRUCTIONS),
                initialMessages = history.drop(from).map { if (it.user) Message.user(it.text) else Message.model(it.text) },
                // Straight to the answer: thinking first is slow on a phone
                thinkingConfig = ThinkingConfig(enableThinking = false),
            ),
        )
        conversation = c
        holds = chatId to history.size
        dropped = from
        return c
    }

    companion object {
        /** The most a chat can hold at once, questions and answers together */
        const val MAX_TOKENS = 16_384

        /** The window under 12 GB of memory, where every MB counts */
        const val SMALL_WINDOW = 8_192

        /**
         * A 16K window holds a few hundred MB more than 8K; Edge Gallery
         * uses 4K. So 16K only where there's memory to spare.
         */
        fun windowFor(memoryGb: Int) = if (memoryGb >= 12) MAX_TOKENS else SMALL_WINDOW

        /** Kept free for the answer */
        private const val RESERVE = 2_048

        /** The instructions and the chat's opening markers, about */
        const val INSTRUCTION_TOKENS = 120

        /**
         * A cautious guess at [text]'s tokens: about 4 characters each in
         * English, so 3 leaves room for code and other languages.
         */
        fun estimate(text: String) = text.length / 3 + 4

        /**
         * Where a chat's messages start for the model: all of them if they
         * fit, else the newest that fill half the window (so it isn't
         * trimmed again at once), starting at a question.
         */
        fun keepFrom(history: List<Said>, text: String, window: Int = MAX_TOKENS): Int {
            val fixed = INSTRUCTION_TOKENS + estimate(text) + RESERVE
            if (fixed + history.sumOf { estimate(it.text) } <= window) return 0
            var room = window / 2 - fixed
            var from = history.size
            while (from > 0 && room - estimate(history[from - 1].text) >= 0) {
                room -= estimate(history[from - 1].text)
                from--
            }
            while (from < history.size && !history[from].user) from++
            return from
        }

        private const val INSTRUCTIONS =
            "You are SHIELD, a friendly assistant that runs entirely on this phone, so nothing the user writes leaves it. " +
                "You can't browse the web, read files or use other apps; if asked, say so kindly and offer what you can do. " +
                "Talk naturally and warmly, like a helpful friend. Keep answers short unless the user asks for more. " +
                "Use Markdown for lists, tables and code."
    }
}
