import { initializeApp } from 'https://www.gstatic.com/firebasejs/11.0.2/firebase-app.js';
import {
  getAuth,
  onAuthStateChanged,
  signInWithEmailAndPassword,
  signOut
} from 'https://www.gstatic.com/firebasejs/11.0.2/firebase-auth.js';

const loginView = document.querySelector('#loginView');
const dashboardView = document.querySelector('#dashboardView');
const loginForm = document.querySelector('#loginForm');
const loginError = document.querySelector('#loginError');
const loginButton = document.querySelector('#loginButton');
const captchaStatus = document.querySelector('#captchaStatus');
const tableStatus = document.querySelector('#tableStatus');
const tableBody = document.querySelector('#usersTableBody');
const editDialog = document.querySelector('#editDialog');
const editForm = document.querySelector('#editForm');
const editError = document.querySelector('#editError');
const accountsSection = document.querySelector('#accountsSection');
const paymentsSection = document.querySelector('#paymentsSection');
const doctorsSection = document.querySelector('#doctorsSection');
const hospitalsSection = document.querySelector('#hospitalsSection');
const paymentsTableBody = document.querySelector('#paymentsTableBody');
const paymentsStatus = document.querySelector('#paymentsStatus');
const doctorsTableBody = document.querySelector('#doctorsTableBody');
const doctorsStatus = document.querySelector('#doctorsStatus');
const doctorForm = document.querySelector('#doctorForm');
const hospitalsTableBody = document.querySelector('#hospitalsTableBody');
const hospitalsStatus = document.querySelector('#hospitalsStatus');
const hospitalForm = document.querySelector('#hospitalForm');
const pageSize = 25;

let auth;
let activeUser = null;
let currentUsers = [];
let cursorHistory = [null];
let pageIndex = 0;
let nextCursor = null;
let doctors = [];
let hospitals = [];
let toastTimer;
let captchaToken = '';
let captchaWidgetId = null;
let captchaReady = false;

function showError(element, message) {
  element.textContent = message;
  element.hidden = false;
}

function clearError(element) {
  element.textContent = '';
  element.hidden = true;
}

function showToast(message, isError = false) {
  const toast = document.querySelector('#toast');
  toast.textContent = message;
  toast.classList.toggle('toast-error', isError);
  toast.classList.add('toast-visible');
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => toast.classList.remove('toast-visible'), 3200);
}

function setLoggedIn(isLoggedIn) {
  loginView.hidden = isLoggedIn;
  dashboardView.hidden = !isLoggedIn;
}

function setActiveSection(sectionName) {
  const navButtons = document.querySelectorAll('.nav-item');
  const sectionMap = {
    accounts: accountsSection,
    payments: paymentsSection,
    doctors: doctorsSection,
    hospitals: hospitalsSection
  };

  navButtons.forEach((button) => {
    const isActive = button.dataset.section === sectionName;
    button.classList.toggle('nav-item-active', isActive);
    button.setAttribute('aria-current', isActive ? 'page' : 'false');
  });

  Object.entries(sectionMap).forEach(([key, section]) => {
    section.hidden = key !== sectionName;
  });
}

