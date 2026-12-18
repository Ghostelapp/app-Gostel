package app.ghostel

/** Main-thread-owned lease: a delayed intent may never promote or stop a newer call. */
internal class GhostelCallLifecycle(private val nowMs: () -> Long = { System.nanoTime() / 1_000_000L }) {
  data class Ticket(val callId: String, val generation: Long)
  var current: Ticket? = null
    private set
  var foreground: Boolean = false
    private set
  private var generation = 0L
  private val terminal = linkedMapOf<String, Long>()
  private val silenced = linkedMapOf<String, Long>()
  private fun prune(map: MutableMap<String, Long>) {
    val now = nowMs()
    map.entries.removeAll { now - it.value >= 10 * 60 * 1000L }
    while (map.size > 256) map.remove(map.keys.first())
  }
  @Synchronized fun recordControl(callId: String, action: String) {
    if (callId.isBlank() || callId.length > 128) return
    val normalized = controlAction(action) ?: return
    silenced[callId] = nowMs(); prune(silenced)
    if (normalized != "accepted") { terminal[callId] = nowMs(); prune(terminal) }
  }
  @Synchronized fun suppressIncoming(callId: String): Boolean { prune(silenced); return silenced.containsKey(callId) }
  @Synchronized fun isTerminal(callId: String): Boolean { prune(terminal); return terminal.containsKey(callId) }

  fun request(callId: String): Ticket? {
    if (callId.isBlank() || callId.length > 128 || isTerminal(callId)) return null
    current?.let { return if (it.callId == callId) it else null }
    return Ticket(callId, ++generation).also { current = it; foreground = false }
  }

  fun promoted(ticket: Ticket): Boolean {
    if (current != ticket) return false
    foreground = true
    return true
  }

  fun release(ticket: Ticket): Boolean {
    if (current != ticket) return false
    current = null
    foreground = false
    return true
  }

  fun forCall(callId: String): Ticket? = current?.takeIf { it.callId == callId }

  companion object {
    fun controlAction(raw: String): String? {
      val action = raw.trim().lowercase(java.util.Locale.ROOT).removePrefix("call:")
      return when (action) {
        "accepted", "accept", "answered" -> "accepted"
        "ended", "end" -> "ended"
        "declined", "rejected", "reject" -> "declined"
        "cancelled", "canceled", "cancel" -> "cancelled"
        "missed", "timeout", "timed_out", "failed" -> action
        else -> null
      }
    }
  }
}
