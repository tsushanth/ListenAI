import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { createHash } from 'node:crypto';
import axios from 'axios';
import { JSDOM } from 'jsdom';
import { Readability } from '@mozilla/readability';
import Anthropic from '@anthropic-ai/sdk';
import { instrumentAnthropic, withFeature } from '../lib/llm.js';
import { logger } from '../lib/logger.js';
import { config } from '../lib/config.js';
import { costGuard as defaultGuard, type CostGuard, type Who } from '../lib/cost/guard.js';
import { resolveWho } from '../lib/cost/identity.js';
import { clientIp } from '../lib/cost/clientIp.js';
import { modeOf, type Mode } from '../lib/cost/config.js';
import { fetchPage as defaultFetchPage, checkUrl, robotsAllows, FetchBlocked, TIGHT_LIMITS, LOOSE_LIMITS, type FetchResult, type FetchOptions } from '../lib/cost/safeFetch.js';
import { TtlCache } from '../lib/cost/ttlCache.js';

// Anthropic client for content cleaning. Replaced OpenAI gpt-4o-mini after
// OpenAI billing was turned off post-leak. Sonnet 4.6 handles long-form
// cleanup well within an 8 K output budget - typical cleaned articles fit
// comfortably under that.
const anthropic = config.ANTHROPIC_API_KEY
  ? instrumentAnthropic(new Anthropic({ apiKey: config.ANTHROPIC_API_KEY }))
  : null;
// EXTRACT_LLM_MODEL picks the model that cleans the text (default: the one used so far). A smaller model costs roughly a third
// per article; change it only after reading a few outputs.
const DEFAULT_LLM_MODEL = 'claude-sonnet-4-6';
const llmModel = (env: NodeJS.ProcessEnv = process.env): string => (env.EXTRACT_LLM_MODEL ?? '').trim() || DEFAULT_LLM_MODEL;
/** Worst-case dollars of one cleaning call (40 000 characters in, 8 000 tokens out) per model family; unknown models count as the dearest. */
export function llmWorstCaseUsd(model: string): number {
  if (/haiku/i.test(model)) return 0.05;
  return 0.15; // sonnet-class (and anything unrecognised)
}

// ============================================================================
// Types
// ============================================================================

interface ExtractionResult {
  title: string | null;
  author: string | null;
  siteName: string | null;
  publishDate: string | null;
  content: string;
  excerpt: string | null;
  heroImage: string | null;
  wordCount: number;
  language: string;
  sourceUrl: string;
  /** Present only when the model pass was skipped for cost reasons: 'budget' (spent or switched off) or 'unavailable' (counters unreachable). */
  degraded?: 'budget' | 'unavailable';
}

// ============================================================================
// Router
// ============================================================================

export interface ExtractDeps {
  guard?: CostGuard;
  fetchPage?: (url: string, o: FetchOptions) => Promise<FetchResult>;
  /** Returns the cleaned text, or null when the model call failed or produced nothing usable. */
  clean?: (content: string, title: string | null, model: string) => Promise<string | null>;
  cache?: TtlCache<ExtractionResult>;
  env?: NodeJS.ProcessEnv;
}

// ============================================================================
// Request Validation
// ============================================================================

const extractSchema = z.object({
  url: z.string().url('Invalid URL format').max(2048),
  clean: z.boolean().optional().default(true), // Whether to use LLM to clean the content
});

const DEFAULT_USERS = new Set(['00000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-000000000002', 'pro-user-default', 'dev-user-001']);

const defaultCache = new TtlCache<ExtractionResult>({ maxEntries: 200, maxBytes: 24_000_000 });
const robotsCache = new TtlCache<string>({ maxEntries: 500, maxBytes: 8_000_000 });
let inFlight = 0;

const hostOf = (url: string): string => { try { return new URL(url).hostname; } catch { return 'invalid'; } };
const hashUrl = (url: string, clean: boolean, model: string): string => createHash('sha256').update(`${clean ? 1 : 0}|${model}|${url}`).digest('hex');

// ============================================================================
// Routes
// ============================================================================

/**
 * POST /api/extract
 * Extract article content from a URL using Mozilla Readability, optionally cleaned by a model.
 *
 * Cost and abuse controls (lib/cost, docs/cost-guard.md), all report-only until switched on:
 *   - a result cache by URL: a repeat costs nothing;
 *   - the cost guard: per caller, per address, per day in dollars; the model call is a PAID feature, so when the budget is spent or the
 *     store is unreachable (enforce mode) the route answers with the readability text WITHOUT the model pass and says `degraded`;
 *   - the fetch: no private or internal addresses, a deadline, a byte limit, allowed content types (EXTRACT_FETCH_MODE), robots.txt (EXTRACT_ROBOTS_MODE).
 */
