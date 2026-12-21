/**
 * Docs sidebar controller: mounts cached navigation trees, marks the active page,
 * persists manually expanded sections across page navigations, and handles
 * sidebar search and mobile drawer closure.
 */
(function () {
  "use strict";

  var STORAGE_KEY = "docs-sidebar-expanded-sections";
  var CARET_ICON =
    '<svg class="caret-icon" viewBox="0 0 16 16" width="1em" height="1em" aria-hidden="true" focusable="false">' +
    '<path d="M6 4l4 4-4 4" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>' +
    "</svg>";

  function readExpandedIds() {
    try {
      var raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return [];
      var parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      var seen = Object.create(null);
      var ids = [];
      for (var i = 0; i < parsed.length; i++) {
        var id = parsed[i];
        if (typeof id === "string" && id.length > 0 && !seen[id]) {
          seen[id] = true;
          ids.push(id);
        }
      }
      return ids;
    } catch (e) {
      return [];
    }
  }

  function writeExpandedIds(ids) {
    try {
      if (!ids || ids.length === 0) {
        if (typeof localStorage.removeItem === "function") {
          localStorage.removeItem(STORAGE_KEY);
        } else {
          localStorage.setItem(STORAGE_KEY, "[]");
        }
        return;
      }
      localStorage.setItem(STORAGE_KEY, JSON.stringify(ids));
    } catch (e) {
      // Ignore storage errors in restricted or private browsing modes.
    }
  }

  function isToggleableSection(nav, el) {
    if (!nav || !el || el.tagName !== "LI" || !nav.contains(el)) return false;
    if (!el.classList.contains("with-child")) return false;
    if (el.querySelector(":scope > a.tree-root")) return false;
    return !!el.querySelector(":scope > ul");
  }

  function findSectionById(nav, id) {
    if (!nav || typeof id !== "string" || !id) return null;
    var el = document.getElementById(id);
    return isToggleableSection(nav, el) ? el : null;
  }

  function setToggleAriaExpanded(li, expanded) {
    var btn = li.querySelector(":scope > .sidebar-section-flex-wrapper > .sidebar-section-toggle");
    if (btn) {
      btn.setAttribute("aria-expanded", expanded ? "true" : "false");
    }
  }

  function expandSectionEl(li) {
    var ul = li.querySelector(":scope > ul");
    if (!ul) return;
    li.classList.add("active-path");
    ul.querySelectorAll(":scope > li").forEach(function (childLi) {
      childLi.classList.add("show");
    });
    setToggleAriaExpanded(li, true);
  }

  function collapseSectionEl(li) {
    var ul = li.querySelector(":scope > ul");
    li.classList.remove("active-path");
    if (ul) {
      ul.querySelectorAll(":scope > li").forEach(function (childLi) {
        childLi.classList.remove("show");
        childLi.classList.add("collapse");
      });
      $(ul).css("display", "");
    }
    setToggleAriaExpanded(li, false);
  }

  function getAnimationDuration() {
    if (
      window.matchMedia &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    ) {
      return 0;
    }
    return 400;
  }

  function persistSectionToggle(nav, li, isOpening) {
    if (!li || !li.id) return;
    var ids = readExpandedIds();
    var nextMap = Object.create(null);
    var nextIds = [];

    for (var i = 0; i < ids.length; i++) {
      var id = ids[i];
      if (!isOpening && id === li.id) continue;
      if (!nextMap[id]) {
        nextMap[id] = true;
        nextIds.push(id);
      }
    }

    if (isOpening) {
      // Save the toggled section along with any currently expanded ancestor sections
      // (for example, ancestors opened by markActive) so nested branches remain visible
      // after navigating to an unrelated section.
      var ancestorsToAdd = [];
      var cur = li;
      while (cur && nav.contains(cur)) {
        if (
          cur.id &&
          isToggleableSection(nav, cur) &&
          (cur === li || cur.classList.contains("active-path"))
        ) {
          ancestorsToAdd.push(cur.id);
        }
        cur = cur.parentElement && typeof cur.parentElement.closest === "function"
          ? cur.parentElement.closest("li")
          : null;
      }
      for (var j = ancestorsToAdd.length - 1; j >= 0; j--) {
        var ancestorId = ancestorsToAdd[j];
        if (!nextMap[ancestorId]) {
          nextMap[ancestorId] = true;
          nextIds.push(ancestorId);
        }
      }
    }

    writeExpandedIds(nextIds);
  }

  function markActive(nav, activeId) {
    if (!nav || !activeId) return;
    var $nav = $(nav);
    var linkEl = document.getElementById(activeId);
    var $link = linkEl && nav.contains(linkEl) ? $(linkEl) : $();
    $nav.find("a").removeClass("active");
    $nav.find("a > span.td-sidebar-nav-active-item").removeClass("td-sidebar-nav-active-item");
    if ($link.length) {
      $link.addClass("active");
      $link.children("span").addClass("td-sidebar-nav-active-item");
      var $ancestorLis = $link.parents("li").filter(function () {
        return nav.contains(this);
      });
      $ancestorLis.addClass("active-path show");
      $ancestorLis.siblings("li").addClass("show");
    }
    var liEl = document.getElementById(activeId + "-li");
    if (liEl && nav.contains(liEl)) {
      var $li = $(liEl);
      $li.siblings("li").addClass("show");
      if ($li.children("ul").length) {
        $li.addClass("active-path");
      }
      $li.children("ul").children("li").addClass("show");
    }
  }

  function restoreExpandedSections(nav) {
    var ids = readExpandedIds();
    for (var i = 0; i < ids.length; i++) {
      var li = findSectionById(nav, ids[i]);
      if (li) {
        expandSectionEl(li);
      }
    }
  }

  function syncTreeFromStorage(nav, activeId) {
    if (!nav) return;
    var expandedSet = Object.create(null);
    var savedIds = readExpandedIds();
    for (var i = 0; i < savedIds.length; i++) {
      expandedSet[savedIds[i]] = true;
    }

    var sectionLis = nav.querySelectorAll("li.td-sidebar-nav__section.with-child");
    sectionLis.forEach(function (li) {
      if (!isToggleableSection(nav, li)) return;
      if ((li.id && expandedSet[li.id]) || li.getAttribute("data-active-path-initial") === "true") {
        expandSectionEl(li);
      } else {
        collapseSectionEl(li);
      }
    });

    markActive(nav, activeId);
    sectionLis.forEach(function (li) {
      if (!isToggleableSection(nav, li)) return;
      setToggleAriaExpanded(li, li.classList.contains("active-path"));
    });
  }

  function injectToggleButton(nav, li, icon, extraClass) {
    // Only sections that actually have children get a toggle.
    var ul = li.querySelector(":scope > ul");
    var a = li.querySelector(":scope > a.td-sidebar-link");
    if (!a || !ul) return;
    if (li.querySelector(":scope > .sidebar-section-flex-wrapper")) return;

    var initialChildLis = ul.querySelectorAll(":scope > li");
    var isInitiallyOpen =
      li.classList.contains("active-path") ||
      (initialChildLis.length > 0 && initialChildLis[0].classList.contains("show"));

    if (li.id && !ul.id) {
      ul.id = li.id + "-list";
    }

    var btn = document.createElement("button");
    btn.type = "button";
    btn.className = "sidebar-section-toggle " + (extraClass || "");
    btn.setAttribute("aria-label", "Toggle section");
    btn.setAttribute("aria-expanded", isInitiallyOpen ? "true" : "false");
    if (ul.id) {
      btn.setAttribute("aria-controls", ul.id);
    }
    btn.innerHTML = icon;
    btn.onclick = function (e) {
      e.preventDefault();

      var $ul = $(ul);
      var childLis = ul.querySelectorAll(":scope > li");
      var willOpen = !li.classList.contains("active-path");
      var duration = getAnimationDuration();

      if (willOpen) {
        var childrenWereShown = childLis.length > 0 && childLis[0].classList.contains("show");
        if (!childrenWereShown) {
          $ul.hide();
          childLis.forEach(function (childLi) {
            childLi.classList.add("show");
          });
        }
        li.classList.add("active-path");
        btn.setAttribute("aria-expanded", "true");
        persistSectionToggle(nav, li, true);
        $ul.stop(true).slideDown(duration, function () {
          $ul.css("display", "");
        });
      } else {
        li.classList.remove("active-path");
        btn.setAttribute("aria-expanded", "false");
        persistSectionToggle(nav, li, false);
        $ul.stop(true).slideUp(duration, function () {
          childLis.forEach(function (childLi) {
            childLi.classList.remove("show");
            childLi.classList.add("collapse");
          });
          $ul.css("display", "");
        });
      }
    };

    var wrapper = document.createElement("div");
    wrapper.className = "sidebar-section-flex-wrapper";
    a.parentNode.insertBefore(wrapper, a);
    wrapper.appendChild(btn);
    wrapper.appendChild(a);
  }

  function injectToggleButtons(nav) {
    nav.querySelectorAll(".ul-1 > li.with-child").forEach(function (li) {
      injectToggleButton(nav, li, CARET_ICON, "");
    });
    nav.querySelectorAll(".ul-1 ul li.with-child").forEach(function (li) {
      injectToggleButton(nav, li, CARET_ICON, "child-toggle");
    });
  }

  function hideTreeRoot(nav) {
    if (!nav) return;
    var topLis = nav.querySelectorAll(":scope > ul > li");
    for (var i = 0; i < topLis.length; i++) {
      if (topLis[i].querySelector(":scope > a.tree-root, :scope > label > a.tree-root")) {
        topLis[i].classList.add("td-sidebar-root-hidden");
        break;
      }
    }
  }

  function showMenu() {
    var menu = document.getElementById("td-sidebar-menu");
    if (menu) menu.classList.remove("d-none");
  }

  function getSiteRootUrl() {
    var rootLink = document.querySelector("a.navbar-brand, #td-section-nav a.tree-root");
    var href = rootLink ? rootLink.getAttribute("href") : "/";
    return new URL(href || "/", window.location.href);
  }

  function buildSearchUrl(query) {
    var url = new URL("search/", getSiteRootUrl());
    if (query) {
      url.searchParams.set("q", query);
    }
    return url.toString();
  }

  function onTreeReady(nav) {
    if (!nav) return;
    var activeId = nav.getAttribute("data-active-id") || "";
    if (!activeId) {
      nav.querySelectorAll("li.td-sidebar-nav__section.with-child.active-path").forEach(function (li) {
        if (isToggleableSection(nav, li)) {
          li.setAttribute("data-active-path-initial", "true");
        }
      });
    }
    markActive(nav, activeId);
    restoreExpandedSections(nav);
    injectToggleButtons(nav);
    hideTreeRoot(nav);
    showMenu();
    nav.setAttribute("data-tree-ready", "true");
  }

  function onTreeFailed(nav, src, err) {
    // Log the actual failure so a broken fetch doesn't look like a CSS bug,
    // and leave a trace for whoever is debugging the published site.
    console.error("Docs sidebar: could not load the navigation tree from " + src, err);
    var fallback = document.createElement("p");
    fallback.className = "td-sidebar-nav__error";
    fallback.textContent = "The navigation menu could not be loaded. ";
    var link = document.createElement("a");
    link.href = getSiteRootUrl().toString();
    link.textContent = "Go to the docs home";
    fallback.appendChild(link);
    nav.appendChild(fallback);
    showMenu();
  }

  function mountTree() {
    var nav = document.getElementById("td-section-nav");
    if (!nav) return;
    var src = nav.getAttribute("data-sidebar-src");
    if (!src) {
      onTreeReady(nav);
      return;
    }
    // Search must stay usable while the tree downloads.
    showMenu();
    // The URL is fingerprinted, so a cached copy is always the right one.
    // The timeout covers reading the body too, so a stalled download falls back.
    var controller = typeof AbortController === "function" ? new AbortController() : null;
    var timer = controller
      ? setTimeout(function () {
          controller.abort();
        }, 8000)
      : null;
    var fetchOptions = {
      cache: "force-cache",
      credentials: "same-origin",
    };
    if (controller) {
      fetchOptions.signal = controller.signal;
    }
    fetch(src, fetchOptions)
      .then(function (response) {
        if (!response.ok) {
          throw new Error("HTTP " + response.status + " " + response.statusText);
        }
        return response.text();
      })
      .then(function (html) {
        if (timer !== null) clearTimeout(timer);
        nav.insertAdjacentHTML("beforeend", html);
        onTreeReady(nav);
      })
      .catch(function (err) {
        if (timer !== null) clearTimeout(timer);
        onTreeFailed(nav, src, err);
      });
  }

  function closeMobileDrawerIfOpen() {
    if (
      window.matchMedia &&
      window.matchMedia("(max-width: 37.5em)").matches &&
      document.querySelector(".left-container.left-container--active")
    ) {
      var toggle = document.getElementById("toggleBtnSidebarNav");
      if (toggle) toggle.click();
    }
  }

  function wireSearchForm() {
    var $sidebarSearchForm = $("#td-sidebar-menu form.td-sidebar__search");
    var $sidebarSearchInput = $sidebarSearchForm.find('input[name="q"]').first();
    if (!$sidebarSearchForm.length || !$sidebarSearchInput.length) {
      return;
    }

    $sidebarSearchForm.attr("action", buildSearchUrl(""));
    $sidebarSearchForm.attr("method", "get");

    $sidebarSearchInput.attr("id", "sidebar-search-input");
    $sidebarSearchInput.attr("placeholder", "Search...");
    $sidebarSearchInput.attr("aria-label", "Search this site");

    $sidebarSearchForm.on("submit", function (event) {
      var query = ($sidebarSearchInput.val() || "").trim();
      event.preventDefault();

      if (!query) {
        $sidebarSearchInput.focus();
        return;
      }

      closeMobileDrawerIfOpen();
      window.location.assign(buildSearchUrl(query));
    });
  }

  // Close the mobile drawer after a navigation choice. Delegated, so it also
  // covers links mounted after this script runs.
  document.addEventListener("click", function (event) {
    if (
      event.target &&
      typeof event.target.closest === "function" &&
      event.target.closest("#td-sidebar-menu a[href]")
    ) {
      closeMobileDrawerIfOpen();
    }
  });

  window.addEventListener("pageshow", function (event) {
    if (!event.persisted) return;
    var nav = document.getElementById("td-section-nav");
    if (!nav || nav.getAttribute("data-tree-ready") !== "true") return;
    var activeId = nav.getAttribute("data-active-id") || "";
    syncTreeFromStorage(nav, activeId);
  });

  $(function () {
    wireSearchForm();
    mountTree();
  });
})();
