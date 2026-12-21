const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const SIDEBAR_JS = readFileSync(join(__dirname, '../static/js/sidebar.js'), 'utf8');
const STORAGE_KEY = 'docs-sidebar-expanded-sections';

class MockClassList {
  constructor(el) {
    this.el = el;
    this.set = new Set();
  }

  add(...tokens) {
    for (const token of tokens) {
      for (const part of String(token).split(/\s+/)) {
        if (part) this.set.add(part);
      }
    }
  }

  remove(...tokens) {
    for (const token of tokens) {
      for (const part of String(token).split(/\s+/)) {
        if (part) this.set.delete(part);
      }
    }
  }

  contains(token) {
    return this.set.has(token);
  }

  toggle(token, force) {
    if (force === undefined) {
      if (this.set.has(token)) {
        this.set.delete(token);
        return false;
      }
      this.set.add(token);
      return true;
    }
    if (force) {
      this.set.add(token);
      return true;
    }
    this.set.delete(token);
    return false;
  }

  toString() {
    return [...this.set].join(' ');
  }
}

function matchesSimplePart(el, part) {
  if (!el) return false;
  const trimmed = part.trim();
  if (!trimmed) return false;

  // Attribute selector at end or standalone e.g. a[href], input[name="q"]
  const attrRegex = /\[([^=\]]+)(?:="([^"]*)")?\]/g;
  const attrs = [];
  let stripped = trimmed.replace(attrRegex, (_m, name, val) => {
    attrs.push({ name, val });
    return '';
  });

  // Pseudo-classes not supported generally aren't needed beyond tag/id/classes
  const idMatch = stripped.match(/#([A-Za-z0-9_-]+)/);
  if (idMatch) {
    if (el.id !== idMatch[1]) return false;
    stripped = stripped.replace(idMatch[0], '');
  }

  const classMatches = [...stripped.matchAll(/\.([A-Za-z0-9_-]+)/g)];
  for (const m of classMatches) {
    if (!el.classList.contains(m[1])) return false;
  }
  stripped = stripped.replace(/\.[A-Za-z0-9_-]+/g, '');

  if (stripped && stripped !== '*') {
    if (el.tagName !== stripped.toUpperCase()) return false;
  }

  for (const { name, val } of attrs) {
    if (!el.hasAttribute(name)) return false;
    if (val !== undefined && el.getAttribute(name) !== val) return false;
  }

  return true;
}

function matchChainFrom(root, candidate, segments) {
  // Walk right-to-left through segments separated by '>' or ' '
  function step(node, idx) {
    if (!node) return false;
    const { op, part } = segments[idx];
    if (!matchesSimplePart(node, part)) return false;
    if (idx === 0) return true;
    if (op === '>') {
      return step(node.parentElement, idx - 1);
    }
    let anc = node.parentElement;
    while (anc) {
      if (step(anc, idx - 1)) return true;
      anc = anc.parentElement;
    }
    return false;
  }
  if (!root.contains(candidate) || candidate === root) return false;
  return step(candidate, segments.length - 1);
}

function parseSingleSelector(sel) {
  const s = sel.trim();
  const isScoped = s.startsWith(':scope');
  const clean = isScoped ? s.slice(':scope'.length).trim() : s;
  const tokens = clean.match(/(?:>|[^\s>]+)/g) || [];
  const segments = [];
  let pendingOp = isScoped ? '>' : ' ';
  for (const tok of tokens) {
    if (tok === '>') {
      pendingOp = '>';
    } else {
      segments.push({ op: pendingOp, part: tok });
      pendingOp = ' ';
    }
  }
  return { isScoped, segments };
}

class MockElement {
  constructor(tagName, { id = '', classes = [], attrs = {} } = {}) {
    this.tagName = tagName.toUpperCase();
    this.attributes = new Map();
    this.classList = new MockClassList(this);
    this.children = [];
    this.parentElement = null;
    this.parentNode = null;
    this.style = { display: '' };
    this.listeners = new Map();
    this.onclick = null;
    this.textContent = '';
    this.innerHTML = '';
    this._value = '';
    this.focused = false;
    this.clicked = 0;

    if (id) this.id = id;
    if (classes.length) this.classList.add(...classes);
    for (const [k, v] of Object.entries(attrs)) {
      this.setAttribute(k, v);
    }
  }

  get id() {
    return this.attributes.get('id') || '';
  }

  set id(v) {
    this.attributes.set('id', String(v));
  }

  get className() {
    return this.classList.toString();
  }

  set className(v) {
    this.classList.set.clear();
    if (v) this.classList.add(v);
  }

  get value() {
    return this._value;
  }

  set value(v) {
    this._value = String(v);
  }

