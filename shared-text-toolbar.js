/* Formatting buttons for the plain-text assignment boxes.
 *
 * The boxes still store the same simple text the client renderer reads
 * ("[ ] step", "- point", "1. point", "**bold**", two spaces = one level of
 * indent), so nothing downstream changes. These buttons just type it for you:
 *
 *   To-do · Bullet · Numbered · Outdent · Indent · Bold
 *
 * Keys, while typing in a box that has the bar:
 *   Tab / Shift+Tab   indent / outdent the line(s)
 *   Enter             on a to-do or list line, starts the next one;
 *                     on an empty one, outdents it, then ends the list
 *   Ctrl/Cmd+B        bold
 *
 * Use:  TextToolbar.attach(textarea)
 */
(function(){
  'use strict';
  if (window.TextToolbar) return;

  var INDENT = '  ';
  var LINE_RE = /^([ \t]*)(\[[ xX]?\] |[-*•] |\d{1,3}[.)] )?(.*)$/;

  function css(){
    if (document.getElementById('ttbStyle')) return;
    var s = document.createElement('style');
    s.id = 'ttbStyle';
    s.textContent = ''
      + '.ttb{position:sticky;top:0;z-index:5;display:flex;flex-wrap:wrap;gap:4px;align-items:center;padding:6px;margin:0 0 6px;background:#fff;border:1px solid rgba(7,31,53,.12);border-radius:12px;box-sizing:border-box;}'
      + '.ttb[hidden]{display:none;}'
      + '.ttb-btn{all:unset;box-sizing:border-box;display:inline-flex;align-items:center;gap:6px;height:30px;padding:0 10px;border-radius:8px;font-family:"Muli","Mulish",system-ui,sans-serif;font-size:13px;font-weight:700;color:#071f35;cursor:pointer;white-space:nowrap;}'
      + '.ttb-btn:hover{background:rgba(7,31,53,.06);}'
      + '.ttb-btn:focus-visible{outline:2px solid rgba(0,113,227,.6);outline-offset:1px;}'
      + '.ttb-btn svg{width:16px;height:16px;flex:none;}'
      + '.ttb-sep{width:1px;height:18px;background:rgba(7,31,53,.12);margin:0 4px;}'
      + '.ttb-hint{margin-left:auto;padding:0 6px;font-size:11.5px;color:rgba(7,31,53,.4);font-family:"Muli","Mulish",system-ui,sans-serif;}'
      + '@media (max-width:560px){.ttb-btn span{display:none;}.ttb-hint{display:none;}}';
    document.head.appendChild(s);
  }

  var ICONS = {
    todo: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="14" height="14" rx="4"/><path d="M6.8 10.2l2.2 2.2 4.3-4.6"/></svg>',
    bullet: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="4.5" cy="5.5" r="1.2" fill="currentColor" stroke="none"/><circle cx="4.5" cy="10" r="1.2" fill="currentColor" stroke="none"/><circle cx="4.5" cy="14.5" r="1.2" fill="currentColor" stroke="none"/><path d="M8.5 5.5h8M8.5 10h8M8.5 14.5h8"/></svg>',
    num: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><text x="1.6" y="8" font-size="6.5" font-family="system-ui,sans-serif" font-weight="700" fill="currentColor" stroke="none">1</text><text x="1.4" y="16.5" font-size="6.5" font-family="system-ui,sans-serif" font-weight="700" fill="currentColor" stroke="none">2</text><path d="M8.5 5.5h8M8.5 14h8"/></svg>',
    outdent: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M9 4.5h8M9 10h8M9 15.5h8M6 7.5L3 10l3 2.5"/></svg>',
    indent: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M9 4.5h8M9 10h8M9 15.5h8M3 7.5L6 10l-3 2.5"/></svg>',
    bold: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linejoin="round"><path d="M6 3.8h5a3 3 0 010 6H6zM6 9.8h6a3.2 3.2 0 010 6.4H6z"/></svg>'
  };

  function parse(line){
    var m = line.match(LINE_RE);
    return { ws: m[1], mark: m[2] || '', body: m[3] };
  }
  function kindOf(mark){
    if (!mark) return '';
    if (mark[0] === '[') return 'todo';
    if (/\d/.test(mark[0])) return 'num';
    return 'bullet';
  }
  function markFor(kind, n){
    return kind === 'todo' ? '[ ] ' : kind === 'num' ? n + '. ' : '- ';
  }

  // The whole lines the selection touches.
  function lineRange(ta){
    var v = ta.value, s = ta.selectionStart, e = ta.selectionEnd;
    if (e > s && v[e - 1] === '\n') e--;      // a selection ending at a line break stops on the line above
    var start = v.lastIndexOf('\n', s - 1) + 1;
    var end = v.indexOf('\n', e); if (end === -1) end = v.length;
    return { start: start, end: end, lines: v.slice(start, end).split('\n') };
  }

  // Replace text in a way that keeps Undo working where the browser allows it.
  function put(ta, start, end, text, selStart, selEnd){
    ta.focus();
    ta.setSelectionRange(start, end);
    var ok = false;
    try { ok = document.execCommand('insertText', false, text); } catch (e) { ok = false; }
    if (!ok || ta.value.slice(start, start + text.length) !== text) {
      ta.setRangeText(text, start, end, 'end');
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    }
    ta.setSelectionRange(selStart, selEnd == null ? selStart : selEnd);
  }

  function setLines(ta, r, lines, caretFn){
    var text = lines.join('\n');
    if (r.lines.length === 1 && caretFn) { var c = caretFn(text); put(ta, r.start, r.end, text, r.start + c); }
    else put(ta, r.start, r.end, text, r.start, r.start + text.length);
  }

  function toggleList(ta, kind){
    var r = lineRange(ta);
    var single = r.lines.length === 1;
    var parts = r.lines.map(parse);
    var filled = parts.filter(function(p){ return p.mark || p.body.trim(); });
    var allOn = filled.length > 0 && filled.every(function(p){ return kindOf(p.mark) === kind; });
    var counters = {};
    var caretOld = ta.selectionStart - r.start;
    var out = parts.map(function(p){
      if (!single && !p.mark && !p.body.trim()) return p.ws + p.body;   // leave blank lines blank
      if (allOn) return p.ws + p.body;
      var n = counters[p.ws.length] = (counters[p.ws.length] || 0) + 1;
      return p.ws + markFor(kind, n) + p.body;
    });
    setLines(ta, r, out, function(text){
      // Keep the caret on the same character of the text it was in.
      var p = parts[0], before = p.ws.length + p.mark.length;
      var after = text.length - p.body.length;
      return Math.max(after, caretOld - before + after);
    });
  }

  function shift(ta, dir){
    var r = lineRange(ta);
    var single = r.lines.length === 1;
    var caretOld = ta.selectionStart - r.start;
    var delta = 0;
    var out = r.lines.map(function(l, i){
      if (!single && !l.trim()) return l;
      var next;
      if (dir > 0) next = INDENT + l;
      else if (l[0] === '\t') next = l.slice(1);
      else next = l.replace(/^ {1,2}/, '');
      if (i === 0) delta = next.length - l.length;
      return next;
    });
    setLines(ta, r, out, function(){ return Math.max(0, caretOld + delta); });
  }

  function bold(ta){
    var v = ta.value, s = ta.selectionStart, e = ta.selectionEnd;
    var sel = v.slice(s, e);
    if (sel.length > 4 && /^\*\*[\s\S]*\*\*$/.test(sel)) { var inner = sel.slice(2, -2); put(ta, s, e, inner, s, s + inner.length); return; }
    if (v.slice(s - 2, s) === '**' && v.slice(e, e + 2) === '**') { put(ta, s - 2, e + 2, sel, s - 2, s - 2 + sel.length); return; }
    // Bold the trimmed text so "**word **" never happens.
    var lead = sel.match(/^\s*/)[0], trail = sel.match(/\s*$/)[0];
    var core = sel.slice(lead.length, sel.length - trail.length);
    if (!core) { put(ta, s, e, '****', s + 2); return; }
    put(ta, s, e, lead + '**' + core + '**' + trail, s + lead.length + 2, s + lead.length + 2 + core.length);
  }

  // Enter on a to-do / list line carries the marker on.
  function enter(ta){
    var s = ta.selectionStart;
    if (s !== ta.selectionEnd) return false;
    var r = lineRange(ta);
    var p = parse(r.lines[0]);
    if (!p.mark) return false;
    var markEnd = r.start + p.ws.length + p.mark.length;
    if (s < markEnd) return false;
    if (!p.body.trim()) {
      // Empty item: step out a level, or end the list.
      if (p.ws) shift(ta, -1);
      else put(ta, r.start, r.end, '', r.start);
      return true;
    }
    var k = kindOf(p.mark);
    var next = k === 'num' ? (parseInt(p.mark, 10) + 1) + p.mark.replace(/^\d+/, '').replace(/\s+$/, '') + ' '
      : k === 'bullet' ? p.mark : '[ ] ';
    var ins = '\n' + p.ws + next;
    put(ta, s, s, ins, s + ins.length);
    return true;
  }

  function button(act, label, title){
    return '<button type="button" class="ttb-btn" data-ttb="' + act + '" title="' + title + '" aria-label="' + label + '">' + ICONS[act] + '<span>' + label + '</span></button>';
  }

  function attach(ta){
    if (!ta || ta.getAttribute('data-ttb') === 'on') return;
    ta.setAttribute('data-ttb', 'on');
    css();
    var mac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
    var bar = document.createElement('div');
    bar.className = 'ttb';
    bar.setAttribute('role', 'toolbar');
    bar.setAttribute('aria-label', 'Formatting');
    bar.innerHTML = button('todo', 'To-do', 'To-do checkbox')
      + button('bullet', 'Bullet', 'Bulleted list')
      + button('num', 'Numbered', 'Numbered list')
      + '<span class="ttb-sep"></span>'
      + button('outdent', 'Outdent', 'Outdent (Shift+Tab)')
      + button('indent', 'Indent', 'Indent (Tab)')
      + '<span class="ttb-sep"></span>'
      + button('bold', 'Bold', 'Bold (' + (mac ? '⌘' : 'Ctrl+') + 'B)')
      + '<span class="ttb-hint">Tab to indent</span>';
    ta.parentNode.insertBefore(bar, ta);

    // Keep the caret and selection in the box when a button is pressed.
    bar.addEventListener('mousedown', function(e){ if (e.target.closest('.ttb-btn')) e.preventDefault(); });
    bar.addEventListener('click', function(e){
      var b = e.target.closest('[data-ttb]'); if (!b) return;
      var a = b.getAttribute('data-ttb');
      if (a === 'todo' || a === 'bullet' || a === 'num') toggleList(ta, a);
      else if (a === 'indent') shift(ta, 1);
      else if (a === 'outdent') shift(ta, -1);
      else if (a === 'bold') bold(ta);
    });

    ta.addEventListener('keydown', function(e){
      if (e.isComposing || e.altKey) return;
      if (e.key === 'Tab' && !e.ctrlKey && !e.metaKey) { e.preventDefault(); shift(ta, e.shiftKey ? -1 : 1); return; }
      if (e.key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.metaKey) { if (enter(ta)) e.preventDefault(); return; }
      if ((e.key === 'b' || e.key === 'B') && (e.ctrlKey || e.metaKey) && !e.shiftKey) { e.preventDefault(); bold(ta); }
    });
  }

  window.TextToolbar = { attach: attach };
})();
