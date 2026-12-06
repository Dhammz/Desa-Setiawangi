(() => {
  'use strict';

  const samplePosts = [
    {
      id: 'sambut-musim-tanam', title: 'Gotong royong, cara sederhana menjaga kebersamaan', category: 'Berita',
      date: '2026-11-18', excerpt: 'Warga berkumpul merawat lingkungan dan mempererat tali silaturahmi di sekitar desa.',
      body: 'Kebersamaan tumbuh dari hal-hal yang dilakukan bersama. Kegiatan warga seperti kerja bakti, musyawarah, dan saling membantu menjadi bagian penting dari kehidupan desa.\n\nCatatan ini merupakan contoh konten. Silakan ganti dengan berita desa yang sudah diverifikasi.',
      image: 'assets/berita-warga.jpg', status: 'published'
    },
    {
      id: 'layanan-desa', title: 'Informasi persyaratan layanan kini lebih mudah ditemukan', category: 'Pengumuman',
      date: '2026-11-12', excerpt: 'Kenali alur dan dokumen yang perlu disiapkan sebelum mengunjungi kantor desa.',
      body: 'Warga dapat membaca informasi persyaratan dan prosedur layanan melalui halaman Layanan. Hubungi kantor desa untuk memastikan persyaratan terbaru sebelum berkunjung.\n\nInformasi ini contoh dan harus disesuaikan dengan SOP resmi desa.',
      image: 'assets/potensi-alam.jpg', status: 'published'
    },
    {
      id: 'potensi-lokal', title: 'Mengenal potensi lokal yang tumbuh dari desa', category: 'Berita',
      date: '2026-11-04', excerpt: 'Alam, hasil bumi, dan karya warga menyimpan banyak cerita untuk dikenalkan.',
      body: 'Potensi desa hadir dalam berbagai bentuk: bentang alam, pertanian, budaya, hingga usaha warga. Dokumentasi dan informasi yang akurat membantu mengenalkan potensi tersebut kepada lebih banyak orang.\n\nArtikel ini hanya contoh konten untuk template.',
      image: 'assets/potensi-pertanian.jpg', status: 'published'
    }
  ];

  const sampleEvents = [
    { day: '18', month: 'DES', name: 'Musyawarah warga', type: 'Pertemuan warga · contoh agenda' },
    { day: '22', month: 'DES', name: 'Pasar karya lokal', type: 'Kegiatan masyarakat · contoh agenda' },
    { day: '05', month: 'JAN', name: 'Kegiatan bersih lingkungan', type: 'Gotong royong · contoh agenda' }
  ];

  let siteData = { settings: {}, posts: samplePosts, events: sampleEvents, services: [], potentials: [], pages: [], gallery: [] };
  let publicDataLoaded = false;

  const $ = (selector, parent = document) => parent.querySelector(selector);
  const $$ = (selector, parent = document) => Array.from(parent.querySelectorAll(selector));
  const escapeHtml = (value) => String(value == null ? '' : value).replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);

  function getPosts() {
    return Array.isArray(siteData.posts) ? siteData.posts : samplePosts;
  }

  function formatDate(value, options) {
    const date = new Date(`${value}T12:00:00`);
    if (Number.isNaN(date.getTime())) return value || 'Tanggal belum diatur';
    return new Intl.DateTimeFormat('id-ID', options || { day: 'numeric', month: 'long', year: 'numeric' }).format(date);
  }

  let selectedCategory = 'Semua';
  let currentPosts = [];

  function renderNews() {
    const grid = $('#news-grid');
    if (!grid) return;
    const search = ($('#news-search')?.value || '').trim().toLocaleLowerCase('id-ID');
    currentPosts = getPosts().filter((post) => post && post.status === 'published');
    const filtered = currentPosts.filter((post) => {
      const matchesCategory = selectedCategory === 'Semua' || post.category === selectedCategory;
      const searchable = `${post.title || ''} ${post.excerpt || ''} ${post.category || ''}`.toLocaleLowerCase('id-ID');
      return matchesCategory && searchable.includes(search);
    });
    grid.innerHTML = filtered.map((post) => {
      const image = post.image || 'assets/hero-sawah.jpg';
      return `<article class="news-card">
        <div class="news-image"><img src="${escapeHtml(image)}" alt="" loading="lazy"><span class="news-category">${escapeHtml(post.category || 'Informasi')}</span></div>
        <div class="news-card-body"><div class="news-meta"><span>${escapeHtml(formatDate(post.date, { day: 'numeric', month: 'short', year: 'numeric' }))}</span><span>${escapeHtml(siteData.settings.villageName || 'Desa Wanasari')}</span></div>
        <h3>${escapeHtml(post.title)}</h3><p>${escapeHtml(post.excerpt || '')}</p>
        <a class="news-read" href="#berita" data-read-post="${escapeHtml(post.id)}">Baca selengkapnya <span aria-hidden="true">↗</span></a></div>
      </article>`;
    }).join('');
    $('#news-empty').hidden = filtered.length > 0;
    $$('.news-read', grid).forEach((link) => link.addEventListener('click', (event) => {
      event.preventDefault();
      openPost(link.dataset.readPost);
    }));
  }

  function renderAgenda() {
    const list = $('#agenda-list');
    if (!list) return;
    const items = Array.isArray(siteData.events) ? siteData.events : sampleEvents;
    list.innerHTML = items.slice(0, 4).map((event) => {
      const eventDate = event.date ? new Date(`${event.date}T12:00:00`) : null;
      const day = event.day || (eventDate && !Number.isNaN(eventDate.getTime()) ? String(eventDate.getDate()).padStart(2, '0') : '—');
      const month = event.month || (eventDate && !Number.isNaN(eventDate.getTime()) ? new Intl.DateTimeFormat('id-ID', { month: 'short' }).format(eventDate).toLocaleUpperCase('id-ID') : '—');
      return `
      <article class="agenda-item"><div class="agenda-date"><strong>${escapeHtml(day)}</strong><span>${escapeHtml(month)}</span></div>
      <div class="agenda-info"><small>${escapeHtml(event.type || 'Agenda desa')}</small><h3>${escapeHtml(event.name || event.title || '')}</h3></div><span class="agenda-arrow" aria-hidden="true">↗</span></article>`;
    }).join('');
  }

  function renderServices() {
    const grid = $('#service-grid');
    if (!grid || !Array.isArray(siteData.services)) return;
    if (!siteData.services.length) {
      if (publicDataLoaded) grid.innerHTML = '<p class="body-copy">Informasi layanan sedang disiapkan. Hubungi kantor desa untuk mendapatkan informasi resmi.</p>';
      return;
    }
    const symbols = ['↗', '⌑', '⌂', '✳'];
    const services = siteData.services;
    grid.innerHTML = services.map((service, index) => `<a class="service-card" href="#service-detail" data-service-id="${escapeHtml(service.id)}"><span class="service-icon" aria-hidden="true">${symbols[index]}</span><span class="service-card-bottom"><span class="service-number">LAYANAN ${String(index + 1).padStart(2, '0')}</span><strong>${escapeHtml(service.name)}</strong><span class="service-arrow" aria-hidden="true">↗</span></span></a>`).join('') + '<a class="service-card service-card-featured" href="#kontak" data-service-contact><span class="service-icon" aria-hidden="true">✳</span><span class="service-card-bottom"><span class="service-number">KAMI SIAP MEMBANTU</span><strong>Belum tahu harus mulai dari mana?</strong><span class="service-arrow" aria-hidden="true">↗</span></span></a>';
  }

  function renderPotentials() {
    const list = $('#potensi-grid');
    if (!list || !Array.isArray(siteData.potentials)) return;
    if (!siteData.potentials.length) {
      if (publicDataLoaded) list.innerHTML = '<p class="potential-name">Informasi potensi desa sedang disiapkan.</p>';
      return;
    }
    const items = siteData.potentials;
    list.innerHTML = items.map((item, index) => `<a class="potential-item" href="#kontak" data-potential-id="${escapeHtml(item.id)}"><span class="potential-count">${String(index + 1).padStart(2, '0')}</span><span class="potential-name">${escapeHtml(item.title)}</span><span class="potential-arrow" aria-hidden="true">↗</span></a>`).join('') + '<a class="potential-all" href="#galeri">Lihat potensi desa <span aria-hidden="true">↗</span></a>';
  }

  function renderProfilePages() {
    $$('.fact-row').forEach((row) => {
      const link = $('[data-page-id]', row);
      if (!link) return;
      const page = siteData.pages.find((item) => item.id === link.dataset.pageId);
      row.hidden = !page;
      if (page) {
        $('.fact-label', row).textContent = page.title.toLocaleUpperCase('id-ID');
        $('.fact-text', row).textContent = page.content.split(/\n/)[0].slice(0, 74);
      }
    });
  }

  function renderGallery() {
    const column = $('.gallery-column');
    if (!column || !Array.isArray(siteData.gallery)) return;
    if (!siteData.gallery.length) {
      if (publicDataLoaded) {
        $('.gallery-main', column).hidden = true;
        $('.gallery-thumbs', column).innerHTML = '<span class="gallery-more">Galeri desa sedang disiapkan.</span>';
      }
      return;
    }
    const items = siteData.gallery;
    const mediaPreview = (item, className) => item.mediaType === 'video'
      ? `<span class="${className} gallery-video-preview" aria-hidden="true">▶</span>`
      : `<img class="${className}" src="${escapeHtml(item.mediaUrl)}" alt="${escapeHtml(item.altText || item.title)}" loading="lazy">`;
    const main = items[0];
    const mainButton = $('.gallery-main', column);
    mainButton.dataset.galleryId = main.id;
    mainButton.innerHTML = `${mediaPreview(main, '')}<span class="gallery-caption"><span>${escapeHtml(main.title)}</span><span class="gallery-play" aria-hidden="true">${main.mediaType === 'video' ? '▶' : '↗'}</span></span>`;
    const thumbs = $('.gallery-thumbs', column);
    thumbs.innerHTML = items.slice(1).map((item) => `<button class="gallery-thumb gallery-open" type="button" data-gallery-id="${escapeHtml(item.id)}" aria-label="Buka ${escapeHtml(item.title)}">${mediaPreview(item, '')}</button>`).join('');
  }

  const detailDialog = $('#content-dialog');
  function showDialog(title, body) {
    if (!detailDialog) return;
    $('#dialog-title').textContent = title;
    $('#dialog-body').innerHTML = body;
    detailDialog.showModal();
    document.body.classList.add('dialog-open');
  }

  function openPost(postId) {
    const post = getPosts().find((item) => item.id === postId);
    if (!post) return;
    const paragraphs = String(post.body || post.excerpt || '').split(/\n\s*\n/).map((paragraph) => `<p>${escapeHtml(paragraph).replace(/\n/g, '<br>')}</p>`).join('');
    showDialog(post.title, `<p class="dialog-meta">${escapeHtml(post.category || 'Informasi')} · ${escapeHtml(formatDate(post.date))}</p>${paragraphs}`);
  }

  function openPage(pageId) {
    const page = siteData.pages.find((item) => item.id === pageId);
    if (!page) return false;
    const paragraphs = String(page.content || '').split(/\n\s*\n/).map((paragraph) => `<p>${escapeHtml(paragraph).replace(/\n/g, '<br>')}</p>`).join('');
    showDialog(page.title, paragraphs || '<p>Informasi halaman belum tersedia.</p>');
    return true;
  }

  function openService(input) {
    const service = typeof input === 'string' ? siteData.services.find((item) => item.name === input) : input;
    const name = service?.name || String(input || 'Layanan desa');
    const content = service ? `<p>${escapeHtml(service.description || '')}</p><p><strong>Persyaratan</strong><br>${escapeHtml(service.requirements || 'Hubungi kantor desa untuk memastikan persyaratan.')}</p><p><strong>Prosedur</strong><br>${escapeHtml(service.procedure || 'Hubungi kantor desa untuk mengetahui alur layanan.')}</p><p><strong>Waktu pelayanan</strong><br>${escapeHtml(service.serviceHours || '[Jam pelayanan resmi]')}</p><p><strong>Kontak petugas</strong><br>${escapeHtml(service.contact || '[Kontak petugas]')}</p>` : `<p>Informasi persyaratan dan prosedur <strong>${escapeHtml(name)}</strong> dapat diperoleh melalui kantor desa.</p><ul><li>Pastikan jenis layanan tersedia di desa.</li><li>Hubungi petugas untuk memastikan syarat dan dokumen terbaru.</li><li>Datang pada jam pelayanan yang berlaku.</li></ul><p>Rincian ini adalah contoh. Lengkapi dengan SOP dan kontak resmi desa sebelum dipublikasikan.</p>`;
    showDialog(name, content);
  }

  function setupNavigation() {
    const header = $('#site-header');
    const toggle = $('#nav-toggle');
    const nav = $('#main-nav');
    const updateHeader = () => header?.classList.toggle('is-scrolled', window.scrollY > 48);
    updateHeader();
    window.addEventListener('scroll', updateHeader, { passive: true });
    toggle?.addEventListener('click', () => {
      const expanded = toggle.getAttribute('aria-expanded') === 'true';
      toggle.setAttribute('aria-expanded', String(!expanded));
      toggle.setAttribute('aria-label', expanded ? 'Buka navigasi' : 'Tutup navigasi');
      nav?.classList.toggle('is-open', !expanded);
    });
    $$('.main-nav a').forEach((link) => link.addEventListener('click', () => {
      toggle?.setAttribute('aria-expanded', 'false');
      toggle?.setAttribute('aria-label', 'Buka navigasi');
      nav?.classList.remove('is-open');
    }));
    const sections = $$('main section[id]');
    if ('IntersectionObserver' in window) {
      const observer = new IntersectionObserver((entries) => {
        entries.forEach((entry) => {
          if (!entry.isIntersecting) return;
          const match = $(`.main-nav a[href="#${entry.target.id}"]`);
          if (match) {
            $$('.main-nav .nav-link').forEach((item) => item.classList.remove('is-active'));
            match.classList.add('is-active');
          }
        });
      }, { rootMargin: '-38% 0px -54% 0px' });
      sections.forEach((section) => observer.observe(section));
    }
  }

  function setupHero() {
    const hero = $('.hero');
    const video = $('#hero-video');
    const poster = $('#hero-poster');
    const controls = $('#hero-media-control');
    const toggle = $('#hero-video-toggle');
    if (!hero || !video) return;
    const settings = siteData.settings || {};
    if (settings.villageName) {
      document.title = `${settings.villageName} — Cerita, layanan, dan potensi desa`;
      const brand = $('.brand-name');
      if (brand) brand.innerHTML = `${escapeHtml(settings.villageName.replace(/^Desa\s+/i, ''))}<span class="brand-period">.</span>`;
      $$('.brand-name').forEach((el) => { if (el !== brand) el.innerHTML = brand?.innerHTML || ''; });
      const footerText = $('.footer-bottom > span');
      if (footerText) footerText.innerHTML = `© <span id="current-year">${new Date().getFullYear()}</span> Pemerintah ${escapeHtml(settings.villageName)} <span class="footer-template">· Template konten contoh</span>`;
    }
    if (settings.location) $('#hero-location').textContent = settings.location.toLocaleUpperCase('id-ID');
    else if (settings.villageName) $('#hero-location').textContent = `${settings.villageName} · INDONESIA`.toLocaleUpperCase('id-ID');
    if (settings.heroTitle) $('#hero-title').innerHTML = escapeHtml(settings.heroTitle).replace(/\n/g, '<br>');
    if (settings.heroDescription) $('#hero-description').textContent = settings.heroDescription;
    if (settings.heroImage) poster.src = settings.heroImage;
    const contactFields = $$('.contact-detail p');
    if (contactFields[0] && settings.address) contactFields[0].textContent = settings.address;
    if (contactFields[1] && settings.officeHours) contactFields[1].textContent = settings.officeHours;
    if (contactFields[2] && (settings.phone || settings.email)) contactFields[2].innerHTML = `${escapeHtml(settings.phone || '[Nomor telepon resmi]')} <span>·</span> ${escapeHtml(settings.email || '[Email desa]')}`;
    if (settings.email) {
      const contactEmail = $('.contact-intro .button-dark');
      if (contactEmail) contactEmail.href = `mailto:${encodeURIComponent(settings.email)}`;
      $$('a[href="mailto:info@desa.id"]').forEach((link) => { link.href = `mailto:${encodeURIComponent(settings.email)}`; });
    }
    const officialSocials = [
      ['instagramUrl', 'Instagram'], ['facebookUrl', 'Facebook'],
      ['youtubeUrl', 'YouTube'], ['whatsappUrl', 'WhatsApp']
    ].filter(([key]) => settings[key]);
    const socialMarkup = officialSocials.map(([key, label]) => `<a href="${escapeHtml(settings[key])}" target="_blank" rel="noreferrer">${label}<span aria-hidden="true"> ↗</span></a>`).join('');
    ['#contact-socials', '#footer-social-links'].forEach((selector) => {
      const links = $(selector);
      if (!links) return;
      links.innerHTML = socialMarkup;
      links.hidden = officialSocials.length === 0;
    });
    const mapCard = $('.map-card');
    if (mapCard) {
      if (settings.mapUrl) { mapCard.href = settings.mapUrl; mapCard.target = '_blank'; mapCard.rel = 'noreferrer'; }
      else { mapCard.href = '#kontak'; mapCard.removeAttribute('target'); mapCard.removeAttribute('rel'); }
    }

    const motionPreference = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const saveData = Boolean(navigator.connection?.saveData);
    const source = typeof settings.heroVideo === 'string' ? settings.heroVideo.trim() : '';
    if (!source || motionPreference || saveData) return;
    if (!/^(https:\/\/|\/|\.\/|\.\.\/)/i.test(source)) return;

    video.src = source;
    controls.hidden = false;
    video.addEventListener('loadeddata', () => {
      hero.classList.add('has-video');
      if (!toggle.classList.contains('is-paused')) {
        video.play().catch(() => hero.classList.remove('has-video'));
      }
    }, { once: true });
    video.addEventListener('error', () => {
      hero.classList.remove('has-video');
      controls.hidden = true;
    });
    video.load();
    toggle?.addEventListener('click', () => {
      if (video.paused) {
        video.play().then(() => {
          toggle.classList.remove('is-paused');
          toggle.setAttribute('aria-label', 'Jeda video latar');
          hero.classList.add('has-video');
        }).catch(() => {});
      } else {
        video.pause();
        toggle.classList.add('is-paused');
        toggle.setAttribute('aria-label', 'Putar video latar');
      }
    });
  }

  function setupDialogs() {
    const dialog = $('#content-dialog');
    $('.dialog-close')?.addEventListener('click', () => dialog.close());
    $('#dialog-action')?.addEventListener('click', () => dialog.close());
    dialog?.addEventListener('close', () => document.body.classList.remove('dialog-open'));
    dialog?.addEventListener('click', (event) => { if (event.target === dialog) dialog.close(); });
    $('#konten')?.addEventListener('click', (event) => {
      const link = event.target.closest('[data-page-id]');
      if (!link) return;
      if (!siteData.pages.some((item) => item.id === link.dataset.pageId)) return;
      event.preventDefault();
      openPage(link.dataset.pageId);
    });
    $('#service-grid')?.addEventListener('click', (event) => {
      const card = event.target.closest('[data-service-id], [data-service]');
      if (!card) return;
      event.preventDefault();
      const service = siteData.services.find((item) => item.id === card.dataset.serviceId);
      openService(service || card.dataset.service);
    });
    $('#potensi-grid')?.addEventListener('click', (event) => {
      const item = event.target.closest('[data-potential-id], [data-potential]');
      if (!item) return;
      event.preventDefault();
      const potential = siteData.potentials.find((entry) => entry.id === item.dataset.potentialId);
      const title = potential?.title || item.dataset.potential;
      const content = potential ? `<p>${escapeHtml(potential.description || '')}</p><p><strong>Lokasi</strong><br>${escapeHtml(potential.location || '[Lokasi potensi]')}</p><p><strong>Kontak</strong><br>${escapeHtml(potential.contact || '[Kontak pengelola]')}</p>` : '<p>Informasi potensi lokal akan ditambahkan setelah diverifikasi oleh pengelola desa.</p>';
      showDialog(title, content);
    });

    const lightbox = $('#lightbox-dialog');
    const image = $('#lightbox-image');
    const video = $('#lightbox-video');
    const caption = $('#lightbox-caption');
    $('.gallery-column')?.addEventListener('click', (event) => {
      const button = event.target.closest('.gallery-open');
      if (!button) return;
      const item = siteData.gallery.find((entry) => entry.id === button.dataset.galleryId) || siteData.gallery[0];
      const source = button.dataset.fullImage || item?.mediaUrl || 'assets/galeri-desa.jpg';
      const isVideo = item?.mediaType === 'video' && !button.dataset.fullImage;
      if (isVideo) {
        image.hidden = true;
        video.hidden = false;
        video.src = source;
        video.setAttribute('aria-label', item.altText || item.title);
        video.load();
      } else {
        video.pause(); video.removeAttribute('src'); video.load(); video.hidden = true;
        image.hidden = false; image.src = source;
        image.alt = item?.altText || button.getAttribute('aria-label') || 'Foto suasana desa';
      }
      caption.textContent = item?.title ? `${item.title} · Galeri desa` : 'Galeri suasana desa · Foto contoh, ganti dengan dokumentasi resmi';
      lightbox.showModal();
      document.body.classList.add('dialog-open');
    });
    $('.lightbox-close')?.addEventListener('click', () => lightbox.close());
    lightbox?.addEventListener('close', () => { video.pause(); document.body.classList.remove('dialog-open'); });
    lightbox?.addEventListener('click', (event) => { if (event.target === lightbox) lightbox.close(); });
  }

  function setupFilters() {
    $('#news-search')?.addEventListener('input', renderNews);
    $$('.filter-chip').forEach((chip) => chip.addEventListener('click', () => {
      selectedCategory = chip.dataset.newsFilter;
      $$('.filter-chip').forEach((item) => item.classList.toggle('is-selected', item === chip));
      renderNews();
    }));
    $('#all-news-link')?.addEventListener('click', (event) => {
      event.preventDefault();
      selectedCategory = 'Semua';
      $('#news-search').value = '';
      $$('.filter-chip').forEach((item) => item.classList.toggle('is-selected', item.dataset.newsFilter === 'Semua'));
      renderNews();
    });
  }

  function start() {
    const year = $('#current-year');
    if (year) year.textContent = String(new Date().getFullYear());
    renderNews();
    renderAgenda();
    renderServices();
    renderPotentials();
    setupNavigation();
    setupDialogs();
    setupFilters();
    fetch('/api/site', { headers: { Accept: 'application/json' } })
      .then((response) => { if (!response.ok) throw new Error('Data website belum tersedia.'); return response.json(); })
      .then((data) => {
        siteData = { ...siteData, ...data };
        publicDataLoaded = true;
        renderNews();
        renderAgenda();
        renderServices();
        renderPotentials();
        renderProfilePages();
        renderGallery();
        setupHero();
      })
      .catch(() => setupHero());
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
  else start();
})();
