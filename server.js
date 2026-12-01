require('dotenv').config();

const crypto = require('node:crypto');
const path = require('node:path');
const express = require('express');
const nodemailer = require('nodemailer');
const { FieldPath } = require('firebase-admin/firestore');
const { admin, auth, db } = require('./firebase-admin');

const app = express();
const port = Number(process.env.PORT) || 3000;
const projectId = process.env.FIREBASE_PROJECT_ID || 'behealthy-6ee8c';
const usersCollection = db.collection('users');
const bookingsCollection = db.collection('bookings');
const doctorsCollection = db.collection('doctors');
const hospitalsCollection = db.collection('hospitals');
const otpChallengesCollection = db.collection('otpChallenges');
const otpRateLimitsCollection = db.collection('otpRateLimits');
const OTP_COOLDOWN_MS = 60 * 1000;
const OTP_WINDOW_MS = 60 * 60 * 1000;
const OTP_EMAIL_LIMIT = 5;
const OTP_IP_LIMIT = 20;
const OTP_CODE_TTL_MS = 5 * 60 * 1000;
const OTP_MAX_VERIFY_ATTEMPTS = 5;
const editableFields = new Set([
  'namaLengkap',
  'email',
  'noTelepon',
  'tanggalLahir',
  'jenisKelamin'
]);
const defaultDoctors = [
  { id: 'dr-andi', name: 'dr. Andi Wijaya, Sp.PD', specialty: 'Spesialis Penyakit Dalam' },
  { id: 'dr-siti', name: 'dr. Siti Rahayu, Sp.KJ', specialty: 'Spesialis Kesehatan Jiwa' },
  { id: 'dr-budi', name: 'dr. Budi Santoso, Sp.OG', specialty: 'Spesialis Kandungan & Kebidanan' },
  { id: 'dr-rina', name: 'dr. Rina Melati, Sp.A', specialty: 'Spesialis Anak' }
];

app.disable('x-powered-by');
app.use(express.json({ limit: '16kb' }));
app.use(express.static(path.join(__dirname, 'public')));

function getOtpConfiguration() {
  const required = [
    'SMTP_HOST',
    'SMTP_PORT',
    'SMTP_USER',
    'SMTP_PASSWORD',
    'OTP_HASH_SECRET'
  ];
  const missing = required.filter((name) => !process.env[name]);
  if (missing.length) {
    return null;
  }

  if (process.env.OTP_HASH_SECRET.length < 32) {
    return null;
  }

  const port = Number(process.env.SMTP_PORT);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return null;
  }

  return {
    host: process.env.SMTP_HOST,
    port,
    user: process.env.SMTP_USER,
    password: process.env.SMTP_PASSWORD,
    from: process.env.SMTP_FROM || `BeHealthy <${process.env.SMTP_USER}>`,
    hashSecret: process.env.OTP_HASH_SECRET
  };
}

