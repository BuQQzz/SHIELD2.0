package dev.shield.android.protocol

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

/*
 * SHIELD phone protocol v0: the frames between this app and the desktop
 * gateway. Hand-written to match protocol/schema/v0.json, the source of
 * truth; ProtocolTest decodes the shared samples. Change the schema, these
 * types and electron/gateway/protocol.ts together.
 */

const val PROTOCOL_VERSION = 0

/** Encodes and decodes frames; `type` picks the class. */
val ProtocolJson = Json {
    classDiscriminator = "type"
    ignoreUnknownKeys = true // a newer desktop may add optional fields
    explicitNulls = false
    encodeDefaults = false
}

@Serializable
enum class PermissionMode {
    @SerialName("ask") Ask,
    @SerialName("auto") Auto,
    @SerialName("plan") Plan,
    @SerialName("readonly") ReadOnly,
}

@Serializable
enum class ChatOrigin { @SerialName("phone") Phone, @SerialName("desktop") Desktop }

@Serializable
enum class ToolState {
    @SerialName("running") Running,
    @SerialName("done") Done,
    @SerialName("failed") Failed,
    @SerialName("denied") Denied,
}

/** A chat, or a code session: one that works in a folder on the PC with file tools */
@Serializable
enum class ChatKind { @SerialName("chat") Chat, @SerialName("code") Code }

@Serializable
enum class PlanStatus {
    @SerialName("pending") Pending,
    @SerialName("in_progress") InProgress,
    @SerialName("completed") Completed,
}

/** A code session's checklist, as the desktop keeps it; read-only here */
@Serializable
data class Plan(val steps: List<Step>, val note: String? = null) {
    @Serializable
    data class Step(val step: String, val status: PlanStatus)
}

@Serializable
data class ProjectSummary(val id: String, val name: String, val folder: String? = null)

@Serializable
data class FolderItem(val name: String, val path: String)

@Serializable
data class ChatSummary(
    val id: String,
    val title: String,
    val updatedAt: String,
    val origin: ChatOrigin,
    val preview: String? = null,
    val pinned: Boolean? = null,
    /** This chat's mode; null in chats from before per-chat modes (use the default) */
    val permissionMode: PermissionMode? = null,
    /** Null is a chat */
    val kind: ChatKind? = null,
    val projectId: String? = null,
    /** A code session's folder on the PC */
    val folder: String? = null,
) {
    val isCode: Boolean get() = kind == ChatKind.Code
}

@Serializable
data class ToolSummary(
    val toolCallId: String,
    val name: String,
    val label: String,
    val state: ToolState,
    val summary: String? = null,
    val durationMs: Long? = null,
    val output: String? = null,
    val outputTruncated: Boolean? = null,
)

@Serializable
data class Stats(val tokens: Int, val tokensPerSecond: Double? = null)

@Serializable
enum class Role { @SerialName("user") User, @SerialName("assistant") Assistant }

@Serializable
data class Message(
    val id: String,
    val role: Role,
    val text: String,
    val createdAt: String,
    val tools: List<ToolSummary>? = null,
    val stats: Stats? = null,
)

@Serializable
data class ModelInfo(
    val id: String,
    val name: String,
    val fitsInGpu: Boolean? = null,
    val sizeBytes: Long? = null,
    val remote: Boolean? = null,
)

@Serializable
data class SettingsValues(
    val syncChats: Boolean? = null,
    /** The mode a new chat starts with; each chat then keeps its own */
    val permissionMode: PermissionMode? = null,
)

@Serializable
enum class ErrorCode {
    @SerialName("unauthorized") Unauthorized,
    @SerialName("bad_request") BadRequest,
    @SerialName("unsupported_protocol") UnsupportedProtocol,
    @SerialName("not_found") NotFound,
    @SerialName("busy") Busy,
    @SerialName("no_model") NoModel,
    @SerialName("desktop_window_closed") DesktopWindowClosed,
    @SerialName("internal") Internal,
}

