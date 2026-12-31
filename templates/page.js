/* The page's script: inlined into the page by the template service. Whole-line comments only (the build drops them). */
(function () {
  'use strict';

  var data = JSON.parse(document.getElementById('page-data').textContent);

  /* An element with text and attributes: never innerHTML, so nothing from the server is parsed as markup */
  function el(tag, text, attributes) {
    var node = document.createElement(tag);
    if (text !== undefined && text !== null) {
      node.textContent = String(text);
    }
    Object.keys(attributes || {}).forEach(function (name) {
      node.setAttribute(name, attributes[name]);
    });
    return node;
  }

  /* A message in a status line, as a notice: plain, or 'good', 'warn' or 'bad' (a refusal or failure) */
  function say(target, message, kind) {
    target.textContent = message;
    target.className = message ? 'note' + (kind ? ' ' + kind : '') : '';
  }

  /* A badge: a short state or kind, plain, or 'good', 'warn' or 'bad' */
  function badge(text, kind) {
    return el('span', text, { class: 'badge' + (kind ? ' ' + kind : '') });
  }

  /* A cell holding a node, or nothing (an empty cell is left out on a phone) */
  function cellOf(node) {
    var cell = el('td');
    if (node) {
      cell.appendChild(node);
    }
    return cell;
  }

  /* An email's cell: it may wrap after the @, so a long one doesn't push the table past its panel */
  function emailCell(email) {
    var cell = el('td');
    String(email || '').split(/(?<=@)/).forEach(function (part, i) {
      if (i) {
        cell.appendChild(el('wbr'));
      }
      cell.appendChild(document.createTextNode(part));
    });
    return cell;
  }

  /* Mark a form's submit button busy while its request runs, so it isn't sent twice */
  function busy(form, isBusy) {
    var button = form.querySelector('button[type="submit"]');
    button.disabled = isBusy;
    button.setAttribute('aria-busy', isBusy ? 'true' : 'false');
  }

  /* A call to the page's own /api routes: the JSON answer, or an Error with the refusal's message. A signal can end it */
  async function call(method, path, body, signal) {
    var response = await fetch(path, {
      method: method,
      headers: body ? { 'Content-Type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined,
      signal: signal,
      credentials: 'same-origin'
    });
    var json = await response.json().catch(function () { return {}; });
    if (!response.ok) {
      throw new Error(json.message || ('HTTP ' + response.status));
    }
    return json;
  }

  function when(iso) {
    return iso ? new Date(iso).toLocaleString() : '';
  }

  /* A table body holding one row: a message across every column */
  function message(tbody, columns, text, isError) {
    tbody.replaceChildren();
    var row = el('tr');
    row.appendChild(el('td', text, { colspan: String(columns), class: isError ? 'empty error' : 'empty' }));
    tbody.appendChild(row);
  }

  /*
   * On a phone each table row is a block (page.css), so every cell takes its column's heading as a label: now for the
   * rows there are, and again whenever a table's rows change. A message row (one cell across) and a cell under an
   * empty heading (its buttons) take none.
   */
  function labelCells(table) {
    var headings = Array.prototype.map.call(table.querySelectorAll('thead th'), function (th) { return th.textContent.trim(); });
    Array.prototype.forEach.call(table.querySelectorAll('tbody tr'), function (row) {
      if (row.querySelector('td[colspan]')) {
        return;
      }
      Array.prototype.forEach.call(row.children, function (cell, i) {
        if (headings[i]) {
          cell.setAttribute('data-label', headings[i]);
        }
      });
    });
  }
  Array.prototype.forEach.call(document.querySelectorAll('table.assignments'), function (table) {
    labelCells(table);
    var body = table.querySelector('tbody');
    if (body) {
      new MutationObserver(function () { labelCells(table); }).observe(body, { childList: true });
    }
  });

  /* Tabs: the one named by the address's #, else the first. onShow[id], if any, runs each time its tab is shown. */
  var buttons = Array.prototype.slice.call(document.querySelectorAll('.tabs button'));
  var onShow = {};
  if (data.guides) {
    onShow.role = guidesTab();
  }
  if (data.showcase) {
    onShow.api = apiTab();
  }
  /* On a narrow screen the tabs are a menu (templates/page.css): open or close it */
  var side = document.querySelector('.side');
  var menu = document.getElementById('menu');
  function openMenu(open) {
    side.classList.toggle('open', open);
    menu.setAttribute('aria-expanded', open ? 'true' : 'false');
  }
  function showTab(id) {
    buttons.forEach(function (button) {
      var selected = button.getAttribute('data-tab') === id;
      button.setAttribute('aria-selected', selected ? 'true' : 'false');
      if (selected) {
        document.getElementById('menu-current').textContent = button.textContent.trim();
      }
      var panel = document.getElementById('tab-' + button.getAttribute('data-tab'));
      if (panel) {
        panel.hidden = !selected;
      }
    });
    if (onShow[id]) {
      onShow[id]();
    }
  }
  if (buttons.length) {
    buttons.forEach(function (button) {
      button.addEventListener('click', function () {
        var id = button.getAttribute('data-tab');
        history.replaceState(null, '', '#' + id);
        showTab(id);
        if (side.classList.contains('open')) {
          openMenu(false);
          menu.focus();
          window.scrollTo(0, 0);
        }
      });
    });
    menu.addEventListener('click', function () { openMenu(!side.classList.contains('open')); });
    document.addEventListener('click', function (event) {
      if (!side.contains(event.target)) {
        openMenu(false);
      }
    });
    document.addEventListener('keydown', function (event) {
      if (event.key === 'Escape' && side.classList.contains('open')) {
        openMenu(false);
        menu.focus();
      }
    });
    var wanted = location.hash.replace('#', '');
    var known = buttons.some(function (button) { return button.getAttribute('data-tab') === wanted; });
    showTab(known ? wanted : buttons[0].getAttribute('data-tab'));
  }

  if (data.showcase) {
    showcaseTab();
  }
  if (data.tokens) {
    tokensTab();
  }
  if (data.admin) {
    adminTab();
  }
  if (data.audit) {
    auditView();
  }

  /*
   * Your role: the guides arrive as HTML, converted at build time, and their diagrams as Mermaid source in
   * <pre class="mermaid">, which Mermaid.js draws here. Mermaid is loaded only when the tab is first shown (it's large,
   * and most visits don't need it), and a guide's diagrams are drawn when the guide is shown: Mermaid measures text and
   * shapes, which it can't do in a hidden element. Adapted from pi-status's public/js/guides.js.
   * Answers what to do each time the tab is shown.
   */
  function guidesTab() {
    var MERMAID_URL = 'https://cdn.jsdelivr.net/npm/mermaid@11.4.1/dist/mermaid.min.js';
    var root = document.getElementById('tab-role');
    var guideButtons = Array.prototype.slice.call(root.querySelectorAll('.guide-tabs button'));
    var loading;

    function loadMermaid() {
      if (!loading) {
        loading = new Promise(function (resolve, reject) {
          if (window.mermaid) {
            resolve(window.mermaid);
            return;
          }
          var script = document.createElement('script');
          script.src = MERMAID_URL;
          script.onload = function () {
            window.mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', theme: 'neutral' });
            resolve(window.mermaid);
          };
          script.onerror = function () {
            loading = undefined;
            reject(new Error('Mermaid could not be loaded from ' + MERMAID_URL));
          };
          document.head.appendChild(script);
        });
      }
      return loading;
    }

    /* Draw a guide's diagrams not drawn yet; a diagram that can't be drawn shows its source and a note */
    async function draw(pane) {
      var pending = Array.prototype.slice.call(pane.querySelectorAll('pre.mermaid:not([data-processed])'));
      if (!pending.length) {
        return;
      }
      try {
        var mermaid = await loadMermaid();
        await mermaid.run({ nodes: pending, suppressErrors: true });
      } catch (error) {
        console.error('The diagrams could not be drawn:', error);
        pending.forEach(function (pre) { pre.classList.add('mermaid-unavailable'); });
      }
    }

    function showGuide(id) {
      guideButtons.forEach(function (button) {
        var name = button.getAttribute('data-guide');
        button.setAttribute('aria-selected', name === id ? 'true' : 'false');
        document.getElementById('guide-' + name).hidden = name !== id;
      });
      draw(document.getElementById('guide-' + id));
    }

    guideButtons.forEach(function (button) {
      button.addEventListener('click', function () { showGuide(button.getAttribute('data-guide')); });
    });

    return function () {
      var current = guideButtons.filter(function (button) { return button.getAttribute('aria-selected') === 'true'; })[0];
      if (current) {
        showGuide(current.getAttribute('data-guide'));
      }
    };
  }

  /*
   * API: the specification (GET /api/openapi.json), drawn by Swagger UI, which is loaded from jsDelivr when the tab is
   * first shown (it's large, and most visits don't need it). Read only: the API takes no calls from a browser, so there
   * is no "Try it out" and no Authorize. Answers what to do each time the tab is shown.
   */
  function apiTab() {
    var SWAGGER_URL = 'https://cdn.jsdelivr.net/npm/swagger-ui-dist@5.36.0/';
    var status = document.getElementById('api-status');
    var started = false;

    /* Load a script or stylesheet, refused by the browser unless it is the very file these hashes were made from */
    function load(tag, attributes, integrity) {
      return new Promise(function (resolve, reject) {
        var node = el(tag, null, Object.assign({ integrity: integrity, crossorigin: 'anonymous' }, attributes));
        node.onload = resolve;
        node.onerror = function () {
          node.remove();
          reject(new Error('Swagger UI could not be loaded from ' + SWAGGER_URL + '. You can still download it.'));
        };
        document.head.appendChild(node);
      });
    }

    function nothing() {
      return function () { return null; };
    }

    return async function () {
      if (started) {
        return;
      }
      started = true;
      say(status, 'Loading…');
      try {
        var parts = await Promise.all([
          call('GET', '/api/openapi.json'),
          load('script', { src: SWAGGER_URL + 'swagger-ui-bundle.js' }, 'sha384-fUpRgC19yPykTqzdrUbdAg8NTiu16NEKf9U12J+IJWCg8/1mEI8f2+PEIz60Wyd+'),
          load('link', { rel: 'stylesheet', href: SWAGGER_URL + 'swagger-ui.css' }, 'sha384-z/AtSaOHGn5MJ5auAHXUypohywlIWLBZo1jeGmhdpVIbCnFhxAH92cwdV41oyINc')
        ]);
        window.SwaggerUIBundle({
          spec: parts[0],
          domNode: document.getElementById('api-spec'),
          supportedSubmitMethods: [],
          docExpansion: 'list',
          defaultModelRendering: 'model',
          defaultModelExpandDepth: 3,
          defaultModelsExpandDepth: -1,
          plugins: [function () { return { wrapComponents: { authorizeBtn: nothing, authorizeOperationBtn: nothing } }; }]
        });
        say(status, '');
      } catch (error) {
        started = false;
        say(status, 'The specification could not be shown: ' + error.message, 'bad');
      }
    };
  }

  /* A person's name, as one line */
  function nameOf(person) {
    return [person.firstName, person.middleName, person.lastName].filter(Boolean).join(' ');
  }

  /* A unit, as its name and code */
  function unitOf(unit) {
    if (!unit) {
      return '';
    }
    return (unit.name || unit.hrn || '') + (unit.id ? ' (' + unit.id + ')' : '');
  }

  /*
   * The showcase: one person by BUID (the display subset, and the whole record for roles allowed it), or a list,
   * fetched a page at a time up to the search's ceiling (phase 1), then narrowed and shown PAGE_SIZE at a time in the
   * page (phase 2). One of the list can be looked up, into the same panel.
   */
  function showcaseTab() {
    var form = document.getElementById('search');
    var status = document.getElementById('search-status');
    var progress = document.getElementById('search-progress');
    var stop = document.getElementById('search-stop');
    var personSection = document.getElementById('person');
    var peopleSection = document.getElementById('people');
    var narrow = document.getElementById('narrow');
    var request = document.getElementById('api-request');
    var fullToggle = document.getElementById('full-toggle');
    var fullRecord = document.getElementById('full-record');
    var rolesSelect = form.elements.roles;
    var TEXT_FIELDS = ['sourceIdentifier', 'email', 'firstName', 'lastName', 'orgId', 'orgName'];
    /* What the form calls the parameters a refusal names (the others read as they are: email, roles) */
    var FIELD_NAMES = {
      sourceIdentifier: 'BUID', firstName: 'first name', lastName: 'last name', orgId: 'unit code', orgName: 'unit name',
      personType: 'person type', includeSubUnits: '“Also units below the unit”',
      includeInactive: '“Include people Huron marks inactive”'
    };
    var PAGE_SIZE = 10;
    var pages = document.getElementById('people-pages');
    var waiting = document.getElementById('person-wait');
    var failed = document.getElementById('person-failed');
    var back = document.getElementById('person-back');
    var found = [];
    /* The list's page shown (from 0) and its rows, the person looked up from it, and the lookup under way */
    var page = 0;
    var rows = [];
    var chosen;
    var lookup;
    var run = 0;
    var stopped = false;

    document.getElementById('max-roles').textContent = data.limits.maxRoles;
    Array.prototype.forEach.call(document.querySelectorAll('.ceiling'), function (node) {
      node.textContent = data.limits.ceiling.toLocaleString();
    });

    /* The picklists, loaded once */
    Promise.all([call('GET', '/api/orgs'), call('GET', '/api/roles')]).then(function (lists) {
      var ids = document.getElementById('org-ids');
      var names = document.getElementById('org-names');
      lists[0].orgs.forEach(function (org) {
        if (org.id) {
          ids.appendChild(el('option', null, { value: org.id, label: org.name }));
        }
        names.appendChild(el('option', null, { value: org.name }));
      });
      lists[1].roles.forEach(function (role) {
        rolesSelect.appendChild(el('option', role.name, { value: role.name, title: role.description || role.name }));
      });
    }, function (error) {
      say(status, 'Could not read the units and roles: ' + error.message, 'bad');
    });

    function filled(name) {
      return Boolean(form.elements[name].value.trim());
    }

    /*
     * Gray out what can't be combined with what is filled in, as the search would refuse it (parsePeopleSearchRequest() in
     * src/api/v1/PeopleSearchRequest.ts): a unit's code or its name, not both, and the units below only with a unit. A BUID
     * grays out nothing: the other fields are used if it isn't found, which their heading says.
     */
    function fitControls() {
      var byCode = filled('orgId');
      var byName = !byCode && filled('orgName');
      var subUnits = form.elements.includeSubUnits;
      form.elements.orgName.disabled = byCode;
      form.elements.orgId.disabled = byName;
      subUnits.disabled = !byCode && !byName;
      if (subUnits.disabled) {
        subUnits.checked = false;
      }
      document.getElementById('other-fields').textContent = filled('sourceIdentifier') ? 'If the BUID isn\'t found, search by' : 'Or search by';
    }

    /* A refusal in the form's words: the API's messages name its parameters */
    function inFormWords(message) {
      var words = message.replace(' (personid)', '').replace(/\b[a-z]+[A-Z][A-Za-z]*\b/g, function (name) {
        return FIELD_NAMES[name] || name;
      });
      return words.charAt(0).toUpperCase() + words.slice(1);
    }

    /* The form's parameters, as the search and the API take them (a grayed-out field is left out) */
    function parameters() {
      var given = {};
      TEXT_FIELDS.forEach(function (name) {
        var value = form.elements[name].disabled ? '' : form.elements[name].value.trim();
        if (value) {
          given[name] = value;
        }
      });
      if (form.elements.personType.value) {
        given.personType = form.elements.personType.value;
      }
      var roles = Array.prototype.filter.call(rolesSelect.options, function (option) { return option.selected; })
        .map(function (option) { return option.value; });
      if (roles.length) {
        given.roles = roles;
      }
      if (form.elements.includeSubUnits.checked) {
        given.includeSubUnits = true;
      }
      if (form.elements.includeInactive.checked) {
        given.includeInactive = true;
      }
      return given;
    }

    function showRequest() {
      var url = (data.apiUrl || '<the API\'s URL>') + '/api/v1/people/search';
      request.textContent = [
        'curl -X POST ' + url + ' \\',
        '     -H "Authorization: Bearer <JWT>" -H "Content-Type: application/json" \\',
        '     -d \'' + JSON.stringify(parameters()).replace(/'/g, '\'\\\'\'') + '\''
      ].join('\n');
    }

    function clearResults() {
      endLookup();
      chosen = undefined;
      found = [];
      page = 0;
      personSection.hidden = true;
      peopleSection.hidden = true;
      progress.hidden = true;
      narrow.value = '';
      say(status, '');
    }

    /* The person's panel as a lookup goes: 'waiting', 'failed' or 'found'. Back to the list, only for one from it */
    function showPanel(part) {
      waiting.hidden = part !== 'waiting';
      personSection.setAttribute('aria-busy', part === 'waiting' ? 'true' : 'false');
      document.getElementById('person-table').hidden = part !== 'found';
      fullRecord.hidden = true;
      if (fullToggle) {
        fullToggle.hidden = true;
      }
      if (part !== 'failed') {
        say(failed, '');
      }
      back.hidden = !chosen || part === 'waiting';
      personSection.hidden = false;
    }

    function showPerson(answer) {
      showPanel('found');
      var display = answer.display;
      var fields = [
        ['Name', nameOf(display)],
        ['BUID', display.sourceIdentifier],
        ['Email', display.email],
        ['Title', display.title],
        ['Person type', display.personType],
        ['Unit', unitOf(display.organization)],
        ['Secondary unit', unitOf(display.secondaryUnit)],
        ['Additional unit', unitOf(display.additionalUnit)],
        ['Employer', unitOf(display.employer)],
        ['Active', display.active === undefined ? '' : display.active ? 'yes' : 'no'],
        ['Found in', answer.source === 'cdm' ? 'the BU source (CDM)' : 'Huron']
      ];
      var body = document.getElementById('person-fields');
      body.replaceChildren();
      fields.filter(function (field) { return field[1]; }).forEach(function (field) {
        var tr = el('tr');
        tr.appendChild(el('th', field[0]));
        tr.appendChild(el('td', field[1]));
        body.appendChild(tr);
      });
      fullRecord.textContent = answer.person ? JSON.stringify(answer.person, null, 2) : '';
      if (fullToggle) {
        fullToggle.hidden = !answer.person;
        fullToggle.textContent = 'Show full record';
      }
    }

    if (fullToggle) {
      fullToggle.addEventListener('click', function () {
        fullRecord.hidden = !fullRecord.hidden;
        fullToggle.textContent = fullRecord.hidden ? 'Show full record' : 'Hide full record';
      });
    }

    /* Phase 2: the people found who match what is typed */
    function narrowed() {
      var words = narrow.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
      return found.filter(function (person) {
        var text = [nameOf(person), person.sourceIdentifier, person.email, person.title, person.personType, unitOf(person.organization)]
          .join(' ').toLowerCase();
        return words.every(function (word) { return text.indexOf(word) >= 0; });
      });
    }

    function lastPage(matching) {
      return Math.max(0, Math.ceil(matching.length / PAGE_SIZE) - 1);
    }

    /* The list's current page */
    function showPeople() {
      var matching = narrowed();
      var last = lastPage(matching);
      page = Math.min(page, last);
      var start = page * PAGE_SIZE;
      var body = document.getElementById('people-rows');
      body.replaceChildren();
      rows = matching.slice(start, start + PAGE_SIZE).map(function (person) {
        var tr = el('tr', null, person.active === false ? { class: 'inactive' } : {});
        var name = el('td', nameOf(person), { class: 'name' });
        if (person.active === false) {
          name.appendChild(document.createTextNode(' '));
          name.appendChild(badge('inactive'));
        }
        tr.appendChild(name);
        tr.appendChild(el('td', person.sourceIdentifier));
        tr.appendChild(emailCell(person.email));
        tr.appendChild(el('td', person.title));
        tr.appendChild(cellOf(person.personType && badge(person.personType)));
        tr.appendChild(el('td', unitOf(person.organization)));
        var actions = el('td', null, { class: 'actions' });
        var look;
        if (person.sourceIdentifier) {
          look = el('button', 'Look up', { type: 'button' });
          look.addEventListener('click', function () { lookUp(person); });
          actions.appendChild(look);
        }
        tr.appendChild(actions);
        body.appendChild(tr);
        return { person: person, tr: tr, look: look };
      });
      markRows();
      document.getElementById('people-count').textContent = narrow.value.trim()
        ? matching.length + ' of ' + found.length + ' match' : found.length + ' found';
      document.getElementById('people-range').textContent = (start + 1) + '–' + (start + rows.length) + ' of ' + matching.length;
      Array.prototype.forEach.call(pages.querySelectorAll('button'), function (button) {
        var backward = /first|previous/.test(button.getAttribute('data-page'));
        button.disabled = backward ? page === 0 : page === last;
      });
      pages.hidden = matching.length <= PAGE_SIZE;
      peopleSection.hidden = !found.length;
    }

    /* The row of the person looked up stands out, and no other lookup starts while one is under way */
    function markRows() {
      rows.forEach(function (row) {
        row.tr.classList.toggle('chosen', row.person === chosen);
        if (row.look) {
          row.look.disabled = Boolean(lookup);
        }
      });
    }

    narrow.addEventListener('input', function () {
      page = 0;
      showPeople();
    });

    /* Another page of the list, from its top if that is out of view (a phone shows a few people at a time) */
    pages.addEventListener('click', function (event) {
      var to = event.target.getAttribute('data-page');
      if (!to) {
        return;
      }
      page = { first: 0, previous: page - 1, next: page + 1, last: lastPage(narrowed()) }[to];
      showPeople();
      var count = document.getElementById('people-count');
      if (count.getBoundingClientRect().top < 0) {
        count.scrollIntoView({ block: 'start', behavior: 'instant' });
      }
    });

    /*
     * One person from the list, in the panel above it. The panel comes into view at once, showing the wait, and never
     * glides there: scrolling by hand would stop it on the way. ROOM is about what a person's fields take, so the panel
     * needn't move again when they arrive.
     */
    var ROOM = 420;
    async function lookUp(person) {
      endLookup();
      var mine = lookup = new AbortController();
      chosen = person;
      markRows();
      showPanel('waiting');
      document.getElementById('person-waiting').textContent = 'Looking up ' + (nameOf(person) || person.sourceIdentifier) + '…';
      var top = personSection.getBoundingClientRect().top;
      if (top < parseFloat(getComputedStyle(personSection).scrollMarginTop) || top + ROOM > window.innerHeight) {
        personSection.scrollIntoView({ block: 'start', behavior: 'instant' });
      }
      personSection.focus({ preventScroll: true });
      var answer;
      var problem;
      try {
        answer = await call('POST', '/api/search', Object.assign({ sourceIdentifier: person.sourceIdentifier },
          person.active === false ? { includeInactive: true } : {}), mine.signal);
        problem = answer.display ? undefined : answer.people.length ? 'More than one person has that BUID.' : 'No one was found with that BUID.';
      } catch (error) {
        problem = inFormWords(error.message);
      }
      /* Canceled, or overtaken by a new search */
      if (lookup !== mine) {
        return;
      }
      lookup = undefined;
      markRows();
      if (problem) {
        showPanel('failed');
        say(failed, problem, 'bad');
      } else {
        showPerson(answer);
      }
    }

    /* Stop waiting for the lookup under way, if any (the server may still finish it) */
    function endLookup() {
      if (lookup) {
        var ending = lookup;
        lookup = undefined;
        ending.abort();
        markRows();
      }
    }

    /* Back to the row of the person looked up, on whichever page it is, or to the list if narrowing took it out */
    function backToList() {
      var at = narrowed().indexOf(chosen);
      if (at < 0) {
        peopleSection.scrollIntoView({ block: 'start', behavior: 'instant' });
        return;
      }
      page = Math.floor(at / PAGE_SIZE);
      showPeople();
      var row = rows[at % PAGE_SIZE];
      row.tr.scrollIntoView({ block: 'center', behavior: 'instant' });
      row.look.focus({ preventScroll: true });
    }

    back.addEventListener('click', backToList);
    document.getElementById('person-cancel').addEventListener('click', function () {
      endLookup();
      personSection.hidden = true;
      backToList();
    });

    /*
     * Whether a BUID was given but not found, so the search fell back to the other fields: then no one it found has
     * that BUID. A person from the BU source was found by it.
     */
    function fellBack(given, people) {
      var buid = (given.sourceIdentifier || '').toUpperCase();
      return Boolean(buid && people.length) && people.every(function (person) {
        return String(person.sourceIdentifier || '').toUpperCase() !== buid;
      });
    }

    /* Phase 1: the first page, then each next one, until the last, the ceiling or Stop */
    async function search(given) {
      var mine = ++run;
      stopped = false;
      clearResults();
      say(status, 'Searching…');
      busy(form, true);
      try {
        var body = Object.assign({}, given, given.sourceIdentifier ? {} : { pageSize: data.limits.pageSize });
        var answer = await call('POST', '/api/search', body);
        if (mine !== run) {
          return;
        }
        if (answer.display) {
          if (answer.source !== 'cdm' && fellBack(given, [answer.display])) {
            say(status, 'That BUID wasn\'t found. This person matches the other fields.', 'warn');
          } else {
            say(status, '');
          }
          showPerson(answer);
          return;
        }
        var expected = typeof answer.total === 'number' ? Math.min(answer.total, data.limits.ceiling) : undefined;
        progress.hidden = !answer.cursor;
        stop.hidden = !answer.cursor;
        while (true) {
          found = found.concat(answer.people);
          if (expected) {
            progress.max = expected;
            progress.value = found.length;
          } else {
            progress.removeAttribute('value');
          }
          say(status, 'Fetched ' + found.length + (expected ? ' of ' + expected : '') + '…');
          if (!answer.cursor || stopped) {
            break;
          }
          answer = await call('POST', '/api/search', Object.assign({}, body, { cursor: answer.cursor }));
          if (mine !== run) {
            return;
          }
        }
        progress.hidden = true;
        stop.hidden = true;
        var notice = fellBack(given, found) ? 'That BUID wasn\'t found. These people match the other fields. ' : '';
        if (answer.truncated) {
          say(status, notice + 'Too many matches: the first ' + found.length + ' are listed. Narrow the search to see the rest.', 'warn');
        } else if (stopped && answer.cursor) {
          say(status, notice + 'Stopped after ' + found.length + '.', notice && 'warn');
        } else {
          say(status, found.length ? notice.trim() : 'No one matches.', notice && 'warn');
        }
        showPeople();
      } catch (error) {
        if (mine === run) {
          progress.hidden = true;
          stop.hidden = true;
          say(status, inFormWords(error.message), 'bad');
          showPeople();
        }
      } finally {
        if (mine === run) {
          busy(form, false);
        }
      }
    }

    function formChanged() {
      fitControls();
      showRequest();
    }

    form.addEventListener('input', formChanged);
    form.addEventListener('change', formChanged);
    form.addEventListener('submit', function (event) {
      event.preventDefault();
      var given = parameters();
      if (given.roles && given.roles.length > data.limits.maxRoles) {
        say(status, 'Choose at most ' + data.limits.maxRoles + ' roles.', 'bad');
        return;
      }
      search(given);
    });
    stop.addEventListener('click', function () {
      stopped = true;
    });
    document.getElementById('search-clear').addEventListener('click', function () {
      run++;
      busy(form, false);
      form.reset();
      clearResults();
      stop.hidden = true;
      formChanged();
    });
    formChanged();
  }

  /* The audit trail, newest first, a page at a time, filtered by person or event */
  function auditView() {
    var tbody = document.getElementById('audit-rows');
    var form = document.getElementById('audit-filter');
    var more = document.getElementById('audit-more');
    var cursor;
    var eventsListed = false;

    function value(name, given) {
      if (typeof given === 'string' && given.indexOf('hmac:') === 0) {
        return name + '=masked:' + given.slice(5, 11);
      }
      return name + '=' + (Array.isArray(given) ? given.join(',') : given);
    }

    function render(items, append) {
      if (!append) {
        tbody.replaceChildren();
      }
      if (!items.length && !append) {
        message(tbody, 6, 'Nothing recorded.');
        return;
      }
      items.forEach(function (item) {
        var tr = el('tr');
        tr.appendChild(el('td', when(item.at)));
        tr.appendChild(el('td', item.actor + (item.tokenId ? ' (token ' + item.tokenId + ')' : '')));
        tr.appendChild(el('td', item.event + (item.via === 'api' ? ' (API)' : '')));
        var details = Object.keys(item.parameters || {}).map(function (name) { return value(name, item.parameters[name]); });
        if (item.target) {
          details.unshift(item.target);
        }
        tr.appendChild(el('td', details.join('; '), { class: 'masked' }));
        tr.appendChild(el('td', item.results === undefined ? '' : item.results + (item.total !== undefined ? ' of ' + item.total : '')));
        var outcome = cellOf(badge(item.outcome.toLowerCase(), item.outcome === 'SUCCEEDED' ? 'good' : 'bad'));
        if (item.detail) {
          outcome.appendChild(document.createTextNode(' ' + item.detail));
        }
        tr.appendChild(outcome);
        tbody.appendChild(tr);
      });
    }

    async function load(append) {
      var query = new URLSearchParams();
      if (form.elements.actor.value.trim()) {
        query.set('actor', form.elements.actor.value.trim());
      }
      if (form.elements.event.value) {
        query.set('event', form.elements.event.value);
      }
      if (append && cursor) {
        query.set('cursor', cursor);
      }
      try {
        var page = await call('GET', '/api/audit?' + query.toString());
        if (!eventsListed) {
          page.events.forEach(function (name) { form.elements.event.appendChild(el('option', name, { value: name })); });
          eventsListed = true;
        }
        cursor = page.cursor;
        more.hidden = !cursor;
        render(page.items, append);
      } catch (error) {
        message(tbody, 6, 'Could not read the audit trail: ' + error.message, true);
      }
    }

    form.addEventListener('submit', function (event) {
      event.preventDefault();
      load(false);
    });
    more.addEventListener('click', function () { load(true); });
    document.querySelector('.tabs button[data-tab="admin"]').addEventListener('click', function () { load(false); });
    load(false);
  }

  /* API tokens: issue one (shown once), list them, revoke one */
  function tokensTab() {
    var tbody = document.getElementById('tokens');
    var form = document.getElementById('issue');
    var result = document.getElementById('token-result');
    var issued = document.getElementById('issued');
    var issuedToken = document.getElementById('issued-token');

    document.getElementById('copy-token').addEventListener('click', function () {
      navigator.clipboard.writeText(issuedToken.textContent).then(function () {
        say(result, 'Copied.', 'good');
      }, function () {
        say(result, 'The browser refused to copy it: select it and copy it by hand.', 'bad');
      });
    });

    async function revoke(token) {
      if (!confirm('Revoke the token "' + token.label + '"? A program using it stops working within the hour.')) {
        return;
      }
      try {
        await call('DELETE', '/api/tokens/' + token.tokenId);
        say(result, 'Revoked "' + token.label + '".', 'good');
        await load();
      } catch (error) {
        say(result, error.message, 'bad');
      }
    }

    /* A token's status as a badge; an active one within two weeks of expiring says so */
    function statusOf(token) {
      var soon = token.status === 'active' && token.expiresAt && new Date(token.expiresAt) - Date.now() < 14 * 24 * 60 * 60 * 1000;
      var cell = cellOf(badge(soon ? 'expires soon' : token.status, soon ? 'warn' : token.status === 'active' ? 'good' : token.status === 'revoked' ? 'bad' : ''));
      if (token.revokedBy) {
        cell.appendChild(document.createTextNode(' by ' + token.revokedBy));
      }
      return cell;
    }

    function render(listing) {
      document.getElementById('api-url').textContent = listing.apiUrl;
      document.getElementById('api-example').textContent = [
        '# Exchange the API token for a JWT',
        'curl -H "Authorization: Bearer <API token>" ' + listing.apiUrl + '/api/v1/token/' + data.principal,
        '# Search with the JWT',
        'curl -H "Authorization: Bearer <JWT>" -H "Content-Type: application/json" \\',
        '     -d \'{"lastName":"Smith"}\' ' + listing.apiUrl + '/api/v1/people/search'
      ].join('\n');
      document.getElementById('token-table').className = listing.all ? 'assignments all-tokens' : 'assignments';
      document.getElementById('tokens-heading').textContent = listing.all ? 'Everyone\'s tokens' : 'Your tokens';
      if (!listing.tokens.length) {
        message(tbody, 7, 'No tokens yet.');
        return;
      }
      tbody.replaceChildren();
      listing.tokens.forEach(function (token) {
        var row = el('tr');
        row.appendChild(el('td', token.owner, { class: 'owner-column' }));
        row.appendChild(el('td', token.label, { class: 'name' }));
        row.appendChild(el('td', when(token.createdAt)));
        row.appendChild(el('td', token.expiresAt ? when(token.expiresAt) : 'never'));
        row.appendChild(el('td', token.lastUsedAt ? when(token.lastUsedAt) : 'never'));
        row.appendChild(statusOf(token));
        var actions = el('td', null, { class: 'actions' });
        if (token.status !== 'revoked') {
          var button = el('button', 'Revoke', { type: 'button', class: 'danger' });
          button.addEventListener('click', function () { revoke(token); });
          actions.appendChild(button);
        }
        row.appendChild(actions);
        tbody.appendChild(row);
      });
    }

    async function load() {
      try {
        render(await call('GET', '/api/tokens'));
      } catch (error) {
        message(tbody, 7, 'Could not read the tokens: ' + error.message, true);
      }
    }

    form.addEventListener('submit', async function (event) {
      event.preventDefault();
      busy(form, true);
      try {
        var answer = await call('POST', '/api/tokens', {
          label: form.elements.label.value,
          expiresAt: form.elements.expiresAt.value || undefined
        });
        issuedToken.textContent = answer.token;
        issued.hidden = false;
        say(result, 'Issued "' + answer.issued.label + '".', 'good');
        form.reset();
        await load();
      } catch (error) {
        say(result, error.message, 'bad');
      } finally {
        busy(form, false);
      }
    });

    load();
  }

  /* Administration: who holds which roles */
  function adminTab() {
    var tbody = document.getElementById('assignments');
    var form = document.getElementById('assign');
    var result = document.getElementById('assign-result');
    var choices = document.getElementById('role-choices');

    /* The roles the person was given, as against the ones a chosen role includes */
    var chosen = [];

    data.roles.forEach(function (role) {
      var label = el('label', null, { 'data-role': role.name });
      label.appendChild(el('input', null, { type: 'checkbox', name: 'role', value: role.name }));
      label.appendChild(document.createTextNode(' '));
      label.appendChild(el('strong', role.name));
      label.appendChild(el('span', null, { class: 'included-in', 'data-included': role.name }));
      label.appendChild(document.createTextNode(': ' + role.description));
      choices.appendChild(label);
    });

    /*
     * covers(by, role): whether role `by` includes role `role`, by the server's rule (pruneCoveredRoles() in
     * src/authorization/Roles.ts, after the fargate dashboard's): it grants every action `role` does, and more, or the
     * same and comes later
     */
    var order = data.roles.map(function (role) { return role.name; });
    var actionsOf = {};
    data.roles.forEach(function (role) { actionsOf[role.name] = role.actions; });
    function covers(by, role) {
      var mine = actionsOf[role];
      var theirs = actionsOf[by];
      if (!mine || !theirs || by === role || mine.some(function (action) { return theirs.indexOf(action) < 0; })) {
        return false;
      }
      return theirs.length > mine.length || order.indexOf(by) > order.indexOf(role);
    }

    /* The roles to save: those chosen, less the ones another chosen role includes */
    function kept(names) {
      var known = order.filter(function (name) { return names.indexOf(name) >= 0; });
      return known.filter(function (role) {
        return !known.some(function (by) { return covers(by, role); });
      });
    }

    /* Each role a kept role includes, chosen or not, with the kept role including it */
    function includedIn(keptRoles) {
      var included = {};
      order.forEach(function (name) {
        var by = keptRoles.filter(function (role) { return covers(role, name); })[0];
        if (by) {
          included[name] = by;
        }
      });
      return included;
    }

    /* Show every role a chosen role includes as checked, disabled, faded and "included in <role>"; free the rest */
    function applyCoverage() {
      var coveredBy = includedIn(kept(chosen));
      Array.prototype.forEach.call(form.querySelectorAll('input[name="role"]'), function (box) {
        var coverer = coveredBy[box.value];
        box.disabled = !!coverer;
        box.checked = !!coverer || chosen.indexOf(box.value) >= 0;
        box.parentNode.classList.toggle('included', !!coverer);
        form.querySelector('[data-included="' + box.value + '"]').textContent = coverer ? ' (included in ' + coverer + ')' : '';
      });
    }

    choices.addEventListener('change', function (event) {
      var box = event.target;
      if (box.name !== 'role' || box.disabled) {
        return;
      }
      chosen = chosen.filter(function (name) { return name !== box.value; });
      if (box.checked) {
        chosen.push(box.value);
      }
      applyCoverage();
    });

    form.addEventListener('reset', function () {
      chosen = [];
      setTimeout(applyCoverage);
    });

    function edit(assignment) {
      form.elements.principal.value = assignment.principal;
      chosen = assignment.roles.slice();
      applyCoverage();
      form.elements.principal.focus();
    }

    async function remove(assignment) {
      if (!confirm('Remove every role ' + assignment.principal + ' holds?')) {
        return;
      }
      try {
        await call('DELETE', '/api/access/' + encodeURIComponent(assignment.principal));
        say(result, 'Removed ' + assignment.principal + '\'s roles.', 'good');
        await load();
      } catch (error) {
        say(result, error.message, 'bad');
      }
    }

    function render(assignments) {
      if (!assignments.length) {
        message(tbody, 5, 'No one holds a role.');
        return;
      }
      tbody.replaceChildren();
      assignments.forEach(function (assignment) {
        var row = el('tr');
        row.appendChild(el('td', assignment.principal, { class: 'name' }));
        var held = el('td');
        assignment.roles.forEach(function (role) { held.appendChild(badge(role)); });
        var includes = Object.keys(includedIn(kept(assignment.roles)));
        if (includes.length) {
          held.appendChild(el('span', ' (includes ' + includes.join(', ') + ')', { class: 'included-note' }));
        }
        row.appendChild(held);
        row.appendChild(el('td', assignment.assignedBy));
        row.appendChild(el('td', when(assignment.assignedAt)));
        var actions = el('td', null, { class: 'actions' });
        var editButton = el('button', 'Edit', { type: 'button' });
        editButton.addEventListener('click', function () { edit(assignment); });
        var removeButton = el('button', 'Remove', { type: 'button', class: 'danger' });
        removeButton.addEventListener('click', function () { remove(assignment); });
        actions.appendChild(editButton);
        actions.appendChild(document.createTextNode(' '));
        actions.appendChild(removeButton);
        row.appendChild(actions);
        tbody.appendChild(row);
      });
    }

    async function load() {
      try {
        render((await call('GET', '/api/access')).assignments);
      } catch (error) {
        message(tbody, 5, 'Could not read the assignments: ' + error.message, true);
      }
    }

    form.addEventListener('submit', async function (event) {
      event.preventDefault();
      var principal = form.elements.principal.value.trim();
      // Only the roles chosen, not the ones they include: the server would drop those anyway
      var roles = kept(chosen);
      busy(form, true);
      try {
        var saved = await call('PUT', '/api/access/' + encodeURIComponent(principal), { roles: roles });
        var dropped = saved.pruned.map(function (p) { return p.role + ' (' + p.coveredBy + ' covers it)'; });
        say(result, saved.roles.length
          ? saved.principal + ' now holds ' + saved.roles.join(', ') + '.' + (dropped.length ? ' Dropped: ' + dropped.join(', ') + '.' : '')
          : saved.principal + ' now holds no role.', 'good');
        form.reset();
        await load();
      } catch (error) {
        say(result, error.message, 'bad');
      } finally {
        busy(form, false);
      }
    });

    load();
  }
})();
