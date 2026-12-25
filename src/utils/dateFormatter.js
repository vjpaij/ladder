/**
 * Standard Date Formatter to output DD-MM-YYYY (e.g. 24-10-2022)
 */
export function formatDateDDMMYYYY(dateStr) {
  if (!dateStr) return '—';
  
  const str = String(dateStr).trim();

  // If already DD-MM-YYYY format
  if (/^\d{2}-\d{2}-\d{4}$/.test(str)) return str;

  // Try parsing ISO or Date string
  try {
    const d = new Date(str);
    if (!isNaN(d.getTime())) {
      const day = String(d.getDate()).padStart(2, '0');
      const month = String(d.getMonth() + 1).padStart(2, '0');
      const year = d.getFullYear();
      return `${day}-${month}-${year}`;
    }
  } catch (e) {
    // Proceed to string-split fallback
  }

  // Manual fallback for YYYY-MM-DD strings
  const parts = str.split(/[-T /]/);
  if (parts.length >= 3) {
    if (parts[0].length === 4) {
      return `${parts[2].padStart(2, '0')}-${parts[1].padStart(2, '0')}-${parts[0]}`;
    }
    if (parts[2].length === 4) {
      return `${parts[0].padStart(2, '0')}-${parts[1].padStart(2, '0')}-${parts[2]}`;
    }
  }

  return str;
}

/**
 * Standard Quote Badge Date Formatter to output DD MMM YYYY (e.g. 27 Aug 2026)
 */
export function formatQuoteBadgeDate(dateStr) {
  if (!dateStr) return null;
  const str = String(dateStr).trim();
  try {
    const parts = str.split(/[-T /]/);
    if (parts.length >= 3) {
      let day, month, year;
      if (parts[0].length === 4) {
        year = parts[0];
        month = parts[1];
        day = parts[2];
      } else {
        day = parts[0];
        month = parts[1];
        year = parts[2];
      }
      const mNum = parseInt(month, 10);
      if (!isNaN(mNum) && mNum >= 1 && mNum <= 12) {
        const d = new Date(Date.UTC(parseInt(year, 10), mNum - 1, parseInt(day, 10)));
        return d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' });
      }
    }
    const d = new Date(str);
    if (!isNaN(d.getTime())) {
      return d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
    }
  } catch (e) {
    // Return original string on unparseable date
  }
  return str;
}

/**
 * Unified Quote Badge Status Evaluator
 * Evaluates whether a quote date matches today or the latest completed trading session
 * and returns the appropriate styling flag (isUpToDate) and label (Today / Latest / As of).
 *
 * Accepts optional `expectedLastTradingDay` (ISO YYYY-MM-DD from backend `summary.marketStatus.*.lastTradingDay`)
 * so frontend badges stay 100% synced with the backend dynamic market calendar (including NSE/NYSE holidays).
 */
function computeGoodFridayISO(year) {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  const dt = new Date(Date.UTC(year, month - 1, day));
  dt.setUTCDate(dt.getUTCDate() - 2);
  return dt.toISOString().slice(0, 10);
}

function isFallbackNseHoliday(isoDate) {
  const mmdd = isoDate.slice(5, 10);
  if (['01-26', '04-14', '05-01', '08-15', '10-02', '12-25'].includes(mmdd)) return true;
  const y = parseInt(isoDate.slice(0, 4), 10);
  return Number.isFinite(y) && isoDate === computeGoodFridayISO(y);
}

export function getQuoteBadgeStatus(dateInput, expectedLastTradingDay = null) {
  if (!dateInput) return { isUpToDate: false, isToday: false, isLastTradingDay: false, label: '', formattedDate: '' };

  const formattedDate = formatQuoteBadgeDate(dateInput) || String(dateInput);
  const now = new Date();
  const istDateFmt = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' });
  const todayISO = istDateFmt.format(now);
  const [ty, tm, td] = todayISO.split('-');
  const todayFormatted = `${td}-${tm}-${ty}`;
  const todayShort = new Date(Date.UTC(Number(ty), Number(tm) - 1, Number(td))).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' });

  let lastISO = null;
  if (expectedLastTradingDay && /^\d{4}-\d{2}-\d{2}$/.test(String(expectedLastTradingDay).slice(0, 10))) {
    lastISO = String(expectedLastTradingDay).slice(0, 10);
  } else {
    const istTimeFmt = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Kolkata',
      hour: 'numeric',
      minute: 'numeric',
      hour12: false
    });
    const parts = istTimeFmt.formatToParts(now);
    const hour = parseInt(parts.find(p => p.type === 'hour')?.value || '0', 10);
    const minute = parseInt(parts.find(p => p.type === 'minute')?.value || '0', 10);
    const isPreMarket = (hour * 60 + minute) < 555; // Before 09:15 AM IST

    const cursor = new Date(`${todayISO}T12:00:00Z`);
    if (isPreMarket) cursor.setUTCDate(cursor.getUTCDate() - 1);
    for (let i = 0; i < 15; i++) {
      const iso = cursor.toISOString().slice(0, 10);
      const dow = cursor.getUTCDay();
      if (dow !== 0 && dow !== 6 && !isFallbackNseHoliday(iso)) {
        lastISO = iso;
        break;
      }
      cursor.setUTCDate(cursor.getUTCDate() - 1);
    }
    if (!lastISO) lastISO = todayISO;
  }

  const [ly, lm, ld] = lastISO.split('-');
  const lastFormatted = `${ld}-${lm}-${ly}`;
  const lastShort = new Date(Date.UTC(Number(ly), Number(lm) - 1, Number(ld))).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' });

  // Normalize strings for matching (e.g. Sept vs Sep, dashes vs slashes)
  const normalize = (s) => (s || '').toLowerCase().replace(/sept/g, 'sep').replace(/[^a-z0-9]/g, '');

  const nInput = normalize(String(dateInput));
  const nFormatted = normalize(formattedDate);

  const matchesAny = (...targets) => targets.some(t => {
    const nt = normalize(t);
    return nt === nInput || nt === nFormatted;
  });

  const isToday = matchesAny(todayISO, todayFormatted, todayShort);
  const isLastTradingDay = matchesAny(lastISO, lastFormatted, lastShort);
  const isUpToDate = isToday || isLastTradingDay;

  let label = `As of ${formattedDate}`;
  if (isToday) {
    label = `Today (${formattedDate})`;
  } else if (isLastTradingDay) {
    label = `Latest (${formattedDate})`;
  }

  return {
    isUpToDate,
    isToday,
    isLastTradingDay,
    label,
    formattedDate
  };
}

export default formatDateDDMMYYYY;
