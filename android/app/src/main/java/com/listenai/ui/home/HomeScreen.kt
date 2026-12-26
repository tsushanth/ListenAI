package com.listenai.ui.home

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.listenai.R
import com.listenai.data.models.Article
import com.listenai.ui.theme.*
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.emptyFlow

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun HomeScreen(
    /** Called with the tapped quick action's key: text, document, scan, url or mail. */
    onNavigateToImport: (String) -> Unit = {},
    onOpenArticle: (String) -> Unit = {},
    // Supplied by NavGraph. No Koin default here, so HomeScreen() still works in tests/previews without Koin.
    inProgressArticles: Flow<List<Article>> = emptyFlow(),
    /** The bundled sample article (new installs only, see SampleArticle); null when there is none or it was deleted. */
    sampleArticle: Article? = null,
    /** The sample played to the end once on this install. */
    sampleFinished: Boolean = false,
    /** The library holds something the user added themselves; then neither sample card is shown. */
    hasOwnContent: Boolean = true,
    samplePlaying: Boolean = false,
    onPlaySample: (Article) -> Unit = {},
) {
    val scrollState = rememberScrollState()
    // The sample has its own card; "Continue listening" is for the user's own documents.
    val resumeArticle = inProgressArticles.collectAsState(initial = emptyList()).value
        .firstOrNull { !com.listenai.service.sample.SampleArticle.isSample(it.id) }

    // MainScreen already wraps every screen in a Scaffold that reserves the top
    // system-bar inset, so this deliberately doesn't nest a second Scaffold here —
    // that double-reserved the top inset and pushed the hero down by roughly twice
    // the status bar's height.
    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(BackgroundLight)
            .verticalScroll(scrollState)
    ) {
        HeroBanner()

        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp)
        ) {
            if (!hasOwnContent) {
                if (sampleFinished) {
                    SampleDoneCard(onActionClick = onNavigateToImport)
                } else if (sampleArticle != null) {
                    SampleCard(article = sampleArticle, playing = samplePlaying, onPlay = { onPlaySample(sampleArticle) })
                }
            }
            resumeArticle?.let { article ->
                ContinueListeningCard(article = article, onClick = { onOpenArticle(article.id) })
            }
            QuickActionsSection(onActionClick = onNavigateToImport)
        }
    }
}

/** New install: the bundled sample with one Play button. The whole card is the button, so it is one tap anywhere. */
@Composable
private fun SampleCard(article: Article, playing: Boolean, onPlay: () -> Unit) {
    val playLabel = stringResource(R.string.sample_play)
    Surface(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(20.dp),
        color = Color.White,
        border = BorderStroke(1.dp, ListenCardBorder),
        onClick = onPlay
    ) {
        Row(
            modifier = Modifier.padding(16.dp),
            horizontalArrangement = Arrangement.spacedBy(16.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Text(
                    text = stringResource(R.string.sample_card_label),
                    style = MaterialTheme.typography.labelLarge,
                    color = ListenInkSecondary
                )
                Text(
                    text = article.displayTitle,
                    style = MaterialTheme.typography.bodyLarge,
                    fontWeight = FontWeight.Bold,
                    color = ListenInk,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis
                )
                Text(
                    text = stringResource(R.string.sample_card_line),
                    style = MaterialTheme.typography.bodySmall,
                    color = ListenInkSecondary
                )
            }
            FilledIconButton(
                onClick = onPlay,
                modifier = Modifier.size(56.dp),
                colors = IconButtonDefaults.filledIconButtonColors(containerColor = ListenAmber, contentColor = Color.White)
            ) {
                Icon(
                    imageVector = if (playing) Icons.Filled.Pause else Icons.Filled.PlayArrow,
                    contentDescription = playLabel,
                    modifier = Modifier.size(32.dp)
                )
            }
        }
    }
}

