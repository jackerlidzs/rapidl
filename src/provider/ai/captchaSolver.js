/**
 * @module captchaSolver
 * @description Solves text-based CAPTCHA questions from the Mobilism registration form.
 *
 * Supports two AI backends with automatic fallback:
 *   1. Gemini API (primary)  — Google Generative Language API (gemini-2.5-flash)
 *   2. OpenAI-compatible API (fallback) — Any OpenAI-compatible endpoint
 *
 * Config via env:
 *   GEMINI_API_KEY   → Gemini API key (if set, Gemini is tried first)
 *   GEMINI_MODEL     → Gemini model name (default: gemini-2.5-flash)
 *   AI_BASE_URL      → OpenAI-compatible base URL (fallback)
 *   AI_API_KEY       → OpenAI-compatible API key (fallback)
 *   AI_MODEL         → OpenAI-compatible model name (fallback, default: gpt-4o-mini)
 *   AI_SOLVER_MODE   → 'gemini' | 'openai' | 'auto' (default: 'auto')
 */

const { logger, logStep } = require('../../utils/logger');

/** Max retry attempts for transient errors (503, 429) */
const MAX_RETRIES = 3;
/** Base delay between retries in ms (doubles each attempt) */
const RETRY_BASE_MS = 1500;

/**
 * System prompt for precise single-answer CAPTCHA solving.
 * @type {string}
 */
const SYSTEM_PROMPT =
  'You are solving anti-bot verification questions for forum registration. ' +
  'Reply with the answer ONLY, one word or short phrase, no explanation.';

/* ────────────────────────────────────────────────────── */
/*  Gemini API (Google Generative Language)               */
/* ────────────────────────────────────────────────────── */

/**
 * Solve CAPTCHA using Google Gemini API (generateContent).
 *
 * @param {string} question - The CAPTCHA question
 * @returns {Promise<string>} The answer
 */
