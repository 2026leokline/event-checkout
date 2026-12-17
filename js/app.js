"use strict";

/* 活動離校通報（教師端）
 * API 契約：POST 至 Apps Script，Content-Type: text/plain;charset=utf-8，
 * body 為 JSON { action, ... }；回應 { ok:true, data } 或 { ok:false, error }。
 */

(function () {
  var CONFIG_WARNING = "尚未設定 API URL，請依 README 部署後填入 js/config.js";

  var state = {
    student: null, // { className, seatNo, name }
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
    lookupStudentBtn: $("lookupStudentBtn"),
    studentError: $("studentError"),
    studentResult: $("studentResult"),
    studentName: $("studentName"),
    studentMeta: $("studentMeta"),
    otherReasonField: $("otherReasonField"),
    otherReason: $("otherReason"),
    reasonError: $("reasonError"),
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
    confirmReason: $("confirmReason"),
    confirmOtherRow: $("confirmOtherRow"),
    confirmOtherReason: $("confirmOtherReason"),
    confirmTeacherName: $("confirmTeacherName"),
    submitError: $("submitError"),
    submitBtn: $("submitBtn"),
    backToFormBtn: $("backToFormBtn"),
    doneSection: $("doneSection"),
    doneId: $("doneId"),
    doneTime: $("doneTime"),
    doneClassName: $("doneClassName"),
    doneSeatNo: $("doneSeatNo"),
    doneStudentName: $("doneStudentName"),
    doneReason: $("doneReason"),
    doneOtherRow: $("doneOtherRow"),
    doneOtherReason: $("doneOtherReason"),
    doneTeacherName: $("doneTeacherName"),
    newReportBtn: $("newReportBtn")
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
    // 後端若回傳 ISO 時間才轉成本地格式；已格式化的字串原樣顯示。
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

  function selectedReason() {
    var checked = document.querySelector('input[name="reason"]:checked');
    return checked ? checked.value : "";
  }

  function invalidateStudent() {
    state.student = null;
    state.verifiedClassName = "";
    state.verifiedSeatNo = "";
    hide(els.studentResult);
  }

  function invalidateTeacher() {
    state.teacher = null;
    state.verifiedTeacherCode = "";
    hide(els.teacherResult);
  }

  function lookupStudent() {
    hide(els.studentError);
    hide(els.globalError);
    var className = els.className.value.trim();
    var seatNo = els.seatNo.value.trim();
    if (!className || !seatNo) {
      invalidateStudent();
      show(els.studentError, "請先輸入班級與座號。");
      return;
    }
    setBusy(els.lookupStudentBtn, true, "查詢中…", "查詢學生");
    apiCall("lookupStudent", { className: className, seatNo: seatNo })
      .then(function (data) {
        if (!data || !data.name) {
          throw new Error("查無此學生，請確認班級與座號。");
        }
        state.student = {
          className: displayValue(data.className !== undefined ? data.className : className),
          seatNo: displayValue(data.seatNo !== undefined ? data.seatNo : seatNo),
          name: String(data.name)
        };
        state.verifiedClassName = className;
        state.verifiedSeatNo = seatNo;
        els.studentName.textContent = state.student.name;
        els.studentMeta.textContent =
          state.student.className + " 班・" + state.student.seatNo + " 號";
        show(els.studentResult);
      })
      .catch(function (err) {
        invalidateStudent();
        show(els.studentError, err.message || "查詢失敗，請稍後再試。");
      })
      .then(function () {
        setBusy(els.lookupStudentBtn, false, "查詢中…", "查詢學生");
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

  // 回傳錯誤訊息字串；通過回傳空字串。同時把錯誤顯示在對應區塊。
  function validateForm() {
    hide(els.studentError);
    hide(els.reasonError);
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
      var studentMsg = "尚未查詢到學生姓名，請輸入班級座號並按「查詢學生」確認。";
      show(els.studentError, studentMsg);
      return studentMsg;
    }

    var reason = selectedReason();
    if (!reason) {
      var reasonMsg = "請選擇離校原因。";
      show(els.reasonError, reasonMsg);
      return reasonMsg;
    }
    if (reason === "其他" && !els.otherReason.value.trim()) {
      var otherMsg = "選擇「其他」時，請填寫補充說明。";
      show(els.reasonError, otherMsg);
      els.otherReason.focus();
      return otherMsg;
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
    var reason = selectedReason();
    var otherReason = reason === "其他" ? els.otherReason.value.trim() : "";
    els.confirmClassName.textContent = state.student.className;
    els.confirmSeatNo.textContent = state.student.seatNo;
    els.confirmStudentName.textContent = state.student.name;
    els.confirmReason.textContent = reason;
    els.confirmOtherRow.hidden = !otherReason;
    els.confirmOtherReason.textContent = otherReason;
    els.confirmTeacherName.textContent = state.teacher.teacherName;
    hide(els.submitError);
    els.formSection.hidden = true;
    els.doneSection.hidden = true;
    els.confirmSection.hidden = false;
    window.scrollTo({ top: 0 });
  }

  function submitCheckout() {
    if (state.submitting) return;
    // 送出前再次驗證，避免確認畫面停留期間資料被改動。
    if (validateForm()) {
      els.confirmSection.hidden = true;
      els.formSection.hidden = false;
      window.scrollTo({ top: 0 });
      return;
    }
    var reason = selectedReason();
    var otherReason = reason === "其他" ? els.otherReason.value.trim() : "";
    state.submitting = true;
    hide(els.submitError);
    setBusy(els.submitBtn, true, "送出中…", "確定送出");

    apiCall("submitCheckout", {
      className: state.verifiedClassName,
      seatNo: state.verifiedSeatNo,
      reason: reason,
      otherReason: otherReason,
      teacherCode: state.verifiedTeacherCode
    })
      .then(function (data) {
        data = data || {};
        els.doneId.textContent = displayValue(data.id);
        els.doneTime.textContent = formatTime(data.time);
        els.doneClassName.textContent = displayValue(
          data.className !== undefined ? data.className : state.student.className
        );
        els.doneSeatNo.textContent = displayValue(
          data.seatNo !== undefined ? data.seatNo : state.student.seatNo
        );
        els.doneStudentName.textContent = displayValue(
          data.name !== undefined ? data.name : state.student.name
        );
        els.doneReason.textContent = displayValue(
          data.reason !== undefined ? data.reason : reason
        );
        var doneOther =
          data.otherReason !== undefined ? String(data.otherReason || "") : otherReason;
        els.doneOtherRow.hidden = !doneOther;
        els.doneOtherReason.textContent = doneOther;
        els.doneTeacherName.textContent = displayValue(
          data.teacherName !== undefined ? data.teacherName : state.teacher.teacherName
        );
        els.confirmSection.hidden = true;
        els.formSection.hidden = true;
        els.doneSection.hidden = false;
        window.scrollTo({ top: 0 });
      })
      .catch(function (err) {
        show(els.submitError, err.message || "送出失敗，請稍後再試。");
      })
      .then(function () {
        state.submitting = false;
        setBusy(els.submitBtn, false, "送出中…", "確定送出");
      });
  }

  function resetForm() {
    els.className.value = "";
    els.seatNo.value = "";
    els.otherReason.value = "";
    els.teacherCode.value = "";
    var radios = document.querySelectorAll('input[name="reason"]');
    radios.forEach(function (radio) {
      radio.checked = false;
    });
    els.otherReasonField.hidden = true;
    invalidateStudent();
    invalidateTeacher();
    hide(els.studentError);
    hide(els.reasonError);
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

    els.lookupStudentBtn.addEventListener("click", lookupStudent);
    els.verifyTeacherBtn.addEventListener("click", verifyTeacher);
    els.toConfirmBtn.addEventListener("click", goToConfirm);
    els.submitBtn.addEventListener("click", submitCheckout);
    els.backToFormBtn.addEventListener("click", function () {
      els.confirmSection.hidden = true;
      els.formSection.hidden = false;
      window.scrollTo({ top: 0 });
    });
    els.newReportBtn.addEventListener("click", resetForm);

    // 班級／座號一改動，先前查詢結果即失效，必須重新查詢。
    [els.className, els.seatNo].forEach(function (input) {
      input.addEventListener("input", function () {
        if (
          els.className.value.trim() !== state.verifiedClassName ||
          els.seatNo.value.trim() !== state.verifiedSeatNo
        ) {
          invalidateStudent();
        }
      });
    });

    // 教師代碼一改動，先前驗證結果即失效，必須重新驗證。
    els.teacherCode.addEventListener("input", function () {
      if (els.teacherCode.value.trim() !== state.verifiedTeacherCode) {
        invalidateTeacher();
      }
    });

    document.querySelectorAll('input[name="reason"]').forEach(function (radio) {
      radio.addEventListener("change", function () {
        els.otherReasonField.hidden = selectedReason() !== "其他";
        hide(els.reasonError);
        if (selectedReason() === "其他") els.otherReason.focus();
      });
    });

    els.seatNo.addEventListener("keydown", function (e) {
      if (e.key === "Enter") lookupStudent();
    });
    els.teacherCode.addEventListener("keydown", function (e) {
      if (e.key === "Enter") verifyTeacher();
    });
  }

  document.addEventListener("DOMContentLoaded", init);
})();
