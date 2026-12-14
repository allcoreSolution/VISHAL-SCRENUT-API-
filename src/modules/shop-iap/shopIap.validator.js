const { z } = require('zod');

const verifyGoogleIapSchema = z.object({
  productId: z.string().trim().min(2).max(100),
  purchaseToken: z.string().trim().min(8).max(512),
  orderId: z.string().trim().max(128).optional(),
  packageName: z.string().trim().max(150).optional(),
});

const restoreIapSchema = z.object({
  purchases: z
    .array(
      z.object({
        productId: z.string().trim().min(2).max(100),
        purchaseToken: z.string().trim().min(8).max(512),
        orderId: z.string().trim().max(128).optional(),
      })
    )
    .max(20)
    .optional()
    .default([]),
});

module.exports = {
  verifyGoogleIapSchema,
  restoreIapSchema,
};