/** After the sample played to the end: the three ways to add something of their own. */
@Composable
private fun SampleDoneCard(onActionClick: (String) -> Unit) {
    Surface(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(20.dp),
        color = Color.White,
        border = BorderStroke(1.dp, ListenCardBorder)
    ) {
        Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(
                text = stringResource(R.string.sample_done_title),
                style = MaterialTheme.typography.bodyLarge,
                fontWeight = FontWeight.Bold,
                color = ListenInk
            )
            Text(
                text = stringResource(R.string.sample_done_line),
                style = MaterialTheme.typography.bodySmall,
                color = ListenInkSecondary
            )
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                listOf(
                    Triple("url", R.string.sample_done_link, Icons.Default.Link),
                    Triple("document", R.string.sample_done_pdf, Icons.Default.Description),
                    Triple("text", R.string.sample_done_text, Icons.Default.TextFields),
                ).forEach { (key, label, icon) ->
                    FilledTonalButton(onClick = { onActionClick(key) }, modifier = Modifier.weight(1f)) {
                        Icon(icon, contentDescription = null, modifier = Modifier.size(18.dp))
                        Spacer(Modifier.width(6.dp))
                        Text(stringResource(label), maxLines = 1)
                    }
                }
            }
        }
    }
}

/** Resumes the most recently touched unfinished, unarchived article. */
@Composable
private fun ContinueListeningCard(article: Article, onClick: () -> Unit) {
    Surface(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(20.dp),
        color = Color.White,
        border = BorderStroke(1.dp, ListenCardBorder),
        onClick = onClick
    ) {
        Column(
            modifier = Modifier.padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            Text(
                text = stringResource(R.string.widget_resume),
                style = MaterialTheme.typography.labelLarge,
                color = ListenInkSecondary
            )
            Text(
                text = article.displayTitle,
                style = MaterialTheme.typography.bodyLarge,
                fontWeight = FontWeight.Bold,
                color = ListenInk,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis
            )
            if (article.totalDuration > 0) {
                LinearProgressIndicator(
                    progress = { (article.lastPosition.toFloat() / article.totalDuration).coerceIn(0f, 1f) },
                    modifier = Modifier.fillMaxWidth().clip(CircleShape),
                    color = ListenAmber,
                    trackColor = ListenCreamTile
                )
            }
        }
    }
}

/**
 * The hero moment: a warm diagonal wash carrying a small icon cluster (mic +
 * waveform, echoing "type it, hear it") and the one thing we want said here —
 * everything below stays quiet white so this is what people remember.
 */
@Composable
private fun HeroBanner() {
    Box(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(bottomStart = 28.dp, bottomEnd = 28.dp))
            .background(
                Brush.linearGradient(
                    colors = listOf(ListenHeroPink, ListenHeroLavender)
                )
            )
            .padding(horizontal = 20.dp)
            .padding(top = 8.dp, bottom = 24.dp)
    ) {
        Column {
            Spacer(Modifier.height(24.dp))

            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(140.dp),
                contentAlignment = Alignment.Center
            ) {
                HeroGlyphCluster()
            }

            Spacer(Modifier.height(20.dp))

            // No upgrade button here: ReadAloud is free, and the paywall appears only at the free daily limit.
            Text(
                text = stringResource(R.string.promo_title),
                style = MaterialTheme.typography.titleLarge,
                fontWeight = FontWeight.Bold,
                color = ListenInk,
                modifier = Modifier.fillMaxWidth()
            )
        }
    }
}

@Composable
private fun HeroGlyphCluster() {
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy((-12).dp)
    ) {
        HeroGlyphTile(icon = Icons.Filled.GraphicEq, rotationDeg = -8f)
        HeroGlyphTile(icon = Icons.Filled.Mic, size = 92.dp, rotationDeg = 0f, elevated = true)
        HeroGlyphTile(icon = Icons.Filled.Headphones, rotationDeg = 8f)
    }
}

