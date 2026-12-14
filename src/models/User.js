const mongoose = require('mongoose');

const userSchema = new mongoose.Schema(
  {
    guestDeviceId: {
      type: String,
      trim: true,
      default: undefined,
    },
    googleId: {
      type: String,
      trim: true,
      default: undefined,
    },
    email: {
      type: String,
      trim: true,
      lowercase: true,
      default: undefined,
    },
    guestSecretHash: {
      type: String,
      select: false,
      default: undefined,
    },
    passwordHash: {
      type: String,
      select: false,
      default: undefined,
    },
    displayName: {
      type: String,
      trim: true,
      maxlength: 40,
      default: 'Player',
    },
    avatar: {
      type: String,
      trim: true,
      maxlength: 255,
      default: null,
    },
    role: {
      type: String,
      enum: ['player', 'admin'],
      default: 'player',
    },
    lastLoginAt: {
      type: Date,
      default: Date.now,
    },
  },
  {
    collection: 'users',
    timestamps: true,
  }
);

userSchema.index(
  { guestDeviceId: 1 },
  { unique: true, partialFilterExpression: { guestDeviceId: { $type: 'string' } } }
);
userSchema.index(
  { googleId: 1 },
  { unique: true, partialFilterExpression: { googleId: { $type: 'string' } } }
);
userSchema.index(
  { email: 1 },
  { unique: true, partialFilterExpression: { email: { $type: 'string' } } }
);
userSchema.index({ createdAt: -1 });

module.exports = mongoose.model('User', userSchema);