async function requestApi(url, options = {}) {
  if (!activeUser) {
    throw new Error('Sesi administrator berakhir. Silakan masuk kembali.');
  }

  const token = await activeUser.getIdToken();
  const response = await fetch(url, {
    ...options,
    headers: {
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      Authorization: `Bearer ${token}`,
      ...options.headers
    }
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) {
    if (response.status === 401) {
      await signOut(auth);
    }
    throw new Error(result.error || 'Permintaan gagal. Coba kembali.');
  }
  return result;
}

function formatDate(timestamp) {
  if (!timestamp) return '—';
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return '—';
  return new Intl.DateTimeFormat('id-ID', {
    day: 'numeric',
    month: 'short',
    year: 'numeric'
  }).format(date);
}

function formatCurrency(value) {
  return new Intl.NumberFormat('id-ID', {
    style: 'currency',
    currency: 'IDR',
    maximumFractionDigits: 0
  }).format(Number(value || 0));
}

function createCell(text, className = '') {
  const cell = document.createElement('td');
  cell.textContent = text || '—';
  if (className) cell.className = className;
  return cell;
}

function renderUsers(users) {
  tableBody.replaceChildren();
  for (const user of users) {
    const row = document.createElement('tr');
    const nameCell = document.createElement('td');
    const person = document.createElement('div');
    person.className = 'person-cell';
    const avatar = document.createElement('span');
    avatar.className = 'person-avatar';
    avatar.textContent = (user.namaLengkap || user.email || '?').trim().charAt(0).toUpperCase();
    const name = document.createElement('span');
    name.className = 'person-name';
    name.textContent = user.namaLengkap || 'Tanpa nama';
    person.append(avatar, name);
    nameCell.append(person);
    row.append(
      nameCell,
      createCell(user.email),
      createCell(user.noTelepon),
      createCell(formatDate(user.createdAt))
    );

    const actions = document.createElement('td');
    actions.className = 'row-actions';
    if (user.isAdmin) {
      const badge = document.createElement('span');
      badge.className = 'admin-badge';
      badge.textContent = 'Administrator';
      actions.append(badge);
    } else {
      const editButton = document.createElement('button');
      editButton.type = 'button';
      editButton.className = 'button button-row button-edit';
      editButton.textContent = 'Edit';
      editButton.addEventListener('click', () => openEditDialog(user));

      const deleteButton = document.createElement('button');
      deleteButton.type = 'button';
      deleteButton.className = 'button button-row button-delete';
      deleteButton.textContent = 'Hapus';
      deleteButton.addEventListener('click', () => deleteUser(user));
      actions.append(editButton, deleteButton);
    }
    row.append(actions);
    tableBody.append(row);
  }

  document.querySelector('#userCount').textContent = String(users.length);
  document.querySelector('#rangeLabel').textContent = users.length
    ? `Menampilkan ${users.length} akun pada halaman ini`
    : 'Belum ada akun untuk ditampilkan';
}

async function loadUsers(cursor = null) {
  tableStatus.hidden = false;
  tableStatus.textContent = 'Memuat data akun...';
  tableBody.replaceChildren();
  try {
    const params = new URLSearchParams({ limit: String(pageSize) });
    if (cursor) params.set('cursor', cursor);
    const result = await requestApi(`/api/users?${params}`);
    currentUsers = result.users;
    nextCursor = result.nextCursor;
    renderUsers(currentUsers);
    tableStatus.hidden = true;
    document.querySelector('#pageLabel').textContent = `Halaman ${pageIndex + 1}`;
    document.querySelector('#previousButton').disabled = pageIndex === 0;
    document.querySelector('#nextButton').disabled = !nextCursor;
  } catch (error) {
    tableStatus.textContent = error.message;
    document.querySelector('#userCount').textContent = '—';
    document.querySelector('#rangeLabel').textContent = 'Data akun gagal dimuat';
    document.querySelector('#previousButton').disabled = true;
    document.querySelector('#nextButton').disabled = true;
  }
}

async function loadDoctors() {
  doctorsStatus.hidden = false;
  doctorsStatus.textContent = 'Memuat data dokter...';
  try {
    const result = await requestApi('/api/doctors');
    doctors = result.doctors || [];
    renderDoctors();
    doctorsStatus.hidden = true;
  } catch (error) {
    doctorsStatus.textContent = error.message;
    doctors = [];
  }
}

function addActionButton(cell, label, className, handler) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = `button button-row ${className}`;
  button.textContent = label;
  button.addEventListener('click', handler);
  cell.append(button);
}