function hashValue(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function getRequestIp(req) {
  const remoteAddress = req.socket.remoteAddress || '';
  const isLoopback = remoteAddress === '127.0.0.1'
    || remoteAddress === '::1'
    || remoteAddress === '::ffff:127.0.0.1';
  const cloudflareAddress = req.get('cf-connecting-ip');
  if (isLoopback && cloudflareAddress) {
    return cloudflareAddress.trim();
  }
  return req.ip || remoteAddress || 'unknown';
}

function createOtpMailer(config) {
  return nodemailer.createTransport({
    host: config.host,
    port: config.port,
    secure: config.port === 465,
    auth: {
      user: config.user,
      pass: config.password
    }
  });
}

function createOtpEmail(code) {
  return {
    subject: 'Kode Verifikasi BeHealthy',
    html: '<div style="font-family:Arial,sans-serif;max-width:480px;'
      + 'margin:auto;padding:24px;border:1px solid #e0e0e0;border-radius:8px;">'
      + '<h2 style="color:#2e7d32;">Verifikasi Akun BeHealthy</h2>'
      + '<p>Gunakan kode berikut untuk menyelesaikan pendaftaran akun Anda:</p>'
      + `<p style="font-size:32px;font-weight:bold;letter-spacing:8px;`
      + `text-align:center;color:#2e7d32;margin:24px 0;">${code}</p>`
      + '<p>Kode berlaku selama <b>5 menit</b>. Jangan bagikan kode ini kepada siapa pun.</p>'
      + '<p style="color:#888;font-size:12px;">Jika Anda tidak merasa mendaftar, abaikan email ini.</p>'
      + '</div>'
  };
}

app.post('/api/otp/send', async (req, res, next) => {
  const email = typeof req.body?.email === 'string'
    ? req.body.email.trim().toLowerCase()
    : '';
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return res.status(400).json({ error: 'Alamat email tidak valid.' });
  }

  const config = getOtpConfiguration();
  if (!config) {
    return res.status(503).json({
      error: 'Layanan OTP belum dikonfigurasi di server.'
    });
  }

  const now = Date.now();
  const emailHash = hashValue(email);
  const ipHash = hashValue(getRequestIp(req));
  const challengeRef = otpChallengesCollection.doc(emailHash);
  const emailLimitRef = otpRateLimitsCollection.doc(`email_${emailHash}`);
  const ipLimitRef = otpRateLimitsCollection.doc(`ip_${ipHash}`);
  const code = crypto.randomInt(0, 1_000_000).toString().padStart(6, '0');
  const codeHash = crypto.createHmac('sha256', config.hashSecret)
    .update(`${email}:${code}`)
    .digest('hex');

  try {
    const reservation = await db.runTransaction(async (transaction) => {
      const emailLimitSnapshot = await transaction.get(emailLimitRef);
      const ipLimitSnapshot = await transaction.get(ipLimitRef);
      const emailLimit = emailLimitSnapshot.data() || {};
      const ipLimit = ipLimitSnapshot.data() || {};

      const lastSentAt = Number(emailLimit.lastSentAt) || 0;
      if (lastSentAt && now - lastSentAt < OTP_COOLDOWN_MS) {
        return {
          retryAfterSeconds: Math.ceil((OTP_COOLDOWN_MS - (now - lastSentAt)) / 1000)
        };
      }

      const emailWindowStart = Number(emailLimit.windowStartedAt) || 0;
      const emailCount = emailWindowStart && now - emailWindowStart < OTP_WINDOW_MS
        ? Number(emailLimit.count) || 0
        : 0;
      if (emailCount >= OTP_EMAIL_LIMIT) {
        return {
          retryAfterSeconds: Math.ceil((emailWindowStart + OTP_WINDOW_MS - now) / 1000)
        };
      }

      const ipWindowStart = Number(ipLimit.windowStartedAt) || 0;
      const ipCount = ipWindowStart && now - ipWindowStart < OTP_WINDOW_MS
        ? Number(ipLimit.count) || 0
        : 0;
      if (ipCount >= OTP_IP_LIMIT) {
        return {
          retryAfterSeconds: Math.ceil((ipWindowStart + OTP_WINDOW_MS - now) / 1000)
        };
      }

      transaction.set(emailLimitRef, {
        windowStartedAt: emailCount ? emailWindowStart : now,
        count: emailCount + 1,
        lastSentAt: now
      });
      transaction.set(ipLimitRef, {
        windowStartedAt: ipCount ? ipWindowStart : now,
        count: ipCount + 1
      });
      transaction.set(challengeRef, {
        codeHash,
        expiresAt: now + OTP_CODE_TTL_MS,
        attempts: 0
      });
      return { retryAfterSeconds: 0 };
    });

    if (reservation.retryAfterSeconds > 0) {
      return res.status(429).json({
        error: 'Terlalu sering meminta kode. Silakan coba lagi nanti.',
        retryAfterSeconds: reservation.retryAfterSeconds
      });
    }

    const mailer = createOtpMailer(config);
    const emailContent = createOtpEmail(code);
    await mailer.sendMail({
      from: config.from,
      to: email,
      subject: emailContent.subject,
      html: emailContent.html
    });
    return res.json({
      sent: true,
      cooldownSeconds: OTP_COOLDOWN_MS / 1000,
      expiresInSeconds: OTP_CODE_TTL_MS / 1000
    });
  } catch (error) {
    console.error('Gagal mengirim OTP:', error);
    return next(error);
  }
});