  getAttribute(name) {
    if (name === 'class') return this.classList.toString();
    return this.attributes.has(name) ? this.attributes.get(name) : null;
  }

  hasAttribute(name) {
    return name === 'class' ? this.classList.set.size > 0 : this.attributes.has(name);
  }

  setAttribute(name, val) {
    if (name === 'class') {
      this.classList.set.clear();
      this.classList.add(val);
      return;
    }
    this.attributes.set(name, String(val));
  }

  appendChild(child) {
    if (child.parentElement && child.parentElement.children) {
      const prevIdx = child.parentElement.children.indexOf(child);
      if (prevIdx !== -1) child.parentElement.children.splice(prevIdx, 1);
    }
    child.parentElement = this;
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  insertBefore(newNode, refNode) {
    if (newNode.parentElement && newNode.parentElement.children) {
      const prevIdx = newNode.parentElement.children.indexOf(newNode);
      if (prevIdx !== -1) newNode.parentElement.children.splice(prevIdx, 1);
    }
    const idx = this.children.indexOf(refNode);
    if (idx === -1) return this.appendChild(newNode);
    newNode.parentElement = this;
    newNode.parentNode = this;
    this.children.splice(idx, 0, newNode);
    return newNode;
  }

  insertAdjacentHTML(_position, _html) {
    if (this._onInsertAdjacentHTML) {
      this._onInsertAdjacentHTML(this, _html);
    }
  }

  contains(other) {
    let cur = other;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentElement;
    }
    return false;
  }

  focus() {
    this.focused = true;
  }