function renderDoctors() {
  doctorsTableBody.replaceChildren();
  for (const doctor of doctors) {
    const row = document.createElement('tr');
    row.append(
      createCell(doctor.name),
      createCell(doctor.specialty),
      createCell(doctor.phone),
      createCell(doctor.address)
    );
    const actions = document.createElement('td');
    actions.className = 'row-actions';
    if (doctor.isDefault) {
      const badge = document.createElement('span');
      badge.className = 'admin-badge';
      badge.textContent = 'Dokter bawaan';
      actions.append(badge);
    } else {
      addActionButton(actions, 'Edit', 'button-edit', () => editDoctor(doctor));
      addActionButton(actions, 'Hapus', 'button-delete', () => deleteDoctor(doctor));
    }
    row.append(actions);
    doctorsTableBody.append(row);
  }
  document.querySelector('#doctorsCount').textContent = `${doctors.length} dokter`;
}

async function loadHospitals() {
  hospitalsStatus.hidden = false;
  hospitalsStatus.textContent = 'Memuat fasilitas kesehatan...';
  try {
    const result = await requestApi('/api/hospitals');
    hospitals = result.hospitals || [];
    renderHospitals();
    hospitalsStatus.hidden = true;
  } catch (error) {
    hospitalsStatus.textContent = error.message;
    hospitals = [];
  }
}

function isGoogleMapsUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:'
      && ['google.com', 'www.google.com', 'maps.google.com', 'maps.app.goo.gl', 'goo.gl'].includes(url.hostname);
  } catch (error) {
    return false;
  }
}

function renderHospitals() {
  hospitalsTableBody.replaceChildren();
  for (const hospital of hospitals) {
    const row = document.createElement('tr');
    row.append(
      createCell(hospital.name),
      createCell(hospital.facilityType === 'puskesmas' ? 'Puskesmas' : 'Rumah sakit'),
      createCell(hospital.address),
      createCell(hospital.phone)
    );

    const mapsCell = document.createElement('td');
    if (hospital.mapsUrl && isGoogleMapsUrl(hospital.mapsUrl)) {
      const link = document.createElement('a');
      link.className = 'map-link';
      link.href = hospital.mapsUrl;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.textContent = 'Buka peta ↗';
      mapsCell.append(link);
    } else {
      mapsCell.textContent = '—';
    }
    row.append(mapsCell);

    const actions = document.createElement('td');
    actions.className = 'row-actions';
    addActionButton(actions, 'Edit', 'button-edit', () => editHospital(hospital));
    addActionButton(actions, 'Hapus', 'button-delete', () => deleteHospital(hospital));
    row.append(actions);
    hospitalsTableBody.append(row);
  }
  document.querySelector('#hospitalsCount').textContent = `${hospitals.length} fasilitas`;
}

function resetDoctorForm() {
  doctorForm.reset();
  delete doctorForm.dataset.id;
  document.querySelector('#doctorFormTitle').textContent = 'Tambah dokter';
  document.querySelector('#saveDoctorButton').textContent = 'Tambah dokter';
  document.querySelector('#cancelDoctorEditButton').hidden = true;
  clearError(document.querySelector('#doctorsFormError'));
}