app.post('/api/otp/verify', async (req, res, next) => {
  const email = typeof req.body?.email === 'string'
    ? req.body.email.trim().toLowerCase()
    : '';
  const code = typeof req.body?.code === 'string' ? req.body.code.trim() : '';
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
    || !/^\d{6}$/.test(code)) {
    return res.status(400).json({ error: 'Email atau kode OTP tidak valid.' });
  }

  const config = getOtpConfiguration();
  if (!config) {
    return res.status(503).json({
      error: 'Layanan OTP belum dikonfigurasi di server.'
    });
  }

  const emailHash = hashValue(email);
  const challengeRef = otpChallengesCollection.doc(emailHash);
  const candidateHash = crypto.createHmac('sha256', config.hashSecret)
    .update(`${email}:${code}`)
    .digest('hex');

  try {
    const result = await db.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(challengeRef);
      if (!snapshot.exists) {
        return { status: 'invalid' };
      }

      const challenge = snapshot.data();
      if (Number(challenge.expiresAt) <= Date.now()) {
        transaction.delete(challengeRef);
        return { status: 'expired' };
      }

      const attempts = Number(challenge.attempts) || 0;
      if (attempts >= OTP_MAX_VERIFY_ATTEMPTS) {
        return { status: 'locked' };
      }

      const storedHash = Buffer.from(String(challenge.codeHash || ''), 'hex');
      const candidate = Buffer.from(candidateHash, 'hex');
      if (storedHash.length !== candidate.length
        || !crypto.timingSafeEqual(storedHash, candidate)) {
        transaction.update(challengeRef, { attempts: attempts + 1 });
        return { status: attempts + 1 >= OTP_MAX_VERIFY_ATTEMPTS ? 'locked' : 'invalid' };
      }

      transaction.delete(challengeRef);
      return { status: 'verified' };
    });

    if (result.status === 'verified') {
      return res.json({ verified: true });
    }
    if (result.status === 'locked') {
      return res.status(429).json({
        error: 'Terlalu banyak kode yang salah. Minta kode OTP baru untuk melanjutkan.'
      });
    }
    if (result.status === 'expired') {
      return res.status(400).json({
        error: 'Kode OTP sudah kedaluwarsa. Minta kode baru.'
      });
    }
    return res.status(400).json({ error: 'Kode OTP salah atau tidak tersedia.' });
  } catch (error) {
    console.error('Gagal memverifikasi OTP:', error);
    return next(error);
  }
});

app.get('/api/config', (req, res) => {
  const apiKey = process.env.FIREBASE_WEB_API_KEY;
  const appId = process.env.FIREBASE_WEB_APP_ID;
  if (!apiKey || !appId) {
    return res.status(503).json({
      error: 'Konfigurasi Firebase Web belum lengkap. Isi FIREBASE_WEB_API_KEY dan FIREBASE_WEB_APP_ID.'
    });
  }

  return res.json({
    apiKey,
    authDomain: process.env.FIREBASE_AUTH_DOMAIN || `${projectId}.firebaseapp.com`,
    projectId,
    appId
  });
});

app.get('/api/captcha/config', (req, res) => {
  const siteKey = process.env.TURNSTILE_SITE_KEY;
  const secretKey = process.env.TURNSTILE_SECRET_KEY;
  const expectedHostname = process.env.TURNSTILE_HOSTNAME;
  const isTestMode = process.env.TURNSTILE_TEST_MODE === 'true'
    && process.env.NODE_ENV !== 'production'
    && siteKey === '1x00000000000000000000AA'
    && secretKey === '1x0000000000000000000000000000000AA'
    && expectedHostname === 'example.com';
  if (!siteKey || !secretKey || !expectedHostname
    || (process.env.NODE_ENV === 'production' && siteKey === '1x00000000000000000000AA')
    || (process.env.TURNSTILE_TEST_MODE === 'true' && !isTestMode)) {
    return res.status(503).json({
      enabled: false,
      error: 'CAPTCHA belum dikonfigurasi. Admin perlu mengatur kunci dan hostname Cloudflare Turnstile.'
    });
  }

  return res.json({ enabled: true, siteKey });
});

