/*
 * 日南國小運動會學生離校即時統計 — 學務處儀表板
 *
 * API 契約（js/config.js 提供 window.APP_CONFIG = { API_URL: "" }）：
 *   fetch POST，Content-Type: text/plain;charset=utf-8
 *   body: JSON { action: "dashboardData", adminCode }
 *   成功: { ok: true, data: { stats, byClass, byReason, records } }
 *   失敗: { ok: false, error }
 * status 為「尚未返校」或「已返校」。
 * API_URL 為空時顯示明確提示，不使用任何假資料。
 */
(function () {
  'use strict';

  var SESSION_KEY = 'eventCheckoutAdminCode';
  var REFRESH_INTERVAL_MS = 10000;
  var REASON_COLORS = [
    '#175cd3', '#dc6803', '#b42318', '#067647',
    '#6941c6', '#0e7490', '#b54708', '#363f72'
  ];

  /* ---------- DOM ---------- */
  function $(id) { return document.getElementById(id); }

  var loginView = $('loginView');
  var dashboardView = $('dashboardView');
  var configWarning = $('configWarning');
  var loginForm = $('loginForm');
  var adminCodeInput = $('adminCodeInput');
  var loginError = $('loginError');
  var loginButton = $('loginButton');
  var fetchError = $('fetchError');
  var liveDot = $('liveDot');
  var lastUpdated = $('lastUpdated');
  var refreshButton = $('refreshButton');
  var logoutButton = $('logoutButton');
  var classChartEmpty = $('classChartEmpty');
  var reasonChartEmpty = $('reasonChartEmpty');
  var reasonLegend = $('reasonLegend');
  var filterClass = $('filterClass');
  var filterName = $('filterName');
  var filterReason = $('filterReason');
  var filterStatus = $('filterStatus');
  var clearFiltersButton = $('clearFiltersButton');
  var recordsBody = $('recordsBody');
  var recordsEmpty = $('recordsEmpty');
  var recordsCount = $('recordsCount');
  var toggleButtons = Array.prototype.slice.call(
    document.querySelectorAll('.toggle-btn')
  );

  /* ---------- 狀態 ---------- */
  var adminCode = '';
  var lastData = null;
  var barMode = 'uniqueLeft'; // 'uniqueLeft' 累計離校 | 'notReturned' 尚未返校
  var classChart = null;
  var reasonChart = null;
  var refreshTimer = null;
  var requestInFlight = false;
  var filterOptionsSignature = '';

  /* ---------- 工具 ---------- */
  function getApiUrl() {
    var config = window.APP_CONFIG || {};
    return typeof config.API_URL === 'string' ? config.API_URL.trim() : '';
  }

  function toNumber(value) {
    var n = Number(value);
    return isFinite(n) ? n : 0;
  }

  function formatNumber(value) {
    return toNumber(value).toLocaleString('zh-TW');
  }

  function compareClassName(a, b) {
    return String(a).localeCompare(String(b), 'zh-Hant', {
      numeric: true,
      sensitivity: 'base'
    });
  }

  function parseTime(value) {
    if (value === null || value === undefined || value === '') return null;
    if (typeof value === 'number') {
      var fromNumber = new Date(value);
      return isNaN(fromNumber.getTime()) ? null : fromNumber;
    }
    var text = String(value).trim();
    // 支援 "2026-12-17 09:30:00" 這類非 ISO 格式
    var normalized = text.replace(/^(\d{4}-\d{2}-\d{2}) /, '$1T');
    var date = new Date(normalized);
    return isNaN(date.getTime()) ? null : date;
  }

  function pad2(n) { return (n < 10 ? '0' : '') + n; }

  function formatTime(value, withSeconds) {
    var date = parseTime(value);
    if (!date) return value ? String(value) : '—';
    var text = pad2(date.getMonth() + 1) + '/' + pad2(date.getDate()) +
      ' ' + pad2(date.getHours()) + ':' + pad2(date.getMinutes());
    if (withSeconds) text += ':' + pad2(date.getSeconds());
    return text;
  }

  function isAuthError(message) {
    return /代碼|密碼|權限|未授權|授權|登入|unauthor|forbidden|invalid.*code|code.*invalid/i
      .test(String(message || ''));
  }

  /* ---------- API ---------- */
  function fetchDashboardData(code) {
    var apiUrl = getApiUrl();
    if (!apiUrl) {
      return Promise.reject(new Error(
        '尚未設定 API 網址：請先在 js/config.js 的 API_URL 填入後端 API 網址。'
      ));
    }
    return fetch(apiUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ action: 'dashboardData', adminCode: code })
    }).then(function (response) {
      return response.text().then(function (text) {
        var payload;
        try {
          payload = JSON.parse(text);
        } catch (e) {
          throw new Error('伺服器回應格式不正確（HTTP ' + response.status + '）。');
        }
        if (!payload || payload.ok !== true) {
          throw new Error(
            (payload && payload.error) || ('請求失敗（HTTP ' + response.status + '）。')
          );
        }
        return payload.data || {};
      });
    }).catch(function (err) {
      if (err instanceof TypeError) {
        throw new Error('無法連線到伺服器，請檢查網路後再試一次。');
      }
      throw err;
    });
  }

  /* ---------- 畫面切換 ---------- */
  function showLogin(errorMessage) {
    stopAutoRefresh();
    dashboardView.hidden = true;
    loginView.hidden = false;
    if (errorMessage) {
      loginError.textContent = errorMessage;
      loginError.hidden = false;
    } else {
      loginError.hidden = true;
      loginError.textContent = '';
    }
    updateConfigWarning();
  }

  function showDashboard() {
    loginView.hidden = true;
    dashboardView.hidden = false;
    loginError.hidden = true;
  }

  function updateConfigWarning() {
    var missing = !getApiUrl();
    configWarning.hidden = !missing;
    loginButton.disabled = missing;
    adminCodeInput.disabled = missing;
    if (missing) loginButton.textContent = '尚未設定 API 網址';
    else if (!requestInFlight) loginButton.textContent = '登入';
    return missing;
  }

  function setLiveState(state) {
    liveDot.className = 'live-dot' +
      (state === 'error' ? ' is-error' : state === 'loading' ? ' is-loading' : '');
  }

  /* ---------- 統計卡 ---------- */
  function renderStats(stats) {
    stats = stats || {};
    $('statTotalStudents').textContent = formatNumber(stats.totalStudents);
    $('statUniqueLeft').textContent = formatNumber(stats.uniqueLeft);
    $('statNotReturned').textContent = formatNumber(stats.notReturned);
    $('statReturned').textContent = formatNumber(stats.returned);
    $('statTotalReports').textContent = formatNumber(stats.totalReports);
  }

  /* ---------- 圖表 ---------- */
  // datalabels CDN 載入失敗時的備援：自行在柱頂 / 扇形中央繪製數字。
  var fallbackLabelPlugin = {
    id: 'fallbackDataLabels',
    afterDatasetsDraw: function (chart) {
      var ctx = chart.ctx;
      var isPie = chart.config.type === 'pie';
      var total = 0;
      if (isPie) {
        chart.data.datasets[0].data.forEach(function (v) { total += toNumber(v); });
      }
      ctx.save();
      ctx.font = '800 16px "Noto Sans TC", "Microsoft JhengHei", sans-serif';
      ctx.textAlign = 'center';
      chart.data.datasets.forEach(function (dataset, datasetIndex) {
        chart.getDatasetMeta(datasetIndex).data.forEach(function (element, index) {
          var value = toNumber(dataset.data[index]);
          if (isPie) {
            if (value <= 0 || total <= 0) return;
            var pos = element.tooltipPosition();
            ctx.fillStyle = '#ffffff';
            ctx.fillText(
              value + ' 人 ' + Math.round(value / total * 100) + '%',
              pos.x, pos.y
            );
          } else {
            ctx.fillStyle = '#101828';
            ctx.fillText(String(value), element.x, element.y - 8);
          }
        });
      });
      ctx.restore();
    }
  };

  function ensureChartSetup() {
    if (typeof Chart === 'undefined') return false;
    Chart.defaults.font.family =
      '"Noto Sans TC", "Microsoft JhengHei", "PingFang TC", sans-serif';
    Chart.defaults.font.size = 15;
    Chart.defaults.color = '#101828';
    if (typeof ChartDataLabels !== 'undefined' && !ensureChartSetup.registered) {
      Chart.register(ChartDataLabels);
      ensureChartSetup.registered = true;
    }
    return true;
  }

  function hasDataLabels() {
    return typeof ChartDataLabels !== 'undefined';
  }

  function renderClassChart(byClass) {
    var rows = (byClass || []).slice().sort(function (a, b) {
      return compareClassName(a.className, b.className);
    });
    classChartEmpty.hidden = rows.length > 0;
    if (!ensureChartSetup()) return;

    var labels = rows.map(function (r) { return String(r.className || ''); });
    var values = rows.map(function (r) { return toNumber(r[barMode]); });
    var maxValue = values.reduce(function (m, v) { return Math.max(m, v); }, 0);
    var color = barMode === 'notReturned' ? '#b42318' : '#175cd3';
    var seriesLabel = barMode === 'notReturned' ? '尚未返校人數' : '累計離校人數';

    if (!classChart) {
      classChart = new Chart($('classChart'), {
        type: 'bar',
        data: { labels: labels, datasets: [{ label: seriesLabel, data: values }] },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          plugins: {
            legend: { display: false },
            tooltip: {
              callbacks: {
                label: function (item) {
                  return seriesLabel + '：' + item.parsed.y + ' 人';
                }
              }
            },
            datalabels: {
              anchor: 'end',
              align: 'top',
              offset: 2,
              color: '#101828',
              font: { size: 16, weight: '800' },
              formatter: function (value) { return value; }
            }
          },
          scales: {
            x: {
              grid: { display: false },
              ticks: {
                autoSkip: false,
                maxRotation: 45,
                font: { size: 15, weight: '700' }
              }
            },
            y: {
              beginAtZero: true,
              suggestedMax: maxValue + 1,
              ticks: { stepSize: 1, precision: 0, font: { size: 14 } },
              title: { display: true, text: '人數', font: { weight: '700' } }
            }
          }
        },
        plugins: hasDataLabels() ? [] : [fallbackLabelPlugin]
      });
    } else {
      classChart.data.labels = labels;
      classChart.data.datasets[0].data = values;
      classChart.data.datasets[0].label = seriesLabel;
      classChart.options.scales.y.suggestedMax = maxValue + 1;
    }
    classChart.data.datasets[0].backgroundColor = color;
    classChart.data.datasets[0].borderColor = color;
    classChart.data.datasets[0].borderWidth = 1;
    classChart.data.datasets[0].borderRadius = 5;
    classChart.data.datasets[0].maxBarThickness = 56;
    classChart.update();
  }

  function renderReasonChart(byReason) {
    var rows = (byReason || []).filter(function (r) { return r && r.reason; });
    var total = rows.reduce(function (sum, r) { return sum + toNumber(r.count); }, 0);
    reasonChartEmpty.hidden = total > 0;

    // 圖下方圖例：原因 + 人數 + 百分比（扇形太小時也看得清楚）
    reasonLegend.textContent = '';
    rows.forEach(function (row, index) {
      var count = toNumber(row.count);
      var percent = total > 0 ? Math.round(count / total * 100) : 0;
      var li = document.createElement('li');
      var swatch = document.createElement('span');
      swatch.className = 'reason-swatch';
      swatch.style.background = REASON_COLORS[index % REASON_COLORS.length];
      var name = document.createElement('span');
      name.textContent = String(row.reason);
      var value = document.createElement('span');
      value.className = 'reason-value';
      value.textContent = formatNumber(count) + ' 人（' + percent + '%）';
      li.appendChild(swatch);
      li.appendChild(name);
      li.appendChild(value);
      reasonLegend.appendChild(li);
    });

    if (!ensureChartSetup()) return;
    var labels = rows.map(function (r) { return String(r.reason); });
    var values = rows.map(function (r) { return toNumber(r.count); });
    var colors = rows.map(function (_, i) {
      return REASON_COLORS[i % REASON_COLORS.length];
    });

    if (!reasonChart) {
      reasonChart = new Chart($('reasonChart'), {
        type: 'pie',
        data: {
          labels: labels,
          datasets: [{ data: values, backgroundColor: colors }]
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          plugins: {
            legend: { display: false },
            tooltip: {
              callbacks: {
                label: function (item) {
                  var sum = item.dataset.data.reduce(function (s, v) {
                    return s + toNumber(v);
                  }, 0);
                  var pct = sum > 0 ? Math.round(item.parsed / sum * 100) : 0;
                  return ' ' + item.label + '：' + item.parsed + ' 人（' + pct + '%）';
                }
              }
            },
            datalabels: {
              color: '#ffffff',
              font: { size: 16, weight: '800' },
              textStrokeColor: 'rgba(0,0,0,0.35)',
              textStrokeWidth: 3,
              formatter: function (value, context) {
                var sum = context.dataset.data.reduce(function (s, v) {
                  return s + toNumber(v);
                }, 0);
                if (!value || sum <= 0) return '';
                return value + ' 人\n' + Math.round(value / sum * 100) + '%';
              }
            }
          }
        },
        plugins: hasDataLabels() ? [] : [fallbackLabelPlugin]
      });
    } else {
      reasonChart.data.labels = labels;
      reasonChart.data.datasets[0].data = values;
      reasonChart.data.datasets[0].backgroundColor = colors;
    }
    reasonChart.data.datasets[0].borderColor = '#ffffff';
    reasonChart.data.datasets[0].borderWidth = 3;
    reasonChart.update();
  }

  /* ---------- 篩選選項 ---------- */
  function rebuildOptions(select, values, allLabel) {
    var current = select.value;
    select.textContent = '';
    var all = document.createElement('option');
    all.value = '';
    all.textContent = allLabel;
    select.appendChild(all);
    values.forEach(function (value) {
      var option = document.createElement('option');
      option.value = value;
      option.textContent = value;
      select.appendChild(option);
    });
    // 保留使用者目前的選擇（若該選項仍存在）
    select.value = values.indexOf(current) !== -1 ? current : '';
  }

  function syncFilterOptions(data) {
    var classSet = {};
    (data.byClass || []).forEach(function (r) {
      if (r.className) classSet[String(r.className)] = true;
    });
    var reasonSet = {};
    (data.byReason || []).forEach(function (r) {
      if (r.reason) reasonSet[String(r.reason)] = true;
    });
    (data.records || []).forEach(function (r) {
      if (r.className) classSet[String(r.className)] = true;
      if (r.reason) reasonSet[String(r.reason)] = true;
    });
    var classes = Object.keys(classSet).sort(compareClassName);
    var reasons = Object.keys(reasonSet);
    var signature = classes.join('|') + '::' + reasons.join('|');
    if (signature === filterOptionsSignature) return; // 未變就不重建，避免打斷操作
    filterOptionsSignature = signature;
    rebuildOptions(filterClass, classes, '全部班級');
    rebuildOptions(filterReason, reasons, '全部原因');
  }

  /* ---------- 動態清單 ---------- */
  function sortedRecords(records) {
    return (records || []).map(function (record, index) {
      var date = parseTime(record.time);
      return { record: record, index: index, time: date ? date.getTime() : null };
    }).sort(function (a, b) {
      if (a.time !== null && b.time !== null && a.time !== b.time) {
        return b.time - a.time; // 最新在上
      }
      if (a.time !== null && b.time === null) return -1;
      if (a.time === null && b.time !== null) return 1;
      return a.index - b.index;
    }).map(function (item) { return item.record; });
  }

  function cell(text, className) {
    var td = document.createElement('td');
    if (className) td.className = className;
    td.textContent = text === null || text === undefined || text === ''
      ? '—' : String(text);
    return td;
  }

  function renderRecords() {
    var records = lastData ? sortedRecords(lastData.records) : [];
    var classFilter = filterClass.value;
    var nameFilter = filterName.value.trim();
    var reasonFilter = filterReason.value;
    var statusFilter = filterStatus.value;

    var filtered = records.filter(function (r) {
      if (classFilter && String(r.className || '') !== classFilter) return false;
      if (nameFilter && String(r.name || '').indexOf(nameFilter) === -1) return false;
      if (reasonFilter && String(r.reason || '') !== reasonFilter) return false;
      if (statusFilter && String(r.status || '') !== statusFilter) return false;
      return true;
    });

    recordsBody.textContent = '';
    filtered.forEach(function (r) {
      var tr = document.createElement('tr');
      tr.appendChild(cell(formatTime(r.time, true)));
      tr.appendChild(cell(r.className));
      tr.appendChild(cell(r.seatNo));
      tr.appendChild(cell(r.name, 'cell-name'));

      var reasonCell = document.createElement('td');
      reasonCell.textContent = r.reason ? String(r.reason) : '—';
      if (r.otherReason) {
        var other = document.createElement('span');
        other.className = 'cell-reason-other';
        other.textContent = '（' + r.otherReason + '）';
        reasonCell.appendChild(other);
      }
      tr.appendChild(reasonCell);

      tr.appendChild(cell(r.teacherName));

      var statusCell = document.createElement('td');
      var badge = document.createElement('span');
      var returned = r.status === '已返校';
      badge.className = 'status-badge ' +
        (returned ? 'status-returned' : 'status-not-returned');
      badge.textContent = r.status ? String(r.status) : '尚未返校';
      statusCell.appendChild(badge);
      if (returned && (r.returnTime || r.returnTeacher)) {
        var detail = document.createElement('span');
        detail.className = 'status-detail';
        var parts = [];
        if (r.returnTime) parts.push(formatTime(r.returnTime, false) + ' 返校');
        if (r.returnTeacher) parts.push(String(r.returnTeacher) + ' 確認');
        detail.textContent = parts.join('・');
        statusCell.appendChild(detail);
      }
      tr.appendChild(statusCell);

      recordsBody.appendChild(tr);
    });

    recordsEmpty.hidden = filtered.length > 0;
    recordsCount.textContent =
      '顯示 ' + formatNumber(filtered.length) + ' 筆／共 ' +
      formatNumber(records.length) + ' 筆';
  }

  /* ---------- 渲染與更新 ---------- */
  function renderAll(data) {
    lastData = data || {};
    renderStats(lastData.stats);
    renderClassChart(lastData.byClass);
    renderReasonChart(lastData.byReason);
    syncFilterOptions(lastData);
    renderRecords();
    var now = new Date();
    lastUpdated.textContent =
      pad2(now.getHours()) + ':' + pad2(now.getMinutes()) + ':' +
      pad2(now.getSeconds());
    lastUpdated.setAttribute('datetime', now.toISOString());
  }

  function refresh() {
    if (requestInFlight || !adminCode) return Promise.resolve();
    requestInFlight = true;
    setLiveState('loading');
    refreshButton.disabled = true;
    return fetchDashboardData(adminCode).then(function (data) {
      fetchError.hidden = true;
      fetchError.textContent = '';
      renderAll(data);
      setLiveState('ok');
    }).catch(function (err) {
      setLiveState('error');
      if (isAuthError(err.message)) {
        // 代碼失效：清除登入狀態，不再顯示資料
        adminCode = '';
        try { sessionStorage.removeItem(SESSION_KEY); } catch (e) { /* 忽略 */ }
        clearDashboardData();
        showLogin('登入已失效，請重新輸入管理員代碼。（' + err.message + '）');
      } else {
        // 其他錯誤：保留上一份資料並明確提示
        fetchError.textContent = '更新失敗：' + err.message + '（畫面為上次成功更新的資料）';
        fetchError.hidden = false;
      }
    }).then(function () {
      requestInFlight = false;
      refreshButton.disabled = false;
    });
  }

  function startAutoRefresh() {
    stopAutoRefresh();
    refreshTimer = setInterval(refresh, REFRESH_INTERVAL_MS);
  }

  function stopAutoRefresh() {
    if (refreshTimer !== null) {
      clearInterval(refreshTimer);
      refreshTimer = null;
    }
  }

  function clearDashboardData() {
    lastData = null;
    filterOptionsSignature = '';
    if (classChart) { classChart.destroy(); classChart = null; }
    if (reasonChart) { reasonChart.destroy(); reasonChart = null; }
    recordsBody.textContent = '';
    reasonLegend.textContent = '';
    recordsCount.textContent = '';
    lastUpdated.textContent = '—';
    fetchError.hidden = true;
    ['statTotalStudents', 'statUniqueLeft', 'statNotReturned',
     'statReturned', 'statTotalReports'].forEach(function (id) {
      $(id).textContent = '—';
    });
  }

  /* ---------- 登入 / 登出 ---------- */
  function attemptLogin(code, isAutoLogin) {
    if (requestInFlight) return;
    requestInFlight = true;
    loginButton.disabled = true;
    loginButton.textContent = '驗證中…';
    loginError.hidden = true;

    fetchDashboardData(code).then(function (data) {
      adminCode = code;
      try { sessionStorage.setItem(SESSION_KEY, code); } catch (e) { /* 忽略 */ }
      showDashboard();
      renderAll(data);
      setLiveState('ok');
      startAutoRefresh();
    }).catch(function (err) {
      adminCode = '';
      try { sessionStorage.removeItem(SESSION_KEY); } catch (e) { /* 忽略 */ }
      showLogin(isAutoLogin
        ? '先前登入已失效，請重新輸入管理員代碼。（' + err.message + '）'
        : '登入失敗：' + err.message);
      adminCodeInput.focus();
      adminCodeInput.select();
    }).then(function () {
      requestInFlight = false;
      updateConfigWarning();
    });
  }

  loginForm.addEventListener('submit', function (event) {
    event.preventDefault();
    if (updateConfigWarning()) return;
    var code = adminCodeInput.value.trim();
    if (!code) {
      loginError.textContent = '請輸入管理員代碼。';
      loginError.hidden = false;
      adminCodeInput.focus();
      return;
    }
    attemptLogin(code, false);
  });

  logoutButton.addEventListener('click', function () {
    adminCode = '';
    try { sessionStorage.removeItem(SESSION_KEY); } catch (e) { /* 忽略 */ }
    adminCodeInput.value = '';
    clearDashboardData();
    showLogin('');
    adminCodeInput.focus();
  });

  refreshButton.addEventListener('click', refresh);

  /* ---------- 圖表切換與篩選 ---------- */
  toggleButtons.forEach(function (button) {
    button.addEventListener('click', function () {
      barMode = button.getAttribute('data-mode');
      toggleButtons.forEach(function (b) {
        var active = b === button;
        b.classList.toggle('is-active', active);
        b.setAttribute('aria-pressed', active ? 'true' : 'false');
      });
      if (lastData) renderClassChart(lastData.byClass);
    });
  });

  [filterClass, filterReason, filterStatus].forEach(function (select) {
    select.addEventListener('change', renderRecords);
  });
  filterName.addEventListener('input', renderRecords);

  clearFiltersButton.addEventListener('click', function () {
    filterClass.value = '';
    filterName.value = '';
    filterReason.value = '';
    filterStatus.value = '';
    renderRecords();
  });

  /* ---------- 初始化 ---------- */
  (function init() {
    var configMissing = updateConfigWarning();
    var savedCode = '';
    try { savedCode = sessionStorage.getItem(SESSION_KEY) || ''; } catch (e) { /* 忽略 */ }

    if (configMissing) {
      // 未設定 API_URL：只顯示登入畫面與明確提示，不顯示任何資料
      showLogin('');
      return;
    }
    if (savedCode) {
      // 有已存代碼：先驗證，成功才顯示儀表板
      attemptLogin(savedCode, true);
    } else {
      showLogin('');
      adminCodeInput.focus();
    }
  })();
})();
