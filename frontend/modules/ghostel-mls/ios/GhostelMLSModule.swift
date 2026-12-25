import Foundation
import ExpoModulesCore
import GhostelMLSNative

public class GhostelMLSModule: Module {
    private let queue = DispatchQueue(label: "app.ghostel.mls", qos: .userInitiated)

    public func definition() -> ModuleDefinition {
        Name("GhostelMLS")
        AsyncFunction("abiVersion") { () -> Int in
            Int(ghostel_mls_abi_version())
        }.runOnQueue(queue)
        AsyncFunction("invoke") { (input: String) throws -> String in
            try GhostelMLSBridge.invoke(input)
        }.runOnQueue(queue)
    }
}
