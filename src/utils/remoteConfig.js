const { z } = require('zod');
const { BadRequestError } = require('./errors');

const rewardEntry = z.object({
  day: z.number().int().min(1).max(7),
  coins: z.number().int().min(0).max(5000),
  drills: z.number().int().min(0).max(10),
  hammers: z.number().int().min(0).max(10),
  brooms: z.number().int().min(0).max(10),
});

const semver = z.string().regex(/^\d+\.\d+\.\d+$/, 'Expected semantic version like 1.2.3');

/** Whitelisted, typed remote-config keys. Unknown keys and malformed values are rejected. */
const CONFIG_SCHEMAS = {
  minSupportedVersion: semver,
  latestVersion: semver,
  forceUpdate: z.boolean(),
  maintenanceMode: z.boolean(),
  maintenanceMessage: z.string().max(500).nullable(),
  adsEnabled: z.boolean(),
  dailyRewardTable: z
    .array(rewardEntry)
    .length(7)
    .refine((rows) => rows.every((r, i) => r.day === i + 1), 'Rows must be ordered day 1..7'),
  seasonalEvents: z
    .array(
      z.object({
        id: z.string().min(1).max(64),
        title: z.string().min(1).max(100),
        startsAt: z.string().datetime(),
        endsAt: z.string().datetime(),
        productIds: z.array(z.string().max(100)).max(20).optional(),
        discountPercent: z.number().int().min(0).max(90).optional(),
        banner: z.string().max(255).nullable().optional(),
      })
    )
    .max(20),
};

function validateRemoteConfigValue(key, value) {
  const schema = CONFIG_SCHEMAS[key];
  if (!schema) {
    throw new BadRequestError(
      `Unknown or read-only remote config key '${key}'`,
      'UNKNOWN_CONFIG_KEY',
      { allowedKeys: Object.keys(CONFIG_SCHEMAS) }
    );
  }
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    throw new BadRequestError('Invalid remote config value', 'INVALID_CONFIG_VALUE', parsed.error.flatten());
  }
  return parsed.data;
}

module.exports = { validateRemoteConfigValue, CONFIG_SCHEMAS };
