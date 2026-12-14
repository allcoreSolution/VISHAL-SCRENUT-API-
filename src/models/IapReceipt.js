const mongoose = require('mongoose');

const iapReceiptSchema = new mongoose.Schema(
  {
    // userId is nulled (receipt anonymised) when an account is deleted so that the purchase
    // token can never be replayed into a new account.
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    deletedUserHash: {
      type: String,
      default: null,
    },
    credited: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },
    ackState: {
      type: String,
      enum: ['PENDING', 'DONE', 'NOT_REQUIRED', 'FAILED'],
      default: 'PENDING',
    },
    ackAttempts: {
      type: Number,
      default: 0,
    },
    acknowledgedAt: {
      type: Date,
      default: null,
    },
    refundedAt: {
      type: Date,
      default: null,
    },
    clawbackDeficit: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },
    productId: {
      type: String,
      required: true,
      trim: true,
    },
    purchaseToken: {
      type: String,
      required: true,
      unique: true,
      trim: true,
    },
    orderId: {
      type: String,
      default: null,
    },
    platform: {
      type: String,
      enum: ['android', 'ios'],
      default: 'android',
    },
    isConsumable: {
      type: Boolean,
      default: true,
    },
    status: {
      type: String,
      enum: ['VERIFIED', 'REJECTED', 'REFUNDED', 'RESTORED'],
      required: true,
    },
    rawResponse: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },
    verifiedAt: {
      type: Date,
      default: Date.now,
    },
  },
  {
    collection: 'iapreceipts',
    timestamps: true,
  }
);

iapReceiptSchema.index({ userId: 1, verifiedAt: -1 });
iapReceiptSchema.index({ productId: 1 });
iapReceiptSchema.index({ ackState: 1, ackAttempts: 1 });

module.exports = mongoose.model('IapReceipt', iapReceiptSchema);