async function solveWithGemini(question) {
  const apiKey = process.env.GEMINI_API_KEY;
  const model = process.env.GEMINI_MODEL || 'gemini-2.5-flash';

  if (!apiKey) throw new Error('GEMINI_API_KEY not set');

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;

  logStep('CAPTCHA', `[Gemini/${model}] Solving: "${question}"`);

  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [
        {
          parts: [
            { text: `${SYSTEM_PROMPT}\n\nQuestion: ${question.trim()}` },
          ],
        },
      ],
      generationConfig: {
        temperature: 0,
        maxOutputTokens: 50,
      },
    }),
  });

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Gemini API error ${res.status}: ${text.substring(0, 300)}`);
  }

  const data = await res.json();
  const answer = (
    data.candidates?.[0]?.content?.parts?.[0]?.text || ''
  ).trim();

  if (!answer) throw new Error('Gemini returned empty answer');

  logStep('CAPTCHA', `[Gemini] Answer: "${answer}"`);
  return answer;
}

/* ────────────────────────────────────────────────────── */
/*  OpenAI-compatible API                                 */
/* ────────────────────────────────────────────────────── */

/**
 * Solve CAPTCHA using any OpenAI-compatible chat completions endpoint.
 *
 * @param {string} question - The CAPTCHA question
 * @param {string} [modelOverride] - Override model name (for fallback)
 * @returns {Promise<string>} The answer
 */
async function solveWithOpenAI(question, modelOverride) {
  const baseUrl = process.env.AI_BASE_URL;
  const apiKey = process.env.AI_API_KEY;
  const model = modelOverride || process.env.AI_MODEL || 'gpt-4o-mini';

  if (!baseUrl || !apiKey) throw new Error('AI_BASE_URL and AI_API_KEY required');

  logStep('CAPTCHA', `[${model}] Solving: "${question}"`);

  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    if (attempt > 0) {
      const delay = RETRY_BASE_MS * Math.pow(2, attempt - 1);
      logger.warn(`[CAPTCHA] Retry ${attempt}/${MAX_RETRIES} after ${delay}ms...`);
      await new Promise(r => setTimeout(r, delay));
    }

    const res = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        max_tokens: 50,
        temperature: 0,
        messages: [
          { role: 'system', content: SYSTEM_PROMPT },
          { role: 'user', content: question.trim() },
        ],
      }),
    });

    if (res.ok) {
      const data = await res.json();
      const answer = (data.choices?.[0]?.message?.content || '').trim();
      if (!answer) throw new Error(`${model} returned empty answer`);
      logStep('CAPTCHA', `[${model}] Answer: "${answer}"`);
      return answer;
    }

    const text = await res.text();

    // Retry on transient errors (503 high demand, 429 rate limit, 529 queue timeout)
    if ([503, 429, 529].includes(res.status) && attempt < MAX_RETRIES) {
      logger.warn(`[CAPTCHA] ${model} → ${res.status} transient error, will retry...`);
      continue;
    }

    throw new Error(`${model} API error ${res.status}: ${text.substring(0, 200)}`);
  }
}

/* ────────────────────────────────────────────────────── */
/*  Main solver with multi-model fallback                 */
/* ────────────────────────────────────────────────────── */

/**
 * Models to try in order. First available model that succeeds wins.
 * Configure via env: AI_MODEL (primary), AI_FALLBACK_MODELS (comma-separated).
 *
 * Default fallback chain: Gemini 2.5 Flash → claude-sonnet-4-6
 */
function getModelChain() {
  const primary = process.env.AI_MODEL || 'Gemini 2.5 Flash';
  const fallbacks = process.env.AI_FALLBACK_MODELS
    ? process.env.AI_FALLBACK_MODELS.split(',').map(m => m.trim()).filter(Boolean)
    : ['claude-sonnet-4-6'];

  // Remove duplicates, primary first
  const chain = [primary, ...fallbacks.filter(m => m !== primary)];
  return chain;
}

/**
 * Solves a text-based CAPTCHA question using available AI backends.
 *
 * Multi-model fallback: if the primary model is overloaded (503/529),
 * tries fallback models on the same proxy endpoint before giving up.
 *
 * Fallback chain (default): Gemini 2.5 Flash → claude-sonnet-4-6
 *
 * @param {string} question - The CAPTCHA question text
 * @returns {Promise<string>} The answer (single word or short phrase)
 * @throws {Error} If all models/backends fail or question is invalid
 */
async function solveCaptcha(question) {
  if (!question || typeof question !== 'string' || question.trim().length === 0) {
    throw new Error('CAPTCHA question is empty or invalid');
  }

  const mode = (process.env.AI_SOLVER_MODE || 'auto').toLowerCase();

  // Force native Gemini API
  if (mode === 'gemini') {
    return await solveWithGemini(question);
  }

  // OpenAI-compatible mode: try model chain with fallbacks
  if (mode === 'openai' || mode === 'auto') {
    const hasOpenAI = !!(process.env.AI_BASE_URL && process.env.AI_API_KEY);
    if (!hasOpenAI && mode === 'openai') {
      throw new Error('AI_BASE_URL and AI_API_KEY required for openai mode');
    }

    if (hasOpenAI) {
      const modelChain = getModelChain();
      let lastError = null;

      for (const model of modelChain) {
        try {
          return await solveWithOpenAI(question, model);
        } catch (err) {
          lastError = err;
          logger.warn(`[CAPTCHA] ${model} failed: ${err.message.substring(0, 100)}`);
          if (modelChain.indexOf(model) < modelChain.length - 1) {
            logStep('CAPTCHA', `Trying next model in fallback chain...`);
          }
        }
      }

      // If auto mode and native Gemini is available, try it last
      if (mode === 'auto' && process.env.GEMINI_API_KEY) {
        try {
          logStep('CAPTCHA', 'All proxy models failed, trying native Gemini API...');
          return await solveWithGemini(question);
        } catch (err) {
          logger.warn(`Native Gemini also failed: ${err.message.substring(0, 100)}`);
        }
      }

      throw lastError || new Error('All AI models failed');
    }

    // Auto mode with only native Gemini
    if (mode === 'auto' && process.env.GEMINI_API_KEY) {
      return await solveWithGemini(question);
    }
  }

  throw new Error(
    'No AI backend configured. Set AI_BASE_URL+AI_API_KEY or GEMINI_API_KEY.'
  );
}

module.exports = { solveCaptcha, solveWithGemini, solveWithOpenAI };

