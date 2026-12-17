package app.ghostel.mls

// Experimental adapter: execute on a background dispatcher, not the UI thread.
internal object NativeMls {
    init { System.loadLibrary("ghostel_mls_jni") }

    private external fun abiVersion(): Int
    private external fun invokeBytes(input: ByteArray): ByteArray?

    fun version(): Int = abiVersion()

    fun invoke(request: String): String {
        check(abiVersion() == 1) { "Incompatible MLS native ABI" }
        val input = request.toByteArray(Charsets.UTF_8)
        try {
            val result = invokeBytes(input) ?: error("MLS native boundary failed")
            try {
                return result.decodeToString(throwOnInvalidSequence = true)
            } finally {
                result.fill(0)
            }
        } finally {
            input.fill(0)
        }
    }
}