export function createExtractRouter(deps: ExtractDeps = {}): Router {
  const router = Router();
  const guard = deps.guard ?? defaultGuard;
  const fetcher = deps.fetchPage ?? defaultFetchPage;
  const env = deps.env ?? process.env;
  const cache = deps.cache ?? defaultCache;
  const cleaner = deps.clean ?? ((content, title, model) => cleanContentWithLLM(content, title, model));

  router.post('/', async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    let slot = false;
    try {
      // Validate request
      const validation = extractSchema.safeParse(req.body);
      if (!validation.success) {
        res.status(400).json({
          error: 'Invalid request',
          details: validation.error.issues,
        });
        return;
      }

      const { url, clean } = validation.data;
      const model = llmModel(env);
      const fetchMode: Mode = modeOf(env.EXTRACT_FETCH_MODE, 'report', 'EXTRACT_FETCH_MODE');
      const robotsMode: Mode = modeOf(env.EXTRACT_ROBOTS_MODE, 'off', 'EXTRACT_ROBOTS_MODE');

      // Never log the address itself: the query string can carry a private token. The host is enough to operate this.
      logger.info({ host: hostOf(url), clean }, 'Extracting content from URL');

      // A repeat of a recent request is free: no fetch, no model call, nothing counted against anybody.
      const cacheKey = hashUrl(url, clean, model);
      const hit = cache.get(cacheKey);
      if (hit) {
        res.set('X-Extract-Cache', 'hit');
        res.json(hit);
        return;
      }

      // Who is asking, as far as the server can prove it (a verified access token, a signed install token, else the address only).
      const authed = (req as unknown as { user?: { id?: string } }).user?.id;
      const who: Who = authed && !DEFAULT_USERS.has(authed) ? { kind: 'user', id: authed } : await resolveWho(req);
      const ip = clientIp(req);

      const fetchGate = await guard.admit({ feature: 'extract_fetch', who, ip });
      if (!fetchGate.ok) {
        res.set('Retry-After', String(fetchGate.retryAfterSeconds));
        res.status(fetchGate.status).json({ error: fetchGate.code, message: fetchGate.message, retryAfterSeconds: fetchGate.retryAfterSeconds });
        return;
      }

      // Concurrency: each extraction holds a parsed page in memory.
      const maxConc = Math.max(1, Number(env.EXTRACT_MAX_CONCURRENCY) || 6);
      if (inFlight >= maxConc) {
        if (fetchMode === 'enforce') {
          await guard.release(fetchGate);
          res.set('Retry-After', '5');
          res.status(503).json({ error: 'busy', message: 'Too many extractions in progress; try again shortly', retryAfterSeconds: 5 });
          return;
        }
        logger.warn({ inFlight, maxConc, mode: fetchMode }, 'extract would refuse: too many in flight (report mode)');
      }
      inFlight++; slot = true;

      // The address must be a public web page. In report mode the old fetch still runs and what would have been refused is logged.
      const verdict = checkUrl(url);
      if (!verdict.ok) {
        if (fetchMode === 'enforce') {
          await guard.release(fetchGate);
          res.status(400).json({ error: 'URL not allowed', reason: verdict.reason });
          return;
        }
        logger.warn({ host: hostOf(url), reason: verdict.reason, mode: fetchMode }, 'extract would refuse this URL (report mode)');
      }

      // robots.txt of the site (EXTRACT_ROBOTS_MODE, default off).
      if (robotsMode !== 'off' && verdict.ok) {
        const allowed = await robotsOk(verdict.url, fetcher, env);
        if (!allowed) {
          if (robotsMode === 'enforce') {
            await guard.release(fetchGate);
            res.status(403).json({ error: 'Blocked by the site', message: 'The site asks automated readers not to fetch this page' });
            return;
          }
          logger.warn({ host: hostOf(url), mode: robotsMode }, 'extract would refuse: robots.txt disallows (report mode)');
        }
      }

      const limits = fetchMode === 'enforce' ? TIGHT_LIMITS : LOOSE_LIMITS;
      const userAgent = env.EXTRACT_USER_AGENT?.trim() || 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15';
      let response: FetchResult;
      try {
        response = await fetcher(url, { enforce: fetchMode === 'enforce', limits, userAgent });
      } catch (err) {
        if (err instanceof FetchBlocked) {
          await guard.release(fetchGate); // nothing was fetched
          res.status(err.status).json({ error: err.status === 408 ? 'Request timeout' : 'URL not allowed', reason: err.reason, message: err.status === 408 ? 'The page took too long to load' : undefined });
          return;
        }
        throw err;
      }
      if (fetchMode !== 'enforce' && (response.bytes > TIGHT_LIMITS.maxBytes)) {
        logger.warn({ host: hostOf(url), bytes: response.bytes, mode: fetchMode }, 'extract would refuse: page larger than the limit (report mode)');
      }

      if (response.status >= 400) {
        res.status(response.status).json({
          error: 'Failed to fetch URL',
          statusCode: response.status,
          message: response.status === 404 ? 'Page not found' :
                   response.status === 403 ? 'Access denied (possibly paywalled)' :
                   response.status === 401 ? 'Authentication required' :
                   'Server error',
        });
        return;
      }

      const html = response.html;

      // Parse with JSDOM
      const dom = new JSDOM(html, {
        url: url, // Needed for resolving relative URLs
      });

      const document = dom.window.document;

      // Extract metadata before Readability (it modifies the DOM)
      const metadata = extractMetadata(document, url);

      // Use Readability for main content extraction
      const reader = new Readability(document, {
        charThreshold: 100,
        keepClasses: false,
      });

      const article = reader.parse();

      // The model pass: a PAID feature, admitted separately. Without budget (or with the kill switch on) the readability text is returned as is.
      let degraded: 'budget' | 'unavailable' | undefined;
      const maybeClean = async (text: string, title: string | null): Promise<string> => {
        if (clean === false || (!anthropic && !deps.clean) || text.length < 500) return text;
        const g = await guard.admit({ feature: 'extract_llm', who, ip, priceUsd: llmWorstCaseUsd(model) });
        if (!g.ok) {
          degraded = g.reason === 'store_unavailable' ? 'unavailable' : 'budget';
          return text;
        }
        const cleaned = await cleaner(text, title, model);
        if (cleaned === null) { await guard.release(g); return text; } // the call produced nothing: give the booking back
        return cleaned;
      };

      if (!article || !article.textContent) {
        // Fall back to basic extraction
        let fallbackContent = extractFallbackContent(dom.window.document);
        if (!fallbackContent) {
          res.status(422).json({
            error: 'Unable to extract content',
            message: 'The page does not contain readable article content',
          });
          return;
        }

        fallbackContent = capReturn(await maybeClean(fallbackContent, metadata.title), env);

        const result: ExtractionResult = {
          title: metadata.title,
          author: metadata.author,
          siteName: metadata.siteName,
          publishDate: metadata.publishDate,
          content: fallbackContent,
          excerpt: fallbackContent.substring(0, 200) + '...',
          heroImage: metadata.heroImage,
          wordCount: countWords(fallbackContent),
          language: detectLanguage(fallbackContent),
          sourceUrl: url,
          ...(degraded ? { degraded } : {}),
        };

        cache.set(cacheKey, result, degraded ? 10 * 60_000 : 6 * 3_600_000, fallbackContent.length * 2 + 2000);
        res.json(result);
        return;
      }

      // Clean up the text content
      let cleanedContent = cleanText(article.textContent);

      // Apply LLM cleaning if requested (default: true)
      cleanedContent = capReturn(await maybeClean(cleanedContent, article.title || metadata.title), env);

      const wordCount = countWords(cleanedContent);

      const result: ExtractionResult = {
        title: article.title || metadata.title,
        author: article.byline || metadata.author,
        siteName: article.siteName || metadata.siteName,
        publishDate: metadata.publishDate,
        content: cleanedContent,
        excerpt: article.excerpt || cleanedContent.substring(0, 200) + '...',
        heroImage: metadata.heroImage,
        wordCount: wordCount,
        language: article.lang || detectLanguage(cleanedContent),
        sourceUrl: url,
        ...(degraded ? { degraded } : {}),
      };

      logger.info({
        host: hostOf(url),
        title: result.title,
        wordCount: result.wordCount,
        llmCleaned: clean !== false && !degraded,
        degraded: degraded ?? null,
      }, 'Successfully extracted content');

      cache.set(cacheKey, result, degraded ? 10 * 60_000 : 6 * 3_600_000, cleanedContent.length * 2 + 2000);
      res.json(result);
      return;

    } catch (error) {
      if (axios.isAxiosError(error)) {
        if (error.code === 'ECONNABORTED') {
          res.status(408).json({
            error: 'Request timeout',
            message: 'The page took too long to load',
          });
          return;
        }
        if (error.code === 'ENOTFOUND') {
          res.status(404).json({
            error: 'Host not found',
            message: `Cannot reach the server at ${hostOf(String(error.config?.url ?? ''))}`,
          });
          return;
        }
        if (error.response) {
          res.status(error.response.status).json({
            error: 'Failed to fetch URL',
            statusCode: error.response.status,
          });
          return;
        }
      }

      logger.error({ error }, 'Error extracting content');
      next(error);
    } finally {
      if (slot) inFlight--;
    }
  });

  return router;
}