function editDoctor(doctor) {
  doctorForm.dataset.id = doctor.id;
  doctorForm.elements.name.value = doctor.name || '';
  doctorForm.elements.specialty.value = doctor.specialty || '';
  doctorForm.elements.phone.value = doctor.phone || '';
  doctorForm.elements.email.value = doctor.email || '';
  doctorForm.elements.licenseNumber.value = doctor.licenseNumber || '';
  doctorForm.elements.address.value = doctor.address || '';
  doctorForm.elements.notes.value = doctor.notes || '';
  document.querySelector('#doctorFormTitle').textContent = 'Edit data dokter';
  document.querySelector('#saveDoctorButton').textContent = 'Simpan perubahan';
  document.querySelector('#cancelDoctorEditButton').hidden = false;
  clearError(document.querySelector('#doctorsFormError'));
  doctorForm.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

async function deleteDoctor(doctor) {
  if (!window.confirm(`Hapus data dokter ${doctor.name}?`)) return;
  try {
    const result = await requestApi(`/api/doctors/${encodeURIComponent(doctor.id)}`, { method: 'DELETE' });
    showToast(result.message);
    await loadDoctors();
    await loadPayments();
  } catch (error) {
    showToast(error.message, true);
  }
}

function setHospitalSource(source) {
  const isMaps = source === 'google-maps';
  hospitalForm.dataset.source = source;
  document.querySelectorAll('[data-hospital-source]').forEach((button) => {
    const selected = button.dataset.hospitalSource === source;
    button.classList.toggle('source-option-active', selected);
    button.setAttribute('aria-pressed', String(selected));
  });
  document.querySelector('#mapsHelp').hidden = !isMaps;
  document.querySelector('#mapsActions').hidden = !isMaps;
  document.querySelector('#hospitalMapsField').hidden = !isMaps;
  document.querySelector('#hospitalMapsUrl').required = isMaps;
}

function updateHospitalAddressRequirement() {
  const isPuskesmas = hospitalForm.elements.facilityType.value === 'puskesmas';
  document.querySelector('#hospitalAddress').required = !isPuskesmas;
  document.querySelector('#hospitalAddressLabel').textContent = isPuskesmas
    ? 'Alamat lengkap (opsional bila belum tersedia)'
    : 'Alamat lengkap *';
}

function resetHospitalForm() {
  hospitalForm.reset();
  delete hospitalForm.dataset.id;
  document.querySelector('#hospitalFormTitle').textContent = 'Tambah fasilitas kesehatan';
  document.querySelector('#saveHospitalButton').textContent = 'Tambah fasilitas';
  document.querySelector('#cancelHospitalEditButton').hidden = true;
  setHospitalSource('manual');
  updateHospitalAddressRequirement();
  clearError(document.querySelector('#hospitalsFormError'));
}

function editHospital(hospital) {
  hospitalForm.dataset.id = hospital.id;
  hospitalForm.elements.facilityType.value = hospital.facilityType || 'hospital';
  hospitalForm.elements.name.value = hospital.name || '';
  hospitalForm.elements.address.value = hospital.address || '';
  hospitalForm.elements.phone.value = hospital.phone || '';
  hospitalForm.elements.mapsUrl.value = hospital.mapsUrl || '';
  setHospitalSource(hospital.source || (hospital.mapsUrl ? 'google-maps' : 'manual'));
  updateHospitalAddressRequirement();
  document.querySelector('#hospitalFormTitle').textContent = 'Edit fasilitas kesehatan';
  document.querySelector('#saveHospitalButton').textContent = 'Simpan perubahan';
  document.querySelector('#cancelHospitalEditButton').hidden = false;
  clearError(document.querySelector('#hospitalsFormError'));
  hospitalForm.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

async function deleteHospital(hospital) {
  if (!window.confirm(`Hapus data fasilitas kesehatan ${hospital.name}?`)) return;
  try {
    const result = await requestApi(`/api/hospitals/${encodeURIComponent(hospital.id)}`, { method: 'DELETE' });
    showToast(result.message);
    await loadHospitals();
  } catch (error) {
    showToast(error.message, true);
  }
}

function renderPayments(payments) {
  paymentsTableBody.replaceChildren();
  let confirmedCount = 0;
  let pendingDoctorCount = 0;

  for (const payment of payments) {
    if (payment.status === 'confirmed') confirmedCount += 1;
    if (!payment.assignedDoctorId && payment.paymentStatus === 'paid') pendingDoctorCount += 1;

    const row = document.createElement('tr');
    const patientCell = document.createElement('td');
    patientCell.innerHTML = `<div class="person-cell"><span class="person-avatar">${(payment.namaLengkap || 'P').charAt(0).toUpperCase()}</span><span class="person-name">${payment.namaLengkap || 'Pasien'}</span></div>`;

    const examCell = document.createElement('td');
    examCell.innerHTML = `<div class="payment-cell"><strong>${payment.jenisPemeriksaan || 'Cek Kesehatan'}</strong><small>${payment.lokasi || 'Lokasi belum ditentukan'}</small></div>`;

    const scheduleCell = document.createElement('td');
    scheduleCell.innerHTML = `<div class="payment-cell"><strong>${payment.scheduleAt || payment.tanggal || 'Belum ditentukan'}</strong><small>${payment.paymentStatus || 'pending'}</small></div>`;

    const statusCell = document.createElement('td');
    const pill = document.createElement('span');
    pill.className = payment.status === 'confirmed' ? 'status-pill status-pill-confirmed' : 'status-pill status-pill-pending';
    pill.textContent = payment.status === 'confirmed' ? 'Dikonfirmasi' : payment.paymentStatus === 'paid' ? 'Menunggu konfirmasi' : payment.paymentStatus || 'Menunggu bayar';
    statusCell.append(pill);

    const doctorCell = document.createElement('td');
    const select = document.createElement('select');
    select.className = 'payment-doctor-select';
    const placeholder = document.createElement('option');
    placeholder.value = '';
    placeholder.textContent = 'Pilih dokter';
    select.append(placeholder);
    doctors.forEach((doctor) => {
      const option = document.createElement('option');
      option.value = doctor.id;
      option.textContent = doctor.name;
      option.selected = String(doctor.id) === String(payment.assignedDoctorId);
      select.append(option);
    });
    doctorCell.append(select);

    const actionCell = document.createElement('td');
    actionCell.className = 'payment-actions';

    const assignButton = document.createElement('button');
    assignButton.type = 'button';
    assignButton.className = 'button button-row button-edit';
    assignButton.textContent = 'Tetapkan';
    assignButton.disabled = !select.value && !payment.assignedDoctorId;
    select.addEventListener('change', () => {
      assignButton.disabled = !select.value;
    });
    assignButton.addEventListener('click', async () => {
      if (!select.value) {
        showToast('Pilih dokter terlebih dahulu.', true);
        return;
      }
      assignButton.disabled = true;
      assignButton.textContent = 'Menyimpan...';
      try {
        const result = await requestApi(`/api/payments/${encodeURIComponent(payment.id)}/assign-doctor`, {
          method: 'PATCH',
          body: JSON.stringify({ doctorId: select.value, scheduleAt: payment.tanggal || 'Belum dijadwalkan' })
        });
        showToast(result.message);
        await loadPayments();
      } catch (error) {
        showToast(error.message, true);
        assignButton.disabled = !select.value;
        assignButton.textContent = 'Tetapkan';
      }
    });

    const confirmButton = document.createElement('button');
    confirmButton.type = 'button';
    confirmButton.className = 'button button-row button-primary';
    confirmButton.textContent = payment.status === 'confirmed' ? 'Dikonfirmasi' : 'Konfirmasi';
    confirmButton.disabled = payment.status === 'confirmed' || !payment.assignedDoctorId;
    confirmButton.addEventListener('click', async () => {
      if (!payment.assignedDoctorId) {
        showToast('Dokter harus ditugaskan dulu sebelum konfirmasi.', true);
        return;
      }
      try {
        const result = await requestApi(`/api/payments/${encodeURIComponent(payment.id)}/confirm`, {
          method: 'PATCH'
        });
        showToast(result.message);
        await loadPayments();
      } catch (error) {
        showToast(error.message, true);
      }
    });

    actionCell.append(assignButton, confirmButton);
    row.append(patientCell, examCell, scheduleCell, statusCell, doctorCell, actionCell);
    paymentsTableBody.append(row);
  }

  document.querySelector('#paymentTotal').textContent = String(payments.length);
  document.querySelector('#confirmedTotal').textContent = String(confirmedCount);
  document.querySelector('#pendingDoctorTotal').textContent = String(pendingDoctorCount);
}

async function loadPayments() {
  paymentsStatus.hidden = false;
  paymentsStatus.textContent = 'Memuat data pembayaran...';
  paymentsTableBody.replaceChildren();
  try {
    const result = await requestApi('/api/payments');
    renderPayments(result.payments || []);
    paymentsStatus.hidden = true;
  } catch (error) {
    paymentsStatus.textContent = error.message;
    document.querySelector('#paymentTotal').textContent = '0';
    document.querySelector('#confirmedTotal').textContent = '0';
    document.querySelector('#pendingDoctorTotal').textContent = '0';
  }
}

function openEditDialog(user) {
  editForm.dataset.uid = user.uid;
  document.querySelector('#editUid').textContent = `UID: ${user.uid}`;
  editForm.elements.namaLengkap.value = user.namaLengkap;
  editForm.elements.email.value = user.email;
  editForm.elements.noTelepon.value = user.noTelepon;
  editForm.elements.tanggalLahir.value = user.tanggalLahir;
  editForm.elements.jenisKelamin.value = user.jenisKelamin;
  clearError(editError);
  editDialog.showModal();
}

async function deleteUser(user) {
  const label = user.namaLengkap || user.email || user.uid;
  if (!window.confirm(`Hapus akun ${label}? Akun Firebase Authentication dan profil Firestore akan dihapus. Tindakan ini tidak dapat dibatalkan.`)) {
    return;
  }

  try {
    const result = await requestApi(`/api/users/${encodeURIComponent(user.uid)}`, {
      method: 'DELETE'
    });
    showToast(result.message);
    await loadUsers(cursorHistory[pageIndex]);
  } catch (error) {
    showToast(error.message, true);
  }
}

loginForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  clearError(loginError);
  if (!captchaToken) {
    showError(loginError, 'Selesaikan pemeriksaan CAPTCHA sebelum masuk.');
    return;
  }
  const token = captchaToken;
  captchaToken = '';
  captchaReady = false;
  loginButton.disabled = true;
  loginButton.textContent = 'Memverifikasi keamanan...';
  try {
    const verification = await fetch('/api/captcha/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token })
    });
    const verificationResult = await verification.json().catch(() => ({}));
    if (!verification.ok || !verificationResult.verified) {
      throw new Error(verificationResult.error || 'Pemeriksaan CAPTCHA gagal. Coba lagi.');
    }

    captchaToken = '';
    captchaReady = false;
    loginButton.disabled = true;
    loginButton.textContent = 'Memeriksa akses...';
    captchaStatus.textContent = 'Pemeriksaan keamanan berhasil.';
    await signInWithEmailAndPassword(
      auth,
      loginForm.elements.email.value.trim(),
      loginForm.elements.password.value
    );
  } catch (error) {
    if (captchaWidgetId !== null) window.turnstile.reset(captchaWidgetId);
    const message = error.code === 'auth/invalid-credential'
      || error.code === 'auth/wrong-password'
      || error.code === 'auth/user-not-found'
      ? 'Email atau kata sandi tidak sesuai.'
      : error.message;
    showError(loginError, message);
    loginButton.disabled = !captchaReady;
    loginButton.textContent = captchaReady ? 'Masuk ke dashboard' : 'Memuat CAPTCHA...';
  }
});

