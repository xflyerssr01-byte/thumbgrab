#include <jni.h>
#include <android/log.h>
#include <stdlib.h>
#include <string.h>
#include "whisper.h"

#define UNUSED(x) (void)(x)
#define TAG "ThumbGrabWhisper"

#define LOGI(...) __android_log_print(ANDROID_LOG_INFO, TAG, __VA_ARGS__)
#define LOGW(...) __android_log_print(ANDROID_LOG_WARN, TAG, __VA_ARGS__)

// Language auto-detected by a previous whisper_full call in "auto" mode,
// reused for later chunks so detection runs only once per file (owned copy).
static char *detected_lang = NULL;

static char *dup_string(const char *s) {
    size_t len = strlen(s) + 1;
    char *copy = (char *) malloc(len);
    if (copy) memcpy(copy, s, len);
    return copy;
}

// JNI glue for com.thumbgrab.app.WhisperNative, adapted from the upstream
// whisper.cpp Android example (examples/whisper.android jni.c).
// Method names must match WhisperNative.java exactly.

JNIEXPORT jlong JNICALL
Java_com_thumbgrab_app_WhisperNative_initContext(
        JNIEnv *env, jclass thiz, jstring model_path_str) {
    UNUSED(thiz);
    // A new model/context invalidates any previously auto-detected language.
    if (detected_lang) {
        free(detected_lang);
        detected_lang = NULL;
    }
    const char *model_path_chars = (*env)->GetStringUTFChars(env, model_path_str, NULL);
    if (!model_path_chars) return 0;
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
        jfloatArray audio_data, jstring language_str, jstring vad_model_path_str) {
    UNUSED(thiz);
    struct whisper_context *context = (struct whisper_context *) context_ptr;
    if (!context) return -1;
    if (!audio_data) return -2;
    jfloat *audio_data_arr = (*env)->GetFloatArrayElements(env, audio_data, NULL);
    const jsize audio_data_length = (*env)->GetArrayLength(env, audio_data);
    if (!audio_data_arr && audio_data_length > 0) return -3;

    // Keep the owned UTF-chars pointers separate from the effective strings:
    // releasing a static string ("auto"/cached) instead of the owned buffer
    // is JNI misuse and crashes ART.
    const char *lang_owned = NULL;
    if (language_str) {
        lang_owned = (*env)->GetStringUTFChars(env, language_str, NULL);
    }
    int use_auto = (!lang_owned || lang_owned[0] == '\0' || strcmp(lang_owned, "auto") == 0);
    const char *language = lang_owned;
    if (use_auto) {
        language = detected_lang ? detected_lang : "auto";
    }

    const char *vad_owned = NULL;
    if (vad_model_path_str) {
        vad_owned = (*env)->GetStringUTFChars(env, vad_model_path_str, NULL);
    }
    int use_vad = (vad_owned && vad_owned[0] != '\0');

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
    // Silero VAD like faster-whisper's vad_filter=True: skip silence/music so
    // windows with no speech return fast instead of hallucinating text.
    params.vad = use_vad;
    params.vad_model_path = use_vad ? vad_owned : NULL;

    whisper_reset_timings(context);
    int ret = whisper_full(context, params, audio_data_arr, audio_data_length);
    LOGI("whisper_full: samples=%d threads=%d lang=%s vad=%d ret=%d segments=%d",
         (int) audio_data_length, (int) num_threads,
         language ? language : "(default)", use_vad, ret,
         ret == 0 ? whisper_full_n_segments(context) : -1);

    if (ret == 0 && use_auto && !detected_lang && whisper_full_n_segments(context) > 0) {
        int lang_id = whisper_full_lang_id(context);
        if (lang_id >= 0) {
            const char *str = whisper_lang_str(lang_id);
            if (str) detected_lang = dup_string(str);
        }
    }

    if (lang_owned) {
        (*env)->ReleaseStringUTFChars(env, language_str, lang_owned);
    }
    if (vad_owned) {
        (*env)->ReleaseStringUTFChars(env, vad_model_path_str, vad_owned);
    }
    (*env)->ReleaseFloatArrayElements(env, audio_data, audio_data_arr, JNI_ABORT);
    return ret;
}

JNIEXPORT void JNICALL
Java_com_thumbgrab_app_WhisperNative_clearDetectedLanguage(
        JNIEnv *env, jclass thiz) {
    UNUSED(env);
    UNUSED(thiz);
    if (detected_lang) {
        free(detected_lang);
        detected_lang = NULL;
    }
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