@Serializable
enum class ApprovalDecision { @SerialName("allow_once") AllowOnce, @SerialName("deny") Deny }

@Serializable
enum class ClosedDecision {
    @SerialName("allow_once") AllowOnce,
    @SerialName("deny") Deny,
    @SerialName("expired") Expired,
}

@Serializable
enum class ApprovalKind {
    @SerialName("command") Command,
    @SerialName("write") Write,
    @SerialName("edit") Edit,
    @SerialName("delete") Delete,
    @SerialName("other") Other,
}

@Serializable
enum class ClosedBy { @SerialName("phone") Phone, @SerialName("desktop") Desktop, @SerialName("system") System }

@Serializable
enum class TurnOutcome { @SerialName("done") Done, @SerialName("stopped") Stopped, @SerialName("failed") Failed }

@Serializable
enum class ModelLoadState {
    @SerialName("none") None,
    @SerialName("loading") Loading,
    @SerialName("loaded") Loaded,
    @SerialName("failed") Failed,
}

/** Every frame, either direction. */
@Serializable
sealed interface Frame

// ── Phone → PC ──────────────────────────────────────────────────────────

/** Asks the PC to prove it holds this phone's key before the token goes out */
@Serializable @SerialName("auth")
data class Auth(val keyId: String, val nonce: String) : Frame

@Serializable @SerialName("hello")
data class Hello(val protocol: Int, val token: String, val device: Device) : Frame {
    @Serializable
    data class Device(val name: String, val appVersion: String? = null)
}

@Serializable @SerialName("ping")
data class Ping(val requestId: String? = null) : Frame

@Serializable @SerialName("pong")
data class Pong(val requestId: String? = null) : Frame

@Serializable @SerialName("chats.list")
data class ChatsList(
    val requestId: String,
    val cursor: String? = null,
    val limit: Int? = null,
    val query: String? = null,
    /** Null asks for what phones before Code got: chats outside projects */
    val kind: ChatKind? = null,
    val projectId: String? = null,
) : Frame

@Serializable @SerialName("chat.get")
data class ChatGet(val requestId: String, val chatId: String) : Frame

@Serializable @SerialName("chat.send")
data class ChatSend(
    val requestId: String,
    val chatId: String? = null,
    val text: String,
    val clientMessageId: String,
    /** The chat's mode, set before the turn runs (a new chat's pick) */
    val permissionMode: PermissionMode? = null,
    /** With no chatId: Code starts a code session in folder, or in the project's folder */
    val kind: ChatKind? = null,
    val folder: String? = null,
    val projectId: String? = null,
) : Frame

@Serializable @SerialName("turn.stop")
data class TurnStop(val turnId: String) : Frame

@Serializable @SerialName("approval.answer")
data class ApprovalAnswer(val approvalId: String, val decision: ApprovalDecision) : Frame

@Serializable @SerialName("model.list")
data class ModelList(val requestId: String) : Frame

@Serializable @SerialName("model.load")
data class ModelLoad(val requestId: String, val modelId: String) : Frame

@Serializable @SerialName("settings.set")
data class SettingsSet(val requestId: String, val values: SettingsValues) : Frame

/** Changes one chat's mode; answered by [ChatMode] */
@Serializable @SerialName("chat.mode.set")
data class ChatModeSet(val requestId: String, val chatId: String, val permissionMode: PermissionMode) : Frame

/** Asks the PC for a one-time code to pair another device; answered by [PairCode] */
@Serializable @SerialName("pair.invite")
data class PairInvite(val requestId: String) : Frame

/** Answered by [Projects] */
@Serializable @SerialName("projects.list")
data class ProjectsList(val requestId: String) : Frame

/** Folders in path, or where to start without one; answered by [Folders] */
@Serializable @SerialName("folders.browse")
data class FoldersBrowse(val requestId: String, val path: String? = null) : Frame

// ── PC → phone ──────────────────────────────────────────────────────────

@Serializable @SerialName("model.status")
data class ModelStatus(
    val requestId: String? = null,
    val state: ModelLoadState,
    val model: ModelInfo? = null,
    val progress: Double? = null,
    val error: String? = null,
) : Frame

