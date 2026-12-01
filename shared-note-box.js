// Coach note boxes (Wins, Coach's Objectives): used by the check-in notes
// page and the Check-ins tab of the client portal.
//
// Any <textarea data-note-box>:
//   - grows with its text, so there's no inner scrollbar;
//   - turns "- " (or "* ") at the start of a line into "• ";
//   - on Enter in a bullet line, starts the next line with "• ";
//     Enter on an empty bullet ends the list.
// Changes it makes fire a normal "input" event so the page saves as usual.
(function(){
  if (window.ccNoteBox) return;
  var BULLET = '• ';
  var SEL = 'textarea[data-note-box]';

  function fit(ta){
    if (!ta || !ta.isConnected || !ta.offsetParent) return;
    var y = window.scrollY;
    ta.style.height = 'auto';
    ta.style.height = (ta.scrollHeight + 2) + 'px';
    if (window.scrollY !== y) window.scrollTo(0, y);
  }

  function lineStart(v, i){ return v.lastIndexOf('\n', i - 1) + 1; }

  function fire(ta){ ta.dispatchEvent(new Event('input', { bubbles: true })); }

  // Capture phase: runs before the page's own input handler reads the value.
  document.addEventListener('input', function(e){
    var ta = e.target;
    if (!ta.matches || !ta.matches(SEL)) return;
    if (e.inputType === 'insertText' && e.data === ' ') {
      var pos = ta.selectionStart, v = ta.value, ls = lineStart(v, pos);
      var head = v.slice(ls, pos);
      if (head === '- ' || head === '* ') {
        ta.setRangeText(BULLET, ls, pos, 'end');
      }
    }
    fit(ta);
  }, true);

  document.addEventListener('keydown', function(e){
    var ta = e.target;
    if (e.key !== 'Enter' || e.shiftKey || e.altKey || e.ctrlKey || e.metaKey || e.isComposing) return;
    if (!ta.matches || !ta.matches(SEL) || ta.selectionStart !== ta.selectionEnd) return;
    var pos = ta.selectionStart, v = ta.value, ls = lineStart(v, pos);
    var line = v.slice(ls, pos);
    if (line.indexOf(BULLET) !== 0) return;
    e.preventDefault();
    if (line === BULLET && v.slice(pos, (v.indexOf('\n', pos) + 1 || v.length + 1) - 1).trim() === '') {
      ta.setRangeText('', ls, pos, 'end');          // empty bullet: end the list
    } else {
      ta.setRangeText('\n' + BULLET, pos, pos, 'end');
    }
    fire(ta);
  }, true);

  // Fit boxes as they appear or become visible (e.g. a folded day opening).
  var ro = window.ResizeObserver ? new ResizeObserver(function(entries){
    entries.forEach(function(en){
      var w = en.contentRect.width;
      if (en.target._ccW !== w) { en.target._ccW = w; fit(en.target); }
    });
  }) : null;
  function watch(root){
    if (!root.querySelectorAll) return;
    var list = root.matches && root.matches(SEL) ? [root] : root.querySelectorAll(SEL);
    Array.prototype.forEach.call(list, function(ta){
      if (ta._ccWatched) return;
      ta._ccWatched = true;
      if (ro) ro.observe(ta);
      fit(ta);
    });
  }
  function start(){
    watch(document.body);
    new MutationObserver(function(muts){
      muts.forEach(function(m){ Array.prototype.forEach.call(m.addedNodes, function(n){ if (n.nodeType === 1) watch(n); }); });
    }).observe(document.body, { childList: true, subtree: true });
  }
  if (document.body) start(); else document.addEventListener('DOMContentLoaded', start);

  window.ccNoteBox = { fit: fit };
})();
