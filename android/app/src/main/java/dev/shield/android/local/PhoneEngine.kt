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

/** Which part of the phone runs the model */
enum class Chip { Gpu, Cpu }

/** One message of a chat, as the model is given it */
data class Said(val user: Boolean, val text: String)

/**
 * Runs one phone model at a time with Google's LiteRT-LM. Every call into
 * the library happens on one worker thread, since its handles aren't
 * thread-safe; replies stream back on the library's own threads.
 *
 * The open chat keeps its conversation, so the model doesn't reread it for
 * each message. Another chat, or a stopped reply (the library can't reuse a
 * cancelled conversation), starts a new one from the saved messages.
 */
class PhoneEngine(private val cacheDir: String) {
    private val worker = Dispatchers.IO.limitedParallelism(1)
    private var engine: Engine? = null
    private var path: String? = null
    private var chip: Chip? = null
    private var conversation: Conversation? = null

    /** The chat [conversation] holds, and how many of its messages */
    private var holds: Pair<String, Int>? = null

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
        val e = Engine(EngineConfig(modelPath = file.path, backend = backend, maxNumTokens = MAX_TOKENS, cacheDir = cacheDir))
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
     * [history], handing each piece to [onText] as it comes. Returns the
     * reply's stats, or null when [stop] was set and it was cut short.
     */
    @OptIn(ExperimentalApi::class)
    suspend fun reply(
        chatId: String,
        history: List<Said>,
        text: String,
        stop: AtomicBoolean,
        onText: (String) -> Unit,
    ): Stats? {
        val done = CompletableDeferred<Unit>()
        val conv = withContext(worker) {
            val c = conversationFor(chatId, history)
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
                    null
                }
                failure != null -> {
                    dropConversation()
                    throw failure
                }
                else -> {
                    holds = chatId to history.size + 2
                    runCatching { conv.getBenchmarkInfo() }.getOrNull()?.let {
                        Stats(it.lastDecodeTokenCount, it.lastDecodeTokensPerSecond)
                    }
                }
            }
        }
    }

    private fun conversationFor(chatId: String, history: List<Said>): Conversation {
        val e = engine ?: error("No model is loaded on this phone.")
        conversation?.takeIf { holds == chatId to history.size }?.let { return it }
        dropConversation()
        val c = e.createConversation(
            ConversationConfig(
                systemInstruction = Contents.of(INSTRUCTIONS),
                initialMessages = history.map { if (it.user) Message.user(it.text) else Message.model(it.text) },
                // Straight to the answer: thinking first is slow on a phone
                thinkingConfig = ThinkingConfig(enableThinking = false),
            ),
        )
        conversation = c
        holds = chatId to history.size
        return c
    }

    companion object {
        /** The most a chat can hold, question and answers together */
        const val MAX_TOKENS = 8192

        private const val INSTRUCTIONS =
            "You are SHIELD, a private assistant that runs entirely on this phone: nothing the user writes leaves it. " +
                "You can't browse the web, read files or use other apps, so say so plainly if asked. " +
                "Answer in plain words, briefly unless asked for detail. Use Markdown for lists, tables and code."
    }
}
