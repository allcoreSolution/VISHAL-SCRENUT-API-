const MAX_LEVEL = 500;

const STARTING_WALLET = {
  coins: 100,
  drills: 2,
  hammers: 2,
  brooms: 2,
};

const BOOSTER_TYPES = ['drill', 'hammer', 'broom'];

const BOOSTER_FIELD_MAP = {
  drill: 'drills',
  hammer: 'hammers',
  broom: 'brooms',
};

const BOOSTER_DELTA_MAP = {
  drill: 'drillDelta',
  hammer: 'hammerDelta',
  broom: 'broomDelta',
};

const COSTS = {
  boosterAcquireCoins: 100,
  reviveCoins: 100,
  levelUnlockCoins: 150,
};

const TIERS = [
  {
    id: 'beginner',
    name: 'Beginner',
    index: 0,
    startLevel: 1,
    endLevel: 100,
    unlockCostCoins: 0,
    completionBonus: { coins: 150, hammers: 0 },
  },
  {
    id: 'intermediate',
    name: 'Intermediate',
    index: 1,
    startLevel: 101,
    endLevel: 200,
    unlockCostCoins: 500,
    completionBonus: { coins: 250, hammers: 0 },
  },
  {
    id: 'advanced',
    name: 'Advanced',
    index: 2,
    startLevel: 201,
    endLevel: 300,
    unlockCostCoins: 1000,
    completionBonus: { coins: 400, hammers: 1 },
  },
  {
    id: 'master',
    name: 'Master',
    index: 3,
    startLevel: 301,
    endLevel: 400,
    unlockCostCoins: 1500,
    completionBonus: { coins: 600, hammers: 1 },
  },
  {
    id: 'legend',
    name: 'Legend',
    index: 4,
    startLevel: 401,
    endLevel: 500,
    unlockCostCoins: 2500,
    completionBonus: { coins: 1000, hammers: 2 },
  },
];

const TIER_MAP = Object.fromEntries(TIERS.map((t) => [t.id, t]));

function getTierForLevel(levelNumber) {
  return TIERS.find((t) => levelNumber >= t.startLevel && levelNumber <= t.endLevel) || TIERS[0];
}

function calculateLevelWinCoins(levelNumber, stars, isFirstCompletion) {
  const tier = getTierForLevel(levelNumber);
  if (isFirstCompletion) {
    return 20 + tier.index * 5 + stars * 10;
  }
  return 10 + stars * 5;
}

/**
 * Server-side anti-cheat tuning. These are the knobs to adjust after observing real play data.
 */
const ANTI_CHEAT = {
  // Minimum wall-clock seconds (measured by the SERVER between /start and /complete) for a win.
  minDurationSec(levelNumber) {
    return 5 + Math.floor((levelNumber - 1) / 50) * 2;
  },
  maxSessionAgeSec: 6 * 60 * 60,
  durationToleranceSec: 15,
  // Replays of an already-won level only pay for newly earned stars.
  replayCoinsPerStar: 10,
  // Hard ceiling on brand-new level wins per rolling 24h (blocks scripted 1..500 sweeps).
  maxNewLevelsPerDay: 80,
  // Offline events older than this are refused; future-dated events are refused.
  offlineEventMaxAgeDays: 14,
  offlineEventFutureSkewSec: 300,
  maxSyncEvents: 100,
};

const THEMES = {
  classic_wood: {
    id: 'classic_wood',
    name: 'Classic Wood',
    costCoins: 0,
    milestoneLevel: 1,
  },
  midnight_slate: {
    id: 'midnight_slate',
    name: 'Midnight Slate',
    costCoins: 300,
    milestoneLevel: null,
  },
  neon_workshop: {
    id: 'neon_workshop',
    name: 'Neon Workshop',
    costCoins: 500,
    milestoneLevel: null,
  },
  royal_brass: {
    id: 'royal_brass',
    name: 'Royal Brass',
    costCoins: 800,
    milestoneLevel: null,
  },
  arctic_steel: {
    id: 'arctic_steel',
    name: 'Arctic Steel',
    costCoins: 600,
    milestoneLevel: 50,
  },
  emerald_forge: {
    id: 'emerald_forge',
    name: 'Emerald Forge',
    costCoins: 1000,
    milestoneLevel: 150,
  },
  obsidian_gold: {
    id: 'obsidian_gold',
    name: 'Obsidian Gold',
    costCoins: 1500,
    milestoneLevel: 300,
  },
};

const DAILY_REWARD_TABLE = [
  { day: 1, coins: 50, drills: 0, hammers: 0, brooms: 0 },
  { day: 2, coins: 75, drills: 0, hammers: 0, brooms: 0 },
  { day: 3, coins: 100, drills: 0, hammers: 0, brooms: 0 },
  { day: 4, coins: 150, drills: 0, hammers: 0, brooms: 0 },
  { day: 5, coins: 200, drills: 0, hammers: 0, brooms: 0 },
  { day: 6, coins: 300, drills: 0, hammers: 0, brooms: 0 },
  { day: 7, coins: 500, drills: 0, hammers: 1, brooms: 0 },
];

