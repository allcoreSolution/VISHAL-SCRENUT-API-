const mongoose = require('mongoose');

const playerUnlockSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      unique: true,
    },
    unlockedLevels: {
      type: [Number],
      default: () => [1],
    },
    unlockedTiers: {
      type: [String],
      default: () => ['beginner'],
    },
    unlockedThemes: {
      type: [String],
      default: () => ['classic_wood'],
    },
  },
  {
    collection: 'playerunlocks',
    timestamps: true,
  }
);

module.exports = mongoose.model('PlayerUnlock', playerUnlockSchema);
