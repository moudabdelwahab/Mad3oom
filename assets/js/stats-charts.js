// Mad3oom statistics charts — inline SVG builders (no emoji, no CDN).
// Owner-approved model 2026-12-26. All values come from callers' real data.
(function (global) {
  'use strict';
  var ICONS = {
    revenue: '<path d="M12 2v20M17 6.5c-.8-1.2-2.6-2-5-2-3 0-5 1.6-5 3.8 0 5.4 10 2.9 10 7.9 0 2.2-2 3.8-5 3.8-2.4 0-4.2-.8-5-2"/>',
    users: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c.8-3.2 3.4-5 6.5-5s5.7 1.8 6.5 5"/><path d="M16 5.2a3.5 3.5 0 0 1 0 5.9M18.5 15.4c1.6.7 2.7 2.2 3 4.6"/>',
    ticket: '<path d="M3 9V7a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v2a3 3 0 0 0 0 6v2a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-2a3 3 0 0 0 0-6Z"/><path d="M13 5v2M13 11v2M13 17v2"/>',
    target: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1.2" fill="currentColor"/>',
    chat: '<path d="M21 12a8 8 0 0 1-8 8H4l-1 1V12a8 8 0 0 1 8-8h2a8 8 0 0 1 8 8Z"/><path d="M8.5 11h7M8.5 14.5h4"/>',
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3.5 2"/>',
    check: '<circle cx="12" cy="12" r="9"/><path d="m8.5 12.2 2.4 2.4 4.6-5"/>',
    building: '<rect x="5" y="3" width="14" height="18" rx="1"/><path d="M9 7h2M13 7h2M9 11h2M13 11h2M9 15h2M13 15h2M10 21v-3h4v3"/>',
    star: '<path d="m12 3 2.7 5.6 6.1.8-4.5 4.2 1.1 6-5.4-3-5.4 3 1.1-6L3.2 9.4l6.1-.8Z"/>',
    crown: '<path d="m3 8 4.5 4L12 5l4.5 7L21 8l-1.6 10H4.6Z"/><path d="M5 21h14"/>',
    flask: '<path d="M10 3h4M10 3v5.5L4.8 18a2 2 0 0 0 1.8 3h10.8a2 2 0 0 0 1.8-3L14 8.5V3"/><path d="M7.5 14h9"/>',
    repeat: '<path d="m17 2.5 3.5 3.5L17 9.5"/><path d="M20.5 6H8a4 4 0 0 0-4 4v1"/><path d="m7 21.5-3.5-3.5L7 14.5"/><path d="M3.5 18H16a4 4 0 0 0 4-4v-1"/>',
    chart: '<path d="M4 20V10M10 20V4M16 20v-8M22 20H2"/>',
    inbox: '<path d="M3 13h5l2 3h4l2-3h5"/><path d="M5 5h14l2 8v5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-5Z"/>',
    shield: '<path d="M12 3 5 5.8v5.4c0 4.6 3 7.9 7 9.8 4-1.9 7-5.2 7-9.8V5.8Z"/><path d="m9 11.8 2.2 2.2 4-4.4"/>',
    mail: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3.5 7 8.5 6 8.5-6"/>',
    store: '<path d="M4 10v10h16V10"/><path d="M3 6.5 5 3h14l2 3.5c0 1.7-1.3 3-3 3-1.2 0-2.2-.6-2.7-1.6-.5 1-1.5 1.6-2.8 1.6S10.2 8.9 9.7 7.9C9.2 8.9 8.2 9.5 7 9.5 4.8 9.5 3 8.2 3 6.5Z"/><path d="M9.5 20v-5h5v5"/>',
    card: '<rect x="3" y="6" width="18" height="13" rx="2"/><path d="M3 10h18M7 15h4"/>',
    activity: '<path d="M3 12h4l2.5-7 4 14 2.5-7h5"/>',
    alert: '<path d="M12 4 2.8 20h18.4Z"/><path d="M12 10v4.5M12 17.4v.1"/>',
    calendar: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/>',
    up: '<path d="M12 5 21 19H3Z" fill="currentColor" stroke="none"/>',
    down: '<path d="M12 19 3 5h18Z" fill="currentColor" stroke="none"/>'
  };
  function icon(name) {
    return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + (ICONS[name] || ICONS.chart) + '</svg>';
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  // Sparkline from a numeric series; honest empty state when <2 points.
  function sparkline(values, color) {
    var v = (values || []).filter(function (n) { return isFinite(n); });
    if (v.length < 2) return '<div class="md-empty">لا توجد بيانات كافية بعد</div>';
    var w = 260, h = 38, min = Math.min.apply(null, v), max = Math.max.apply(null, v);
    var span = (max - min) || 1;
    var pts = v.map(function (n, i) {
      return (i / (v.length - 1) * w).toFixed(1) + ',' + (h - 4 - (n - min) / span * (h - 10)).toFixed(1);
    });
    return '<svg class="md-spark" viewBox="0 0 ' + w + ' ' + h + '" preserveAspectRatio="none" aria-hidden="true">' +
      '<polygon points="0,' + h + ' ' + pts.join(' ') + ' ' + w + ',' + h + '" fill="' + color + '" opacity="0.14"/>' +
      '<polyline points="' + pts.join(' ') + '" fill="none" stroke="' + color + '" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/></svg>';
  }
  // Funnel area: stages [{label, value}] rendered as descending area with % of first.
  function funnel(stages, color) {
    var s = (stages || []).filter(function (x) { return x && isFinite(x.value); });
    if (!s.length || !s[0].value) return '<div class="md-empty">لا توجد بيانات كافية بعد</div>';
    var w = 320, h = 170, base = s[0].value;
    var pts = s.map(function (x, i) {
      var xPos = s.length === 1 ? w / 2 : 20 + i / (s.length - 1) * (w - 40);
      var yPos = h - 24 - (x.value / base) * (h - 54);
      return [xPos, yPos];
    });
    var line = pts.map(function (p) { return p[0].toFixed(1) + ',' + p[1].toFixed(1); }).join(' ');
    var labels = s.map(function (x, i) {
      var pct = (x.value / base * 100);
      var pctTxt = (pct % 1 ? pct.toFixed(1) : pct.toFixed(0)) + '%';
      return '<text x="' + pts[i][0].toFixed(1) + '" y="' + (h - 6) + '" text-anchor="middle" font-size="11" fill="currentColor" opacity="0.75">' + esc(x.label) + '</text>' +
        '<text x="' + pts[i][0].toFixed(1) + '" y="' + Math.max(12, pts[i][1] - 8).toFixed(1) + '" text-anchor="middle" font-size="12" font-weight="700" fill="currentColor">' + pctTxt + '</text>';
    }).join('');
    return '<svg viewBox="0 0 ' + w + ' ' + h + '" style="width:100%;height:auto;display:block" role="img">' +
      '<polygon points="' + pts[0][0] + ',' + (h - 24) + ' ' + line + ' ' + pts[pts.length - 1][0] + ',' + (h - 24) + '" fill="' + color + '" opacity="0.22"/>' +
      '<polyline points="' + line + '" fill="none" stroke="' + color + '" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round"/>' + labels + '</svg>';
  }
  // Trend line/area with y-axis scale. points: [{label, value}]
  function trend(points, color, fmt) {
    var s = (points || []).filter(function (x) { return x && isFinite(x.value); });
    if (s.length < 2) return '<div class="md-empty">لا توجد بيانات كافية بعد</div>';
    fmt = fmt || function (n) { return n.toLocaleString('en-US'); };
    var w = 640, h = 220, padL = 52, padB = 26, padT = 14;
    var max = Math.max.apply(null, s.map(function (x) { return x.value; })) || 1;
    var min = Math.min(0, Math.min.apply(null, s.map(function (x) { return x.value; })));
    var span = (max - min) || 1;
    function X(i) { return padL + i / (s.length - 1) * (w - padL - 12); }
    function Y(n) { return padT + (1 - (n - min) / span) * (h - padT - padB); }
    var line = s.map(function (x, i) { return X(i).toFixed(1) + ',' + Y(x.value).toFixed(1); }).join(' ');
    var grid = '', ticks = 4;
    for (var t = 0; t <= ticks; t++) {
      var val = min + span * t / ticks, y = Y(val);
      grid += '<line x1="' + padL + '" y1="' + y.toFixed(1) + '" x2="' + (w - 12) + '" y2="' + y.toFixed(1) + '" stroke="currentColor" opacity="0.12"/>' +
        '<text x="' + (padL - 8) + '" y="' + (y + 4).toFixed(1) + '" text-anchor="end" font-size="11" fill="currentColor" opacity="0.65">' + esc(fmt(Math.round(val))) + '</text>';
    }
    var step = Math.max(1, Math.ceil(s.length / 7)), xlabels = '';
    s.forEach(function (x, i) {
      if (i % step && i !== s.length - 1) return;
      xlabels += '<text x="' + X(i).toFixed(1) + '" y="' + (h - 6) + '" text-anchor="middle" font-size="11" fill="currentColor" opacity="0.65">' + esc(x.label) + '</text>';
    });
    return '<svg viewBox="0 0 ' + w + ' ' + h + '" style="width:100%;height:auto;display:block" role="img">' + grid +
      '<polygon points="' + X(0) + ',' + Y(min) + ' ' + line + ' ' + X(s.length - 1) + ',' + Y(min) + '" fill="' + color + '" opacity="0.16"/>' +
      '<polyline points="' + line + '" fill="none" stroke="' + color + '" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round"/>' + xlabels + '</svg>';
  }
  // KPI card HTML. opts: {label, icon, color, value, unit, delta, deltaUp, spark:[numbers]}
  function kpiCard(o) {
    var delta = '';
    if (o.delta != null && o.delta !== '') {
      delta = '<div class="md-kpi-delta ' + (o.deltaUp ? 'md-up' : 'md-down') + '">' + icon(o.deltaUp ? 'up' : 'down') + '<span>' + esc(o.delta) + '</span></div>';
    }
    return '<div class="md-card">' +
      '<div class="md-kpi-label"><span>' + esc(o.label) + '</span>' +
      '<span class="md-kpi-icon" style="background:' + o.color + '24;color:' + o.color + '">' + icon(o.icon) + '</span></div>' +
      '<div class="md-kpi-value"><span class="md-num">' + esc(o.value) + '</span>' +
      (o.unit ? ' <span class="md-kpi-unit">' + esc(o.unit) + '</span>' : '') + '</div>' +
      delta + (o.spark ? sparkline(o.spark, o.color) : '') + '</div>';
  }
  global.Mad3oomStats = { icon: icon, sparkline: sparkline, funnel: funnel, trend: trend, kpiCard: kpiCard, esc: esc };
})(window);