  click() {
    this.clicked += 1;
    let prevented = false;
    const evt = {
      target: this,
      preventDefault() {
        prevented = true;
      },
    };
    if (typeof this.onclick === 'function') {
      this.onclick(evt);
    }
    const clickHandlers = this.listeners.get('click') || [];
    for (const h of clickHandlers) h(evt);
    return { prevented };
  }

  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(fn);
  }

  matches(selector) {
    const alternatives = selector.split(',');
    for (const alt of alternatives) {
      const { segments } = parseSingleSelector(alt);
      if (segments.length === 0) continue;
      const step = (node, idx) => {
        if (!node || !matchesSimplePart(node, segments[idx].part)) return false;
        if (idx === 0) return true;
        if (segments[idx].op === '>') return step(node.parentElement, idx - 1);
        let anc = node.parentElement;
        while (anc) {
          if (step(anc, idx - 1)) return true;
          anc = anc.parentElement;
        }
        return false;
      };
      if (step(this, segments.length - 1)) return true;
    }
    return false;
  }

  closest(selector) {
    let cur = this;
    while (cur) {
      if (cur.matches(selector)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }

  querySelectorAll(selector) {
    const results = [];
    const seen = new Set();
    const alternatives = selector.split(',');

    const walk = (node) => {
      for (const child of node.children) {
        for (const alt of alternatives) {
          const { isScoped, segments } = parseSingleSelector(alt);
          let matched = false;
          if (isScoped) {
            if (segments[0].op === '>' && segments.length >= 1) {
              // For :scope > a > b ... ensure first matched segment is direct child of `this`.
              const rootDirect = child.parentElement === this;
              if (segments.length === 1) {
                matched = rootDirect && matchesSimplePart(child, segments[0].part);
              } else {
                // Walk from child back up, requiring segments[0] lands directly on child of `this`.
                matched = (function check(n, idx) {
                  if (!n || !matchesSimplePart(n, segments[idx].part)) return false;
                  if (idx === 0) return n.parentElement === thisEl;
                  if (segments[idx].op === '>') return check(n.parentElement, idx - 1);
                  let a = n.parentElement;
                  while (a && a !== thisEl) {
                    if (check(a, idx - 1)) return true;
                    a = a.parentElement;
                  }
                  return false;
                })(child, segments.length - 1);
              }
            }
          } else {
            matched = matchChainFrom(this, child, segments);
          }
          if (matched && !seen.has(child)) {
            seen.add(child);
            results.push(child);
            break;
          }
        }
        walk(child);
      }
    };
    const thisEl = this;
    walk(this);
    return results;
  }

  querySelector(selector) {
    return this.querySelectorAll(selector)[0] || null;
  }
}

function el(tag, opts, children = []) {
  const node = new MockElement(tag, opts);
  for (const child of children) node.appendChild(child);
  return node;
}

function createDocTree({
  activeId = 'm-tasks-install',
  cached = true,
  preExpandedSectionIds = [],
  includeTreeImmediately = true,
  src = null,
} = {}) {
  const docRoot = el('div');

  const brand = el('a', { classes: ['navbar-brand'], attrs: { href: '/docs/' } });
  const navAttrs = { id: 'td-section-nav' };
  if (activeId) navAttrs['data-active-id'] = activeId;
  if (src) navAttrs['data-sidebar-src'] = src;

  const isOpen = (id) => preExpandedSectionIds.includes(id);
  const liClass = (id, depth, hasChildren) => {
    const base = ['td-sidebar-nav__section-title', 'td-sidebar-nav__section'];
    base.push(hasChildren ? 'with-child' : 'without-child');
    if (isOpen(id)) {
      base.push('active-path');
    } else if (depth >= 2 && !preExpandedSectionIds.includes('__parent_of_' + id)) {
      base.push('collapse');
    }
    return base;
  };

  function buildUlTree() {
    return el('ul', { classes: ['td-sidebar-nav__section', 'ul-0'] }, [
      el('li', { id: 'm--li', classes: ['td-sidebar-nav__section-title', 'td-sidebar-nav__section', 'with-child'] }, [
        el('a', { id: 'm-', classes: ['td-sidebar-link', 'td-sidebar-link__section', 'tree-root'], attrs: { href: '/' } }, [
          el('span'),
        ]),
        el('ul', { classes: ['ul-1'] }, [
          // Section 1: Concepts (with nested Architecture -> MeshSync + Guides leaf)
          el('li', { id: 'm-concepts-li', classes: liClass('m-concepts-li', 1, true) }, [
            el('a', { id: 'm-concepts', classes: ['td-sidebar-link', 'td-sidebar-link__section'], attrs: { href: '/concepts/' } }, [
              el('span'),
            ]),
            el('ul', { classes: ['ul-2', 'foldable'] }, [
              el('li', { id: 'm-concepts-architecture-li', classes: liClass('m-concepts-architecture-li', 2, true) }, [
                el('a', { id: 'm-concepts-architecture', classes: ['td-sidebar-link', 'td-sidebar-link__section'], attrs: { href: '/concepts/architecture/' } }, [
                  el('span'),
                ]),
                el('ul', { classes: ['ul-3', 'foldable'] }, [
                  el('li', { id: 'm-concepts-architecture-meshsync-li', classes: ['td-sidebar-nav__section-title', 'td-sidebar-nav__section', 'without-child', 'collapse'] }, [
                    el('a', { id: 'm-concepts-architecture-meshsync', classes: ['td-sidebar-link', 'td-sidebar-link__page'], attrs: { href: '/concepts/architecture/meshsync/' } }, [
                      el('span'),
                    ]),
                  ]),
                ]),
              ]),
              el('li', { id: 'm-concepts-overview-li', classes: ['td-sidebar-nav__section-title', 'td-sidebar-nav__section', 'without-child', 'collapse'] }, [
                el('a', { id: 'm-concepts-overview', classes: ['td-sidebar-link', 'td-sidebar-link__page'], attrs: { href: '/concepts/overview/' } }, [
                  el('span'),
                ]),
              ]),
            ]),
          ]),
          // Section 2: Installation
          el('li', { id: 'm-installation-li', classes: liClass('m-installation-li', 1, true) }, [
            el('a', { id: 'm-installation', classes: ['td-sidebar-link', 'td-sidebar-link__section'], attrs: { href: '/installation/' } }, [
              el('span'),
            ]),
            el('ul', { classes: ['ul-2', 'foldable'] }, [
              el('li', { id: 'm-installation-quickstart-li', classes: ['td-sidebar-nav__section-title', 'td-sidebar-nav__section', 'without-child', 'collapse'] }, [
                el('a', { id: 'm-installation-quickstart', classes: ['td-sidebar-link', 'td-sidebar-link__page'], attrs: { href: '/installation/quickstart/' } }, [
                  el('span'),
                ]),
              ]),
            ]),
          ]),
          // Section 3: Tasks
          el('li', { id: 'm-tasks-li', classes: liClass('m-tasks-li', 1, true) }, [
            el('a', { id: 'm-tasks', classes: ['td-sidebar-link', 'td-sidebar-link__section'], attrs: { href: '/tasks/' } }, [
              el('span'),
            ]),
            el('ul', { classes: ['ul-2', 'foldable'] }, [
              el('li', { id: 'm-tasks-install-li', classes: liClass('m-tasks-install-li', 2, false) }, [
                el('a', { id: 'm-tasks-install', classes: ['td-sidebar-link', 'td-sidebar-link__page'], attrs: { href: '/tasks/install/' } }, [
                  el('span'),
                ]),
              ]),
              el('li', { id: 'm-tasks-upgrade-li', classes: ['td-sidebar-nav__section-title', 'td-sidebar-nav__section', 'without-child', 'collapse'] }, [
                el('a', { id: 'm-tasks-upgrade', classes: ['td-sidebar-link', 'td-sidebar-link__page'], attrs: { href: '/tasks/upgrade/' } }, [
                  el('span'),
                ]),
              ]),
            ]),
          ]),
        ]),
      ]),
    ]);
  }

  const nav = el('nav', {
    id: 'td-section-nav',
    classes: ['td-sidebar-nav', 'collapse'],
    attrs: navAttrs,
  });

  if (includeTreeImmediately) {
    nav.appendChild(buildUlTree());
  } else {
    nav._onInsertAdjacentHTML = () => {
      nav.appendChild(buildUlTree());
    };
  }

  const searchInput = el('input', { attrs: { name: 'q', type: 'search' } });
  const searchForm = el('form', { classes: ['td-sidebar__search'] }, [searchInput]);
  const menuClasses = cached ? ['td-sidebar__inner', 'd-none'] : ['td-sidebar__inner'];
  const menu = el('div', { id: 'td-sidebar-menu', classes: menuClasses }, [searchForm, nav]);

  const toggleBtn = el('button', { id: 'toggleBtnSidebarNav', classes: ['nav-toggle-btn--document'] });
  const leftContainer = el('div', { classes: ['left-container', 'left-container--active'] }, [
    menu,
    toggleBtn,
  ]);

  toggleBtn.onclick = () => {
    leftContainer.classList.toggle('left-container--active');
  };

  docRoot.appendChild(brand);
  docRoot.appendChild(leftContainer);

  return { docRoot, leftContainer, menu, nav, toggleBtn, searchForm, searchInput };
}

function createJQuery(docRoot, { deferAnimations = false } = {}) {
  const pendingAnimations = [];

  class JQ {
    constructor(nodes) {
      this.nodes = nodes;
      this.length = nodes.length;
    }

    find(selector) {
      const found = [];
      const seen = new Set();
      for (const n of this.nodes) {
        if (selector.startsWith('#') && !/[ >.]/.test(selector)) {
          const id = selector.slice(1);
          const all = n.querySelectorAll('*');
          for (const candidate of all) {
            if (candidate.id === id && !seen.has(candidate)) {
              seen.add(candidate);
              found.push(candidate);
            }
          }
        } else {
          for (const candidate of n.querySelectorAll(selector)) {
            if (!seen.has(candidate)) {
              seen.add(candidate);
              found.push(candidate);
            }
          }
        }
      }
      return new JQ(found);
    }

    children(selector) {
      const res = [];
      const seen = new Set();
      for (const n of this.nodes) {
        for (const c of n.children) {
          if ((!selector || c.matches(selector)) && !seen.has(c)) {
            seen.add(c);
            res.push(c);
          }
        }
      }
      return new JQ(res);
    }

    parents(selector) {
      const res = [];
      const seen = new Set();
      for (const n of this.nodes) {
        let cur = n.parentElement;
        while (cur) {
          if ((!selector || cur.matches(selector)) && !seen.has(cur)) {
            seen.add(cur);
            res.push(cur);
          }
          cur = cur.parentElement;
        }
      }
      return new JQ(res);
    }

    siblings(selector) {
      const res = [];
      const seen = new Set();
      for (const n of this.nodes) {
        if (!n.parentElement) continue;
        for (const c of n.parentElement.children) {
          if (c !== n && (!selector || c.matches(selector)) && !seen.has(c)) {
            seen.add(c);
            res.push(c);
          }
        }
      }
      return new JQ(res);
    }

    filter(fn) {
      return new JQ(this.nodes.filter((n, idx) => fn.call(n, idx, n)));
    }

    first() {
      return new JQ(this.nodes.length ? [this.nodes[0]] : []);
    }

    addClass(cls) {
      for (const n of this.nodes) n.classList.add(cls);
      return this;
    }

    removeClass(cls) {
      for (const n of this.nodes) n.classList.remove(cls);
      return this;
    }

    attr(name, value) {
      if (value === undefined) return this.nodes[0] ? this.nodes[0].getAttribute(name) : undefined;
      for (const n of this.nodes) n.setAttribute(name, value);
      return this;
    }

    val(value) {
      if (value === undefined) return this.nodes[0] ? this.nodes[0].value : '';
      for (const n of this.nodes) n.value = value;
      return this;
    }

    focus() {
      if (this.nodes[0]) this.nodes[0].focus();
      return this;
    }

    on(event, fn) {
      for (const n of this.nodes) n.addEventListener(event, fn);
      return this;
    }

    hide() {
      for (const n of this.nodes) n.style.display = 'none';
      return this;
    }

    css(prop, val) {
      if (val === undefined) return this.nodes[0] ? this.nodes[0].style[prop] || '' : '';
      for (const n of this.nodes) n.style[prop] = val;
      return this;
    }

    stop() {
      pendingAnimations.length = 0;
      return this;
    }

    slideDown(_duration, cb) {
      for (const n of this.nodes) n.style.display = 'block';
      if (typeof cb === 'function') {
        if (deferAnimations) pendingAnimations.push(() => cb.call(this.nodes[0]));
        else cb.call(this.nodes[0]);
      }
      return this;
    }

    slideUp(_duration, cb) {
      for (const n of this.nodes) n.style.display = 'none';
      if (typeof cb === 'function') {
        if (deferAnimations) pendingAnimations.push(() => cb.call(this.nodes[0]));
        else cb.call(this.nodes[0]);
      }
      return this;
    }
  }

  const readyQueue = [];
  function jQuery(input) {
    if (typeof input === 'function') {
      readyQueue.push(input);
      return;
    }
    if (!input) return new JQ([]);
    if (typeof input === 'string') {
      if (input.startsWith('#') && !/[ >.]/.test(input)) {
        const el = docRoot.querySelectorAll('*').find((node) => node.id === input.slice(1));
        return new JQ(el ? [el] : []);
      }
      return new JQ(docRoot.querySelectorAll(input));
    }
    if (input instanceof MockElement) return new JQ([input]);
    return new JQ([]);
  }

  return {
    jQuery,
    flushReady() {
      for (const fn of readyQueue) fn();
    },
    flushAnimations() {
      while (pendingAnimations.length) {
        pendingAnimations.shift()();
      }
    },
  };
}

function mountPage({
  storageMap = new Map(),
  throwingStorage = false,
  mobile = false,
  reducedMotion = false,
  activeId = 'm-tasks-install',
  cached = true,
  preExpandedSectionIds = [],
  includeTreeImmediately = true,
  src = null,
  fetchHtml = '<ul>mock</ul>',
  deferAnimations = false,
} = {}) {
  const tree = createDocTree({
    activeId,
    cached,
    preExpandedSectionIds,
    includeTreeImmediately,
    src,
  });

  const jq = createJQuery(tree.docRoot, { deferAnimations });
  const docListeners = new Map();
  const winListeners = new Map();
  const assignedUrls = [];

  const localStorage = throwingStorage
    ? {
        getItem() {
          throw new Error('SecurityError');
        },
        setItem() {
          throw new Error('SecurityError');
        },
        removeItem() {
          throw new Error('SecurityError');
        },
      }
    : {
        getItem(k) {
          return storageMap.has(k) ? storageMap.get(k) : null;
        },
        setItem(k, v) {
          storageMap.set(k, String(v));
        },
        removeItem(k) {
          storageMap.delete(k);
        },
      };

  const findById = (root, id) => {
    if (root.id === id) return root;
    for (const child of root.children) {
      const hit = findById(child, id);
      if (hit) return hit;
    }
    return null;
  };

  const documentObj = {
    getElementById(id) {
      return findById(tree.docRoot, id);
    },
    querySelector(sel) {
      return tree.docRoot.querySelector(sel);
    },
    querySelectorAll(sel) {
      return tree.docRoot.querySelectorAll(sel);
    },
    createElement(tag) {
      return new MockElement(tag);
    },
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    },
    dispatchClick(target) {
      const evt = {
        target,
        preventDefault() {},
      };
      for (const fn of docListeners.get('click') || []) fn(evt);
    },
  };

  const windowObj = {
    location: {
      href: 'https://docs.meshery.io/tasks/install/',
      assign(url) {
        assignedUrls.push(url);
      },
    },
    matchMedia(query) {
      if (query.includes('37.5em')) return { matches: mobile };
      if (query.includes('prefers-reduced-motion')) return { matches: reducedMotion };
      return { matches: false };
    },
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push(fn);
    },
    dispatchPageShow(persisted = true) {
      const evt = { persisted };
      for (const fn of winListeners.get('pageshow') || []) fn(evt);
    },
  };

  const fetchCalls = [];
  const context = {
    $: jq.jQuery,
    jQuery: jq.jQuery,
    document: documentObj,
    window: windowObj,
    localStorage,
    URL,
    AbortController,
    setTimeout,
    clearTimeout,
    console: { error() {} },
    fetch(url, opts) {
      fetchCalls.push({ url, opts });
      return Promise.resolve({
        ok: true,
        status: 200,
        statusText: 'OK',
        text: () => Promise.resolve(fetchHtml),
      });
    },
  };

  vm.runInNewContext(SIDEBAR_JS, context);
  jq.flushReady();

  return {
    ...tree,
    document: documentObj,
    window: windowObj,
    storageMap,
    assignedUrls,
    fetchCalls,
    flushAnimations: jq.flushAnimations,
    toggleBtnFor(liId) {
      const li = documentObj.getElementById(liId);
      assert.ok(li, `Expected section ${liId}`);
      const btn = li.querySelector(':scope > .sidebar-section-flex-wrapper > .sidebar-section-toggle');
      assert.ok(btn, `Expected toggle button in ${liId}`);
      return btn;
    },
    isSectionExpanded(liId) {
      const li = documentObj.getElementById(liId);
      const ul = li.querySelector(':scope > ul');
      const btn = li.querySelector(':scope > .sidebar-section-flex-wrapper > .sidebar-section-toggle');
      const childrenShown = ul.children.every((c) => c.classList.contains('show'));
      return (
        li.classList.contains('active-path') &&
        childrenShown &&
        btn.getAttribute('aria-expanded') === 'true'
      );
    },
    isSectionCollapsed(liId) {
      const li = documentObj.getElementById(liId);
      const ul = li.querySelector(':scope > ul');
      const btn = li.querySelector(':scope > .sidebar-section-flex-wrapper > .sidebar-section-toggle');
      const childrenHidden = ul.children.every((c) => !c.classList.contains('show'));
      return (
        !li.classList.contains('active-path') &&
        childrenHidden &&
        btn.getAttribute('aria-expanded') === 'false'
      );
    },
  };
}

