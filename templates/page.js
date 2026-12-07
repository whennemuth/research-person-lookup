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

  /* A message in a status line, red for an error */
  function say(target, message, isError) {
    target.textContent = message;
    target.className = isError ? 'error' : '';
  }

  /* A call to the page's own /api routes: the JSON answer, or an Error with the refusal's message */
  async function call(method, path, body) {
    var response = await fetch(path, {
      method: method,
      headers: body ? { 'Content-Type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined,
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
    row.appendChild(el('td', text, isError ? { colspan: String(columns), class: 'error' } : { colspan: String(columns) }));
    tbody.appendChild(row);
  }

  /* Tabs: the one named by the address's #, else the first */
  var buttons = Array.prototype.slice.call(document.querySelectorAll('.tabs button'));
  function showTab(id) {
    buttons.forEach(function (button) {
      var selected = button.getAttribute('data-tab') === id;
      button.setAttribute('aria-selected', selected ? 'true' : 'false');
      var panel = document.getElementById('tab-' + button.getAttribute('data-tab'));
      if (panel) {
        panel.hidden = !selected;
      }
    });
  }
  if (buttons.length) {
    buttons.forEach(function (button) {
      button.addEventListener('click', function () {
        var id = button.getAttribute('data-tab');
        history.replaceState(null, '', '#' + id);
        showTab(id);
      });
    });
    var wanted = location.hash.replace('#', '');
    var known = buttons.some(function (button) { return button.getAttribute('data-tab') === wanted; });
    showTab(known ? wanted : buttons[0].getAttribute('data-tab'));
  }

  if (data.tokens) {
    tokensTab();
  }
  if (data.admin) {
    adminTab();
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
        say(result, 'Copied.');
      }, function () {
        say(result, 'The browser refused to copy it: select it and copy it by hand.', true);
      });
    });

    async function revoke(token) {
      if (!confirm('Revoke the token "' + token.label + '"? A program using it stops working within the hour.')) {
        return;
      }
      try {
        await call('DELETE', '/api/tokens/' + token.tokenId);
        say(result, 'Revoked "' + token.label + '".');
        await load();
      } catch (error) {
        say(result, error.message, true);
      }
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
        row.appendChild(el('td', token.label));
        row.appendChild(el('td', when(token.createdAt)));
        row.appendChild(el('td', token.expiresAt ? when(token.expiresAt) : 'never'));
        row.appendChild(el('td', token.lastUsedAt ? when(token.lastUsedAt) : 'never'));
        row.appendChild(el('td', token.status + (token.revokedBy ? ' by ' + token.revokedBy : '')));
        var actions = el('td', null, { class: 'actions' });
        if (token.status !== 'revoked') {
          var button = el('button', 'Revoke', { type: 'button' });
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
      try {
        var answer = await call('POST', '/api/tokens', {
          label: form.elements.label.value,
          expiresAt: form.elements.expiresAt.value || undefined
        });
        issuedToken.textContent = answer.token;
        issued.hidden = false;
        say(result, 'Issued "' + answer.issued.label + '".');
        form.reset();
        await load();
      } catch (error) {
        say(result, error.message, true);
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

    data.roles.forEach(function (role) {
      var label = el('label');
      label.appendChild(el('input', null, { type: 'checkbox', name: 'role', value: role.name }));
      label.appendChild(document.createTextNode(' '));
      label.appendChild(el('strong', role.name));
      label.appendChild(document.createTextNode(': ' + role.description));
      choices.appendChild(label);
    });

    function edit(assignment) {
      form.elements.principal.value = assignment.principal;
      Array.prototype.forEach.call(form.querySelectorAll('input[name="role"]'), function (box) {
        box.checked = assignment.roles.indexOf(box.value) >= 0;
      });
      form.elements.principal.focus();
    }

    async function remove(assignment) {
      if (!confirm('Remove every role ' + assignment.principal + ' holds?')) {
        return;
      }
      try {
        await call('DELETE', '/api/access/' + encodeURIComponent(assignment.principal));
        say(result, 'Removed ' + assignment.principal + '\'s roles.');
        await load();
      } catch (error) {
        say(result, error.message, true);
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
        row.appendChild(el('td', assignment.principal));
        row.appendChild(el('td', assignment.roles.join(', ')));
        row.appendChild(el('td', assignment.assignedBy));
        row.appendChild(el('td', when(assignment.assignedAt)));
        var actions = el('td', null, { class: 'actions' });
        var editButton = el('button', 'Edit', { type: 'button' });
        editButton.addEventListener('click', function () { edit(assignment); });
        var removeButton = el('button', 'Remove', { type: 'button' });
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
      var roles = Array.prototype.filter.call(form.querySelectorAll('input[name="role"]'), function (box) {
        return box.checked;
      }).map(function (box) { return box.value; });
      try {
        var saved = await call('PUT', '/api/access/' + encodeURIComponent(principal), { roles: roles });
        var dropped = saved.pruned.map(function (p) { return p.role + ' (' + p.coveredBy + ' covers it)'; });
        say(result, saved.roles.length
          ? saved.principal + ' now holds ' + saved.roles.join(', ') + '.' + (dropped.length ? ' Dropped: ' + dropped.join(', ') + '.' : '')
          : saved.principal + ' now holds no role.');
        form.reset();
        await load();
      } catch (error) {
        say(result, error.message, true);
      }
    });

    load();
  }
})();
