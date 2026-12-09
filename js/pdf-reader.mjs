(() => {
  'use strict';

  const params = new URLSearchParams(window.location.search);
  const sourceUrl = params.get('url') || '';
  const requestedTitle = params.get('title') || 'PDF document';
  const returnUrl = params.get('return') || '/';
  const requestedPage = Math.max(1, Number(params.get('page')) || 1);
  // These historical print scans have sideways panels, not landscape reading pages.
  const scanRotations = {
    'original-am-i-an-addict.pdf': [270, 90],
    'original-acceptance-faith-commitment.pdf': [270, 90],
    'original-for-the-newcomer.pdf': [270, 90],
    'original-just-for-today.pdf': [270, 90],
    'original-sponsorship.pdf': [270, 90],
    'original-youth-and-recovery.pdf': [270, 90],
    'original-fourth-step-inventory.pdf': [90, 270, 90, 90, 90, 90],
    'original-living-the-program.pdf': [0, 90],
    'original-triangle-self-obsession.pdf': [0, 90]
  };

  function scanRotation(pageNumber) {
    const source = resolvedSource();
    if (!source || source.origin !== window.location.origin) return 0;
    // The Baby Blue printer file alternates panel orientation on each sheet.
    if (source.pathname === '/literature/basic-text-third-edition-revised.pdf') return pageNumber % 2 ? 90 : 270;
    if (!source.pathname.startsWith('/asis-ips/pdfs/')) return 0;
    return scanRotations[source.pathname.split('/').pop()]?.[pageNumber - 1] || 0;
  }

  function straightenMixedPanel(canvas, pageNumber) {
    const source = resolvedSource();
    if (pageNumber !== 2 || source?.origin !== window.location.origin) return;
    if (!['/asis-ips/pdfs/original-living-the-program.pdf', '/asis-ips/pdfs/original-triangle-self-obsession.pdf'].includes(source.pathname)) return;
    // The printer's back panel is perpendicular to the cover on these two sheets.
    const panel = document.createElement('canvas');
    panel.width = Math.floor(canvas.width / 2);
    panel.height = canvas.height;
    panel.getContext('2d').drawImage(canvas, 0, 0, panel.width, panel.height, 0, 0, panel.width, panel.height);
    const context = canvas.getContext('2d');
    context.save();
    context.fillStyle = '#fff';
    context.fillRect(0, 0, panel.width, panel.height);
    context.translate(panel.width / 2, panel.height / 2);
    context.rotate(Math.PI / 2);
    const scale = Math.min(panel.width / panel.height, panel.height / panel.width);
    context.scale(scale, scale);
    context.drawImage(panel, -panel.width / 2, -panel.height / 2);
    context.restore();
  }

  const readerTitle = document.getElementById('readerTitle');
  const readerStage = document.getElementById('readerStage');
  const pdfScroll = document.getElementById('pdfScroll');
  const pdfPages = document.getElementById('pdfPages');
  const readerStatus = document.getElementById('readerStatus');
  const readerError = document.getElementById('readerError');
  const readerErrorText = document.getElementById('readerErrorText');
  const backButton = document.getElementById('backButton');
  const prevPage = document.getElementById('prevPage');
  const nextPage = document.getElementById('nextPage');
  const pageReadout = document.getElementById('pageReadout');
  const zoomOut = document.getElementById('zoomOut');
  const zoomIn = document.getElementById('zoomIn');
  const zoomReadout = document.getElementById('zoomReadout');
  const fitWidth = document.getElementById('fitWidth');
  const fullScreen = document.getElementById('fullScreen');
  const openOriginal = document.getElementById('openOriginal');
  const downloadPdf = document.getElementById('downloadPdf');
  const errorBack = document.getElementById('errorBack');
  const retryReader = document.getElementById('retryReader');
  const errorDirect = document.getElementById('errorDirect');

  let pdfDocument = null;
  let documentReady = false;
  let pageObserver = null;
  let currentPage = 1;
  let zoom = 1;
  let fitWidthPixels = 0;
  let renderGeneration = 0;
  const visibleRatios = new Map();
  const renderTasks = new Map();
  const renderedPages = new Set();

  const pdfJsSources = [
    {
      script: 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js',
      worker: 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js'
    },
    {
      script: 'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.min.js',
      worker: 'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.worker.min.js'
    },
    {
      script: 'https://unpkg.com/pdfjs-dist@3.11.174/build/pdf.min.js',
      worker: 'https://unpkg.com/pdfjs-dist@3.11.174/build/pdf.worker.min.js'
    }
  ];

  function resolvedSource() {
    try {
      const url = new URL(sourceUrl, window.location.href);
      if (!/^https?:$/.test(url.protocol)) return null;
      return url;
    } catch {
      return null;
    }
  }

  function resolvedReturn() {
    try {
      const url = new URL(returnUrl, window.location.href);
      return url.origin === window.location.origin ? url.href : '/';
    } catch {
      return '/';
    }
  }

  function goBack() {
    let referrer = null;
    try {
      referrer = document.referrer ? new URL(document.referrer, window.location.href) : null;
    } catch {
      referrer = null;
    }

    if (window.history.length > 1 && referrer?.origin === window.location.origin) {
      window.history.back();
      return;
    }
    window.location.assign(resolvedReturn());
  }

  function showStatus(message) {
    readerStatus.textContent = message;
    readerStatus.hidden = false;
  }

  function hideStatus() {
    readerStatus.hidden = true;
  }

  function showError(message) {
    hideStatus();
    readerErrorText.textContent = message;
    readerError.style.display = 'block';
  }

  function clearError() {
    readerError.style.display = 'none';
  }

  function loadScript(src) {
    return new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = src;
      script.async = true;
      script.crossOrigin = 'anonymous';
      script.onload = () => resolve();
      script.onerror = () => {
        script.remove();
        reject(new Error(`Could not load ${src}`));
      };
      document.head.appendChild(script);
    });
  }

  async function loadPdfJs() {
    if (window.pdfjsLib?.getDocument) return window.pdfjsLib;

    for (const source of pdfJsSources) {
      try {
        showStatus('Loading the multipage reader…');
        await loadScript(source.script);
        if (!window.pdfjsLib?.getDocument) throw new Error('PDF.js did not initialize.');
        window.pdfjsLib.GlobalWorkerOptions.workerSrc = source.worker;
        return window.pdfjsLib;
      } catch (error) {
        console.warn(error);
      }
    }

    throw new Error('The reader engine could not be downloaded from any of its backup locations.');
  }

  function calculateFitWidth() {
    const style = window.getComputedStyle(pdfScroll);
    const padding = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight);
    fitWidthPixels = Math.max(120, Math.min(1100, pdfScroll.clientWidth - padding));
  }

  function createPageShells(totalPages) {
    pdfPages.replaceChildren();
    calculateFitWidth();

    for (let pageNumber = 1; pageNumber <= totalPages; pageNumber += 1) {
      const shell = document.createElement('section');
      shell.className = 'pdf-page';
      shell.id = `pdf-page-${pageNumber}`;
      shell.dataset.pageNumber = String(pageNumber);
      shell.dataset.renderGeneration = '-1';
      shell.style.width = `${Math.round(fitWidthPixels * zoom)}px`;
      shell.style.minHeight = `${Math.round(fitWidthPixels * zoom * 1.294)}px`;

      const number = document.createElement('span');
      number.className = 'pdf-page-number';
      number.textContent = String(pageNumber);

      const loading = document.createElement('div');
      loading.className = 'pdf-page-loading';
      loading.textContent = `Page ${pageNumber}`;

      shell.append(number, loading);
      pdfPages.appendChild(shell);
    }
  }

  function updateNavigation() {
    const total = pdfDocument?.numPages || 0;
    pageReadout.textContent = total ? `${currentPage} / ${total}` : '— / —';
    prevPage.disabled = !documentReady || !total || currentPage <= 1;
    nextPage.disabled = !documentReady || !total || currentPage >= total;
    zoomOut.disabled = zoomIn.disabled = fitWidth.disabled = !documentReady;
    zoomReadout.textContent = `${Math.round(zoom * 100)}%`;
  }

  function setCurrentPage(pageNumber) {
    if (!pdfDocument) return;
    const next = Math.max(1, Math.min(pdfDocument.numPages, Number(pageNumber) || 1));
    if (next !== currentPage) currentPage = next;
    updateNavigation();
    trimDistantCanvases();
  }

  function scrollToPage(pageNumber, behavior = 'smooth') {
    const shell = document.getElementById(`pdf-page-${pageNumber}`);
    if (!shell) return;
    setCurrentPage(pageNumber);
    const top = pdfScroll.scrollTop + shell.getBoundingClientRect().top - pdfScroll.getBoundingClientRect().top;
    pdfScroll.scrollTo({ top, behavior });
    renderPage(pageNumber).catch((error) => console.warn(error));
  }

  function updateCurrentFromVisibility() {
    let bestPage = currentPage;
    let bestVisibleHeight = 0;
    const viewport = pdfScroll.getBoundingClientRect();
    // Observer margins preload nearby pages; only the real viewport selects the current page.
    for (const pageNumber of visibleRatios.keys()) {
      const shell = document.getElementById(`pdf-page-${pageNumber}`);
      if (!shell) continue;
      const bounds = shell.getBoundingClientRect();
      const visibleHeight = Math.max(0, Math.min(bounds.bottom, viewport.bottom) - Math.max(bounds.top, viewport.top));
      if (visibleHeight > bestVisibleHeight) {
        bestVisibleHeight = visibleHeight;
        bestPage = pageNumber;
      }
    }
    setCurrentPage(bestPage);
  }

  function startObservers() {
    pageObserver?.disconnect();
    visibleRatios.clear();

    pageObserver = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        const pageNumber = Number(entry.target.dataset.pageNumber);
        if (entry.isIntersecting) {
          visibleRatios.set(pageNumber, entry.intersectionRatio);
          renderPage(pageNumber).catch((error) => console.warn(error));
          renderPage(pageNumber - 1).catch(() => {});
          renderPage(pageNumber + 1).catch(() => {});
        } else {
          visibleRatios.delete(pageNumber);
        }
      }
      updateCurrentFromVisibility();
    }, {
      root: pdfScroll,
      rootMargin: '120% 0px 120% 0px',
      threshold: [0.01, 0.15, 0.35, 0.6]
    });

    document.querySelectorAll('.pdf-page').forEach((page) => pageObserver.observe(page));
  }

  async function renderPage(pageNumber, force = false) {
    if (!pdfDocument || pageNumber < 1 || pageNumber > pdfDocument.numPages) return;

    const shell = document.getElementById(`pdf-page-${pageNumber}`);
    if (!shell) return;

    const requestedGeneration = renderGeneration;
    const existingGeneration = Number(shell.dataset.renderGeneration);
    if (!force && renderedPages.has(pageNumber) && existingGeneration === requestedGeneration) return;
    if (renderTasks.has(pageNumber)) return renderTasks.get(pageNumber);

    const task = (async () => {
      const page = await pdfDocument.getPage(pageNumber);
      if (requestedGeneration !== renderGeneration) return;

      const rotation = ((page.rotate || 0) + scanRotation(pageNumber)) % 360;
      const baseViewport = page.getViewport({ scale: 1, rotation });
      const cssWidth = fitWidthPixels * zoom;
      const cssScale = cssWidth / baseViewport.width;
      const cssViewport = page.getViewport({ scale: cssScale, rotation });
      const outputScale = Math.min(window.devicePixelRatio || 1, 1.75);
      const renderViewport = page.getViewport({ scale: cssScale * outputScale, rotation });

      const canvas = document.createElement('canvas');
      const context = canvas.getContext('2d', { alpha: false });
      if (!context) throw new Error('Canvas is unavailable in this browser.');

      canvas.width = Math.max(1, Math.floor(renderViewport.width));
      canvas.height = Math.max(1, Math.floor(renderViewport.height));
      canvas.style.width = `${Math.round(cssViewport.width)}px`;
      canvas.style.height = `${Math.round(cssViewport.height)}px`;

      shell.style.width = `${Math.round(cssViewport.width)}px`;
      shell.style.height = `${Math.round(cssViewport.height)}px`;
      shell.style.minHeight = '0';

      const numberBadge = shell.querySelector('.pdf-page-number');
      const oldCanvas = shell.querySelector('canvas');
      if (oldCanvas) oldCanvas.remove();
      shell.appendChild(canvas);
      if (numberBadge) shell.appendChild(numberBadge);

      const renderTask = page.render({ canvasContext: context, viewport: renderViewport });
      renderTasks.set(pageNumber, renderTask.promise);
      await renderTask.promise;
      straightenMixedPanel(canvas, pageNumber);

      if (requestedGeneration !== renderGeneration) {
        canvas.remove();
        return;
      }

      shell.querySelector('.pdf-page-loading')?.remove();
      shell.dataset.renderGeneration = String(requestedGeneration);
      shell.dataset.baseWidth = String(cssViewport.width / zoom);
      shell.dataset.baseHeight = String(cssViewport.height / zoom);
      renderedPages.add(pageNumber);
    })().finally(() => {
      renderTasks.delete(pageNumber);
    });

    renderTasks.set(pageNumber, task);
    return task;
  }

  function trimDistantCanvases() {
    if (renderedPages.size <= 12) return;

    for (const pageNumber of Array.from(renderedPages)) {
      if (Math.abs(pageNumber - currentPage) <= 5) continue;
      const shell = document.getElementById(`pdf-page-${pageNumber}`);
      const canvas = shell?.querySelector('canvas');
      if (!shell || !canvas) continue;

      canvas.width = 1;
      canvas.height = 1;
      canvas.remove();
      if (!shell.querySelector('.pdf-page-loading')) {
        const loading = document.createElement('div');
        loading.className = 'pdf-page-loading';
        loading.textContent = `Page ${pageNumber}`;
        shell.appendChild(loading);
      }
      shell.dataset.renderGeneration = '-1';
      renderedPages.delete(pageNumber);
    }
  }

  function applyZoom(nextZoom) {
    zoom = Math.max(0.65, Math.min(4, Math.round(nextZoom * 100) / 100));
    renderGeneration += 1;
    updateNavigation();

    document.querySelectorAll('.pdf-page').forEach((shell) => {
      const baseWidth = Number(shell.dataset.baseWidth) || fitWidthPixels;
      const baseHeight = Number(shell.dataset.baseHeight) || fitWidthPixels * 1.294;
      const width = baseWidth * zoom;
      const height = baseHeight * zoom;
      shell.style.width = `${Math.round(width)}px`;
      shell.style.height = `${Math.round(height)}px`;
      shell.style.minHeight = '0';

      const canvas = shell.querySelector('canvas');
      if (canvas) {
        canvas.style.width = `${Math.round(width)}px`;
        canvas.style.height = `${Math.round(height)}px`;
      }
    });

    renderPage(currentPage, true).catch((error) => console.warn(error));
    renderPage(currentPage - 1, true).catch(() => {});
    renderPage(currentPage + 1, true).catch(() => {});
  }

  let resizeTimer = null;
  function handleResize() {
    window.clearTimeout(resizeTimer);
    resizeTimer = window.setTimeout(() => {
      const oldFit = fitWidthPixels || 1;
      calculateFitWidth();
      if (Math.abs(fitWidthPixels - oldFit) < 8) return;

      renderGeneration += 1;
      for (const pageNumber of Array.from(renderedPages)) {
        const shell = document.getElementById(`pdf-page-${pageNumber}`);
        const canvas = shell?.querySelector('canvas');
        canvas?.remove();
        if (shell && !shell.querySelector('.pdf-page-loading')) {
          const loading = document.createElement('div');
          loading.className = 'pdf-page-loading';
          loading.textContent = `Page ${pageNumber}`;
          shell.appendChild(loading);
        }
        if (shell) {
          shell.dataset.renderGeneration = '-1';
          shell.dataset.baseWidth = '';
          shell.dataset.baseHeight = '';
          shell.style.width = `${Math.round(fitWidthPixels * zoom)}px`;
          shell.style.height = `${Math.round(fitWidthPixels * zoom * 1.294)}px`;
        }
      }
      renderedPages.clear();
      renderPage(currentPage, true).catch((error) => console.warn(error));
      scrollToPage(currentPage);
    }, 250);
  }

  async function openDocument() {
    clearError();
    documentReady = false;
    pdfPages.replaceChildren();
    visibleRatios.clear();
    renderedPages.clear();
    renderGeneration += 1;
    currentPage = 1;
    updateNavigation();

    const source = resolvedSource();
    if (!source) {
      readerTitle.textContent = 'Invalid PDF link';
      showError('The PDF address is missing or invalid.');
      return;
    }

    const directUrl = source.href;
    openOriginal.href = directUrl;
    errorDirect.href = directUrl;
    downloadPdf.href = directUrl;
    downloadPdf.download = decodeURIComponent(source.pathname.split('/').pop() || 'document.pdf');

    try {
      const pdfjsLib = await loadPdfJs();
      showStatus('Opening the PDF…');

      const loadingTask = pdfjsLib.getDocument({
        url: directUrl,
        cMapPacked: true,
        useSystemFonts: true
      });

      pdfDocument = await loadingTask.promise;
      createPageShells(pdfDocument.numPages);
      const initialPage = Math.min(requestedPage, pdfDocument.numPages);
      currentPage = initialPage;
      updateNavigation();
      await renderPage(initialPage, true);
      documentReady = true;
      hideStatus();
      scrollToPage(initialPage, 'instant');
      startObservers();
      renderPage(currentPage - 1).catch(() => {});
      renderPage(currentPage + 1).catch(() => {});
    } catch (error) {
      console.error(error);
      showError(error?.message || 'The PDF could not be loaded by the multipage reader.');
    }
  }

  readerTitle.textContent = requestedTitle;
  document.title = `${requestedTitle} | PDF Reader`;

  backButton.addEventListener('click', goBack);
  errorBack.addEventListener('click', goBack);
  retryReader.addEventListener('click', openDocument);
  prevPage.addEventListener('click', () => scrollToPage(currentPage - 1, 'instant'));
  nextPage.addEventListener('click', () => scrollToPage(currentPage + 1, 'instant'));
  let scrollFrame = null;
  pdfScroll.addEventListener('scroll', () => {
    if (scrollFrame !== null) return;
    scrollFrame = window.requestAnimationFrame(() => {
      scrollFrame = null;
      updateCurrentFromVisibility();
    });
  }, { passive: true });
  zoomOut.addEventListener('click', () => applyZoom(zoom - 0.15));
  zoomIn.addEventListener('click', () => applyZoom(zoom + 0.15));
  fitWidth.addEventListener('click', () => applyZoom(1));
  fullScreen.addEventListener('click', async () => {
    const focused = document.body.classList.toggle('reader-focus');
    fullScreen.textContent = focused ? 'Exit View' : 'Full Screen';
    fullScreen.setAttribute('aria-label', focused ? 'Exit full screen reading view' : 'Full screen reading view');
    fullScreen.setAttribute('aria-pressed', String(focused));
    handleResize();
    try {
      if (focused && document.documentElement.requestFullscreen) {
        await document.documentElement.requestFullscreen();
      } else if (!focused && document.fullscreenElement) {
        await document.exitFullscreen();
      }
    } catch {
      // The focused layout remains usable when iPhone Safari rejects fullscreen.
    }
  });
  window.addEventListener('resize', handleResize, { passive: true });

  openDocument();
})();
