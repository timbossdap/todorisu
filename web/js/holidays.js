/* holidays.js — built-in public holidays for the calendar.
 *
 * The app is offline-first, so instead of fetching a holiday service this
 * resolves a year's public holidays from rule tables: fixed dates, Easter
 * offsets (Good Friday / Easter Monday), and "nth weekday of a month" rules.
 * Moveable religious holidays that follow the lunar calendars (Eid, Chinese
 * New Year, Deepavali, Vesak) are not included — they need a per-year table,
 * and a wrong guess is worse than no entry.
 *
 * The region comes from the browser locale (en-GB -> GB), and anything we do
 * not know falls back to the international set: New Year, Good Friday, Easter
 * Monday, Christmas and Boxing Day.
 */
(function () {
  "use strict";

  // sh: shift a weekend holiday to the next free weekday (GB/AU/NZ/CA/IE style)
  // ob: US-style observed rule (Sat -> Fri, Sun -> Mon)
  var REGIONS = {
    US: {
      ob: true,
      rules: [
        { m: 1, d: 1, name: "New Year's Day" },
        { nth: [1, 1, 1], name: "Martin Luther King Jr. Day" },
        { nth: [3, 2, 1], name: "Presidents' Day" },
        { last: [5, 1], name: "Memorial Day" },
        { m: 6, d: 19, name: "Juneteenth" },
        { m: 7, d: 4, name: "Independence Day" },
        { nth: [1, 9, 1], name: "Labor Day" },
        { nth: [2, 10, 1], name: "Columbus Day" },
        { m: 11, d: 11, name: "Veterans Day" },
        { nth: [4, 11, 4], name: "Thanksgiving" },
        { m: 12, d: 25, name: "Christmas Day" }
      ]
    },
    GB: {
      sh: true,
      rules: [
        { m: 1, d: 1, name: "New Year's Day" },
        { easter: -2, name: "Good Friday" },
        { easter: 1, name: "Easter Monday" },
        { nth: [1, 5, 1], name: "Early May bank holiday" },
        { last: [5, 1], name: "Spring bank holiday" },
        { last: [8, 1], name: "Summer bank holiday" },
        { m: 12, d: 25, name: "Christmas Day" },
        { m: 12, d: 26, name: "Boxing Day" }
      ]
    },
    IE: {
      sh: true,
      rules: [
        { m: 1, d: 1, name: "New Year's Day" },
        { m: 3, d: 17, name: "St Patrick's Day" },
        { easter: 1, name: "Easter Monday" },
        { nth: [1, 5, 1], name: "May Day" },
        { nth: [1, 6, 1], name: "June bank holiday" },
        { nth: [1, 8, 1], name: "August bank holiday" },
        { last: [10, 1], name: "October bank holiday" },
        { m: 12, d: 25, name: "Christmas Day" },
        { m: 12, d: 26, name: "St Stephen's Day" }
      ]
    },
    AU: {
      sh: true,
      rules: [
        { m: 1, d: 1, name: "New Year's Day" },
        { m: 1, d: 26, name: "Australia Day" },
        { easter: -2, name: "Good Friday" },
        { easter: -1, name: "Easter Saturday" },
        { easter: 1, name: "Easter Monday" },
        { m: 4, d: 25, name: "Anzac Day" },
        { nth: [2, 6, 1], name: "King's Birthday" },
        { m: 12, d: 25, name: "Christmas Day" },
        { m: 12, d: 26, name: "Boxing Day" }
      ]
    },
    NZ: {
      sh: true,
      rules: [
        { m: 1, d: 1, name: "New Year's Day" },
        { m: 1, d: 2, name: "Day after New Year's Day" },
        { m: 2, d: 6, name: "Waitangi Day" },
        { easter: -2, name: "Good Friday" },
        { easter: 1, name: "Easter Monday" },
        { m: 4, d: 25, name: "Anzac Day" },
        { nth: [1, 6, 1], name: "King's Birthday" },
        { nth: [4, 10, 1], name: "Labour Day" },
        { m: 12, d: 25, name: "Christmas Day" },
        { m: 12, d: 26, name: "Boxing Day" }
      ]
    },
    CA: {
      sh: true,
      rules: [
        { m: 1, d: 1, name: "New Year's Day" },
        { easter: -2, name: "Good Friday" },
        { before: { m: 5, d: 25 }, weekday: 1, name: "Victoria Day" },
        { m: 7, d: 1, name: "Canada Day" },
        { nth: [1, 9, 1], name: "Labour Day" },
        { nth: [2, 10, 1], name: "Thanksgiving" },
        { m: 11, d: 11, name: "Remembrance Day" },
        { m: 12, d: 25, name: "Christmas Day" },
        { m: 12, d: 26, name: "Boxing Day" }
      ]
    },
    SG: {
      sh: true,
      rules: [
        { m: 1, d: 1, name: "New Year's Day" },
        { easter: -2, name: "Good Friday" },
        { m: 5, d: 1, name: "Labour Day" },
        { m: 8, d: 9, name: "National Day" },
        { m: 12, d: 25, name: "Christmas Day" }
      ]
    },
    MY: {
      sh: true,
      rules: [
        { m: 1, d: 1, name: "New Year's Day" },
        { m: 5, d: 1, name: "Labour Day" },
        { m: 8, d: 31, name: "Merdeka Day" },
        { m: 9, d: 16, name: "Malaysia Day" },
        { m: 12, d: 25, name: "Christmas Day" }
      ]
    },
    IN: {
      rules: [
        { m: 1, d: 26, name: "Republic Day" },
        { m: 8, d: 15, name: "Independence Day" },
        { m: 10, d: 2, name: "Gandhi Jayanti" },
        { m: 12, d: 25, name: "Christmas Day" }
      ]
    },
    PH: {
      rules: [
        { m: 1, d: 1, name: "New Year's Day" },
        { easter: -2, name: "Good Friday" },
        { m: 4, d: 9, name: "Araw ng Kagitingan" },
        { m: 5, d: 1, name: "Labour Day" },
        { m: 6, d: 12, name: "Independence Day" },
        { last: [8, 1], name: "National Heroes Day" },
        { m: 11, d: 30, name: "Bonifacio Day" },
        { m: 12, d: 25, name: "Christmas Day" },
        { m: 12, d: 30, name: "Rizal Day" }
      ]
    },
    DE: {
      rules: [
        { m: 1, d: 1, name: "Neujahr" },
        { easter: -2, name: "Karfreitag" },
        { easter: 1, name: "Ostermontag" },
        { m: 5, d: 1, name: "Tag der Arbeit" },
        { easter: 39, name: "Christi Himmelfahrt" },
        { easter: 50, name: "Pfingstmontag" },
        { m: 10, d: 3, name: "Tag der Deutschen Einheit" },
        { m: 12, d: 25, name: "1. Weihnachtstag" },
        { m: 12, d: 26, name: "2. Weihnachtstag" }
      ]
    }
  };

  var DEFAULT_RULES = [
    { m: 1, d: 1, name: "New Year's Day" },
    { easter: -2, name: "Good Friday" },
    { easter: 1, name: "Easter Monday" },
    { m: 12, d: 25, name: "Christmas Day" },
    { m: 12, d: 26, name: "Boxing Day" }
  ];

  function pad(n) {
    return String(n).padStart(2, "0");
  }

  function key(date) {
    return date.getFullYear() + "-" + pad(date.getMonth() + 1) + "-" + pad(date.getDate());
  }

  /** Anonymous Gregorian computus: Easter Sunday for a given year. */
  function easterSunday(year) {
    var a = year % 19;
    var b = Math.floor(year / 100);
    var c = year % 100;
    var d = Math.floor(b / 4);
    var e = b % 4;
    var f = Math.floor((b + 8) / 25);
    var g = Math.floor((b - f + 1) / 3);
    var h = (19 * a + b - d - g + 15) % 30;
    var i = Math.floor(c / 4);
    var k = c % 4;
    var l = (32 + 2 * e + 2 * i - h - k) % 7;
    var m = Math.floor((a + 11 * h + 22 * l) / 451);
    var month = Math.floor((h + l - 7 * m + 114) / 31);
    var day = ((h + l - 7 * m + 114) % 31) + 1;
    return new Date(year, month - 1, day);
  }

  function nthWeekday(year, month, weekday, nth) {
    // weekday: 0 = Sunday. nth: 1-based; negative counts from the end.
    if (nth > 0) {
      var first = new Date(year, month - 1, 1);
      var delta = (weekday - first.getDay() + 7) % 7;
      return new Date(year, month - 1, 1 + delta + (nth - 1) * 7);
    }
    var last = new Date(year, month, 0);
    var back = (last.getDay() - weekday + 7) % 7;
    return new Date(year, month - 1, last.getDate() - back + (nth + 1) * 7);
  }

  function resolveRule(rule, year) {
    if (rule.easter != null) {
      var e = easterSunday(year);
      return new Date(year, e.getMonth(), e.getDate() + rule.easter);
    }
    if (rule.nth) return nthWeekday(year, rule.nth[1], rule.nth[2], rule.nth[0]);
    if (rule.last) return nthWeekday(year, rule.last[0], rule.last[1], -1);
    if (rule.before) {
      // "the Monday on or before <date>" (Victoria Day)
      var edge = new Date(year, rule.before.m - 1, rule.before.d);
      var shift = (edge.getDay() - rule.weekday + 7) % 7;
      return new Date(year, rule.before.m - 1, rule.before.d - shift);
    }
    return new Date(year, rule.m - 1, rule.d);
  }

  function shiftToWeekday(date) {
    var d = new Date(date.getTime());
    while (d.getDay() === 0 || d.getDay() === 6) d.setDate(d.getDate() + 1);
    return d;
  }

  function observed(date) {
    var d = new Date(date.getTime());
    if (d.getDay() === 6) d.setDate(d.getDate() - 1);
    else if (d.getDay() === 0) d.setDate(d.getDate() + 1);
    return d;
  }

  function detectRegion() {
    try {
      var locale = navigator.languages && navigator.languages[0] ? navigator.languages[0] : navigator.language;
      var parts = String(locale || "").split(/[-_]/);
      var region = parts.length > 1 ? parts[1].toUpperCase() : "";
      if (REGIONS[region]) return region;
    } catch (err) {}
    return "";
  }

  var cache = {};

  /** Public holidays for a year as [{ key, name }] sorted by date. */
  function forYear(year, region) {
    var code = region || detectRegion();
    var cacheKey = year + "|" + code;
    if (cache[cacheKey]) return cache[cacheKey];

    var table = REGIONS[code];
    var rules = table ? table.rules : DEFAULT_RULES;
    var seen = {};
    var list = [];

    rules.forEach(function (rule) {
      var date = resolveRule(rule, year);
      if (table && table.ob) date = observed(date);
      else if (table && table.sh) date = shiftToWeekday(date);
      if (date.getFullYear() !== year) return;
      var k = key(date);
      if (seen[k + rule.name]) return;
      seen[k + rule.name] = true;
      list.push({ key: k, name: rule.name });
    });

    list.sort(function (a, b) {
      return a.key.localeCompare(b.key) || a.name.localeCompare(b.name);
    });
    cache[cacheKey] = list;
    return list;
  }

  window.CalendarHolidays = {
    forYear: forYear,
    region: detectRegion,
    regionName: function (code) {
      var r = code || detectRegion();
      if (!r) return "International";
      try {
        return new Intl.DisplayNames([navigator.language || "en"], { type: "region" }).of(r) || r;
      } catch (err) {
        return r;
      }
    }
  };
})();
