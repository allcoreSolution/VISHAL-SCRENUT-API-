const { z } = require('zod');
const { BOOSTER_TYPES, MAX_LEVEL, THEMES } = require('../../config/economy');

const objectIdRegex = /^[a-fA-F0-9]{24}$/;

const useBoosterSchema = z.object({
  boosterType: z.enum(BOOSTER_TYPES),
  levelNumber: z.number().int().min(1).max(MAX_LEVEL).optional(),
  sessionId: z.string().regex(objectIdRegex, 'Invalid sessionId').optional(),
  idempotencyKey: z.string().trim().min(4).max(128).optional(),
});

const acquireBoosterSchema = z.object({
  boosterType: z.enum(BOOSTER_TYPES),
  method: z.enum(['coins', 'ad']),
  adRewardToken: z.string().trim().min(4).max(256).optional(),
  idempotencyKey: z.string().trim().min(4).max(128).optional(),
});

const reviveSchema = z.object({
  levelNumber: z.number().int().min(1).max(MAX_LEVEL),
  sessionId: z.string().regex(objectIdRegex, 'Invalid sessionId').optional(),
  method: z.enum(['coins', 'ad']),
  adRewardToken: z.string().trim().min(4).max(256).optional(),
  idempotencyKey: z.string().trim().min(4).max(128).optional(),
});

const unlockThemeSchema = z.object({
  themeId: z.string().refine((v) => Boolean(THEMES[v]), 'Unknown themeId'),
  method: z.enum(['coins', 'milestone']).optional().default('coins'),
  idempotencyKey: z.string().trim().min(4).max(128).optional(),
});

module.exports = {
  useBoosterSchema,
  acquireBoosterSchema,
  reviveSchema,
  unlockThemeSchema,
};
