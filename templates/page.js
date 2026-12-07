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

  if (!data.admin) {
    return;
  }

  /* Administration: who holds which roles */
  var table = document.getElementById('assignments');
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

  function say(message, isError) {
    result.textContent = message;
    result.className = isError ? 'error' : '';
  }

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
      say('Removed ' + assignment.principal + '\'s roles.');
      await load();
    } catch (error) {
      say(error.message, true);
    }
  }

  function render(assignments) {
    table.replaceChildren();
    if (!assignments.length) {
      var empty = el('tr');
      empty.appendChild(el('td', 'No one holds a role.', { colspan: '5' }));
      table.appendChild(empty);
      return;
    }
    assignments.forEach(function (assignment) {
      var row = el('tr');
      row.appendChild(el('td', assignment.principal));
      row.appendChild(el('td', assignment.roles.join(', ')));
      row.appendChild(el('td', assignment.assignedBy));
      row.appendChild(el('td', assignment.assignedAt ? new Date(assignment.assignedAt).toLocaleString() : ''));
      var actions = el('td', null, { class: 'actions' });
      var editButton = el('button', 'Edit', { type: 'button' });
      editButton.addEventListener('click', function () { edit(assignment); });
      var removeButton = el('button', 'Remove', { type: 'button' });
      removeButton.addEventListener('click', function () { remove(assignment); });
      actions.appendChild(editButton);
      actions.appendChild(document.createTextNode(' '));
      actions.appendChild(removeButton);
      row.appendChild(actions);
      table.appendChild(row);
    });
  }

  async function load() {
    try {
      render((await call('GET', '/api/access')).assignments);
    } catch (error) {
      table.replaceChildren();
      var row = el('tr');
      row.appendChild(el('td', 'Could not read the assignments: ' + error.message, { colspan: '5', class: 'error' }));
      table.appendChild(row);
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
      say(saved.roles.length
        ? saved.principal + ' now holds ' + saved.roles.join(', ') + '.' + (dropped.length ? ' Dropped: ' + dropped.join(', ') + '.' : '')
        : saved.principal + ' now holds no role.');
      form.reset();
      await load();
    } catch (error) {
      say(error.message, true);
    }
  });

  load();
})();
