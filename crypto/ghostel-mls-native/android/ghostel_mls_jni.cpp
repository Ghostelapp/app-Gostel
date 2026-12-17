#include <jni.h>
#include <limits>
#include "ghostel_mls.h"

extern "C" JNIEXPORT jint JNICALL
Java_app_ghostel_mls_NativeMls_abiVersion(JNIEnv*, jobject) {
    return static_cast<jint>(ghostel_mls_abi_version());
}

extern "C" JNIEXPORT jbyteArray JNICALL
Java_app_ghostel_mls_NativeMls_invokeBytes(JNIEnv* env, jobject, jbyteArray input) {
    if (!input) return nullptr;
    const jsize size = env->GetArrayLength(input);
    if (size <= 0 || size > 48 * 1024 * 1024) return nullptr;
    jbyte* bytes = env->GetByteArrayElements(input, nullptr);
    if (!bytes) return nullptr;
    size_t outputLength = 0;
    uint8_t* output = ghostel_mls_invoke(
        reinterpret_cast<const uint8_t*>(bytes), static_cast<size_t>(size), &outputLength);
    env->ReleaseByteArrayElements(input, bytes, JNI_ABORT);
    if (!output) return nullptr;
    jbyteArray result = nullptr;
    if (outputLength <= static_cast<size_t>(std::numeric_limits<jsize>::max())) {
        result = env->NewByteArray(static_cast<jsize>(outputLength));
        if (result) {
            env->SetByteArrayRegion(result, 0, static_cast<jsize>(outputLength),
                                    reinterpret_cast<const jbyte*>(output));
        }
    }
    ghostel_mls_free(output, outputLength);
    return env->ExceptionCheck() ? nullptr : result;
}
