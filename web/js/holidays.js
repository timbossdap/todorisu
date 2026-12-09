/* holidays.js — built-in public holidays for the calendar.
 *
 * The app is offline-first, so instead of fetching a holiday service this
 * resolves a year's public holidays from rule tables: fixed dates, Easter
 * offsets (Good Friday / Easter Monday), and "nth weekday of a month" rules.
 * The moon-based holidays come from two places:
 *   1. date.nager.at (CORS-open, no key) for regions it publishes, cached for
 *      30 days in localStorage so the calendar still works offline;
 *   2. computed estimates from the lunar cycles below (Chinese New Year and
 *      Vesak from new/full moon instants, the Islamic dates from the tabular
 *      Hijri calendar) for regions the API does not cover, e.g. MY.
 * Computed entries carry estimated: true, because official dates are announced
 * by sighting and can land a day either side.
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

  var REGION_KEY = "calendar_holiday_region";

  function localeRegion() {
    try {
      var locale = navigator.languages && navigator.languages[0] ? navigator.languages[0] : navigator.language;
      var parts = String(locale || "").split(/[-_]/);
      var region = parts.length > 1 ? parts[1].toUpperCase() : "";
      if (REGIONS[region]) return region;
    } catch (err) {}
    return "";
  }

  /** The country picked in the calendar's left menu, or the device's locale. */
  function detectRegion() {
    try {
      var saved = localStorage.getItem(REGION_KEY);
      if (saved === "AUTO") return localeRegion();
      if (saved && REGIONS[saved]) return saved;
    } catch (err) {}
    return localeRegion();
  }

  /** "AUTO" when the device locale has not been overridden. */
  function savedRegion() {
    try {
      var saved = localStorage.getItem(REGION_KEY);
      if (saved === "AUTO" || (saved && REGIONS[saved])) return saved;
    } catch (err) {}
    return "AUTO";
  }

  function setRegion(code) {
    try {
      localStorage.setItem(REGION_KEY, code || "AUTO");
    } catch (err) {}
    cache = {};
  }

  /** The countries the picker offers, sorted by name. */
  function regionOptions() {
    var out = [];
    Object.keys(REGIONS).forEach(function (code) {
      var name = code;
      try {
        name = new Intl.DisplayNames([navigator.language || "en"], { type: "region" }).of(code) || code;
      } catch (err) {}
      out.push({ code: code, name: name });
    });
    out.sort(function (a, b) { return a.name.localeCompare(b.name); });
    return out;
  }

  var cache = {};

  /** Public holidays for a year as [{ key, name }] sorted by date. */
  function forYear(year, region) {
    var code = region || detectRegion();
    var apiList = cachedApiYear(year, code);
    var cacheKey = year + "|" + code + "|" + (apiList ? apiList.length : 0);
    if (cache[cacheKey]) return cache[cacheKey];

    var table = REGIONS[code];
    var rules = table ? table.rules : DEFAULT_RULES;
    var seen = {};
    var list = [];

    function push(date, name, estimated) {
      if (!date || date.getFullYear() !== year) return;
      var k = key(date);
      if (seen[k + name]) return;
      seen[k + name] = true;
      var entry = { key: k, name: name };
      if (estimated) entry.estimated = true;
      list.push(entry);
    }

    rules.forEach(function (rule) {
      var date = resolveRule(rule, year);
      if (table && table.ob) date = observed(date);
      else if (table && table.sh) date = shiftToWeekday(date);
      push(date, rule.name);
    });

    if (apiList) {
      // Official list for this region: it already carries the lunar dates.
      apiList.forEach(function (holiday) {
        push(new Date(holiday.key + "T00:00:00"), holiday.name);
      });
    } else {
      // Offline or an uncovered region: compute the moon-based ones instead.
      lunarEntries(year, code).forEach(function (entry) {
        push(entry.date, entry.name, true);
      });
    }

    list.sort(function (a, b) {
      return a.key.localeCompare(b.key) || a.name.localeCompare(b.name);
    });
    cache[cacheKey] = list;
    return list;
  }

  /* ---------- lunar holidays ---------- */

  // Regions whose calendar includes the Chinese lunisolar festivals, and the
  // subset that also keeps the Islamic dates.
  var CHINESE_REGIONS = { MY: true, SG: true, ID: true, BN: true, HK: true, TW: true, CN: true, KR: true };
  var ISLAMIC_REGIONS = { MY: true, SG: true, ID: true, BN: true };

  function toJulian(date) {
    return date.getTime() / 86400000 + 2440587.5;
  }

  function fromJulian(jd) {
    return new Date(Math.round((jd - 2440587.5) * 86400000));
  }

  /**
   * Instant of the k-th new moon after 2000-01-06 (Meeus, Astronomical
   * Algorithms ch. 49, main periodic terms). Returns a UTC date rounded to the
   * day, which is enough to place a holiday on the calendar.
   */
  function newMoonJD(k) {
    var T = k / 1236.85;
    var jde = 2451550.09766 + 29.530588861 * k + 0.00015437 * T * T
      - 0.000000150 * T * T * T + 0.00000000073 * T * T * T * T;
    var rad = Math.PI / 180;
    var E = 1 - 0.002516 * T - 0.0000074 * T * T;
    var M = (2.5534 + 29.1053567 * k - 0.0000014 * T * T - 0.00000011 * T * T * T) * rad;
    var Mp = (201.5643 + 385.81693528 * k + 0.0107582 * T * T + 0.00001238 * T * T * T) * rad;
    var F = (160.7108 + 390.67050284 * k - 0.0016118 * T * T - 0.00000227 * T * T * T) * rad;
    var Om = (124.7746 - 1.56375588 * k + 0.0020672 * T * T + 0.00000215 * T * T * T) * rad;
    jde += -0.4072 * Math.sin(Mp) + 0.17241 * E * Math.sin(M)
      + 0.01608 * Math.sin(2 * Mp) + 0.01039 * Math.sin(2 * F)
      + 0.00739 * E * Math.sin(Mp - M) - 0.00514 * E * Math.sin(Mp + M)
      + 0.00208 * E * E * Math.sin(2 * M) - 0.00111 * Math.sin(Mp - 2 * F)
      - 0.00057 * Math.sin(Mp + 2 * F) + 0.00056 * E * Math.sin(2 * Mp + M)
      - 0.00042 * Math.sin(3 * Mp) + 0.00042 * E * Math.sin(M + 2 * F)
      + 0.00038 * E * Math.sin(M - 2 * F) - 0.00024 * E * Math.sin(2 * Mp - M)
      - 0.00017 * Math.sin(Om) - 0.00007 * Math.sin(Mp + 2 * M)
      + 0.00004 * Math.sin(2 * Mp - 2 * F) + 0.00004 * Math.sin(3 * M)
      + 0.00003 * Math.sin(Mp + M - 2 * F) + 0.00003 * Math.sin(2 * Mp + 2 * F)
      - 0.00003 * Math.sin(Mp + M + 2 * F) + 0.00003 * Math.sin(Mp - M + 2 * F)
      - 0.00002 * Math.sin(Mp - M - 2 * F) - 0.00002 * Math.sin(3 * Mp + M)
      + 0.00002 * Math.sin(4 * Mp);
    return jde;
  }

  /** Full moon instants, from the new moon series plus half a lunation. */
  function fullMoonJD(k) {
    return newMoonJD(k + 0.5) - 0.0062 + 0.0;
  }

  /** k value for the new moon nearest a date, then step to neighbours. */
  function newMoonsBetween(start, end) {
    var out = [];
    var k = Math.floor((toJulian(start) - 2451550.09766) / 29.530588861) - 2;
    for (var i = 0; i < 6; i += 1, k += 1) {
      var d = fromJulian(newMoonJD(k + 1));
      if (d >= start && d <= end) out.push(d);
    }
    return out.sort(function (a, b) { return a - b; });
  }

  /** Chinese New Year: the second new moon after the December solstice. */
  function chineseNewYear(year) {
    var solstice = new Date(Date.UTC(year - 1, 11, 21));
    var moons = newMoonsBetween(solstice, new Date(Date.UTC(year, 1, 25)));
    var cny = moons[1] || moons[0];
    if (!cny) return null;
    return new Date(cny.getFullYear(), cny.getMonth(), cny.getDate());
  }

  /**
   * Vesak: the full moon of the lunar month Vesakha. In the years where May
   * holds two full moons the festival follows the second one (2026: 31 May),
   * so take the last May full moon rather than the first.
   */
  function vesakDay(year) {
    var start = new Date(Date.UTC(year, 3, 20));
    var k = Math.floor((toJulian(start) - 2451550.09766) / 29.530588861) - 2;
    var found = null;
    for (var i = 0; i < 7; i += 1, k += 1) {
      var d = fromJulian(fullMoonJD(k));
      if (d.getUTCMonth() === 4) found = d;
    }
    return found ? new Date(found.getUTCFullYear(), found.getUTCMonth(), found.getUTCDate()) : null;
  }

  /** Tabular Islamic (Kuwaiti algorithm) date for 1 Muharram of a Hijri year. */
  function hijriToGregorian(hy, hm, hd) {
    var jd = Math.floor((11 * hy + 3) / 30) + 354 * hy + 30 * hm
      - Math.floor((hm - 1) / 2) + hd + 1948440 - 385;
    var d = fromJulian(jd);
    return new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  }

  function hijriYearFor(year) {
    return Math.floor((year - 622) * 33 / 32);
  }

  function lunarEntries(year, region) {
    if (!CHINESE_REGIONS[region]) return [];
    var list = [];
    var cny = chineseNewYear(year);
    if (cny) list.push({ date: cny, name: "Chinese New Year" });
    var vesak = vesakDay(year);
    if (vesak) list.push({ date: vesak, name: "Vesak Day" });

    if (!ISLAMIC_REGIONS[region]) return list;

    // Islamic holidays: the tabular calendar can be a day out from the
    // announced dates, which is why they are marked as estimates.
    var hy = hijriYearFor(year);
    [hy - 1, hy, hy + 1].forEach(function (candidate) {
      list.push({ date: hijriToGregorian(candidate, 10, 1), name: "Eid al-Fitr" });
      list.push({ date: hijriToGregorian(candidate, 12, 10), name: "Eid al-Adha" });
      list.push({ date: hijriToGregorian(candidate, 1, 1), name: "Awal Muharram" });
      list.push({ date: hijriToGregorian(candidate, 3, 12), name: "Maulidur Rasul" });
    });
    return list;
  }

  /* ---------- date.nager.at, cached ---------- */

  var API_BASE = "https://date.nager.at/api/v3/PublicHolidays/";
  var CACHE_KEY = "calendar_holidays_api_v1";
  var CACHE_TTL = 30 * 24 * 60 * 60 * 1000;

  function readApiCache() {
    try {
      var raw = JSON.parse(localStorage.getItem(CACHE_KEY) || "{}");
      return raw && typeof raw === "object" ? raw : {};
    } catch (err) {
      return {};
    }
  }

  function writeApiCache(cache) {
    try {
      localStorage.setItem(CACHE_KEY, JSON.stringify(cache));
    } catch (err) {}
  }

  function cachedApiYear(year, region) {
    var entry = readApiCache()[year + "|" + region];
    return entry && Array.isArray(entry.list) ? entry.list : null;
  }

  /**
   * Fetch a year of official holidays for the region. Resolves to true when the
   * cache changed, so the caller knows to re-render once.
   */
  var inFlight = {};

  function refresh(year, region) {
    var code = region || detectRegion();
    if (!code || typeof fetch !== "function") return Promise.resolve(false);
    var flightKey = year + "|" + code;
    if (inFlight[flightKey]) return inFlight[flightKey];
    var cache = readApiCache();
    var slot = cache[year + "|" + code];
    if (slot && Date.now() - Number(slot.at || 0) < CACHE_TTL) return Promise.resolve(false);

    var request = fetch(API_BASE + year + "/" + code, { headers: { Accept: "application/json" } })
      .then(function (res) {
        if (!res.ok) return null;
        return res.json();
      })
      .then(function (json) {
        if (!Array.isArray(json) || !json.length) return false;
        var list = json
          .filter(function (h) {
            return h && h.date && (!h.types || h.types.indexOf("Public") !== -1);
          })
          .map(function (h) {
            return { key: String(h.date), name: String(h.localName || h.name || "Holiday") };
          });
        if (!list.length) return false;
        cache[year + "|" + code] = { at: Date.now(), list: list };
        writeApiCache(cache);
        return true;
      })
      .catch(function () {
        return false;
      })
      .then(function (changed) {
        delete inFlight[flightKey];
        return changed;
      });

    inFlight[flightKey] = request;
    return request;
  }

  window.CalendarHolidays = {
    forYear: forYear,
    refresh: refresh,
    region: detectRegion,
    savedRegion: savedRegion,
    setRegion: setRegion,
    regionOptions: regionOptions,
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
