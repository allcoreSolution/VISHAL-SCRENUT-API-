const { z } = require('zod');

const guestAuthSchema = z.object({
  deviceId: z.string().trim().min(4).max(128),
  deviceSecret: z.string().trim().min(20).max(256).optional(),
  integrityToken: z.string().trim().min(20).max(20000).optional(),
  displayName: z.string().trim().min(1).max(40).optional(),
  avatar: z.string().trim().max(255).optional(),
});

const googleAuthSchema = z.object({
  idToken: z.string().trim().min(10),
  deviceId: z.string().trim().min(4).max(128).optional(),
  deviceSecret: z.string().trim().min(20).max(256).optional(),
  displayName: z.string().trim().min(1).max(40).optional(),
  avatar: z.string().trim().max(255).optional(),
});

const refreshTokenSchema = z.object({
  refreshToken: z.string().trim().min(20),
});

module.exports = {
  guestAuthSchema,
  googleAuthSchema,
  refreshTokenSchema,
};
