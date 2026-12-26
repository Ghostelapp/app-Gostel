package app.ghostel

import android.content.Context
import android.content.Intent
import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID

/** Small app-private journal. Explicit actions survive process death until
 * handed to the authenticated engine. Generic notification opens are not stored. */
internal object GhostelNativeActionJournal {
  private const val TTL_MS = 90_000L
  private const val MAX_EVENTS = 16
  private const val KEY = "pending"
  private fun prefs(context: Context) =
    context.getSharedPreferences("ghostel_native_actions_v1", Context.MODE_PRIVATE)

  private fun read(context: Context): MutableList<JSONObject> {
    val now = System.currentTimeMillis()
    val result = mutableListOf<JSONObject>()
    try {
      val array = JSONArray(prefs(context).getString(KEY, "[]") ?: "[]")
      for (i in 0 until array.length()) {
        val event = array.optJSONObject(i) ?: continue
        val age = now - event.optLong("created_at")
        if (age in 0..TTL_MS) result.add(event)
      }
    } catch (_: Exception) { /* fail closed on invalid storage */ }
    return result
  }

  private fun write(context: Context, events: List<JSONObject>): Boolean =
    prefs(context).edit().putString(KEY, JSONArray(events).toString()).commit()

  @Synchronized fun offer(context: Context, intent: Intent): Boolean {
    val action = intent.getStringExtra("ghostel_call_action").orEmpty()
    val id = intent.getStringExtra("call_id").orEmpty()
    if (action !in listOf("answer", "decline") || id.length !in 1..128) return false
    val events = read(context)
    // Keep only the newest explicit action for each call. A late ACK for the
    // old ID cannot remove the replacement. Duplicate taps do not extend TTL.
    val previous = events.firstOrNull { it.optString("call_id") == id }
    if (previous?.optString("action") == action) return true
    if (previous != null) events.remove(previous)
    if (events.size >= MAX_EVENTS) return false
    events.add(JSONObject().apply {
      put("event_id", UUID.randomUUID().toString())
      put("call_id", id)
      put("action", action)
      put("created_at", System.currentTimeMillis())
    })
    return write(context, events)
  }

  @Synchronized fun peek(context: Context): JSONObject? {
    val events = read(context)
    return events.firstOrNull()
  }

  @Synchronized fun contains(context: Context, eventId: String): Boolean =
    read(context).any { it.optString("event_id") == eventId }

  @Synchronized fun acknowledge(context: Context, eventId: String): Boolean {
    val events = read(context)
    events.removeAll { it.optString("event_id") == eventId }
    return write(context, events)
  }
}
