const path = require('path');
const dotenv = require('dotenv');

const ENV_FILE_PATH = path.resolve(__dirname, '../../.env');

if (process.env.NODE_ENV !== 'test') {
  const result = dotenv.config({ path: ENV_FILE_PATH, quiet: true });
  const isProd = process.env.NODE_ENV === 'production';

  if (result.error && result.error.code === 'ENOENT' && !isProd && !process.env.MONGODB_URI) {
    console.warn(
      `[WARN] .env file not found at ${ENV_FILE_PATH}. Falling back to local MongoDB (127.0.0.1:27017).`
    );
  } else if (!isProd && !process.env.MONGODB_URI) {
    console.warn(
      '[WARN] MONGODB_URI is not set in .env. Falling back to local MongoDB (127.0.0.1:27017).'
    );
  } else if (!isProd && /<[^>]+>/.test(process.env.MONGODB_URI || '')) {
    console.warn(
      '[WARN] MONGODB_URI in .env still contains a placeholder (e.g. <YOUR_ATLAS_PASSWORD>). Replace it with your real MongoDB Atlas password.'
    );
  }
}

const { buildEnv, EnvValidationError } = require('./envSchema');

let env;
try {
  env = buildEnv(process.env);
} catch (err) {
  if (err instanceof EnvValidationError) {
    console.error(`[FATAL] ${err.message}`);
    process.exit(1);
  }
  throw err;
}

module.exports = env;
