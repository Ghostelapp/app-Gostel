import Foundation
import GhostelMLSNative

// Experimental adapter; caller must use a background queue and commit state
// atomically before exposing output. Never logs requests or replies.
enum GhostelMLSBridgeError: Error {
    case incompatibleABI, boundaryFailure, invalidUTF8
}

enum GhostelMLSBridge {
    static func invoke(_ request: String) throws -> String {
        guard ghostel_mls_abi_version() == 1 else {
            throw GhostelMLSBridgeError.incompatibleABI
        }
        var input = Array(request.utf8)
        defer { input.withUnsafeMutableBufferPointer { buf in
            for index in buf.indices { buf[index] = 0 }
        } }
        var length = 0
        let result = input.withUnsafeBufferPointer {
            ghostel_mls_invoke($0.baseAddress, $0.count, &length)
        }
        guard let result else { throw GhostelMLSBridgeError.boundaryFailure }
        defer { ghostel_mls_free(result, length) }
        guard let response = String(bytes: UnsafeBufferPointer(start: result, count: length), encoding: .utf8) else {
            throw GhostelMLSBridgeError.invalidUTF8
        }
        return response
    }
}
