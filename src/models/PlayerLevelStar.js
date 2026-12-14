const mongoose = require('mongoose');
const { MAX_LEVEL } = require('../config/economy');

const playerLevelStarSchema = new mongoose.Schema(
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
    stars: {
      type: Number,
      required: true,
      min: 1,
      max: 3,
    },
    bestWaitingUsed: {
      type: Number,
      min: 0,
      default: 0,
    },
  },
  {
    collection: 'playerlevelstars',
    timestamps: true,
  }
);

playerLevelStarSchema.index({ userId: 1, levelNumber: 1 }, { unique: true });
playerLevelStarSchema.index({ levelNumber: 1 });

module.exports = mongoose.model('PlayerLevelStar', playerLevelStarSchema);