export const extractRouter = createExtractRouter();

/** Whether the site's robots.txt lets a reader fetch this page. A missing, unreadable or odd robots.txt allows it. */
async function robotsOk(u: URL, fetcher: NonNullable<ExtractDeps['fetchPage']>, env: NodeJS.ProcessEnv): Promise<boolean> {
  const origin = u.origin;
  let txt = robotsCache.get(origin);
  if (txt === undefined) {
    try {
      const r = await fetcher(`${origin}/robots.txt`, { enforce: true, limits: { ...TIGHT_LIMITS, timeoutMs: 4000, maxBytes: 500_000 }, userAgent: env.EXTRACT_USER_AGENT?.trim() || 'ReadAloud' });
      txt = r.status === 200 ? r.html : '';
    } catch { txt = ''; }
    robotsCache.set(origin, txt, 3_600_000, txt.length * 2 + 100);
  }
  return robotsAllows(txt, `${u.pathname}${u.search}`);
}

/** The response is bounded whatever the page says (a page can carry megabytes of text). */
function capReturn(text: string, env: NodeJS.ProcessEnv): string {
  const max = Math.max(10_000, Number(env.EXTRACT_MAX_RETURN_CHARS) || 1_000_000);
  return text.length > max ? text.slice(0, max) : text;
}

