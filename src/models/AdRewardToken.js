const mongoose = require('mongoose');

const adRewardTokenSchema = new mongoose.Schema(
  {
    transactionId: {
      type: String,
      required: true,
      unique: true,
      trim: true,
    },
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    adUnit: {
      type: String,
      default: null,
    },
    rewardItem: {
      type: String,
      default: null,
    },
    rewardAmount: {
      type: Number,
      default: 1,
    },
    customData: {
      type: String,
      default: null,
    },
    consumedAt: {
      type: Date,
      default: null,
    },
    consumedFor: {
      type: String,
      default: null,
    },
  },
  {
    collection: 'adrewardtokens',
    timestamps: { createdAt: true, updatedAt: false },
  }
);

adRewardTokenSchema.index({ userId: 1, consumedAt: 1 });

module.exports = mongoose.model('AdRewardToken', adRewardTokenSchema);
