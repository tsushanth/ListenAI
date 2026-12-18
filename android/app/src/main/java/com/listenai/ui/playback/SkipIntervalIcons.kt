package com.listenai.ui.playback

import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.FastForward
import androidx.compose.material.icons.filled.FastRewind
import androidx.compose.material.icons.filled.Forward10
import androidx.compose.material.icons.filled.Forward30
import androidx.compose.material.icons.filled.Forward5
import androidx.compose.material.icons.filled.Replay10
import androidx.compose.material.icons.filled.Replay30
import androidx.compose.material.icons.filled.Replay5
import androidx.compose.ui.graphics.vector.ImageVector

/**
 * Player skip-button icons for the Settings skip interval. Material has numbered icons only for 5, 10 and 30 seconds;
 * other intervals (15, 60) use the generic rewind / fast-forward icons.
 */
internal object SkipIntervalIcons {
    fun back(seconds: Int): ImageVector = when (seconds) {
        5 -> Icons.Default.Replay5
        10 -> Icons.Default.Replay10
        30 -> Icons.Default.Replay30
        else -> Icons.Default.FastRewind
    }

    fun forward(seconds: Int): ImageVector = when (seconds) {
        5 -> Icons.Default.Forward5
        10 -> Icons.Default.Forward10
        30 -> Icons.Default.Forward30
        else -> Icons.Default.FastForward
    }
}
