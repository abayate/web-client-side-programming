// Calendar export (RFC 5545). Deadlines become all-day events; accepted plan
// blocks become all-day "Study:" events. Works in Google Calendar, Outlook, Apple.
(function () {
  const esc = (s) => String(s ?? '').replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
  const day = (iso) => iso.replace(/-/g, '');
  const next = (iso) => { const d = new Date(iso + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + 1); return d.toISOString().slice(0, 10).replace(/-/g, ''); };
  // Lines over 75 octets must be folded.
  const fold = (line) => { const out = []; while (line.length > 74) { out.push(line.slice(0, 74)); line = ' ' + line.slice(74); } out.push(line); return out.join('\r\n'); };

  window.makeICS = function makeICS({ deadlines = [], blocks = [], stamp = new Date() }) {
    const dt = stamp.toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
    const ev = [];
    for (const d of deadlines) {
      ev.push(['BEGIN:VEVENT', `UID:dl-${d.id}@studypilot`, `DTSTAMP:${dt}`, `DTSTART;VALUE=DATE:${day(d.due)}`, `DTEND;VALUE=DATE:${next(d.due)}`,
        `SUMMARY:${esc(`${d.course}: ${d.title} (${d.type})`)}`, `DESCRIPTION:${esc(d.quote ? `From ${d.source || 'syllabus'}: "${d.quote}"` : 'Added in StudyPilot')}`,
        'BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${esc(d.title)} is due tomorrow`, 'TRIGGER:-P1D', 'END:VALARM', 'END:VEVENT']);
    }
    blocks.forEach((b, i) => {
      ev.push(['BEGIN:VEVENT', `UID:plan-${b.date}-${b.deadlineId}-${i}@studypilot`, `DTSTAMP:${dt}`, `DTSTART;VALUE=DATE:${day(b.date)}`, `DTEND;VALUE=DATE:${next(b.date)}`,
        `SUMMARY:${esc(`Study ${b.hours}h: ${b.title} (${b.course})`)}`, 'TRANSP:TRANSPARENT', 'END:VEVENT']);
    });
    const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Anthony Bayate//StudyPilot Team//EN', 'CALSCALE:GREGORIAN', 'X-WR-CALNAME:StudyPilot', ...ev.flat(), 'END:VCALENDAR'];
    return lines.map(fold).join('\r\n') + '\r\n';
  };
})();