// ============================================================================
// Helper Functions
// ============================================================================

interface Metadata {
  title: string | null;
  author: string | null;
  siteName: string | null;
  publishDate: string | null;
  heroImage: string | null;
}

function extractMetadata(document: Document, baseUrl: string): Metadata {
  const getMeta = (selectors: string[]): string | null => {
    for (const selector of selectors) {
      const el = document.querySelector(selector);
      if (el) {
        const content = el.getAttribute('content') || el.textContent;
        if (content && content.trim()) {
          return content.trim();
        }
      }
    }
    return null;
  };

  // Extract title
  const title = getMeta([
    'meta[property="og:title"]',
    'meta[name="twitter:title"]',
    'meta[name="title"]',
  ]) || document.querySelector('h1')?.textContent?.trim() || document.title || null;

  // Extract author
  const author = getMeta([
    'meta[name="author"]',
    'meta[property="article:author"]',
    'meta[name="twitter:creator"]',
  ]) || document.querySelector('[rel="author"]')?.textContent?.trim() ||
     document.querySelector('.author')?.textContent?.trim() || null;

  // Extract site name
  const siteName = getMeta([
    'meta[property="og:site_name"]',
    'meta[name="application-name"]',
  ]) || new URL(baseUrl).hostname.replace('www.', '') || null;

  // Extract publish date
  const publishDate = getMeta([
    'meta[property="article:published_time"]',
    'meta[name="date"]',
    'meta[name="publish-date"]',
  ]) || document.querySelector('time')?.getAttribute('datetime') || null;

  // Extract hero image
  let heroImage = getMeta([
    'meta[property="og:image"]',
    'meta[name="twitter:image"]',
    'meta[name="thumbnail"]',
  ]);

  // Resolve relative URL for hero image
  if (heroImage && !heroImage.startsWith('http')) {
    try {
      heroImage = new URL(heroImage, baseUrl).href;
    } catch {
      heroImage = null;
    }
  }

  return {
    title,
    author,
    siteName,
    publishDate,
    heroImage,
  };
}

function extractFallbackContent(document: Document): string | null {
  // Try common article selectors
  const selectors = [
    'article',
    '[role="main"]',
    'main',
    '.post-content',
    '.article-content',
    '.entry-content',
    '.content',
    '#content',
    '.story-body',
    '.article-body',
  ];

  for (const selector of selectors) {
    const el = document.querySelector(selector);
    if (el && el.textContent) {
      const text = cleanText(el.textContent);
      if (text.length > 200) {
        return text;
      }
    }
  }

  // Last resort: get body text
  const body = document.body;
  if (body) {
    // Remove scripts, styles, nav, footer, etc.
    const removeSelectors = ['script', 'style', 'nav', 'header', 'footer', 'aside', '.ad', '.ads'];
    removeSelectors.forEach(sel => {
      body.querySelectorAll(sel).forEach(el => el.remove());
    });

    const text = cleanText(body.textContent || '');
    if (text.length > 200) {
      return text;
    }
  }

  return null;
}

