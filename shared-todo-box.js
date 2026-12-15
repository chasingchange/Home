// Checklist boxes (Coach's Objectives): used by the check-in notes page and
// the Check-ins tab of the client portal.
//
// Any <textarea data-todo-box> is hidden and shown as a to-do list instead:
//   - each line is one item with a checkbox you tick off during the call;
//   - type in the "Add" line and press Enter to add an item (focus stays
//     there, ready for the next one); Enter inside an item adds one below it;
//   - Backspace on an empty item removes it; long items wrap onto more lines;
//   - drag an item by its ⋮⋮ handle (mouse or touch), or press Alt+↑ / Alt+↓
//     in it, to change the order.
// The list is still saved as plain text in the textarea, one item per line,
// "☐ " for open and "☑ " for done, so Notion, the client's view and the
// "Add to every client" broadcast keep working. Old lines without a box
// (plain or "• ") read as open items. Every change writes the textarea and
// fires a normal "input" event on it, so the page saves as usual.
//
// When a page sets the textarea's value itself, call ccTodoBox.sync(ta).
(function(){
  if (window.ccTodoBox) return;
  var SEL = 'textarea[data-todo-box]';
  var OPEN = '☐ ', DONE = '☑ ';

  function parse(text){
    return String(text || '').split('\n').map(function(line){
      var t = line.trim(), done = false;
      if (!t) return null;
      var m = t.match(/^(☑|✓|✔|\[x\])\s*/i);
      if (m) { done = true; t = t.slice(m[0].length); }
      else {
        m = t.match(/^(☐|\[ \]|•|-|\*)\s*/);
        if (m) t = t.slice(m[0].length);
      }
      return t ? { text: t, done: done } : null;
    }).filter(Boolean);
  }
  function serialize(items){
    return items.filter(function(i){ return i.text.trim(); })
      .map(function(i){ return (i.done ? DONE : OPEN) + i.text.trim(); }).join('\n');
  }

  // Unfinished items only, for carrying a list over to a new week.
  function openOnly(text){ return serialize(parse(text).filter(function(i){ return !i.done; })); }

  function esc(s){ return String(s).replace(/[&<>"]/g, function(c){ return { '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;' }[c]; }); }

  function itemHtml(it){
    return '<li class="cc-todo-item' + (it.done ? ' is-done' : '') + '">'
      + '<span class="cc-todo-grip" aria-hidden="true" title="Drag to reorder">⋮⋮</span>'
      + '<input type="checkbox" class="cc-todo-check" aria-label="Done"' + (it.done ? ' checked' : '') + ' />'
      + '<textarea class="cc-todo-text" rows="1" maxlength="500">' + esc(it.text) + '</textarea>'
      + '<button type="button" class="cc-todo-del" aria-label="Remove" title="Remove">×</button></li>';
  }

  // Item text wraps onto more lines instead of being cut off at the edge.
  function fit(el){
    if (!el || !el.matches || !el.matches('textarea.cc-todo-text')) return;
    el.style.height = 'auto';
    el.style.height = el.scrollHeight + 'px';
  }
  function fitAll(box){ Array.prototype.forEach.call(box.querySelectorAll('textarea.cc-todo-text'), fit); }
  // On one line of a wrapped item? (so Up / Down only leave it from its
  // first / last line).
  function onEdgeLine(el, up){
    var lh = parseFloat(getComputedStyle(el).lineHeight) || 22;
    if (el.scrollHeight < lh * 1.8) return true;
    var pos = el.selectionStart, v = el.value;
    if (el.selectionStart !== el.selectionEnd) return false;
    var probe = document.createElement('div'), cs = getComputedStyle(el);
    probe.style.cssText = 'position:absolute;visibility:hidden;white-space:pre-wrap;word-wrap:break-word;overflow-wrap:break-word;'
      + 'width:' + el.clientWidth + 'px;font:' + cs.font + ';line-height:' + cs.lineHeight + ';padding:' + cs.padding + ';box-sizing:border-box;';
    probe.textContent = v.slice(0, pos) + '\u200b';
    document.body.appendChild(probe);
    var h = probe.scrollHeight;
    probe.remove();
    return up ? h < lh * 1.8 + parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom) : h >= el.scrollHeight - lh * 0.5;
  }

  function render(ta){
    var box = ta._ccTodo;
    var items = parse(ta.value);
    var ph = ta.getAttribute('placeholder') || 'Add an item';
    box.innerHTML = '<ul class="cc-todo-list">' + items.map(itemHtml).join('') + '</ul>'
      + '<div class="cc-todo-add"><span class="cc-todo-plus" aria-hidden="true">+</span>'
      + '<input type="text" class="cc-todo-new" maxlength="500" placeholder="' + esc(items.length ? 'Add another, press Enter' : ph + ' Press Enter to add.') + '" /></div>';
    var done = items.filter(function(i){ return i.done; }).length;
    box.setAttribute('data-count', items.length ? done + '/' + items.length : '');
    requestAnimationFrame(function(){ fitAll(box); });
  }

  function readItems(box){
    return Array.prototype.map.call(box.querySelectorAll('.cc-todo-item'), function(li){
      return { text: li.querySelector('.cc-todo-text').value, done: li.querySelector('.cc-todo-check').checked };
    });
  }

  function write(ta){
    var box = ta._ccTodo;
    var items = readItems(box);
    var v = serialize(items);
    var done = items.filter(function(i){ return i.done && i.text.trim(); }).length;
    var all = items.filter(function(i){ return i.text.trim(); }).length;
    box.setAttribute('data-count', all ? done + '/' + all : '');
    var ph = box.querySelector('.cc-todo-new');
    if (ph) ph.placeholder = all ? 'Add another, press Enter' : (ta.getAttribute('placeholder') || 'Add an item') + ' Press Enter to add.';
    if (v === ta.value) return;
    ta.value = v;
    ta.dispatchEvent(new Event('input', { bubbles: true }));
  }

  function newItem(box, after, text){
    var tmp = document.createElement('ul');
    tmp.innerHTML = itemHtml({ text: text || '', done: false });
    var li = tmp.firstChild;
    var list = box.querySelector('.cc-todo-list');
    if (after && after.nextSibling) list.insertBefore(li, after.nextSibling); else list.appendChild(li);
    fit(li.querySelector('.cc-todo-text'));
    return li;
  }

  function attach(ta){
    if (ta._ccTodo) return;
    var box = document.createElement('div');
    box.className = 'cc-todo';
    ta._ccTodo = box;
    ta.style.display = 'none';
    ta.insertAdjacentElement('afterend', box);
    render(ta);

    // Native events stay inside the list: the page only hears the textarea.
    box.addEventListener('input', function(e){ e.stopPropagation(); if (e.target.matches('.cc-todo-text')) {
      // One item is one line of the saved text: a pasted line break becomes a space.
      if (/\n/.test(e.target.value)) { var at = e.target.selectionStart; e.target.value = e.target.value.replace(/\s*\n+\s*/g, ' '); e.target.setSelectionRange(Math.min(at, e.target.value.length), Math.min(at, e.target.value.length)); }
      fit(e.target); write(ta);
    } });
    // Refit wrapped items when the box changes width or comes out of a folded row.
    if (window.ResizeObserver) {
      var lastW = 0;
      new ResizeObserver(function(){ var w = box.clientWidth; if (w && w !== lastW) { lastW = w; fitAll(box); } }).observe(box);
    }
    box.addEventListener('change', function(e){
      e.stopPropagation();
      if (e.target.matches('.cc-todo-check')) {
        e.target.closest('.cc-todo-item').classList.toggle('is-done', e.target.checked);
        write(ta);
      }
    });
    box.addEventListener('click', function(e){
      var del = e.target.closest('.cc-todo-del'); if (!del) return;
      var li = del.closest('.cc-todo-item');
      var next = li.nextElementSibling || li.previousElementSibling;
      li.remove();
      write(ta);
      (next ? next.querySelector('.cc-todo-text') : box.querySelector('.cc-todo-new')).focus();
    });
    // Drag to reorder by the grip. Pointer events cover mouse, pen and touch;
    // the list is reordered live and saved once on release.
    var drag = null;
    box.addEventListener('pointerdown', function(e){
      var grip = e.target.closest('.cc-todo-grip'); if (!grip || e.button > 0) return;
      e.preventDefault();
      var li = grip.closest('.cc-todo-item');
      drag = { li: li, id: e.pointerId, order: Array.prototype.indexOf.call(li.parentNode.children, li) };
      grip.setPointerCapture(e.pointerId);
      li.classList.add('is-dragging');
      box.classList.add('is-sorting');
    });
    box.addEventListener('pointermove', function(e){
      if (!drag || e.pointerId !== drag.id) return;
      e.preventDefault();
      var list = drag.li.parentNode, y = e.clientY;
      var others = Array.prototype.filter.call(list.children, function(x){ return x !== drag.li; });
      var before = null;
      for (var i = 0; i < others.length; i++) {
        var r = others[i].getBoundingClientRect();
        if (y < r.top + r.height / 2) { before = others[i]; break; }
      }
      if (before !== drag.li.nextElementSibling || (!before && list.lastElementChild !== drag.li)) list.insertBefore(drag.li, before);
    });
    function endDrag(e){
      if (!drag || e.pointerId !== drag.id) return;
      var li = drag.li, moved = Array.prototype.indexOf.call(li.parentNode.children, li) !== drag.order;
      drag = null;
      li.classList.remove('is-dragging');
      box.classList.remove('is-sorting');
      if (moved) write(ta);
    }
    box.addEventListener('pointerup', endDrag);
    box.addEventListener('pointercancel', endDrag);

    box.addEventListener('keydown', function(e){
      if (e.isComposing) return;
      var inp = e.target;
      // Alt+Up / Alt+Down moves the item you're in.
      if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown') && inp.matches('.cc-todo-text, .cc-todo-check')) {
        e.preventDefault();
        var mv = inp.closest('.cc-todo-item');
        var to = e.key === 'ArrowUp' ? mv.previousElementSibling : mv.nextElementSibling;
        if (!to) return;
        var pos = inp.selectionStart;
        mv.parentNode.insertBefore(mv, e.key === 'ArrowUp' ? to : to.nextElementSibling);
        inp.focus(); if (pos != null && inp.setSelectionRange) inp.setSelectionRange(pos, pos);
        write(ta);
        return;
      }
      if (inp.matches('.cc-todo-new')) {
        if (e.key === 'ArrowUp') {
          var all = box.querySelectorAll('.cc-todo-text');
          if (all.length) { e.preventDefault(); all[all.length - 1].focus(); }
          return;
        }
        if (e.key !== 'Enter') return;
        e.preventDefault();
        var t = inp.value.trim(); if (!t) return;
        newItem(box, null, t);
        inp.value = '';
        write(ta);
        return;
      }
      if (!inp.matches('.cc-todo-text')) return;
      var li = inp.closest('.cc-todo-item');
      if (e.key === 'Enter') {
        e.preventDefault();
        if (!inp.value.trim()) { box.querySelector('.cc-todo-new').focus(); return; }
        // Split at the cursor, like a normal list.
        var rest = inp.value.slice(inp.selectionEnd);
        inp.value = inp.value.slice(0, inp.selectionStart);
        fit(inp);
        var fresh = newItem(box, li, rest).querySelector('.cc-todo-text');
        fresh.focus(); fresh.setSelectionRange(0, 0);
        write(ta);
      } else if (e.key === 'Backspace' && inp.selectionStart === 0 && inp.selectionEnd === 0) {
        var prev = li.previousElementSibling;
        if (inp.value && !prev) return;
        e.preventDefault();
        var keep = inp.value;
        li.remove();
        if (prev) {
          var p = prev.querySelector('.cc-todo-text'), at = p.value.length;
          p.value += keep; fit(p); p.focus(); p.setSelectionRange(at, at);
        } else {
          var nx = box.querySelector('.cc-todo-text') || box.querySelector('.cc-todo-new');
          nx.focus();
        }
        write(ta);
      } else if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && onEdgeLine(inp, e.key === 'ArrowUp')) {
        var sib = e.key === 'ArrowDown' ? li.nextElementSibling : li.previousElementSibling;
        var to = sib ? sib.querySelector('.cc-todo-text') : (e.key === 'ArrowDown' ? box.querySelector('.cc-todo-new') : null);
        if (to) { e.preventDefault(); to.focus(); }
      }
    });
  }

  function sync(ta){ if (ta && ta._ccTodo) render(ta); }

  function watch(root){
    if (!root.querySelectorAll) return;
    var list = root.matches && root.matches(SEL) ? [root] : root.querySelectorAll(SEL);
    Array.prototype.forEach.call(list, attach);
  }
  function start(){
    var st = document.createElement('style');
    st.textContent = ''
      + '.cc-todo{border:1px solid rgba(7,31,53,.16);border-radius:12px;background:#fff;padding:10px 14px 10px 10px;position:relative;}'
      + '.cc-todo:focus-within{border-color:rgba(7,31,53,.45);}'
      + '.cc-todo-list{list-style:none;margin:0;padding:0;}'
      + '.cc-todo-item,.cc-todo-add{display:flex;align-items:flex-start;gap:10px;padding:3px 0;}'
      + '.cc-todo-item+.cc-todo-item{border-top:1px solid rgba(7,31,53,.05);}'
      + '.cc-todo-grip{flex:none;width:12px;margin:9px -4px 0 0;text-align:center;font-size:13px;letter-spacing:-3px;line-height:1;color:rgba(7,31,53,.3);cursor:grab;touch-action:none;user-select:none;-webkit-user-select:none;opacity:0;}'
      + '.cc-todo-item:hover .cc-todo-grip,.cc-todo-item:focus-within .cc-todo-grip,.cc-todo-item.is-dragging .cc-todo-grip{opacity:1;}'
      + '@media (hover:none){.cc-todo-grip{opacity:1;}}'
      + '.cc-todo-grip:hover{color:rgba(7,31,53,.6);}'
      + '.cc-todo.is-sorting,.cc-todo.is-sorting *{cursor:grabbing !important;user-select:none;}'
      + '.cc-todo-item.is-dragging{background:rgba(7,31,53,.06);border-radius:8px;box-shadow:0 2px 8px rgba(7,31,53,.12);}'
      + '.cc-todo-add .cc-todo-plus{margin-left:16px;}'
      + '.cc-todo-check{flex:none;width:18px;height:18px;margin:7px 0 0;cursor:pointer;accent-color:#071f35;}'
      + '.cc-todo-text,.cc-todo-new{flex:1;min-width:0;border:0;outline:none;background:transparent;font:inherit;font-size:15px;line-height:1.5;color:#071f35;padding:4px 2px;margin:0;}'
      + 'textarea.cc-todo-text{display:block;resize:none;overflow:hidden;white-space:pre-wrap;overflow-wrap:anywhere;box-sizing:border-box;}'
      + '.cc-todo-item.is-done .cc-todo-text{text-decoration:line-through;color:rgba(7,31,53,.45);}'
      + '.cc-todo-del{flex:none;margin-top:3px;border:0;background:transparent;color:rgba(7,31,53,.35);font-size:18px;line-height:1;cursor:pointer;padding:2px 6px;border-radius:6px;visibility:hidden;}'
      + '.cc-todo-item:hover .cc-todo-del,.cc-todo-item:focus-within .cc-todo-del{visibility:visible;}'
      + '.cc-todo-del:hover{color:#b3261e;background:rgba(179,38,30,.08);}'
      + '.cc-todo-plus{flex:none;width:18px;margin-top:3px;text-align:center;color:rgba(7,31,53,.4);font-size:18px;}'
      + '.cc-todo-new::placeholder{color:rgba(7,31,53,.4);}'
      + '.cc-todo[data-count]:not([data-count=""])::after{content:attr(data-count) " done";position:absolute;top:-22px;right:4px;font-size:12px;color:rgba(7,31,53,.5);}';
    document.head.appendChild(st);
    watch(document.body);
    new MutationObserver(function(muts){
      muts.forEach(function(m){ Array.prototype.forEach.call(m.addedNodes, function(n){ if (n.nodeType === 1) watch(n); }); });
    }).observe(document.body, { childList: true, subtree: true });
  }
  if (document.body) start(); else document.addEventListener('DOMContentLoaded', start);

  window.ccTodoBox = { sync: sync, parse: parse, serialize: serialize, openOnly: openOnly };
})();
