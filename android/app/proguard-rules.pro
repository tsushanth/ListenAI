# R8 rules for the release build (minify + resource shrinking are on).
# Libraries that ship their own consumer rules (OkHttp, Okio, Compose, Koin, Room,
# RevenueCat, Firebase, Play services, WorkManager, Media3) need nothing here.

# Readable crash stack traces in Play (deobfuscated with the mapping.txt in the AAB).
-keepattributes SourceFile,LineNumberTable
-renamesourcefileattribute SourceFile
-keepattributes Signature,InnerClasses,EnclosingMethod,*Annotation*

# --- Gson (Retrofit converter-gson 2.9 pulls a Gson without R8 rules) ---
# Every class Gson reads or writes by reflection must keep its field names.
-keep class com.listenai.data.models.** { *; }
-keep class com.listenai.data.remote.** { *; }
-keep class com.listenai.service.import_content.** { *; }
-keep class com.listenai.service.voice.VoiceCloningService$* { *; }
# TypeToken anonymous subclasses need their generic signature (Room Converters).
-keep class com.google.gson.reflect.TypeToken { *; }
-keep class * extends com.google.gson.reflect.TypeToken
-keepclassmembers,allowobfuscation class * { @com.google.gson.annotations.SerializedName <fields>; }
-dontwarn sun.misc.**

# --- Retrofit 2.9 full-mode rules (added upstream in 2.10) ---
-keep,allowobfuscation,allowshrinking interface retrofit2.Call
-keep,allowobfuscation,allowshrinking class retrofit2.Response
-keep,allowobfuscation,allowshrinking class kotlin.coroutines.Continuation
-if interface * { @retrofit2.http.* <methods>; }
-keep,allowobfuscation interface <1>
-dontwarn retrofit2.**

# --- ONNX Runtime: the AAR ships no consumer rules and its JNI code looks up
# ai.onnxruntime classes, constructors and fields by name. ---
-keep class ai.onnxruntime.** { *; }

# --- PDFBox and EPUB import (resource lookups and reflection inside the libraries) ---
-dontwarn com.gemalto.jp2.**
-dontwarn org.bouncycastle.**
-dontwarn org.apache.**
-keep class com.tom_roush.pdfbox.** { *; }
-keep class nl.siegmann.epublib.** { *; }
-dontwarn nl.siegmann.epublib.**
-dontwarn org.xmlpull.**
-dontwarn org.slf4j.**

# --- Google API client (Drive and similar use @Key fields by reflection) ---
-keep class com.google.api.** { *; }
-dontwarn com.google.api.**

# Room: generated _Impl classes are found by name.
-keep class * extends androidx.room.RoomDatabase { <init>(); }
-dontwarn androidx.room.paging.**

# Firebase component registrars are instantiated by name from manifest metadata.
-keep class * implements com.google.firebase.components.ComponentRegistrar { <init>(); }

# WorkManager 2.9 instantiates its InputMerger by reflection; R8 full mode strips the
# no-arg constructor and every worker then fails ("Could not create Input Merger").
-keep class * extends androidx.work.InputMerger { <init>(); }
