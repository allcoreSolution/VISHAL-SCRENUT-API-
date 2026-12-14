const mongoose = require('mongoose');
const { STARTING_WALLET } = require('../config/economy');

const playerWalletSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      unique: true,
    },
    coins: {
      type: Number,
      min: 0,
      default: STARTING_WALLET.coins,
    },
    drills: {
      type: Number,
      min: 0,
      default: STARTING_WALLET.drills,
    },
    hammers: {
      type: Number,
      min: 0,
      default: STARTING_WALLET.hammers,
    },
    brooms: {
      type: Number,
      min: 0,
      default: STARTING_WALLET.brooms,
    },
  },
  {
    collection: 'playerwallets',
    timestamps: true,
  }
);

module.exports = mongoose.model('PlayerWallet', playerWalletSchema);
