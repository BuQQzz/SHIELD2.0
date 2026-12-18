package dev.shield.android.local

import android.app.ActivityManager
import android.content.Context
import kotlin.math.roundToInt

/**
 * A model that runs on the phone itself, for people without a PC. It's
 * downloaded once from Google's LiteRT community on Hugging Face (Apache
 * 2.0, no sign-in) and kept in the app's own storage.
 */
data class PhoneModel(
    val id: String,
    val name: String,
    /** The file's name on Hugging Face and on the phone */
    val file: String,
    val url: String,
    /** Exact, to check a finished download */
    val sizeBytes: Long,
    /** One line for the picker */
    val blurb: String,
    /**
     * The least memory a device needs to run it, in GB as sold. Google's AI
     * Edge Gallery asks 8 for E2B and 12 for E4B: below that, loading it
     * runs the device out of memory and freezes SHIELD.
     */
    val minMemoryGb: Int,
) {
    fun fits(memoryGb: Int) = memoryGb >= minMemoryGb

    /**
     * Whether it has room to draft ahead, which holds a little more memory.
     * Not where it only just fits: the 8 GB tablet runs E2B with about
     * 700 MB to spare.
     */
    fun canDraft(memoryGb: Int) = memoryGb >= minMemoryGb + DRAFT_SPARE_GB

    companion object {
        const val DRAFT_SPARE_GB = 3
    }
}

/**
 * The device's memory in GB as sold. Android reports a little less than
 * that (an 8 GB tablet shows 7.4 GiB), so this rounds the bytes.
 */
fun deviceMemoryGb(context: Context): Int {
    val info = ActivityManager.MemoryInfo()
    context.getSystemService(ActivityManager::class.java).getMemoryInfo(info)
    return (info.totalMem / 1e9).roundToInt()
}

object PhoneModels {
    private const val HF = "https://huggingface.co/litert-community"

    /** Smallest first; the first is the one to suggest */
    val all = listOf(
        PhoneModel(
            id = "gemma-4-e2b",
            name = "Gemma 4 E2B",
            file = "gemma-4-E2B-it.litertlm",
            url = "$HF/gemma-4-E2B-it-litert-lm/resolve/main/gemma-4-E2B-it.litertlm",
            sizeBytes = 2_481_831_936,
            blurb = "Quicker, for most phones",
            minMemoryGb = 8,
        ),
        PhoneModel(
            id = "gemma-4-e4b",
            name = "Gemma 4 E4B",
            file = "gemma-4-E4B-it.litertlm",
            url = "$HF/gemma-4-E4B-it-litert-lm/resolve/main/gemma-4-E4B-it.litertlm",
            sizeBytes = 3_486_040_064,
            blurb = "Smarter and slower",
            minMemoryGb = 12,
        ),
    )

    fun byId(id: String?): PhoneModel? = all.firstOrNull { it.id == id }
}
