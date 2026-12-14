/* Usage: npm run admin:promote -- <userId|email>   (grants role=admin to an existing player) */
const mongoose = require('mongoose');
const { connectDB, disconnectDB } = require('../src/config/db');
const { User, AdminAuditLog } = require('../src/models');

async function main() {
  const identifier = process.argv[2];
  if (!identifier) throw new Error('Usage: npm run admin:promote -- <userId|email>');
  await connectDB();
  const filter = mongoose.isValidObjectId(identifier) ? { _id: identifier } : { email: identifier.toLowerCase() };
  const user = await User.findOneAndUpdate(filter, { $set: { role: 'admin' } }, { returnDocument: 'after' });
  if (!user) throw new Error('User not found');
  await AdminAuditLog.create({ adminId: 'cli', action: 'ADMIN_PROMOTE', targetUserId: user._id, details: {} });
  console.log(`User ${user._id} is now an admin.`);
}

main()
  .catch((e) => { console.error(e.message); process.exitCode = 1; })
  .finally(() => disconnectDB());