app.post('/api/captcha/verify', async (req, res, next) => {
  const token = typeof req.body?.token === 'string' ? req.body.token.trim() : '';
  if (!token || token.length > 2048) {
    return res.status(400).json({ error: 'Token CAPTCHA tidak valid. Silakan coba lagi.' });
  }

  const secretKey = process.env.TURNSTILE_SECRET_KEY;
  const expectedHostname = process.env.TURNSTILE_HOSTNAME;
  const siteKey = process.env.TURNSTILE_SITE_KEY;
  const isTestMode = process.env.TURNSTILE_TEST_MODE === 'true'
    && process.env.NODE_ENV !== 'production'
    && siteKey === '1x00000000000000000000AA'
    && secretKey === '1x0000000000000000000000000000000AA'
    && expectedHostname === 'example.com';
  if (!siteKey || !secretKey || !expectedHostname
    || (process.env.NODE_ENV === 'production' && siteKey === '1x00000000000000000000AA')
    || (process.env.TURNSTILE_TEST_MODE === 'true' && !isTestMode)) {
    return res.status(503).json({
      error: 'CAPTCHA belum dikonfigurasi. Login melalui CAPTCHA belum tersedia.'
    });
  }

  try {
    const body = new URLSearchParams({
      secret: secretKey,
      response: token
    });
    const response = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
      signal: AbortSignal.timeout(8000)
    });
    if (!response.ok) {
      throw new Error(`Turnstile Siteverify returned HTTP ${response.status}.`);
    }

    const result = await response.json();
    const validTestResponse = isTestMode
      && result.success
      && result.hostname === 'example.com';
    const validProductionResponse = result.success
      && result.action === 'login'
      && typeof result.hostname === 'string'
      && result.hostname.toLowerCase() === expectedHostname.toLowerCase();
    if (!validTestResponse && !validProductionResponse) {
      return res.status(403).json({
        error: 'Pemeriksaan CAPTCHA gagal atau sudah kedaluwarsa. Silakan verifikasi ulang.'
      });
    }

    return res.json({ verified: true });
  } catch (error) {
    return next(error);
  }
});

async function requireAdmin(req, res, next) {
  const authorization = req.get('authorization') || '';
  const match = authorization.match(/^Bearer\s+(.+)$/i);
  if (!match) {
    return res.status(401).json({ error: 'Silakan masuk kembali.' });
  }

  try {
    req.user = await auth.verifyIdToken(match[1], true);
  } catch (error) {
    console.error('Gagal memverifikasi token Firebase:', error);
    return res.status(401).json({ error: 'Sesi tidak valid atau sudah berakhir. Silakan masuk kembali.' });
  }

  if (req.user.admin !== true) {
    return res.status(403).json({ error: 'Akun ini belum memiliki akses administrator.' });
  }

  return next();
}

function validateProfile(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return 'Data profil tidak valid.';
  }

  const unknownField = Object.keys(body).find((field) => !editableFields.has(field));
  if (unknownField) {
    return `Field ${unknownField} tidak dapat diubah.`;
  }

  const name = typeof body.namaLengkap === 'string' ? body.namaLengkap.trim() : '';
  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  const phone = typeof body.noTelepon === 'string' ? body.noTelepon.trim() : '';
  const birthDate = typeof body.tanggalLahir === 'string' ? body.tanggalLahir.trim() : '';
  const gender = typeof body.jenisKelamin === 'string' ? body.jenisKelamin.trim() : '';

  if (!name || name.length > 100) {
    return 'Nama lengkap wajib diisi dan maksimal 100 karakter.';
  }
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return 'Alamat email tidak valid.';
  }
  if (phone.length > 30) {
    return 'Nomor telepon maksimal 30 karakter.';
  }
  if (birthDate && !isValidBirthDate(birthDate)) {
    return 'Tanggal lahir harus menggunakan format dd/MM/yyyy.';
  }
  if (gender && !['Laki-laki', 'Perempuan'].includes(gender)) {
    return 'Jenis kelamin tidak valid.';
  }

  return {
    namaLengkap: name,
    email,
    noTelepon: phone,
    tanggalLahir: birthDate,
    jenisKelamin: gender
  };
}

function isValidBirthDate(value) {
  const match = value.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (!match) return false;
  const [, day, month, year] = match.map(Number);
  const date = new Date(year, month - 1, day);
  return date.getFullYear() === year
    && date.getMonth() === month - 1
    && date.getDate() === day;
}

function isMissingAuthUser(error) {
  return error.code === 'auth/user-not-found';
}

function toPublicUser(document, isAdmin) {
  const data = document.data();
  const createdAt = data.createdAt && typeof data.createdAt.toMillis === 'function'
    ? data.createdAt.toMillis()
    : (Number.isFinite(data.createdAt) ? data.createdAt : null);

  return {
    uid: document.id,
    email: data.email || '',
    namaLengkap: data.namaLengkap || '',
    noTelepon: data.noTelepon || '',
    tanggalLahir: data.tanggalLahir || '',
    jenisKelamin: data.jenisKelamin || '',
    fotoProfilUrl: data.fotoProfilUrl || '',
    createdAt,
    isAdmin
  };
}

