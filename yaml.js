'use strict';
(function (root) {
  function err(no, msg) {
    var e = new Error('yaml: line ' + no + ': ' + msg);
    e.line = no;
    return e;
  }

  function stripComment(rest) {
    var inS = false, inD = false;
    for (var k = 0; k < rest.length; k++) {
      var c = rest[k];
      if (inD) { if (c === '\\') { k++; continue; } if (c === '"') inD = false; continue; }
      if (inS) { if (c === "'") { if (rest[k + 1] === "'") { k++; continue; } inS = false; } continue; }
      if (c === '"') { inD = true; continue; }
      if (c === "'") { inS = true; continue; }
      if (c === '#' && (k === 0 || rest[k - 1] === ' ')) return rest.slice(0, k);
    }
    return rest;
  }

  function rawIndent(raw, no) {
    var i = 0;
    while (i < raw.length && (raw[i] === ' ' || raw[i] === '\t')) i++;
    if (raw.slice(0, i).indexOf('\t') !== -1) throw err(no, 'found character that cannot start any token');
    return i;
  }

  function lineIndentContent(raw, no) {
    var i = rawIndent(raw, no);
    var rest = raw.slice(i);
    if (rest.trim() === '') return { indent: i, content: '', blank: true, no: no };
    var stripped = stripComment(rest).replace(/[ \t]+$/, '');
    if (stripped.trim() === '') return { indent: i, content: '', blank: true, no: no };
    return { indent: i, content: stripped, blank: false, no: no };
  }

  function current(lines, p) {
    while (p.i < lines.length) {
      var rec = lines[p.i];
      var lic = lineIndentContent(rec.raw, rec.no);
      if (lic.blank) { p.i++; continue; }
      return { lic: lic, idx: p.i };
    }
    return null;
  }

  function readQuoted(str, i, q, no) {
    var out = '', j = i + 1;
    while (true) {
      if (j >= str.length) throw err(no, 'found unexpected end of stream');
      var c = str[j];
      if (q === '"') {
        if (c === '\\') {
          var n = str[j + 1];
          if (n === undefined) throw err(no, 'found unexpected end of stream');
          var map = { n: '\n', '"': '"', '\\': '\\', t: '\t' };
          out += map[n] !== undefined ? map[n] : n;
          j += 2; continue;
        }
        if (c === '"') { j++; break; }
        out += c; j++;
      } else {
        if (c === "'") { if (str[j + 1] === "'") { out += "'"; j += 2; continue; } j++; break; }
        out += c; j++;
      }
    }
    return { value: out, i: j };
  }

  function parsePlainScalar(text) {
    if (text === '' || text === '~' || text === 'null') return null;
    if (text === 'true') return true;
    if (text === 'false') return false;
    if (/^-?\d+$/.test(text)) return parseInt(text, 10);
    if (/^-?(\d+\.\d+|\.\d+)$/.test(text)) return parseFloat(text);
    return text;
  }

  function skipSpaces(str, pos) { while (pos.i < str.length && str[pos.i] === ' ') pos.i++; }

  function flowParse(str, pos, no) {
    skipSpaces(str, pos);
    var c = str[pos.i];
    if (c === undefined) throw err(no, 'found unexpected end of stream');
    if (c === '{') return flowMap(str, pos, no);
    if (c === '[') return flowSeq(str, pos, no);
    if (c === '"' || c === "'") { var r = readQuoted(str, pos.i, c, no); pos.i = r.i; return r.value; }
    var start = pos.i;
    while (pos.i < str.length && ',]}'.indexOf(str[pos.i]) === -1) pos.i++;
    return parsePlainScalar(str.slice(start, pos.i).trim());
  }

  function flowMap(str, pos, no) {
    pos.i++; var obj = {};
    skipSpaces(str, pos);
    if (str[pos.i] === '}') { pos.i++; return obj; }
    while (true) {
      skipSpaces(str, pos);
      if (pos.i >= str.length) throw err(no, 'found unexpected end of stream');
      var key;
      if (str[pos.i] === '"' || str[pos.i] === "'") { var r = readQuoted(str, pos.i, str[pos.i], no); key = r.value; pos.i = r.i; }
      else { var s = pos.i; while (pos.i < str.length && str[pos.i] !== ':') pos.i++; key = str.slice(s, pos.i).trim(); }
      skipSpaces(str, pos);
      if (str[pos.i] !== ':') throw err(no, 'mapping values are not allowed in this context');
      pos.i++;
      obj[key] = flowParse(str, pos, no);
      skipSpaces(str, pos);
      if (str[pos.i] === ',') { pos.i++; continue; }
      if (str[pos.i] === '}') { pos.i++; break; }
      throw err(no, 'found unexpected end of stream');
    }
    return obj;
  }

  function flowSeq(str, pos, no) {
    pos.i++; var arr = [];
    skipSpaces(str, pos);
    if (str[pos.i] === ']') { pos.i++; return arr; }
    while (true) {
      arr.push(flowParse(str, pos, no));
      skipSpaces(str, pos);
      if (str[pos.i] === ',') { pos.i++; continue; }
      if (str[pos.i] === ']') { pos.i++; break; }
      throw err(no, 'found unexpected end of stream');
    }
    return arr;
  }

  function parseBlockScalar(lines, p, keyIndent, indicator) {
    var style = indicator[0], chomp = indicator.length > 1 ? indicator[1] : 'clip';
    var entries = [];
    while (p.i < lines.length) {
      var raw = lines[p.i].raw;
      if (raw.trim() === '') { entries.push({ blank: true, text: '' }); p.i++; continue; }
      var ind = rawIndent(raw, lines[p.i].no);
      if (ind <= keyIndent) break;
      entries.push({ blank: false, text: raw, indent: ind }); p.i++;
    }
    while (entries.length && entries[entries.length - 1].blank) entries.pop();
    if (entries.length === 0) return '';
    var base = 0;
    for (var e = 0; e < entries.length; e++) if (!entries[e].blank) { base = entries[e].indent; break; }
    var body;
    if (style === '|') {
      body = entries.map(function (x) { return x.blank ? '' : x.text.slice(base); }).join('\n');
    } else {
      var parts = [];
      entries.forEach(function (x, idx) {
        if (x.blank) parts.push('\n');
        else parts.push((idx > 0 && !entries[idx - 1].blank ? ' ' : '') + x.text.slice(base));
      });
      body = parts.join('');
    }
    if (chomp !== '-') body += '\n';
    return body;
  }

  function parseValueToken(text, no, indent, lines, p) {
    if (text === '|' || text === '|-' || text === '>' || text === '>-') return parseBlockScalar(lines, p, indent, text);
    if (text[0] === '{' || text[0] === '[') { var pos = { i: 0 }; return flowParse(text, pos, no); }
    if (text[0] === '"' || text[0] === "'") return readQuoted(text, 0, text[0], no).value;
    return parsePlainScalar(text);
  }

  function splitKeyValue(content, no) {
    var key, i;
    if (content[0] === '"' || content[0] === "'") {
      var r = readQuoted(content, 0, content[0], no);
      key = r.value; i = r.i;
    } else {
      var j = -1;
      for (var k = 0; k < content.length; k++) {
        if (content[k] === ':' && (k + 1 === content.length || content[k + 1] === ' ')) { j = k; break; }
      }
      if (j === -1) { var ne = new Error('notakey'); ne.notAKey = true; throw ne; }
      key = content.slice(0, j).trim(); i = j;
    }
    if (content[i] !== ':') { var ne2 = new Error('notakey'); ne2.notAKey = true; throw ne2; }
    return { key: key, after: content.slice(i + 1).trim() };
  }

  function looksLikeMappingKey(content) {
    try { splitKeyValue(content, 0); return true; } catch (e) { return false; }
  }

  function parseSequence(lines, p, indent, firstInline) {
    var items = [], first = true;
    while (true) {
      var content, no;
      if (first && firstInline) { content = firstInline.content; no = firstInline.no; }
      else {
        var cur = current(lines, p);
        if (cur === null || cur.lic.indent !== indent) break;
        content = cur.lic.content; no = cur.lic.no;
        if (!(content === '-' || content.indexOf('- ') === 0)) break;
        p.i = cur.idx + 1;
      }
      first = false;
      var rest = content === '-' ? '' : content.slice(2);
      var val;
      if (rest === '') {
        var child = current(lines, p);
        val = (child && child.lic.indent > indent) ? parseNode(lines, p, child.lic.indent) : null;
      } else {
        var restIndent = indent + (content.length - rest.length);
        if (rest === '|' || rest === '|-' || rest === '>' || rest === '>-') val = parseBlockScalar(lines, p, indent, rest);
        else if (rest === '-' || rest.indexOf('- ') === 0) val = parseSequence(lines, p, restIndent, { content: rest, no: no });
        else if (rest[0] !== '{' && rest[0] !== '[' && rest[0] !== '"' && rest[0] !== "'" && looksLikeMappingKey(rest)) val = parseMapping(lines, p, restIndent, { content: rest, no: no });
        else val = parseValueToken(rest, no, indent, lines, p);
      }
      items.push(val);
    }
    return items;
  }

  function parseMapping(lines, p, indent, firstInline) {
    var obj = {}, keyLines = {}, first = true;
    while (true) {
      var content, no;
      if (first && firstInline) { content = firstInline.content; no = firstInline.no; }
      else {
        var cur = current(lines, p);
        if (cur === null || cur.lic.indent !== indent) break;
        content = cur.lic.content; no = cur.lic.no;
        if (content === '-' || content.indexOf('- ') === 0) throw err(no, 'did not find expected key');
        p.i = cur.idx + 1;
      }
      first = false;
      var kv;
      try { kv = splitKeyValue(content, no); }
      catch (e) { if (e.notAKey) throw err(no, 'did not find expected key'); throw e; }
      if (Object.prototype.hasOwnProperty.call(keyLines, kv.key)) throw err(no, 'mapping key "' + kv.key + '" already defined at line ' + keyLines[kv.key]);
      keyLines[kv.key] = no;
      var val;
      if (kv.after === '') {
        var child = current(lines, p);
        if (child && child.lic.indent > indent) val = parseNode(lines, p, child.lic.indent);
        else if (child && child.lic.indent === indent && (child.lic.content === '-' || child.lic.content.indexOf('- ') === 0)) val = parseSequence(lines, p, indent);
        else val = null;
      } else {
        val = parseValueToken(kv.after, no, indent, lines, p);
      }
      obj[kv.key] = val;
    }
    return obj;
  }

  function parseNode(lines, p, indent) {
    var cur = current(lines, p);
    if (cur === null) return null;
    if (cur.lic.indent < indent) return null;
    if (cur.lic.indent !== indent) throw err(cur.lic.no, 'mapping values are not allowed in this context');
    var content = cur.lic.content;
    if (content === '-' || content.indexOf('- ') === 0) return parseSequence(lines, p, indent);
    if (content === '|' || content === '|-' || content === '>' || content === '>-') { p.i = cur.idx + 1; return parseBlockScalar(lines, p, indent, content); }
    if (content[0] === '{' || content[0] === '[') { p.i = cur.idx + 1; return parseValueToken(content, cur.lic.no, indent, lines, p); }
    if (looksLikeMappingKey(content) && content[0] !== '"' && content[0] !== "'") return parseMapping(lines, p, indent);
    if ((content[0] === '"' || content[0] === "'") && looksLikeMappingKey(content)) return parseMapping(lines, p, indent);
    p.i = cur.idx + 1;
    return parseValueToken(content, cur.lic.no, indent, lines, p);
  }

  function splitDocuments(text) {
    var rawLines = text.split('\n'), docs = [], cur = [];
    for (var idx = 0; idx < rawLines.length; idx++) {
      var no = idx + 1, raw = rawLines[idx];
      if (raw.charAt(raw.length - 1) === '\r') raw = raw.slice(0, -1);
      var trimmedEnd = raw.replace(/\s+$/, '');
      if (trimmedEnd === '---') { docs.push(cur); cur = []; continue; }
      if (trimmedEnd === '...') continue;
      cur.push({ no: no, raw: raw });
    }
    docs.push(cur);
    return docs;
  }

  function parseDocument(lines) {
    var p = { i: 0 };
    var cur = current(lines, p);
    if (cur === null) return { skip: true };
    var value = parseNode(lines, p, cur.lic.indent);
    var trailing = current(lines, p);
    if (trailing !== null) throw err(trailing.lic.no, 'mapping values are not allowed in this context');
    return { skip: false, value: value };
  }

  function parse(text) {
    var docs = splitDocuments(text), out = [];
    for (var i = 0; i < docs.length; i++) {
      var r = parseDocument(docs[i]);
      if (!r.skip) out.push(r.value);
    }
    return out;
  }

  var YAML = { parse: parse };
  var g = typeof window !== 'undefined' ? window : globalThis;
  g.YAML = YAML;
  if (typeof module !== 'undefined' && module.exports) module.exports = YAML;
})(typeof window !== 'undefined' ? window : globalThis);
