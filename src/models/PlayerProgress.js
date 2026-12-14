const mongoose = require('mongoose');
const { MAX_LEVEL } = require('../config/economy');

const playerProgressSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      unique: true,
    },
    currentLevel: {
      type: Number,
      min: 1,
      max: MAX_LEVEL,
      default: 1,
    },
    highestLevel: {
      type: Number,
      min: 1,
      max: MAX_LEVEL,
      default: 1,
    },
    levelsWon: {
      type: Number,
      min: 0,
      default: 0,
    },
    totalStars: {
      type: Number,
      min: 0,
      default: 0,
    },
    weeklyStars: {
      type: Number,
      min: 0,
      default: 0,
    },
    weeklyPeriodKey: {
      type: String,
      default: '',
    },
    selectedThemeId: {
      type: String,
      default: 'classic_wood',
    },
    soundEnabled: {
      type: Boolean,
      default: true,
    },
    hapticsEnabled: {
      type: Boolean,
      default: true,
    },
    syncVersion: {
      type: Number,
      min: 1,
      default: 1,
    },
    cheatStrikes: {
      type: Number,
      min: 0,
      default: 0,
    },
    leaderboardBanned: {
      type: Boolean,
      default: false,
    },
    lastCheatReason: {
      type: String,
      default: null,
    },
    lastCheatAt: {
      type: Date,
      default: null,
    },
  },
  {
    collection: 'playerprogress',
    timestamps: true,
  }
);

playerProgressSchema.index({ totalStars: -1, highestLevel: -1, updatedAt: 1 });
playerProgressSchema.index({ weeklyPeriodKey: 1, weeklyStars: -1, totalStars: -1 });

module.exports = mongoose.model('PlayerProgress', playerProgressSchema);
