const { z } = require('zod');
const { MAX_LEVEL, THEMES } = require('../../config/economy');

const { ANTI_CHEAT } = require('../../config/economy');

/**
 * Offline-first sync contract.
 * The client may ONLY send (a) preferences and (b) a queue of "level won" events that happened
 * while offline. Unlocks, star totals, highest level, wallet balances etc. are derived by the
 * server by replaying and validating those events. Any legacy client-authoritative fields
 * (levelStars, unlockedLevels, unlockedTiers, unlockedThemes, highestLevel, levelsWon) are
 * ignored and reported back in `ignoredClientFields`.
 */
const offlineLevelEventSchema = z.object({
  eventId: z.string().trim().min(8).max(64),
  type: z.literal('LEVEL_COMPLETE').optional().default('LEVEL_COMPLETE'),
  levelNumber: z.number().int().min(1).max(MAX_LEVEL),
  stars: z.number().int().min(1).max(3),
  durationSec: z.number().int().min(0).max(86400),
  usedBooster: z.boolean().optional().default(false),
  peakWaitingUsed: z.number().int().min(0).max(100).optional().default(0),
  occurredAt: z.string().datetime(),
});

const syncPlayerSchema = z.object({
  clientSyncVersion: z.number().int().min(0).optional().default(0),
  currentLevel: z.number().int().min(1).max(MAX_LEVEL).optional(),
  selectedThemeId: z
    .string()
    .refine((v) => Boolean(THEMES[v]), 'Unknown themeId')
    .optional(),
  soundEnabled: z.boolean().optional(),
  hapticsEnabled: z.boolean().optional(),
  events: z.array(offlineLevelEventSchema).max(ANTI_CHEAT.maxSyncEvents).optional().default([]),
});

const LEGACY_CLIENT_FIELDS = [
  'levelStars',
  'unlockedLevels',
  'unlockedTiers',
  'unlockedThemes',
  'highestLevel',
  'levelsWon',
];

const preferencesSchema = z
  .object({
    soundEnabled: z.boolean().optional(),
    hapticsEnabled: z.boolean().optional(),
    selectedThemeId: z
      .string()
      .refine((v) => Boolean(THEMES[v]), 'Unknown themeId')
      .optional(),
    displayName: z.string().trim().min(1).max(40).optional(),
    avatar: z.string().trim().max(255).nullable().optional(),
  })
  .refine((obj) => Object.keys(obj).length > 0, {
    message: 'At least one preference field must be provided',
  });

module.exports = {
  LEGACY_CLIENT_FIELDS,
  syncPlayerSchema,
  preferencesSchema,
};