async function loadDoctorCatalog() {
  const snapshot = await doctorsCollection.get();
  const savedDoctors = snapshot.docs.map((document) => ({
      id: document.id,
      ...(document.data() || {}),
      isDefault: false
    }));
  return [
    ...defaultDoctors.map((doctor) => ({ ...doctor, isDefault: true })),
    ...savedDoctors
  ];
}

function validateDoctor(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return 'Data dokter tidak valid.';
  }

  const name = typeof body.name === 'string' ? body.name.trim() : '';
  const specialty = typeof body.specialty === 'string' ? body.specialty.trim() : '';
  const phone = typeof body.phone === 'string' ? body.phone.trim() : '';
  const address = typeof body.address === 'string' ? body.address.trim() : '';
  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  const licenseNumber = typeof body.licenseNumber === 'string' ? body.licenseNumber.trim() : '';
  const notes = typeof body.notes === 'string' ? body.notes.trim() : '';

  if (!name || name.length > 120) return 'Nama dokter wajib diisi (maksimal 120 karakter).';
  if (!specialty || specialty.length > 120) return 'Bidang/spesialisasi wajib diisi (maksimal 120 karakter).';
  if (phone.length > 30) return 'Nomor telepon maksimal 30 karakter.';
  if (address.length > 300) return 'Alamat maksimal 300 karakter.';
  if (email && (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) {
    return 'Alamat email dokter tidak valid.';
  }
  if (licenseNumber.length > 60) return 'Nomor SIP maksimal 60 karakter.';
  if (notes.length > 500) return 'Catatan maksimal 500 karakter.';

  return { name, specialty, phone, address, email, licenseNumber, notes };
}

function validateHospital(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return 'Data fasilitas kesehatan tidak valid.';
  }

  const name = typeof body.name === 'string' ? body.name.trim() : '';
  const facilityType = typeof body.facilityType === 'string' ? body.facilityType : 'hospital';
  const address = typeof body.address === 'string' ? body.address.trim() : '';
  const phone = typeof body.phone === 'string' ? body.phone.trim() : '';
  const mapsUrl = typeof body.mapsUrl === 'string' ? body.mapsUrl.trim() : '';
  const source = body.source === 'google-maps' ? 'google-maps' : 'manual';

  if (!name || name.length > 160) return 'Nama fasilitas wajib diisi (maksimal 160 karakter).';
  if (!['hospital', 'puskesmas'].includes(facilityType)) return 'Jenis fasilitas kesehatan tidak valid.';
  if ((facilityType === 'hospital' && !address) || address.length > 500) {
    return 'Alamat wajib diisi untuk rumah sakit (maksimal 500 karakter).';
  }
  if (!phone || phone.length > 30) return 'Nomor telepon wajib diisi dan maksimal 30 karakter.';

  if (mapsUrl) {
    try {
      const url = new URL(mapsUrl);
      const allowedHosts = ['google.com', 'www.google.com', 'maps.google.com', 'maps.app.goo.gl', 'goo.gl'];
      if (url.protocol !== 'https:' || !allowedHosts.includes(url.hostname)) {
        return 'Tautan harus berasal dari Google Maps.';
      }
    } catch (error) {
      return 'Tautan Google Maps tidak valid.';
    }
  }
  if (source === 'google-maps' && !mapsUrl) {
    return 'Tempel tautan lokasi Google Maps yang sudah dipilih.';
  }

  return { name, facilityType, address, phone, mapsUrl, source };
}

function toPublicBooking(document) {
  const data = document.data() || {};
  const createdAt = data.timestamp && typeof data.timestamp.toMillis === 'function'
    ? data.timestamp.toMillis()
    : (Number.isFinite(data.timestamp) ? data.timestamp : null);
  const status = data.status || 'pending';

  return {
    id: document.id,
    userId: data.userId || '',
    namaLengkap: data.namaLengkap || '',
    email: data.email || '',
    tanggal: data.tanggal || '',
    lokasi: data.lokasi || '',
    jenisPemeriksaan: data.jenisPemeriksaan || 'Cek Kesehatan',
    status,
    paymentStatus: status === 'confirmed' ? 'paid' : (data.paymentStatus || 'pending'),
    harga: Number(data.harga) || 0,
    createdAt,
    assignedDoctorId: data.assignedDoctorId || data.doctorId || '',
    assignedDoctorName: data.assignedDoctorName || data.doctorName || '',
    assignedDoctorSpecialty: data.assignedDoctorSpecialty || data.doctorSpecialty || '',
    scheduleAt: data.scheduleAt || data.tanggal || '',
    confirmedAt: data.confirmedAt || null
  };
}

