const mongoose = require('mongoose');
const { MAX_LEVEL } = require('../config/economy');

const levelSessionSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    levelNumber: {
      type: Number,
      required: true,
      min: 1,
      max: MAX_LEVEL,
    },
    startedAt: {
      type: Date,
      default: Date.now,
    },
    completedAt: {
      type: Date,
      default: null,
    },
    abandonedAt: {
      type: Date,
      default: null,
    },
    source: {
      type: String,
      enum: ['online', 'offline'],
      default: 'online',
    },
    clientEventId: {
      type: String,
      default: undefined,
    },
    isFirstCompletion: {
      type: Boolean,
      default: false,
    },
    clientDurationSec: {
      type: Number,
      min: 0,
      default: null,
    },
    starsEarned: {
      type: Number,
      min: 1,
      max: 3,
      default: null,
    },
    baseCoinsAwarded: {
      type: Number,
      min: 0,
      default: 0,
    },
    doubleRewardClaimed: {
      type: Boolean,
      default: false,
    },
    usedBooster: {
      type: Boolean,
      default: false,
    },
    peakWaitingUsed: {
      type: Number,
      min: 0,
      default: null,
    },
    durationSec: {
      type: Number,
      min: 0,
      default: null,
    },
  },
  {
    collection: 'levelsessions',
    timestamps: true,
  }
);

levelSessionSchema.index({ userId: 1, levelNumber: 1, startedAt: -1 });
levelSessionSchema.index({ levelNumber: 1, completedAt: 1 });
levelSessionSchema.index({ userId: 1, isFirstCompletion: 1, completedAt: -1 });
levelSessionSchema.index(
  { userId: 1, clientEventId: 1 },
  { unique: true, partialFilterExpression: { clientEventId: { $type: 'string' } } }
);

module.exports = mongoose.model('LevelSession', levelSessionSchema);
