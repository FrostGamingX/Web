const admin = require('firebase-admin');

const projectId = process.env.FIREBASE_PROJECT_ID || 'behealthy-6ee8c';
const serviceAccountJson = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;

let credential = admin.credential.applicationDefault();
if (serviceAccountJson) {
  let serviceAccount;
  try {
    serviceAccount = JSON.parse(serviceAccountJson);
  } catch (error) {
    throw new Error('FIREBASE_SERVICE_ACCOUNT_JSON bukan JSON yang valid.', {
      cause: error
    });
  }
  credential = admin.credential.cert(serviceAccount);
}

admin.initializeApp({ credential, projectId });

module.exports = {
  admin,
  auth: admin.auth(),
  db: admin.firestore()
};