app.get('/api/users', requireAdmin, async (req, res, next) => {
  const requestedLimit = Number.parseInt(req.query.limit, 10);
  const limit = Number.isInteger(requestedLimit)
    ? Math.min(Math.max(requestedLimit, 1), 50)
    : 25;
  const cursor = req.query.cursor;

  if (cursor !== undefined && (typeof cursor !== 'string' || !cursor || cursor.length > 128)) {
    return res.status(400).json({ error: 'Penanda halaman tidak valid.' });
  }

  try {
    let query = usersCollection.orderBy(FieldPath.documentId()).limit(limit + 1);
    if (cursor) query = query.startAfter(cursor);
    const snapshot = await query.get();
    const hasMore = snapshot.docs.length > limit;
    const page = snapshot.docs.slice(0, limit);
    const authUsers = page.length
      ? await auth.getUsers(page.map((document) => ({ uid: document.id })))
      : { users: [] };
    const adminUids = new Set(
      authUsers.users
        .filter((user) => user.customClaims && user.customClaims.admin === true)
        .map((user) => user.uid)
    );

    return res.json({
      users: page.map((document) => toPublicUser(document, adminUids.has(document.id))),
      nextCursor: hasMore ? page[page.length - 1].id : null
    });
  } catch (error) {
    return next(error);
  }
});

app.patch('/api/users/:uid', requireAdmin, async (req, res, next) => {
  const uid = req.params.uid;
  if (!uid || uid.length > 128) {
    return res.status(400).json({ error: 'UID tidak valid.' });
  }
  if (uid === req.user.uid) {
    return res.status(400).json({ error: 'Akun administrator yang sedang digunakan tidak dapat diubah dari halaman ini.' });
  }

  const profile = validateProfile(req.body);
  if (typeof profile === 'string') {
    return res.status(400).json({ error: profile });
  }

  try {
    const account = await auth.getUser(uid);
    if (account.customClaims && account.customClaims.admin === true) {
      return res.status(403).json({ error: 'Akun administrator lain tidak dapat diubah dari halaman ini.' });
    }

    await auth.updateUser(uid, {
      email: profile.email,
      displayName: profile.namaLengkap
    });

    try {
      await usersCollection.doc(uid).set({
        uid,
        ...profile
      }, { merge: true });
    } catch (error) {
      console.error(`Auth akun ${uid} sudah diperbarui, tetapi profil Firestore gagal disimpan:`, error);
      return res.status(500).json({
        error: 'Data akun Firebase Authentication sudah diperbarui, tetapi profil Firestore gagal disimpan. Coba simpan kembali.'
      });
    }

    return res.json({ message: 'Data akun berhasil diperbarui.' });
  } catch (error) {
    if (isMissingAuthUser(error)) {
      return res.status(404).json({ error: 'Akun Firebase Authentication tidak ditemukan.' });
    }
    return next(error);
  }
});

app.delete('/api/users/:uid', requireAdmin, async (req, res, next) => {
  const uid = req.params.uid;
  if (!uid || uid.length > 128) {
    return res.status(400).json({ error: 'UID tidak valid.' });
  }
  if (uid === req.user.uid) {
    return res.status(400).json({ error: 'Akun administrator yang sedang digunakan tidak dapat dihapus.' });
  }

  try {
    try {
      const account = await auth.getUser(uid);
      if (account.customClaims && account.customClaims.admin === true) {
        return res.status(403).json({ error: 'Akun administrator lain tidak dapat dihapus dari halaman ini.' });
      }
      await auth.deleteUser(uid);
    } catch (error) {
      if (!isMissingAuthUser(error)) throw error;
    }

    await usersCollection.doc(uid).delete();
    return res.json({ message: 'Akun berhasil dihapus.' });
  } catch (error) {
    console.error(`Gagal menghapus akun ${uid}:`, error);
    if (isMissingAuthUser(error)) {
      return res.status(404).json({ error: 'Akun Firebase Authentication tidak ditemukan.' });
    }
    return next(error);
  }
});