test('expanded sidebar groups stay expanded after navigating to another section', () => {
  const storageMap = new Map();

  // Page 1: User starts on /tasks/install/, expands Concepts.
  const page1 = mountPage({ storageMap, activeId: 'm-tasks-install' });
  assert.ok(page1.isSectionExpanded('m-tasks-li'));
  assert.ok(page1.isSectionCollapsed('m-concepts-li'));
  assert.ok(page1.isSectionCollapsed('m-installation-li'));

  page1.toggleBtnFor('m-concepts-li').click();
  assert.ok(page1.isSectionExpanded('m-concepts-li'));

  // Page 2: Navigate to /installation/quickstart/.
  const page2 = mountPage({ storageMap, activeId: 'm-installation-quickstart' });
  assert.ok(page2.isSectionExpanded('m-concepts-li'), 'Concepts must stay expanded across navigation');
  assert.ok(page2.isSectionExpanded('m-installation-li'), 'New active section must expand');
  assert.ok(page2.isSectionCollapsed('m-concepts-architecture-li'), 'Unexpanded nested child stays collapsed');
  assert.ok(page2.isSectionCollapsed('m-tasks-li'), 'Previous auto-active section should not stay stuck open');
});

test('navigating preserves multiple unrelated open sections including nested subsections', () => {
  const storageMap = new Map();

  // Page 1: /concepts/overview/ (Concepts already open via markActive).
  // User expands nested Architecture subsection AND unrelated Installation section.
  const page1 = mountPage({ storageMap, activeId: 'm-concepts-overview' });
  page1.toggleBtnFor('m-concepts-architecture-li').click();
  page1.toggleBtnFor('m-installation-li').click();

  assert.ok(page1.isSectionExpanded('m-concepts-li'));
  assert.ok(page1.isSectionExpanded('m-concepts-architecture-li'));
  assert.ok(page1.isSectionExpanded('m-installation-li'));

  // Page 2: Navigate to /tasks/install/.
  const page2 = mountPage({ storageMap, activeId: 'm-tasks-install' });
  assert.ok(page2.isSectionExpanded('m-concepts-li'), 'Open ancestor of saved nested subsection stays expanded');
  assert.ok(page2.isSectionExpanded('m-concepts-architecture-li'), 'Saved nested subsection stays expanded');
  assert.ok(page2.isSectionExpanded('m-installation-li'), 'Unrelated open section stays expanded');
  assert.ok(page2.isSectionExpanded('m-tasks-li'), 'Current active section stays expanded');
});

