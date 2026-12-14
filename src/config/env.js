const dotenv = require('dotenv');

dotenv.config({ quiet: true });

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
