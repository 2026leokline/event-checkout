"use strict";

/* 返校登記（教師端）
 * API 契約：POST 至 Apps Script，Content-Type: text/plain;charset=utf-8，
 * body 為 JSON { action, ... }；回應 { ok:true, data } 或 { ok:false, error }。
 */

(function () {
  var CONFIG_WARNING = "尚未設定 API URL，請依 README 部署後填入 js/config.js";

  var state = {
    student: null, // { className, seatNo, name }
    openRecords: [], // [{ id, time, reason, otherReason, teacherName }]
    verifiedClassName: "",
    verifiedSeatNo: "",
    teacher: null, // { teacherName, role }
    verifiedTeacherCode: "",
    submitting: false
  };

  function $(id) {
    return document.getElementById(id);
  }

  var els = {
    configWarning: $("configWarning"),
    globalError: $("globalError"),
    formSection: $("formSection"),
    className: $("className"),
    seatNo: $("seatNo"),
    lookupBtn: $("lookupBtn"),
    lookupError: $("lookupError"),
    studentResult: $("studentResult"),
    studentName: $("studentName"),
    studentMeta: $("studentMeta"),
    recordsSection: $("recordsSection"),
    recordList: $("recordList"),
    noRecords: $("noRecords"),
    recordError: $("recordError"),
    teacherCode: $("teacherCode"),
    verifyTeacherBtn: $("verifyTeacherBtn"),
    teacherError: $("teacherError"),
    teacherResult: $("teacherResult"),
    teacherName: $("teacherName"),
    teacherRole: $("teacherRole"),
    toConfirmBtn: $("toConfirmBtn"),
    confirmSection: $("confirmSection"),
    confirmClassName: $("confirmClassName"),
    confirmSeatNo: $("confirmSeatNo"),
    confirmStudentName: $("confirmStudentName"),
    confirmRecordId: $("confirmRecordId"),
    confirmRecordTime: $("confirmRecordTime"),
    confirmReason: $("confirmReason"),
    confirmOtherRow: $("confirmOtherRow"),
    confirmOtherReason: $("confirmOtherReason"),
    confirmRecordTeacher: $("confirmRecordTeacher"),
    confirmTeacherName: $("confirmTeacherName"),
    submitError: $("submitError"),
    submitBtn: $("submitBtn"),
    backToFormBtn: $("backToFormBtn"),
    doneSection: $("doneSection"),
    doneId: $("doneId"),
    doneReturnTime: $("doneReturnTime"),
    doneClassName: $("doneClassName"),
    doneSeatNo: $("doneSeatNo"),
    doneStudentName: $("doneStudentName"),
    doneReasonRow: $("doneReasonRow"),
    doneReason: $("doneReason"),
    doneOtherRow: $("doneOtherRow"),
    doneOtherReason: $("doneOtherReason"),
    doneTeacherRow: $("doneTeacherRow"),
    doneTeacherName: $("doneTeacherName"),
    newReturnBtn: $("newReturnBtn")
  };

  function apiUrl() {
    var cfg = window.APP_CONFIG || {};
    return typeof cfg.API_URL === "string" ? cfg.API_URL.trim() : "";
  }

  function show(el, message) {
    if (typeof message === "string") el.textContent = message;
    el.hidden = false;
  }

  function hide(el) {
    el.hidden = true;
    if (el.classList.contains("banner")) el.textContent = "";
  }

  function displayValue(value) {
    if (value === null || value === undefined || value === "") return "—";
    return String(value);
  }

  function formatTime(value) {
    if (value === null || value === undefined || value === "") return "—";
    var text = String(value);
    if (text.indexOf("T") !== -1) {
      var d = new Date(text);
      if (!isNaN(d.getTime())) {
        return d.toLocaleString("zh-TW", { hour12: false });
      }
    }
    return text;
  }

  function apiCall(action, payload) {
    var url = apiUrl();
    if (!url) {
      show(els.configWarning, CONFIG_WARNING);
      return Promise.reject(new Error(CONFIG_WARNING));
    }
    var body = Object.assign({ action: action }, payload || {});
    return fetch(url, {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify(body)
    })
      .then(function (res) {
        return res.text().then(function (text) {
          var json;
          try {
            json = JSON.parse(text);
          } catch (e) {
            throw new Error("伺服器回應格式不正確，請稍後再試或聯絡管理員。");
          }
          if (!res.ok && !(json && json.ok === false)) {
            throw new Error("伺服器錯誤（HTTP " + res.status + "），請稍後再試。");
          }
          return json;
        });
      })
      .then(function (json) {
        if (json && json.ok === true) return json.data;
        var msg =
          json && typeof json.error === "string" && json.error
            ? json.error
            : "操作失敗，請稍後再試。";
        throw new Error(msg);
      })
      .catch(function (err) {
        if (err instanceof TypeError) {
          throw new Error("網路連線失敗，請檢查網路後再試。");
        }
        throw err;
      });
  }

  function setBusy(btn, busy, busyText, normalText) {
    btn.disabled = busy;
    btn.textContent = busy ? busyText : normalText;
  }

  function invalidateLookup() {
    state.student = null;
    state.openRecords = [];
    state.verifiedClassName = "";
    state.verifiedSeatNo = "";
    hide(els.studentResult);
    els.recordsSection.hidden = true;
    renderRecords();
  }

  function invalidateTeacher() {
    state.teacher = null;
    state.verifiedTeacherCode = "";
    hide(els.teacherResult);
  }

  function renderRecords() {
    // 清除舊選項（保留 legend），以 DOM + textContent 建立，避免注入。
    var old = els.recordList.querySelectorAll(".choice");
    old.forEach(function (node) {
      node.remove();
    });

    state.openRecords.forEach(function (record, index) {
      var label = document.createElement("label");
      label.className = "choice";

      var radio = document.createElement("input");
      radio.type = "radio";
      radio.name = "recordId";
      radio.value = String(record.id);
      radio.addEventListener("change", function () {
        hide(els.recordError);
      });

      var textWrap = document.createElement("span");
      var main = document.createElement("span");
      main.className = "choice-main";
      main.textContent =
        "紀錄 " + displayValue(record.id) + "・" + displayValue(record.reason);
      textWrap.appendChild(main);

      var detail = document.createElement("span");
      detail.className = "choice-detail";
      var detailParts = ["離校通報時間：" + formatTime(record.time)];
      if (record.otherReason) detailParts.push("補充：" + record.otherReason);
      if (record.teacherName) detailParts.push("通報人員：" + record.teacherName);
      detail.textContent = detailParts.join("｜");
      textWrap.appendChild(detail);

      label.appendChild(radio);
      label.appendChild(textWrap);
      els.recordList.appendChild(label);

      // 只有一筆時自動選取，減少操作步驟；多筆時由教師分別選擇。
      if (state.openRecords.length === 1 && index === 0) {
        radio.checked = true;
      }
    });

    els.noRecords.hidden = state.openRecords.length !== 0;
    els.recordList.hidden = state.openRecords.length === 0;
  }

  function selectedRecord() {
    var checked = document.querySelector('input[name="recordId"]:checked');
    if (!checked) return null;
    for (var i = 0; i < state.openRecords.length; i++) {
      if (String(state.openRecords[i].id) === checked.value) {
        return state.openRecords[i];
      }
    }
    return null;
  }

  function lookupOpenRecords() {
    hide(els.lookupError);
    hide(els.recordError);
    hide(els.globalError);
    var className = els.className.value.trim();
    var seatNo = els.seatNo.value.trim();
    if (!className || !seatNo) {
      invalidateLookup();
      show(els.lookupError, "請先輸入班級與座號。");
      return;
    }
    setBusy(els.lookupBtn, true, "查詢中…", "查詢未返校紀錄");
    apiCall("lookupOpenRecords", { className: className, seatNo: seatNo })
      .then(function (data) {
        if (!data || !data.student || !data.student.name) {
          throw new Error("查無此學生，請確認班級與座號。");
        }
        state.student = {
          className: displayValue(
            data.student.className !== undefined ? data.student.className : className
          ),
          seatNo: displayValue(
            data.student.seatNo !== undefined ? data.student.seatNo : seatNo
          ),
          name: String(data.student.name)
        };
        state.openRecords = Array.isArray(data.openRecords) ? data.openRecords : [];
        state.verifiedClassName = className;
        state.verifiedSeatNo = seatNo;
        els.studentName.textContent = state.student.name;
        els.studentMeta.textContent =
          state.student.className + " 班・" + state.student.seatNo + " 號";
        show(els.studentResult);
        els.recordsSection.hidden = false;
        renderRecords();
      })
      .catch(function (err) {
        invalidateLookup();
        show(els.lookupError, err.message || "查詢失敗，請稍後再試。");
      })
      .then(function () {
        setBusy(els.lookupBtn, false, "查詢中…", "查詢未返校紀錄");
      });
  }

  function verifyTeacher() {
    hide(els.teacherError);
    hide(els.globalError);
    var teacherCode = els.teacherCode.value.trim();
    if (!teacherCode) {
      invalidateTeacher();
      show(els.teacherError, "請先輸入教師代碼。");
      return;
    }
    setBusy(els.verifyTeacherBtn, true, "驗證中…", "驗證教師");
    apiCall("verifyTeacher", { teacherCode: teacherCode })
      .then(function (data) {
        if (!data || !data.teacherName) {
          throw new Error("教師代碼驗證失敗，請確認後再試。");
        }
        state.teacher = {
          teacherName: String(data.teacherName),
          role: data.role ? String(data.role) : ""
        };
        state.verifiedTeacherCode = teacherCode;
        els.teacherName.textContent = state.teacher.teacherName;
        els.teacherRole.textContent = state.teacher.role;
        show(els.teacherResult);
      })
      .catch(function (err) {
        invalidateTeacher();
        show(els.teacherError, err.message || "教師代碼驗證失敗，請確認後再試。");
      })
      .then(function () {
        setBusy(els.verifyTeacherBtn, false, "驗證中…", "驗證教師");
      });
  }

  function validateForm() {
    hide(els.lookupError);
    hide(els.recordError);
    hide(els.teacherError);
    hide(els.globalError);

    if (!apiUrl()) {
      show(els.configWarning, CONFIG_WARNING);
      show(els.globalError, CONFIG_WARNING);
      return CONFIG_WARNING;
    }

    var className = els.className.value.trim();
    var seatNo = els.seatNo.value.trim();
    if (
      !state.student ||
      className !== state.verifiedClassName ||
      seatNo !== state.verifiedSeatNo
    ) {
      var lookupMsg = "尚未查詢學生紀錄，請輸入班級座號並按「查詢未返校紀錄」。";
      show(els.lookupError, lookupMsg);
      return lookupMsg;
    }

    if (state.openRecords.length === 0) {
      var noneMsg = "此學生目前沒有未返校紀錄，無法登記返校。";
      els.recordsSection.hidden = false;
      show(els.recordError, noneMsg);
      return noneMsg;
    }

    if (!selectedRecord()) {
      var recordMsg = "請選擇要登記返校的紀錄。";
      show(els.recordError, recordMsg);
      return recordMsg;
    }

    var teacherCode = els.teacherCode.value.trim();
    if (!state.teacher || !teacherCode || teacherCode !== state.verifiedTeacherCode) {
      var teacherMsg = "尚未完成教師驗證，請輸入教師代碼並按「驗證教師」確認姓名。";
      show(els.teacherError, teacherMsg);
      return teacherMsg;
    }

    return "";
  }

  function goToConfirm() {
    if (validateForm()) {
      window.scrollTo({ top: 0, behavior: "smooth" });
      return;
    }
    var record = selectedRecord();
    els.confirmClassName.textContent = state.student.className;
    els.confirmSeatNo.textContent = state.student.seatNo;
    els.confirmStudentName.textContent = state.student.name;
    els.confirmRecordId.textContent = displayValue(record.id);
    els.confirmRecordTime.textContent = formatTime(record.time);
    els.confirmReason.textContent = displayValue(record.reason);
    els.confirmOtherRow.hidden = !record.otherReason;
    els.confirmOtherReason.textContent = record.otherReason || "";
    els.confirmRecordTeacher.textContent = displayValue(record.teacherName);
    els.confirmTeacherName.textContent = state.teacher.teacherName;
    hide(els.submitError);
    els.formSection.hidden = true;
    els.doneSection.hidden = true;
    els.confirmSection.hidden = false;
    window.scrollTo({ top: 0 });
  }

  function submitReturn() {
    if (state.submitting) return;
    if (validateForm()) {
      els.confirmSection.hidden = true;
      els.formSection.hidden = false;
      window.scrollTo({ top: 0 });
      return;
    }
    var record = selectedRecord();
    state.submitting = true;
    hide(els.submitError);
    setBusy(els.submitBtn, true, "登記中…", "確認登記返校");

    apiCall("submitReturn", {
      recordId: record.id,
      teacherCode: state.verifiedTeacherCode
    })
      .then(function (data) {
        data = data || {};
        els.doneId.textContent = displayValue(
          data.id !== undefined ? data.id : record.id
        );
        els.doneReturnTime.textContent = formatTime(data.returnTime);
        els.doneClassName.textContent = displayValue(
          data.className !== undefined ? data.className : state.student.className
        );
        els.doneSeatNo.textContent = displayValue(
          data.seatNo !== undefined ? data.seatNo : state.student.seatNo
        );
        els.doneStudentName.textContent = displayValue(
          data.name !== undefined ? data.name : state.student.name
        );
        var doneReason =
          data.reason !== undefined ? String(data.reason || "") : record.reason || "";
        els.doneReasonRow.hidden = !doneReason;
        els.doneReason.textContent = doneReason;
        var doneOther =
          data.otherReason !== undefined
            ? String(data.otherReason || "")
            : record.otherReason || "";
        els.doneOtherRow.hidden = !doneOther;
        els.doneOtherReason.textContent = doneOther;
        var doneTeacher =
          data.teacherName !== undefined
            ? String(data.teacherName || "")
            : state.teacher.teacherName;
        els.doneTeacherRow.hidden = !doneTeacher;
        els.doneTeacherName.textContent = doneTeacher;
        els.confirmSection.hidden = true;
        els.formSection.hidden = true;
        els.doneSection.hidden = false;
        window.scrollTo({ top: 0 });
      })
      .catch(function (err) {
        show(els.submitError, err.message || "登記失敗，請稍後再試。");
      })
      .then(function () {
        state.submitting = false;
        setBusy(els.submitBtn, false, "登記中…", "確認登記返校");
      });
  }

  function resetForm() {
    els.className.value = "";
    els.seatNo.value = "";
    els.teacherCode.value = "";
    invalidateLookup();
    invalidateTeacher();
    hide(els.lookupError);
    hide(els.recordError);
    hide(els.teacherError);
    hide(els.globalError);
    hide(els.submitError);
    els.doneSection.hidden = true;
    els.confirmSection.hidden = true;
    els.formSection.hidden = false;
    window.scrollTo({ top: 0 });
    els.className.focus();
  }

  function init() {
    if (!apiUrl()) {
      show(els.configWarning, CONFIG_WARNING);
    }

    els.lookupBtn.addEventListener("click", lookupOpenRecords);
    els.verifyTeacherBtn.addEventListener("click", verifyTeacher);
    els.toConfirmBtn.addEventListener("click", goToConfirm);
    els.submitBtn.addEventListener("click", submitReturn);
    els.backToFormBtn.addEventListener("click", function () {
      els.confirmSection.hidden = true;
      els.formSection.hidden = false;
      window.scrollTo({ top: 0 });
    });
    els.newReturnBtn.addEventListener("click", resetForm);

    [els.className, els.seatNo].forEach(function (input) {
      input.addEventListener("input", function () {
        if (
          els.className.value.trim() !== state.verifiedClassName ||
          els.seatNo.value.trim() !== state.verifiedSeatNo
        ) {
          invalidateLookup();
        }
      });
    });

    els.teacherCode.addEventListener("input", function () {
      if (els.teacherCode.value.trim() !== state.verifiedTeacherCode) {
        invalidateTeacher();
      }
    });

    els.seatNo.addEventListener("keydown", function (e) {
      if (e.key === "Enter") lookupOpenRecords();
    });
    els.teacherCode.addEventListener("keydown", function (e) {
      if (e.key === "Enter") verifyTeacher();
    });
  }

  document.addEventListener("DOMContentLoaded", init);
})();
