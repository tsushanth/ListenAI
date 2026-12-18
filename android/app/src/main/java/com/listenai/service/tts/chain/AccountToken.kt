package com.listenai.service.tts.chain

import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeoutOrNull

/**
 * The signed-in account's Supabase access token for the speech authorize call (POST /api/realtime-tts/authorize). The backend
 * verifies it and counts the listening session for that account (daily free limit, usage counts; privacy policy section 3).
 * Never the text. Signed out, or the token cannot be had quickly: null, and the call goes with the anonymous `Bearer ` as before.
 */
object AccountToken {
    private const val TIMEOUT_MS = 3_000L

    /** `Bearer <token>` when there is a usable token, else `Bearer ` (what the app always sent). */
    fun bearer(token: String?): String = if (!token.isNullOrBlank() && token.none { it.isWhitespace() }) "Bearer $token" else "Bearer "

    /**
     * Blocking: the token from the app's existing sign-in (the same source account deletion and article extraction use), or null.
     * Refreshes it when it is about to expire (one network call at most, bounded by [TIMEOUT_MS]). Call it from an IO thread.
     */
    fun current(): String? = runCatching {
        val voice = org.koin.core.context.GlobalContext.getOrNull()?.get<com.listenai.service.voice.VoiceCloningService>() ?: return null
        val auth = voice.authState ?: return null
        if (!auth.isSignedIn.value) return null
        runBlocking { withTimeoutOrNull(TIMEOUT_MS) { auth.accessToken() } }
    }.getOrNull()?.takeIf { it.isNotBlank() }
}
