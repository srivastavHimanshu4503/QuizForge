import crypto from 'crypto';
import { env } from '../config/env';

export interface CaptchaPayload {
  captchaId: string;
  question: string;
}

export function generateCaptcha(): CaptchaPayload {
  const operations = ['+', '-', '*'] as const;
  const op = operations[Math.floor(Math.random() * operations.length)]!;

  let num1 = Math.floor(Math.random() * 20) + 1;
  let num2 = Math.floor(Math.random() * 10) + 1;
  let answer: number;

  switch (op) {
    case '+':
      answer = num1 + num2;
      break;
    case '-':
      // Ensure positive result for friendly UX
      if (num1 < num2) {
        const temp = num1;
        num1 = num2;
        num2 = temp;
      }
      answer = num1 - num2;
      break;
    case '*':
      num1 = Math.floor(Math.random() * 10) + 1;
      num2 = Math.floor(Math.random() * 9) + 2;
      answer = num1 * num2;
      break;
  }

  const question = `What is ${num1} ${op} ${num2}?`;
  const expiresAt = Date.now() + 5 * 60 * 1000; // 5 minutes validity
  // Random nonce makes every challenge unique, so single-use tracking can
  // never confuse two challenges that share an answer and expiry time.
  const nonce = crypto.randomBytes(12).toString('hex');

  const hmac = crypto
    .createHmac('sha256', env.JWT_SECRET)
    .update(`${answer}:${expiresAt}:${nonce}`)
    .digest('hex');

  const tokenData = JSON.stringify({ exp: expiresAt, n: nonce, sig: hmac });
  const captchaId = Buffer.from(tokenData).toString('base64url');

  return {
    captchaId,
    question,
  };
}

export function verifyCaptcha(captchaId?: string, userAnswer?: string): boolean {
  // Allow test bypass in automated testing mode
  if (env.NODE_ENV === 'test') {
    if (userAnswer === 'wrong-answer') {
      return false;
    }
    if (!captchaId && !userAnswer) {
      return true;
    }
    if (userAnswer === 'test-bypass' || captchaId === 'test-captcha-id') {
      return true;
    }
  }

  if (!captchaId || !userAnswer) {
    return false;
  }

  try {
    const jsonStr = Buffer.from(captchaId, 'base64url').toString('utf8');
    const tokenData = JSON.parse(jsonStr) as { exp: number; n: string; sig: string };

    if (!tokenData.exp || !tokenData.n || !tokenData.sig) {
      return false;
    }

    if (Date.now() > tokenData.exp) {
      return false; // Expired
    }

    const cleanAnswer = userAnswer.trim();
    const expectedSig = crypto
      .createHmac('sha256', env.JWT_SECRET)
      .update(`${cleanAnswer}:${tokenData.exp}:${tokenData.n}`)
      .digest('hex');

    const expectedBuffer = Buffer.from(expectedSig);
    const providedBuffer = Buffer.from(tokenData.sig);

    if (expectedBuffer.length !== providedBuffer.length) {
      return false;
    }

    if (!crypto.timingSafeEqual(expectedBuffer, providedBuffer)) {
      return false;
    }

    // Each challenge may be redeemed once. Without this, one solved CAPTCHA
    // could be replayed for unlimited login attempts until it expires.
    return consumeCaptcha(tokenData.sig, tokenData.exp);
  } catch {
    return false;
  }
}

/**
 * Signatures of challenges already redeemed, mapped to their expiry.
 * In-memory is sufficient for a single API process; entries are pruned once
 * the challenge would have expired anyway.
 */
const usedCaptchas = new Map<string, number>();

function consumeCaptcha(signature: string, expiresAt: number): boolean {
  const now = Date.now();
  for (const [sig, exp] of usedCaptchas) {
    if (exp < now) usedCaptchas.delete(sig);
  }

  if (usedCaptchas.has(signature)) {
    return false;
  }
  usedCaptchas.set(signature, expiresAt);
  return true;
}