@Composable
private fun HeroGlyphTile(
    icon: ImageVector,
    size: Dp = 68.dp,
    rotationDeg: Float,
    elevated: Boolean = false
) {
    Surface(
        modifier = Modifier
            .size(size)
            .rotate(rotationDeg),
        shape = RoundedCornerShape(20.dp),
        color = Color.White,
        shadowElevation = if (elevated) 8.dp else 2.dp
    ) {
        Box(contentAlignment = Alignment.Center) {
            Icon(
                imageVector = icon,
                contentDescription = null,
                tint = ListenAmber,
                modifier = Modifier.size(size / 2.2f)
            )
        }
    }
}

@Composable
private fun QuickActionsSection(
    onActionClick: (String) -> Unit
) {
    Column(
        verticalArrangement = Arrangement.spacedBy(16.dp)
    ) {
        Text(
            text = stringResource(R.string.quick_actions_title),
            style = MaterialTheme.typography.titleLarge,
            fontWeight = FontWeight.Bold,
            color = ListenInk,
            modifier = Modifier.padding(horizontal = 4.dp)
        )

        Surface(
            modifier = Modifier.fillMaxWidth(),
            shape = RoundedCornerShape(20.dp),
            color = Color.White,
            border = BorderStroke(1.dp, ListenCardBorder)
        ) {
            Column {
                QuickActionRow(
                    icon = Icons.Default.TextFields,
                    title = stringResource(R.string.action_text),
                    subtitle = stringResource(R.string.action_text_subtitle),
                    onClick = { onActionClick("text") }
                )

                Divider(color = ListenCardBorder, modifier = Modifier.padding(start = 76.dp))

                QuickActionRow(
                    icon = Icons.Default.Description,
                    title = stringResource(R.string.action_document),
                    subtitle = stringResource(R.string.action_document_subtitle),
                    onClick = { onActionClick("document") }
                )

                Divider(color = ListenCardBorder, modifier = Modifier.padding(start = 76.dp))

                QuickActionRow(
                    icon = Icons.Default.DocumentScanner,
                    title = stringResource(R.string.action_scan),
                    subtitle = stringResource(R.string.action_scan_subtitle),
                    onClick = { onActionClick("scan") }
                )

                Divider(color = ListenCardBorder, modifier = Modifier.padding(start = 76.dp))

                QuickActionRow(
                    icon = Icons.Default.Link,
                    title = stringResource(R.string.action_web_link),
                    subtitle = stringResource(R.string.action_web_link_subtitle),
                    onClick = { onActionClick("url") }
                )

                Divider(color = ListenCardBorder, modifier = Modifier.padding(start = 76.dp))

                QuickActionRow(
                    icon = Icons.Default.Email,
                    title = stringResource(R.string.action_mail),
                    subtitle = stringResource(R.string.action_mail_subtitle),
                    onClick = { onActionClick("mail") }
                )
            }
        }
    }
}

@Composable
private fun QuickActionRow(
    icon: ImageVector,
    title: String,
    subtitle: String,
    onClick: () -> Unit
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick)
            .padding(horizontal = 16.dp, vertical = 14.dp),
        horizontalArrangement = Arrangement.spacedBy(16.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        // One unified cream-and-amber tile language for every row, matching the
        // reference's single icon identity instead of a color per feature.
        Box(
            modifier = Modifier
                .size(48.dp)
                .clip(RoundedCornerShape(14.dp))
                .background(ListenCreamTile),
            contentAlignment = Alignment.Center
        ) {
            Icon(
                imageVector = icon,
                contentDescription = null,
                tint = ListenAmber,
                modifier = Modifier.size(24.dp)
            )
        }

        Column(
            modifier = Modifier.weight(1f),
            verticalArrangement = Arrangement.spacedBy(2.dp)
        ) {
            Text(
                text = title,
                style = MaterialTheme.typography.bodyLarge,
                fontWeight = FontWeight.Bold,
                color = ListenInk
            )
            Text(
                text = subtitle,
                style = MaterialTheme.typography.bodySmall,
                color = ListenInkSecondary
            )
        }
    }
}
