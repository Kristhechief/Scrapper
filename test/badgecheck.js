"use strict";
/* Local check: which badges of a badge JSON fire on our stream text.
 * usage: node test/badgecheck.js /path/to/badge.json
 */
var fs = require("fs");

var file = process.argv[2] || "/tmp/kingsize.json";
var doc = JSON.parse(fs.readFileSync(file, "utf8"));
var filters = doc.filters || [];
if (!filters.length && doc.imports) {
  for (var i = 0; i < doc.imports.length; i++) {
    filters = filters.concat(doc.imports[i].filters || []);
  }
}

// Nuvio's engine takes leading inline flags such as (?i) or (?is).
// Node does not, so move them to real regex flags.
function compile(list) {
  var out = [];
  for (var i = 0; i < list.length; i++) {
    var src = String(list[i].pattern || "");
    var flags = "";
    var m = /^\(\?([a-z]+)\)/.exec(src);
    if (m) {
      flags = m[1].replace(/[^is]/g, "");
      src = src.slice(m[0].length);
    }
    try {
      out.push({ name: list[i].name, group: list[i].groupId, re: new RegExp(src, flags) });
    } catch (e) {
      out.push({ name: list[i].name, group: list[i].groupId, bad: true });
    }
  }
  return out;
}
var re = compile(filters);

function hits(text) {
  var got = [];
  for (var i = 0; i < re.length; i++) {
    if (re[i].bad) continue;
    if (re[i].re.test(text)) got.push(re[i].name);
  }
  return got;
}

var samples = {
  torrentFightClub: {
    name: "1TamilMV • 1080p • 👤 120",
    title: "Fight Club (1999) • BluRay • x265 HEVC • DTS-HD MA 5.1 • DV HDR 10bit • Multi English French • 1.4 GB • 120 seeds • YTS",
    filename: "Fight.Club.1999.1080p.BluRay.x265.mkv",
  },
  torrentNewCam: {
    name: "1TamilMV • 480p • NEW • 👤 900",
    title: "Lockbox (2026) • NEW • HDRip • x264 AVC • AAC 2.0 • Tamil • 700 MB • 900 seeds • TamilRockers",
    filename: "Lockbox.2026.480p.HDRip.x264.mkv",
  },
  directInterstellar: {
    name: "1TamilMV Direct • 1080p",
    title: "Interstellar (2014) • 1080p • WEB-DL • x264 AVC • AAC 5.1 • Tamil English • 1.4 GB • DDL",
    filename: "Interstellar.2014.1080p.WEB-DL.mkv",
  },
};

var keys = Object.keys(samples);
for (var k = 0; k < keys.length; k++) {
  var s = samples[keys[k]];
  var joined = s.name + "\n" + s.title + "\n" + s.filename;
  console.log("== " + keys[k]);
  console.log("  name     :", hits(s.name).join(", ") || "-");
  console.log("  title    :", hits(s.title).join(", ") || "-");
  console.log("  filename :", hits(s.filename).join(", ") || "-");
  console.log("  joined   :", hits(joined).join(", ") || "-");
}