test('explicitly collapsing a section persists across subsequent navigations', () => {
  const storageMap = new Map();

  const page1 = mountPage({ storageMap, activeId: 'm-tasks-install' });
  page1.toggleBtnFor('m-concepts-li').click();
  page1.toggleBtnFor('m-installation-li').click();

  // Navigate to /installation/quickstart/, then collapse Concepts and Installation.
  const page2 = mountPage({ storageMap, activeId: 'm-installation-quickstart' });
  page2.toggleBtnFor('m-concepts-li').click();
  page2.toggleBtnFor('m-installation-li').click();

  assert.ok(page2.isSectionCollapsed('m-concepts-li'));
  assert.ok(page2.isSectionCollapsed('m-installation-li'));

  // Navigate to /tasks/install/: collapsed sections remain collapsed.
  const page3 = mountPage({ storageMap, activeId: 'm-tasks-install' });
  assert.ok(page3.isSectionCollapsed('m-concepts-li'));
  assert.ok(page3.isSectionCollapsed('m-installation-li'));
  assert.ok(page3.isSectionExpanded('m-tasks-li'));
});

test('collapsing parent keeps child section remembered without forcing parent open', () => {
  const storageMap = new Map();

  const page1 = mountPage({ storageMap, activeId: 'm-tasks-install' });
  page1.toggleBtnFor('m-concepts-li').click();
  page1.toggleBtnFor('m-concepts-architecture-li').click();
  // Collapse Concepts parent cleanly.
  page1.toggleBtnFor('m-concepts-li').click();

  const page2 = mountPage({ storageMap, activeId: 'm-tasks-install' });
  const conceptsLi = page2.document.getElementById('m-concepts-li');
  assert.ok(!conceptsLi.classList.contains('active-path'));
  const archLi = page2.document.getElementById('m-concepts-architecture-li');
  assert.ok(!archLi.classList.contains('show'), 'Parent stayed collapsed so nested child remains hidden');

  // Re-expanding Concepts shows Architecture already expanded inside it.
  page2.toggleBtnFor('m-concepts-li').click();
  assert.ok(page2.isSectionExpanded('m-concepts-li'));
  assert.ok(page2.isSectionExpanded('m-concepts-architecture-li'));
});

