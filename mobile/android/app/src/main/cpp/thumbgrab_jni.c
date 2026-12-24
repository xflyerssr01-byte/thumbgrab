#include <jni.h>
#include <android/log.h>
#include <stdlib.h>
#include <string.h>
#include "whisper.h"

#define UNUSED(x) (void)(x)
#define TAG "ThumbGrabWhisper"

#define LOGI(...) __android_log_print(ANDROID_LOG_INFO, TAG, __VA_ARGS__)
#define LOGW(...) __android_log_print(ANDROID_LOG_WARN, TAG, __VA_ARGS__)

// JNI glue for com.thumbgrab.app.WhisperNative, adapted from the upstream
// whisper.cpp Android example (examples/whisper.android jni.c).
// Method names must match WhisperNative.java exactly.

JNIEXPORT jlong JNICALL
Java_com_thumbgrab_app_WhisperNative_initContext(
        JNIEnv *env, jclass thiz, jstring model_path_str) {
    UNUSED(thiz);
    const char *model_path_chars = (*env)->GetStringUTFChars(env, model_path_str, NULL);
    struct whisper_context *context =
        whisper_init_from_file_with_params(model_path_chars, whisper_context_default_params());
    (*env)->ReleaseStringUTFChars(env, model_path_str, model_path_chars);
    return (jlong) context;
}

JNIEXPORT void JNICALL
Java_com_thumbgrab_app_WhisperNative_freeContext(
        JNIEnv *env, jclass thiz, jlong context_ptr) {
    UNUSED(env);
    UNUSED(thiz);
    struct whisper_context *context = (struct whisper_context *) context_ptr;
    if (context) {
        whisper_free(context);
    }
}

JNIEXPORT jint JNICALL
Java_com_thumbgrab_app_WhisperNative_fullTranscribe(
        JNIEnv *env, jclass thiz, jlong context_ptr, jint num_threads,
        jfloatArray audio_data, jstring language_str) {
    UNUSED(thiz);
    struct whisper_context *context = (struct whisper_context *) context_ptr;
    if (!context) return -1;
    jfloat *audio_data_arr = (*env)->GetFloatArrayElements(env, audio_data, NULL);
    const jsize audio_data_length = (*env)->GetArrayLength(env, audio_data);

    const char *language = NULL;
    if (language_str) {
        language = (*env)->GetStringUTFChars(env, language_str, NULL);
        if (language && language[0] == '\0') {
            language = "auto";
        }
    }

    struct whisper_full_params params = whisper_full_default_params(WHISPER_SAMPLING_GREEDY);
    params.print_realtime = false;
    params.print_progress = false;
    params.print_timestamps = false;
    params.print_special = false;
    params.translate = false;
    if (language) {
        params.language = language;
    }
    params.n_threads = num_threads;
    params.offset_ms = 0;
    params.no_context = true;
    params.single_segment = false;

    whisper_reset_timings(context);
    int ret = whisper_full(context, params, audio_data_arr, audio_data_length);

    if (language_str && language) {
        (*env)->ReleaseStringUTFChars(env, language_str, language);
    }
    (*env)->ReleaseFloatArrayElements(env, audio_data, audio_data_arr, JNI_ABORT);
    return ret;
}

JNIEXPORT jint JNICALL
Java_com_thumbgrab_app_WhisperNative_getTextSegmentCount(
        JNIEnv *env, jclass thiz, jlong context_ptr) {
    UNUSED(env);
    UNUSED(thiz);
    struct whisper_context *context = (struct whisper_context *) context_ptr;
    return whisper_full_n_segments(context);
}

JNIEXPORT jstring JNICALL
Java_com_thumbgrab_app_WhisperNative_getTextSegment(
        JNIEnv *env, jclass thiz, jlong context_ptr, jint index) {
    UNUSED(thiz);
    struct whisper_context *context = (struct whisper_context *) context_ptr;
    const char *text = whisper_full_get_segment_text(context, index);
    return (*env)->NewStringUTF(env, text ? text : "");
}

JNIEXPORT jlong JNICALL
Java_com_thumbgrab_app_WhisperNative_getTextSegmentT0(
        JNIEnv *env, jclass thiz, jlong context_ptr, jint index) {
    UNUSED(env);
    UNUSED(thiz);
    struct whisper_context *context = (struct whisper_context *) context_ptr;
    return whisper_full_get_segment_t0(context, index);
}

JNIEXPORT jlong JNICALL
Java_com_thumbgrab_app_WhisperNative_getTextSegmentT1(
        JNIEnv *env, jclass thiz, jlong context_ptr, jint index) {
    UNUSED(env);
    UNUSED(thiz);
    struct whisper_context *context = (struct whisper_context *) context_ptr;
    return whisper_full_get_segment_t1(context, index);
}
