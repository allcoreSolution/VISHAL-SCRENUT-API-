const { z } = require('zod');
const { MAX_LEVEL } = require('../../config/economy');
const env = require('../../config/env');

const leaderboardQuerySchema = z.object({
  type: z.enum(['global', 'weekly']).optional().default('global'),
  limit: z.coerce.number().int().min(1).max(100).optional().default(50),
  offset: z.coerce.number().int().min(0).max(5000).optional().default(0),
});

const analyticsEventItemSchema = z.object({
  eventName: z.string().trim().min(2).max(64),
  levelNumber: z.number().int().min(1).max(MAX_LEVEL).nullable().optional(),
  tierId: z.string().trim().max(32).nullable().optional(),
  payload: z.record(z.string(), z.any()).nullable().optional(),
  clientTs: z.string().datetime().optional(),
});

const analyticsBatchSchema = z.object({
  events: z.array(analyticsEventItemSchema).min(1).max(100),
});

const adminGrantSchema = z
  .object({
    coinDelta: z.number().int().min(-env.ADMIN_MAX_COIN_GRANT).max(env.ADMIN_MAX_COIN_GRANT).optional().default(0),
    drillDelta: z.number().int().min(-env.ADMIN_MAX_BOOSTER_GRANT).max(env.ADMIN_MAX_BOOSTER_GRANT).optional().default(0),
    hammerDelta: z.number().int().min(-env.ADMIN_MAX_BOOSTER_GRANT).max(env.ADMIN_MAX_BOOSTER_GRANT).optional().default(0),
    broomDelta: z.number().int().min(-env.ADMIN_MAX_BOOSTER_GRANT).max(env.ADMIN_MAX_BOOSTER_GRANT).optional().default(0),
    reason: z.string().trim().min(5).max(255),
    idempotencyKey: z.string().trim().min(4).max(128).optional(),
  })
  .refine(
    (d) =>
      d.coinDelta !== 0 || d.drillDelta !== 0 || d.hammerDelta !== 0 || d.broomDelta !== 0,
    { message: 'At least one non-zero wallet delta must be specified' }
  );

const adminUpdateShopItemSchema = z
  .object({
    title: z.string().trim().min(1).max(100).optional(),
    description: z.string().trim().min(1).max(255).optional(),
    priceUsdCents: z.number().int().min(0).max(100000).optional(),
    discountPercent: z.number().int().min(0).max(95).optional(),
    promoRibbon: z.string().trim().max(40).nullable().optional(),
    coins: z.number().int().min(0).max(1000000).optional(),
    drills: z.number().int().min(0).max(1000).optional(),
    hammers: z.number().int().min(0).max(1000).optional(),
    brooms: z.number().int().min(0).max(1000).optional(),
    isActive: z.boolean().optional(),
    sortOrder: z.number().int().min(0).optional(),
  })
  .refine((obj) => Object.keys(obj).length > 0, {
    message: 'At least one field to update must be provided',
  });

const adminUpdateConfigSchema = z.object({
  value: z.any().refine((val) => val !== undefined, 'value is required'),
});

const adminLevelMetricsQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(500).optional().default(50),
});

module.exports = {
  leaderboardQuerySchema,
  analyticsBatchSchema,
  adminGrantSchema,
  adminUpdateShopItemSchema,
  adminUpdateConfigSchema,
  adminLevelMetricsQuerySchema,
};