test('desktop and mobile behavior remain consistent across navigation', () => {
  const storageMap = new Map();

  // Desktop: clicking link does NOT close left-container drawer, section state persists.
  const desktopPage = mountPage({ storageMap, mobile: false, activeId: 'm-tasks-install' });
  desktopPage.toggleBtnFor('m-concepts-li').click();
  const targetLinkDesktop = desktopPage.document.getElementById('m-installation-quickstart');
  desktopPage.document.dispatchClick(targetLinkDesktop);
  assert.ok(desktopPage.leftContainer.classList.contains('left-container--active'));

  // Switch to mobile viewport on destination page.
  const mobilePage = mountPage({ storageMap, mobile: true, activeId: 'm-installation-quickstart' });
  assert.ok(mobilePage.isSectionExpanded('m-concepts-li'), 'Desktop expansion persists on mobile');
  assert.ok(mobilePage.isSectionExpanded('m-installation-li'));

  // Clicking a chevron toggle on mobile does NOT close the mobile drawer.
  const conceptBtn = mobilePage.toggleBtnFor('m-concepts-li');
  mobilePage.document.dispatchClick(conceptBtn);
  conceptBtn.click(); // Collapse Concepts
  assert.ok(mobilePage.leftContainer.classList.contains('left-container--active'));

  // Expand Installation sibling section via chevron, then click a link -> drawer closes, state persists.
  mobilePage.toggleBtnFor('m-concepts-li').click();
  const targetLinkMobile = mobilePage.document.getElementById('m-tasks-install');
  mobilePage.document.dispatchClick(targetLinkMobile);
  assert.ok(!mobilePage.leftContainer.classList.contains('left-container--active'));

  // Re-navigate back to desktop: state reflects latest toggle accurately.
  const desktopNext = mountPage({ storageMap, mobile: false, activeId: 'm-tasks-install' });
  assert.ok(desktopNext.isSectionExpanded('m-concepts-li'));
});

