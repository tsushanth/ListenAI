import { Router, Request, Response, NextFunction, RequestHandler } from 'express';
import { z } from 'zod';
import Anthropic from '@anthropic-ai/sdk';
import { instrumentAnthropic, withFeature } from '../lib/llm.js';
import { logger } from '../lib/logger.js';
import { buildAiPrompts } from '../lib/aiPrompts.js';
import { config } from '../lib/config.js';
import type { AuthenticatedRequest } from '../types/index.js';
import { ValidationError, AuthorizationError } from '../types/index.js';

// ============================================================================
// Anthropic Client
// ============================================================================

const anthropic = config.ANTHROPIC_API_KEY
  ? instrumentAnthropic(new Anthropic({ apiKey: config.ANTHROPIC_API_KEY }))
  : null;
const LLM_MODEL = 'claude-sonnet-4-6';

// ============================================================================
// Async Handler Wrapper
// ============================================================================

function asyncHandler(
  fn: (req: AuthenticatedRequest, res: Response, next: NextFunction) => Promise<void>
): RequestHandler {
  return (req: Request, res: Response, next: NextFunction): void => {
    Promise.resolve(fn(req as AuthenticatedRequest, res, next)).catch(next);
  };
}

// ============================================================================
// Router
// ============================================================================

export const aiRouter = Router();

// ============================================================================
// Request Validation
// ============================================================================

const summarizeRequestSchema = z.object({
  text: z.string().min(1).max(100_000),
  action: z.enum(['summarize', 'key_points', 'explain', 'custom']),
  title: z.string().max(500).optional(),
  custom_prompt: z.string().max(500).optional(),
});

// ============================================================================
// POST /ai/summarize - Generate AI summary of article text
// ============================================================================

aiRouter.post(
  '/summarize',
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    if (!anthropic) {
      throw new AuthorizationError('AI features are not configured');
    }

    const userId = req.user.id;

    // Validate request
    const parseResult = summarizeRequestSchema.safeParse(req.body);
    if (!parseResult.success) {
      throw new ValidationError('Invalid request body', {
        errors: parseResult.error.flatten().fieldErrors,
      });
    }

    const { text, action, title, custom_prompt } = parseResult.data;

    logger.info(
      { userId, action, textLength: text.length },
      'AI summarize request received'
    );

    const { systemPrompt, userPrompt: builtUserPrompt } = buildAiPrompts({ text, action, title, custom_prompt });
    let userPrompt = builtUserPrompt;

    // Truncate text if too long for context window (leave room for response)
    const maxInputChars = 30_000; // Conservative limit for GPT-4 context
    const truncatedText =
      text.length > maxInputChars
        ? text.slice(0, maxInputChars) + '\n\n[Article truncated due to length...]'
        : text;

    // Update userPrompt with truncated text
    userPrompt = userPrompt.replace(text, truncatedText);

    try {
      const startTime = Date.now();

      const completion = await withFeature('ai', () => anthropic.messages.create({
        model: LLM_MODEL,
        system: systemPrompt,
        messages: [{ role: 'user', content: userPrompt }],
        max_tokens: 1000,
        temperature: 0.7,
      }));

      const responseTime = Date.now() - startTime;
      const firstBlock = completion.content[0];
      const aiResponse =
        firstBlock && firstBlock.type === 'text' ? firstBlock.text : 'Unable to generate response.';

      logger.info(
        {
          userId,
          action,
          responseTimeMs: responseTime,
          inputTokens: completion.usage?.input_tokens,
          outputTokens: completion.usage?.output_tokens,
        },
        'AI summarize completed'
      );

      res.json({
        success: true,
        response: aiResponse,
        action,
        metadata: {
          model: LLM_MODEL,
          response_time_ms: responseTime,
          input_length: truncatedText.length,
          was_truncated: text.length > maxInputChars,
        },
      });
    } catch (error) {
      logger.error({ error, userId, action }, 'AI summarize failed');
      throw error;
    }
  })
);

// ============================================================================
// GET /ai/status - Check if AI features are available
// ============================================================================

aiRouter.get('/status', (_req: Request, res: Response) => {
  res.json({
    available: anthropic !== null,
    features: ['summarize', 'key_points', 'explain', 'custom'],
  });
});
