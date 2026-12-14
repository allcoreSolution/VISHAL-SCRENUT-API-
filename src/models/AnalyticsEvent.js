const mongoose = require('mongoose');

const analyticsEventSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    eventName: {
      type: String,
      required: true,
      trim: true,
    },
    levelNumber: {
      type: Number,
      default: null,
    },
    tierId: {
      type: String,
      default: null,
    },
    payload: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },
    clientTs: {
      type: Date,
      default: null,
    },
  },
  {
    collection: 'analyticsevents',
    timestamps: { createdAt: true, updatedAt: false },
  }
);

analyticsEventSchema.index({ eventName: 1, levelNumber: 1 });
analyticsEventSchema.index({ userId: 1, createdAt: -1 });

module.exports = mongoose.model('AnalyticsEvent', analyticsEventSchema);
