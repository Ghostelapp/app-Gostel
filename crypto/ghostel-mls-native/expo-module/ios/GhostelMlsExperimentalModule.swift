import ExpoModulesCore
import GhostelMLSNative

public class GhostelMlsExperimentalModule: Module {
    public func definition() -> ModuleDefinition {
        Name("GhostelMlsExperimental")
        AsyncFunction("abiVersion") { () -> Int in
            Int(ghostel_mls_abi_version())
        }
        AsyncFunction("invoke") { (input: String) throws -> String in
            try GhostelMLSBridge.invoke(input)
        }
    }
}