/** What the PC has loaded; inside welcome. */
@Serializable
data class ModelState(
    val state: ModelLoadState,
    val model: ModelInfo? = null,
    val progress: Double? = null,
    val error: String? = null,
)

@Serializable @SerialName("auth.proof")
data class AuthProof(val proof: String) : Frame

@Serializable @SerialName("welcome")
data class Welcome(
    val protocol: Int,
    val pc: Pc,
    val settings: SettingsValues,
    val model: ModelState,
    val activeTurn: ActiveTurn? = null,
) : Frame {
    @Serializable
    data class Pc(
        val name: String,
        val appVersion: String,
        val wakeMacs: List<String>? = null,
        /** Where this PC can be reached now, best first */
        val addresses: Addresses? = null,
        /** The PC can list and start code sessions */
        val code: Boolean? = null,
    )

    @Serializable
    data class Addresses(val lan: List<String>? = null, val tailscale: List<String>? = null)

    @Serializable
    data class ActiveTurn(val chatId: String, val turnId: String)
}

@Serializable @SerialName("error")
data class ErrorFrame(val requestId: String? = null, val code: ErrorCode, val message: String) : Frame

@Serializable @SerialName("chats")
data class Chats(val requestId: String, val items: List<ChatSummary>, val nextCursor: String? = null) : Frame

@Serializable @SerialName("chat")
data class Chat(
    val requestId: String,
    val chat: ChatSummary,
    val messages: List<Message>,
    /** A code session's plan */
    val plan: Plan? = null,
) : Frame

@Serializable @SerialName("turn.started")
data class TurnStarted(
    val requestId: String,
    val chatId: String,
    val turnId: String,
    val userMessageId: String,
    val assistantMessageId: String,
) : Frame

@Serializable @SerialName("turn.token")
data class TurnToken(val turnId: String, val seq: Int, val text: String, val reset: Boolean? = null) : Frame

@Serializable @SerialName("turn.tool")
data class TurnTool(val turnId: String, val tool: ToolSummary) : Frame

@Serializable @SerialName("turn.approval")
data class TurnApproval(
    val turnId: String,
    val approvalId: String,
    val toolCallId: String,
    val kind: ApprovalKind,
    val title: String,
    val detail: String,
    val reason: String? = null,
    val warnings: List<String>? = null,
    val preview: String? = null,
) : Frame

@Serializable @SerialName("turn.approval.closed")
data class TurnApprovalClosed(val approvalId: String, val decision: ClosedDecision, val by: ClosedBy) : Frame

@Serializable @SerialName("turn.stats")
data class TurnStats(val turnId: String, val stats: Stats) : Frame

@Serializable @SerialName("turn.ended")
data class TurnEnded(
    val turnId: String,
    val outcome: TurnOutcome,
    val error: String? = null,
    val stats: Stats? = null,
    val title: String? = null,
) : Frame

@Serializable @SerialName("models")
data class Models(val requestId: String, val items: List<ModelInfo>) : Frame

@Serializable @SerialName("settings")
data class Settings(val requestId: String? = null, val values: SettingsValues) : Frame

/** A chat's mode changed, on either device */
@Serializable @SerialName("chat.mode")
data class ChatMode(val requestId: String? = null, val chatId: String, val permissionMode: PermissionMode) : Frame

/** A one-time pairing link for another device, its QR code as a PNG data URL, and when it stops working */
@Serializable @SerialName("pair.code")
data class PairCode(val requestId: String, val uri: String, val qr: String, val expiresAt: String) : Frame

@Serializable @SerialName("projects")
data class Projects(val requestId: String, val items: List<ProjectSummary>) : Frame

/** A folder's folders (no path: where to start), and the one above it */
@Serializable @SerialName("folders")
data class Folders(
    val requestId: String,
    val path: String? = null,
    val parent: String? = null,
    val items: List<FolderItem>,
    val truncated: Boolean? = null,
) : Frame