test('works with async fetched sidebar tree (data-sidebar-src) and uncached mode', async () => {
  const storageMap = new Map([[STORAGE_KEY, JSON.stringify(['m-concepts-li'])]]);

  // Async mount (cached sidebar tree fetched over network).
  const asyncPage = mountPage({
    storageMap,
    activeId: 'm-tasks-install',
    includeTreeImmediately: false,
    src: '/sidebar/nav-1234.html',
  });
  assert.equal(asyncPage.fetchCalls.length, 1);
  // Wait for fetch promise microtasks to flush.
  await new Promise((resolve) => setImmediate(resolve));

  assert.ok(!asyncPage.menu.classList.contains('d-none'));
  assert.ok(asyncPage.isSectionExpanded('m-concepts-li'));
  assert.ok(asyncPage.isSectionExpanded('m-tasks-li'));

  // Uncached mode (data-active-id omitted, Hugo pre-rendered active-path on Installation).
  const uncachedPage = mountPage({
    storageMap,
    cached: false,
    activeId: '',
    preExpandedSectionIds: ['m-installation-li'],
  });
  assert.ok(uncachedPage.isSectionExpanded('m-concepts-li'));
  assert.equal(
    uncachedPage.toggleBtnFor('m-installation-li').getAttribute('aria-expanded'),
    'true'
  );
  // Collapsing server-rendered active section without .collapse works smoothly on first click.
  uncachedPage.toggleBtnFor('m-installation-li').click();
  assert.ok(uncachedPage.isSectionCollapsed('m-installation-li'));
});

