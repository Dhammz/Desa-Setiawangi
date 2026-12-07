(() => {
  'use strict';

  const $ = (selector, parent = document) => parent.querySelector(selector);
  const $$ = (selector, parent = document) => Array.from(parent.querySelectorAll(selector));
  const escapeHtml = (value) => String(value == null ? '' : value).replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
  const state = { csrf: '', clientUploads: false, user: null, posts: [], events: [], services: [], potentials: [], pages: [], gallery: [], settings: {}, users: [], audit: [], activeView: 'overview', statusFilter: 'all' };
  const roleLabels = { super_admin: 'Super admin', content_admin: 'Admin konten', editor: 'Editor / pemeriksa', service_officer: 'Petugas layanan' };

  class ApiError extends Error {
    constructor(message, status) { super(message); this.status = status; }
  }

  async function api(url, options = {}) {
    const method = options.method || 'GET';
    const headers = new Headers(options.headers || {});
    headers.set('Accept', 'application/json');
    const mutating = !['GET', 'HEAD'].includes(method.toUpperCase());
    let body = options.body;
    if (body != null && !options.raw) {
      headers.set('Content-Type', 'application/json');
      body = JSON.stringify(body);
    }
    if (mutating && state.csrf && !options.noCsrf) headers.set('X-CSRF-Token', state.csrf);
    let response;
    try {
      response = await fetch(url, { method, headers, body, credentials: 'same-origin', cache: 'no-store' });
    } catch {
      throw new ApiError('Server tidak dapat dijangkau. Jalankan website dengan `npm start`.', 0);
    }
    let result;
    const type = response.headers.get('content-type') || '';
    if (type.includes('application/json')) result = await response.json();
    else result = { error: await response.text() };
    if (!response.ok) {
      if (response.status === 401 && !url.endsWith('/login') && !url.endsWith('/setup') && !url.endsWith('/session')) {
        state.user = null; state.csrf = '';
        setAuthMode(false);
        showAuthError('Sesi berakhir. Silakan masuk kembali.');
      }
      throw new ApiError(result.error || 'Permintaan gagal.', response.status);
    }
    return result;
  }

  function showToast(message) {
    const toast = $('#toast');
    toast.textContent = message;
    toast.classList.add('is-visible');
    clearTimeout(showToast.timer);
    showToast.timer = setTimeout(() => toast.classList.remove('is-visible'), 3000);
  }

  function showAuthError(message) {
    const element = $('#auth-message');
    element.textContent = message;
    element.hidden = false;
  }

  function setAuthMode(setupRequired) {
    $('#admin-app').hidden = true;
    $('#auth-gate').hidden = false;
    $('#login-form').hidden = setupRequired;
    $('#setup-form').hidden = !setupRequired;
    $('#auth-title').textContent = setupRequired ? 'Siapkan akses admin.' : 'Selamat datang.';
    $('#auth-description').textContent = setupRequired ? 'Buat akun administrator pertama untuk mulai mengelola website.' : 'Masuk untuk mengelola informasi website desa.';
    $('#auth-message').hidden = true;
  }

  async function checkSession() {
    try {
      const response = await api('/api/admin/session');
      state.clientUploads = Boolean(response.clientUploads);
      if (response.authenticated) {
        state.csrf = response.csrf;
        state.user = response.user;
        await enterDashboard();
      } else {
        setAuthMode(response.setupRequired);
        if (response.setupBlocked) showAuthError(response.setupMessage);
      }
    } catch (error) {
      setAuthMode(false);
      showAuthError(error.message);
    }
  }

  async function login(event) {
    event.preventDefault();
    $('#auth-message').hidden = true;
    try {
      const data = await api('/api/admin/login', { method: 'POST', noCsrf: true, body: { username: $('#login-username').value, password: $('#login-password').value } });
      $('#login-password').value = '';
      state.user = data.user;
      state.csrf = data.csrf;
      state.clientUploads = Boolean(data.clientUploads);
      await enterDashboard();
    } catch (error) { showAuthError(error.message); }
  }

  async function setupAdmin(event) {
    event.preventDefault();
    $('#auth-message').hidden = true;
    try {
      const data = await api('/api/admin/setup', { method: 'POST', noCsrf: true, body: { name: $('#setup-name').value, username: $('#setup-username').value, password: $('#setup-password').value } });
      $('#setup-password').value = '';
      state.user = data.user;
      state.csrf = data.csrf;
      state.clientUploads = Boolean(data.clientUploads);
      await enterDashboard();
    } catch (error) { showAuthError(error.message); }
  }

  async function logout() {
    try { await api('/api/admin/logout', { method: 'POST', body: {} }); }
    catch { /* Expired sessions are cleared by returning to the login gate. */ }
    state.user = null;
    state.csrf = '';
    state.posts = [];
    state.events = [];
    $('#account-menu').hidden = true;
    setAuthMode(false);
    showToast('Anda sudah keluar.');
  }

  function visibleViews() {
    const role = state.user?.role;
    return ({
      super_admin: ['overview','content','pages','agenda','services','potentials','gallery','appearance','users'],
      content_admin: ['overview','content','pages','agenda','potentials','gallery'],
      editor: ['overview','content','pages','gallery'],
      service_officer: ['overview','services']
    })[role] || ['overview'];
  }

  function configureAccess() {
    const allowed = visibleViews();
    $$('.side-link').forEach((link) => { link.hidden = !allowed.includes(link.dataset.view); });
    $$('[data-action="add-post"]').forEach((button) => { button.hidden = !['super_admin','content_admin','editor'].includes(state.user.role); });
    $('#account-name').textContent = state.user.name;
    $('#account-role').textContent = roleLabels[state.user.role] || state.user.role;
    $('#admin-account').textContent = state.user.name.split(/\s+/).map((part) => part[0]).join('').slice(0, 2).toUpperCase();
    $('#admin-account').setAttribute('aria-label', `Akun ${state.user.name}`);
  }

  async function enterDashboard() {
    $('#auth-gate').hidden = true;
    $('#admin-app').hidden = false;
    configureAccess();
    await loadDashboardData();
    switchView('overview');
  }

  async function loadDashboardData() {
    const role = state.user.role;
    const requests = [];
    if (['super_admin','content_admin','editor'].includes(role)) requests.push(api('/api/admin/posts').then((data) => { state.posts = data.items; }));
    if (['super_admin','content_admin','editor'].includes(role)) requests.push(api('/api/admin/pages').then((data) => { state.pages = data.items; }));
    if (['super_admin','content_admin','editor'].includes(role)) requests.push(api('/api/admin/gallery').then((data) => { state.gallery = data.items; }));
    if (['super_admin','content_admin','editor'].includes(role)) requests.push(api('/api/admin/events').then((data) => { state.events = data.items; }));
    if (['super_admin','service_officer'].includes(role)) requests.push(api('/api/admin/services').then((data) => { state.services = data.items; }));
    if (['super_admin','content_admin'].includes(role)) requests.push(api('/api/admin/potentials').then((data) => { state.potentials = data.items; }));
    if (role === 'super_admin') {
      requests.push(api('/api/admin/settings').then((data) => { state.settings = data.settings; }));
      requests.push(api('/api/admin/users').then((data) => { state.users = data.items; }));
      requests.push(api('/api/admin/audit').then((data) => { state.audit = data.items; }).catch(() => { state.audit = []; }));
    }
    const results = await Promise.allSettled(requests);
    const failure = results.find((result) => result.status === 'rejected');
    if (failure) showToast(failure.reason.message);
    if (!state.user) return;
    renderAll();
  }

  function dateText(value, options = { day: 'numeric', month: 'short', year: 'numeric' }) {
    if (!value) return 'Belum diatur';
    const date = new Date(`${value}T12:00:00`);
    return Number.isNaN(date.getTime()) ? value : new Intl.DateTimeFormat('id-ID', options).format(date);
  }

  function statusName(status) { return ({ published: 'Terbit', draft: 'Draft', archived: 'Arsip' })[status] || 'Draft'; }
  function statusBadge(status) { return `<span class="status-badge status-${escapeHtml(status)}">${statusName(status)}</span>`; }

  function renderOverview() {
    const published = state.posts.filter((post) => post.status === 'published').length;
    const drafts = state.posts.filter((post) => post.status === 'draft').length;
    const today = new Date(); today.setHours(0, 0, 0, 0);
    const upcoming = state.events.filter((event) => new Date(`${event.date}T23:59:59`) >= today && event.status === 'published').length;
    $('#stat-published').textContent = String(published);
    $('#stat-drafts').textContent = String(drafts);
    $('#stat-events').textContent = String(upcoming);
    $('#stat-media').textContent = String(state.posts.filter((post) => post.image).length + 3);
    $('#nav-post-count').textContent = String(state.posts.length);
    $('#today-label').textContent = new Intl.DateTimeFormat('id-ID', { weekday: 'long', day: 'numeric', month: 'long' }).format(new Date());
    const activity = state.audit.length ? state.audit.slice(0, 4).map((row) => `<article class="recent-item"><span class="recent-thumb recent-icon-thumb">${row.action.startsWith('post') ? '▤' : row.action.startsWith('auth') ? '◉' : '✳'}</span><div class="recent-copy"><strong>${escapeHtml(auditAction(row.action))}</strong><small>${escapeHtml(row.username || 'Pengelola')} · ${escapeHtml(dateText(row.createdAt.slice(0, 10)))}</small></div><span class="status-badge status-published">Aktivitas</span></article>`).join('') : state.posts.slice().sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 4).map((post) => `<article class="recent-item"><div class="recent-thumb"><img src="${escapeHtml(post.image || '/assets/berita-warga.jpg')}" alt="" loading="lazy"></div><div class="recent-copy"><strong>${escapeHtml(post.title)}</strong><small>${escapeHtml(dateText(post.date))} · ${escapeHtml(post.category)}</small></div>${statusBadge(post.status)}</article>`).join('');
    $('#recent-list').innerHTML = activity || '<p class="table-empty">Belum ada aktivitas.</p>';
  }

  function auditAction(action) {
    return ({ 'post.created':'Berita dibuat','post.updated':'Berita diperbarui','post.deleted':'Berita dihapus','event.created':'Agenda ditambahkan','event.updated':'Agenda diperbarui','event.deleted':'Agenda dihapus','service.created':'Layanan ditambahkan','service.updated':'Layanan diperbarui','service.deleted':'Layanan dihapus','page.created':'Halaman ditambahkan','page.updated':'Halaman diperbarui','page.deleted':'Halaman dihapus','gallery.created':'Galeri ditambahkan','gallery.updated':'Galeri diperbarui','gallery.deleted':'Galeri dihapus','potential.created':'Potensi ditambahkan','potential.updated':'Potensi diperbarui','potential.deleted':'Potensi dihapus','settings.updated':'Tampilan website diperbarui','media.uploaded':'Media diunggah','auth.login':'Masuk ke dashboard','auth.login_failed':'Login gagal','auth.logout':'Keluar dari dashboard','user.bootstrap':'Admin pertama dibuat','user.created':'Akun pengguna dibuat','user.updated':'Peran atau akun diperbarui','user.deleted':'Akun pengguna dihapus','user.password_reset':'Kata sandi admin direset' })[action] || action.replaceAll('.', ' ');
  }

  function renderContent() {
    const query = ($('#admin-search').value || '').trim().toLocaleLowerCase('id-ID');
    const counts = { all: state.posts.length, published: 0, draft: 0, archived: 0 };
    state.posts.forEach((post) => { if (counts[post.status] != null) counts[post.status] += 1; });
    $('#tab-all-count').textContent = String(counts.all);
    $('#tab-published-count').textContent = String(counts.published);
    $('#tab-draft-count').textContent = String(counts.draft);
    $('#tab-archived-count').textContent = String(counts.archived);
    const filtered = state.posts.filter((post) => (state.statusFilter === 'all' || post.status === state.statusFilter) && `${post.title} ${post.excerpt} ${post.category}`.toLocaleLowerCase('id-ID').includes(query)).sort((a, b) => b.date.localeCompare(a.date));
    const canEdit = ['super_admin','content_admin','editor'].includes(state.user.role);
    const canDelete = ['super_admin','content_admin'].includes(state.user.role);
    const canPublish = ['super_admin','editor'].includes(state.user.role);
    $('#content-table-body').innerHTML = filtered.map((post) => {
      const statusAction = post.status === 'published' ? '' : (canPublish ? `<button class="row-action" type="button" data-post-status="published" data-id="${escapeHtml(post.id)}">Terbitkan</button>` : '');
      const draftAction = post.status === 'draft' || !canEdit ? '' : `<button class="row-action" type="button" data-post-status="draft" data-id="${escapeHtml(post.id)}">Jadikan draft</button>`;
      const archiveAction = post.status === 'archived' || !canDelete ? '' : `<button class="row-action" type="button" data-post-status="archived" data-id="${escapeHtml(post.id)}">Arsipkan</button>`;
      const editAction = canEdit ? `<button class="row-action" type="button" data-edit-post="${escapeHtml(post.id)}">Ubah</button>` : '';
      const deleteAction = canDelete ? `<button class="row-action" type="button" data-delete-post="${escapeHtml(post.id)}">Hapus</button>` : '';
      return `<tr><td><div class="table-title"><span class="table-thumb"><img src="${escapeHtml(post.image || '/assets/berita-warga.jpg')}" alt="" loading="lazy"></span><span><strong>${escapeHtml(post.title)}</strong><small>${escapeHtml((post.excerpt || '').slice(0, 68))}${(post.excerpt || '').length > 68 ? '…' : ''}</small></span></div></td><td>${escapeHtml(post.category)}</td><td>${escapeHtml(dateText(post.date))}</td><td>${statusBadge(post.status)}</td><td><div class="row-actions">${editAction}${statusAction}${draftAction}${archiveAction}${deleteAction}</div></td></tr>`;
    }).join('');
    $('#table-empty').hidden = filtered.length > 0;
    $$('[data-edit-post]').forEach((button) => button.addEventListener('click', () => openPostEditor(button.dataset.editPost)));
    $$('[data-post-status]').forEach((button) => button.addEventListener('click', () => setPostStatus(button.dataset.id, button.dataset.postStatus)));
    $$('[data-delete-post]').forEach((button) => button.addEventListener('click', () => deletePost(button.dataset.deletePost)));
  }

  async function setPostStatus(id, status) {
    const post = state.posts.find((item) => item.id === id);
    if (!post) return;
    try { await api(`/api/admin/posts/${encodeURIComponent(id)}`, { method: 'PUT', body: { ...post, status } }); await refresh('posts'); showToast(`Status konten: ${statusName(status).toLowerCase()}.`); }
    catch (error) { showToast(error.message); }
  }

  async function deletePost(id) {
    const post = state.posts.find((item) => item.id === id);
    if (!post || !window.confirm(`Hapus berita “${post.title}”? Tindakan ini tidak dapat dibatalkan.`)) return;
    try { await api(`/api/admin/posts/${encodeURIComponent(id)}`, { method: 'DELETE' }); await refresh('posts'); showToast('Berita dihapus.'); }
    catch (error) { showToast(error.message); }
  }

  function renderEvents() {
    const events = state.events.slice().sort((a, b) => a.date.localeCompare(b.date));
    const canEdit = ['super_admin','content_admin'].includes(state.user.role);
    $('#event-admin-list').innerHTML = events.map((event) => {
      const date = new Date(`${event.date}T12:00:00`);
      const day = Number.isNaN(date.getTime()) ? '—' : String(date.getDate()).padStart(2, '0');
      const month = Number.isNaN(date.getTime()) ? '—' : new Intl.DateTimeFormat('id-ID', { month: 'short' }).format(date).toLocaleUpperCase('id-ID');
      return `<article class="event-admin-row"><div class="event-admin-date"><strong>${day}</strong><small>${escapeHtml(month)}</small></div><div><strong>${escapeHtml(event.name)}</strong><p>${escapeHtml(event.type || 'Agenda desa')} · ${escapeHtml(dateText(event.date))}${event.location ? ` · ${escapeHtml(event.location)}` : ''} · ${statusName(event.status)}</p></div><div class="row-actions">${canEdit ? `<button class="row-action" type="button" data-edit-event="${escapeHtml(event.id)}">Ubah</button><button class="row-action" type="button" data-delete-event="${escapeHtml(event.id)}">Hapus</button>` : ''}</div></article>`;
    }).join('');
    $('#empty-events').hidden = events.length > 0;
    $$('[data-edit-event]').forEach((button) => button.addEventListener('click', () => openEventEditor(button.dataset.editEvent)));
    $$('[data-delete-event]').forEach((button) => button.addEventListener('click', () => deleteEvent(button.dataset.deleteEvent)));
  }

  async function deleteEvent(id) {
    const event = state.events.find((item) => item.id === id);
    if (!event || !window.confirm(`Hapus agenda “${event.name}”?`)) return;
    try { await api(`/api/admin/events/${encodeURIComponent(id)}`, { method: 'DELETE' }); await refresh('events'); showToast('Agenda dihapus.'); }
    catch (error) { showToast(error.message); }
  }

  function renderServices() {
    $('#service-admin-list').innerHTML = state.services.map((item) => `<article class="event-admin-row"><span class="event-admin-date">⌑</span><div><strong>${escapeHtml(item.name)}</strong><p>${escapeHtml(item.description || 'Deskripsi belum ditambahkan')} · ${statusName(item.status)}</p></div><div class="row-actions"><button class="row-action" type="button" data-edit-service="${escapeHtml(item.id)}">Ubah</button><button class="row-action" type="button" data-delete-service="${escapeHtml(item.id)}">Hapus</button></div></article>`).join('');
    $('#empty-services').hidden = state.services.length > 0;
    $$('[data-edit-service]').forEach((button) => button.addEventListener('click', () => openServiceEditor(button.dataset.editService)));
    $$('[data-delete-service]').forEach((button) => button.addEventListener('click', () => deleteService(button.dataset.deleteService)));
  }

  function renderPages() {
    const canDelete = ['super_admin','content_admin'].includes(state.user.role);
    $('#page-admin-list').innerHTML = state.pages.map((item) => `<article class="event-admin-row"><span class="event-admin-date">▧</span><div><strong>${escapeHtml(item.title)}</strong><p>${escapeHtml(item.category || 'Profil')} · ${statusName(item.status)}</p></div><div class="row-actions"><button class="row-action" type="button" data-edit-page="${escapeHtml(item.id)}">Ubah</button>${canDelete ? `<button class="row-action" type="button" data-delete-page="${escapeHtml(item.id)}">Hapus</button>` : ''}</div></article>`).join('');
    $('#empty-pages').hidden = state.pages.length > 0;
    $$('[data-edit-page]').forEach((button) => button.addEventListener('click', () => openPageEditor(button.dataset.editPage)));
    $$('[data-delete-page]').forEach((button) => button.addEventListener('click', () => deletePage(button.dataset.deletePage)));
  }

  const pageDialog = $('#page-dialog');
  function openPageEditor(id = '') {
    $('#page-form').reset();
    const item = state.pages.find((page) => page.id === id);
    $('#page-id').value = item?.id || '';
    $('#page-title').value = item?.title || '';
    $('#page-category').value = item?.category || 'Profil';
    $('#page-content').value = item?.content || '';
    $('#page-status').value = item?.status || 'draft';
    $('#page-status option[value="published"]').hidden = !['super_admin','editor'].includes(state.user.role);
    if (state.user.role === 'content_admin' && item?.status === 'published') $('#page-status').value = 'draft';
    $('#page-dialog-title').textContent = item ? 'Ubah halaman' : 'Tambah halaman';
    pageDialog.showModal();
  }
  async function savePage(event) {
    event.preventDefault();
    const id = $('#page-id').value;
    const body = { title: $('#page-title').value.trim(), category: $('#page-category').value, content: $('#page-content').value.trim(), status: $('#page-status').value };
    try {
      if (id) await api(`/api/admin/pages/${encodeURIComponent(id)}`, { method: 'PUT', body });
      else await api('/api/admin/pages', { method: 'POST', body });
      pageDialog.close(); await refresh('pages'); if (state.user.role === 'super_admin') await refresh('audit'); showToast('Halaman tersimpan.');
    } catch (error) { showToast(error.message); }
  }
  async function deletePage(id) {
    const item = state.pages.find((page) => page.id === id);
    if (!item || !window.confirm(`Hapus halaman “${item.title}”?`)) return;
    try { await api(`/api/admin/pages/${encodeURIComponent(id)}`, { method: 'DELETE' }); await refresh('pages'); showToast('Halaman dihapus.'); }
    catch (error) { showToast(error.message); }
  }

  const galleryDialog = $('#gallery-dialog');
  function openGalleryEditor(id = '') {
    $('#gallery-form').reset();
    const item = state.gallery.find((entry) => entry.id === id);
    $('#gallery-id').value = item?.id || '';
    $('#gallery-title').value = item?.title || '';
    $('#gallery-alt').value = item?.altText || '';
    $('#gallery-url').value = item?.mediaUrl || '';
    $('#gallery-category').value = item?.category || 'Kegiatan Desa';
    $('#gallery-description').value = item?.description || '';
    $('#gallery-date').value = item?.date || '';
    $('#gallery-sort-order').value = item?.sortOrder ?? (state.gallery.length ? Math.max(...state.gallery.map((entry) => Number(entry.sortOrder) || 0)) + 1 : 0);
    $('#gallery-status').value = item?.status || 'draft';
    $('#gallery-status option[value="published"]').hidden = !['super_admin','editor'].includes(state.user.role);
    if (state.user.role === 'content_admin' && item?.status === 'published') $('#gallery-status').value = 'draft';
    $('#gallery-dialog-title').textContent = item ? 'Ubah foto' : 'Tambah foto';
    galleryDialog.showModal();
  }
  async function saveGallery(event) {
    event.preventDefault();
    const id = $('#gallery-id').value;
    const existing = state.gallery.find((entry) => entry.id === id);
    const files = validateGalleryFiles($('#gallery-file'));
    try {
      if (id && files.length > 1) throw new Error('Saat mengubah foto, pilih satu file saja.');
      const title = $('#gallery-title').value.trim();
      const altText = $('#gallery-alt').value.trim();
      const common = {
        category: $('#gallery-category').value,
        description: $('#gallery-description').value.trim(),
        date: $('#gallery-date').value,
        sortOrder: Number($('#gallery-sort-order').value),
        status: $('#gallery-status').value
      };
      if (files.length) {
        for (const [index, file] of files.entries()) {
          const filename = file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim();
          const itemAlt = files.length > 1 ? `${altText} — ${filename}`.slice(0, 180) : altText;
          const uploaded = await uploadMedia(file, itemAlt);
          const body = {
            ...common,
            title: files.length > 1 ? `${title} (${index + 1})`.slice(0, 120) : title,
            altText: itemAlt,
            mediaUrl: uploaded.url,
            mediaType: 'image'
          };
          await api('/api/admin/gallery', { method: 'POST', body });
          showToast(`Mengunggah foto ${index + 1} dari ${files.length}…`);
        }
      } else {
        const body = {
          ...common,
          title,
          altText,
          mediaUrl: $('#gallery-url').value.trim() || existing?.mediaUrl || '',
          mediaType: existing?.mediaType || 'image'
        };
        if (id) await api(`/api/admin/gallery/${encodeURIComponent(id)}`, { method: 'PUT', body });
        else await api('/api/admin/gallery', { method: 'POST', body });
      }
      galleryDialog.close(); await refresh('gallery'); if (state.user.role === 'super_admin') await refresh('audit'); showToast(files.length > 1 ? `${files.length} foto tersimpan.` : 'Foto galeri tersimpan.');
    } catch (error) {
      if (files.length > 1) { try { await refresh('gallery'); } catch { /* Keep the upload error visible. */ } }
      showToast(error.message);
    }
  }
  async function deleteGallery(id) {
    const item = state.gallery.find((entry) => entry.id === id);
    if (!item || !window.confirm(`Hapus media “${item.title}” dari galeri?`)) return;
    try { await api(`/api/admin/gallery/${encodeURIComponent(id)}`, { method: 'DELETE' }); await refresh('gallery'); showToast('Media dihapus dari galeri.'); }
    catch (error) { showToast(error.message); }
  }

  function renderGallery() {
    const canDelete = ['super_admin','content_admin'].includes(state.user.role);
    $('#gallery-admin-list').innerHTML = state.gallery.map((item) => `<article class="event-admin-row"><div class="recent-thumb">${item.mediaType === 'video' ? '<span class="gallery-video-admin">▶</span>' : `<img src="${escapeHtml(item.mediaUrl)}" alt="${escapeHtml(item.altText || item.title)}" loading="lazy">`}</div><div><strong>${escapeHtml(item.title)}</strong><p>${escapeHtml(item.category || 'Lainnya')} · ${item.date ? escapeHtml(dateText(item.date)) : 'Tanggal belum diatur'} · Urutan ${Number(item.sortOrder) || 0} · ${statusName(item.status)}</p></div><div class="row-actions"><button class="row-action" type="button" data-edit-gallery="${escapeHtml(item.id)}">Ubah</button>${canDelete ? `<button class="row-action" type="button" data-delete-gallery="${escapeHtml(item.id)}">Hapus</button>` : ''}</div></article>`).join('');
    $('#empty-gallery').hidden = state.gallery.length > 0;
    $$('[data-edit-gallery]').forEach((button) => button.addEventListener('click', () => openGalleryEditor(button.dataset.editGallery)));
    $$('[data-delete-gallery]').forEach((button) => button.addEventListener('click', () => deleteGallery(button.dataset.deleteGallery)));
  }

  function renderPotentials() {
    $('#potential-admin-list').innerHTML = state.potentials.map((item) => `<article class="event-admin-row"><div class="recent-thumb"><img src="${escapeHtml(item.image || '/assets/potensi-alam.jpg')}" alt="" loading="lazy"></div><div><strong>${escapeHtml(item.title)}</strong><p>${escapeHtml(item.category || 'Potensi desa')} · ${statusName(item.status)}</p></div><div class="row-actions"><button class="row-action" type="button" data-edit-potential="${escapeHtml(item.id)}">Ubah</button><button class="row-action" type="button" data-delete-potential="${escapeHtml(item.id)}">Hapus</button></div></article>`).join('');
    $('#empty-potentials').hidden = state.potentials.length > 0;
    $$('[data-edit-potential]').forEach((button) => button.addEventListener('click', () => openPotentialEditor(button.dataset.editPotential)));
    $$('[data-delete-potential]').forEach((button) => button.addEventListener('click', () => deletePotential(button.dataset.deletePotential)));
  }

  function renderUsers() {
    $('#user-table-body').innerHTML = state.users.map((user) => `<tr><td><div class="table-title"><span class="admin-avatar">${escapeHtml(user.name.split(/\s+/).map((part) => part[0]).join('').slice(0,2).toUpperCase())}</span><span><strong>${escapeHtml(user.name)}</strong><small>Dibuat ${escapeHtml(dateText(user.createdAt))}</small></span></div></td><td>${escapeHtml(user.username)}</td><td>${escapeHtml(roleLabels[user.role] || user.role)}</td><td>${user.active ? '<span class="status-badge status-published">Aktif</span>' : '<span class="status-badge status-archived">Nonaktif</span>'}</td><td><div class="row-actions"><button class="row-action" type="button" data-edit-user="${escapeHtml(user.id)}">Ubah</button><button class="row-action" type="button" data-delete-user="${escapeHtml(user.id)}">Hapus</button></div></td></tr>`).join('');
    $$('[data-edit-user]').forEach((button) => button.addEventListener('click', () => openUserEditor(button.dataset.editUser)));
    $$('[data-delete-user]').forEach((button) => button.addEventListener('click', () => deleteUser(button.dataset.deleteUser)));
  }

  function renderAll() {
    renderOverview();
    renderContent();
    renderEvents();
    renderPages();
    renderServices();
    renderPotentials();
    renderGallery();
    renderUsers();
    fillSettings();
  }

  async function refresh(group) {
    const route = { posts: '/api/admin/posts', pages: '/api/admin/pages', gallery: '/api/admin/gallery', events: '/api/admin/events', services: '/api/admin/services', potentials: '/api/admin/potentials', users: '/api/admin/users', settings: '/api/admin/settings', audit: '/api/admin/audit' }[group];
    if (!route) return;
    const data = await api(route);
    if (group === 'settings') state.settings = data.settings;
    else if (group === 'audit') state.audit = data.items;
    else state[group] = data.items;
    renderAll();
  }

  const postDialog = $('#post-dialog');
  function openPostEditor(id) {
    const form = $('#post-form'); form.reset();
    const existing = state.posts.find((post) => post.id === id);
    $('#post-id').value = existing?.id || '';
    $('#post-dialog-title').textContent = existing ? 'Ubah konten' : 'Tambah konten baru';
    $('#post-date').value = existing?.date || new Date().toISOString().slice(0, 10);
    $('#post-title').value = existing?.title || '';
    $('#post-category').value = existing?.category || 'Berita';
    $('#post-status').value = existing?.status || 'draft';
    $('#post-status option[value="published"]').hidden = !['super_admin','editor'].includes(state.user.role);
    if (state.user.role === 'content_admin' && existing?.status === 'published') $('#post-status').value = 'draft';
    $('#post-excerpt').value = existing?.excerpt || '';
    $('#post-body').value = existing?.body || '';
    $('#post-image').value = existing?.image || '';
    postDialog.showModal();
  }

  async function uploadMedia(file, altText = '') {
    if (!file) return null;
    const image = ['image/jpeg','image/png','image/webp'].includes(file.type);
    const video = ['video/mp4','video/webm'].includes(file.type);
    const max = image ? 1.5 * 1024 * 1024 : 50 * 1024 * 1024;
    if (!image && !video) throw new Error('Format media tidak didukung.');
    if (file.size > max) throw new Error(image ? 'Ukuran gambar maksimal 1,5 MB.' : 'Ukuran video maksimal 50 MB.');
    if (state.clientUploads) {
      const extension = ({ 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'video/mp4': 'mp4', 'video/webm': 'webm' })[file.type];
      const id = crypto.randomUUID();
      const { upload } = await import('@vercel/blob/client');
      const blob = await upload(`media/${id}.${extension}`, file, {
        access: 'public', contentType: file.type, handleUploadUrl: '/api/admin/media/client-upload',
        headers: { 'X-CSRF-Token': state.csrf },
        clientPayload: JSON.stringify({ id, size: file.size, mimeType: file.type, altText })
      });
      return { id, fileName: `${id}.${extension}`, url: blob.url, mimeType: file.type, size: file.size, altText };
    }
    const data = await api('/api/admin/media', { method: 'POST', raw: true, body: file, headers: { 'Content-Type': file.type, 'X-Media-Alt': altText } });
    return data.item;
  }

  async function savePost(event) {
    event.preventDefault();
    const id = $('#post-id').value;
    const existing = state.posts.find((post) => post.id === id);
    const file = $('#post-image-file').files[0];
    try {
      let image = $('#post-image').value.trim() || existing?.image || '/assets/berita-warga.jpg';
      if (file) image = (await uploadMedia(file, $('#post-title').value.trim())).url;
      const body = { title: $('#post-title').value.trim(), category: $('#post-category').value, status: $('#post-status').value, date: $('#post-date').value, excerpt: $('#post-excerpt').value.trim(), body: $('#post-body').value.trim(), image };
      if (id) await api(`/api/admin/posts/${encodeURIComponent(id)}`, { method: 'PUT', body });
      else await api('/api/admin/posts', { method: 'POST', body });
      postDialog.close(); await refresh('posts'); if (state.user.role === 'super_admin') await refresh('audit'); showToast('Konten tersimpan di database.');
    } catch (error) { showToast(error.message); }
  }

  const eventDialog = $('#event-dialog');
  function openEventEditor(id = '') {
    $('#event-form').reset();
    const event = state.events.find((item) => item.id === id);
    $('#event-id').value = event?.id || '';
    $('#event-name').value = event?.name || '';
    $('#event-date').value = event?.date || new Date().toISOString().slice(0, 10);
    $('#event-location').value = event?.location || '';
    $('#event-type').value = event?.type || '';
    $('#event-description').value = event?.description || '';
    $('#event-status').value = event?.status || 'published';
    $('#event-dialog-title').textContent = event ? 'Ubah agenda' : 'Tambah agenda';
    eventDialog.showModal();
  }

  async function saveEvent(event) {
    event.preventDefault();
    const id = $('#event-id').value;
    const body = { name: $('#event-name').value.trim(), date: $('#event-date').value, location: $('#event-location').value.trim(), type: $('#event-type').value.trim(), description: $('#event-description').value.trim(), status: $('#event-status').value };
    try {
      if (id) await api(`/api/admin/events/${encodeURIComponent(id)}`, { method: 'PUT', body });
      else await api('/api/admin/events', { method: 'POST', body });
      eventDialog.close(); await refresh('events'); showToast('Agenda tersimpan.');
    } catch (error) { showToast(error.message); }
  }

  const serviceDialog = $('#service-dialog');
  function openServiceEditor(id = '') {
    $('#service-form').reset();
    const item = state.services.find((service) => service.id === id);
    $('#service-id').value = item?.id || '';
    $('#service-name').value = item?.name || '';
    $('#service-description').value = item?.description || '';
    $('#service-requirements').value = item?.requirements || '';
    $('#service-procedure').value = item?.procedure || '';
    $('#service-hours').value = item?.serviceHours || '';
    $('#service-contact').value = item?.contact || '';
    $('#service-status').value = item?.status || 'published';
    $('#service-dialog-title').textContent = item ? 'Ubah layanan' : 'Tambah layanan';
    serviceDialog.showModal();
  }
  async function saveService(event) {
    event.preventDefault();
    const id = $('#service-id').value;
    const body = { name: $('#service-name').value.trim(), description: $('#service-description').value.trim(), requirements: $('#service-requirements').value.trim(), procedure: $('#service-procedure').value.trim(), serviceHours: $('#service-hours').value.trim(), contact: $('#service-contact').value.trim(), status: $('#service-status').value };
    try {
      if (id) await api(`/api/admin/services/${encodeURIComponent(id)}`, { method: 'PUT', body });
      else await api('/api/admin/services', { method: 'POST', body });
      serviceDialog.close(); await refresh('services'); showToast('Informasi layanan tersimpan.');
    } catch (error) { showToast(error.message); }
  }
  async function deleteService(id) {
    const item = state.services.find((service) => service.id === id);
    if (!item || !window.confirm(`Hapus layanan “${item.name}”?`)) return;
    try { await api(`/api/admin/services/${encodeURIComponent(id)}`, { method: 'DELETE' }); await refresh('services'); showToast('Layanan dihapus.'); }
    catch (error) { showToast(error.message); }
  }

  const potentialDialog = $('#potential-dialog');
  function openPotentialEditor(id = '') {
    $('#potential-form').reset();
    const item = state.potentials.find((potential) => potential.id === id);
    $('#potential-id').value = item?.id || '';
    $('#potential-title').value = item?.title || '';
    $('#potential-category').value = item?.category || '';
    $('#potential-location').value = item?.location || '';
    $('#potential-description').value = item?.description || '';
    $('#potential-contact').value = item?.contact || '';
    $('#potential-image').value = item?.image || '';
    $('#potential-status').value = item?.status || 'published';
    $('#potential-dialog-title').textContent = item ? 'Ubah potensi' : 'Tambah potensi';
    potentialDialog.showModal();
  }
  async function savePotential(event) {
    event.preventDefault();
    const id = $('#potential-id').value;
    const file = $('#potential-image-file').files[0];
    try {
      let image = $('#potential-image').value.trim() || state.potentials.find((item) => item.id === id)?.image || '/assets/potensi-alam.jpg';
      if (file) image = (await uploadMedia(file, $('#potential-title').value.trim())).url;
      const body = { title: $('#potential-title').value.trim(), category: $('#potential-category').value.trim(), location: $('#potential-location').value.trim(), description: $('#potential-description').value.trim(), contact: $('#potential-contact').value.trim(), image, status: $('#potential-status').value };
      if (id) await api(`/api/admin/potentials/${encodeURIComponent(id)}`, { method: 'PUT', body });
      else await api('/api/admin/potentials', { method: 'POST', body });
      potentialDialog.close(); await refresh('potentials'); showToast('Informasi potensi tersimpan.');
    } catch (error) { showToast(error.message); }
  }
  async function deletePotential(id) {
    const item = state.potentials.find((potential) => potential.id === id);
    if (!item || !window.confirm(`Hapus potensi “${item.title}”?`)) return;
    try { await api(`/api/admin/potentials/${encodeURIComponent(id)}`, { method: 'DELETE' }); await refresh('potentials'); showToast('Informasi potensi dihapus.'); }
    catch (error) { showToast(error.message); }
  }

  const userDialog = $('#user-dialog');
  function openUserEditor(id = '') {
    $('#user-form').reset();
    const user = state.users.find((item) => item.id === id);
    $('#user-id').value = user?.id || '';
    $('#user-name').value = user?.name || '';
    $('#user-username').value = user?.username || '';
    $('#user-username').disabled = Boolean(user);
    $('#user-role').value = user?.role || 'content_admin';
    $('#user-active').value = user?.active ? '1' : '0';
    $('#user-active-field').hidden = !user;
    $('#user-password').required = !user;
    $('#user-password-required').hidden = Boolean(user);
    $('#user-dialog-title').textContent = user ? 'Ubah akun pengguna' : 'Tambah pengguna';
    userDialog.showModal();
  }
  async function saveUser(event) {
    event.preventDefault();
    const id = $('#user-id').value;
    const body = { name: $('#user-name').value.trim(), role: $('#user-role').value, active: $('#user-active').value === '1', password: $('#user-password').value };
    if (!id) { body.username = $('#user-username').value.trim(); }
    else if (!body.password) delete body.password;
    try {
      if (id) await api(`/api/admin/users/${encodeURIComponent(id)}`, { method: 'PUT', body });
      else await api('/api/admin/users', { method: 'POST', body });
      userDialog.close(); await refresh('users'); showToast('Akun pengguna tersimpan.');
    } catch (error) { showToast(error.message); }
  }
  async function deleteUser(id) {
    const item = state.users.find((user) => user.id === id);
    if (!item || !window.confirm(`Hapus akun ${item.username}?`)) return;
    try { await api(`/api/admin/users/${encodeURIComponent(id)}`, { method: 'DELETE' }); await refresh('users'); showToast('Akun pengguna dihapus.'); }
    catch (error) { showToast(error.message); }
  }

  let pendingImageFile = null;
  let pendingVideoFile = null;
  function fillSettings() {
    if (state.user?.role !== 'super_admin') return;
    $('#setting-village').value = state.settings.villageName || '';
    $('#setting-location').value = state.settings.location || '';
    $('#setting-title').value = state.settings.heroTitle || '';
    $('#setting-description').value = state.settings.heroDescription || '';
    $('#setting-address').value = state.settings.address || '';
    $('#setting-office-hours').value = state.settings.officeHours || '';
    $('#setting-phone').value = state.settings.phone || '';
    $('#setting-email').value = state.settings.email || '';
    $('#setting-map-url').value = state.settings.mapUrl || '';
    $('#setting-instagram').value = state.settings.instagramUrl || '';
    $('#setting-facebook').value = state.settings.facebookUrl || '';
    $('#setting-youtube').value = state.settings.youtubeUrl || '';
    $('#setting-whatsapp').value = state.settings.whatsappUrl || '';
    $('#setting-video').value = state.settings.heroVideo || '';
    $('#setting-preview-image').src = pendingImageFile ? URL.createObjectURL(pendingImageFile) : (state.settings.heroImage || '/assets/hero-sawah.jpg');
    $('#settings-feedback').textContent = '';
  }
  function validateMediaInput(input, kind) {
    const file = input.files[0];
    if (!file) return null;
    const allowed = kind === 'image' ? ['image/jpeg','image/png','image/webp'] : ['video/mp4','video/webm'];
    const size = kind === 'image' ? 1.5 * 1024 * 1024 : 50 * 1024 * 1024;
    if (!allowed.includes(file.type) || file.size > size) {
      input.value = '';
      showToast(kind === 'image' ? 'Pilih gambar JPG, PNG, atau WebP maksimal 1,5 MB.' : 'Pilih video MP4 atau WebM maksimal 50 MB.');
      return null;
    }
    return file;
  }
  function validateGalleryFiles(input) {
    const files = Array.from(input.files || []);
    const invalid = files.find((file) => !['image/jpeg','image/png','image/webp'].includes(file.type) || file.size > 1.5 * 1024 * 1024);
    if (invalid) {
      input.value = '';
      showToast('Pilih foto JPG, PNG, atau WebP maksimal 1,5 MB per file.');
      return [];
    }
    return files;
  }
  async function saveAppearance(event) {
    event.preventDefault();
    try {
      let heroImage = $('#setting-preview-image').getAttribute('src') || state.settings.heroImage;
      let heroVideo = $('#setting-video').value.trim();
      if (pendingImageFile) heroImage = (await uploadMedia(pendingImageFile, 'Gambar fallback hero')).url;
      if (pendingVideoFile) heroVideo = (await uploadMedia(pendingVideoFile, 'Video hero desa')).url;
      const body = { villageName: $('#setting-village').value.trim(), location: $('#setting-location').value.trim(), heroTitle: $('#setting-title').value.trim(), heroDescription: $('#setting-description').value.trim(), address: $('#setting-address').value.trim(), officeHours: $('#setting-office-hours').value.trim(), phone: $('#setting-phone').value.trim(), email: $('#setting-email').value.trim(), mapUrl: $('#setting-map-url').value.trim(), instagramUrl: $('#setting-instagram').value.trim(), facebookUrl: $('#setting-facebook').value.trim(), youtubeUrl: $('#setting-youtube').value.trim(), whatsappUrl: $('#setting-whatsapp').value.trim(), heroImage, heroVideo };
      const response = await api('/api/admin/settings', { method: 'PUT', body });
      state.settings = response.settings;
      pendingImageFile = null; pendingVideoFile = null;
      $('#setting-image-file').value = ''; $('#setting-video-file').value = '';
      $('#settings-feedback').textContent = 'Tersimpan di database.';
      await refresh('audit');
      showToast('Identitas dan media website tersimpan.');
    } catch (error) { showToast(error.message); }
  }

  function switchView(viewName) {
    const titles = { overview:'Ringkasan',content:'Berita & pengumuman',pages:'Profil & pemerintahan',agenda:'Agenda',services:'Informasi layanan',potentials:'Potensi desa',gallery:'Galeri desa',appearance:'Tampilan website',users:'Pengguna & peran' };
    if (!titles[viewName] || !visibleViews().includes(viewName)) return;
    state.activeView = viewName;
    $$('.admin-view').forEach((view) => { const visible = view.id === `view-${viewName}`; view.hidden = !visible; view.classList.toggle('is-visible', visible); });
    $$('.side-link').forEach((link) => link.classList.toggle('is-active', link.dataset.view === viewName));
    $('#breadcrumb-current').textContent = titles[viewName];
    $('#sidebar').classList.remove('is-open');
    if (viewName === 'appearance') fillSettings();
  }

  function closeDialogs() {
    const dialogs = [postDialog, eventDialog, serviceDialog, potentialDialog, pageDialog, galleryDialog, userDialog];
    $$('[data-close-post]').forEach((button) => button.addEventListener('click', () => postDialog.close()));
    $$('[data-close-event]').forEach((button) => button.addEventListener('click', () => eventDialog.close()));
    $$('[data-close-service]').forEach((button) => button.addEventListener('click', () => serviceDialog.close()));
    $$('[data-close-potential]').forEach((button) => button.addEventListener('click', () => potentialDialog.close()));
    $$('[data-close-page]').forEach((button) => button.addEventListener('click', () => pageDialog.close()));
    $$('[data-close-gallery]').forEach((button) => button.addEventListener('click', () => galleryDialog.close()));
    $$('[data-close-user]').forEach((button) => button.addEventListener('click', () => userDialog.close()));
    dialogs.forEach((dialog) => dialog.addEventListener('click', (event) => { if (event.target === dialog) dialog.close(); }));
  }

  function setupInteractions() {
    $('#login-form').addEventListener('submit', login);
    $('#setup-form').addEventListener('submit', setupAdmin);
    $$('.side-link').forEach((button) => button.addEventListener('click', () => switchView(button.dataset.view)));
    $$('[data-view-link]').forEach((button) => button.addEventListener('click', () => switchView(button.dataset.viewLink)));
    $$('[data-action="add-post"]').forEach((button) => button.addEventListener('click', () => openPostEditor('')));
    $$('.admin-tab').forEach((button) => button.addEventListener('click', () => { state.statusFilter = button.dataset.statusFilter; $$('.admin-tab').forEach((tab) => tab.classList.toggle('is-active', tab === button)); renderContent(); }));
    $('#admin-search').addEventListener('input', renderContent);
    $('#sidebar-toggle').addEventListener('click', () => $('#sidebar').classList.toggle('is-open'));
    document.addEventListener('click', (event) => { if (window.innerWidth <= 760 && $('#sidebar').classList.contains('is-open') && !$('#sidebar').contains(event.target) && !$('#sidebar-toggle').contains(event.target)) $('#sidebar').classList.remove('is-open'); });
    $('#add-event').addEventListener('click', () => openEventEditor());
    $('#add-page').addEventListener('click', () => openPageEditor());
    $('#add-gallery-item').addEventListener('click', () => openGalleryEditor());
    $('#add-service').addEventListener('click', () => openServiceEditor());
    $('#add-potential').addEventListener('click', () => openPotentialEditor());
    $('#add-user').addEventListener('click', () => openUserEditor());
    $('#post-form').addEventListener('submit', savePost);
    $('#event-form').addEventListener('submit', saveEvent);
    $('#page-form').addEventListener('submit', savePage);
    $('#gallery-form').addEventListener('submit', saveGallery);
    $('#service-form').addEventListener('submit', saveService);
    $('#potential-form').addEventListener('submit', savePotential);
    $('#user-form').addEventListener('submit', saveUser);
    $('#appearance-form').addEventListener('submit', saveAppearance);
    $('#setting-image-file').addEventListener('change', () => { pendingImageFile = validateMediaInput($('#setting-image-file'), 'image'); if (pendingImageFile) $('#setting-preview-image').src = URL.createObjectURL(pendingImageFile); });
    $('#setting-video-file').addEventListener('change', () => { pendingVideoFile = validateMediaInput($('#setting-video-file'), 'video'); });
    $('#post-image-file').addEventListener('change', () => validateMediaInput($('#post-image-file'), 'image'));
    $('#potential-image-file').addEventListener('change', () => validateMediaInput($('#potential-image-file'), 'image'));
    $('#gallery-file').addEventListener('change', () => validateGalleryFiles($('#gallery-file')));
    $('#clear-video').addEventListener('click', () => { $('#setting-video').value = ''; pendingVideoFile = null; $('#setting-video-file').value = ''; showToast('Video akan dinonaktifkan setelah perubahan disimpan.'); });
    $('#admin-account').addEventListener('click', () => { $('#account-menu').hidden = !$('#account-menu').hidden; });
    $('#logout-button').addEventListener('click', logout);
    document.addEventListener('click', (event) => { if (!$('#account-menu').contains(event.target) && event.target !== $('#admin-account')) $('#account-menu').hidden = true; });
    closeDialogs();
  }

  function start() {
    setupInteractions();
    checkSession();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
  else start();
})();