const DEFAULT_SHOP_CATALOG = [
  {
    productId: 'bundle_beginner',
    category: 'BUNDLE',
    title: 'Beginner Bundle',
    description: '500 Coins + 3 Drills + 3 Hammers + 3 Brooms',
    priceUsdCents: 299,
    discountPercent: 30,
    promoRibbon: 'LIMITED OFFER',
    coins: 500,
    drills: 3,
    hammers: 3,
    brooms: 3,
    isConsumable: true,
    isActive: true,
    sortOrder: 1,
  },
  {
    productId: 'bundle_master',
    category: 'BUNDLE',
    title: 'Master Bundle',
    description: '1,500 Coins + 6 Drills + 6 Hammers + 6 Brooms',
    priceUsdCents: 699,
    discountPercent: 35,
    promoRibbon: 'POPULAR',
    coins: 1500,
    drills: 6,
    hammers: 6,
    brooms: 6,
    isConsumable: true,
    isActive: true,
    sortOrder: 2,
  },
  {
    productId: 'bundle_mega',
    category: 'BUNDLE',
    title: 'Mega Bundle',
    description: '4,000 Coins + 12 Drills + 12 Hammers + 12 Brooms',
    priceUsdCents: 1499,
    discountPercent: 40,
    promoRibbon: 'BEST VALUE',
    coins: 4000,
    drills: 12,
    hammers: 12,
    brooms: 12,
    isConsumable: true,
    isActive: true,
    sortOrder: 3,
  },
  {
    productId: 'bundle_ultra',
    category: 'BUNDLE',
    title: 'Ultra Bundle',
    description: '10,000 Coins + 25 Drills + 25 Hammers + 25 Brooms',
    priceUsdCents: 2999,
    discountPercent: 50,
    promoRibbon: 'LIMITED OFFER',
    coins: 10000,
    drills: 25,
    hammers: 25,
    brooms: 25,
    isConsumable: true,
    isActive: true,
    sortOrder: 4,
  },
  {
    productId: 'coins_300',
    category: 'COINS',
    title: 'Handful of Coins',
    description: '300 Coins',
    priceUsdCents: 99,
    discountPercent: 0,
    promoRibbon: null,
    coins: 300,
    drills: 0,
    hammers: 0,
    brooms: 0,
    isConsumable: true,
    isActive: true,
    sortOrder: 5,
  },
  {
    productId: 'coins_600',
    category: 'COINS',
    title: 'Pouch of Coins',
    description: '600 Coins',
    priceUsdCents: 199,
    discountPercent: 0,
    promoRibbon: null,
    coins: 600,
    drills: 0,
    hammers: 0,
    brooms: 0,
    isConsumable: true,
    isActive: true,
    sortOrder: 6,
  },
  {
    productId: 'coins_1500',
    category: 'COINS',
    title: 'Bag of Coins',
    description: '1,500 Coins',
    priceUsdCents: 399,
    discountPercent: 10,
    promoRibbon: 'POPULAR',
    coins: 1500,
    drills: 0,
    hammers: 0,
    brooms: 0,
    isConsumable: true,
    isActive: true,
    sortOrder: 7,
  },
  {
    productId: 'coins_3000',
    category: 'COINS',
    title: 'Chest of Coins',
    description: '3,000 Coins',
    priceUsdCents: 799,
    discountPercent: 15,
    promoRibbon: null,
    coins: 3000,
    drills: 0,
    hammers: 0,
    brooms: 0,
    isConsumable: true,
    isActive: true,
    sortOrder: 8,
  },
  {
    productId: 'coins_6000',
    category: 'COINS',
    title: 'Vault of Coins',
    description: '6,000 Coins',
    priceUsdCents: 1299,
    discountPercent: 20,
    promoRibbon: null,
    coins: 6000,
    drills: 0,
    hammers: 0,
    brooms: 0,
    isConsumable: true,
    isActive: true,
    sortOrder: 9,
  },
  {
    productId: 'coins_12000',
    category: 'COINS',
    title: 'Treasury of Coins',
    description: '12,000 Coins',
    priceUsdCents: 1999,
    discountPercent: 25,
    promoRibbon: 'BEST VALUE',
    coins: 12000,
    drills: 0,
    hammers: 0,
    brooms: 0,
    isConsumable: true,
    isActive: true,
    sortOrder: 10,
  },
];

const DEFAULT_REMOTE_CONFIG = {
  minSupportedVersion: '1.0.0',
  latestVersion: '1.0.0',
  forceUpdate: false,
  maintenanceMode: false,
  maintenanceMessage: null,
  adsEnabled: true,
  dailyRewardTable: DAILY_REWARD_TABLE,
  seasonalEvents: [],
  economyCosts: COSTS,
};

module.exports = {
  ANTI_CHEAT,
  MAX_LEVEL,
  STARTING_WALLET,
  BOOSTER_TYPES,
  BOOSTER_FIELD_MAP,
  BOOSTER_DELTA_MAP,
  COSTS,
  TIERS,
  TIER_MAP,
  THEMES,
  DAILY_REWARD_TABLE,
  DEFAULT_SHOP_CATALOG,
  DEFAULT_REMOTE_CONFIG,
  getTierForLevel,
  calculateLevelWinCoins,
};