app.get('/api/doctors', requireAdmin, async (req, res, next) => {
  try {
    const doctors = await loadDoctorCatalog();
    return res.json({ doctors });
  } catch (error) {
    return next(error);
  }
});

app.post('/api/doctors', requireAdmin, async (req, res, next) => {
  const doctor = validateDoctor(req.body);
  if (typeof doctor === 'string') return res.status(400).json({ error: doctor });

  try {
    const reference = doctorsCollection.doc();
    await reference.set({
      ...doctor,
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
      updatedAt: admin.firestore.FieldValue.serverTimestamp()
    });
    return res.status(201).json({
      message: 'Data dokter berhasil ditambahkan.',
      doctor: { id: reference.id, ...doctor, isDefault: false }
    });
  } catch (error) {
    return next(error);
  }
});

app.patch('/api/doctors/:id', requireAdmin, async (req, res, next) => {
  const doctor = validateDoctor(req.body);
  if (typeof doctor === 'string') return res.status(400).json({ error: doctor });

  try {
    const reference = doctorsCollection.doc(req.params.id);
    const document = await reference.get();
    if (!document.exists) return res.status(404).json({ error: 'Data dokter tidak ditemukan.' });

    await reference.update({
      ...doctor,
      updatedAt: admin.firestore.FieldValue.serverTimestamp()
    });
    return res.json({ message: 'Data dokter berhasil diperbarui.' });
  } catch (error) {
    return next(error);
  }
});

app.delete('/api/doctors/:id', requireAdmin, async (req, res, next) => {
  try {
    const reference = doctorsCollection.doc(req.params.id);
    const document = await reference.get();
    if (!document.exists) return res.status(404).json({ error: 'Data dokter tidak ditemukan.' });

    const [assignedDoctor, legacyDoctor] = await Promise.all([
      bookingsCollection.where('assignedDoctorId', '==', req.params.id).limit(1).get(),
      bookingsCollection.where('doctorId', '==', req.params.id).limit(1).get()
    ]);
    if (!assignedDoctor.empty || !legacyDoctor.empty) {
      return res.status(409).json({
        error: 'Dokter masih ditugaskan pada booking. Ubah penugasan booking sebelum menghapus dokter.'
      });
    }

    await reference.delete();
    return res.json({ message: 'Data dokter berhasil dihapus.' });
  } catch (error) {
    return next(error);
  }
});

app.get('/api/hospitals', requireAdmin, async (req, res, next) => {
  try {
    const snapshot = await hospitalsCollection.orderBy('name').get();
    const hospitals = snapshot.docs.map((document) => ({
      id: document.id,
      ...(document.data() || {})
    }));
    return res.json({ hospitals });
  } catch (error) {
    return next(error);
  }
});

app.post('/api/hospitals', requireAdmin, async (req, res, next) => {
  const hospital = validateHospital(req.body);
  if (typeof hospital === 'string') return res.status(400).json({ error: hospital });

  try {
    const reference = hospitalsCollection.doc();
    await reference.set({
      ...hospital,
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
      updatedAt: admin.firestore.FieldValue.serverTimestamp()
    });
    return res.status(201).json({
      message: 'Data fasilitas kesehatan berhasil ditambahkan.',
      hospital: { id: reference.id, ...hospital }
    });
  } catch (error) {
    return next(error);
  }
});

app.patch('/api/hospitals/:id', requireAdmin, async (req, res, next) => {
  const hospital = validateHospital(req.body);
  if (typeof hospital === 'string') return res.status(400).json({ error: hospital });

  try {
    const reference = hospitalsCollection.doc(req.params.id);
    const document = await reference.get();
    if (!document.exists) return res.status(404).json({ error: 'Data fasilitas kesehatan tidak ditemukan.' });

    await reference.update({
      ...hospital,
      updatedAt: admin.firestore.FieldValue.serverTimestamp()
    });
    return res.json({ message: 'Data fasilitas kesehatan berhasil diperbarui.' });
  } catch (error) {
    return next(error);
  }
});

app.delete('/api/hospitals/:id', requireAdmin, async (req, res, next) => {
  try {
    const reference = hospitalsCollection.doc(req.params.id);
    const document = await reference.get();
    if (!document.exists) return res.status(404).json({ error: 'Data fasilitas kesehatan tidak ditemukan.' });
    await reference.delete();
    return res.json({ message: 'Data fasilitas kesehatan berhasil dihapus.' });
  } catch (error) {
    return next(error);
  }
});

