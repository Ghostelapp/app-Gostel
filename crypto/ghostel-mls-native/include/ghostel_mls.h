#ifndef GHOSTEL_MLS_NATIVE_H
#define GHOSTEL_MLS_NATIVE_H
#include <stddef.h>
#include <stdint.h>
#ifdef __cplusplus
extern "C" {
#endif

uint32_t ghostel_mls_abi_version(void);
// Borrow input for the duration of this call. On success, returns owned UTF-8
// JSON bytes (not NUL terminated). Free exactly once with the returned length.
// NULL means boundary failure (out_len is zero if supplied).
uint8_t *ghostel_mls_invoke(const uint8_t *input, size_t input_len, size_t *out_len);
void ghostel_mls_free(uint8_t *data, size_t len);

#ifdef __cplusplus
}
#endif
#endif
