package app.ghostel

fun main() {
  var now = 100L
  val calls = GhostelCallLifecycle { now }
  val first = checkNotNull(calls.request("A"))
  check(!calls.foreground)
  check(calls.request("A") == first)
  check(calls.request("B") == null)
  check(calls.promoted(first))
  check(calls.foreground)
  calls.recordControl("B", "ended")
  check(calls.forCall("B") == null)
  check(calls.current == first && calls.foreground)
  calls.recordControl("A", "call:accepted")
  check(calls.suppressIncoming("A"))
  check(!calls.isTerminal("A") && calls.foreground)
  check(calls.release(first))
  check(calls.request("B") == null)
  val second = checkNotNull(calls.request("C"))
  check(second.generation != first.generation)
  check(!calls.promoted(first))
  check(!calls.release(first))
  check(calls.current == second && !calls.foreground)
  check(calls.promoted(second))
  calls.recordControl("C", "unknown")
  check(!calls.isTerminal("C"))
  calls.recordControl("C", "call:ended")
  check(calls.isTerminal("C"))
  check(calls.release(second))
  check(calls.request("C") == null)
  now += 10 * 60 * 1000L
  check(!calls.suppressIncoming("A") && !calls.isTerminal("C"))
  check(calls.request("C") != null)
  check(GhostelCallLifecycle.controlAction("CALL:REJECTED") == "declined")
  check(GhostelCallLifecycle.controlAction("call_control") == null)
  println("Native lease lifecycle checks passed")
}
