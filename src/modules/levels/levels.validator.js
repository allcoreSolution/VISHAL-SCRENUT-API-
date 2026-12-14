const { z } = require('zod');
const { MAX_LEVEL, TIER_MAP } = require('../../config/economy');

const objectIdRegex = /^[a-fA-F0-9]{24}$/;

const levelParamSchema = z.object({
  levelNumber: z.coerce.number().int().min(1).max(MAX_LEVEL),
});

const completeLevelSchema = z.object({
  sessionId: z.string().regex(objectIdRegex, 'Invalid sessionId'),
  stars: z.number().int().min(1).max(3),
  usedBooster: z.boolean().optional().default(false),
  peakWaitingUsed: z.number().int().min(0).max(100).optional().default(0),
  durationSec: z.number().int().min(0).max(86400).optional().default(0),
  idempotencyKey: z.string().trim().min(4).max(128).optional(),
});

const doubleRewardSchema = z.object({
  sessionId: z.string().regex(objectIdRegex, 'Invalid sessionId'),
  adRewardToken: z.string().trim().min(4).max(256),
  idempotencyKey: z.string().trim().min(4).max(128).optional(),
});

const unlockLevelSchema = z.object({
  levelNumber: z.number().int().min(1).max(MAX_LEVEL),
  method: z.enum(['coins', 'ad']),
  adRewardToken: z.string().trim().min(4).max(256).optional(),
  idempotencyKey: z.string().trim().min(4).max(128).optional(),
});

const unlockTierSchema = z.object({
  tierId: z.string().refine((v) => Boolean(TIER_MAP[v]), 'Unknown tierId'),
  method: z.enum(['coins', 'ad']),
  adRewardToken: z.string().trim().min(4).max(256).optional(),
  idempotencyKey: z.string().trim().min(4).max(128).optional(),
});

module.exports = {
  levelParamSchema,
  completeLevelSchema,
  doubleRewardSchema,
  unlockLevelSchema,
  unlockTierSchema,
};