test('recovers cleanly from corrupt localStorage, throwing storage, stale IDs, and rapid toggles', () => {
  // Corrupt JSON & non-existent / unsafe IDs.
  const corruptMap = new Map([[STORAGE_KEY, '{bad-json']]);
  const recovered = mountPage({ storageMap: corruptMap, activeId: 'm-tasks-install' });
  assert.ok(recovered.isSectionExpanded('m-tasks-li'));
  assert.ok(recovered.isSectionCollapsed('m-concepts-li'));

  // Selector-unsafe IDs and tree-root ID must be ignored safely.
  const badIdMap = new Map([[STORAGE_KEY, JSON.stringify(['m--li', 'foo[bar=1]', 'does-not-exist', 42, 'm-concepts-li'])]]);
  const sanitized = mountPage({ storageMap: badIdMap, activeId: 'm-nonexistent' });
  assert.ok(sanitized.isSectionExpanded('m-concepts-li'));
  const rootLi = sanitized.document.getElementById('m--li');
  assert.ok(!rootLi.classList.contains('active-path'), 'Tree root ID in storage must be ignored');
  assert.equal(rootLi.querySelector(':scope > .sidebar-section-flex-wrapper'), null);

  // Throwing localStorage must not break toggle interactivity.
  const restricted = mountPage({ throwingStorage: true, activeId: 'm-tasks-install' });
  restricted.toggleBtnFor('m-concepts-li').click();
  assert.ok(restricted.isSectionExpanded('m-concepts-li'));
  restricted.toggleBtnFor('m-concepts-li').click();
  assert.ok(restricted.isSectionCollapsed('m-concepts-li'));

  // Rapid open -> close -> open before slideUp animation finishes leaves section expanded.
  const rapidMap = new Map();
  const rapid = mountPage({ storageMap: rapidMap, activeId: 'm-tasks-install', deferAnimations: true });
  const btn = rapid.toggleBtnFor('m-concepts-li');
  btn.click(); // open
  btn.click(); // close while still animating
  btn.click(); // re-open BEFORE slideUp callback runs!
  rapid.flushAnimations();
  assert.ok(rapid.isSectionExpanded('m-concepts-li'));
  assert.deepEqual(JSON.parse(rapidMap.get(STORAGE_KEY)), ['m-concepts-li']);
});

test('pageshow bfcache restore synchronizes expanded sections with storage', () => {
  const storageMap = new Map();

  // User opens Concepts on Page 1.
  const page1 = mountPage({ storageMap, activeId: 'm-tasks-install' });
  page1.toggleBtnFor('m-concepts-li').click();

  // Navigate to Page 2, collapse Concepts and expand Installation.
  const page2 = mountPage({ storageMap, activeId: 'm-tasks-upgrade' });
  page2.toggleBtnFor('m-concepts-li').click();
  page2.toggleBtnFor('m-installation-li').click();

  // Back button restores Page 1 from bfcache (pageshow persisted = true).
  page1.window.dispatchPageShow(true);
  assert.ok(page1.isSectionCollapsed('m-concepts-li'), 'Collapsed on Page 2 must sync on Back');
  assert.ok(page1.isSectionExpanded('m-installation-li'), 'Expanded on Page 2 must sync on Back');
  assert.ok(page1.isSectionExpanded('m-tasks-li'), 'Page 1 active section stays open on Back');
});

test('section toggle buttons include accessible button attributes and aria-controls', () => {
  const page = mountPage({ activeId: 'm-tasks-install' });
  const conceptsBtn = page.toggleBtnFor('m-concepts-li');
  assert.equal(conceptsBtn.type, 'button');
  assert.equal(conceptsBtn.getAttribute('aria-label'), 'Toggle section');
  assert.equal(conceptsBtn.getAttribute('aria-expanded'), 'false');
  assert.equal(conceptsBtn.getAttribute('aria-controls'), 'm-concepts-li-list');

  const tasksBtn = page.toggleBtnFor('m-tasks-li');
  assert.equal(tasksBtn.getAttribute('aria-expanded'), 'true');
  assert.equal(tasksBtn.getAttribute('aria-controls'), 'm-tasks-li-list');
  assert.ok(page.document.getElementById('m--li').classList.contains('td-sidebar-root-hidden'));
});

test('navigating directly to a section index page expands it without losing unrelated open sections', () => {
  const storageMap = new Map();

  const page1 = mountPage({ storageMap, activeId: 'm-tasks-install' });
  page1.toggleBtnFor('m-installation-li').click();

  // Navigate directly to the Concepts section landing page (activeId = 'm-concepts').
  const page2 = mountPage({ storageMap, activeId: 'm-concepts' });
  assert.ok(page2.isSectionExpanded('m-concepts-li'), 'Active section index must expand');
  assert.ok(page2.isSectionExpanded('m-installation-li'), 'Unrelated open section must remain open');
  assert.ok(page2.isSectionCollapsed('m-tasks-li'));
});
