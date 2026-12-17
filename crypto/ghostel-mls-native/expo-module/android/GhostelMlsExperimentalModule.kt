package app.ghostel.mls

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class GhostelMlsExperimentalModule : Module() {
    override fun definition() = ModuleDefinition {
        Name("GhostelMlsExperimental")
        AsyncFunction("abiVersion") { NativeMls.version() }
        AsyncFunction("invoke") { input: String -> NativeMls.invoke(input) }
    }
}
