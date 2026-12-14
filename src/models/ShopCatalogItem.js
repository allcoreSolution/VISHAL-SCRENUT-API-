const mongoose = require('mongoose');

const shopCatalogItemSchema = new mongoose.Schema(
  {
    productId: {
      type: String,
      required: true,
      unique: true,
      trim: true,
    },
    category: {
      type: String,
      enum: ['BUNDLE', 'COINS'],
      required: true,
    },
    title: {
      type: String,
      required: true,
      trim: true,
    },
    description: {
      type: String,
      required: true,
      trim: true,
    },
    priceUsdCents: {
      type: Number,
      required: true,
      min: 0,
    },
    discountPercent: {
      type: Number,
      min: 0,
      max: 95,
      default: 0,
    },
    promoRibbon: {
      type: String,
      default: null,
    },
    coins: {
      type: Number,
      min: 0,
      default: 0,
    },
    drills: {
      type: Number,
      min: 0,
      default: 0,
    },
    hammers: {
      type: Number,
      min: 0,
      default: 0,
    },
    brooms: {
      type: Number,
      min: 0,
      default: 0,
    },
    isConsumable: {
      type: Boolean,
      default: true,
    },
    isActive: {
      type: Boolean,
      default: true,
    },
    sortOrder: {
      type: Number,
      default: 0,
    },
  },
  {
    collection: 'shopcatalogitems',
    timestamps: true,
  }
);

shopCatalogItemSchema.index({ isActive: 1, sortOrder: 1 });

module.exports = mongoose.model('ShopCatalogItem', shopCatalogItemSchema);
