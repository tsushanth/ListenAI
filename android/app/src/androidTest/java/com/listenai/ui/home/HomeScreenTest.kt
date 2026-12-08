package com.listenai.ui.home

import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import com.listenai.data.models.Article
import com.listenai.data.models.SourceType
import com.listenai.ui.theme.ListenAITheme
import kotlinx.coroutines.flow.flowOf
import org.junit.Rule
import org.junit.Test

/**
 * Covers the restyled Home screen: every quick-action row renders with its real
 * copy, tapping a row reports which action was tapped, and the hero's "Try for
 * free" pill reaches its own callback rather than the row callback.
 */
class HomeScreenTest {

    @get:Rule
    val composeTestRule = createComposeRule()

    @Test
    fun heroBanner_showsPromoCopyAndFreeTrialPill() {
        composeTestRule.setContent {
            ListenAITheme {
                HomeScreen()
            }
        }

        composeTestRule.onNodeWithText("Download and listen anytime, anywhere").assertExists()
        composeTestRule.onNodeWithText("Try for free").assertExists()
    }

    @Test
    fun quickActions_allFiveRowsRender() {
        composeTestRule.setContent {
            ListenAITheme {
                HomeScreen()
            }
        }

        composeTestRule.onNodeWithText("Type or Paste Text").assertExists()
        composeTestRule.onNodeWithText("Document").assertExists()
        composeTestRule.onNodeWithText("Scan Text").assertExists()
        composeTestRule.onNodeWithText("Web Link").assertExists()
        composeTestRule.onNodeWithText("Mail").assertExists()
    }

    @Test
    fun tappingEachRow_invokesImportCallbackWithItsOwnActionKey() {
        val tapped = mutableListOf<String>()

        composeTestRule.setContent {
            ListenAITheme {
                HomeScreen(onNavigateToImport = { tapped += it })
            }
        }

        val expected = listOf(
            "Type or Paste Text" to "text",
            "Document" to "document",
            "Scan Text" to "scan",
            "Web Link" to "url",
            "Mail" to "mail"
        )
        expected.forEach { (label, _) ->
            composeTestRule.onNodeWithText(label).performScrollTo().performClick()
        }

        assert(tapped == expected.map { it.second }) {
            "Expected quick actions to report ${expected.map { it.second }}, got $tapped"
        }
    }

    @Test
    fun tappingTryForFree_invokesSubscriptionCallback_notImportCallback() {
        var subscriptionTapped = false
        var importTapped = false

        composeTestRule.setContent {
            ListenAITheme {
                HomeScreen(
                    onNavigateToImport = { importTapped = true },
                    onNavigateToSubscription = { subscriptionTapped = true }
                )
            }
        }

        composeTestRule.onNodeWithText("Try for free").performClick()

        assert(subscriptionTapped) { "Try for free pill did not reach onNavigateToSubscription" }
        assert(!importTapped) { "Try for free pill incorrectly fired onNavigateToImport" }
    }

    private val halfListened = Article(
        id = "article-1", title = "Half-listened essay", author = null, siteName = null,
        publishDate = null, rawText = "", wordCount = 100, language = "en", heroImageUrl = null,
        sourceType = SourceType.MANUAL, sourceUrl = null, sourceFileName = null,
        audioFileUrl = null, selectedVoiceId = null,
        listenedDuration = 30_000, totalDuration = 60_000, lastPosition = 30_000
    )

    @Test
    fun continueListeningCard_showsTitleAndOpensPlayerForThatArticle() {
        var openedId: String? = null

        composeTestRule.setContent {
            ListenAITheme {
                HomeScreen(
                    onOpenArticle = { openedId = it },
                    inProgressArticles = flowOf(listOf(halfListened))
                )
            }
        }

        composeTestRule.onNodeWithText("Continue listening").assertExists()
        composeTestRule.onNodeWithText("Half-listened essay").performClick()

        assert(openedId == "article-1") { "Expected the card to open article-1, got $openedId" }
    }

    @Test
    fun continueListeningCard_hiddenWhenNothingInProgress() {
        composeTestRule.setContent {
            ListenAITheme {
                HomeScreen(inProgressArticles = flowOf(emptyList()))
            }
        }

        composeTestRule.onNodeWithText("Continue listening").assertDoesNotExist()
    }
}
