/* ChordPro source -> AST. No rendering here, just structure. */

var ChordProParser = (function () {
  "use strict";

  var DIRECTIVE_LINE_RE = /^\s*\{\s*([^:}\s]+)\s*(?::\s*|\s+)?([^}]*)\}\s*$/;
  var INLINE_CHORD_RE = /\[([^\]]*)\]/g;

  function parseDirectiveToken(raw) {
    // raw like "start_of_verse-soprano!" or "comment" or "define-ukulele"
    var negated = false;
    var name = raw;
    if (name.indexOf("-") !== -1) {
      var parts = name.split("-");
      name = parts.shift();
      var selector = parts.join("-");
      if (selector.charAt(selector.length - 1) === "!") {
        negated = true;
        selector = selector.slice(0, -1);
      }
      return { name: name, selector: selector, negated: negated };
    }
    return { name: name, selector: null, negated: false };
  }

  // Parses "src=\"a.jpg\" scale=\"50%\"" style attribute strings into an object.
  function parseAttrs(str) {
    var attrs = {};
    var re = /(\w[\w-]*)\s*=\s*"([^"]*)"|(\w[\w-]*)\s*=\s*(\S+)/g;
    var m;
    var found = false;
    while ((m = re.exec(str))) {
      found = true;
      if (m[1]) attrs[m[1]] = m[2];
      else attrs[m[3]] = m[4];
    }
    return found ? attrs : null;
  }

  function parseDirectiveLine(line) {
    var m = DIRECTIVE_LINE_RE.exec(line);
    if (!m) return null;
    var tok = parseDirectiveToken(m[1]);
    var canonical = ChordProDirectives.canonicalize(tok.name);
    var valueRaw = (m[2] || "").trim();
    var attrs = parseAttrs(valueRaw);
    return {
      type: "directive",
      rawName: tok.name,
      name: canonical,
      selector: tok.selector,
      negated: tok.negated,
      value: valueRaw,
      attrs: attrs
    };
  }

  function parseLyricLine(line) {
    INLINE_CHORD_RE.lastIndex = 0;
    var matches = [];
    var m;
    while ((m = INLINE_CHORD_RE.exec(line))) matches.push(m);

    if (matches.length === 0) {
      return { type: "line", cells: [{ chord: null, text: line }], raw: line };
    }

    var cells = [];
    var pos = 0;
    for (var i = 0; i < matches.length; i++) {
      var match = matches[i];
      var textBefore = line.slice(pos, match.index); // only ever non-empty when i === 0
      var bracketContent = match[1];
      var nextStart = match.index + match[0].length;
      var afterEnd = (i + 1 < matches.length) ? matches[i + 1].index : line.length;
      var textAfter = line.slice(nextStart, afterEnd);

      if (textBefore) cells.push({ chord: null, text: textBefore });

      if (bracketContent.charAt(0) === "*") {
        cells.push({ chord: null, annotation: bracketContent.slice(1), text: textAfter });
      } else {
        cells.push({ chord: bracketContent, text: textAfter });
      }
      pos = afterEnd;
    }
    return { type: "line", cells: cells, raw: line };
  }

  // ---- Grid sections ({start_of_grid} ... {end_of_grid}) ----
  // A grid line is space-separated tokens: bar symbols (| || |. |: :| :|: |1 :|2 :|2>) and cells
  // (a chord, "." empty beat, "/" chord played but not written, "%" / "%%" measure repeats,
  // "C~G" several chords in one cell). Text before the first bar is the left margin, text after
  // the last bar the right margin; a line with no bar at all is margin text only. A strum line
  // has S (or s, which also hides the bars) right after its first bar.
  var GRID_BAR_RE = /^(\|\||\|\.|\|:|:\|:|:\|\d*>?|\|\d+>?|\|)$/;
  var GRID_SHAPE_RE = /^\s*(?:(\d+)\s*\+\s*)?(\d+)(?:\s*x\s*(\d+))?(?:\s*\+\s*(\d+))?\s*$/i;
  var STRUM_RE = /^(up|u|dn|d)([+xas]*)$/i;

  function parseGridShape(str) {
    var m = GRID_SHAPE_RE.exec(str || "");
    if (!m) return null;
    var measures = m[3] ? parseInt(m[2], 10) : 1;
    var beats = m[3] ? parseInt(m[3], 10) : parseInt(m[2], 10);
    return { left: m[1] ? parseInt(m[1], 10) : 0, measures: measures, beats: beats, right: m[4] ? parseInt(m[4], 10) : 0 };
  }

  function parseGridBar(tok) {
    var m = /^(:?\|)(\d+)(>?)$/.exec(tok) || /^(:\|)(\d*)(>?)$/.exec(tok);
    if (m && (m[2] || m[1] === ":|")) {
      return { type: "bar", bar: m[1] === ":|" ? "repeat-end" : "single", volta: m[2] || null, voltaAlign: !!m[3] };
    }
    var kinds = { "|": "single", "||": "double", "|.": "end", "|:": "repeat-start", ":|:": "repeat-both" };
    return { type: "bar", bar: kinds[tok] || "single", volta: null, voltaAlign: false };
  }

  function stripBrackets(tok) {
    var m = /^\[([^\]]+)\]$/.exec(tok);
    return m ? m[1] : tok;
  }

  function parseGridCell(tok, strum) {
    if (strum) {
      if (tok === ".") return { type: "cell", kind: "empty" };
      var sm = STRUM_RE.exec(tok);
      if (sm) {
        var mods = sm[2].toLowerCase();
        return { type: "cell", kind: "strum", dir: /^u/i.test(sm[1]) ? "up" : "down",
          accent: mods.indexOf("+") !== -1, muted: mods.indexOf("x") !== -1,
          arpeggio: mods.indexOf("a") !== -1, staccato: mods.indexOf("s") !== -1 };
      }
      return { type: "cell", kind: "text", text: tok };
    }
    if (tok === ".") return { type: "cell", kind: "empty" };
    if (tok === "/") return { type: "cell", kind: "slash" };
    if (tok === "%") return { type: "cell", kind: "repeat1" };
    if (tok === "%%") return { type: "cell", kind: "repeat2" };
    var parts = tok.split("~").map(stripBrackets).filter(function (p) { return p !== ""; });
    if (!parts.length) return { type: "cell", kind: "empty" };
    return { type: "cell", kind: "chords", chords: parts.map(function (p) { return { chord: p === "." || p === "/" ? null : p, mark: p }; }) };
  }

  function isCellLike(tok) {
    if (tok === "." || tok === "/" || tok === "%" || tok === "%%") return true;
    return tok.split("~").every(function (p) {
      p = stripBrackets(p);
      return p === "." || p === "/" || (typeof ChordTheory !== "undefined" ? ChordTheory.isChord(p) : /^[A-G]/.test(p));
    });
  }

  function parseGridLine(raw) {
    var toks = raw.trim().split(/\s+/).filter(Boolean);
    var first = -1, last = -1;
    for (var i = 0; i < toks.length; i++) {
      if (GRID_BAR_RE.test(toks[i])) { if (first === -1) first = i; last = i; }
    }
    if (first === -1) return { margin: raw.trim(), items: [], right: "", strum: false, hideBars: false };
    var margin = toks.slice(0, first).join(" ");
    var tail = toks.slice(last + 1);
    // Leniency: a missing closing bar ("| A . . . | D . . .") keeps its cells instead of turning
    // them into right-margin text; only non-chord text ("x2", "(repeat)") goes in the margin.
    var right = "";
    var end = last;
    if (tail.length && tail.every(isCellLike)) end = toks.length - 1;
    else right = tail.join(" ");
    var strum = false, hideBars = false;
    var body = toks.slice(first, end + 1);
    if (body.length > 1 && (body[1] === "S" || body[1] === "s")) {
      strum = true; hideBars = body[1] === "s";
      body.splice(1, 1);
    }
    var items = body.map(function (tok) {
      return GRID_BAR_RE.test(tok) ? parseGridBar(tok) : parseGridCell(tok, strum);
    });
    return { margin: margin, items: items, right: right, strum: strum, hideBars: hideBars };
  }

  function tokenize(source) {
    var lines = source.split(/\r\n|\r|\n/);
    var nodes = [];
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i];
      if (/^\s*#/.test(line)) {
        nodes.push({ type: "comment-line", raw: line });
      } else if (line.trim() === "") {
        nodes.push({ type: "empty" });
      } else if (/^\s*\{.*\}\s*$/.test(line)) {
        var d = parseDirectiveLine(line);
        nodes.push(d || parseLyricLine(line));
      } else {
        nodes.push(parseLyricLine(line));
      }
      nodes[nodes.length - 1].srcLine = i; // source line number, used for synchronized scrolling
    }
    return nodes;
  }

  // Groups start_of_X / end_of_X directive pairs (and the dedicated short aliases already
  // canonicalized to start_of_x/end_of_x) into environment container nodes. Lenient: an
  // environment left open at EOF is auto-closed.
  function groupEnvironments(nodes) {
    var root = { type: "root", children: [] };
    var stack = [root];

    function currentEnv() { return stack[stack.length - 1]; }

    // Inside a tab/grid/delegated raw environment, lines are kept verbatim (no chord parsing).
    var RAW_ENVS = { tab: true, grid: true, abc: true, ly: true, svg: true, textblock: true };

    nodes.forEach(function (node) {
      if (node.type === "directive" && /^start_of_/.test(node.name)) {
        var envName = node.name.replace(/^start_of_/, "");
        var label = (node.attrs && node.attrs.label) || (!node.attrs && node.value) || null;
        var env = { type: "environment", name: envName, label: label, selector: node.selector, negated: node.negated, children: [], srcLine: node.srcLine };
        if (envName === "grid") {
          // {start_of_grid: 1+4x4+1} (legacy) or {start_of_grid shape="4x4" label="Intro"}
          var shapeStr = (node.attrs && node.attrs.shape) || (!node.attrs && GRID_SHAPE_RE.test(node.value) ? node.value : null);
          if (!node.attrs && shapeStr) env.label = null;
          env.shape = parseGridShape(shapeStr);
        }
        currentEnv().children.push(env);
        stack.push(env);
        return;
      }
      if (node.type === "directive" && /^end_of_/.test(node.name)) {
        var closeName = node.name.replace(/^end_of_/, "");
        // pop until matching env name found, or just pop one level if no match (lenient)
        for (var i = stack.length - 1; i > 0; i--) {
          if (stack[i].type === "environment" && stack[i].name === closeName) {
            stack.length = i;
            return;
          }
        }
        if (stack.length > 1) stack.pop();
        return;
      }
      var env = currentEnv();
      if (env.type === "environment" && RAW_ENVS[env.name] && node.type === "line") {
        node.raw_only = true;
        if (env.name === "grid") node.grid = parseGridLine(node.raw);
      }
      env.children.push(node);
    });

    return root;
  }

  function parse(source) {
    return groupEnvironments(tokenize(source));
  }

  return {
    parse: parse,
    tokenize: tokenize,
    parseDirectiveLine: parseDirectiveLine,
    parseLyricLine: parseLyricLine,
    parseGridLine: parseGridLine
  };
})();
