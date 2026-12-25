package app.ghostel.mls

import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class GhostelMLSModule : Module() {
    override fun definition() = ModuleDefinition {
        Name("GhostelMLS")
        AsyncFunction("abiVersion") { NativeMls.version() }.runOnQueue(Queues.DEFAULT)
        AsyncFunction("invoke") { input: String -> NativeMls.invoke(input) }.runOnQueue(Queues.DEFAULT)
    }
}
