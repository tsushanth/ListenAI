package com.listenai.ui.feedback

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.FilterChip
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import com.kreativekoala.usersignal.Answer
import com.kreativekoala.usersignal.FieldMode
import com.kreativekoala.usersignal.QuestionType
import com.listenai.R
import com.listenai.service.lifecycle.FeedbackPrompts
import com.listenai.service.lifecycle.FeedbackText
import com.listenai.service.lifecycle.ReadAloudSignals

/** Shows the pending prompt, if any: one question, an optional note, "Not now" and "Don't ask again". Draws nothing while the feature is off. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun FeedbackPromptHost() {
    val handle by FeedbackPrompts.pending.collectAsState()
    val h = handle ?: return
    val config = remember { ReadAloudSignals.config() }
    val question = h.form.questions.firstOrNull { it.type == QuestionType.CHIPS } ?: return
    var chosen by remember(h) { mutableStateOf<String?>(null) }
    var note by remember(h) { mutableStateOf("") }

    AlertDialog(
        onDismissRequest = { h.dismiss(); FeedbackPrompts.finished(h) },
        title = { Text(FeedbackText.prompt(h.form.id)?.let { stringResource(it) } ?: (question.prompt.resolve("en") ?: "")) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    question.options.forEach { o ->
                        FilterChip(selected = chosen == o.id, onClick = { chosen = o.id }, label = { Text(FeedbackText.option(h.form.id, o.id)?.let { stringResource(it) } ?: config.optionLabel(o, "en")) })
                    }
                }
                if (h.form.note == FieldMode.OPTIONAL) {
                    OutlinedTextField(
                        value = note, onValueChange = { note = it.take(500) }, modifier = Modifier,
                        label = { Text(stringResource(R.string.feedback_prompt_note_hint)) },
                    )
                }
            }
        },
        confirmButton = {
            TextButton(enabled = chosen != null, onClick = {
                chosen?.let { FeedbackPrompts.answer(h, Answer(chips = listOf(it), note = note.ifBlank { null })) }
                FeedbackPrompts.finished(h)
            }) { Text(stringResource(R.string.feedback_prompt_send)) }
        },
        dismissButton = {
            Column {
                TextButton(onClick = { h.dismiss(); FeedbackPrompts.finished(h) }) { Text(stringResource(R.string.feedback_prompt_not_now)) }
                TextButton(onClick = { h.dontAskAgain(); FeedbackPrompts.finished(h) }) { Text(stringResource(R.string.feedback_prompt_never)) }
            }
        },
    )
}
