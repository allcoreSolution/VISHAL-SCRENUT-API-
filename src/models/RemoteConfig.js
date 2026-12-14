const mongoose = require('mongoose');

const remoteConfigSchema = new mongoose.Schema(
  {
    key: {
      type: String,
      required: true,
      unique: true,
      trim: true,
    },
    value: {
      type: mongoose.Schema.Types.Mixed,
      required: true,
    },
  },
  {
    collection: 'remoteconfigs',
    timestamps: true,
  }
);

module.exports = mongoose.model('RemoteConfig', remoteConfigSchema);
