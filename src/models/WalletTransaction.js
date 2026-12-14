const mongoose = require('mongoose');

const walletTransactionSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    type: {
      type: String,
      enum: ['CREDIT', 'DEBIT', 'EXCHANGE', 'ADJUSTMENT', 'EVENT'],
      required: true,
    },
    coinDelta: {
      type: Number,
      default: 0,
    },
    drillDelta: {
      type: Number,
      default: 0,
    },
    hammerDelta: {
      type: Number,
      default: 0,
    },
    broomDelta: {
      type: Number,
      default: 0,
    },
    source: {
      type: String,
      required: true,
      trim: true,
    },
    idempotencyKey: {
      type: String,
      required: true,
      unique: true,
      trim: true,
    },
    metadata: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },
  },
  {
    collection: 'wallettransactions',
    timestamps: { createdAt: true, updatedAt: false },
  }
);

walletTransactionSchema.index({ userId: 1, createdAt: -1 });
walletTransactionSchema.index({ source: 1 });

module.exports = mongoose.model('WalletTransaction', walletTransactionSchema);
