const mongoose = require('mongoose');

const dailyRewardSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      unique: true,
    },
    streakDay: {
      type: Number,
      min: 0,
      max: 7,
      default: 0,
    },
    lastClaimDateUtc: {
      type: String,
      default: null,
    },
    totalClaims: {
      type: Number,
      min: 0,
      default: 0,
    },
  },
  {
    collection: 'dailyrewards',
    timestamps: true,
  }
);

module.exports = mongoose.model('DailyReward', dailyRewardSchema);
