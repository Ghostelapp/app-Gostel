//! Experimental native FFI for the existing Ghostel MLS JSON contract.
//! No networking, persistence, cryptographic protocol changes or fallback.
use std::{panic::catch_unwind, ptr, slice, str};
use zeroize::Zeroize;

const MAX_INPUT: usize = 48 * 1024 * 1024;

/// ABI version for mobile adapters; responses use the existing bridge schema.
#[no_mangle]
pub extern "C" fn ghostel_mls_abi_version() -> u32 {
    1
}

/// # Safety
/// For non-null input with 0 < input_len <= MAX_INPUT, input must point to
/// input_len readable bytes for this call; a non-null out_len must
/// point to a writable, aligned size_t, with no overlap with the input.
/// The caller must free a non-null result once with its exact returned length.
/// Null indicates a boundary failure; protocol failures use JSON error objects.
#[no_mangle]
pub unsafe extern "C" fn ghostel_mls_invoke(
    input: *const u8,
    input_len: usize,
    out_len: *mut usize,
) -> *mut u8 {
    if out_len.is_null() {
        return ptr::null_mut();
    }
    unsafe { out_len.write(0) };
    if input.is_null() || input_len == 0 || input_len > MAX_INPUT {
        return ptr::null_mut();
    }
    let result = catch_unwind(|| {
        let input = unsafe { slice::from_raw_parts(input, input_len) };
        let request = str::from_utf8(input).ok()?;
        Some(ghostel_mls::bridge::invoke(request).into_bytes().into_boxed_slice())
    });
    let Ok(Some(bytes)) = result else {
        return ptr::null_mut();
    };
    let len = bytes.len();
    unsafe { out_len.write(len) };
    // Transfer allocation to the caller; the matching free uses this exact len.
    Box::into_raw(bytes) as *mut u8
}

/// # Safety
/// data and len must be the exact pair returned by ghostel_mls_invoke,
/// not previously freed or accessed concurrently. Null is a no-op.
#[no_mangle]
pub unsafe extern "C" fn ghostel_mls_free(data: *mut u8, len: usize) {
    if !data.is_null() {
        let mut bytes = unsafe { Box::from_raw(ptr::slice_from_raw_parts_mut(data, len)) };
        bytes.as_mut().zeroize();
        // Box deallocates with the original Rust allocator.
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};

    fn request(state: Value, command: Value) -> Value {
        json!({
            "device": {"user_id": "test-alice", "device_id": "phone"},
            "master": "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
            "state": state,
            "command": command
        })
    }

    fn native(input: &str) -> Value {
        let mut len = 0;
        let result = unsafe { ghostel_mls_invoke(input.as_ptr(), input.len(), &mut len) };
        assert!(!result.is_null());
        let parsed = serde_json::from_slice(unsafe { slice::from_raw_parts(result, len) });
        unsafe { ghostel_mls_free(result, len) };
        parsed.expect("valid bridge JSON")
    }

    #[test]
    fn state_round_trip_between_existing_and_native_bridge() {
        let identity = request(Value::Null, json!({"op":"identity"}));
        let original: Value = serde_json::from_str(&ghostel_mls::bridge::invoke(
            &identity.to_string(),
        )).unwrap();
        assert!(original["state"].is_string());
        let via_native = native(&request(original["state"].clone(), json!({"op":"identity"})).to_string());
        assert_eq!(via_native["output"], original["output"]);
        assert!(via_native["state"].is_string());
        let reopened: Value = serde_json::from_str(&ghostel_mls::bridge::invoke(
            &request(via_native["state"].clone(), json!({"op":"identity"})).to_string(),
        )).unwrap();
        assert_eq!(reopened["output"], original["output"]);
    }

    #[test]
    fn rejects_wrong_master_without_returning_state() {
        let original = native(&request(Value::Null, json!({"op":"identity"})).to_string());
        assert!(original["state"].is_string());
        let mut bad = request(original["state"].clone(), json!({"op":"identity"}));
        bad["master"] = json!("AQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=");
        let result = native(&bad.to_string());
        assert!(result["error"].is_string());
        assert!(result.get("state").is_none());
    }

    #[test]
    fn malformed_json_is_protocol_error_without_state() {
        let result = native("{");
        assert!(result["error"].is_string());
        assert!(result.get("state").is_none());
    }

    #[test]
    fn invalid_boundary_input_has_no_allocation() {
        let mut len = 99;
        let one = [255u8];
        // Oversize rejected before dereferencing; a one-byte buffer is enough.
        for (input, size) in [(ptr::null(), 1), (one.as_ptr(), 0), (one.as_ptr(), MAX_INPUT + 1), (one.as_ptr(), 1)] {
            let result = unsafe { ghostel_mls_invoke(input, size, &mut len) };
            assert!(result.is_null());
            assert_eq!(len, 0);
        }
        let result = unsafe { ghostel_mls_invoke(one.as_ptr(), 1, ptr::null_mut()) };
        assert!(result.is_null());
        unsafe { ghostel_mls_free(ptr::null_mut(), 0) };
        assert_eq!(ghostel_mls_abi_version(), 1);
    }
}
