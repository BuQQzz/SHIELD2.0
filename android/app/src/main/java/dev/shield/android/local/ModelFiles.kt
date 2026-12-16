package dev.shield.android.local

import android.app.DownloadManager
import android.content.Context
import android.net.Uri
import android.util.Log
import androidx.core.content.edit
import java.io.File
import java.nio.file.Files
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

/** Where a phone model's file stands */
sealed interface FileState {
    data object Missing : FileState

    /** [waiting]: paused by the system, for a network or Wi-Fi */
    data class Downloading(val done: Long, val total: Long, val waiting: Boolean = false) : FileState

    data object Ready : FileState

    data class Failed(val reason: String) : FileState
}

/**
 * The phone models' files. Downloads go through Android's download manager,
 * so they carry on with SHIELD closed and show their progress in a
 * notification. A download lands under a temporary name and takes the
 * model's name only once it's whole, so a file under that name is always
 * complete.
 */
class ModelFiles(private val app: Context, private val scope: CoroutineScope) {
    private val downloads = app.getSystemService(DownloadManager::class.java)
    private val prefs = app.getSharedPreferences("phone-model-downloads", Context.MODE_PRIVATE)
    private val dir: File get() = File(app.getExternalFilesDir(null) ?: app.filesDir, DIR)

    private val _state = MutableStateFlow<Map<String, FileState>>(emptyMap())
    val state: StateFlow<Map<String, FileState>> = _state.asStateFlow()

    private var watching: Job? = null

    fun file(m: PhoneModel): File = File(dir, m.file)

    private fun part(m: PhoneModel): File = File(dir, m.file + PART)

    /** Rechecks every model: a download that finished while SHIELD was closed is taken in here */
    fun refresh() {
        scope.launch(Dispatchers.IO) {
            val now = PhoneModels.all.associate { it.id to look(it) }
            _state.value = now
            if (now.values.any { it is FileState.Downloading }) watch()
        }
    }

    fun download(m: PhoneModel) {
        val s = _state.value[m.id]
        if (s is FileState.Downloading || s == FileState.Ready) return
        dir.mkdirs()
        val free = dir.usableSpace
        if (free < m.sizeBytes + SPARE) {
            set(m, FileState.Failed("Needs ${gb(m.sizeBytes + SPARE)} free; this phone has ${gb(free)}."))
            return
        }
        part(m).delete()
        val request = DownloadManager.Request(Uri.parse(m.url))
            .setTitle("${m.name} for SHIELD")
            .setDescription("A model that runs on this phone")
            .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE)
            .setDestinationInExternalFilesDir(app, DIR, m.file + PART)
            .setAllowedOverRoaming(false)
        val id = downloads.enqueue(request)
        prefs.edit { putLong(m.id, id) }
        set(m, FileState.Downloading(0, m.sizeBytes))
        watch()
    }

    fun cancel(m: PhoneModel) {
        val id = prefs.getLong(m.id, -1)
        if (id >= 0) downloads.remove(id)
        prefs.edit { remove(m.id) }
        part(m).delete()
        set(m, FileState.Missing)
    }

    /** Deletes [m]'s file; [onFailed] hears why when Android won't */
    fun delete(m: PhoneModel, onFailed: (String) -> Unit) {
        scope.launch(Dispatchers.IO) {
            val f = file(m)
            // Unlike File.delete, this says why it couldn't
            val error = runCatching { Files.deleteIfExists(f.toPath()) }.exceptionOrNull()
            // What's true now, not what was meant: a file that stayed shows as there
            set(m, look(m))
            if (error != null) {
                Log.w(TAG, "Couldn't delete ${f.path}", error)
                onFailed(error.toString())
            }
        }
    }

    private fun set(m: PhoneModel, s: FileState) = _state.update { it + (m.id to s) }

    /** Reads progress twice a second while anything is downloading */
    private fun watch() {
        if (watching?.isActive == true) return
        watching = scope.launch(Dispatchers.IO) {
            while (true) {
                var any = false
                for (m in PhoneModels.all) {
                    val s = look(m)
                    set(m, s)
                    if (s is FileState.Downloading) any = true
                }
                if (!any) break
                delay(500)
            }
        }
    }

    /** Where [m] stands, from its file and its download; a download that's done is finished here */
    private fun look(m: PhoneModel): FileState {
        if (file(m).length() == m.sizeBytes) return FileState.Ready
        val id = prefs.getLong(m.id, -1)
        if (id < 0) return _state.value[m.id] as? FileState.Failed ?: FileState.Missing
        downloads.query(DownloadManager.Query().setFilterById(id)).use { c ->
            if (!c.moveToFirst()) {
                prefs.edit { remove(m.id) }
                return FileState.Missing
            }
            val status = c.getInt(c.getColumnIndexOrThrow(DownloadManager.COLUMN_STATUS))
            val done = c.getLong(c.getColumnIndexOrThrow(DownloadManager.COLUMN_BYTES_DOWNLOADED_SO_FAR))
            val total = c.getLong(c.getColumnIndexOrThrow(DownloadManager.COLUMN_TOTAL_SIZE_BYTES)).takeIf { it > 0 } ?: m.sizeBytes
            val reason = c.getInt(c.getColumnIndexOrThrow(DownloadManager.COLUMN_REASON))
            return when (status) {
                DownloadManager.STATUS_SUCCESSFUL -> finish(m, id)
                DownloadManager.STATUS_FAILED -> {
                    prefs.edit { remove(m.id) }
                    downloads.remove(id)
                    FileState.Failed(failure(reason))
                }
                DownloadManager.STATUS_PAUSED -> FileState.Downloading(done, total, waiting = true)
                else -> FileState.Downloading(done, total)
            }
        }
    }

    /** Gives a whole download the model's name; anything else is thrown away */
    private fun finish(m: PhoneModel, id: Long): FileState {
        prefs.edit { remove(m.id) }
        val part = part(m)
        val whole = part.length() == m.sizeBytes && part.renameTo(file(m))
        // Removing the entry deletes its file, which is gone already when it was whole
        downloads.remove(id)
        return if (whole) FileState.Ready else FileState.Failed("The download didn't finish. Try again.")
    }

    private fun failure(reason: Int) = when (reason) {
        DownloadManager.ERROR_INSUFFICIENT_SPACE -> "Not enough free space on the phone."
        DownloadManager.ERROR_HTTP_DATA_ERROR, DownloadManager.ERROR_CANNOT_RESUME -> "The download was cut off. Try again."
        else -> "The download failed. Try again."
    }

    private companion object {
        private const val TAG = "ShieldModels"
        const val DIR = "models"
        const val PART = ".part"
        /** Room to leave on the phone besides the model */
        const val SPARE = 500_000_000L

        fun gb(bytes: Long) = "%.1f GB".format(bytes / 1e9)
    }
}