document.querySelectorAll('.nav-item').forEach((button) => {
  button.addEventListener('click', () => setActiveSection(button.dataset.section));
});

document.querySelector('#logoutButton').addEventListener('click', () => signOut(auth));
document.querySelector('#mobileLogoutButton').addEventListener('click', () => signOut(auth));
document.querySelector('#mobilePaymentsLogoutButton').addEventListener('click', () => signOut(auth));
document.querySelector('#mobileDoctorsLogoutButton').addEventListener('click', () => signOut(auth));
document.querySelector('#mobileHospitalsLogoutButton').addEventListener('click', () => signOut(auth));
document.querySelector('#refreshButton').addEventListener('click', () => loadUsers(cursorHistory[pageIndex]));
document.querySelector('#refreshPaymentsButton').addEventListener('click', () => loadPayments());
document.querySelector('#refreshDoctorsButton').addEventListener('click', () => loadDoctors());
document.querySelector('#refreshHospitalsButton').addEventListener('click', () => loadHospitals());
document.querySelector('#nextButton').addEventListener('click', () => {
  if (!nextCursor) return;
  cursorHistory = cursorHistory.slice(0, pageIndex + 1);
  cursorHistory.push(nextCursor);
  pageIndex += 1;
  loadUsers(cursorHistory[pageIndex]);
});
document.querySelector('#previousButton').addEventListener('click', () => {
  if (pageIndex === 0) return;
  pageIndex -= 1;
  loadUsers(cursorHistory[pageIndex]);
});

