package dev.shield.android.local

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
)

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
        ),
        PhoneModel(
            id = "gemma-4-e4b",
            name = "Gemma 4 E4B",
            file = "gemma-4-E4B-it.litertlm",
            url = "$HF/gemma-4-E4B-it-litert-lm/resolve/main/gemma-4-E4B-it.litertlm",
            sizeBytes = 3_486_040_064,
            blurb = "Smarter and slower",
        ),
    )

    fun byId(id: String?): PhoneModel? = all.firstOrNull { it.id == id }
}
