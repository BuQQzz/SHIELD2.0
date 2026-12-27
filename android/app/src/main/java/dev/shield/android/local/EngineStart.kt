package dev.shield.android.local

import com.google.ai.edge.litertlm.Backend
import com.google.ai.edge.litertlm.Engine
import com.google.ai.edge.litertlm.EngineConfig
import com.google.ai.edge.litertlm.ExperimentalApi
import com.google.ai.edge.litertlm.ExperimentalFlags
import com.google.ai.edge.litertlm.ModelInfo
import java.io.File

/**
 * Starts the model in [file] on [backend]. With [drafts], Gemma 4's own
 * drafter (MTP) guesses a few words ahead and the model checks them all in
 * one step: Google measured about twice the words a second on a phone's GPU,
 * for a little more memory. Edge Gallery offers it as a switch and sets it
 * the same way, as a flag read while the engine starts.
 */
@OptIn(ExperimentalApi::class)
internal fun startEngine(file: File, backend: Backend, window: Int, cacheDir: String, drafts: Boolean): Engine {
    // Only ever turned on, so a start without it is as it always was
    val before = ExperimentalFlags.enableSpeculativeDecoding
    if (drafts) ExperimentalFlags.enableSpeculativeDecoding = true
    try {
        val e = Engine(EngineConfig(modelPath = file.path, backend = backend, maxNumTokens = window, cacheDir = cacheDir))
        // A backend that fails halfway gives its memory back before the next one tries
        runCatching { e.initialize() }.onFailure {
            runCatching { e.close() }
            throw it
        }
        return e
    } finally {
        ExperimentalFlags.enableSpeculativeDecoding = before
    }
}

/** Whether [file] carries the drafter: files from before May 2026 don't */
internal fun hasDrafter(file: File): Boolean = runCatching {
    ModelInfo.from(file.path).use { (it as? ModelInfo.Llm)?.hasSpeculativeDecodingSupport() == true }
}.getOrDefault(false)