app.get('/api/payments', requireAdmin, async (req, res, next) => {
  try {
    const snapshot = await bookingsCollection.get();
    const doctors = await loadDoctorCatalog();
    const doctorMap = new Map(doctors.map((doctor) => [String(doctor.id), doctor]));
    const payments = snapshot.docs
      .map((document) => toPublicBooking(document))
      .sort((a, b) => (Number(b.createdAt || 0) || 0) - (Number(a.createdAt || 0) || 0));

    const enriched = payments.map((payment) => {
      const assignedDoctor = payment.assignedDoctorId && doctorMap.get(String(payment.assignedDoctorId))
        ? doctorMap.get(String(payment.assignedDoctorId))
        : null;

      return {
        ...payment,
        assignedDoctor: assignedDoctor || {
          id: payment.assignedDoctorId || '',
          name: payment.assignedDoctorName || 'Belum ditugaskan',
          specialty: payment.assignedDoctorSpecialty || ''
        }
      };
    });

    return res.json({ payments: enriched });
  } catch (error) {
    return next(error);
  }
});

app.patch('/api/payments/:id/assign-doctor', requireAdmin, async (req, res, next) => {
  const bookingId = req.params.id;
  const { doctorId, scheduleAt } = req.body || {};
  if (!bookingId || !doctorId) {
    return res.status(400).json({ error: 'Dokter dan jadwal harus dipilih.' });
  }

  try {
    const doctors = await loadDoctorCatalog();
    const doctor = doctors.find((item) => String(item.id) === String(doctorId));
    if (!doctor) {
      return res.status(404).json({ error: 'Dokter yang dipilih tidak tersedia.' });
    }

    const updatePayload = {
      doctorId: doctor.id,
      assignedDoctorId: doctor.id,
      doctorName: doctor.name,
      assignedDoctorName: doctor.name,
      doctorSpecialty: doctor.specialty || '',
      assignedDoctorSpecialty: doctor.specialty || '',
      scheduleAt: scheduleAt || 'Belum dijadwalkan',
      updatedAt: admin.firestore.FieldValue.serverTimestamp()
    };

    await bookingsCollection.doc(bookingId).update(updatePayload);
    return res.json({ message: `Dokter ${doctor.name} berhasil ditugaskan.` });
  } catch (error) {
    if (error && error.code === 5) {
      return res.status(404).json({ error: 'Booking tidak ditemukan.' });
    }
    return next(error);
  }
});

app.patch('/api/payments/:id/confirm', requireAdmin, async (req, res, next) => {
  const bookingId = req.params.id;

  try {
    const document = await bookingsCollection.doc(bookingId).get();
    if (!document.exists) {
      return res.status(404).json({ error: 'Booking tidak ditemukan.' });
    }

    const data = document.data() || {};
    const assignedDoctorId = data.assignedDoctorId || data.doctorId;

    if (!assignedDoctorId) {
      return res.status(400).json({ error: 'Dokter harus ditugaskan dulu sebelum status dikonfirmasi.' });
    }

    await bookingsCollection.doc(bookingId).update({
      status: 'confirmed',
      paymentStatus: 'paid',
      paymentTimestamp: data.paymentTimestamp || admin.firestore.FieldValue.serverTimestamp(),
      assignedDoctorId,
      doctorId: assignedDoctorId,
      confirmedAt: admin.firestore.FieldValue.serverTimestamp(),
      updatedAt: admin.firestore.FieldValue.serverTimestamp()
    });

    return res.json({ message: 'Status pembayaran berhasil dikonfirmasi.' });
  } catch (error) {
    return next(error);
  }
});

app.use((error, req, res, next) => {
  console.error(`API ${req.method} ${req.path} gagal:`, error);
  if (res.headersSent) return next(error);

  if (error.code === 'auth/email-already-exists') {
    return res.status(409).json({ error: 'Alamat email sudah digunakan akun lain.' });
  }
  if (error.code === 'auth/invalid-email') {
    return res.status(400).json({ error: 'Alamat email tidak valid.' });
  }
  return res.status(500).json({ error: 'Terjadi kesalahan pada server. Silakan coba kembali.' });
});

app.listen(port, () => {
  console.log(`BeHealthy Admin berjalan pada port ${port}`);
});