document.querySelector('#closeDialogButton').addEventListener('click', () => editDialog.close());
document.querySelector('#cancelEditButton').addEventListener('click', () => editDialog.close());
editForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  clearError(editError);
  const saveButton = document.querySelector('#saveEditButton');
  saveButton.disabled = true;
  saveButton.textContent = 'Menyimpan...';

  const body = Object.fromEntries(new FormData(editForm).entries());
  try {
    const result = await requestApi(`/api/users/${encodeURIComponent(editForm.dataset.uid)}`, {
      method: 'PATCH',
      body: JSON.stringify(body)
    });
    editDialog.close();
    showToast(result.message);
    await loadUsers(cursorHistory[pageIndex]);
  } catch (error) {
    showError(editError, error.message);
  } finally {
    saveButton.disabled = false;
    saveButton.textContent = 'Simpan perubahan';
  }
});

document.querySelector('#cancelDoctorEditButton').addEventListener('click', resetDoctorForm);
doctorForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const errorElement = document.querySelector('#doctorsFormError');
  const saveButton = document.querySelector('#saveDoctorButton');
  clearError(errorElement);
  saveButton.disabled = true;
  saveButton.textContent = 'Menyimpan...';

  const body = Object.fromEntries(new FormData(doctorForm).entries());
  const isEditing = Boolean(doctorForm.dataset.id);
  const url = isEditing
    ? `/api/doctors/${encodeURIComponent(doctorForm.dataset.id)}`
    : '/api/doctors';
  try {
    const result = await requestApi(url, {
      method: isEditing ? 'PATCH' : 'POST',
      body: JSON.stringify(body)
    });
    resetDoctorForm();
    showToast(result.message);
    await loadDoctors();
    await loadPayments();
  } catch (error) {
    showError(errorElement, error.message);
  } finally {
    saveButton.disabled = false;
    saveButton.textContent = doctorForm.dataset.id ? 'Simpan perubahan' : 'Tambah dokter';
  }
});