function cleanText(text: string): string {
  return text
    // Normalize whitespace
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    // Remove excessive newlines
    .replace(/\n{3,}/g, '\n\n')
    // Remove excessive spaces
    .replace(/ {2,}/g, ' ')
    // Trim each line
    .split('\n')
    .map(line => line.trim())
    .join('\n')
    // Final trim
    .trim();
}

function countWords(text: string): number {
  return text.split(/\s+/).filter(word => word.length > 0).length;
}

function detectLanguage(text: string): string {
  // Simple heuristic for English detection
  const sample = text.toLowerCase().substring(0, 1000);
  const englishWords = ['the', 'is', 'and', 'of', 'to', 'in', 'a', 'that', 'it', 'for'];
  const words = sample.split(/\s+/);
  const englishCount = words.filter(w => englishWords.includes(w)).length;
  const englishRatio = englishCount / Math.max(1, words.length);

  return englishRatio > 0.05 ? 'en' : 'unknown';
}

/**
 * Clean extracted content using LLM to remove gibberish, navigation text,
 * and format the content coherently for text-to-speech.
 */
async function cleanContentWithLLM(content: string, title: string | null, model: string = DEFAULT_LLM_MODEL): Promise<string | null> {
  if (!anthropic) {
    logger.warn('Anthropic not configured, skipping content cleaning');
    return null;
  }

  // Don't clean very short content
  if (content.length < 500) {
    return null;
  }

  // Truncate if too long (leave room for response)
  const maxInputChars = 40_000;
  const truncatedContent = content.length > maxInputChars
    ? content.slice(0, maxInputChars)
    : content;

  const systemPrompt = `You are a content cleaner that prepares extracted web article text for text-to-speech.

Your job is to:
1. Remove any navigation text, menu items, social media buttons, "Read more", "Subscribe", "Share" etc.
2. Remove gibberish, garbled text, or text that doesn't make sense in context
3. Remove repeated phrases or words
4. Remove any leftover HTML artifacts or encoded characters
5. Remove cookie notices, GDPR banners, advertisement labels
6. Remove author bios that appear multiple times
7. Fix obvious formatting issues (e.g., words stuck together, missing spaces)
8. Keep the main article content intact and coherent
9. Preserve paragraph structure with double newlines between paragraphs
10. Preserve any markdown formatting (headers ##, bullet points •, blockquotes >, etc.)

IMPORTANT:
- Do NOT summarize or shorten the content
- Do NOT add any commentary or explanations
- Do NOT change the meaning or rewrite sentences
- ONLY clean up artifacts and gibberish
- Return the cleaned article text only, nothing else`;

  const userPrompt = title
    ? `Clean this article titled "${title}":\n\n${truncatedContent}`
    : `Clean this article:\n\n${truncatedContent}`;

  try {
    const startTime = Date.now();

    const completion = await withFeature('extract', () => anthropic.messages.create({
      model,
      system: systemPrompt,
      messages: [{ role: 'user', content: userPrompt }],
      // Sonnet 4.6 caps output at 8192 by default. The previous OpenAI cap
      // of 16000 was a safety ceiling — actual cleaned articles fit well
      // within 8 K. If we ever see truncation, switch to extended-output
      // beta header instead of dropping back to OpenAI.
      max_tokens: 8000,
      temperature: 0.1, // Low temperature for consistent cleaning
    }));

    const firstBlock = completion.content[0];
    const cleanedContent = firstBlock && firstBlock.type === 'text' ? firstBlock.text : undefined;
    const responseTime = Date.now() - startTime;

    logger.info({
      responseTimeMs: responseTime,
      inputLength: truncatedContent.length,
      outputLength: cleanedContent?.length ?? 0,
      inputTokens: completion.usage?.input_tokens,
      outputTokens: completion.usage?.output_tokens,
    }, 'Content cleaned with LLM');

    // Return cleaned content if valid, otherwise the caller falls back to the original
    if (cleanedContent && cleanedContent.length > 100) {
      return cleanedContent;
    }

    return null;
  } catch (error) {
    logger.error({ error }, 'LLM content cleaning failed, using original content');
    return null;
  }
}
