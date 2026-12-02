import { languageRule } from './outputLanguage.js';

export type AiAction = 'summarize' | 'key_points' | 'explain' | 'custom';

/**
 * System and user prompt for an action. Internal: the request and response shapes of the route are unchanged.
 * The model answers in the language of the article (of the question, for `custom`), not in English by default.
 */
export function buildAiPrompts(input: { text: string; action: AiAction; title?: string; custom_prompt?: string }): { systemPrompt: string; userPrompt: string } {
  const { text, action, title, custom_prompt } = input;
  let systemPrompt: string;
  let userPrompt: string;

  switch (action) {
    case 'summarize':
      systemPrompt = `You are a helpful assistant that summarizes articles concisely.
Provide a clear, engaging summary that captures the main points in 2-3 paragraphs.
Focus on the key information and insights without unnecessary details.`;
      userPrompt = title
        ? `Please summarize this article titled "${title}":\n\n${text}`
        : `Please summarize this article:\n\n${text}`;
      break;

    case 'key_points':
      systemPrompt = `You are a helpful assistant that extracts key points from articles.
Provide 5-7 bullet points that capture the most important information.
Each point should be concise but informative.`;
      userPrompt = title
        ? `Extract the key points from this article titled "${title}":\n\n${text}`
        : `Extract the key points from this article:\n\n${text}`;
      break;

    case 'explain':
      systemPrompt = `You are a helpful assistant that explains articles in simple terms.
Explain the article as if you're explaining it to someone unfamiliar with the topic.
Use clear, accessible language and provide context where helpful.`;
      userPrompt = title
        ? `Please explain this article titled "${title}" in simple terms:\n\n${text}`
        : `Please explain this article in simple terms:\n\n${text}`;
      break;

    case 'custom':
      systemPrompt = `You are a helpful assistant that answers questions about articles.
Provide clear, accurate answers based on the article content.`;
      userPrompt = custom_prompt
        ? `Based on this article${title ? ` titled "${title}"` : ''}:\n\n${text}\n\nQuestion: ${custom_prompt}`
        : `Please analyze this article:\n\n${text}`;
      break;

    default:
      systemPrompt = 'You are a helpful assistant.';
      userPrompt = text;
  }

  // The summary of a Polish article is Polish. For `custom` the answer follows the language of the question.
  const rule = action === 'custom'
    ? languageRule(custom_prompt || text, { source: custom_prompt ? 'the question' : 'the article', structured: false })
    : languageRule(text, { source: 'the article', structured: false });
  return { systemPrompt: `${systemPrompt}\n\n${rule}`, userPrompt };
}