document.querySelector('#cancelHospitalEditButton').addEventListener('click', resetHospitalForm);
hospitalForm.elements.facilityType.addEventListener('change', updateHospitalAddressRequirement);
document.querySelectorAll('[data-hospital-source]').forEach((button) => {
  button.addEventListener('click', () => setHospitalSource(button.dataset.hospitalSource));
});
document.querySelector('#openGoogleMapsButton').addEventListener('click', () => {
  const query = [
    hospitalForm.elements.name.value.trim(),
    hospitalForm.elements.address.value.trim()
  ].filter(Boolean).join(' ');
  const url = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query || 'fasilitas kesehatan')}`;
  window.open(url, '_blank', 'noopener,noreferrer');
});
hospitalForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const errorElement = document.querySelector('#hospitalsFormError');
  const saveButton = document.querySelector('#saveHospitalButton');
  clearError(errorElement);
  saveButton.disabled = true;
  saveButton.textContent = 'Menyimpan...';

  const body = {
    ...Object.fromEntries(new FormData(hospitalForm).entries()),
    source: hospitalForm.dataset.source || 'manual'
  };
  const isEditing = Boolean(hospitalForm.dataset.id);
  const url = isEditing
    ? `/api/hospitals/${encodeURIComponent(hospitalForm.dataset.id)}`
    : '/api/hospitals';
  try {
    const result = await requestApi(url, {
      method: isEditing ? 'PATCH' : 'POST',
      body: JSON.stringify(body)
    });
    resetHospitalForm();
    showToast(result.message);
    await loadHospitals();
  } catch (error) {
    showError(errorElement, error.message);
  } finally {
    saveButton.disabled = false;
    saveButton.textContent = hospitalForm.dataset.id ? 'Simpan perubahan' : 'Tambah fasilitas';
  }
});

async function start() {
  try {
    const response = await fetch('/api/config');
    const config = await response.json();
    if (!response.ok) throw new Error(config.error || 'Konfigurasi Firebase tidak tersedia.');
    auth = getAuth(initializeApp(config));
    onAuthStateChanged(auth, async (user) => {
      activeUser = user;
      if (!user) {
        setLoggedIn(false);
        setActiveSection('accounts');
        loginButton.disabled = true;
        loginButton.textContent = 'Memuat CAPTCHA...';
        try {
          await loadLoginCaptcha();
        } catch (error) {
          showError(loginError, error.message);
        }
        return;
      }

      setLoggedIn(true);
      setActiveSection('accounts');
      setHospitalSource('manual');
      document.querySelector('#adminEmail').textContent = user.email || '';
      loginButton.disabled = false;
      loginButton.textContent = 'Masuk ke dashboard';

      await loadDoctors();
      await Promise.all([loadUsers(), loadPayments(), loadHospitals()]);
    });
  } catch (error) {
    showError(loginError, error.message);
  }
}

async function loadLoginCaptcha() {
  if (captchaWidgetId !== null) {
    captchaToken = '';
    captchaReady = false;
    window.turnstile.reset(captchaWidgetId);
    loginButton.disabled = true;
    loginButton.textContent = 'Memuat CAPTCHA...';
    return;
  }

  const response = await fetch('/api/captcha/config');
  const config = await response.json().catch(() => ({}));
  if (!response.ok || !config.enabled || !config.siteKey) {
    loginButton.disabled = true;
    loginButton.textContent = 'CAPTCHA belum dikonfigurasi';
    captchaStatus.textContent = config.error || 'Pemeriksaan CAPTCHA belum tersedia.';
    throw new Error(config.error || 'CAPTCHA belum dikonfigurasi.');
  }

  await new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
    script.async = true;
    script.defer = true;
    script.onload = resolve;
    script.onerror = () => reject(new Error('Widget CAPTCHA gagal dimuat. Periksa koneksi internet.'));
    document.head.append(script);
  });

  captchaWidgetId = window.turnstile.render('#loginCaptcha', {
    sitekey: config.siteKey,
    action: 'login',
    callback(token) {
      captchaToken = token;
      captchaReady = true;
      captchaStatus.textContent = 'Pemeriksaan CAPTCHA berhasil. Token berlaku singkat.';
      loginButton.disabled = false;
      loginButton.textContent = 'Masuk ke dashboard';
      clearError(loginError);
    },
    'expired-callback'() {
      captchaToken = '';
      captchaReady = false;
      captchaStatus.textContent = 'CAPTCHA kedaluwarsa. Verifikasi kembali.';
      loginButton.disabled = true;
    },
    'error-callback'() {
      captchaToken = '';
      captchaReady = false;
      captchaStatus.textContent = 'CAPTCHA gagal dimuat. Muat ulang halaman dan coba lagi.';
      loginButton.disabled = true;
    }
  });
}

start();
