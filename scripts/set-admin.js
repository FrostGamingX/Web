require('dotenv').config();

const { auth } = require('../firebase-admin');

async function main() {
  const email = process.argv[2] && process.argv[2].trim().toLowerCase();
  if (!email) {
    throw new Error('Gunakan: npm run grant-admin -- admin@example.com');
  }

  const user = await auth.getUserByEmail(email);
  await auth.setCustomUserClaims(user.uid, {
    ...user.customClaims,
    admin: true
  });
  console.log(`Hak administrator diberikan kepada ${email}. Keluar lalu masuk kembali di web.`);
}

main().catch((error) => {
  console.error('Gagal memberikan hak administrator:', error.message);
  process.exitCode = 1;
});
