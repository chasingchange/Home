(function () {
  function getSiteRootPath() {
    const scriptSrc = document.currentScript?.src;
    if (scriptSrc) {
      const scriptUrl = new URL(scriptSrc, window.location.href);
      return scriptUrl.pathname.replace(/\/shared-global-nav\.js$/, "/");
    }

    const pathname = window.location.pathname;
    const lastSlash = pathname.lastIndexOf("/");
    return `${pathname.slice(0, lastSlash + 1)}`;
  }

  const existingGlobalNav = document.getElementById("ccGlobalNav");
  if (existingGlobalNav) return;

  const root = getSiteRootPath();
  const nav = document.createElement("header");
  nav.className = "cc-global-nav-wrap";
  nav.innerHTML = `
    <div class="cc-global-nav-backdrop" id="ccGlobalNavBackdrop" aria-hidden="true"></div>
    <div class="cc-global-nav-mobile-bar">
      <a href="${root}" class="cc-global-nav-brand" aria-label="Chasing Change home">Chasing Change</a>
      <a href="${root}client-portal/" class="cc-global-nav-auth" id="ccGlobalNavAuth">Sign in</a>
      <button
        id="ccGlobalNavToggle"
        type="button"
        class="cc-global-nav-toggle"
        aria-expanded="false"
        aria-controls="ccGlobalNavPanel"
        aria-label="Open navigation menu"
      >
        <span class="cc-global-nav-toggle-box" aria-hidden="true">
          <span class="cc-global-nav-toggle-line cc-global-nav-toggle-line--top"></span>
          <span class="cc-global-nav-toggle-line cc-global-nav-toggle-line--bottom"></span>
        </span>
      </button>
    </div>
    <div class="cc-global-nav-mobile-panel" id="ccGlobalNavPanel">
      <nav id="ccGlobalNav" aria-label="Primary navigation" class="cc-global-nav">
        <a href="${root}" class="cc-global-nav-link cc-global-nav-link--home">Home</a>
        <a href="${root}client-portal/" class="cc-global-nav-link">Portal</a>
        <a href="${root}testimonials.html" class="cc-global-nav-link">Testimonials</a>
        <a href="${root}about/" class="cc-global-nav-link">About</a>
        <a href="https://chasingchange.beehiiv.com/" class="cc-global-nav-link" target="_blank" rel="noopener noreferrer">Science of Chasing Change</a>
        <a href="https://tally.so/r/w5JXKE" class="cc-global-nav-link" target="_blank" rel="noopener noreferrer">Apply for Coaching</a>
        <a href="${root}contact/" class="cc-global-nav-link">Contact</a>
        <span class="cc-global-nav-separator" aria-hidden="true"><span class="cc-global-nav-separator-bar">|</span><span class="cc-global-nav-separator-label">Explore</span></span>
        <button type="button" data-core="Body" class="cc-global-nav-core">Body</button>
        <button type="button" data-core="Art" class="cc-global-nav-core">Art</button>
        <button type="button" data-core="Mind" class="cc-global-nav-core">Mind</button>
        <button type="button" data-core="Soul" class="cc-global-nav-core">Soul</button>
        <button type="button" data-core="Career" class="cc-global-nav-core">Career</button>
        <button type="button" data-core="Life" class="cc-global-nav-core">Life</button>
      </nav>
      <section id="ccGlobalMegaMenu" class="cc-global-mega cc-is-hidden" aria-live="polite">
        <div class="cc-global-mega-head">
          <button type="button" class="cc-global-mega-back" id="ccGlobalMegaBack">
            <span class="cc-global-mega-back-chevron" aria-hidden="true"></span>Back
          </button>
          <p class="cc-global-mega-title" id="ccGlobalMegaTitle"></p>
        </div>
        <div id="ccGlobalMegaItems" class="cc-global-mega-items"></div>
      </section>
    </div>
  `;

  document.body.prepend(nav);

  const resources = [
    { title: "Strength Calculator", core: "Body", section: "Fitness", url: `${root}1RM Calculator/Index.html` },
    { title: "Split Sculptor", core: "Body", section: "Fitness", url: `${root}split-sculptor/` },
    { title: "Exercise Matrix", core: "Body", section: "Fitness", url: `${root}exercise-matrix/` },
    { title: "Race Planner", core: "Body", section: "Fitness", url: `${root}race-planner/` },
    { title: "Macro Calculator", core: "Body", section: "Nutrition", url: `${root}macro/` },
    { title: "Meal Prep Matrix", core: "Body", section: "Nutrition", url: `${root}meal-prep-matrix/` },
    { title: "The Word Counter", core: "Art", url: `${root}art/scriptor-system/` },
    { title: "The Moments Map", core: "Art", url: `${root}art/moments-map/` },
    { title: "The Character Studio", core: "Art", url: `${root}art/characters/` },
    { title: "Gagging the Critic", core: "Mind", url: `${root}gagging-the-critic/` },
    { title: "I AM Worksheet", core: "Mind", url: `${root}i-am-worksheet/` },
    { title: "5 Ps Career Fit Calculator", core: "Career", url: `${root}career-core/` },
    { title: "The Proletariat (Career Search)", core: "Career", url: `${root}career-core/proletariat/` },
    { title: "Founder’s Calendar", core: "Life", section: "Environment", url: `${root}founders-calendar/` },
    { title: "The Companion Chart", core: "Life", section: "Relationships", url: `${root}companion-chart/` },
  ];

  const coreTopBar = nav.querySelector("#ccGlobalNav");
  const mobileBackdrop = nav.querySelector("#ccGlobalNavBackdrop");
  const mobileToggle = nav.querySelector("#ccGlobalNavToggle");
  const coreMegaMenu = nav.querySelector("#ccGlobalMegaMenu");
  const coreMegaMenuItems = nav.querySelector("#ccGlobalMegaItems");
  const coreMegaTitle = nav.querySelector("#ccGlobalMegaTitle");
  const coreMegaBack = nav.querySelector("#ccGlobalMegaBack");
  const MOBILE_BREAKPOINT = 640;
  const MOBILE_CLOSE_DURATION_MS = 420;
  let mobileCloseTimer = null;
  let bodyScrollY = 0;

  function normalizePath(path) {
    if (!path) return "/";
    return path.replace(/\/index\.html$/i, "/").replace(/\/+$/, "") || "/";
  }

  function setActivePrimaryLink() {
    const currentPath = normalizePath(window.location.pathname);
    coreTopBar.querySelectorAll("a.cc-global-nav-link").forEach((link) => {
      const href = link.getAttribute("href");
      if (!href || href.startsWith("http")) return;
      const linkPath = normalizePath(new URL(href, window.location.origin).pathname);
      const isActive = currentPath === linkPath;
      link.classList.toggle("is-active", isActive);
      if (isActive) {
        link.setAttribute("aria-current", "page");
      } else {
        link.removeAttribute("aria-current");
      }
    });
  }

  setActivePrimaryLink();

  // Stagger index for the mobile sheet's cascading entrance.
  Array.from(coreTopBar.children).forEach((item, index) => {
    item.style.setProperty("--cc-i", String(index));
  });

  // Sign in / Sign out, pinned top-right on every page. Supabase keeps the
  // session in localStorage (sb-<project>-auth-token), so the nav can tell
  // whether someone is signed in without loading the Supabase client.
  const authButton = nav.querySelector("#ccGlobalNavAuth");
  const AUTH_KEY_PATTERN = /^sb-[a-z0-9]+-auth-token$/;

  function authStorageKeys() {
    try {
      return Object.keys(window.localStorage).filter((key) => AUTH_KEY_PATTERN.test(key));
    } catch (error) {
      return [];
    }
  }

  function isSignedIn() {
    return authStorageKeys().some((key) => {
      try {
        return (window.localStorage.getItem(key) || "").includes("access_token");
      } catch (error) {
        return false;
      }
    });
  }

  function renderAuthButton() {
    const signedIn = isSignedIn();
    authButton.textContent = signedIn ? "Sign out" : "Sign in";
    authButton.classList.toggle("is-signed-in", signedIn);
  }

  authButton.addEventListener("click", async (event) => {
    if (!isSignedIn()) return;
    event.preventDefault();
    // Pages with a live Supabase client (the client portal) sign out through it.
    if (typeof window.ccSignOut === "function") {
      await window.ccSignOut();
      return;
    }
    authStorageKeys().forEach((key) => {
      try {
        window.localStorage.removeItem(key);
      } catch (error) {}
    });
    window.location.reload();
  });

  renderAuthButton();
  window.addEventListener("storage", renderAuthButton);
  document.addEventListener("cc-auth-change", renderAuthButton);

  function isMobileViewport() {
    return window.matchMedia(`(max-width: ${MOBILE_BREAKPOINT}px)`).matches;
  }

  function lockBodyScroll() {
    bodyScrollY = window.scrollY || window.pageYOffset || 0;
    document.body.classList.add("cc-mobile-nav-scroll-lock");
    document.body.style.top = `-${bodyScrollY}px`;
  }

  function unlockBodyScroll() {
    if (!document.body.classList.contains("cc-mobile-nav-scroll-lock")) return;
    document.body.classList.remove("cc-mobile-nav-scroll-lock");
    document.body.style.top = "";
    window.scrollTo(0, bodyScrollY);
  }

  function setMobileMenuState(isOpen) {
    if (mobileCloseTimer) {
      clearTimeout(mobileCloseTimer);
      mobileCloseTimer = null;
    }
    nav.classList.toggle("cc-mobile-nav-open", isOpen);
    nav.classList.remove("cc-mobile-nav-closing");
    if (isOpen && isMobileViewport()) {
      lockBodyScroll();
    } else {
      unlockBodyScroll();
    }
    mobileToggle?.setAttribute("aria-expanded", isOpen ? "true" : "false");
    mobileToggle?.setAttribute("aria-label", isOpen ? "Close navigation menu" : "Open navigation menu");
  }

  function closeMobileMenu() {
    if (!isMobileViewport()) return;
    if (!nav.classList.contains("cc-mobile-nav-open")) return;
    nav.classList.add("cc-mobile-nav-closing");
    mobileToggle?.setAttribute("aria-expanded", "false");
    mobileToggle?.setAttribute("aria-label", "Open navigation menu");
    unlockBodyScroll();
    mobileCloseTimer = window.setTimeout(() => {
      setMobileMenuState(false);
      hideMega();
    }, MOBILE_CLOSE_DURATION_MS);
  }

  mobileToggle?.addEventListener("click", () => {
    const isOpen = nav.classList.contains("cc-mobile-nav-open");
    const isClosing = nav.classList.contains("cc-mobile-nav-closing");
    if (isOpen && !isClosing) {
      closeMobileMenu();
      return;
    }
    setMobileMenuState(true);
  });

  function setActiveCoreTab(activeTab) {
    coreTopBar.querySelectorAll("button[data-core]").forEach((btn) => {
      const active = btn === activeTab;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-expanded", active ? "true" : "false");
    });
  }

  function hideMega() {
    coreMegaMenu.classList.add("cc-is-hidden");
    nav.classList.remove("cc-mobile-sub-open");
    setActiveCoreTab(null);
  }

  function renderCoreMegaMenu(activeCore) {
    const coreMatches = resources
      .filter((resource) => resource.core.toLowerCase() === activeCore.toLowerCase())
      .sort((a, b) => a.title.localeCompare(b.title));

    if (!coreMatches.length) {
      coreMegaMenu.classList.add("cc-is-hidden");
      return;
    }

    const sectionOrder = [...new Set(coreMatches.map((resource) => resource.section).filter(Boolean))];
    if (sectionOrder.length) {
      const unsectioned = coreMatches.filter((resource) => !resource.section);
      coreMegaMenuItems.innerHTML = sectionOrder
        .map((section) => {
          const items = coreMatches.filter((resource) => resource.section === section);
          return `
            <div class="cc-global-mega-section">
              <p class="cc-global-mega-section-title">${section.toUpperCase()}</p>
              <div class="cc-global-mega-section-items">
                ${items.map((resource) => `<a href="${resource.url}" class="cc-global-mega-item">${resource.title}</a>`).join("")}
              </div>
            </div>
          `;
        })
        .join("") + unsectioned.map((resource) => `<a href="${resource.url}" class="cc-global-mega-item">${resource.title}</a>`).join("");
    } else {
      coreMegaMenuItems.innerHTML = coreMatches
        .map((resource) => `<a href="${resource.url}" class="cc-global-mega-item">${resource.title}</a>`)
        .join("");
    }

    if (coreMegaTitle) coreMegaTitle.textContent = activeCore;
    coreMegaMenuItems.querySelectorAll(".cc-global-mega-item, .cc-global-mega-section-title").forEach((item, index) => {
      item.style.setProperty("--cc-i", String(index));
    });
    coreMegaMenu.classList.remove("cc-is-hidden");
    if (isMobileViewport()) {
      // Force a reflow so the slide-in transition runs from off-screen.
      void coreMegaMenu.offsetWidth;
      nav.classList.add("cc-mobile-sub-open");
      coreMegaMenu.scrollTop = 0;
      coreMegaBack?.focus({ preventScroll: true });
    }
  }

  coreMegaBack?.addEventListener("click", (event) => {
    event.stopPropagation();
    const returnTo = coreTopBar.querySelector('button[data-core][aria-expanded="true"]');
    nav.classList.remove("cc-mobile-sub-open");
    window.setTimeout(() => {
      if (!nav.classList.contains("cc-mobile-sub-open")) hideMega();
    }, 380);
    returnTo?.focus({ preventScroll: true });
  });

  coreTopBar.addEventListener("click", (event) => {
    const link = event.target.closest("a.cc-global-nav-link");
    if (link && isMobileViewport()) {
      closeMobileMenu();
      return;
    }

    const tab = event.target.closest("button[data-core]");
    if (!tab) return;

    const isActive = tab.getAttribute("aria-expanded") === "true";
    if (isActive && !isMobileViewport()) {
      hideMega();
      return;
    }

    renderCoreMegaMenu(tab.dataset.core);
    setActiveCoreTab(tab);
  });

  document.addEventListener("click", (event) => {
    const clickedInsideNav = nav.contains(event.target);
    if (!clickedInsideNav) {
      if (isMobileViewport()) {
        closeMobileMenu();
      } else {
        hideMega();
      }
    }
  });

  mobileBackdrop?.addEventListener("click", () => {
    closeMobileMenu();
  });

  coreMegaMenu.addEventListener("click", (event) => {
    if (event.target.closest("a.cc-global-mega-item") && isMobileViewport()) {
      closeMobileMenu();
    }
  });

  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    if (isMobileViewport() && nav.classList.contains("cc-mobile-sub-open")) {
      coreMegaBack?.click();
      return;
    }
    if (isMobileViewport() && nav.classList.contains("cc-mobile-nav-open")) {
      closeMobileMenu();
      mobileToggle?.focus({ preventScroll: true });
      return;
    }
    hideMega();
  });

  window.addEventListener("resize", () => {
    if (!isMobileViewport()) {
      if (nav.classList.contains("cc-mobile-nav-open")) {
        setMobileMenuState(false);
        hideMega();
      }
      nav.classList.remove("cc-mobile-sub-open");
      return;
    }

    const isOpen = mobileToggle?.getAttribute("aria-expanded") === "true";
    if (isOpen) {
      lockBodyScroll();
      return;
    }
    unlockBodyScroll();
  });
})();
